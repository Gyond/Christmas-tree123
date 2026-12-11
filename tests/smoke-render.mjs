/**
 * smoke-render.mjs — 无浏览器环境下的"渲染管线冒烟测试"
 *
 * 为什么要有它：沙箱里不能开浏览器，而"控制台报错 / 白屏"是验收项 A 的硬伤。
 * 这里用一个 Proxy 假 2D 上下文把 renderer.js / sprites.js 真跑一遍，
 * 覆盖六种 QA 场景 × 两种视口，并顺便用数值断言两件用户明确要求的事：
 *   F. 树形态下照片 opacity 全部 ≤ 0.01（画不出来）
 *   G. 散开态手位附近确实被"拨开"（手位半径内的粒子数显著下降）
 *
 * 跑法：node tests/smoke-render.mjs
 */
import { createRng } from '../js/core/rng.js';
import { buildTree, treeFrame } from '../js/core/tree-layout.js';
import { buildScatter } from '../js/core/scatter-layout.js';
import { photoLayout } from '../js/core/photo-layout.js';
import { createParticles } from '../js/app/particles.js';
import { createRenderer } from '../js/app/renderer.js';
import { buildSpriteSet } from '../js/app/sprites.js';
import { createPhotoManager } from '../js/app/photos.js';

/* ---------- 假 DOM / 假 2D 上下文 ---------- */
let ctxCalls = 0;
function makeCtx() {
  const gradient = { addColorStop() {} };
  const target = {};
  const handler = {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createConicGradient') return () => gradient;
      if (k === 'createPattern') return () => ({ setTransform() {} });
      if (k === 'measureText') return () => ({ width: 12 });
      if (k === 'getImageData') return (x, y, w = 1, h = 1) => ({ data: new Uint8ClampedArray(4 * w * h), width: w, height: h });
      if (k === 'canvas') return t.canvas;
      return (...args) => {
        ctxCalls++;
        return undefined;
      };
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    },
  };
  return new Proxy(target, handler);
}
function makeCanvas(w = 8, h = 8) {
  const c = { width: w, height: h, style: {}, clientWidth: w, clientHeight: h };
  const ctx = makeCtx();
  ctx.canvas = c;
  c.getContext = () => ctx;
  c.getBoundingClientRect = () => ({ left: 0, top: 0, width: w, height: h, right: w, bottom: h });
  return c;
}
globalThis.document = {
  createElement: (tag) => makeCanvas(tag === 'video' ? 320 : 8, 8),
  documentElement: { setAttribute() {}, removeAttribute() {}, hasAttribute: () => false },
  hidden: false,
  addEventListener() {},
};
globalThis.window = { devicePixelRatio: 2, addEventListener() {} };

/* ---------- 断言小工具 ---------- */
let pass = 0;
const fails = [];
function ok(cond, name, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}${extra ? '  ' + extra : ''}`);
  } else {
    fails.push(name + (extra ? '  ' + extra : ''));
    console.log(`  FAIL ${name}${extra ? '  ' + extra : ''}`);
  }
}

const DT = 16.67;
const sprites = buildSpriteSet();
ok(!!sprites && typeof sprites === 'object', 'sprite 集构建', `keys=${Object.keys(sprites).join(',')}`);

const AVOID = [
  { x: 20, y: 20, w: 420, h: 200 },
  { x: 0, y: 0, w: 1440, h: 76 },
  { x: 0, y: 816, w: 1440, h: 84 },
];

for (const [W, H] of [[1440, 900], [390, 844]]) {
  const frame = treeFrame(W, H);
  const rng = createRng(20241225);
  const count = W > 700 ? 3411 : 1372;

  const tree = buildTree(count, frame, createRng(20241225));
  const scatter = buildScatter(count, W, H, createRng(20241225 + 7), { avoid: AVOID });

  console.log(`\n[${W}x${H}] count=${count} tree=${tree.x.length} scatter=${scatter.x.length}`);
  ok(tree.x.length === count && scatter.x.length === count, '目标点数量与粒子数一致');

  const canvas = makeCanvas(W, H);
  const renderer = createRenderer(canvas, sprites);
  renderer.resize(W, H, 2);
  ok(canvas.width === W * 2 && canvas.height === H * 2, 'canvas 按 dpr=2 放大', `${canvas.width}x${canvas.height}`);

  // --- F：树形态照片必须不可见 ---
  const pm = createPhotoManager({ rng: createRng(99), max: 12 });
  for (let i = 0; i < 4; i++) pm.addCanvas(makeCanvas(120, 90));
  pm.relayout(W, H, AVOID);
  for (let i = 0; i < 30; i++) pm.step(DT, { mix: 0, hand: null, time: i * DT, minDim: Math.min(W, H), reducedMotion: false });
  const treeOpacities = pm.drawList().map((c) => c.opacity);
  ok(pm.count === 4, '照片管理器接受 4 张', `count=${pm.count}`);
  ok(treeOpacities.every((o) => o <= 0.01), 'F 树形态照片 opacity 全为 0', `[${treeOpacities.map((o) => o.toFixed(3)).join(', ')}]`);

  // --- 各场景渲染 ---
  const scenarios = [
    ['tree', 0, -1, false],
    ['ceremony', 0, 0.55, false],
    ['scatter', 1, 1, false],
    ['photos', 1, 1, true],
    ['tree-photos', 0, -1, true],
    ['hand', 1, 1, false],
  ];

  for (const [name, mixTarget, ceremonyProgress, withPhotos] of scenarios) {
    const ps = createParticles(count, createRng(20241225));
    ps.setTargets(tree, scatter, { snap: true });
    ps.setMode(mixTarget ? 'scatter' : 'tree', { snap: true });

    const handBoth = name === 'hand' ? { present: true, x: W * 0.3, y: H * 0.45, radius: Math.min(W, H) * 0.19, strength: 1, speed: 140 } : null;
    let minDist = Infinity;
    for (let i = 0; i < 90; i++) {
      ps.step(DT, { hand: handBoth, minDim: Math.min(W, H), reducedMotion: false });
      // 只在"最后一帧"取最近距离：飞行途中粒子穿过掌心是正常的，
      // 稳态之后掌心还空着，才是真的"被拨开"。
      if (handBoth && i === 89) for (let k = 0; k < count; k++) {
        const d = Math.hypot(ps.x[k] - handBoth.x, ps.y[k] - handBoth.y);
        if (d < minDist) minDist = d;
      }
    }

    const view = {
      time: 1.5 + 90 * 0.01667,
      ps,
      quality: 1,
      ceremonyProgress,
      starBurst: ceremonyProgress >= 0 ? 0.55 : 0,
      tree,
      hand: handBoth,
      photos: withPhotos ? pm : null,
      flash: 0,
      reducedMotion: false,
      simMode: true,
    };

    // 照片管理器按本场景的形态喂 90 帧，让它的 opacity/位移真正到达稳态
    if (withPhotos) {
      for (let i = 0; i < 90; i++) {
        pm.step(DT, { mix: mixTarget, hand: handBoth, time: 1.5 + i * 0.01667, minDim: Math.min(W, H), reducedMotion: false });
      }
    }

    const before = ctxCalls;
    let err = null;
    try {
      renderer.draw(view);
    } catch (e) {
      err = e;
    }
    const calls = ctxCalls - before;
    ok(!err, `${name} 渲染无异常`, err ? String(err && err.stack || err).slice(0, 160) : `calls=${calls}`);
    ok(calls > 400, `${name} 有实际绘制调用`, `calls=${calls}`);
    ok(ps.mix > 0.99 || mixTarget === 0 ? true : false, `${name} mix 到位`, `mix=${ps.mix.toFixed(3)}`);
    ok(!Number.isNaN(ps.mix) && Number.isFinite(ps.x[0]) && Number.isFinite(ps.y[0]), `${name} 无 NaN`, `x0=${ps.x[0].toFixed(1)} y0=${ps.y[0].toFixed(1)}`);

    if (name === 'hand') {
      // --- G：手位附近被拨开 ---
      const r = Math.min(W, H) * 0.11; // 约 100px（桌面）：这是"掌心必须空出来"的判定区
      let inside = 0;
      for (let k = 0; k < count; k++) {
        if (Math.hypot(ps.x[k] - handBoth.x, ps.y[k] - handBoth.y) < r) inside++;
      }
      const baselinePs = createParticles(count, createRng(20241225));
      baselinePs.setTargets(tree, scatter, { snap: true });
      baselinePs.setMode('scatter', { snap: true });
      for (let i = 0; i < 90; i++) baselinePs.step(DT, { hand: null, minDim: Math.min(W, H), reducedMotion: false });
      let baseInside = 0;
      for (let k = 0; k < count; k++) {
        if (Math.hypot(baselinePs.x[k] - handBoth.x, baselinePs.y[k] - handBoth.y) < r) baseInside++;
      }
      const ratio = baseInside ? inside / baseInside : 1;
      ok(ratio < 0.55, 'G 手位半径内粒子显著减少', `inside=${inside} base=${baseInside} ratio=${ratio.toFixed(2)} minDist=${minDist.toFixed(0)}px`);
    }

    if (name === 'photos') {
      const list = pm.drawList();
      const sizes = list.map((c) => `${Math.round(c.w)}x${Math.round(c.h)}`);
      const op = list.map((c) => c.opacity.toFixed(2));
      ok(list.length === 4, 'photos 场景 4 张可见', sizes.join(' '));
      ok(list.every((c) => c.opacity > 0.9), 'D 照片完全淡入', `opacity=[${op.join(',')}]`);
      // 两两不叠（旋转后的包围盒近似）
      let worst = 1e9;
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const dx = Math.abs(a.x - b.x) - (a.w + b.w) / 2;
        const dy = Math.abs(a.y - b.y) - (a.h + b.h) / 2;
        worst = Math.min(worst, Math.max(dx, dy));
      }
      ok(worst > -0.35 * Math.min(list[0].w, list[0].h), 'E 照片互不压死', `minGap≈${worst.toFixed(0)}px`);
    }
  }
}

console.log(`\n${fails.length ? 'FAILED' : 'PASSED'}  ${pass}/${pass + fails.length}`);
if (fails.length) {
  fails.forEach((f) => console.log('  - ' + f));
  process.exitCode = 1;
}
