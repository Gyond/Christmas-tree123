/**
 * Browser-behaviour emulation for the synthetic selftest.
 *
 * `node js/vision/lab/browser-emul.mjs`
 *
 * vision-lab.html renders the synthetic hands with real Canvas2D and reads the
 * pixels back with getImageData(). That surface antialiases, so the read-back
 * values differ from the node raster:
 *
 *   'red'   red channel of an unpremultiplied read  -> every touched pixel is 255
 *   'premul'red channel of a premultiplied read     -> round(coverage*255)
 *   'alpha' alpha channel thresholded at 50%        -> coverage >= 0.5
 *
 * This runner classifies all three so a regression in the lab's pixel handling
 * shows up on a machine without a browser.
 */
import { syntheticCases, DEFAULT_SIZE } from './shapes.js';
import { renderMask, renderCoverage, coverageToMask } from './raster.js';
import { runSelftest } from './selftest-core.js';

const W = DEFAULT_SIZE.W;
const H = DEFAULT_SIZE.H;
const cases = syntheticCases();

const MODES = [
  ['node raster (0/1)', (c) => renderMask(W, H, c.prims, c.jitter || 0, 7)],
  ['alpha >= 0.5   ', (c) => coverageToMask(renderCoverage(W, H, c.prims), 'alpha')],
  ['premul red 127 ', (c) => coverageToMask(renderCoverage(W, H, c.prims), 'premul')],
  ['red any>0 (BUG)', (c) => coverageToMask(renderCoverage(W, H, c.prims), 'red')],
];

const rows = [];
for (const [label, make] of MODES) {
  const res = runSelftest(cases, (c) => ({ data: make(c), width: W, height: H }), {});
  const fails = res.results.filter((r) => !r.pass);
  rows.push({ label, res, fails });
}

console.log('browser-path emulation (17 synthetic cases, 256x192)');
console.log('mask source          passed  rate     failures');
console.log('-'.repeat(78));
for (const { label, res, fails } of rows) {
  const list = fails.map((r) => r.id + '(' + (r.actual === null ? 'null' : r.actual) + ')').join(' ');
  console.log(
    label.padEnd(20) +
      `${res.passed}/${res.total}`.padEnd(8) +
      (res.passRate * 100).toFixed(1).padStart(5) +
      '%  ' +
      (list || '-')
  );
}

console.log('\nper-case, alpha threshold (what vision-lab now uses):');
const alpha = rows[1];
for (const r of alpha.res.results) {
  console.log(
    '  ' + r.id.padEnd(12) + 'expect ' + String(r.expect).padEnd(10) +
      'actual ' + String(r.actual).padEnd(10) + (r.pass ? 'PASS' : 'FAIL')
  );
}
