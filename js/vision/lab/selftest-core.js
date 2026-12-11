/**
 * Shared selftest runner.
 *
 * `vision-lab.html?selftest=1` and lab/selftest-node.mjs both call this with
 * their own mask renderer, so the browser and the node run grade the exact same
 * cases with the exact same expectations.
 */
import { classifyMask } from '../cv/classify.js';

/**
 * @param {Array} cases from shapes.js syntheticCases()
 * @param {(c:any)=>({data:Uint8Array,width:number,height:number})} render
 * @param {object} [opts] extra classifyMask opts
 */
export function runSelftest(cases, render, opts) {
  const results = [];
  let passed = 0;
  for (const c of cases) {
    const mask = render(c);
    const t0 = now();
    const out = classifyMask(mask, { debug: true, ...opts });
    const ms = now() - t0;
    const actual = out.candidate;
    const ok = actual === c.expect;
    if (ok) passed++;
    results.push({
      id: c.id,
      note: c.note,
      expect: c.expect,
      actual,
      pass: ok,
      ms,
      hands: out.hands,
      hint: out.hint,
      confidence: out.confidence,
      scores: out.metrics.scores ? topScores(out.metrics.scores, 3) : [],
      features: out.metrics.hands || [],
      out,
    });
  }
  return {
    total: results.length,
    passed,
    passRate: results.length ? passed / results.length : 0,
    results,
  };
}

function now() {
  if (typeof performance !== 'undefined' && performance.now) return performance.now();
  return Date.now();
}

export function topScores(scores, k) {
  return Object.keys(scores)
    .map((id) => ({ id, score: scores[id] }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .filter((s) => s.score > 0.01);
}

const pad = (s, n) => {
  s = String(s);
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
};

/** ASCII table, safe to drop into a <pre> or a terminal. */
export function formatReport(res, verbose) {
  const lines = [];
  lines.push('gesture selftest — expected vs actual');
  lines.push(
    pad('#', 3) + pad('case', 13) + pad('expect', 10) + pad('actual', 10) + pad('result', 8) + pad('conf', 7) + pad('ms', 7)
  );
  lines.push('-'.repeat(58));
  res.results.forEach((r, i) => {
    lines.push(
      pad(i + 1, 3) +
        pad(r.id, 13) +
        pad(r.expect, 10) +
        pad(r.actual === null ? 'null' : r.actual, 10) +
        pad(r.pass ? 'PASS' : 'FAIL', 8) +
        pad(r.confidence.toFixed(2), 7) +
        pad(r.ms.toFixed(2), 7)
    );
    if (verbose || !r.pass) {
      if (r.scores.length) {
        lines.push(
          '     scores: ' +
            r.scores.map((s) => s.id + '=' + s.score.toFixed(2)).join('  ') +
            '   hint=' +
            r.hint +
            '  hands=' +
            r.hands
        );
      }
    }
  });
  lines.push('-'.repeat(58));
  lines.push(
    'PASSED ' + res.passed + '/' + res.total + '  (' + (res.passRate * 100).toFixed(1) + '%)'
  );
  return lines.join('\n');
}

/** One-line peak dump for tuning — not part of the pass/fail grade. */
export function dumpFeatures(res) {
  const out = [];
  for (const r of res.results) {
    out.push('# ' + r.id + ' -> ' + r.actual + (r.pass ? '' : ' (expect ' + r.expect + ')'));
    for (const h of r.features) {
      out.push(
        '  palm r=' +
          h.palm.r.toFixed(3) +
          ' axis=' +
          (h.axis === null ? 'null' : h.axis.toFixed(2)) +
          ' openness=' +
          h.openness.toFixed(2) +
          ' fill=' +
          h.fill.toFixed(2) +
          ' ext=' +
          h.extCount
      );
      for (const p of h.peaks) {
        out.push(
          '    peak ang=' +
            p.ang.toFixed(2) +
            ' rr=' +
            p.rr.toFixed(2) +
            ' w=' +
            p.width.toFixed(2) +
            ' up=' +
            p.upness.toFixed(2) +
            ' th=' +
            p.thumbness.toFixed(2) +
            ' asym=' +
            p.asym.toFixed(2)
        );
      }
      for (const o of h.holes) {
        out.push('    hole area=' + o.area + ' dist=' + o.dist.toFixed(2));
      }
    }
    out.push('');
  }
  return out.join('\n');
}
