/**
 * core/state.js — 会话状态机（纯逻辑，可在 node 里单测）。
 *
 * 语义（对应产品需求）：
 *   - 第一次「握拳」= 正式开场（ceremony effect），树保持不动但开始点灯；
 *   - 「张开」= 从树散开铺满全屏；
 *   - 散开后「握拳」= 重新汇聚成树；
 *   - 开场前「张开」不触发任何事（避免误触一进页面就散）。
 *
 * 这里只产出"发生了什么"，具体视觉由 app/timeline.js 消费 effects 播放。
 */

export const MODE = { TREE: 'tree', SCATTER: 'scatter' };
export const CEREMONY_MS = 3400;

export function createSession() {
  return {
    started: false,
    startedAt: 0,
    mode: MODE.TREE,
    ceremonyStart: -1,
    ceremonyDone: false,
    pose: null,
    toggles: 0,
    everScattered: false,
    photoCount: 0,
  };
}

/**
 * @param {ReturnType<typeof createSession>} s
 * @param {'fist'|'open'|null} pose
 * @param {number} now
 * @returns {Array<{type:string}>}
 */
export function applyPose(s, pose, now) {
  const effects = [];
  if (pose === 'fist') {
    if (!s.started) {
      s.started = true;
      s.startedAt = now;
      s.ceremonyStart = now;
      s.ceremonyDone = false;
      s.pose = 'fist';
      effects.push({ type: 'ceremony' });
    } else if (s.mode === MODE.SCATTER) {
      s.mode = MODE.TREE;
      s.pose = 'fist';
      s.toggles++;
      effects.push({ type: 'gather' });
    } else {
      s.pose = 'fist';
    }
  } else if (pose === 'open') {
    if (s.started && s.mode === MODE.TREE) {
      s.mode = MODE.SCATTER;
      s.pose = 'open';
      s.toggles++;
      s.everScattered = true;
      effects.push({ type: 'scatter' });
    } else {
      s.pose = s.started ? 'open' : null;
    }
  }
  return effects;
}

/** 每帧推进一次；开场动画结束时返回 ceremonyEnd。 */
export function tick(s, now) {
  const effects = [];
  if (s.ceremonyStart >= 0 && !s.ceremonyDone && now - s.ceremonyStart >= CEREMONY_MS) {
    s.ceremonyDone = true;
    s.ceremonyStart = -1;
    effects.push({ type: 'ceremonyEnd' });
  }
  return effects;
}

/** 开场进度 0..1（-1 表示还没开始 / 已经结束很久）。 */
export function ceremonyProgress(s, now) {
  if (s.ceremonyStart < 0) return s.ceremonyDone ? 2 : -1;
  return Math.max(0, Math.min(2, (now - s.ceremonyStart) / CEREMONY_MS));
}

/**
 * 灯点点亮曲线：ignite 越小越先亮（底层灯串先着），整串在 ~3.1s 内扫完。
 * 返回 0..1；1 表示已点亮。开场结束（progress=2）恒为 1。
 */
export function igniteWave(progress, ignite) {
  if (progress >= 2) return 1;
  if (progress <= 0) return 0;
  const t = clamp01((progress - ignite * 0.5) / 0.42);
  return t * t * (3 - 2 * t);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
