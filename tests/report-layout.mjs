/**
 * tests/report-layout.mjs — 不渲染像素，只把布局数字打出来（人工核对"是否越界/是否铺满"）。
 *
 *   node tests/report-layout.mjs
 */

import { createRng } from '../js/core/rng.js';
import { treeFrame, buildTree } from '../js/core/tree-layout.js';
import { buildScatter } from '../js/core/scatter-layout.js';
import { photoLayout } from '../js/core/photo-layout.js';

const VIEWS = [
  { name: '1440x900', w: 1440, h: 900, count: Math.round(Math.min(3500, Math.max(1800, (1440 * 900) / 380))) },
  { name: '390x844', w: 390, h: 844, count: Math.round(Math.min(1700, Math.max(1100, (390 * 844) / 240))) },
];

const pad = (n, d = 1) => Number(n.toFixed(d));

function bbox(xs, ys) {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] < x0) x0 = xs[i];
    if (xs[i] > x1) x1 = xs[i];
    if (ys[i] < y0) y0 = ys[i];
    if (ys[i] > y1) y1 = ys[i];
  }
  return { x0, x1, y0, y1 };
}

for (const v of VIEWS) {
  const { w, h, count, name } = v;
  const frame = treeFrame(w, h);
  const rng = createRng(0x5eed);
  const tree = buildTree(count, frame, rng);

  const tb = bbox(tree.x, tree.y);
  const outTree = tree.x.reduce((n, x, i) => n + (x < 0 || x > w || tree.y[i] < 0 || tree.y[i] > h ? 1 : 0), 0);

  const centerX = w * (h > w * 1.05 ? 0.5 : 0.545);
  const scatter = buildScatter(count, w, h, rng, {
    photoRects: [],
    tree,
    centerX,
    centerY: h * 0.5,
  });
  const sb = bbox(scatter.x, scatter.y);
  const outScat = scatter.x.reduce((n, x, i) => n + (x < 0 || x > w || scatter.y[i] < 0 || scatter.y[i] > h ? 1 : 0), 0);

  // 四象限覆盖（散开态不能留大块空白）
  const quad = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) {
    const q = (scatter.x[i] > w / 2 ? 1 : 0) + (scatter.y[i] > h / 2 ? 2 : 0);
    quad[q] += 1;
  }
  // 九宫格最小覆盖（找最空的一块）
  const grid = new Array(9).fill(0);
  for (let i = 0; i < count; i++) {
    const gx = Math.min(2, Math.floor((scatter.x[i] / w) * 3));
    const gy = Math.min(2, Math.floor((scatter.y[i] / h) * 3));
    grid[gy * 3 + gx] += 1;
  }

  // 照片卡
  const avoid = [
    { x: w * 0.14, y: h * 0.42, w: Math.min(w * 0.3, 400), h: h * 0.32 },
    { x: w * 0.5, y: h - 60, w: w * 0.5, h: 70 },
  ];
  const photos = photoLayout(4, w, h, createRng(0xbeef), { avoid });
  let minGap = Infinity;
  for (let i = 0; i < photos.length; i++) {
    for (let j = i + 1; j < photos.length; j++) {
      const a = photos[i];
      const b = photos[j];
      const dx = Math.abs(a.x - b.x) - (a.w + b.w) / 2;
      const dy = Math.abs(a.y - b.y) - (a.h + b.h) / 2;
      minGap = Math.min(minGap, Math.max(dx, dy));
    }
  }

  console.log('==== ' + name + '  particles=' + count + ' ====');
  console.log('  tree.frame   topY=' + pad(frame.topY) + ' baseY=' + pad(frame.baseY) +
    ' halfW=' + pad(frame.halfW) + ' cx=' + pad(frame.cx) +
    ' starCy=' + pad(frame.starCy) + ' starR=' + pad(frame.starR) +
    ' trunk=' + pad(frame.trunkHalf * 2) + 'px @y[' + pad(frame.trunkTopY) + ',' + pad(frame.trunkBottomY) + ']');
  console.log('  tree bbox    x[' + pad(tb.x0) + ',' + pad(tb.x1) + '] y[' + pad(tb.y0) + ',' + pad(tb.y1) + ']  out=' + outTree);
  console.log('  tree groups  ' + JSON.stringify(tree.groups));
  console.log('  scatter bbox x[' + pad(sb.x0) + ',' + pad(sb.x1) + '] y[' + pad(sb.y0) + ',' + pad(sb.y1) + ']  out=' + outScat);
  console.log('  scatter quad ' + JSON.stringify(quad) + '  min=' + Math.min.apply(null, quad));
  console.log('  scatter grid ' + JSON.stringify(grid) + '  min=' + Math.min.apply(null, grid));
  console.log('  photos       ' + photos.map((p) => pad(p.w) + 'x' + pad(p.h) + '@(' + Math.round(p.x) + ',' + Math.round(p.y) + ')').join('  '));
  console.log('  photo gap    ' + pad(minGap));
  console.log('');
}
