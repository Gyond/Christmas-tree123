/**
 * core/math.js — 纯数值工具（无 DOM，可在 node 里直接单测）。
 *
 * 这里的函数被三处复用：粒子物理、布局、渲染。凡是"动画手感"相关的常数
 * 都集中在各调用处的 env 里，不散落在这个文件。
 */

export const TAU = Math.PI * 2;

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (b === a ? 0 : clamp01((v - a) / (b - a)));

/** 三次平滑；t 会被夹到 0..1。 */
export function smoothstep(e0, e1, x) {
  const span = e1 - e0 || 1e-6;
  const t = clamp01((x - e0) / span);
  return t * t * (3 - 2 * t);
}

export function smootherstep(e0, e1, x) {
  const span = e1 - e0 || 1e-6;
  const t = clamp01((x - e0) / span);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);
export const easeInOutCubic = (t) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
export function easeOutBack(t, s = 1.70158) {
  const x = clamp01(t) - 1;
  return 1 + (s + 1) * x * x * x + s * x * x;
}

/**
 * 半隐式弹簧积分（位置 + 速度各一步）。
 * 用 zeta 控阻尼：0.6~0.7 有明显回弹，0.9~1 接近临界阻尼。
 * 返回写入 out 数组 [pos, vel]，避免每帧分配对象。
 */
export function stepSpring(out, pos, vel, target, omega, zeta, dt) {
  const f = 1 + 2 * dt * zeta * omega;
  const oo = omega * omega;
  const hoo = dt * oo;
  const hhoo = dt * hoo;
  const inv = 1 / (f + hhoo);
  out[0] = (f * pos + dt * vel + hhoo * target) * inv;
  out[1] = (vel + hoo * (target - pos)) * inv;
  return out;
}

/** 指数衰减系数：把"每秒衰减率"换成"本帧保留比例"。 */
export const damp = (rate, dt) => Math.exp(-rate * dt);

/** 五角星外轮廓顶点（10 个点：外/内交替），起点在正上方。 */
export function starPolygon(cx, cy, r, innerRatio = 0.4, rotation = -Math.PI / 2) {
  const pts = [];
  const n = 5;
  for (let i = 0; i < n * 2; i++) {
    const ang = rotation + (i * Math.PI) / n;
    const rr = i % 2 === 0 ? r : r * innerRatio;
    pts.push({ x: cx + Math.cos(ang) * rr, y: cy + Math.sin(ang) * rr });
  }
  return pts;
}

/** 折线周长（用于按弧长均匀取点）。 */
export function polylineLength(pts, closed = true) {
  let len = 0;
  const n = pts.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    len += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return len;
}

/** 沿闭合折线按弧长比例 t∈[0,1) 取点。 */
export function pointOnPolyline(pts, t) {
  const n = pts.length;
  const total = polylineLength(pts, true);
  let want = ((t % 1) + 1) % 1 * total;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (want <= seg || i === n - 1) {
      const k = seg === 0 ? 0 : want / seg;
      return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) };
    }
    want -= seg;
  }
  return { x: pts[0].x, y: pts[0].y };
}

/** 便宜的伪随机噪声（同输入同输出，用于静态扰动）。 */
export function hashNoise(x, y = 0) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 把两个矩形是否相交的边长重叠量算出来（照片排布用）。 */
export function overlapArea(a, b) {
  const ox = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2);
  const oy = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2);
  if (ox <= 0 || oy <= 0) return 0;
  return ox * oy;
}
