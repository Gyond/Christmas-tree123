/**
 * core/rng.js — 确定性随机数。
 *
 * 布局与 QA 都必须可复现：同一个 seed 在任何机器、任何视口上都给出同一组
 * 位置。mulberry32 足够快（布局只在 resize 时跑一次），且状态只有 32 位。
 */

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 字符串 → 32 位种子（FNV-1a）。 */
export function hashSeed(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function createRng(seed = 20251225) {
  const next = mulberry32(typeof seed === 'string' ? hashSeed(seed) : seed);
  return {
    next,
    /** [lo, hi) 均匀分布。 */
    range(lo, hi) {
      return lo + (hi - lo) * next();
    },
    /** 整数 [lo, hi] 闭区间。 */
    int(lo, hi) {
      return lo + Math.floor(next() * (hi - lo + 1));
    },
    pick(arr) {
      return arr[Math.floor(next() * arr.length) % arr.length];
    },
    /** 近似正态（Irwin–Hall，4 次求和），均值 0、标准差 ~0.577。 */
    gauss() {
      return (next() + next() + next() + next() - 2) * 0.8660254;
    },
    /** 圆盘内均匀取点（返回相对半径 0..1）。 */
    disc() {
      return Math.sqrt(next());
    },
    sign() {
      return next() < 0.5 ? -1 : 1;
    },
    fork(salt) {
      return createRng((hashSeed(String(salt)) ^ Math.floor(next() * 0xffffffff)) >>> 0);
    },
  };
}
