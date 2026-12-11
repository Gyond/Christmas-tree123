/**
 * core/gesture-gate.js — 姿态 → 状态切换的唯一闸门（纯逻辑，可在 node 里单测）。
 *
 * 为什么还要在 sensor 之上再加一层：
 *   sensor 的 hold/vote 解决的是"单帧抖动"，但真正的产品语义是
 *   "稳定保持一段时间 + 切换后冷却 + 画面质量不够时不许动"。
 *   把这三条集中在一个可单测的对象里，sim（键盘）和真实摄像头走同一条判定路径，
 *   行为才能完全一致。
 *
 * 判定规则：
 *   - 必须 present 且 quality 不是 blocked（tooDark / backlit / 丢手）；
 *   - 同一个姿态连续保持 >= holdMs，且至少 minFrames 帧；
 *   - sensor 自己已经跑满 holdProgress(>=0.98) 时直接视为满足（避免双重去抖把延迟翻倍）；
 *   - 每次切换后 cooldownMs 内不再切换；
 *   - 姿态中断 → 计时清零，但**不改变**已经确认的姿态（画面不会卡在半途）。
 */

export const POSE = { FIST: 'fist', OPEN: 'open' };

export function createGestureGate(opts = {}) {
  let holdMs = opts.holdMs != null ? opts.holdMs : 300;
  const cooldownMs = opts.cooldownMs != null ? opts.cooldownMs : 800;
  const minFrames = opts.minFrames != null ? opts.minFrames : 3;
  const minConfidence = opts.minConfidence != null ? opts.minConfidence : 0.5;

  let candidatePose = null;
  let candidateSince = 0;
  let candidateFrames = 0;
  let confirmed = null;
  let cooldownUntil = -Infinity;
  let lastNow = -Infinity;

  function reset(now) {
    candidatePose = null;
    candidateSince = 0;
    candidateFrames = 0;
    confirmed = null;
    cooldownUntil = -Infinity;
    lastNow = now != null ? now : -Infinity;
  }

  /**
   * @param {number} now 毫秒
   * @param {{present:boolean, pose:'fist'|'open'|null, confidence:number, quality:'ok'|'dark'|'backlit'|'blocked', progress?:number}} input
   * @returns {{changed:boolean, pose:string|null, progress:number, blocked:string|null}}
   */
  function update(now, input) {
    const dt = now - lastNow;
    lastNow = now;
    if (!isFinite(dt) || dt < 0) {
      // 时钟回退：不信任这一帧，重置计时
      candidateSince = now;
      candidateFrames = 0;
    }

    const blocked = input == null ? 'noInput'
      : !input.present ? 'absent'
        : input.quality === 'blocked' || input.quality === 'dark' || input.quality === 'backlit' ? input.quality
          : input.pose == null ? 'noPose'
            : input.confidence != null && input.confidence < minConfidence ? 'lowConfidence'
              : null;

    if (blocked) {
      candidatePose = null;
      candidateSince = now;
      candidateFrames = 0;
      return { changed: false, pose: confirmed, progress: 0, blocked };
    }

    if (input.pose !== candidatePose) {
      candidatePose = input.pose;
      candidateSince = now;
      candidateFrames = 0;
    }
    candidateFrames++;

    const held = now - candidateSince;
    const sensorDone = input.progress != null && input.progress >= 0.98;
    const stable = sensorDone || (held >= holdMs && candidateFrames >= minFrames);
    const progress = sensorDone ? 1 : Math.min(1, holdMs > 0 ? held / holdMs : 1);

    if (!stable) return { changed: false, pose: confirmed, progress, blocked: null };
    if (now < cooldownUntil) return { changed: false, pose: confirmed, progress, blocked: 'cooldown' };
    if (confirmed === candidatePose) return { changed: false, pose: confirmed, progress, blocked: null };

    confirmed = candidatePose;
    cooldownUntil = now + cooldownMs;
    // 切换后重新计时：避免一直握拳导致"下一次张开"被立刻连发
    candidateSince = now;
    candidateFrames = 0;
    return { changed: true, pose: confirmed, progress: 1, blocked: null };
  }

  return {
    update,
    reset,
    get pose() {
      return confirmed;
    },
    get cooldownUntil() {
      return cooldownUntil;
    },
    setHoldMs(ms) {
      const v = Math.round(Number(ms));
      if (isFinite(v)) holdMs = Math.max(120, Math.min(1200, v));
      return holdMs;
    },
  };
}
