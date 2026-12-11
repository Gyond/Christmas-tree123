/**
 * tests/test-core.mjs — 纯逻辑单测（不碰 DOM、不碰浏览器）。
 * 运行：node tests/test-core.mjs
 */

import assert from 'node:assert/strict';
import { createRng, mulberry32, hashSeed } from '../js/core/rng.js';
import {
  clamp, clamp01, starPolygon, pointOnPolyline, polylineLength, stepSpring, easeOutCubic, overlapArea,
} from '../js/core/math.js';
import { treeFrame, buildTree, tierGeom, envelope, TIERS, TREE_ASPECT } from '../js/core/tree-layout.js';
import { buildScatter, pushOutOfRects } from '../js/core/scatter-layout.js';
import { photoLayout, MAX_PHOTOS } from '../js/core/photo-layout.js';
import { createGestureGate, POSE } from '../js/core/gesture-gate.js';
import {
  createSession, applyPose, tick, ceremonyProgress, igniteWave, MODE, CEREMONY_MS,
} from '../js/core/state.js';
import { handFromFrame, handFromFrame as _hf, pickPalm, hintQuality, smoothHand, mapContainerPoint } from '../js/core/stage-map.js';
import { TONE, ROLE, TONE_STOPS } from '../js/core/palette.js';

let pass = 0;
const failures = [];
function ok(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
}
function group(name) {
  console.log(`\n${name}`);
}

// ---------------------------------------------------------------- rng
group('rng');
ok('mulberry32 确定性', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  for (let i = 0; i < 50; i++) assert.equal(a(), b());
});
ok('createRng 同 seed 同序列', () => {
  const a = createRng('xmas');
  const b = createRng('xmas');
  for (let i = 0; i < 100; i++) assert.equal(a.next(), b.next());
});
ok('hashSeed 稳定且非零', () => {
  assert.equal(hashSeed('abc'), hashSeed('abc'));
  assert.notEqual(hashSeed('abc'), hashSeed('abd'));
});
ok('range/int 落在区间内', () => {
  const r = createRng(7);
  for (let i = 0; i < 2000; i++) {
    const v = r.range(-3, 5);
    assert.ok(v >= -3 && v < 5, `range out ${v}`);
    const n = r.int(2, 6);
    assert.ok(n >= 2 && n <= 6 && Number.isInteger(n), `int out ${n}`);
  }
});
ok('gauss 均值接近 0', () => {
  const r = createRng(9);
  let sum = 0;
  const N = 20000;
  for (let i = 0; i < N; i++) sum += r.gauss();
  const mean = sum / N;
  assert.ok(Math.abs(mean) < 0.03, `mean=${mean}`);
});

// ---------------------------------------------------------------- math
group('math');
ok('clamp / clamp01', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-5, 0, 3), 0);
  assert.equal(clamp01(0.5), 0.5);
  assert.equal(clamp01(NaN) === 0 || Number.isNaN(clamp01(NaN)), true);
});
ok('starPolygon 10 点、外径正确', () => {
  const pts = starPolygon(0, 0, 100, 0.42);
  assert.equal(pts.length, 10);
  let maxR = 0;
  for (const p of pts) maxR = Math.max(maxR, Math.hypot(p.x, p.y));
  assert.ok(Math.abs(maxR - 100) < 1e-6, `maxR=${maxR}`);
});
ok('polylineLength / pointOnPolyline 单调', () => {
  const pts = starPolygon(0, 0, 50, 0.4);
  const len = polylineLength(pts);
  assert.ok(len > 0);
  const a = pointOnPolyline(pts, 0);
  const b = pointOnPolyline(pts, 0.5);
  const c = pointOnPolyline(pts, 1);
  assert.ok(Number.isFinite(a.x) && Number.isFinite(b.x) && Number.isFinite(c.x));
  assert.ok(Math.abs(a.x - c.x) < 1e-6 && Math.abs(a.y - c.y) < 1e-6, '闭合折线首尾应重合');
});
ok('easeOutCubic 端点', () => {
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.ok(easeOutCubic(0.5) > 0.5);
});
ok('stepSpring 收敛到目标', () => {
  const out = [0, 0];
  for (let i = 0; i < 400; i++) stepSpring(out, out[0], out[1], 100, 8, 0.7, 1 / 60);
  assert.ok(Math.abs(out[0] - 100) < 0.5, `pos=${out[0]}`);
  assert.ok(Math.abs(out[1]) < 1, `vel=${out[1]}`);
});
ok('stepSpring 有惯性（不会一帧到位）', () => {
  const out = [0, 0];
  stepSpring(out, 0, 0, 100, 8, 0.6, 1 / 60);
  assert.ok(out[0] > 0 && out[0] < 100, `pos=${out[0]}`);
});ok('overlapArea', () => {
  assert.ok(overlapArea({ x: 0, y: 0, w: 10, h: 10 }, { x: 4, y: 0, w: 10, h: 10 }) > 0);
  assert.equal(overlapArea({ x: 0, y: 0, w: 10, h: 10 }, { x: 40, y: 0, w: 10, h: 10 }), 0);
});

// ---------------------------------------------------------------- palette
group('palette');
ok('每个 TONE 都有渐变定义', () => {
  for (const k of Object.keys(TONE)) {
    const t = TONE[k];
    assert.ok(TONE_STOPS[t], `missing TONE_STOPS[${t}]`);
  }
});
ok('TONE_STOPS 三段色完整、外缘 alpha 为 0', () => {
  assert.equal(TONE_STOPS.length, Object.keys(TONE).length);
  for (let i = 0; i < TONE_STOPS.length; i++) {
    const st = TONE_STOPS[i];
    assert.ok(typeof st.hot === 'string' && st.hot.length > 0, `hot ${i}`);
    assert.ok(typeof st.mid === 'string' && st.mid.length > 0, `mid ${i}`);
    assert.ok(typeof st.edge === 'string', `edge ${i}`);
    if (st.edge.startsWith('rgba')) {
      const parts = st.edge.slice(5, -1).split(',');
      assert.equal(Number(parts[3]), 0, `edge alpha ${i}`);
    }
  }
});

// ---------------------------------------------------------------- tree
group('tree layout');
const VIEWS = [
  { name: 'desktop', w: 1440, h: 900 },
  { name: 'mobile', w: 390, h: 844 },
  { name: 'tablet', w: 820, h: 1180 },
];

for (const vp of VIEWS) {
  for (const count of [600, 1500, 3200]) {
    ok(`tree ${vp.name} ${count}px：数量/边界/结构`, () => {
      const rng = createRng('tree-' + vp.name + count);
      const frame = treeFrame(vp.w, vp.h);
      const tree = buildTree(count, frame, rng);
      assert.equal(tree.count, count);
      assert.equal(tree.x.length, count);
      assert.equal(tree.y.length, count);
      assert.equal(tree.role.length, count);
      assert.ok(Math.abs(frame.height / (frame.halfW * 2) - TREE_ASPECT) < 0.01, '宽高比');
      let minY = Infinity;
      let maxY = -Infinity;
      let maxAbsDx = 0;
      const roleSeen = new Set();
      for (let i = 0; i < count; i++) {
        const x = tree.x[i];
        const y = tree.y[i];
        assert.ok(Number.isFinite(x) && Number.isFinite(y), `NaN at ${i}`);
        assert.ok(x >= -1 && x <= vp.w + 1, `x out ${x}`);
        assert.ok(y >= 0 && y <= vp.h, `y out ${y}`);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        maxAbsDx = Math.max(maxAbsDx, Math.abs(x - vp.w / 2));
        roleSeen.add(tree.role[i]);
        assert.ok(tree.ignite[i] >= 0 && tree.ignite[i] <= 1, 'ignite');
        assert.ok(tree.size[i] > 0, 'size');
      }
      assert.ok(maxAbsDx <= frame.halfW + 2, `宽 ${maxAbsDx} > ${frame.halfW}`);
      assert.ok(minY > 0 && minY < vp.h * 0.2, `树顶/星应该在画面上部, minY=${minY}`);
      assert.ok(maxY > vp.h * 0.6, `树底/树干应该在画面下部, maxY=${maxY}`);
      for (const r of [ROLE.BODY, ROLE.EDGE, ROLE.GARLAND, ROLE.STAR, ROLE.TRUNK, ROLE.RIM, ROLE.ORNAMENT, ROLE.INNER]) {
        assert.ok(roleSeen.has(r), `缺少角色 ${r}`);
      }
      // 星在最上方：星粒子的平均 y 必须小于树身平均 y
      let starY = 0;
      let starN = 0;
      let bodyY = 0;
      let bodyN = 0;
      for (let i = 0; i < count; i++) {
        if (tree.role[i] === ROLE.STAR) { starY += tree.y[i]; starN++; }
        if (tree.role[i] === ROLE.BODY) { bodyY += tree.y[i]; bodyN++; }
      }
      assert.ok(starY / starN < bodyY / bodyN, '星应在树身之上');
    });
  }
}

ok('tree 同 seed 完全可复现', () => {
  const f = treeFrame(1440, 900);
  const a = buildTree(1200, f, createRng('qa'));
  const b = buildTree(1200, f, createRng('qa'));
  for (let i = 0; i < 1200; i++) {
    assert.equal(a.x[i], b.x[i]);
    assert.equal(a.y[i], b.y[i]);
    assert.equal(a.tone[i], b.tone[i]);
  }
});

ok('tier 定义：rimR 随 k 单调增大，相邻层有落差', () => {
  let prev = 0;
  for (let k = 0; k < TIERS; k++) {
    const t = tierGeom(k);
    assert.ok(t.rimR > prev, '单调');
    prev = t.rimR;
    assert.ok(t.top < t.bot);
    assert.ok(envelope(t.bot) <= 1);
  }
});

ok('小粒子数也能完整生成', () => {
  for (const n of [40, 120, 260]) {
    const tree = buildTree(n, treeFrame(390, 844), createRng('mini' + n));
    let bad = 0;
    for (let i = 0; i < n; i++) if (!Number.isFinite(tree.x[i])) bad++;
    assert.equal(bad, 0);
  }
});

// ---------------------------------------------------------------- photos
group('photo layout');
for (const vp of VIEWS) {
  ok(`photos 4 张不互相压死 @${vp.name}`, () => {
    const cards = photoLayout(4, vp.w, vp.h, createRng('p4-' + vp.name), { avoid: [] });
    assert.equal(cards.length, 4);
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      assert.ok(c.x - c.w / 2 >= -2 && c.x + c.w / 2 <= vp.w + 2, 'x 越界');
      assert.ok(c.y - c.h / 2 >= -2 && c.y + c.h / 2 <= vp.h + 2, 'y 越界');
      assert.ok(c.delay >= 0 && c.delay <= 1, `delay ${c.delay}`);
      for (let j = 0; j < i; j++) {
        const o = cards[j];
        const ox = (c.w + o.w) / 2 - Math.abs(c.x - o.x);
        const oy = (c.h + o.h) / 2 - Math.abs(c.y - o.y);
        assert.ok(!(ox > 2 && oy > 2), `卡片 ${i} 与 ${j} 重叠 ${ox.toFixed(1)}x${oy.toFixed(1)}`);
      }
    }
  });
  ok(`photos 12 张都在界内且不重复 @${vp.name}`, () => {
    const cards = photoLayout(12, vp.w, vp.h, createRng('p12-' + vp.name), { avoid: [] });
    assert.equal(cards.length, 12);
    const keys = new Set();
    for (const c of cards) {
      assert.ok(c.x - c.w / 2 >= -2 && c.x + c.w / 2 <= vp.w + 2);
      assert.ok(c.y - c.h / 2 >= -2 && c.y + c.h / 2 <= vp.h + 2);
      const k = Math.round(c.x / 8) + ':' + Math.round(c.y / 8);
      assert.ok(!keys.has(k), '两张卡中心太近');
      keys.add(k);
    }
  });
  ok(`photos 避开标题/操作区 @${vp.name}`, () => {
    const avoid = [
      { x: vp.w / 2, y: vp.h * 0.1, w: vp.w * 0.6, h: vp.h * 0.18 },
      { x: vp.w / 2, y: vp.h * 0.92, w: vp.w * 0.8, h: vp.h * 0.14 },
    ];
    const cards = photoLayout(4, vp.w, vp.h, createRng('avoid-' + vp.name), { avoid });
    for (const c of cards) {
      for (const a of avoid) {
        const ox = (c.w + a.w) / 2 - Math.abs(c.x - a.x);
        const oy = (c.h + a.h) / 2 - Math.abs(c.y - a.y);
        assert.ok(!(ox > 12 && oy > 12), '照片压住 UI 区');
      }
    }
  });
}
ok('photos 0 张返回空数组', () => {
  assert.deepEqual(photoLayout(0, 1440, 900, createRng(1)), []);
});
ok('photos 上限 12', () => {
  const cards = photoLayout(20, 1440, 900, createRng(2), { avoid: [] });
  assert.ok(cards.length <= MAX_PHOTOS);
});

// ---------------------------------------------------------------- scatter
group('scatter layout');
for (const vp of VIEWS) {
  ok(`scatter 铺满且不压照片 @${vp.name}`, () => {
    const rng = createRng('sc-' + vp.name);
    const tree = buildTree(1200, treeFrame(vp.w, vp.h), createRng('sc-tree'));
    const cards = photoLayout(4, vp.w, vp.h, createRng('sc-ph'), { avoid: [] });
    const sc = buildScatter(1200, vp.w, vp.h, rng, { tree, photoRects: cards });
    assert.equal(sc.count, 1200);
    const quad = [0, 0, 0, 0];
    let inPhoto = 0;
    const cx = vp.w / 2;
    const cy = vp.h / 2;
    const bandHit = { band: 0, far: 0 };
    for (let i = 0; i < 1200; i++) {
      const x = sc.x[i];
      const y = sc.y[i];
      assert.ok(Number.isFinite(x) && Number.isFinite(y), 'NaN');
      assert.ok(x >= 0 && x <= vp.w, `x ${x}`);
      assert.ok(y >= 0 && y <= vp.h, `y ${y}`);
      quad[(x > cx ? 1 : 0) + (y > cy ? 2 : 0)]++;
      for (const c of cards) {
        if (Math.abs(x - c.x) < c.w / 2 + 4 && Math.abs(y - c.y) < c.h / 2 + 4) inPhoto++;
      }
      const d = Math.hypot(x - cx, y - cy);
      if (d < Math.min(vp.w, vp.h) * 0.3) bandHit.band++;
      else bandHit.far++;
    }
    assert.ok(inPhoto <= 1200 * 0.01, `压在照片上的粒子 ${inPhoto}`);
    for (let q = 0; q < 4; q++) assert.ok(quad[q] > 1200 * 0.06, `象限 ${q} 太空: ${quad[q]}`);
    assert.ok(bandHit.band > bandHit.far * 0.35, '中心密度应明显高于外围');
  });
}
ok('scatter 四角有粒子', () => {
  const vp = { w: 1440, h: 900 };
  const sc = buildScatter(2000, vp.w, vp.h, createRng('corner'), {});
  const margin = 90;
  let corners = 0;
  for (let i = 0; i < 2000; i++) {
    const x = sc.x[i];
    const y = sc.y[i];
    if ((x < margin || x > vp.w - margin) && (y < margin || y > vp.h - margin)) corners++;
  }
  assert.ok(corners >= 8, `四角粒子 ${corners}`);
});
ok('scatter delay 在 0..1', () => {
  const sc = buildScatter(800, 1440, 900, createRng('dly'), {});
  for (let i = 0; i < 800; i++) assert.ok(sc.delay[i] >= 0 && sc.delay[i] <= 1.001, `delay ${sc.delay[i]}`);
});
ok('pushOutOfRects 把点推出去', () => {
  const [x, y] = pushOutOfRects(100, 100, [{ x: 100, y: 100, w: 80, h: 40 }], 4);
  const outside = Math.abs(x - 100) >= 44 - 1e-6 || Math.abs(y - 100) >= 24 - 1e-6;
  assert.ok(outside, `${x},${y}`);
});

// ---------------------------------------------------------------- gesture gate
group('gesture gate');
function feed(gate, frames, input, step = 45, t0 = 0) {
  let t = t0;
  const out = [];
  for (let i = 0; i < frames; i++) {
    t += step;
    out.push(gate.update(t, input));
  }
  return { t, out };
}
ok('握拳保持 300ms 后触发一次', () => {
  const gate = createGestureGate({ holdMs: 300, cooldownMs: 800 });
  const fist = { present: true, pose: POSE.FIST, confidence: 0.9, quality: 'ok' };
  const r = feed(gate, 20, fist);
  const changes = r.out.filter((o) => o.changed);
  assert.equal(changes.length, 1, `changed=${changes.length}`);
  assert.equal(changes[0].pose, 'fist');
  assert.ok(r.out[6].progress > 0 && r.out[6].progress < 1, '中途 progress 应该在 (0,1)');
});
ok('短于 holdMs 不触发', () => {
  const gate = createGestureGate({ holdMs: 300 });
  const fist = { present: true, pose: POSE.FIST, confidence: 0.9, quality: 'ok' };
  const r = feed(gate, 4, fist, 40); // 160ms
  assert.equal(r.out.filter((o) => o.changed).length, 0);
});
ok('抖动的姿态不触发（握拳-张开交替每帧）', () => {
  const gate = createGestureGate({ holdMs: 300 });
  let t = 0;
  let changes = 0;
  for (let i = 0; i < 60; i++) {
    t += 45;
    const pose = i % 2 === 0 ? POSE.FIST : POSE.OPEN;
    const out = gate.update(t, { present: true, pose, confidence: 0.9, quality: 'ok' });
    if (out.changed) changes++;
  }
  assert.equal(changes, 0);
});
ok('切换后 cooldown 内不再切换', () => {
  const gate = createGestureGate({ holdMs: 100, cooldownMs: 800 });
  const fist = { present: true, pose: POSE.FIST, confidence: 0.9, quality: 'ok' };
  const open = { present: true, pose: POSE.OPEN, confidence: 0.9, quality: 'ok' };
  let t = 0;
  let events = 0;
  for (let i = 0; i < 8; i++) { t += 40; if (gate.update(t, fist).changed) events++; }
  // 立刻张开（还在 cooldown）
  for (let i = 0; i < 10; i++) { t += 40; if (gate.update(t, open).changed) events++; }
  assert.equal(events, 1, `events=${events}`);
  // cooldown 过后再张开 → 触发
  for (let i = 0; i < 20; i++) { t += 40; if (gate.update(t, open).changed) events++; }
  assert.equal(events, 2, `events=${events}`);
});
ok('过暗 / 丢手不触发', () => {
  const gate = createGestureGate({ holdMs: 100 });
  let t = 0;
  let changes = 0;
  for (let i = 0; i < 40; i++) {
    t += 45;
    const quality = i < 10 ? 'dark' : i < 20 ? 'backlit' : 'ok';
    const present = i >= 20;
    if (gate.update(t, { present, pose: i < 20 ? POSE.FIST : null, confidence: 0.9, quality }).changed) changes++;
  }
  assert.equal(changes, 0);
});
ok('丢手后重新握拳仍能触发（不卡死）', () => {
  const gate = createGestureGate({ holdMs: 120, cooldownMs: 100 });
  const fist = { present: true, pose: POSE.FIST, confidence: 0.9, quality: 'ok' };
  const absent = { present: false, pose: null, confidence: 0, quality: 'ok' };
  let t = 0;
  let changes = 0;
  for (let i = 0; i < 10; i++) { t += 45; if (gate.update(t, fist).changed) changes++; }
  for (let i = 0; i < 10; i++) { t += 45; if (gate.update(t, absent).changed) changes++; }
  const open = { present: true, pose: POSE.OPEN, confidence: 0.9, quality: 'ok' };
  for (let i = 0; i < 20; i++) { t += 45; if (gate.update(t, open).changed) changes++; }
  assert.equal(changes, 2, `changes=${changes}`);
});
ok('sensor holdProgress>=0.98 视为满足', () => {
  const gate = createGestureGate({ holdMs: 400 });
  let t = 0;
  let changes = 0;
  for (let i = 0; i < 3; i++) {
    t += 45;
    if (gate.update(t, { present: true, pose: POSE.FIST, confidence: 0.9, quality: 'ok', progress: 1 }).changed) changes++;
  }
  assert.equal(changes, 1);
});
ok('低置信度不触发', () => {
  const gate = createGestureGate({ holdMs: 100 });
  let t = 0;
  let changes = 0;
  for (let i = 0; i < 20; i++) {
    t += 45;
    if (gate.update(t, { present: true, pose: POSE.FIST, confidence: 0.2, quality: 'ok' }).changed) changes++;
  }
  assert.equal(changes, 0);
});

// ---------------------------------------------------------------- state machine
group('state machine');
ok('首次握拳 = 开场，状态仍留在树', () => {
  const s = createSession();
  const fx = applyPose(s, 'fist', 1000);
  assert.deepEqual(fx.map((f) => f.type), ['ceremony']);
  assert.equal(s.started, true);
  assert.equal(s.mode, MODE.TREE);
});
ok('开场前张开不触发', () => {
  const s = createSession();
  assert.equal(applyPose(s, 'open', 500).length, 0);
  assert.equal(s.mode, MODE.TREE);
});
ok('张开 → 散开，再握拳 → 汇聚，可反复', () => {
  const s = createSession();
  applyPose(s, 'fist', 1000);
  assert.deepEqual(applyPose(s, 'open', 2000).map((f) => f.type), ['scatter']);
  assert.equal(s.mode, MODE.SCATTER);
  assert.deepEqual(applyPose(s, 'fist', 3000).map((f) => f.type), ['gather']);
  assert.equal(s.mode, MODE.TREE);
  assert.deepEqual(applyPose(s, 'open', 4000).map((f) => f.type), ['scatter']);
  assert.equal(s.mode, MODE.SCATTER);
  assert.equal(s.toggles, 3);
});
ok('重复同一姿态不重复触发', () => {
  const s = createSession();
  applyPose(s, 'fist', 1000);
  assert.equal(applyPose(s, 'fist', 1100).length, 0);
  applyPose(s, 'open', 2000);
  assert.equal(applyPose(s, 'open', 2100).length, 0);
});
ok('开场动画 3.4s 后 tick 出 ceremonyEnd 一次', () => {
  const s = createSession();
  applyPose(s, 'fist', 1000);
  assert.equal(tick(s, 2000).length, 0);
  assert.deepEqual(tick(s, 1000 + CEREMONY_MS).map((f) => f.type), ['ceremonyEnd']);
  assert.equal(tick(s, 1000 + CEREMONY_MS + 500).length, 0);
  assert.ok(ceremonyProgress(s, 9000) >= 2);
});
ok('igniteWave 单调、边界正确', () => {
  assert.equal(igniteWave(0, 0.5), 0);
  assert.equal(igniteWave(2, 0.5), 1);
  for (let ign = 0; ign <= 1; ign += 0.1) {
    let prev = -1;
    for (let p = 0; p <= 2; p += 0.05) {
      const v = igniteWave(p, ign);
      assert.ok(v >= prev - 1e-9, `非单调 p=${p}`);
      assert.ok(v >= 0 && v <= 1);
      prev = v;
    }
    assert.equal(igniteWave(2, ign), 1);
  }
  // 底层（ignite 小）先亮
  assert.ok(igniteWave(0.3, 0.1) > igniteWave(0.3, 0.9));
});

// ---------------------------------------------------------------- stage map
group('stage map');
ok('handFromFrame 取最大掌心并归一化', () => {
  const frame = {
    tracking: true,
    palms: [{ x: 0.2, y: 0.3, r: 0.05 }, { x: 0.8, y: 0.6, r: 0.11 }],
    hint: null,
  };
  const h = handFromFrame(frame);
  assert.equal(h.present, true);
  assert.equal(h.x, 0.8);
  assert.equal(h.y, 0.6);
  assert.equal(h.quality, 'ok');
});
ok('handFromFrame 无手时 present=false', () => {
  assert.equal(handFromFrame({ tracking: false, palms: [], hint: 'tooDark' }).present, false);
  assert.equal(handFromFrame(null).present, false);
});
ok('hintQuality 映射', () => {
  assert.equal(hintQuality('tooDark'), 'dark');
  assert.equal(hintQuality('backlit'), 'backlit');
  assert.equal(hintQuality('steady'), 'steady');
  assert.equal(hintQuality(null), 'ok');
});
ok('pickPalm 无手返回 null', () => {
  assert.equal(pickPalm({ tracking: true, palms: [] }), null);
  assert.equal(pickPalm(null), null);
});
ok('smoothHand 收敛', () => {
  let p = { x: 0, y: 0 };
  for (let i = 0; i < 120; i++) p = smoothHand(p, { x: 1, y: 1 }, 1 / 60, 12);
  assert.ok(Math.abs(p.x - 1) < 1e-3 && Math.abs(p.y - 1) < 1e-3);
});
ok('mapContainerPoint 换算', () => {
  const p = mapContainerPoint(0.5, 0.5, { left: 100, top: 200, width: 400, height: 300 }, 1000, 500);
  assert.equal(p.x, 0.3);
  assert.equal(p.y, 0.7);
});

// ---------------------------------------------------------------- done
const total = pass + failures.length;
console.log(`\n${failures.length === 0 ? 'PASSED' : 'FAILED'} ${pass}/${total}`);
if (failures.length) {
  for (const f of failures) console.log(`\n[${f.name}]\n${f.err.stack || f.err.message}`);
  process.exit(1);
}
