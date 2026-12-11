/**
 * HandSensor — camera capture + skin mask + temporal gesture logic.
 *
 * Contract: CONTRACT.md §4. Everything expensive lives in ./cv/*; this file owns
 * the stream, the throttled rAF loop, the smoothing/voting state machine and the
 * coordinate projection onto the container's display box.
 *
 * No model files, no network, no storage.
 */
import { classifyMask } from './cv/classify.js';
import { createSkinModel, applySkin, setSensitivity as setSkinSensitivity, meanLuma, commitCalibration } from './cv/skin.js';

export const ANALYSIS_W = 256;
export const ANALYSIS_H = 192;

const START_TIMEOUT_MS = 8000;
const COOLDOWN_MS = 900;
const TEMPORAL_MS = 420;
const CALIB_MS = 900;
const VOTE_WINDOW = 7;
const VOTE_NEED = 4;

const GESTURES = new Set([
  'n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9',
  'ok', 'thumbUp', 'openBoth', 'heart', 'pray', 'antlers', 'wave', 'burst',
]);

/**
 * @param {{holdMs?:number, sensitivity?:number, maxAnalysisFps?:number, maxHands?:number, mirror?:boolean}} [options]
 */
export function createHandSensor(options = {}) {
  const cfg = {
    holdMs: clampNum(options.holdMs, 60, 5000, 500),
    sensitivity: clampNum(options.sensitivity, 0, 1, 0.6),
    maxAnalysisFps: clampNum(options.maxAnalysisFps, 4, 60, 22),
    maxHands: clampNum(options.maxHands, 1, 2, 2),
  };

  const listeners = { state: new Set(), frame: new Set(), gesture: new Set() };
  const model = createSkinModel();
  setSkinSensitivity(model, cfg.sensitivity);

  let state = 'idle';
  let containerEl = null;
  let videoEl = null;
  let canvasEl = null;
  let ctx = null;
  let stream = null;
  let imgData = null;
  let maskBuf = null;
  let rafId = 0;
  let lastAnalysisAt = 0;
  let lastCost = 0;
  let paused = true;
  let mapInfo = null;

  // temporal state
  const hist = [];
  const motion = [];
  const idHist = [];
  let stableId = null;
  let hold = 0;
  let armed = true;
  let lastFired = null;
  let lastFiredAt = 0;
  let lastTickAt = 0;
  let lastFrame = null;
  let calib = null;
  let armedFrames = 0;
  let fpsMark = 0;
  let fpsFrames = 0;
  let stats = { frames: 0, avgCost: 0, fps: 0, lastAt: 0 };

  const sensor = {
    mount,
    start,
    stop,
    calibrate,
    setHoldMs,
    setSensitivity,
    on,
    dispose,
    get state() {
      return state;
    },
    get stats() {
      return { ...stats, cost: lastCost };
    },
    get analysisSize() {
      return { width: ANALYSIS_W, height: ANALYSIS_H };
    },
  };
  return sensor;

  // -------------------------------------------------------------------------
  // events
  // -------------------------------------------------------------------------
  function emit(type, payload) {
    const set = listeners[type];
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (err) {
        // A consumer bug must not kill the sensor loop.
        if (typeof console !== 'undefined') console.error('[hand] listener failed', err);
      }
    }
  }

  function on(type, cb) {
    if (!listeners[type] || typeof cb !== 'function') return () => {};
    listeners[type].add(cb);
    return () => listeners[type].delete(cb);
  }

  function setState(next, reason, detail) {
    if (state === next && !reason) return;
    state = next;
    emit('state', { state, reason: reason || null, detail: detail || null });
  }

  // -------------------------------------------------------------------------
  // mount / dispose
  // -------------------------------------------------------------------------
  function mount(el) {
    if (!el) throw new TypeError('createHandSensor().mount(container) needs an element');
    if (containerEl === el && videoEl) return { video: videoEl, canvas: canvasEl };
    teardownDom();

    containerEl = el;
    videoEl = document.createElement('video');
    videoEl.muted = true;
    videoEl.defaultMuted = true;
    videoEl.playsInline = true;
    videoEl.setAttribute('muted', '');
    videoEl.setAttribute('playsinline', '');
    videoEl.autoplay = true;
    videoEl.className = 'hand-sensor-video';
    // The sensor owns the mirror so the coordinates it reports are already in
    // display space; consumers must not flip again.
    videoEl.style.cssText =
      'display:block;width:100%;height:100%;object-fit:cover;transform:scaleX(-1);pointer-events:none;background:transparent;';

    canvasEl = document.createElement('canvas');
    canvasEl.width = ANALYSIS_W;
    canvasEl.height = ANALYSIS_H;
    canvasEl.className = 'hand-sensor-canvas';
    canvasEl.style.cssText = 'display:none;';

    el.appendChild(videoEl);
    el.appendChild(canvasEl);

    ctx = canvasEl.getContext('2d', { willReadFrequently: true, alpha: false });
    imgData = null;
    maskBuf = new Uint8Array(ANALYSIS_W * ANALYSIS_H);
    if (state !== 'idle') setState('idle', null, 'remounted');
    return { video: videoEl, canvas: canvasEl };
  }

  function teardownDom() {
    stop();
    if (videoEl && videoEl.parentNode) videoEl.parentNode.removeChild(videoEl);
    if (canvasEl && canvasEl.parentNode) canvasEl.parentNode.removeChild(canvasEl);
    videoEl = null;
    canvasEl = null;
    ctx = null;
    containerEl = null;
  }

  // -------------------------------------------------------------------------
  // start / stop
  // -------------------------------------------------------------------------
  async function start() {
    if (state === 'ready') return { ok: true };
    if (state === 'requesting') return { ok: false, reason: 'notReadable' };
    if (!containerEl || !videoEl) return fail('error', 'notReadable', 'mount() first');

    const guard = mediaGuard();
    if (guard) return fail(guard.state, guard.reason, guard.detail);

    setState('requesting');
    let pending = null;
    try {
      pending = navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      stream = await withTimeout(pending, START_TIMEOUT_MS);
    } catch (err) {
      // A timed-out request can still land later; drop it so the camera light
      // does not stay on.
      if (pending && typeof pending.then === 'function') {
        pending.then((s) => s && s.getTracks().forEach((t) => t.stop())).catch(() => {});
      }
      const mapped = mapError(err);
      return fail(mapped.state, mapped.reason, err && err.message);
    }

    videoEl.srcObject = stream;
    try {
      await videoEl.play();
    } catch (err) {
      // Autoplay can be refused before a user gesture; the element may still
      // render frames, so only surface it as detail.
      setState(state, null, 'autoplay-blocked');
    }
    await waitForVideo(videoEl, 800);

    resetTemporal();
    paused = false;
    setState('ready');
    rafId = requestAnimationFrame(loop);
    return { ok: true };
  }

  function stop() {
    haltStream();
    if (state !== 'idle') setState('idle', null, 'stopped');
    return undefined;
  }

  /** Tear down capture without touching the public state (used by fail()). */
  function haltStream() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    paused = true;
    if (stream) {
      for (const t of stream.getTracks()) {
        try {
          t.stop();
        } catch (_) {}
      }
      stream = null;
    }
    if (videoEl) {
      try {
        videoEl.pause();
      } catch (_) {}
      videoEl.srcObject = null;
    }
    resetTemporal();
  }

  function dispose() {
    teardownDom();
    for (const k of Object.keys(listeners)) listeners[k].clear();
    state = 'idle';
  }

  function fail(nextState, reason, detail) {
    haltStream(); // no frames after a failed start, including a half-open stream
    setState(nextState, reason, detail || null);
    return { ok: false, reason };
  }

  function mediaGuard() {
    if (typeof navigator === 'undefined') return { state: 'error', reason: 'noMediaDevices' };
    if (location.protocol === 'file:') return { state: 'error', reason: 'fileProtocol' };
    if (window.isSecureContext === false) return { state: 'error', reason: 'insecureContext' };
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return { state: 'unavailable', reason: 'noMediaDevices' };
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // settings
  // -------------------------------------------------------------------------
  function setHoldMs(ms) {
    cfg.holdMs = clampNum(ms, 60, 5000, cfg.holdMs);
    hold = Math.min(hold, 0.999);
    return undefined;
  }

  function setSensitivity(s) {
    cfg.sensitivity = clampNum(s, 0, 1, cfg.sensitivity);
    setSkinSensitivity(model, cfg.sensitivity);
    return undefined;
  }

  // -------------------------------------------------------------------------
  // calibration
  // -------------------------------------------------------------------------
  function calibrate() {
    return new Promise((resolve) => {
      if (state !== 'ready') {
        resolve({ ok: false, reason: 'notReadable' });
        return;
      }
      calib = { cb: 0, cr: 0, n: 0, end: performance.now() + CALIB_MS, resolve };
      emit('state', { state, reason: null, detail: 'calibrating' });
    });
  }

  function sampleCalibration() {
    const last = lastFrame;
    const palm = last && last.palms[0];
    if (!palm || !imgData) return;
    const rgba = imgData.data;
    const cx = palm.x * ANALYSIS_W;
    const cy = palm.y * ANALYSIS_H;
    const rx = Math.max(4, palm.r * ANALYSIS_W * 0.62);
    const ry = Math.max(4, palm.r * ANALYSIS_W * 0.62);
    for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(ANALYSIS_H, cy + ry); y += 2) {
      for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(ANALYSIS_W, cx + rx); x += 2) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        if (dx * dx + dy * dy > 1) continue;
        const p = (y * ANALYSIS_W + x) * 4;
        const r = rgba[p];
        const g = rgba[p + 1];
        const b = rgba[p + 2];
        calib.cb += (((-43 * r - 85 * g + 128 * b) >> 8) + 128) & 255;
        calib.cr += (((128 * r - 107 * g - 21 * b) >> 8) + 128) & 255;
        calib.n++;
      }
    }
  }

  function finishCalibration(now) {
    if (!calib || now < calib.end) return false;
    const done = calib;
    calib = null;
    const ok = done.n > 120 && commitCalibration(model, done);
    setSkinSensitivity(model, cfg.sensitivity);
    done.resolve(ok ? { ok: true } : { ok: false, reason: 'moveIntoFrame' });
    emit('state', { state, reason: null, detail: ok ? 'calibrated' : 'calibration-failed' });
    return true;
  }

  // -------------------------------------------------------------------------
  // frame loop
  // -------------------------------------------------------------------------
  function loop(now) {
    rafId = requestAnimationFrame(loop);
    if (paused) return;
    const minGap = 1000 / cfg.maxAnalysisFps;
    if (lastAnalysisAt && now - lastAnalysisAt < minGap - 1.5) return;
    const dt = lastAnalysisAt ? Math.min(120, now - lastAnalysisAt) : minGap;
    lastAnalysisAt = now;
    const t0 = performance.now();
    try {
      analyze(now, dt);
    } catch (err) {
      lastCost = performance.now() - t0;
      if (typeof console !== 'undefined') console.error('[hand] frame failed', err);
      return;
    }
    lastCost = performance.now() - t0;
    stats.frames++;
    stats.avgCost += (lastCost - stats.avgCost) * 0.1;
    fpsFrames++;
    if (!fpsMark) fpsMark = now;
    if (now - fpsMark >= 500) {
      stats.fps = (fpsFrames * 1000) / (now - fpsMark);
      stats.lastAt = now;
      fpsMark = now;
      fpsFrames = 0;
    }
  }

  function analyze(now, dt) {
    const v = videoEl;
    if (!v || v.readyState < 2 || !v.videoWidth) return;
    if (!ctx) return;

    const c = ctx;
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    // Mirror into the analysis buffer so every downstream x is display-space.
    c.translate(ANALYSIS_W, 0);
    c.scale(-1, 1);
    c.drawImage(v, 0, 0, ANALYSIS_W, ANALYSIS_H);
    c.restore();

    // One getImageData per frame is unavoidable in Canvas2D; everything else
    // reuses buffers.
    imgData = c.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H);
    const n = ANALYSIS_W * ANALYSIS_H;
    applySkin(imgData.data, n, maskBuf, model);

    const det = classifyMask(
      { data: maskBuf, width: ANALYSIS_W, height: ANALYSIS_H },
      { maxHands: cfg.maxHands }
    );

    mapInfo = computeMapping();
    const palms = det.palms.map((p) => project(p.x, p.y, p.r));
    const tips = det.fingerTips.map((t) => {
      const pt = project(t.x, t.y, 0);
      return { name: t.name, x: pt.x, y: pt.y, angle: t.angle, extended: !!t.extended };
    });

    const luma = meanLuma(imgData.data, n, 24);
    let hint = det.hint;
    if (!hint && luma < 34) hint = 'tooDark';

    const voted = vote(det.candidate, now);
    const temporal = temporalGesture(voted, palms, now);

    // hold progress
    if (voted && voted === stableId) {
      hold = Math.min(1, hold + dt / cfg.holdMs);
    } else if (voted !== stableId) {
      stableId = voted;
      hold = 0;
    } else if (!voted) {
      hold = 0;
    }

    let fired = null;
    if (temporal) {
      fired = temporal;
    } else if (voted && hold >= 1 && armed && now >= lastFiredAt + COOLDOWN_MS) {
      fired = { type: voted, confidence: 1 };
    }
    if (fired) {
      lastFired = fired.type;
      lastFiredAt = now;
      armed = false;
      hold = 1;
      emit('gesture', {
        type: fired.type,
        confidence: Math.max(0.3, Math.min(1, det.confidence || fired.confidence || 0.6)),
        hands: det.hands >= 2 ? 2 : 1,
        at: now,
      });
    }
    // Re-arm once the pose has been released (candidate gone or different).
    if (!armed && (voted === null || voted !== lastFired)) {
      if (!armedFrames) armedFrames = 0;
      armedFrames++;
      if (armedFrames >= 2) {
        armed = true;
        armedFrames = 0;
        hold = 0;
      }
    } else if (armed) {
      armedFrames = 0;
    }

    if (calib) {
      sampleCalibration();
      finishCalibration(now);
    }

    const frame = {
      ts: now,
      tracking: det.hands > 0,
      palms,
      fingerTips: tips,
      hands: det.hands > 1 ? 2 : det.hands > 0 ? 1 : 0,
      candidate: voted || stableId,
      holdProgress: +hold.toFixed(3),
      hint: hint || (hold > 0.35 && stableId ? 'steady' : null),
    };
    lastFrame = frame;
    emit('frame', frame);
  }


  // -------------------------------------------------------------------------
  // voting + temporal gestures
  // -------------------------------------------------------------------------
  function vote(id, now) {
    hist.push({ id: id && GESTURES.has(id) ? id : null, t: now });
    while (hist.length > VOTE_WINDOW) hist.shift();
    const counts = new Map();
    for (const h of hist) {
      if (h.id) counts.set(h.id, (counts.get(h.id) || 0) + 1);
    }
    let best = null;
    let bestN = 0;
    for (const [k, v] of counts) {
      if (v > bestN) {
        bestN = v;
        best = k;
      }
    }
    const need = Math.min(VOTE_NEED, hist.length);
    return bestN >= need ? best : null;
  }

  function temporalGesture(voted, palms, now) {
    motion.push({ t: now, x: palms.length === 1 ? palms[0].x : null, id: voted });
    while (motion.length && now - motion[0].t > TEMPORAL_MS) motion.shift();

    // wave: open palm swishing left-right, >=3 direction changes in the window
    if (voted === 'n5' && palms.length === 1) {
      const xs = motion.filter((m) => m.id === 'n5' && m.x != null);
      let changes = 0;
      let dir = 0;
      let prev = null;
      for (const m of xs) {
        if (prev == null) {
          prev = m.x;
          continue;
        }
        const d = m.x - prev;
        if (Math.abs(d) < 0.012) continue;
        const nd = d > 0 ? 1 : -1;
        if (dir && nd !== dir) changes++;
        dir = nd;
        prev = m.x;
      }
      if (changes >= 3) {
        motion.length = 0;
        if (armed && now >= lastFiredAt + COOLDOWN_MS) return { type: 'wave', confidence: 0.8 };
      }
    }

    // burst: fist then open, inside the window
    const tail = idHist.filter((h) => now - h.t <= TEMPORAL_MS);
    let fistAt = -1;
    for (let i = tail.length - 1; i >= 0; i--) {
      if (tail[i].id === 'n0') {
        fistAt = tail[i].t;
        break;
      }
    }
    if (voted) idHist.push({ id: voted, t: now });
    while (idHist.length > 24) idHist.shift();
    if (voted === 'n5' && fistAt > 0 && now - fistAt >= 120) {
      if (armed && now >= lastFiredAt + COOLDOWN_MS) {
        idHist.length = 0;
        return { type: 'burst', confidence: 0.75 };
      }
    }
    return null;
  }

  function resetTemporal() {
    hist.length = 0;
    motion.length = 0;
    idHist.length = 0;
    stableId = null;
    hold = 0;
    armed = true;
    armedFrames = 0;
    lastFired = null;
    lastFrame = null;
    lastAnalysisAt = 0;
  }

  // -------------------------------------------------------------------------
  // coordinates: analysis buffer -> container display box
  // -------------------------------------------------------------------------
  function computeMapping() {
    if (!containerEl || !videoEl) return null;
    const rect = containerEl.getBoundingClientRect();
    const vw = videoEl.videoWidth || ANALYSIS_W;
    const vh = videoEl.videoHeight || ANALYSIS_H;
    if (!rect.width || !rect.height) return null;
    // object-fit: cover on the <video>; the analysis canvas has the same aspect
    // as the video, so the same crop applies to the analysis buffer.
    const scale = Math.max(rect.width / vw, rect.height / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    return { rect, dw, dh, ox: (rect.width - dw) / 2, oy: (rect.height - dh) / 2 };
  }

  function project(nx, ny, nr) {
    const m = mapInfo;
    if (!m) return { x: nx, y: ny, r: nr || 0 };
    const x = (m.ox + nx * m.dw) / m.rect.width;
    const y = (m.oy + ny * m.dh) / m.rect.height;
    return { x: clamp01(x), y: clamp01(y), r: nr ? (nr * m.dw) / m.rect.width : 0 };
  }
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampNum(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      const err = new Error('getUserMedia timed out');
      err.name = 'TimeoutError';
      reject(err);
    }, ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

function mapError(err) {
  const name = (err && err.name) || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return { state: 'denied', reason: 'permissionDenied' };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return { state: 'unavailable', reason: 'noDevice' };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return { state: 'unavailable', reason: 'notReadable' };
  }
  if (name === 'TimeoutError') return { state: 'error', reason: 'timeout' };
  return { state: 'error', reason: 'notReadable' };
}

function waitForVideo(video, ms) {
  if (video.videoWidth) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t0 = performance.now();
    const tick = () => {
      if (video.videoWidth || performance.now() - t0 > ms) resolve(!!video.videoWidth);
      else requestAnimationFrame(tick);
    };
    tick();
  });
}

