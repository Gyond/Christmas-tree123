/**
 * Node runner: `node js/vision/lab/selftest-node.mjs [--dump] [--verbose] [--perf]`
 *
 * Lives outside the browser path on purpose — it is the only way to get real
 * pass/fail numbers on a machine without a camera.
 */
import { syntheticCases, DEFAULT_SIZE } from './shapes.js';
import { renderMask, transformPrims } from './raster.js';
import { runSelftest, formatReport, dumpFeatures } from './selftest-core.js';
import { classifyMask } from '../cv/classify.js';

const args = new Set(process.argv.slice(2));
const W = DEFAULT_SIZE.W;
const H = DEFAULT_SIZE.H;

const argVal = (name, dflt) => {
  for (const a of args) {
    if (a.startsWith('--' + name + '=')) return Number(a.split('=')[1]);
  }
  return dflt;
};
const rot = (argVal('rot', 0) * Math.PI) / 180;
const scale = argVal('scale', 1);
const xf = rot || scale !== 1 ? { rot, scale, cx: W / 2, cy: H / 2 } : null;
const jitter = argVal('jitter', 0);

const cases = syntheticCases();
const render = (c) => {
  const prims = xf ? transformPrims(c.prims, xf) : c.prims;
  return { data: renderMask(W, H, prims, Math.max(jitter, c.jitter || 0), 7), width: W, height: H };
};

const res = runSelftest(cases, render, {});
console.log(formatReport(res, args.has('--verbose')));
if (args.has('--dump')) {
  console.log('\n' + dumpFeatures(res));
  for (const r of res.results) {
    if (!r.pass) console.log(r.id + ' diag ' + JSON.stringify(r.diag) + '\n   scores ' + JSON.stringify(r.scores));
  }
}

if (args.has('--perf')) {
  const mask = render(cases.find((c) => c.id === 'five'));
  for (let i = 0; i < 20; i++) classifyMask(mask, {}); // warm the pool
  const iters = 300;
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) classifyMask(mask, {});
  const t1 = performance.now();
  const per = (t1 - t0) / iters;

  // worst case: two hands + split path
  const two = render(cases.find((c) => c.id === 'pray'));
  const t2 = performance.now();
  for (let i = 0; i < iters; i++) classifyMask(two, {});
  const t3 = performance.now();

  console.log(
    '\nperf: ' +
      per.toFixed(2) +
      ' ms/frame (1 hand)   ' +
      ((t3 - t2) / iters).toFixed(2) +
      ' ms/frame (2 hands)   @' +
      W +
      'x' +
      H
  );
}



