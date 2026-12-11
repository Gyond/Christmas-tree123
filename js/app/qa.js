/**
 * app/qa.js — QA 深链钩子。
 *
 *   ?qa=tree | ceremony | scatter | photos | tree-photos | hand
 *
 * 约定：
 *   - 不请求摄像头（main 在 qa 模式下不创建 camera source）；
 *   - 固定随机种子；固定 dt=16.67ms 迭代 STEPS 步后冻结，只画最后一张稳定帧；
 *   - window.__QA__ = { ready: Promise, state, errors: [] }；
 *   - 错误汇总同时写到 <html data-qa-errors="...">（干净时为空串）。
 *
 * 照片全部是程序化绘制的 canvas，不依赖任何外部图片文件。
 */

import { MODE, CEREMONY_MS } from '../core/state.js';
import { treeFrame } from '../core/tree-layout.js';

export const QA_STATES = ['tree', 'ceremony', 'scatter', 'photos', 'tree-photos', 'hand'];
export const QA_DT_MS = 16.67;
export const QA_STEPS = 96;

export function parseQaParam(search) {
  const m = /[?&]qa=([^&]+)/.exec(String(search || ''));
  if (!m) return null;
  let name = m[1];
  try {
    name = decodeURIComponent(name);
  } catch (e) {
    /* keep raw */
  }
  return { name, known: QA_STATES.indexOf(name) >= 0 };
}

/* ------------------------------------------------------------------ */
/* 程序化"假照片"：四张不同题材，长边 512                                   */
/* ------------------------------------------------------------------ */

function rr(rng, a, b) {
  return a + (b - a) * rng();
}

function vignette(g, w, h) {
  const v = g.createRadialGradient(w * 0.5, h * 0.46, Math.min(w, h) * 0.18, w * 0.5, h * 0.5, Math.max(w, h) * 0.74);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(0.72, 'rgba(0,0,0,0.10)');
  v.addColorStop(1, 'rgba(0,0,0,0.46)');
  g.fillStyle = v;
  g.fillRect(0, 0, w, h);
}

function grain(g, rng, w, h, n) {
  g.save();
  for (let i = 0; i < n; i++) {
    const a = rr(rng, 0.012, 0.05);
    g.fillStyle = rng() > 0.5 ? 'rgba(255,244,224,' + a.toFixed(3) + ')' : 'rgba(0,0,0,' + a.toFixed(3) + ')';
    g.fillRect(rng() * w, rng() * h, rr(rng, 1, 2.4), rr(rng, 1, 2.4));
  }
  g.restore();
}

function photoSnow(g, rng, w, h) {
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#0b1a29');
  sky.addColorStop(0.55, '#17334a');
  sky.addColorStop(1, '#0d1b26');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);

  // 月亮
  const mx = w * 0.72;
  const my = h * 0.26;
  const halo = g.createRadialGradient(mx, my, 2, mx, my, h * 0.34);
  halo.addColorStop(0, 'rgba(247,238,214,0.55)');
  halo.addColorStop(0.35, 'rgba(227,224,206,0.14)');
  halo.addColorStop(1, 'rgba(227,224,206,0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(250,244,226,0.96)';
  g.beginPath();
  g.arc(mx, my, h * 0.062, 0, Math.PI * 2);
  g.fill();

  // 两层山脊
  const ridge = (baseY, amp, color) => {
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(0, h);
    let y = baseY;
    for (let x = 0; x <= w; x += w / 9) {
      y = baseY + (rng() - 0.5) * amp;
      g.lineTo(x, y);
    }
    g.lineTo(w, h);
    g.closePath();
    g.fill();
  };
  ridge(h * 0.72, h * 0.12, '#0e2130');
  ridge(h * 0.84, h * 0.09, '#08141d');

  // 雪粒
  for (let i = 0; i < 70; i++) {
    g.fillStyle = 'rgba(236,244,250,' + rr(rng, 0.14, 0.6).toFixed(2) + ')';
    g.beginPath();
    g.arc(rng() * w, rng() * h * 0.9, rr(rng, 0.7, 2.1), 0, Math.PI * 2);
    g.fill();
  }
}

function photoBokeh(g, rng, w, h) {
  const bg = g.createLinearGradient(0, h, w, 0);
  bg.addColorStop(0, '#180f08');
  bg.addColorStop(0.6, '#2a1a0d');
  bg.addColorStop(1, '#120c07');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);

  for (let i = 0; i < 42; i++) {
    const x = rng() * w;
    const y = rng() * h;
    const r = rr(rng, 6, 46);
    const warm = rng() > 0.18;
    const c = warm ? '255,196,120' : '196,214,236';
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, 'rgba(' + c + ',' + rr(rng, 0.16, 0.42).toFixed(2) + ')');
    grd.addColorStop(0.62, 'rgba(' + c + ',' + rr(rng, 0.06, 0.16).toFixed(2) + ')');
    grd.addColorStop(1, 'rgba(' + c + ',0)');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  // 一盏清楚的灯
  const lx = w * 0.62;
  const ly = h * 0.4;
  const lg = g.createRadialGradient(lx, ly, 0, lx, ly, h * 0.3);
  lg.addColorStop(0, 'rgba(255,220,160,0.85)');
  lg.addColorStop(0.2, 'rgba(255,190,120,0.38)');
  lg.addColorStop(1, 'rgba(255,180,110,0)');
  g.fillStyle = lg;
  g.fillRect(0, 0, w, h);
}

function photoForest(g, rng, w, h) {
  const bg = g.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#0a1613');
  bg.addColorStop(0.7, '#0f201b');
  bg.addColorStop(1, '#050c0a');
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);

  for (let i = 0; i < 15; i++) {
    const x = rng() * w;
    const tw = rr(rng, 3, 14);
    const dark = rng() > 0.45;
    g.fillStyle = dark ? 'rgba(3,9,8,0.85)' : 'rgba(22,44,37,0.7)';
    g.fillRect(x, 0, tw, h);
  }
  // 雾带
  const fog = g.createLinearGradient(0, h * 0.42, 0, h * 0.78);
  fog.addColorStop(0, 'rgba(190,214,206,0)');
  fog.addColorStop(0.5, 'rgba(190,214,206,0.11)');
  fog.addColorStop(1, 'rgba(190,214,206,0)');
  g.fillStyle = fog;
  g.fillRect(0, 0, w, h);
  // 光斑
  const lx = w * 0.34;
  const ly = h * 0.3;
  const lg = g.createRadialGradient(lx, ly, 0, lx, ly, h * 0.5);
  lg.addColorStop(0, 'rgba(210,236,214,0.22)');
  lg.addColorStop(1, 'rgba(210,236,214,0)');
  g.fillStyle = lg;
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 40; i++) {
    g.fillStyle = 'rgba(226,240,232,' + rr(rng, 0.1, 0.4).toFixed(2) + ')';
    g.fillRect(rng() * w, rng() * h, 1.2, 1.2);
  }
}

function photoSea(g, rng, w, h) {
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#081220');
  sky.addColorStop(0.52, '#142634');
  sky.addColorStop(0.56, '#0a1822');
  sky.addColorStop(1, '#050d14');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);

  const mx = w * 0.38;
  const horizon = h * 0.55;
  g.fillStyle = 'rgba(246,240,222,0.92)';
  g.beginPath();
  g.arc(mx, horizon - h * 0.13, h * 0.05, 0, Math.PI * 2);
  g.fill();
  const halo = g.createRadialGradient(mx, horizon - h * 0.13, 2, mx, horizon - h * 0.13, h * 0.3);
  halo.addColorStop(0, 'rgba(247,238,214,0.34)');
  halo.addColorStop(1, 'rgba(247,238,214,0)');
  g.fillStyle = halo;
  g.fillRect(0, 0, w, h);

  // 月光倒影
  for (let i = 0; i < 26; i++) {
    const y = horizon + Math.pow(i / 26, 1.4) * (h - horizon);
    const wid = (6 + i * 3.4) * (0.6 + rng() * 0.8);
    g.fillStyle = 'rgba(240,232,210,' + (0.24 * (1 - i / 30)).toFixed(3) + ')';
    g.fillRect(mx - wid / 2 + (rng() - 0.5) * 8, y, wid, 1.6);
  }
  // 波纹
  for (let i = 0; i < 34; i++) {
    const y = horizon + rng() * (h - horizon);
    g.fillStyle = 'rgba(150,180,196,' + rr(rng, 0.03, 0.1).toFixed(3) + ')';
    g.fillRect(rng() * w, y, rr(rng, 12, 60), 1);
  }
}

const PHOTO_PAINTERS = [photoSnow, photoBokeh, photoForest, photoSea];

/** 画一张假照片（返回 canvas，长边 512）。kind 省略时按 index 轮转。 */
export function paintFakePhoto(rng, index, kind) {
  const w = 512;
  const h = 384;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d');
  const fn = kind ? PHOTO_PAINTERS.find((f) => f.name === 'photo' + kind) : PHOTO_PAINTERS[index % PHOTO_PAINTERS.length];
  (fn || PHOTO_PAINTERS[0])(g, rng, w, h);
  vignette(g, w, h);
  grain(g, rng, w, h, 260);
  return cv;
}

/* ------------------------------------------------------------------ */
/* 跑一个 QA 场景                                                      */
/* ------------------------------------------------------------------ */

/**
 * @param {object} app
 *   {session, view, photos, renderer, ui, sync, stepLogic(dtSec), renderScene(),
 *    setHand(h|null), makePhoto(i), size()}
 * @param {string} name
 */
export function runQa(app, name) {
  const requested = name;
  const scenario = QA_STATES.indexOf(name) >= 0 ? name : 'tree';
  const DT = QA_DT_MS / 1000;
  // 合成时钟起点：state.js 用 ceremonyStart<0 当"未开始"哨兵，页面刚加载时
  // 用 performance.now() 会被回溯成负数，导致庆祝态深链永远停在未开始。
  const now0 = 60000;
  const { session, view } = app;
  const photosWanted = scenario === 'photos' || scenario === 'tree-photos';

  // 1) 场景初始条件（全部同步、无异步等待）
  const scatterish = scenario === 'scatter' || scenario === 'photos' || scenario === 'hand';
  session.started = scenario !== 'tree';
  session.everScattered = scatterish;
  session.toggles = session.started ? 1 : 0;
  session.ceremonyDone = session.started && scenario !== 'ceremony';
  session.mode = scatterish ? MODE.SCATTER : MODE.TREE;
  session.photoCount = 0;
  session.pose = session.started ? 'fist' : null;

  if (scenario === 'ceremony') {
    // 冻结在 p≈0.55：灯点正沿树身点亮、Merry Christmas 浮现中、树顶刚爆过光
    const target = 0.55;
    session.ceremonyStart = session.startedAt = now0 - (CEREMONY_MS * target - QA_STEPS * QA_DT_MS);
  } else if (session.started) {
    session.ceremonyStart = now0 - CEREMONY_MS * 2;
    session.startedAt = session.ceremonyStart;
  }

  const scatterish2 = session.mode === MODE.SCATTER;

  // 1.5) 界面同步：tree 保留首屏入口按钮，其余都是"已开场"，按钮让位给状态提示
  if (app.ui) {
    app.ui.setStarted(!!session.started);
    app.ui.setMode(session.mode);
    app.ui.setLede(
      scenario === 'tree'
        ? '举起手，握拳，让这棵树亮起来。'
        : scenario === 'ceremony'
          ? '保持握拳，让灯爬完整棵树。'
          : scatterish2
            ? '手掌附近会被拨开 · 握拳把光收回来'
            : photosWanted
              ? '张开手掌，让照片散进粒子之间。'
              : '张开手掌，让光散开。'
    );
    // 开场态把大标题（Merry Christmas）也点亮：截图要能一眼区分 ceremony 与 tree
    app.ui.ceremony(scenario === 'ceremony' ? 0.62 : 0);
  }

  // 2) 照片（程序化生成，无外部资源）
  if (photosWanted) {
    // core/rng.js 的 createRng() 返回对象（.next()/.range()…），而这里几个假照片
    // 画笔是按「可调用 rng()」写的，所以套一层函数适配。
    const rand = app.photoRng;
    const rng = () => rand.next();
    for (let i = 0; i < 4; i++) {
      app.photos.addCanvas(app.makePhoto(i, rng));
    }
    const { w, h } = app.size();
    app.photos.relayout(w, h, app.avoidRect ? app.avoidRect() : []);
  }

  app.sync({ qa: scenario, initial: true });

  // 3) 直接进入目标形态（不做过渡，保证冻结帧是稳定态）
  app.particles.setMode(scatterish2 ? 'scatter' : 'tree', { snap: true });
  view.mix = scatterish2 ? 1 : 0;
  view.modeMixTarget = scatterish2 ? 1 : 0;

  // 4) 固定步长迭代
  if (scenario === 'hand') {
    const from = { x: 0.62, y: 0.54 };
    const to = { x: 0.3, y: 0.45 };
    for (let i = 0; i < QA_STEPS; i++) {
      const t = Math.min(1, i / 58);
      const e = 1 - Math.pow(1 - t, 3);
      const nx = from.x + (to.x - from.x) * e;
      const ny = from.y + (to.y - from.y) * e;
      const holdSpeed = i >= 58 ? 140 : 900;
      app.setHand({ nx, ny, speed: holdSpeed, strength: 1, radius: 0.11 });
      app.stepLogic(DT, now0 + i * QA_DT_MS);
    }
    app.setHand(null);
  } else {
    for (let i = 0; i < QA_STEPS; i++) app.stepLogic(DT, now0 + i * QA_DT_MS);
  }

  // 5) 冻结：只画最后一帧
  app.renderScene();

  // 6) 记录状态
  document.documentElement.setAttribute('data-qa', scenario);
  const errs = (window.__QA_ERRS__ || []).slice();
  if (window.__QA__) {
    window.__QA__.state = scenario;
    window.__QA__.requested = requested;
    window.__QA__.errors = errs;
    window.__QA__.frames = QA_STEPS;
    window.__QA__.photoCards = app.photos ? app.photos.count : 0;
    if (window.__QA__.resolveReady) window.__QA__.resolveReady(true);
  }
  document.documentElement.setAttribute('data-qa-errors', errs.join(' | '));
  return { scenario, errors: errs };
}

/** 页面里常见的 QA 结论摘要：给 STATUS/README 引用 */
export function qaSummary() {
  const f = treeFrame(1440, 900);
  return {
    states: QA_STATES,
    desktopTree: { topY: Math.round(f.topY), baseY: Math.round(f.baseY), halfW: Math.round(f.halfW) },
  };
}
