/**
 * core/photo-layout.js — 散开态里"照片卡"的位置（纯逻辑，无 DOM）。
 *
 * 目标：
 *   - 明显区别于粒子：有真实尺寸、边框、投影、轻微旋转，错落有致；
 *   - 不互相叠死：中心距 + 外扩矩形做拒绝采样；
 *   - 不压住标题、不压住底部操作区（这两块在手机上很宝贵）；
 *   - 每张卡带一点深度 z（0.75..1.2），用来做视差与错峰淡入顺序。
 */

import { clamp } from './math.js';

// 12 个锚点：任何 k<=12 的子集都能挑到相对分散的一张网
const ANCHORS = [
  [0.26, 0.3], [0.72, 0.24], [0.24, 0.66], [0.76, 0.64],
  [0.5, 0.45], [0.13, 0.48], [0.87, 0.46], [0.5, 0.8],
  [0.5, 0.17], [0.14, 0.84], [0.88, 0.82], [0.62, 0.52],
];

export const MAX_PHOTOS = 12;

/**
 * @param {number} count 照片数（0..12）
 * @param {number} w 舞台 CSS 宽
 * @param {number} h 舞台 CSS 高
 * @param {object} rng createRng()
 * @param {{avoid?: Array<{x:number,y:number,w:number,h:number}>, seed?: number}} [opts]
 */
export function photoLayout(count, w, h, rng, opts = {}) {
  const n = clamp(Math.round(count), 0, MAX_PHOTOS);
  if (n === 0) return [];

  const avoid = Array.isArray(opts.avoid) ? opts.avoid : [];
  const short = Math.min(w, h);
  const base = clamp(short * 0.225, 74, 196);
  const pad = Math.round(Math.min(w, h) * 0.018);

  const cards = [];
  const start = rng.int(0, ANCHORS.length - 1);
  const stride = 5; // 与 12 互质，取子集时天然散开
  const order = [];
  for (let i = 0; i < n; i++) order.push((start + i * stride) % ANCHORS.length);

  for (let i = 0; i < n; i++) {
    const portrait = rng.next() < 0.68;
    const z = rng.range(0.78, 1.2);
    const s = base * z * rng.range(0.9, 1.1);
    let cw = portrait ? s * 0.78 : s * 1.14;
    let ch = portrait ? s * 1.02 : s * 0.855;
    // 竖屏手机上限制单卡宽度，保证两张能并排
    const maxW = w * 0.42;
    if (cw > maxW) {
      const k = maxW / cw;
      cw *= k;
      ch *= k;
    }

    const ax = ANCHORS[order[i]][0];
    const ay = ANCHORS[order[i]][1];
    // 把 avoid 矩形按"卡片自己的半径"膨胀，这样推的是卡片中心而不是一个点
    const inflated = avoid.map((a) => ({ x: a.x, y: a.y, w: a.w + cw, h: a.h + ch }));
    let best = null;
    let bestScore = Infinity;
    for (let attempt = 0; attempt < 48; attempt++) {
      const jitter = attempt === 0 ? 0 : 0.055;
      // 先做一次"硬推出"（标题区/操作区不能被压住），再夹进舞台内
      const pushed = nudgeOut(ax * w + rng.range(-jitter, jitter) * w, ay * h + rng.range(-jitter, jitter) * h, inflated, 12);
      const x = clamp(pushed[0], pad + cw / 2, w - pad - cw / 2);
      const y = clamp(pushed[1], pad + ch / 2, h - pad - ch / 2);
      const cand = { x, y, w: cw, h: ch, rot: rng.range(-0.06, 0.06), z, delay: 0 };
      const score = penalty(cand, cards, 16) + penalty(cand, avoid, 12) * 2.5;
      if (score < bestScore) {
        bestScore = score;
        best = cand;
      }
      if (score <= 0) break;
    }
    if (!best) continue;
    cards.push(best);
  }

  // 错峰淡入的 delay 归一化到 0..1（远的先出）
  const sorted = cards.slice().sort((a, b) => a.z - b.z || a.x - b.x);
  sorted.forEach((c, i) => {
    c.delay = (sorted.length === 1 ? 0 : i / (sorted.length - 1)) * 0.8 + rng.range(0, 0.2);
  });

  return cards;
}

/** 把点推出一组矩形（矩形 x/y 为中心点），只推最小位移的那一侧。 */
function nudgeOut(px, py, rects, pad) {
  let x = px;
  let y = py;
  for (let iter = 0; iter < 3; iter++) {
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

/** 重叠惩罚：0 表示完全没压到，越大越糟。rect 的 x/y 是中心点。 */
function penalty(cand, list, extra) {
  let sum = 0;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    const ox = (cand.w + o.w) / 2 + extra - Math.abs(cand.x - o.x);
    const oy = (cand.h + o.h) / 2 + extra - Math.abs(cand.y - o.y);
    if (ox > 0 && oy > 0) sum += (ox * oy) / (cand.w * cand.h);
  }
  return sum;
}
