/**
 * core/tree-layout.js — 圣诞树的粒子目标位置（纯几何，无 DOM）。
 *
 * 造型逻辑：不画一张树，而是把树"搭"出来 ——
 *   1. 5 层重叠的圆锥（tier）：每层自己的锥面 + 自己的下缘弧线，
 *      层与层之间留出 15% 左右的半径落差，形成"分层剪影"（也就是松树
 *      一层层的裙边），比单锥更像树、也更容易一眼认出来。
 *   2. 树身主体：按锥面投影的圆盘均匀取点（sqrt 半径偏置，让外缘更密），
 *      sinθ 作为深度，前亮后暗，得到"远近"。
 *   3. 灯串：绕锥面的螺旋（garland）+ 每层下缘的正面灯点（rim）。
 *      这两类带 ignite（点亮时序），开场仪式按 ignite 从小到大依次点亮，
 *      底层先亮。
 *   4. 树顶星：五角星折线均匀取点 + 内芯；渲染层还会额外描一个星形，
 *      保证缩到手机尺寸仍然锐利。
 *   5. 树干：底部一段收窄的暖褐色柱体。
 *
 * 坐标单位是 CSS px（相对舞台左上角），resize 时整树重算。
 */

import { TONE, ROLE, TREE_TONE_MIX, pickTone } from './palette.js';
import { TAU, clamp, clamp01, pointOnPolyline, starPolygon } from './math.js';

export const TIERS = 5;
export const TREE_ASPECT = 1.62; // 高 / 宽

/**
 * 树的外框。宽高比固定，视口窄时按宽度缩，保证整棵树永远完整可见。
 * 桌面把树放在 0.175h ~ 0.855h，竖屏放在 0.185h ~ 0.795h（下方留给提示与按钮）。
 */
export function treeFrame(w, h) {
  const portrait = h > w * 1.15;
  const topLimit = h * (portrait ? 0.185 : 0.175);
  const bottomLimit = h * (portrait ? 0.795 : 0.855);
  let height = bottomLimit - topLimit;
  const halfLimit = w * (portrait ? 0.43 : 0.3);
  if (height / TREE_ASPECT / 2 > halfLimit) height = halfLimit * 2 * TREE_ASPECT;
  const halfW = height / TREE_ASPECT / 2;
  const cy = (topLimit + bottomLimit) / 2;
  const topY = cy - height / 2;
  const baseY = topY + height;
  const starR = clamp(halfW * 0.21, 15, 56);
  return {
    cx: w / 2,
    topY,
    baseY,
    height,
    halfW,
    starCy: topY - starR * 0.86,
    starR,
    trunkHalf: halfW * 0.062,
    trunkTopY: baseY - height * 0.035,
    trunkBottomY: baseY + height * 0.032,
    portrait,
  };
}

/** 第 k 层的锥面参数（v 为 0..1 的树高归一化坐标）。 */
export function tierGeom(k) {
  const bot = 0.3 + k * 0.175;
  const top = k === 0 ? -0.1 : bot - 0.4;
  const rimR = Math.pow(bot, 0.94) * 0.985;
  return { bot, top, rimR };
}

/** 平滑包络（灯串/光晕用，不受分层落差影响）。 */
export function envelope(v) {
  return Math.pow(clamp01(v), 0.94) * 0.985;
}

function allocate(count) {
  const rimPerTier = count >= 500 ? 9 : count >= 260 ? 6 : 4;
  let nStar = Math.round(clamp(count * 0.032, 24, 84));
  let nTrunk = Math.round(clamp(count * 0.018, 8, 60));
  let nRim = TIERS * rimPerTier;
  let nGarland = Math.round(clamp(count * 0.105, 18, 420));
  let nOrn = Math.round(clamp(count * 0.02, 4, 10));

  // 粒子极少时（只出现在单测里），特殊角色按比例让位给树身。
  let specials = nStar + nTrunk + nRim + nGarland + nOrn;
  const budget = Math.max(12, Math.floor(count * 0.62));
  if (specials > budget) {
    const k = budget / specials;
    nStar = Math.max(12, Math.round(nStar * k));
    nTrunk = Math.max(4, Math.round(nTrunk * k));
    nRim = Math.max(TIERS * 2, Math.round(nRim * k));
    nGarland = Math.max(6, Math.round(nGarland * k));
    nOrn = Math.max(2, Math.round(nOrn * k));
    specials = nStar + nTrunk + nRim + nGarland + nOrn;
  }

  const rest = Math.max(8, count - specials);
  const nBody = Math.round(rest * 0.5);
  const nEdge = Math.round(rest * 0.28);
  const nInner = rest - nBody - nEdge;
  return { nStar, nTrunk, nRim, nGarland, nOrn, nBody, nEdge, nInner, rimPerTier, total: specials + rest };
}

/**
 * @param {number} count 粒子总数（必须与 allocate 的总和一致，函数内部会补齐/截断）
 * @param {ReturnType<typeof treeFrame>} frame
 * @param {ReturnType<import('./rng.js').createRng>} rng
 */
export function buildTree(count, frame, rng) {
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const tone = new Uint8Array(count);
  const size = new Float32Array(count);
  const depth = new Float32Array(count);
  const role = new Uint8Array(count);
  const ignite = new Float32Array(count);
  const phase = new Float32Array(count);
  const sway = new Float32Array(count);

  const plan = allocate(count);
  const { cx, topY, height, halfW, starCy, starR } = frame;
  let i = 0;

  const put = (px, py, tn, sz, dp, rl, ig, sw) => {
    if (i >= count) return;
    x[i] = px;
    y[i] = py;
    tone[i] = tn;
    size[i] = sz;
    depth[i] = dp;
    role[i] = rl;
    ignite[i] = ig;
    phase[i] = rng.range(0, TAU);
    sway[i] = sw;
    i++;
  };

  // ---- 树身主体（含外缘分布） -------------------------------------------
  const tiers = [];
  for (let k = 0; k < TIERS; k++) tiers.push(tierGeom(k));

  const sampleCone = (k) => {
    const t = tiers[k];
    const vRaw = t.top + (t.bot - t.top) * rng.next();
    const v = clamp01(vRaw);
    const u = Math.sqrt(rng.next());
    const r = t.rimR * Math.pow(clamp01((v - t.top) / (t.bot - t.top)), 0.92) * u;
    const theta = rng.range(-Math.PI, Math.PI);
    const taper = 1; // 顶点收尖在下面统一处理
    return { v, r, theta, taper };
  };

  for (let n = 0; n < plan.nBody; n++) {
    const k = rng.int(0, TIERS - 1);
    const s = sampleCone(k);
    const taper = 0.25 + 0.75 * clamp01(s.v / 0.09);
    const px = cx + Math.cos(s.theta) * s.r * taper * halfW;
    const py = topY + s.v * height;
    const dp = Math.sin(s.theta);
    put(px, py, pickTone(rng, TREE_TONE_MIX), rng.range(0.55, 1.35), dp, ROLE.BODY, 0, rng.range(0.6, 1.4));
  }

  // ---- 外缘（分层裙边的影子，让剪影锐利） --------------------------------
  for (let n = 0; n < plan.nEdge; n++) {
    const k = rng.int(0, TIERS - 1);
    const t = tiers[k];
    const theta = rng.range(-Math.PI, Math.PI);
    const atRim = rng.next() < 0.62;
    const v = atRim ? t.bot : t.bot - rng.range(0.004, 0.075);
    const rFrac = rng.range(0.9, 1.0);
    const r = atRim ? t.rimR * rFrac : t.rimR * Math.pow((v - t.top) / (t.bot - t.top), 0.92) * rFrac;
    const scallop = atRim ? Math.sin(theta * 3 + k * 1.7) * height * 0.006 : 0;
    const px = cx + Math.cos(theta) * r * halfW;
    const py = topY + v * height + scallop;
    const dp = Math.sin(theta);
    put(px, py, pickTone(rng, [
      { tone: TONE.PINE, w: 0.46 },
      { tone: TONE.ICE, w: 0.3 },
      { tone: TONE.GOLD, w: 0.24 },
    ]), rng.range(0.6, 1.4), dp, ROLE.EDGE, 0, rng.range(0.5, 1.2));
  }

  // ---- 内芯微光（体积感；很暗，只是让锥体不是空壳） ----------------------
  for (let n = 0; n < plan.nInner; n++) {
    const v = rng.range(0.04, 1.0);
    const r = envelope(v) * Math.sqrt(rng.next()) * 0.82;
    const theta = rng.range(-Math.PI, Math.PI);
    const px = cx + Math.cos(theta) * r * halfW * (0.25 + 0.75 * clamp01(v / 0.09));
    const py = topY + v * height;
    put(px, py, rng.next() < 0.7 ? TONE.ICE : TONE.PINE, rng.range(0.4, 0.85), Math.sin(theta), ROLE.INNER, 0, rng.range(0.25, 0.7));
  }

  // ---- 灯串：绕锥螺旋 --------------------------------------------------
  for (let n = 0; n < plan.nGarland; n++) {
    const t = (n + 0.5) / plan.nGarland;
    const v = 0.055 + t * 0.935;
    const theta = v * TAU * 3.15 + 0.55 + rng.range(-0.06, 0.06);
    const r = envelope(v) * 0.955;
    const px = cx + Math.cos(theta) * r * halfW;
    const py = topY + v * height + Math.sin(theta * 2.1) * 1.2;
    const dp = Math.sin(theta);
    const front = dp > -0.15;
    put(
      px,
      py,
      front && rng.next() < 0.16 ? TONE.RED : front && rng.next() < 0.5 ? TONE.GOLD : TONE.ICE,
      rng.range(0.85, 1.75) * (0.8 + 0.3 * (dp + 1) * 0.5),
      dp,
      ROLE.GARLAND,
      1 - v,
      rng.range(0.8, 1.8)
    );
  }

  // ---- 每层下缘的正面灯点（点灯仪式就是这一串一串亮起来） ----------------
  for (let k = 0; k < TIERS; k++) {
    const t = tiers[k];
    for (let s = 0; s < plan.rimPerTier; s++) {
      const theta = 0.2 + (s / Math.max(1, plan.rimPerTier - 1)) * 2.55 + rng.range(-0.06, 0.06);
      const r = t.rimR * rng.range(0.93, 0.99);
      const px = cx + Math.cos(theta) * r * halfW;
      const py = topY + t.bot * height + rng.range(-1.5, 1.5);
      const dp = Math.sin(theta);
      put(px, py, rng.next() < 0.22 ? TONE.RED : TONE.GOLD, rng.range(1.05, 1.9), dp, ROLE.RIM, 1 - t.bot, rng.range(1, 2.2));
    }
  }

  // ---- 大挂饰（比粒子明显大一圈的暖点） ---------------------------------
  for (let n = 0; n < plan.nOrn; n++) {
    const k = rng.int(1, TIERS - 1);
    const t = tiers[k];
    const v = rng.range(max(t.top, 0.1) + 0.05, t.bot);
    const theta = rng.range(0.15, Math.PI - 0.15);
    const r = t.rimR * Math.pow(clamp01((v - t.top) / (t.bot - t.top)), 0.92) * rng.range(0.72, 0.96);
    const px = cx + Math.cos(theta) * r * halfW;
    const py = topY + v * height;
    put(px, py, rng.next() < 0.55 ? TONE.RED : TONE.GOLD, rng.range(2.5, 3.7), Math.sin(theta), ROLE.ORNAMENT, 0.5, rng.range(0.9, 1.6));
  }

  // ---- 树干 -------------------------------------------------------------
  for (let n = 0; n < plan.nTrunk; n++) {
    const v = rng.next();
    const py = frame.trunkTopY + (frame.trunkBottomY - frame.trunkTopY) * v;
    const px = cx + (rng.range(-1, 1) * frame.trunkHalf * (1 - 0.18 * v));
    put(px, py, TONE.TRUNK, rng.range(0.6, 1.15), rng.range(-0.4, 0.4), ROLE.TRUNK, 0, rng.range(0.2, 0.6));
  }

  // ---- 树顶星 -----------------------------------------------------------
  const starPts = starPolygon(0, 0, starR, 0.42);
  const outlineN = Math.max(24, Math.round(plan.nStar * 0.78));
  for (let n = 0; n < plan.nStar; n++) {
    let px;
    let py;
    let sz;
    if (n < outlineN) {
      const p = pointOnPolyline(starPts, (n + 0.5) / outlineN);
      px = cx + p.x + rng.gauss() * starR * 0.035;
      py = starCy + p.y + rng.gauss() * starR * 0.035;
      sz = rng.range(1.0, 2.1);
    } else {
      // 内芯：把星的中心点亮，形成"光核"
      const a = rng.range(0, TAU);
      const rr = Math.pow(rng.next(), 0.7) * starR * 0.24;
      px = cx + Math.cos(a) * rr;
      py = starCy + Math.sin(a) * rr;
      sz = rng.range(1.8, 3.4);
    }
    put(px, py, TONE.STAR, sz, 0.9, ROLE.STAR, 1.0, rng.range(0.9, 2.4));
  }

  // 计数兜底：布局分支的取整可能差几个粒子，补齐到 count（补在树身里）
  while (i < count) {
    const v = rng.range(0.15, 0.95);
    const r = envelope(v) * Math.sqrt(rng.next()) * 0.7;
    const theta = rng.range(-Math.PI, Math.PI);
    put(cx + Math.cos(theta) * r * halfW, topY + v * height, pickTone(rng), rng.range(0.5, 1.1), Math.sin(theta), ROLE.BODY, 0, 0.8);
  }

  return { x, y, tone, size, depth, role, ignite, phase, sway, count, frame, tiers, starPts };
}

function max(a, b) {
  return a > b ? a : b;
}
