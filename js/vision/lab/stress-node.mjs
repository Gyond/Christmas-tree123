/**
 * Robustness runner: same cases, degraded masks.
 *
 *   node js/vision/lab/stress-node.mjs
 *
 * A clean 17/17 proves the pipeline is wired up; these variants show how much
 * of that survives noise, distance and tilt, which is what a real camera adds.
 */
import { syntheticCases, DEFAULT_SIZE } from './shapes.js';
import { renderMask, transformPrims } from './raster.js';
import { runSelftest } from './selftest-core.js';

const W = DEFAULT_SIZE.W;
const H = DEFAULT_SIZE.H;

const variants = [
  { name: 'clean', jitter: 0, xf: null },
  { name: 'noisy mask', jitter: 0.22, xf: null },
  { name: 'far (x0.72)', jitter: 0, xf: { scale: 0.72, cx: W / 2, cy: H / 2 } },
  { name: 'tilt 12deg', jitter: 0, xf: { rot: (12 * Math.PI) / 180, cx: W / 2, cy: H / 2 } },
  { name: 'tilt+noise', jitter: 0.18, xf: { rot: (10 * Math.PI) / 180, cx: W / 2, cy: H / 2 } },
];

const cases = syntheticCases();
const pad = (s, n) => String(s).padEnd(n);

console.log('robustness variants (same 17 cases, degraded masks)');
console.log(pad('variant', 14) + pad('passed', 8) + pad('rate', 8) + 'failures');
console.log('-'.repeat(72));

for (const v of variants) {
  const render = (c) => {
    const prims = v.xf ? transformPrims(c.prims, v.xf) : c.prims;
    return { data: renderMask(W, H, prims, Math.max(v.jitter, c.jitter || 0), 7), width: W, height: H };
  };
  const res = runSelftest(cases, render, {});
  const fails = res.results
    .filter((r) => !r.pass)
    .map((r) => r.id + '(' + (r.actual === null ? 'null' : r.actual) + ')')
    .join(' ');
  console.log(
    pad(v.name, 14) +
      pad(res.passed + '/' + res.total, 8) +
      pad((res.passRate * 100).toFixed(1) + '%', 8) +
      (fails || '-')
  );
}
