import { syntheticCases, DEFAULT_SIZE } from './shapes.js';
import { renderMask, renderCoverage, coverageToMask } from './raster.js';
import { runSelftest } from './selftest-core.js';

const W = DEFAULT_SIZE.W;
const H = DEFAULT_SIZE.H;
const cases = syntheticCases().filter((c) =>
  ['four', 'shaka', 'gun', 'thumbUp', 'hook', 'heart'].includes(c.id)
);

const mk = (mode) => (c) => {
  const data =
    mode === 'hard'
      ? renderMask(W, H, c.prims, 0, 7)
      : coverageToMask(renderCoverage(W, H, c.prims), mode);
  return { data, width: W, height: H };
};

for (const mode of ['hard', 'alpha']) {
  const res = runSelftest(cases, mk(mode), {});
  console.log('\n=== ' + mode + ' ===');
  for (const r of res.results) {
    console.log(
      r.id.padEnd(9),
      'expect ' + String(r.expect).padEnd(9),
      'actual ' + String(r.actual).padEnd(9),
      r.pass ? 'PASS' : 'FAIL'
    );
    if (r.diag) console.log('   diag  ' + JSON.stringify(r.diag));
    if (r.scores) console.log('   scores ' + JSON.stringify(r.scores).slice(0, 260));
  }
}
