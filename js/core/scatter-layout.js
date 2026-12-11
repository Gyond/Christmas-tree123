/**
 * core/scatter-layout.js — 散开态的目标位置（纯几何，无 DOM）。
 *
 * 不是均匀噪声：整屏由三层叠出来 ——
 *   1. 一条斜向的"银河带"（62%）：从屏幕左下到右上，主角；
 *   2. 若干团星云（26%）：16 个抖动网格锚点 + 高斯散布，制造疏密；
 *   3. 四角星尘（12%）：保证四个角落不空，但密度明显低于中心。
 *
 * 照片卡占用的矩形会被"推开"（粒子不会压在照片上），
 * 角度排序配对让粒子从树形散开时呈放射状而不是交叉乱飞。
 */

import { TONE, ROLE } from './palette.js';
import { clamp, clamp01, hashNoise } from './math.js';

/**
 * 把一个点推出一组矩形（矩形用中心点 + 宽高）。
 * 只推最小位移的那一侧，迭代 2 次以处理走廊。
 */
export function pushOutOfRects(px, py, rects, pad) {
  let x = px;
  let y = py;
  for (let iter = 0; iter < 2; iter++) {
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      const hw = r.w / 2 + pad;
      const hh = r.h / 2 + pad;
      const dx = x - r.x;
      const dy = y - r.y;
      if (Math.abs(dx) < hw && Math.abs(dy) < hh) {
        const pushX = hw - Math.abs(dx);
        const pushY = hh - Math.abs(dy);
        if (pushX < pushY) x += (dx < 0 ? -1 : 1) * pushX;
        else y += (dy < 0 ? -1 : 1) * pushY;
      }
    }
  }
  return [x, y];
}

/**
 * @param {number} count
 * @param {number} w
 * @param {number} h
 * @param {object} rng
 * @param {{photoRects?: Array<{x:number,y:number,w:number,h:number}>, tree?: {x:Float32Array,y:Float32Array,count:number}, centerX?: number, centerY?: number}} [opts]
 */
export function buildScatter(count, w, h, rng, opts = {}) {
  const photoRects = opts.photoRects || [];
  const tree = opts.tree || null;
  const centerX = opts.centerX != null ? opts.centerX : w * 0.5;
  const centerY = opts.centerY != null ? opts.centerY : h * 0.52;
  const pad = Math.round(Math.min(w, h) * 0.02);
  const photoPad = Math.round(Math.min(w, h) * 0.016);

  const nBand = Math.round(count * 0.62);
  const nHaze = Math.round(count * 0.26);
  const nCorner = Math.max(0, count - nBand - nHaze);

  // 星云锚点：4×4 抖动网格，按 stride 取子集，避免每次都一样
  const anchors = [];
  const cols = [0.13, 0.37, 0.63, 0.87];
  const rows = [0.14, 0.37, 0.63, 0.87];
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < cols.length; c++) {
      anchors.push([cols[c] + rng.range(-0.05, 0.05), rows[r] + rng.range(-0.05, 0.05)]);
    }
  }
  const corners = [
    [0.1, 0.12], [0.9, 0.1], [0.09, 0.88], [0.91, 0.9],
  ];

  const raw = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) {
    let nx;
    let ny;
    if (i < nBand) {
      // 斜向银河带：从左下 0.14,0.74 到右上 0.88,0.3
      const t = (i + rng.next()) / nBand;
      const bx = 0.14 + t * 0.74;
      const by = 0.74 - t * 0.44;
      const sigma = 0.1 + 0.06 * Math.sin(t * Math.PI * 1.6);
      nx = bx + rng.gauss() * sigma * 1.25;
      ny = by + rng.gauss() * sigma;
    } else if (i < nBand + nHaze) {
      const a = anchors[(rng.int(0, anchors.length - 1) * 7 + 3) % anchors.length];
      const a2 = anchors[rng.int(0, anchors.length - 1)];
      const mix = rng.next() < 0.55 ? a : a2;
      const s = rng.range(0.055, 0.115);
      nx = mix[0] + rng.gauss() * s;
      ny = mix[1] + rng.gauss() * s;
    } else {
      const c = corners[rng.int(0, 3)];
      nx = c[0] + rng.gauss() * 0.085;
      ny = c[1] + rng.gauss() * 0.085;
    }
    // 轻微的边界内卷，避免一整排粒子贴边
    nx = clamp01(nx);
    ny = clamp01(ny);
    let x = pad + nx * (w - pad * 2);
    let y = pad + ny * (h - pad * 2);
    if (photoRects.length) {
      const pushed = pushOutOfRects(x, y, photoRects, photoPad);
      x = pushed[0];
      y = pushed[1];
    }
    raw[i * 2] = clamp(x, pad, w - pad);
    raw[i * 2 + 1] = clamp(y, pad, h - pad);
  }

  // ---- 角度配对：树的粒子按角度排，散开的点也按角度排，秩对应 ----------
  const order = new Int32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;

  const treeAngle = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const tx = tree && tree.x[i] != null ? tree.x[i] : centerX;
    const ty = tree && tree.y[i] != null ? tree.y[i] : centerY;
    treeAngle[i] = Math.atan2(ty - centerY, tx - centerX);
  }
  const scattered = [];
  for (let i = 0; i < count; i++) {
    scattered.push({
      i,
      a: Math.atan2(raw[i * 2 + 1] - centerY, raw[i * 2] - centerX),
      d: Math.hypot(raw[i * 2] - centerX, raw[i * 2 + 1] - centerY),
    });
  }
  scattered.sort((p, q) => p.a - q.a || p.d - q.d);

  const byAngle = new Float64Array(count);
  for (let i = 0; i < count; i++) byAngle[i] = i;
  const arr = Array.from(byAngle);
  arr.sort((p, q) => treeAngle[p] - treeAngle[q] || p - q);

  const out = {
    x: new Float32Array(count),
    y: new Float32Array(count),
    depth: new Float32Array(count),
    size: new Float32Array(count),
    tone: new Uint8Array(count),
    role: new Uint8Array(count),
    phase: new Float32Array(count),
    delay: new Float32Array(count),
    drift: new Float32Array(count),
    count,
  };

  const maxD = Math.hypot(w, h) * 0.62;
  for (let k = 0; k < count; k++) {
    const slot = arr[k];
    const src = scattered[k];
    out.x[slot] = raw[src.i * 2];
    out.y[slot] = raw[src.i * 2 + 1];
    const d = Math.hypot(out.x[slot] - centerX, out.y[slot] - centerY);
    out.delay[slot] = clamp01(d / maxD) * 0.75 + rng.range(0, 0.22);
    out.depth[slot] = clamp((out.y[slot] / h - 0.5) * 1.7 + rng.range(-0.35, 0.35), -1, 1);
    out.size[slot] = rng.range(0.5, 1.3);
    const u = rng.next();
    out.tone[slot] = u < 0.36 ? TONE.PINE : u < 0.62 ? TONE.ICE : u < 0.86 ? TONE.GOLD : u < 0.95 ? TONE.MIST : TONE.RED;
    out.role[slot] = ROLE.DUST;
    out.phase[slot] = rng.range(0, Math.PI * 2);
    out.drift[slot] = rng.range(0.35, 1.5) * (0.5 + hashNoise(slot * 0.37, 1.7) * 0.8);
  }

  return out;
}
