/**
 * app/particles.js — 粒子系统（位置/速度/弹簧/手部力场）。
 *
 * 结构：SoA（Float32Array 一堆）+ 按 tone 预分组。
 *   - 目标位置有两套（tree / scatter），每帧按各自的错峰权重插值；
 *   - 位置用半隐式弹簧追目标：树形态参数紧（树不会散），散开态参数松
 *     （手能推动、松手慢慢飘回），弹簧本身就是"惯性 + 回弹"；
 *   - 手部力场：径向推开 + 切向旋涡，越靠近手掌越强，手越快越强；
 *   - 树形态下手场权重极小（只有极轻微的呼吸扰动，不会把树吹散）。
 *
 * 渲染不在这里做（见 renderer.js），这个文件也不碰 DOM，方便单测物理。
 */

import { clamp, clamp01 } from '../core/math.js';
import { hashNoise } from '../core/math.js';

const TREE_OMEGA = 6.4;
const TREE_ZETA = 0.94;
const SCAT_OMEGA = 2.75;
const SCAT_ZETA = 0.8;

export function createParticles(count, rng) {
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const vx = new Float32Array(count);
  const vy = new Float32Array(count);
  const treeX = new Float32Array(count);
  const treeY = new Float32Array(count);
  const scatX = new Float32Array(count);
  const scatY = new Float32Array(count);
  const tone = new Uint8Array(count);
  const role = new Uint8Array(count);
  const size = new Float32Array(count);
  const depth = new Float32Array(count);
  const ignite = new Float32Array(count);
  const phase = new Float32Array(count);
  const sway = new Float32Array(count);
  const delay = new Float32Array(count);
  const drift = new Float32Array(count);
  const pick = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    phase[i] = rng.range(0, Math.PI * 2);
    sway[i] = rng.range(0.4, 1.6);
    pick[i] = Math.floor(hashNoise(i * 0.731 + 0.13, 4.2) * 256);
  }

  let mode = 'tree';
  let mix = 0; // 0=树 1=散开
  let mixVel = 0;
  let groups = [];
  let time = 0;

  function rebuildGroups() {
    const buckets = [];
    for (let t = 0; t < 8; t++) buckets.push([]);
    for (let i = 0; i < count; i++) buckets[tone[i] % 8].push(i);
    groups = buckets.map((b) => Int32Array.from(b));
  }

  /**
   * @param {ReturnType<import('../core/tree-layout.js').buildTree>} tree
   * @param {ReturnType<import('../core/scatter-layout.js').buildScatter>} scatter
   * @param {{snap?:boolean}} [opts]
   */
  function setTargets(tree, scatter, opts = {}) {
    for (let i = 0; i < count; i++) {
      treeX[i] = tree.x[i];
      treeY[i] = tree.y[i];
      tone[i] = tree.tone[i];
      role[i] = tree.role[i];
      size[i] = tree.size[i];
      depth[i] = tree.depth[i];
      ignite[i] = tree.ignite[i];
      if (scatter) {
        scatX[i] = scatter.x[i];
        scatY[i] = scatter.y[i];
        delay[i] = scatter.delay[i] || 0;
        drift[i] = scatter.drift[i] || 1;
      } else {
        scatX[i] = treeX[i];
        scatY[i] = treeY[i];
        delay[i] = 0;
        drift[i] = 1;
      }
    }
    rebuildGroups();
    if (opts.snap) {
      const w = mix;
      for (let i = 0; i < count; i++) {
        x[i] = treeX[i] + (scatX[i] - treeX[i]) * w;
        y[i] = treeY[i] + (scatY[i] - treeY[i]) * w;
        vx[i] = 0;
        vy[i] = 0;
      }
    }
  }

  function setMode(next, opts = {}) {
    if (next !== 'tree' && next !== 'scatter') return;
    mode = next;
    if (opts.snap) {
      mix = next === 'scatter' ? 1 : 0;
      mixVel = 0;
    }
  }

  /**
   * @param {number} dt 秒（已被 main 夹到 <= 1/30）
   * @param {{hand?:{present:boolean,x:number,y:number,radius:number,strength:number}, reducedMotion?:boolean, minDim?:number, igniteFn?:Function, ceremony?:number}} opts
   */
  function step(dtMs, opts = {}) {
    // 量纲归一：内核按"秒"积分（弹簧/阻尼系数都是物理量纲）。
    // 调用方传 ms（rAF 的 16.67）或 s 都兼容——量纲错配会让弹簧数值爆炸。
    const dt = dtMs > 1 ? dtMs / 1000 : dtMs;
    time += dt;
    const targetMix = mode === 'scatter' ? 1 : 0;
    // 形态切换本身也带弹簧：切换不是线性插值，会稍稍过冲再落定
    const wMix = mode === 'scatter' ? 3.1 : 3.6;
    const zMix = mode === 'scatter' ? 0.86 : 0.9;
    const fMix = 1 + 2 * dt * zMix * wMix;
    const invMix = 1 / (fMix + dt * dt * wMix * wMix);
    mix = (fMix * mix + dt * mixVel + dt * dt * wMix * wMix * targetMix) * invMix;
    mixVel = (mixVel + dt * wMix * wMix * (targetMix - mix)) * invMix;
    mix = clamp(mix, -0.04, 1.04);

    const hand = opts.hand;
    const minDim = opts.minDim || 800;
    const rm = opts.reducedMotion ? 1 : 0;
    const ampScale = rm ? 0.4 : 1;
    const handActive = hand && hand.present && hand.strength > 0.001;

    // 手部力场参数（散开态才是主战场；树形态只留一丝呼吸）
    let hx = 0;
    let hy = 0;
    let hr = 0;
    let hStrength = 0;
    let scatterHandW = 0;
    if (handActive) {
      hx = hand.x;
      hy = hand.y;
      const speedBoost = clamp01((hand.speed || 0) / 900);
      hr = minDim * (0.20 + 0.14 * speedBoost) * (hand.radiusScale || 1);
      hStrength = clamp(hand.strength, 0, 1.8) * (0.75 + 0.45 * speedBoost);
      scatterHandW = clamp01(mix * 1.35);
    }
    const treeHandW = 0.05;

    const omega2 = SCAT_OMEGA * SCAT_OMEGA * mix + TREE_OMEGA * TREE_OMEGA * (1 - mix);
    const zeta = SCAT_ZETA * mix + TREE_ZETA * (1 - mix);
    const damp2 = 2 * zeta * Math.sqrt(omega2);

    const breatheT = time * 1.35;
    for (let i = 0; i < count; i++) {
      const d = 0.45 * delay[i];
      const w = clamp01((mix - d) / (1 - d || 1));
      const tw = w * w * (3 - 2 * w);
      const dEff = 1 - Math.abs(depth[i]);
      let tx = treeX[i] + (scatX[i] - treeX[i]) * tw;
      let ty = treeY[i] + (scatY[i] - treeY[i]) * tw;

      // 散开态的缓慢漂移（云团是活的，但不飘走）
      if (tw > 0.001) {
        const sp = drift[i] * (0.32 + 0.22 * dEff);
        const amp = (2.4 + 9 * dEff) * ampScale * tw;
        tx += Math.sin(time * sp + phase[i]) * amp;
        ty += Math.cos(time * sp * 0.83 + phase[i] * 1.31) * amp * 0.8;
      }
      // 树形态的呼吸 + 极轻微的整树摇曳
      if (tw < 0.999) {
        const tb = (1 - tw) * (rm ? 0.3 : 1);
        ty += Math.sin(breatheT + phase[i] * 0.6) * 0.55 * sway[i] * tb;
        tx += Math.sin(breatheT * 0.63 + phase[i]) * 0.35 * sway[i] * tb;
      }

      // --- 手部力场（在弹簧之前注入速度）---
      if (handActive) {
        const dx = x[i] - hx;
        const dy = y[i] - hy;
        const dist2 = dx * dx + dy * dy;
        if (dist2 < hr * hr) {
          const dist = Math.sqrt(dist2);
          let k = 1 - dist / hr;
          k = k * k;
          const wHand = (scatterHandW + treeHandW) * hStrength * k;
          // 退化保护：粒子正好落在掌心时 dx=dy=0，方向会变成 0 → 它会被永久"钉"在掌心上。
          // 这时用粒子自己的相位当逃逸方向。
          const nx = dist > 0.5 ? dx / dist : Math.cos(phase[i]);
          const ny = dist > 0.5 ? dy / dist : Math.sin(phase[i]);
          // 径向推开 + 切向旋涡（固定顺时针）
          vx[i] += (nx * 900 + -ny * 640) * wHand * dt;
          vy[i] += (ny * 900 + nx * 640) * wHand * dt;

          // 只注入速度不够：弹簧会把粒子拉回原位，手停住时只剩一个浅坑。
          // 所以把手场也写进"目标点"——径向推开 + 一点切向偏移，形成真正的空洞与旋臂。
          // 用"到边界的剩余距离"而不是 k 的平方：线性衰减 + 1.35 倍过推，
          // 保证手停住时掌心是真的空了（k² 只会在中心留一个几十像素的小坑）。
          const pushOut = (hr - dist) * 1.35 * scatterHandW * hStrength;
          if (pushOut > 0.01) {
            tx += nx * pushOut - ny * pushOut * 0.5;
            ty += ny * pushOut + nx * pushOut * 0.5;
          }
        }
      }

      // --- 弹簧（内联，避免每帧 3000 次函数调用）---
      const ax = omega2 * (tx - x[i]) - damp2 * vx[i];
      const ay = omega2 * (ty - y[i]) - damp2 * vy[i];
      vx[i] += ax * dt;
      vy[i] += ay * dt;
      x[i] += vx[i] * dt;
      y[i] += vy[i] * dt;
    }
  }

  return {
    count,
    x,
    y,
    vx,
    vy,
    tone,
    role,
    size,
    depth,
    ignite,
    phase,
    sway,
    delay,
    pick,
    treeX,
    treeY,
    scatX,
    scatY,
    setTargets,
    setMode,
    step,
    get mix() {
      return mix;
    },
    get mode() {
      return mode;
    },
    get time() {
      return time;
    },
    get groups() {
      return groups;
    },
    /** 调试用：把某个索引的目标位置取出来（单测会读） */
    targetOf(i) {
      return { x: treeX[i] + (scatX[i] - treeX[i]) * mix, y: treeY[i] + (scatY[i] - treeY[i]) * mix };
    },
  };
}
