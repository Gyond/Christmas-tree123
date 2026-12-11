/**
 * app/main.js — 装配：状态机 + 手势源 + 粒子 + 照片 + 渲染 + UI。
 *
 * 数据流（每帧）：
 *   hand-source.read(now) → createHandTracker 平滑 → 力场
 *   → gesture-gate 判定（300ms 稳定 + 800ms 冷却）
 *   → core/state.applyPose 产出效果 → UI/视觉
 *   → particles.step / photos.step → renderer.draw
 *
 * QA 模式下（?qa=xxx）不创建摄像头源、不跑 rAF，由 app/qa.js 固定步长推 96 帧后冻结。
 */

import { createRng, hashSeed } from '../core/rng.js';
import { MODE, createSession, applyPose, tick, ceremonyProgress } from '../core/state.js';
import { treeFrame, buildTree } from '../core/tree-layout.js';
import { buildScatter } from '../core/scatter-layout.js';
import { createGestureGate } from '../core/gesture-gate.js';
import { clamp, clamp01, smoothstep } from '../core/math.js';
import { buildSpriteSet } from './sprites.js';
import { createRenderer } from './renderer.js';
import { createParticles } from './particles.js';
import { createPhotoManager } from './photos.js';
import { createUi } from './ui.js';
import { createCameraSource, createSimSource, createHandTracker } from './hand-source.js';
import { parseQaParam, runQa, paintFakePhoto } from './qa.js';

const appEl = document.getElementById('app');
const canvas = document.getElementById('stage');

/** 没有摄像头/没指针时的空输入 */
const NO_HAND = {
  present: false,
  x: 0.5,
  y: 0.5,
  nx: 0.5,
  ny: 0.5,
  radius: 0.08,
  quality: 'ok',
  pose: null,
  progress: 0,
  confidence: 0,
  sim: false,
};

/* ------------------------------------------------------------------ */
/* 启动参数                                                           */
/* ------------------------------------------------------------------ */

const qaParam = parseQaParam(location.search);
const qaName = qaParam ? (qaParam.known ? qaParam.name : 'tree') : null;

if (qaParam) {
  let resolveReady = null;
  const ready = new Promise((r) => {
    resolveReady = r;
  });
  window.__QA__ = {
    ready,
    state: qaName,
    requested: qaParam.name,
    errors: window.__QA_ERRS__ || [],
    resolveReady,
  };
  document.documentElement.setAttribute('data-qa', qaName);
}

const SEED = qaParam ? 20241225 : hashSeed(String(Date.now()));

/* ------------------------------------------------------------------ */
/* 尺寸 / 布局                                                        */
/* ------------------------------------------------------------------ */

const DPR_MAX = 2;
let W = 1;
let H = 1;
let dpr = 1;
let minDim = 800;
let portrait = false;

function measure() {
  W = Math.max(320, Math.round(window.innerWidth || 320));
  H = Math.max(430, Math.round(window.innerHeight || 430));
  dpr = clamp(window.devicePixelRatio || 1, 1, DPR_MAX);
  minDim = Math.min(W, H);
  portrait = H > W * 1.05;
}

/** 桌面 1440×900 ≈ 3400；竖屏按面积降到 ~1370，避免糊成一团 */
function particleCount() {
  const area = W * H;
  if (portrait) return Math.round(clamp(area / 240, 1100, 1700));
  return Math.round(clamp(area / 380, 1800, 3500));
}

const reducedQuery =
  typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

const view = {
  time: 0,
  ps: null,
  hand: { present: false, x: 0, y: 0, radius: 100, strength: 0, speed: 0 },
  quality: 1,
  ceremonyProgress: -1,
  starBurst: 0,
  flash: 0,
  photos: [],
  tree: null,
  reducedMotion: !!(reducedQuery && reducedQuery.matches),
  simMode: false,
};

/* ------------------------------------------------------------------ */
/* 对象装配                                                           */
/* ------------------------------------------------------------------ */

measure();
const count = particleCount();
const particles = createParticles(count, createRng(SEED));
view.ps = particles;

const photos = createPhotoManager({
  rng: createRng(SEED + 131),
  cap: 12,
  maxEdge: 512,
  avoid: [],
});
const renderer = createRenderer(canvas, buildSpriteSet());
const ui = createUi({
  cam: () => startCamera(),
  sim: () => enterSim('manual'),
  upload: (files) => addPhotos(files),
  removePhoto: (id) => {
    if (photos.removeById(id)) {
      sync();
      ui.toast('已移除一张');
    }
  },
  pose: (pose) => onPose(pose, performance.now()),
  help: () => {},
});

const session = createSession();
const gate = createGestureGate({ holdMs: 340, cooldownMs: 800, minFrames: 3, minConfidence: 0.5 });
const tracker = createHandTracker({ rate: 16 });

let source = null;
let handMode = 'none'; // 'none' | 'camera' | 'sim'
let qaHandOverride = null;
let burstFired = false;
let darkSince = 0;
let lastDarkNotice = 0;
let hoverCard = null;
let rafId = 0;
let lastNow = 0;
let running = false;

/* ------------------------------------------------------------------ */
/* 布局                                                               */
/* ------------------------------------------------------------------ */

/** 文案/操作区占位（照片卡不要压在字上） */
function uiRects() {
  const out = [];
  const push = (el, pad) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return;
    out.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width + pad * 2, h: r.height + pad * 2 });
  };
  const pad = portrait ? 8 : 14;
  push(document.querySelector('.copy'), pad);
  push(document.querySelector('.actions'), pad);
  push(document.querySelector('.dock'), pad);
  push(document.querySelector('.topbar'), pad);
  return out;
}

function relayout(snap) {
  measure();
  renderer.resize(W, H, dpr);
  const frame = treeFrame(W, H);
  // 每次布局都用同一个种子序列：缩放/旋转后树形保持一致
  const lr = createRng(SEED ^ 0x27d4eb2d);
  const tree = buildTree(particles.count, frame, lr);
  const centerX = W * (portrait ? 0.5 : 0.545);
  const scatter = buildScatter(particles.count, W, H, lr, {
    photoRects: [],
    tree,
    centerX,
    centerY: H * 0.5,
  });
  particles.setTargets(tree, scatter, { snap: !!snap });
  photos.relayout(W, H, uiRects());
  view.tree = tree;
}

/* ------------------------------------------------------------------ */
/* UI 同步                                                            */
/* ------------------------------------------------------------------ */

const thumbCache = new Map();
function thumbOf(card) {
  let t = thumbCache.get(card.id);
  if (t) return t;
  try {
    t = card.img.toDataURL('image/jpeg', 0.6);
  } catch (e) {
    t = '';
  }
  thumbCache.set(card.id, t);
  return t;
}

function sync() {
  appEl.setAttribute('data-mode', session.mode);
  appEl.setAttribute('data-hand', handMode);
  ui.setMode(session.mode);
  ui.setCount(photos.count);
  // 树形态：照片完全隐藏 —— 画布不画，托盘也一起收（见 README「照片显隐」）
  const show = session.mode === MODE.SCATTER;
  ui.setPhotos(show ? photos.cards.map((c) => ({ id: c.id, thumb: thumbOf(c) })) : []);
}

/* ------------------------------------------------------------------ */
/* 姿态 / 效果                                                        */
/* ------------------------------------------------------------------ */

function ledeForState() {
  if (!session.started) return '举起手，握拳，让这棵树亮起来。';
  if (session.mode === MODE.SCATTER) return '手掌附近会被拨开 · 握拳把光收回树形';
  if (!session.ceremonyDone && session.ceremonyStart >= 0) return '保持握拳，让灯爬完整棵树。';
  if (photos.count > 0) return '张开手掌，让照片散进粒子之间。';
  return '张开手掌，让光散开。';
}

function refreshLede() {
  ui.setLede(ledeForState());
}

function onPose(pose, now) {
  const effects = applyPose(session, pose, now);
  if (!effects.length) return;
  for (let i = 0; i < effects.length; i++) handleEffect(effects[i], now);
  sync();
  refreshLede();
  appEl.setAttribute('data-started', session.started ? '1' : '0');
}

function handleEffect(e) {
  if (e.type === 'ceremony') {
    burstFired = false;
    ui.setStarted(true);
    ui.setKeys('', false);
    ui.announce('开场：灯点正沿树身亮起');
  } else if (e.type === 'ceremonyEnd') {
    ui.ceremony(0);
    ui.announce('树已点亮。张开手掌，让光散开');
  } else if (e.type === 'scatter') {
    view.flash = 0.5;
    view.starBurst = Math.max(view.starBurst, 0.5);
    ui.announce('粒子散开，铺满整个画面');
    if (photos.count > 0) ui.toast('照片散进粒子之间 · 移动手可以拨动它们', 3600);
  } else if (e.type === 'gather') {
    view.flash = 0.32;
    ui.announce('粒子重新汇聚成树');
    if (photos.count > 0) ui.toast('树形态下照片会收起来', 2600);
  }
}

/* ------------------------------------------------------------------ */
/* 手势源                                                             */
/* ------------------------------------------------------------------ */

function fallbackText(reason) {
  switch (reason) {
    case 'permissionDenied':
      return '摄像头权限被拒绝了。点地址栏左边的相机图标允许本页使用摄像头，刷新后再试；也可以直接用指针继续。';
    case 'noDevice':
    case 'noMediaDevices':
      return '这台设备没有可用的摄像头。已自动切到指针模式：移动指针＝手的位置。';
    case 'fileProtocol':
      return '直接双击 HTML 打开时浏览器不允许用摄像头。请先运行 start.bat，再用 127.0.0.1:8188 打开。';
    case 'insecureContext':
      return '当前地址不是安全上下文。用 127.0.0.1:8188（或 https）打开才能调用摄像头。';
    case 'timeout':
      return '摄像头一直没有回应。关掉别的占用摄像头的程序后重试，或者先用指针模式。';
    case 'tooDark':
      return '画面太暗，手势识别不了。往光源那边靠一点再点「再试摄像头」，或继续用指针模式。';
    case 'manual':
      return '';
    default:
      return '没能读到摄像头画面。请检查设备是否被别的程序占用；也可以直接用指针模式。';
  }
}

function addRetryLink() {
  if (document.getElementById('btn-retry')) return;
  const b = document.createElement('button');
  b.id = 'btn-retry';
  b.type = 'button';
  b.className = 'btn btn-retry';
  b.textContent = '再试摄像头';
  b.addEventListener('click', () => {
    b.remove();
    ui.el.fallback.hidden = true;
    if (source) {
      try {
        source.dispose();
      } catch (e) {
        /* ignore */
      }
      source = null;
    }
    handMode = 'none';
    startCamera();
  });
  ui.el.fallback.appendChild(b);
}

async function startCamera() {
  if (handMode === 'camera') return;
  if (qaParam) return;
  ui.setCameraState('requesting');
  if (!source || source.kind !== 'camera') {
    if (source && source.dispose) source.dispose();
    source = createCameraSource({
      container: ui.el.camPreview,
      onState: (state) => {
        if (state === 'ready') {
          handMode = 'camera';
          view.simMode = false;
          ui.setCameraState('ready');
          ui.setPreviewVisible(true);
          ui.setSimBadge(false);
          ui.setKeys('', false);
          ui.setStarted(true);
          ui.el.fallback.hidden = true;
          appEl.setAttribute('data-hand', 'camera');
          sync();
          refreshLede();
        } else if (state === 'requesting') {
          ui.setCameraState('requesting');
        }
      },
      onError: (reason) => {
        if (reason === 'tooDark') return;
        enterSim(reason);
      },
    });
  }
  const res = await source.start();
  if (!res.ok) enterSim(res.reason);
}

function enterSim(reason) {
  const wasCamera = source && source.kind === 'camera';
  if (wasCamera) {
    try {
      source.stop();
    } catch (e) {
      /* ignore */
    }
  }
  if (!source || source.kind !== 'sim') {
    source = createSimSource({ canvas, onTapToggle: false });
  }
  source.start();
  handMode = 'sim';
  view.simMode = true;
  ui.setCameraState('');
  ui.setPreviewVisible(false);
  ui.setSimBadge(true, '指针模式');
  ui.setKeys('F 握拳 · O 张开 · P 照片 · H 帮助', true);
  ui.setStarted(true);
  const msg = fallbackText(reason);
  if (msg) {
    ui.fallback(msg);
    addRetryLink();
  }
  appEl.setAttribute('data-hand', 'sim');
  sync();
  refreshLede();
  if (reason === 'manual') {
    ui.toast('指针模式：移动指针当手，F 握拳 / O 张开', 4200);
    ui.announce('已切到指针模式');
  } else {
    ui.announce('已自动切到指针模式');
  }
}

/* ------------------------------------------------------------------ */
/* 照片                                                               */
/* ------------------------------------------------------------------ */

async function addPhotos(files) {
  const list = Array.prototype.slice.call(files || []);
  if (!list.length) return;
  let ok = 0;
  let failed = 0;
  let lastErr = '';
  for (let i = 0; i < list.length; i++) {
    const r = await photos.addFile(list[i]);
    if (r.ok) ok++;
    else {
      failed++;
      lastErr = r.error;
    }
  }
  sync();
  refreshLede();
  if (ok) {
    const msg =
      session.mode === MODE.SCATTER
        ? '已加入 ' + ok + ' 张照片'
        : '已加入 ' + ok + ' 张 · 张开手掌就能看见它们';
    ui.toast(msg, 3200);
    ui.announce(msg);
  }
  if (failed) {
    const why =
      lastErr === 'full'
        ? '最多 12 张，先移除几张再试。'
        : lastErr === 'tooLarge'
          ? '单张超过 40MB，换张小一点的。'
          : '有 ' + failed + ' 个文件不是可用的图片。';
    ui.toast(why, 4200);
  }
  if (photos.count > 0 && session.mode === MODE.SCATTER) {
    /* 重新铺一遍，让新照片也参与避让 */
    photos.relayout(W, H, uiRects());
  }
}

function clearHover() {
  hoverCard = null;
  for (let i = 0; i < photos.cards.length; i++) photos.cards[i].hover = false;
  canvas.style.cursor = '';
}

canvas.addEventListener('pointermove', (e) => {
  if (session.mode !== MODE.SCATTER) {
    if (hoverCard) clearHover();
    return;
  }
  const hit = photos.hitTest(e.clientX, e.clientY);
  hoverCard = hit ? photos.cards[hit.index] : null;
  for (let i = 0; i < photos.cards.length; i++) photos.cards[i].hover = photos.cards[i] === hoverCard;
  canvas.style.cursor = hit ? (hit.onClose ? 'pointer' : 'default') : '';
});

canvas.addEventListener('pointerleave', clearHover);

canvas.addEventListener('pointerdown', (e) => {
  if (session.mode === MODE.SCATTER) {
    const hit = photos.hitTest(e.clientX, e.clientY);
    if (hit) {
      if (hit.onClose) {
        photos.remove(hit.index);
        sync();
        refreshLede();
        ui.toast('已移除一张');
      }
      return; // 点在照片上不切换姿态
    }
  }
  // 指针模式的点按＝切换握拳/张开
  if (handMode === 'sim' && source && source.kind === 'sim') {
    source.togglePose(performance.now());
  }
});

/* ------------------------------------------------------------------ */
/* 每帧                                                               */
/* ------------------------------------------------------------------ */

function handRadiusPx(speed) {
  const boost = clamp01((speed || 0) / 900);
  // 与 particles.js 里的 hr 公式一致：画出来的圆环就是真正被拨开的范围
  return clamp(minDim * (0.20 + 0.14 * boost), 110, 340);
}

function stepLogic(dt, now) {
  view.time += dt / 1000; // view.time 统一为秒（renderer/photos 的相位速率都是

  // ---- 手 ----
  if (qaHandOverride) {
    const h = qaHandOverride;
    view.hand = {
      present: true,
      x: h.nx * W,
      y: h.ny * H,
      nx: h.nx,
      ny: h.ny,
      radius: handRadiusPx(h.speed),
      strength: h.strength,
      speed: h.speed,
    };
  } else {
    const raw = source ? source.read(now) : NO_HAND;
    const tracked = tracker.update(raw, dt / 1000, W, H, now);
    view.hand = {
      present: tracked.present,
      x: tracked.x,
      y: tracked.y,
      nx: tracked.nx,
      ny: tracked.ny,
      radius: handRadiusPx(tracked.speed),
      strength: tracked.strength,
      speed: tracked.speed,
    };

    // ---- 姿态门（防抖 + 冷却）----
    const g = gate.update(now, {
      present: raw.present,
      pose: raw.pose,
      confidence: raw.confidence,
      quality: raw.quality,
      progress: raw.progress,
    });
    if (g.changed && g.pose) onPose(g.pose, now);

    // ---- 过暗：说清原因，持续 10s 才兜底切指针 ----
    if (raw.present && raw.quality === 'dark') {
      if (!darkSince) darkSince = now;
      if (now - darkSince > 10000) {
        darkSince = 0;
        ui.toast('画面太暗，手势识别不了 · 已切到指针模式', 5000);
        enterSim('tooDark');
      } else if (now - lastDarkNotice > 9000) {
        lastDarkNotice = now;
        ui.toast('画面有点暗 · 往光源那边靠一点，或开一盏灯', 4200);
      }
    } else if (raw.present && raw.quality !== 'backlit') {
      darkSince = 0;
    }
  }

  // ---- 开场推进 ----
  const evs = tick(session, now);
  for (let i = 0; i < evs.length; i++) handleEffect(evs[i]);
  const prog = ceremonyProgress(session, now);
  view.ceremonyProgress = prog;
  if (prog >= 0 && prog < 2 && !burstFired && prog >= 0.18) {
    burstFired = true;
    view.starBurst = 1;
  }
  view.starBurst = Math.max(0, view.starBurst - dt / 2.8);
  view.flash = Math.max(0, view.flash - dt * 2.2);

  // 开场大字：浮现 → 停留 → 淡出（由进度驱动，不靠 CSS 过渡）
  let cl = 0;
  if (prog >= 0 && prog < 2) cl = smoothstep(0.02, 0.15, prog) * (1 - smoothstep(0.5, 0.66, prog));
  if (cl !== view._cl) {
    view._cl = cl;
    ui.ceremony(cl);
  }

  // ---- 粒子 / 照片 ----
  const handArg = {
    present: view.hand.present,
    x: view.hand.x,
    y: view.hand.y,
    radius: view.hand.radius,
    strength: view.hand.strength,
    speed: view.hand.speed,
  };
  particles.step(dt, { hand: handArg, minDim, reducedMotion: view.reducedMotion });
  photos.step(dt, {
    mix: particles.mix,
    hand: handArg,
    time: view.time,
    minDim,
    reducedMotion: view.reducedMotion,
  });
  for (let i = 0; i < photos.cards.length; i++) photos.cards[i].showClose = !!photos.cards[i].hover;
  view.photos = photos.drawList();
}

/** 掉帧时丢掉一部分粒子（pick 阈值），比整体卡顿好 */
function adaptQuality(rawDt) {
  if (rawDt > 0.03) view.quality = Math.max(0.62, view.quality - 0.04);
  else if (rawDt < 0.019) view.quality = Math.min(1, view.quality + 0.02);
}

function renderScene() {
  renderer.draw(view);
}

function frame(now) {
  rafId = requestAnimationFrame(frame);
  const raw = lastNow ? (now - lastNow) / 1000 : 0.016;
  lastNow = now;
  const dt = clamp(raw, 0.001, 0.033);
  adaptQuality(raw);
  stepLogic(dt, now);
  renderScene();
}

function startLoop() {
  if (running) return;
  running = true;
  lastNow = 0;
  rafId = requestAnimationFrame(frame);
}

function stopLoop() {
  running = false;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
}

/* ------------------------------------------------------------------ */
/* 生命周期                                                           */
/* ------------------------------------------------------------------ */

let resizeTimer = 0;
window.addEventListener('resize', () => {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    relayout(!running);
    if (!running) {
      // QA 冻结态：按新尺寸重新布局后再画一帧，不重跑模拟
      if (qaParam) particles.setMode(session.mode, { snap: true });
      renderScene();
    }
  }, 140);
});

if (reducedQuery) {
  const onRM = () => {
    view.reducedMotion = !!reducedQuery.matches;
  };
  if (reducedQuery.addEventListener) reducedQuery.addEventListener('change', onRM);
  else if (reducedQuery.addListener) reducedQuery.addListener(onRM);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopLoop();
  else if (!qaParam) startLoop();
});

/* ------------------------------------------------------------------ */
/* 启动                                                               */
/* ------------------------------------------------------------------ */

relayout(true);
view.quality = 1;
renderScene();
sync();
appEl.setAttribute('data-started', '0');

// 首屏：先给一次静态画面（不请求摄像头、不自动开始）
if (qaParam) {
  const app = {
    session,
    view,
    particles,
    photos,
    renderer,
    ui,
    photoRng: createRng(SEED + 977),
    size: () => ({ w: W, h: H }),
    avoidRect: uiRects,
    makePhoto: (i, rng) => paintFakePhoto(rng, i),
    setHand: (h) => {
      qaHandOverride = h;
    },
    stepLogic,
    renderScene,
    sync,
  };
  try {
    runQa(app, qaName);
  } catch (err) {
    if (window.__qaReport) window.__qaReport('qa: ' + (err && err.message ? err.message : err));
    if (window.__QA__ && window.__QA__.resolveReady) window.__QA__.resolveReady(false);
    throw err;
  }
} else {
  ui.setLede('举起手，握拳，让这棵树亮起来。');
  startLoop();
  // 深度链接：#sim 直接进指针模式，#cam 直接请求摄像头
  if (location.hash === '#sim') enterSim('manual');
  else if (location.hash === '#cam') startCamera();
}

window.__XMAS__ = { session, particles, photos, view, gate, seed: SEED };
