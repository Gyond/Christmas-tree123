/**
 * app/sprites.js — 预渲染 sprite（离屏 canvas）。
 *
 * 性能红线：禁止对每个粒子每帧使用 shadowBlur。所有"辉光"都由这些
 * 预渲染的径向渐变在 'lighter' 叠加混合下拼出来，绘制阶段只有 drawImage。
 *
 * 另外把"亮度档"烘进 sprite（每个 tone 6 档 alpha），这样每帧不需要
 * 每粒子改 globalAlpha —— 状态切换是 canvas 最贵的东西之一。
 */

import { TONE, TONE_STOPS, TONE_SPRITE } from '../core/palette.js';

export const ALPHA_LEVELS = 6;

function hexToRgba(hex, a) {
  if (hex.startsWith('rgba') || hex.startsWith('rgb')) {
    const m = hex.match(/rgba?\(([^)]+)\)/);
    if (!m) return `rgba(255,255,255,${a})`;
    const p = m[1].split(',').map((s) => parseFloat(s));
    return `rgba(${p[0]},${p[1]},${p[2]},${p.length > 3 ? p[3] * a : a})`;
  }
  let h = hex.replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${a})`;
}

function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

/** 径向"星点"：中心热核 → 主体 → 透明外缘。 */
export function dotSprite(size, hot, mid, edge) {
  const c = makeCanvas(size);
  const g = c.getContext('2d');
  const r = size / 2;
  const grd = g.createRadialGradient(r, r, 0, r, r, r);
  grd.addColorStop(0, hexToRgba(hot, 1));
  grd.addColorStop(0.1, hexToRgba(hot, 0.96));
  grd.addColorStop(0.26, hexToRgba(mid, 0.66));
  grd.addColorStop(0.46, hexToRgba(mid, 0.3));
  grd.addColorStop(0.68, hexToRgba(mid, 0.1));
  grd.addColorStop(0.86, hexToRgba(edge, 0.03));
  grd.addColorStop(1, hexToRgba(edge, 0));
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  return c;
}

/** 大片柔光（星晕 / 光池）。 */
function glowSprite(size, color) {
  const c = makeCanvas(size);
  const g = c.getContext('2d');
  const r = size / 2;
  const grd = g.createRadialGradient(r, r, 0, r, r, r);
  grd.addColorStop(0, hexToRgba(color, 0.9));
  grd.addColorStop(0.18, hexToRgba(color, 0.5));
  grd.addColorStop(0.42, hexToRgba(color, 0.18));
  grd.addColorStop(0.7, hexToRgba(color, 0.05));
  grd.addColorStop(1, hexToRgba(color, 0));
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  return c;
}

/** 十字星芒（只给树顶星用，几帧里出现一次）。 */
function flareSprite(size, color) {
  const c = makeCanvas(size);
  const g = c.getContext('2d');
  const r = size / 2;
  g.globalCompositeOperation = 'lighter';
  // 竖向长条
  const v = g.createLinearGradient(0, 0, 0, size);
  v.addColorStop(0, hexToRgba(color, 0));
  v.addColorStop(0.5, hexToRgba(color, 0.75));
  v.addColorStop(1, hexToRgba(color, 0));
  g.fillStyle = v;
  g.fillRect(r - size * 0.018, 0, size * 0.036, size);
  // 横向
  const h = g.createLinearGradient(0, 0, size, 0);
  h.addColorStop(0, hexToRgba(color, 0));
  h.addColorStop(0.5, hexToRgba(color, 0.6));
  h.addColorStop(1, hexToRgba(color, 0));
  g.fillStyle = h;
  g.fillRect(0, r - size * 0.014, size, size * 0.028);
  // 中心核
  const grd = g.createRadialGradient(r, r, 0, r, r, r * 0.22);
  grd.addColorStop(0, hexToRgba('#fffdf6', 0.95));
  grd.addColorStop(1, hexToRgba(color, 0));
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = 'source-over';
  return c;
}

/** 暗角（拉伸铺满舞台，比每帧 createRadialGradient 便宜）。 */
function vignetteSprite(size) {
  const c = makeCanvas(size);
  const g = c.getContext('2d');
  const r = size / 2;
  const grd = g.createRadialGradient(r, r, r * 0.32, r, r, r);
  grd.addColorStop(0, 'rgba(4,9,15,0)');
  grd.addColorStop(0.55, 'rgba(4,9,15,0.16)');
  grd.addColorStop(0.82, 'rgba(3,7,12,0.46)');
  grd.addColorStop(1, 'rgba(2,5,9,0.78)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  return c;
}

/** 照片卡的柔光（边缘发光用，不是投影）。 */
function photoGlowSprite(size) {
  const c = makeCanvas(size);
  const g = c.getContext('2d');
  const r = size / 2;
  const grd = g.createRadialGradient(r, r, 0, r, r, r);
  grd.addColorStop(0, 'rgba(255,236,200,0.5)');
  grd.addColorStop(0.35, 'rgba(255,226,182,0.2)');
  grd.addColorStop(0.7, 'rgba(220,190,150,0.05)');
  grd.addColorStop(1, 'rgba(200,170,130,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  return c;
}

export function buildSpriteSet() {
  /** tones[tone][level] */
  const tones = TONE_STOPS.map((st, i) => {
    const base = dotSprite(TONE_SPRITE[i], st.hot, st.mid, st.edge);
    const levels = [];
    for (let l = 0; l < ALPHA_LEVELS; l++) {
      // 用一张"白底 + 目标 alpha"的离屏 canvas 烘出亮度档
      const c = document.createElement('canvas');
      c.width = base.width;
      c.height = base.height;
      const g = c.getContext('2d');
      g.globalAlpha = (l + 0.55) / ALPHA_LEVELS;
      g.drawImage(base, 0, 0);
      levels.push(c);
    }
    return levels;
  });

  return {
    tones,
    glow: glowSprite(256, '#ffd79a'),
    glowCool: glowSprite(200, '#9fc4e0'),
    flare: flareSprite(256, '#ffe9bd'),
    dust: glowSprite(96, '#cfe4f4'),
    vignette: vignetteSprite(256),
    photoGlow: photoGlowSprite(128),
  };
}
