/**
 * app/hand-source.js — 手势输入源（摄像头 / 指针模拟），统一的读取接口。
 *
 * 两个实现对外都是：
 *   start() -> Promise<{ok:boolean, reason?:string}>
 *   read(now) -> { present, x, y, nx, ny, radius, quality, pose, progress, confidence, sim }
 *
 * 说明（坐标映射，和 core/stage-map.js 保持一致）：
 *   预览窗固定 4:3，sensor.mount() 的容器就是它。hand.js 给出的 palms[0].x/y
 *   已经是"镜像后显示盒内"的 0..1 归一化值（已含 object-fit cover 的裁切）。
 *   我们把这个归一化值**直接当作整个舞台的归一化坐标**——预览窗＝一块触控板。
 *   力场画在映射后的位置上，所以用户看到的"手掌附近被拨开"是自洽的。
 *   这条链路在本机没有摄像头，无法真机验证，README / STATUS 里如实标注。
 */

import { createHandSensor } from '../vision/hand.js';
import { handFromFrame, smoothHand } from '../core/stage-map.js';

const HOLD_MS = 320;

/** sensor 的 candidate id → 我们的两种姿态 */
function poseFromCandidate(c) {
  if (c === 'n0') return 'fist';
  if (c === 'n5' || c === 'openBoth') return 'open';
  return null;
}

/**
 * 摄像头源。
 * @param {{container:HTMLElement, onState?:Function, onError?:Function}} cfg
 */
export function createCameraSource(cfg) {
  const container = cfg.container;
  let sensor = null;
  let lastFrame = null;
  let mounted = false;
  let disposed = false;
  let reason = null;
  let startPromise = null;

  // 预览窗里的"掌心点"：让映射可解释
  const dot = document.createElement('div');
  dot.className = 'hand-dot';
  dot.hidden = true;

  function ensureSensor() {
    if (sensor) return sensor;
    sensor = createHandSensor({
      holdMs: HOLD_MS,
      sensitivity: 1,
      maxAnalysisFps: 24,
      maxHands: 1,
    });
    sensor.on('frame', (f) => {
      lastFrame = f;
      if (dot.parentNode) {
        if (f && f.tracking && f.palms && f.palms[0]) {
          dot.hidden = false;
          dot.style.left = (f.palms[0].x * 100).toFixed(2) + '%';
          dot.style.top = (f.palms[0].y * 100).toFixed(2) + '%';
        } else {
          dot.hidden = true;
        }
      }
    });
    sensor.on('state', (s) => {
      if (disposed) return;
      if (s && (s.state === 'denied' || s.state === 'unavailable' || s.state === 'error')) {
        reason = s.reason || s.state;
        if (cfg.onError) cfg.onError(reason, s);
      } else {
        if (cfg.onState) cfg.onState(s.state, s.reason || null);
      }
    });
    return sensor;
  }

  async function start() {
    if (disposed) return { ok: false, reason: 'disposed' };
    if (startPromise) return startPromise;
    const s = ensureSensor();
    startPromise = (async () => {
      if (!mounted) {
        s.mount(container);
        container.appendChild(dot);
        mounted = true;
      }
      if (cfg.onState) cfg.onState('requesting', null);
      const res = await s.start();
      if (!res || !res.ok) {
        reason = (res && res.reason) || 'error';
        if (cfg.onError) cfg.onError(reason, null);
        startPromise = null;
        return { ok: false, reason };
      }
      if (cfg.onState) cfg.onState('ready', null);
      return { ok: true };
    })();
    return startPromise;
  }

  function stop() {
    if (sensor) {
      try {
        sensor.stop();
      } catch (e) {
        /* ignore */
      }
    }
    dot.hidden = true;
  }

  function dispose() {
    disposed = true;
    stop();
    if (sensor && sensor.dispose) {
      try {
        sensor.dispose();
      } catch (e) {
        /* ignore */
      }
    }
    sensor = null;
  }

  /** 给 main 的读取：摄像头没数据 / 太久没帧 → present=false */
  function read(now) {
    const f = lastFrame;
    const fresh = f && now - f.ts < 520;
    const h = handFromFrame(fresh ? f : null);
    const out = {
      present: !!h.present && fresh,
      x: h.x,
      y: h.y,
      nx: h.nx,
      ny: h.ny,
      radius: h.radius,
      quality: h.quality || 'ok',
      pose: fresh ? poseFromCandidate(f.candidate) : null,
      progress: fresh && f.holdProgress != null ? f.holdProgress : 0,
      confidence: fresh && poseFromCandidate(f.candidate) ? 1 : 0,
      sim: false,
      reason,
    };
    if (!out.present) out.pose = null;
    return out;
  }

  return {
    kind: 'camera',
    start,
    stop,
    dispose,
    read,
    get element() {
      return dot;
    },
    get state() {
      return sensor ? sensor.getState && sensor.getState() : null;
    },
  };
}

/**
 * 指针模拟源：指针位置 = 手的位置；F/O 键或点按画面切换姿态。
 * present 由"指针是否在窗口内"决定，离开后粒子会自己慢慢飘回松散云团。
 */
export function createSimSource(cfg = {}) {
  let nx = 0.5;
  let ny = 0.5;
  let present = false;
  let pose = null;
  let poseAt = 0;
  let hasPointer = false;

  const canvas = cfg.canvas || null;

  function setPos(clientX, clientY) {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    nx = Math.max(0, Math.min(1, clientX / w));
    ny = Math.max(0, Math.min(1, clientY / h));
    present = true;
    hasPointer = true;
  }

  function isUi(target) {
    if (!target || !target.closest) return false;
    return !!target.closest('button, .tray, .help, .drop-veil, .toast, .cam-preview, input');
  }

  function onMove(e) {
    if (e.pointerType === 'touch' && e.isPrimary === false) return;
    setPos(e.clientX, e.clientY);
  }

  function onDown(e) {
    if (isUi(e.target)) return;
    setPos(e.clientX, e.clientY);
    if (cfg.onTapToggle) {
      // 手就在这儿出现，顺便切换一次姿态
      setPose(pose === 'fist' ? 'open' : 'fist');
    }
  }

  function onLeave() {
    present = false;
    hasPointer = false;
  }

  function setPose(p, now) {
    if (p !== 'fist' && p !== 'open') return;
    if (pose === p) return;
    pose = p;
    poseAt = now != null ? now : performance.now();
    if (cfg.onPose) cfg.onPose(p);
  }

  function togglePose(now) {
    setPose(pose === 'fist' ? 'open' : 'fist', now);
  }

  function attach() {
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('pointercancel', onLeave, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave, { passive: true });
    window.addEventListener('blur', onLeave);
  }

  function detach() {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerdown', onDown);
    window.removeEventListener('pointercancel', onLeave);
    document.documentElement.removeEventListener('pointerleave', onLeave);
    window.removeEventListener('blur', onLeave);
  }

  function read(now) {
    return {
      present: !!present && hasPointer,
      x: nx,
      y: ny,
      nx,
      ny,
      radius: 0.1,
      quality: 'ok',
      pose: present ? pose : null,
      progress: 0,
      confidence: present && pose ? 1 : 0,
      sim: true,
    };
  }

  return {
    kind: 'sim',
    start: () => {
      attach();
      return Promise.resolve({ ok: true });
    },
    stop: detach,
    dispose: detach,
    read,
    setPose,
    togglePose,
    get pose() {
      return pose;
    },
    get hasPointer() {
      return present;
    },
  };
}

/**
 * 把归一化手位转成舞台像素 + 平滑 + 速度。
 * 单独抽出来，QA 里可以脱离 DOM 直接用。
 */
export function createHandTracker(opts = {}) {
  const rate = opts.rate || 16;
  let prev = { x: 0.5, y: 0.5 };
  let smooth = { x: 0.5, y: 0.5 };
  let lastT = 0;
  let speed = 0;
  let strength = 0;

  return {
    /** @param {{x:number,y:number,present:boolean,quality:string,radius:number}} raw */
    update(raw, dtSec, stageW, stageH, now) {
      const dt = Math.max(0.0001, dtSec);
      const target = { x: raw.x, y: raw.y };
      if (raw.present) {
        smooth = smoothHand(smooth, target, dt, rate);
      }
      const px = smooth.x * stageW;
      const py = smooth.y * stageH;
      const inst = Math.hypot((smooth.x - prev.x) * stageW, (smooth.y - prev.y) * stageH) / dt;
      prev = { x: smooth.x, y: smooth.y };
      const k = 1 - Math.exp(-(raw.present ? 7 : 2.2) * dt);
      speed += (Math.min(inst, 4000) - speed) * k;

      const q = raw.quality || 'ok';
      const qMul = q === 'dark' || q === 'backlit' ? 0.45 : q === 'blocked' ? 0.15 : 1;
      const targetStrength = raw.present ? qMul : 0;
      const ks = 1 - Math.exp(-(raw.present ? 5.5 : 1.6) * dt);
      strength += (targetStrength - strength) * ks;
      lastT = now;

      return {
        present: !!raw.present,
        x: px,
        y: py,
        nx: smooth.x,
        ny: smooth.y,
        radius: raw.radius || 0.1,
        speed,
        strength: Math.max(0, Math.min(1, strength)),
        quality: q,
      };
    },
    reset() {
      smooth = { x: 0.5, y: 0.5 };
      prev = { x: 0.5, y: 0.5 };
      speed = 0;
      strength = 0;
    },
    get lastT() {
      return lastT;
    },
  };
}
