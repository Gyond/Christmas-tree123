/**
 * core/palette.js — 色板与 tone 语义。
 *
 * 设计基调：深色夜空 + 暖金 + 松绿 + 一点哑光圣诞红。所有颜色都是程序化
 * 生成 sprite 的输入，不引用任何图片文件；css/base.css 里的变量与此处一一
 * 对应（同名的 --c-* 变量），改色时两边一起改。
 */

/** 粒子色调 ID（Uint8Array 里存的就是这些值）。 */
export const TONE = {
  GOLD: 0,
  ICE: 1,
  PINE: 2,
  RED: 3,
  TRUNK: 4,
  STAR: 5,
  MIST: 6,
};

/** 粒子角色 ID：决定物理与渲染分支。 */
export const ROLE = {
  BODY: 0,
  EDGE: 1,
  GARLAND: 2,
  STAR: 3,
  TRUNK: 4,
  ORNAMENT: 5,
  RIM: 6,
  INNER: 7,
  DUST: 8,
};

/**
 * sprite 用的三段色：[热核, 主体, 外缘（透明）]。
 * 外缘 alpha 必须为 0，否则叠加上去会出现方块的边。
 */
export const TONE_STOPS = [
  { key: 'gold', hot: '#fff7e0', mid: '#f3c67c', edge: 'rgba(196,132,52,0)' },
  { key: 'ice', hot: '#f4fbff', mid: '#bcd9ee', edge: 'rgba(110,150,180,0)' },
  { key: 'pine', hot: '#e6f7d6', mid: '#5da87c', edge: 'rgba(28,78,56,0)' },
  { key: 'red', hot: '#ffe4d2', mid: '#d4715a', edge: 'rgba(122,40,32,0)' },
  { key: 'trunk', hot: '#cf9f68', mid: '#8a5a33', edge: 'rgba(48,28,16,0)' },
  { key: 'star', hot: '#fffdf4', mid: '#ffe6ae', edge: 'rgba(255,198,112,0)' },
  { key: 'mist', hot: 'rgba(226,242,252,0.85)', mid: 'rgba(150,186,210,0.55)', edge: 'rgba(120,160,190,0)' },
];

/** 每个 tone 的整体不透明度：松绿要压一点，否则会抢过暖金。 */
export const TONE_ALPHA = [1, 0.88, 0.8, 0.95, 0.85, 1, 0.5];

/** 每个 tone 的 sprite 尺寸（px，预渲染后缩放使用）。 */
export const TONE_SPRITE = [64, 64, 64, 64, 48, 128, 96];

/** 树体粒子的 tone 抽样表（累计权重）。 */
export const TREE_TONE_MIX = [
  { tone: TONE.PINE, w: 0.52 },
  { tone: TONE.ICE, w: 0.22 },
  { tone: TONE.GOLD, w: 0.19 },
  { tone: TONE.RED, w: 0.07 },
];

export function pickTone(rng, mix = TREE_TONE_MIX) {
  let r = rng.next();
  for (let i = 0; i < mix.length; i++) {
    r -= mix[i].w;
    if (r <= 0) return mix[i].tone;
  }
  return mix[mix.length - 1].tone;
}
