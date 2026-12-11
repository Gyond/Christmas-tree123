/**
 * app/renderer.js — Canvas2D 场景渲染（背景 / 粒子 / 星顶 / 力场 / 暗角）。
 *
 * 性能约束：
 *   - 每帧最多 2 次 createRadialGradient（极光 + 手场），其余都是 drawImage；
 *   - 背景（夜空 + 光池 + 暗角）在 resize 时烘到离屏 canvas，每帧一次 drawImage；
 *   - 粒子按 tone 分组、亮暗档烘在 sprite 里，绘制阶段不切 globalAlpha；
 *   - devicePixelRatio 上限 2。
 */

import { clamp, clamp01 } from '../core/math.js';
import { TONE, ROLE, TONE_ALPHA } from '../core/palette.js';
import { ALPHA_LEVELS } from './sprites.js';
import { igniteWave } from '../core/state.js';

const PARTICLE_SIZE = {
  [ROLE.BODY]: 5.2,
  [ROLE.EDGE]: 5.4,
  [ROLE.INNER]: 4.4,
  [ROLE.GARLAND]: 6.0,
  [ROLE.RIM]: 6.4,
  [ROLE.ORNAMENT]: 7.2,
  [ROLE.STAR]: 5.0,
  [ROLE.TRUNK]: 4.2,
  [ROLE.DUST]: 4.6,
};

const PARTICLE_ALPHA = {
  [ROLE.BODY]: [0.26, 0.5],
  [ROLE.EDGE]: [0.38, 0.62],
  [ROLE.INNER]: [0.12, 0.26],
  [ROLE.GARLAND]: [0.5, 1.0],
  [ROLE.RIM]: [0.6, 1.0],
  [ROLE.ORNAMENT]: [0.55, 0.9],
  [ROLE.STAR]: [0.8, 1.0],
  [ROLE.TRUNK]: [0.3, 0.5],
  [ROLE.DUST]: [0.18, 0.44],
};

export function createRenderer(canvas, sprites) {
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  let w = 1;
  let h = 1;
  let dpr = 1;
  let sky = null;
  let vignette = null;
  let orbit = null;

  function buildStatic() {
    sky = document.createElement('canvas');
    sky.width = Math.max(1, Math.round(w * dpr));
    sky.height = Math.max(1, Math.round(h * dpr));
    const g = sky.getContext('2d');
    g.scale(dpr, dpr);
    const base = g.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, '#04080d');
    base.addColorStop(0.36, '#061019');
    base.addColorStop(0.66, '#081722');
    base.addColorStop(0.86, '#0a1a20');
    base.addColorStop(1, '#07131a');
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);

    // 顶部偏冷的空气感
    const cool = g.createRadialGradient(w * 0.72, -h * 0.1, 0, w * 0.72, -h * 0.1, Math.max(w, h) * 0.75);
    cool.addColorStop(0, 'rgba(56,96,140,0.20)');
    cool.addColorStop(0.45, 'rgba(34,64,96,0.07)');
    cool.addColorStop(1, 'rgba(20,40,60,0)');
    g.fillStyle = cool;
    g.fillRect(0, 0, w, h);

    // 树脚下的暖光池
    const pool = g.createRadialGradient(w * 0.5, h * 0.86, 0, w * 0.5, h * 0.86, Math.min(w, h) * 0.62);
    pool.addColorStop(0, 'rgba(214,150,74,0.13)');
    pool.addColorStop(0.4, 'rgba(150,104,58,0.05)');
    pool.addColorStop(1, 'rgba(90,60,30,0)');
    g.fillStyle = pool;
    g.fillRect(0, 0, w, h);

    // 极轻的底色颗粒（用两点噪声式的点阵，不用图片）
    g.globalAlpha = 0.05;
    for (let i = 0; i < 900; i++) {
      const x = ((i * 7919) % 1000) / 1000 * w;
      const y = ((i * 104729) % 1000) / 1000 * h;
      g.fillStyle = i % 3 === 0 ? '#e8dcc2' : '#7fa0b8';
      g.fillRect(x, y, 1, 1);
    }
    g.globalAlpha = 1;

    vignette = document.createElement('canvas');
    vignette.width = Math.max(1, Math.round(w * dpr));
    vignette.height = Math.max(1, Math.round(h * dpr));
    const v = vignette.getContext('2d');
    v.scale(dpr, dpr);
    // 四边的压暗（不是简单的圆形，避免手机竖屏出现一个圆)
    const edge = v.createLinearGradient(0, 0, 0, h);
    edge.addColorStop(0, 'rgba(2,5,9,0.55)');
    edge.addColorStop(0.18, 'rgba(2,5,9,0)');
    edge.addColorStop(0.82, 'rgba(2,5,9,0)');
    edge.addColorStop(1, 'rgba(2,5,9,0.5)');
    v.fillStyle = edge;
    v.fillRect(0, 0, w, h);
    const side = v.createLinearGradient(0, 0, w, 0);
    side.addColorStop(0, 'rgba(2,5,9,0.42)');
    side.addColorStop(0.16, 'rgba(2,5,9,0)');
    side.addColorStop(0.84, 'rgba(2,5,9,0)');
    side.addColorStop(1, 'rgba(2,5,9,0.42)');
    v.fillStyle = side;
    v.fillRect(0, 0, w, h);

    // 背景星点 / 散景（位置固定，缓慢呼吸）
    const rnd = (i) => {
      const s = Math.sin(i * 127.1 + 311.7) * 43758.5453;
      return s - Math.floor(s);
    };
    const stars = [];
    const nStars = Math.round(clamp((w * h) / 5200, 90, 240));
    for (let i = 0; i < nStars; i++) {
      stars.push({
        x: rnd(i + 3) * w,
        y: rnd(i + 71) * h * 0.92,
        s: 0.7 + rnd(i + 11) * 1.5,
        a: 0.18 + rnd(i + 29) * 0.4,
        p: rnd(i + 5) * Math.PI * 2,
        sp: 0.4 + rnd(i + 17) * 1.2,
      });
    }
    const bokeh = [];
    const nBokeh = Math.round(clamp((w * h) / 18000, 26, 70));
    for (let i = 0; i < nBokeh; i++) {
      bokeh.push({
        x: rnd(i + 101) * w,
        y: rnd(i + 211) * h,
        r: 14 + rnd(i + 31) * 54,
        a: 0.012 + rnd(i + 41) * 0.045,
        p: rnd(i + 61) * Math.PI * 2,
        warm: rnd(i + 91) > 0.55,
      });
    }
    orbit = { stars, bokeh };
  }

  function resize(nw, nh, ndpr) {
    w = Math.max(1, Math.round(nw));
    h = Math.max(1, Math.round(nh));
    dpr = clamp(ndpr || 1, 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    buildStatic();
  }

  function drawBackground(view) {
    const t = view.time;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(sky, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'lighter';

    // 两团缓慢呼吸的极光
    const auroraA = 0.6 + 0.4 * Math.sin(t * 0.11);
    const ax = w * (0.28 + 0.06 * Math.sin(t * 0.07));
    const ay = h * (0.22 + 0.04 * Math.cos(t * 0.09));
    const grdA = ctx.createRadialGradient(ax, ay, 0, ax, ay, Math.max(w, h) * 0.52);
    grdA.addColorStop(0, `rgba(40,92,78,${0.11 * auroraA})`);
    grdA.addColorStop(0.5, 'rgba(24,62,58,0.045)');
    grdA.addColorStop(1, 'rgba(12,30,30,0)');
    ctx.fillStyle = grdA;
    ctx.fillRect(0, 0, w, h);

    const bx = w * (0.72 + 0.05 * Math.cos(t * 0.06));
    const by = h * (0.34 + 0.05 * Math.sin(t * 0.08));
    const grdB = ctx.createRadialGradient(bx, by, 0, bx, by, Math.max(w, h) * 0.44);
    grdB.addColorStop(0, `rgba(54,74,120,${0.085 * (1 - auroraA * 0.5)})`);
    grdB.addColorStop(1, 'rgba(30,44,80,0)');
    ctx.fillStyle = grdB;
    ctx.fillRect(0, 0, w, h);

    // 散景
    if (!view.reducedMotion) {
      for (let i = 0; i < orbit.bokeh.length; i++) {
        const b = orbit.bokeh[i];
        const x = b.x + Math.sin(t * 0.05 + b.p) * 18;
        const y = b.y + Math.cos(t * 0.043 + b.p * 1.3) * 14;
        ctx.globalAlpha = b.a * (0.75 + 0.25 * Math.sin(t * 0.4 + b.p));
        ctx.drawImage(b.warm ? sprites.dust : sprites.glowCool, x - b.r, y - b.r, b.r * 2, b.r * 2);
      }
      ctx.globalAlpha = 1;
    }

    // 背景星
    for (let i = 0; i < orbit.stars.length; i++) {
      const s = orbit.stars[i];
      const tw = 0.55 + 0.45 * Math.sin(t * s.sp + s.p);
      ctx.globalAlpha = s.a * tw;
      const r = s.s * 3.4;
      ctx.drawImage(sprites.dust, s.x - r, s.y - r, r * 2, r * 2);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawParticles(view) {
    const ps = view.ps;
    const mix = clamp01(ps.mix);
    const t = view.time;
    const q = view.quality;
    const qThresh = q < 0.999 ? q * 255 : 260;
    const prog = view.ceremonyProgress;
    const burst = view.starBurst;
    ctx.globalCompositeOperation = 'lighter';

    const groups = ps.groups;
    for (let g = 0; g < groups.length; g++) {
      const idx = groups[g];
      const tone = g;
      const levels = sprites.tones[tone] || sprites.tones[TONE.GOLD];
      const toneAlpha = TONE_ALPHA[tone] != null ? TONE_ALPHA[tone] : 1;
      for (let n = 0; n < idx.length; n++) {
        const i = idx[n];
        if (ps.pick[i] > qThresh) continue;
        const role = ps.role[i];
        const depth = ps.depth[i];
        const dEff = (depth + 1) * 0.5;
        const tw = Math.sin(t * (0.7 + ps.sway[i] * 0.5) + ps.phase[i]);
        let a;
        let sBase = PARTICLE_SIZE[role] || 4.6;
        if (role === ROLE.GARLAND || role === ROLE.RIM) {
          const wave = igniteWave(prog, ps.ignite[i]);
          const base = prog < 0 ? 0.42 : 0.42 + 0.58 * wave;
          const pulse = 1 + 0.22 * wave * Math.sin(t * 3.1 + ps.phase[i] * 2);
          a = (0.62 + 0.38 * tw * 0.5) * base * pulse * toneAlpha;
          sBase *= 1 + 0.35 * wave;
        } else if (role === ROLE.STAR) {
          a = (0.86 + 0.14 * tw) * (1 + 0.55 * burst) * toneAlpha;
          sBase *= 1 + 0.7 * burst;
        } else if (role === ROLE.TRUNK) {
          a = (0.34 + 0.1 * tw) * toneAlpha;
        } else if (role === ROLE.INNER) {
          a = (0.16 + 0.1 * (0.5 + 0.5 * tw)) * (1 - 0.55 * mix) * toneAlpha;
        } else {
          const rng = PARTICLE_ALPHA[role] || [0.2, 0.5];
          const base = rng[0] + (rng[1] - rng[0]) * (0.5 + 0.5 * tw);
          // 散开态粒子稍微变成"星尘"：更小更亮
          a = base * (0.82 + 0.3 * dEff) * (1 - 0.18 * mix) * toneAlpha;
          sBase *= 0.82 + 0.28 * mix;
        }
        if (role === ROLE.ORNAMENT) a *= 0.9;
        a *= 0.62 + 0.38 * dEff; // 远处更暗
        if (a <= 0.02) continue;
        const size = sBase * ps.size[i] * (0.78 + 0.44 * dEff);
        const level = clamp(Math.round(a * (ALPHA_LEVELS - 1)), 0, ALPHA_LEVELS - 1);
        const sp = levels[level];
        const half = size * 0.5 * 1.9;
        ctx.drawImage(sp, ps.x[i] - half, ps.y[i] - half, half * 2, half * 2);
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawTreeStar(view) {
    const tree = view.tree;
    if (!tree) return;
    const mix = clamp01(view.ps.mix);
    const fade = Math.pow(1 - mix, 1.6);
    if (fade <= 0.01) return;
    const burst = view.starBurst;
    const t = view.time;
    const { cx, starCy, starR } = tree.frame;
    ctx.globalCompositeOperation = 'lighter';

    const glowR = starR * (3.4 + burst * 5.2);
    ctx.globalAlpha = clamp01(0.4 * fade + burst * 0.55 * fade);
    ctx.drawImage(sprites.glow, cx - glowR, starCy - glowR, glowR * 2, glowR * 2);

    if (burst > 0.02) {
      const fl = starR * (5 + burst * 7);
      ctx.globalAlpha = clamp01(burst * 0.8 * fade);
      ctx.drawImage(sprites.flare, cx - fl / 2, starCy - fl / 2, fl, fl);
    }
    ctx.globalAlpha = 1;

    // 星形本体：小尺寸下比粒子更锐利
    const pts = tree.starPts;
    ctx.save();
    ctx.translate(cx, starCy);
    const scale = 1 + 0.06 * Math.sin(t * 1.1) + burst * 0.12;
    ctx.scale(scale, scale);
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, starR);
    g.addColorStop(0, `rgba(255,255,247,${0.95 * fade})`);
    g.addColorStop(0.42, `rgba(255,233,186,${0.82 * fade})`);
    g.addColorStop(1, `rgba(255,190,110,${0.16 * fade})`);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.lineWidth = Math.max(0.8, starR * 0.035);
    ctx.strokeStyle = `rgba(255,244,214,${0.55 * fade})`;
    ctx.stroke();
    ctx.restore();
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawHandField(view) {
    const hand = view.hand;
    if (!hand || !hand.present || hand.strength < 0.02) return;
    const mix = clamp01(view.ps.mix);
    // 力场只属于散开态。树形态下摄像头手不打扰树；指针模式给一点点"手在这里"的提示
    let vis = clamp01((mix - 0.08) / 0.22);
    if (view.simMode) vis = Math.max(vis, 0.36);
    if (vis <= 0.01) return;
    const r = hand.radius;
    const s = clamp01(hand.strength) * vis;
    const t = view.time;
    ctx.globalCompositeOperation = 'lighter';

    const g = ctx.createRadialGradient(hand.x, hand.y, r * 0.18, hand.x, hand.y, r);
    g.addColorStop(0, `rgba(255,226,170,${0.05 * s})`);
    g.addColorStop(0.62, `rgba(180,214,200,${0.055 * s})`);
    g.addColorStop(0.86, `rgba(255,214,150,${0.13 * s})`);
    g.addColorStop(1, 'rgba(255,200,130,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, r, 0, Math.PI * 2);
    ctx.fill();

    // 两道旋转的弧，读作"旋涡"
    for (let k = 0; k < 2; k++) {
      const rot = t * (0.9 + k * 0.55) + k * Math.PI;
      const rr = r * (0.74 + k * 0.12);
      ctx.beginPath();
      ctx.arc(hand.x, hand.y, rr, rot, rot + 1.15);
      ctx.lineWidth = Math.max(1, r * 0.016);
      ctx.strokeStyle = `rgba(255,229,180,${0.24 * s})`;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hand.x, hand.y, rr, rot + Math.PI, rot + Math.PI + 0.85);
      ctx.strokeStyle = `rgba(196,224,210,${0.16 * s})`;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawPhotos(view) {
    const list = view.photos;
    if (!list || !list.length) return;
    const mix = clamp01(view.ps.mix);
    if (mix < 0.01) return;
    for (let i = 0; i < list.length; i++) {
      const card = list[i];
      if (card.opacity <= 0.01) continue;
      drawCard(card);
    }
  }

  function drawCard(card) {
    const { x, y, w: cw, h: ch, rot, opacity, img } = card;
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.translate(x, y);
    ctx.rotate(rot);
    // 柔光
    const glowR = Math.max(cw, ch) * 1.15;
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = opacity * 0.5;
    ctx.drawImage(sprites.photoGlow, -glowR, -glowR, glowR * 2, glowR * 2);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = opacity;

    const r = Math.min(10, Math.min(cw, ch) * 0.07);
    // 投影
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = 'rgba(247,238,221,0.96)';
    roundRect(ctx, -cw / 2, -ch / 2, cw, ch, r);
    ctx.fill();
    ctx.restore();

    // 照片
    if (img) {
      const pad = Math.max(3, Math.min(cw, ch) * 0.045);
      const iw = cw - pad * 2;
      const ih = ch - pad * 2;
      const ir = Math.max(2, r - 2);
      ctx.save();
      roundRect(ctx, -iw / 2, -ih / 2, iw, ih, ir);
      ctx.clip();
      // object-fit: cover
      const sw = img.width;
      const sh = img.height;
      const scale = Math.max(iw / sw, ih / sh);
      const dw = sw * scale;
      const dh = sh * scale;
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      // 照片上压一层很淡的暖色，避免和冷色背景割裂
      ctx.fillStyle = 'rgba(255,214,160,0.06)';
      ctx.fillRect(-iw / 2, -ih / 2, iw, ih);
      ctx.restore();
      // 内描边
      ctx.beginPath();
      roundRect(ctx, -iw / 2, -ih / 2, iw, ih, ir);
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(60,40,24,0.35)';
      ctx.stroke();
    }

    // 外描边（暖金细线）
    ctx.beginPath();
    roundRect(ctx, -cw / 2, -ch / 2, cw, ch, r);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(241,196,124,0.55)';
    ctx.stroke();

    // 移除按钮（只在悬停/可交互时显示，由 card.showClose 控制）
    if (card.showClose) {
      const bx = cw / 2 - 12;
      const by = -ch / 2 + 12;
      ctx.beginPath();
      ctx.arc(bx, by, 8.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(12,18,22,0.62)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(241,196,124,0.5)';
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(bx - 3, by - 3);
      ctx.lineTo(bx + 3, by + 3);
      ctx.moveTo(bx + 3, by - 3);
      ctx.lineTo(bx - 3, by + 3);
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = 'rgba(255,238,214,0.9)';
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawFlash(view) {
    if (!view.flash || view.flash <= 0.01) return;
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(w / 2, h * 0.42, 0, w / 2, h * 0.42, Math.max(w, h) * 0.75);
    g.addColorStop(0, `rgba(255,224,170,${0.12 * view.flash})`);
    g.addColorStop(1, 'rgba(255,200,130,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
  }

  function draw(view) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(sky, 0, 0, w, h);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    drawBackgroundOverlays(view);
    drawParticles(view);
    drawTreeStar(view);
    drawPhotos(view);
    drawHandField(view);
    drawFlash(view);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(vignette, 0, 0, w, h);
  }

  function drawBackgroundOverlays(view) {
    const t = view.time;
    ctx.globalCompositeOperation = 'lighter';
    const auroraA = 0.6 + 0.4 * Math.sin(t * 0.11);
    const ax = w * (0.28 + 0.06 * Math.sin(t * 0.07));
    const ay = h * (0.22 + 0.04 * Math.cos(t * 0.09));
    const grdA = ctx.createRadialGradient(ax, ay, 0, ax, ay, Math.max(w, h) * 0.52);
    grdA.addColorStop(0, `rgba(40,92,78,${0.11 * auroraA})`);
    grdA.addColorStop(0.5, 'rgba(24,62,58,0.045)');
    grdA.addColorStop(1, 'rgba(12,30,30,0)');
    ctx.fillStyle = grdA;
    ctx.fillRect(0, 0, w, h);

    const bx = w * (0.72 + 0.05 * Math.cos(t * 0.06));
    const by = h * (0.34 + 0.05 * Math.sin(t * 0.08));
    const grdB = ctx.createRadialGradient(bx, by, 0, bx, by, Math.max(w, h) * 0.44);
    grdB.addColorStop(0, `rgba(54,74,120,${0.085 * (1 - auroraA * 0.5)})`);
    grdB.addColorStop(1, 'rgba(30,44,80,0)');
    ctx.fillStyle = grdB;
    ctx.fillRect(0, 0, w, h);

    if (!view.reducedMotion && orbit) {
      for (let i = 0; i < orbit.bokeh.length; i++) {
        const b = orbit.bokeh[i];
        const x = b.x + Math.sin(t * 0.05 + b.p) * 18;
        const y = b.y + Math.cos(t * 0.043 + b.p * 1.3) * 14;
        ctx.globalAlpha = b.a * (0.75 + 0.25 * Math.sin(t * 0.4 + b.p));
        ctx.drawImage(b.warm ? sprites.dust : sprites.glowCool, x - b.r, y - b.r, b.r * 2, b.r * 2);
      }
      ctx.globalAlpha = 1;
    }

    if (orbit) {
      for (let i = 0; i < orbit.stars.length; i++) {
        const s = orbit.stars[i];
        const tw = 0.55 + 0.45 * Math.sin(t * s.sp + s.p);
        ctx.globalAlpha = s.a * tw;
        const r = s.s * 3.4;
        ctx.drawImage(sprites.dust, s.x - r, s.y - r, r * 2, r * 2);
      }
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  return {
    resize,
    draw,
    get width() {
      return w;
    },
    get height() {
      return h;
    },
    get dpr() {
      return dpr;
    },
  };
}

function roundRect(c, x, y, w, h, r) {
  const rr = Math.min(r, Math.min(w, h) / 2);
  c.beginPath();
  c.moveTo(x + rr, y);
  c.lineTo(x + w - rr, y);
  c.arcTo(x + w, y, x + w, y + rr, rr);
  c.lineTo(x + w, y + h - rr);
  c.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  c.lineTo(x + rr, y + h);
  c.arcTo(x, y + h, x, y + h - rr, rr);
  c.lineTo(x, y + rr);
  c.arcTo(x, y, x + rr, y, rr);
  c.closePath();
}
