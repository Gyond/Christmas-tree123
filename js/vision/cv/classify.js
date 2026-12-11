/**
 * classifyMask(mask, opts) — pure shape classification on a binary hand mask.
 *
 * This module is the whole "gesture brain" and is deliberately independent of
 * the camera: hand.js only grabs frames, downsamples them and feeds masks in.
 * vision-lab.html?selftest=1 and lab/selftest-node.mjs use the same entry point
 * with synthesised masks, which is how the pipeline is verified without a
 * camera on this machine.
 *
 * @param {{data: Uint8Array|Uint8ClampedArray, width: number, height: number}} mask
 *        Non-zero = hand. 0/255 (canvas alpha/luma) and 0/1 both work.
 * @param {object} [opts]
 *        minAreaRatio  smallest blob worth looking at, fraction of the frame (0.006)
 *        maxHands      1 | 2 (2)
 *        denoise       morphological opening (true)
 *        close         morphological closing, bridges 1px gaps in the OK ring (true)
 *        threshold     override the automatic binarisation threshold
 *        splitPalms    split a wide blob into two hands (true)
 *        debug         include per-hand geometry in `metrics.hands`
 * @returns {{
 *   ok: boolean, hands: 0|1|2, candidate: (string|null), confidence: number,
 *   hint: (string|null), palms: Array<{x,y,r}>, fingerTips: Array<object>,
 *   metrics: object
 * }}
 */
import { clamp01, band, wrapPi, scratch, scratchEnter, scratchExit } from './util.js';
import {
  estimateThreshold,
  binarize,
  majority3,
  open4,
  close4,
  label8,
  componentBox,
  extractComponent,
} from './mask.js';
import { analyzeBlob, FINGERS } from './features.js';

export const GESTURE_IDS = [
  'n0',
  'n1',
  'n2',
  'n3',
  'n4',
  'n5',
  'n6',
  'n7',
  'n8',
  'n9',
  'ok',
  'heart',
  'pray',
  'openBoth',
  'wave',
  'thumbUp',
  'antlers',
  'burst',
];

/** Gestures that only the temporal layer (hand.js) can produce. */
export const TEMPORAL_IDS = ['wave', 'burst'];

/**
 * Peaks pointing further down than this are the wrist/forearm, not a finger.
 * (Keep them for the silhouette, drop them from every finger rule.)
 */
const DOWNWARD = 2.2;

const boxScratch = { minX: 0, minY: 0, maxX: 0, maxY: 0, area: 0, w: 0, h: 0 };

function emptyResult(hint) {
  return {
    ok: false,
    hands: 0,
    candidate: null,
    confidence: 0,
    hint: hint || 'moveIntoFrame',
    palms: [],
    fingerTips: [],
    metrics: {},
  };
}

function gate(x) {
  return x ? 1 : 0;
}

function angSpan(list) {
  if (list.length < 2) return 0;
  return Math.abs(wrapPi(list[list.length - 1].ang - list[0].ang));
}

/** Greedy peak -> finger name assignment (used for the fingerTips payload). */
export function assignNames(peaks, palmR) {
  const names = peaks.map(() => null);
  const costs = [];
  for (let i = 0; i < peaks.length; i++) {
    for (let s = 0; s < 5; s++) {
      const expD = [-1.3, -0.16, 0.06, 0.3, 0.55][s];
      const expR = [1.62, 2.2, 2.32, 2.15, 1.88][s];
      const d = peaks[i].delta;
      costs.push({
        i,
        s,
        c:
          Math.min(Math.abs(wrapPi(d - expD)), Math.abs(wrapPi(d + expD))) +
          Math.abs(peaks[i].rr - expR) * 0.25,
      });
    }
  }
  costs.sort((a, b) => a.c - b.c);
  const usedName = {};
  const usedPeak = {};
  for (const c of costs) {
    if (usedPeak[c.i] || usedName[c.s]) continue;
    usedPeak[c.i] = 1;
    usedName[c.s] = 1;
    names[c.i] = FINGERS[c.s];
  }
  for (let i = 0; i < names.length; i++) if (!names[i]) names[i] = 'index';
  return names;
}

// ---------------------------------------------------------------------------
// single-hand scoring
// ---------------------------------------------------------------------------

// Populated by scoreHand for `{detail:true}` diagnostics; not part of the result.
let LAST_DIAG = null;

/**
 * @param {object} h analyzeBlob result
 * @param {Array} P its peaks, already filtered of wrist/forearm peaks
 */
function scoreHand(h, P) {
  const S = {};
  const palmR = h.palmR;
  const palmArea = h.palmArea || Math.PI * palmR * palmR;
  // Finger tests use p.delta (relative to the hand axis), not the image
  // vertical: that keeps them valid when the wrist is tilted.
  const up = P.filter((p) => Math.abs(p.delta) < 1.2 && p.rr >= 1.4 && Math.abs(p.rr * Math.sin(p.delta)) < 1.05);
  const nUp = up.length;
  const hole = h.holes.length ? h.holes[0] : null;
  const holeRel = hole ? hole.dist / palmR : 0;
  const holeFrac = hole ? hole.area / palmArea : 0;
  const holeRim = !!hole && holeRel >= 0.95 && holeRel <= 3.4 && holeFrac >= 0.004;
  const thumbSide =
    P.find((p) => p.thumbness >= 0.45 && Math.abs(p.rr * Math.sin(p.delta)) >= 0.55 && p.width <= 0.8) || null;
  const longThin = P.filter((p) => p.rr >= 1.88 && p.width <= 0.32);
  const span = angSpan(P);
  const openness = h.openness;
  const longest = P.reduce((a, p) => (!a || p.r > a.r ? p : a), null);
  const spanUp = angSpan(up);

  const top = up[0] || null;
  const gapThumb = P.length >= 2 && thumbSide ? Math.abs(wrapPi((P.find((p) => p !== thumbSide) || P[0]).ang - thumbSide.ang)) : 0;
  const other = thumbSide ? P.find((p) => p !== thumbSide) || null : null;

  // --- n0 fist -------------------------------------------------------------
  S.n0 =
    nUp === 0 && !holeRim && openness < 1.55
      ? 0.52 + 0.3 * band(openness, 1.0, 1.42, 0.2) + 0.18 * band(span, 0.6, 1.6, 0.5)
      : 0;

  // --- 1..5 extended fingers ----------------------------------------------
  S.n1 =
    top && nUp === 1 && !thumbSide && longThin.length >= 1
      ? 0.62 + 0.22 * band(top.rr, 1.95, 3.3, 0.4) + 0.16 * band(Math.abs(top.delta), 0, 0.4, 0.6)
      : 0;

  S.n2 =
    top && nUp === 2 && !thumbSide && spanUp < 0.8 && longThin.length >= 2
      ? 0.64 + 0.22 * band(spanUp, 0.04, 0.55, 0.3) + 0.14 * band(openness, 1.9, 2.8, 0.4)
      : 0;

  S.n3 =
    nUp === 3 && !thumbSide && spanUp < 1.3 && longThin.length >= 3
      ? 0.64 + 0.2 * band(spanUp, 0.25, 1.0, 0.4) + 0.16 * band(openness, 2.0, 2.9, 0.4)
      : 0;

  S.n4 =
    nUp === 4 && !thumbSide && spanUp < 1.9
      ? 0.62 + 0.2 * band(spanUp, 0.4, 1.4, 0.5) + 0.18 * band(openness, 2.0, 2.9, 0.4)
      : 0;

  S.n5 =
    nUp >= 4 && thumbSide && openness > 1.7 && span > 0.75
      ? 0.62 + 0.22 * band(span, 0.95, 2.0, 0.5) + 0.16 * band(openness, 2.05, 2.95, 0.4)
      : 0;

  // --- n6 shaka: thumb + pinky only, huge angular gap ----------------------
  S.n6 =
    P.length === 2 && thumbSide && other && !holeRim && gapThumb > 1.25 && other.width < 0.34 && other.rr < 2.4
      ? 0.6 + 0.22 * band(gapThumb, 1.45, 2.6, 0.35) + 0.18 * band(thumbSide.rr, 1.3, 1.95, 0.35)
      : 0;

  // --- n7 pinch: tips form a closed loop, other fingers folded -------------
  const pinchDist =
    h.slots.thumb && h.slots.index
      ? Math.hypot(h.slots.thumb.x - h.slots.index.x, h.slots.thumb.y - h.slots.index.y) / palmR
      : 9;
  const n7Ring =
    holeRim && nUp <= 2
      ? 0.62 + 0.2 * band(holeRel, 1.0, 2.4, 0.6) + 0.18 * band(holeFrac, 0.01, 0.12, 0.05)
      : 0;
  const n7Touch =
    !holeRim && nUp <= 1 && pinchDist < 0.66 && P.length >= 2
      ? 0.5 + 0.25 * band(pinchDist, 0, 0.5, 0.25) + 0.25 * band(holeFrac, 0, 0.02, 0.02)
      : 0;
  S.n7 = Math.max(n7Ring, n7Touch);

  // --- n8 gun: index forward, thumb kicked up, rest folded -----------------
  const diag = {
    nP: P.length,
    nUp,
    longThin: longThin.length,
    span: +span.toFixed(2),
    spanUp: +spanUp.toFixed(2),
    openness: +openness.toFixed(2),
    holeRim,
    thumbSide: !!thumbSide,
  };

  // The thumb may point up (not sideways), so it is matched by "short and fat
  // and off-centre" rather than by the lateral test used for the open palm.
  let gunIdx = null;
  let gunThumb = null;
  if (P.length === 2) {
    const a = P[0];
    const b = P[1];
    const thumbCand = (p) =>
      p.thumbness >= 0.45 || (Math.abs(p.delta) < 0.85 && Math.abs(p.rr * Math.sin(p.delta)) >= 0.18 && p.rr <= 2.15);
    if (thumbCand(a) && !thumbCand(b)) {
      gunThumb = a;
      gunIdx = b;
    } else if (thumbCand(b) && !thumbCand(a)) {
      gunThumb = b;
      gunIdx = a;
    } else if (thumbCand(a) && thumbCand(b)) {
      gunThumb = a.rr <= b.rr ? a : b;
      gunIdx = a.rr <= b.rr ? b : a;
    }
  }
  if (gunIdx && gunThumb) {
    const gap = Math.abs(wrapPi(gunIdx.ang - gunThumb.ang));
    S.n8 =
      !holeRim && gap >= 0.42 && gap <= 1.35 && gunIdx.rr >= 1.85 && gunIdx.width <= 0.5
        ? 0.58 + 0.24 * band(gap, 0.5, 1.15, 0.3) + 0.18 * band(gunIdx.rr, 1.9, 3.0, 0.4)
        : 0;
  } else {
    S.n8 = 0;
  }

  // --- n9 hooked index: one short, thick, lopsided finger ------------------
  S.n9 =
    top && nUp === 1 && !holeRim && Math.abs(top.rr * Math.sin(top.delta)) < 0.7 && top.rr > 1.3 && top.rr < 2.05 && top.width > 0.16
      ? 0.5 + 0.26 * band(top.rr, 1.35, 1.9, 0.25) + 0.24 * band(top.asym, 0.08, 0.45, 0.12)
      : 0;

  // --- ok: closed ring plus three extended fingers -------------------------
  S.ok =
    holeRim && nUp >= 3
      ? 0.62 + 0.2 * band(holeFrac, 0.012, 0.1, 0.05) + 0.18 * band(nUp, 3, 5, 1)
      : 0;

  // --- thumbUp: fist with the thumb standing up off the side of the fist ----
  const fatUp = P.find(
    (p) =>
      p.upness < 0.7 &&
      p.thumbness >= 0.45 &&
      p.rr > 1.25 &&
      p.rr < 2.2 &&
      p.width <= 0.7 &&
      Math.abs(p.sideX) >= 0.45
  );
  S.thumbUp =
    fatUp && !holeRim && longThin.length === 0 && openness < 2.1
      ? 0.54 +
        0.24 * band(fatUp.width, 0.18, 0.6, 0.2) +
        0.22 * band(Math.abs(fatUp.delta), 0.05, 1.2, 0.35)
      : 0;

  // A closed loop is never an open hand: penalise the extended-finger family.
  if (holeRim) {
    S.n2 *= 0.4;
    S.n3 *= 0.4;
    S.n4 *= 0.45;
    S.n5 *= 0.5;
    S.n1 *= 0.7;
  }
  // A lone long thin finger is not a thumb.
  if (longest && longest.rr > 2.05) S.thumbUp *= 0.25;

  for (const k of Object.keys(S)) S[k] = clamp01(S[k]);
  LAST_DIAG = diag;
  return S;
}

// ---------------------------------------------------------------------------
// two-hand scoring
// ---------------------------------------------------------------------------

function scorePair(a, b, mergedHoles) {
  const S = {};
  const mr = (a.palmR + b.palmR) / 2;
  const d = Math.hypot(a.palm.x - b.palm.x, a.palm.y - b.palm.y) / mr;
  const dy = Math.abs(a.palm.y - b.palm.y) / mr;
  const dx = Math.abs(a.palm.x - b.palm.x) / mr;
  // Where each hand's fingertips are relative to its palm: robust even when the
  // peak angles themselves get merged by touching fingers (the heart pose).
  const tiltOf = (h) => {
    if (typeof h.tilt === 'number' && Math.abs(h.tilt) < 1.3) return h.tilt;
    return h.axis === null ? 0 : wrapPi(h.axis + Math.PI / 2);
  };
  const tA = tiltOf(a);
  const tB = tiltOf(b);
  const axisDiff = Math.abs(wrapPi(tA - tB));
  const upA = Math.abs(tA);
  const upB = Math.abs(tB);
  const bothUp = upA < 0.75 && upB < 0.75;
  // tips converging towards each other (heart) vs parallel (pray)
  const converge =
    (a.tip.x - a.palm.x) * (b.palm.x - a.palm.x) + (a.tip.y - a.palm.y) * (b.palm.y - a.palm.y) >
      0 &&
    (b.tip.x - b.palm.x) * (a.palm.x - b.palm.x) + (b.tip.y - b.palm.y) * (a.palm.y - b.palm.y) >
      0;

  const upCount = (h) => h.peaks.filter((p) => p.upness < 1.25 && p.rr >= 1.4).length;
  const spreadPeaks = (h) => {
    const ps = h.peaks.filter((p) => p.rr >= 1.5);
    if (ps.length < 2) return 0;
    return Math.abs(wrapPi(ps[ps.length - 1].ang - ps[0].ang));
  };
  const nA = upCount(a);
  const nB = upCount(b);
  const spreadA = spreadPeaks(a);
  const spreadB = spreadPeaks(b);
  const thinA = a.peaks.filter((p) => p.width <= 0.34 && p.rr >= 1.55).length;
  const thinB = b.peaks.filter((p) => p.width <= 0.34 && p.rr >= 1.55).length;

  // openBoth: two open palms, apart
  S.openBoth =
    gate(nA >= 4 && nB >= 4 && d > 2.45) *
    (0.62 + 0.22 * band(d, 2.3, 8, 1.2) + 0.16 * band(Math.min(spreadA, spreadB), 0.8, 2, 0.5));

  // pray: palms together, both vertical, same height
  S.pray =
    gate(d < 2.7 && nA >= 3 && nB >= 3 && bothUp && dy < 1.15 && dx > d * 0.7) *
    (0.58 + 0.24 * band(d, 0.3, 2.2, 0.7) + 0.18 * band(dy, 0, 0.7, 0.45));

  // heart: two hands tip together forming a V
  S.heart =
    d < 3.4 && bothUp && axisDiff > 0.3 && nA >= 1 && nB >= 1 && nA <= 5 && nB <= 5
      ? 0.5 +
        0.22 * band(axisDiff, 0.45, 1.5, 0.3) +
        0.14 * band(d, 0.4, 2.4, 0.7) +
        0.14 * gate(converge)
      : 0;

  // antlers: two spread fingers per hand, apart
  const antlerish = (h, thin, spread) => thin === 2 && spread > 0.9 && h.peaks.length <= 3;
  S.antlers =
    antlerish(a, thinA, spreadA) && antlerish(b, thinB, spreadB) && d > 1.6
      ? 0.56 + 0.24 * band(Math.min(spreadA, spreadB), 1.0, 2.6, 0.35) + 0.2 * band(d, 1.9, 6, 1)
      : 0;

  for (const k of Object.keys(S)) S[k] = clamp01(S[k]);

  return S;
}

// ---------------------------------------------------------------------------
// main entry
// ---------------------------------------------------------------------------

export function classifyMask(mask, opts) {
  opts = opts || {};
  const W = (mask && mask.width) | 0;
  const H = (mask && mask.height) | 0;
  const data = mask && mask.data;
  if (!W || !H || !data || data.length < W * H) return emptyResult('moveIntoFrame');

  const n = W * H;
  const minArea = Math.max(24, n * (opts.minAreaRatio == null ? 0.006 : opts.minAreaRatio));
  const maxHands = opts.maxHands == null ? 2 : Math.max(1, Math.min(2, opts.maxHands | 0));

  scratchEnter();
  try {
    const bin = scratch('bin', Uint8Array, n);
    const tmp = scratch('tmp', Uint8Array, n);
    const thr = opts.threshold == null ? estimateThreshold(data, n) : opts.threshold;
    binarize(data, n, bin, thr);
    // Real pipelines (camera skin masks, antialiased Canvas2D read-back) jitter
    // their edges by one pixel; a majority filter collapses that jitter without
    // moving the silhouette, so peak thresholds stop flipping on +-0.5 px.
    if (opts.majority !== false) majority3(bin, tmp, W, H);
    if (opts.denoise !== false) open4(bin, tmp, W, H);
    if (opts.close !== false) close4(bin, tmp, W, H);

    const labels = scratch('labels', Int32Array, n);
    const parent = scratch('parent', Int32Array, Math.ceil(n / 2) + 8);
    const areas = scratch('areas', Int32Array, parent.length);
    const used = label8(bin, W, H, labels, parent, areas);

    // two biggest blobs
    let bestA = 0;
    let bestB = 0;
    for (let l = 1; l < used; l++) {
      const a = areas[l];
      if (a < minArea) continue;
      if (!areas[bestA] || a > areas[bestA]) {
        bestB = bestA;
        bestA = l;
      } else if (!areas[bestB] || a > areas[bestB]) {
        bestB = l;
      }
    }

    const hands = [];
    let mergedHoles = 0;
    let tinySkin = 0;
    for (let l = 1; l < used; l++) {
      if (l !== bestA && l !== bestB && areas[l] > 0 && areas[l] < minArea) tinySkin++;
    }

    const wanted = [];
    if (bestA) wanted.push(bestA);
    if (bestB && bestA && maxHands > 1) wanted.push(bestB);

    for (const label of wanted) {
      if (hands.length >= maxHands) break;
      const box = componentBox(labels, W, H, label, boxScratch);
      if (!box.area) continue;
      const cm = scratch('cm', Uint8Array, n);
      extractComponent(labels, W, H, label, box, cm, box.w);
      const blob = analyzeBlob(cm, box.w, box.h, box.minX, box.minY, W, H, opts);
      if (!blob) continue;

      // wide blob -> two hands pressed together. Two ways in: two distance
      // maxima (separated palms) or a narrow "waist" in the column histogram
      // (palms fused along their whole edge, the pray pose).
      const bw = box.w;
      const bh = box.h;
      let splitMode = 0;
      let s0 = null;
      let s1 = null;
      let cutX = 0;
      if (opts.splitPalms !== false && maxHands > 1 && bw > blob.palmR * 2.55) {
        if (blob.seeds.length >= 2) {
          const a0 = blob.seeds[0];
          const a1 = blob.seeds[1];
          const sep = Math.hypot(a0.x - a1.x, a0.y - a1.y);
          if (sep > blob.palmR * 1.25 && sep < blob.palmR * 6) {
            splitMode = 1;
            s0 = a0;
            s1 = a1;
          }
        }
        // A column-histogram waist is not a reliable two-hand signal here: the
        // fingers of both hands are vertical, so the fusion line stays tall.
        // Splitting is therefore driven by two distinct distance maxima only.
      }

      if (splitMode) {
        const cmA = scratch('cmA', Uint8Array, n);
        const cmB = scratch('cmB', Uint8Array, n);
        for (let y = 0; y < bh; y++) {
          const row = y * bw;
          for (let x = 0; x < bw; x++) {
            if (!cm[row + x]) continue;
            let toA;
            if (splitMode === 1) {
              const dA = (x - s0.x) * (x - s0.x) + (y - s0.y) * (y - s0.y);
              const dB = (x - s1.x) * (x - s1.x) + (y - s1.y) * (y - s1.y);
              toA = dA <= dB;
            } else {
              toA = x < cutX;
            }
            if (toA) cmA[row + x] = 1;
            else cmB[row + x] = 1;
          }
        }
        mergedHoles = blob.holes.length;
        const hA = analyzeBlob(cmA, bw, bh, box.minX, box.minY, W, H, opts, splitMode === 1 ? s0 : null);
        const hB = analyzeBlob(cmB, bw, bh, box.minX, box.minY, W, H, opts, splitMode === 1 ? s1 : null);
        const minHalf = blob.area * 0.2;
        const rRatio = hA && hB ? hA.palmR / hB.palmR : 0;
        const plausible =
          hA &&
          hB &&
          hA.area >= minHalf &&
          hB.area >= minHalf &&
          rRatio > 0.6 &&
          rRatio < 1.65;
        if (plausible) {
          hands.push(hA);
          if (hands.length < maxHands) hands.push(hB);
        } else {
          hands.push(blob);
        }
      } else {
        hands.push(blob);
      }
    }

    const res = {
      ok: hands.length > 0,
      hands: hands.length,
      candidate: null,
      confidence: 0,
      hint: null,
      palms: [],
      fingerTips: [],
      metrics: { peaks: 0, holes: 0, W, H },
    };

    if (!hands.length) {
      res.hint = tinySkin > 0 ? 'tooFar' : 'moveIntoFrame';
      return res;
    }

    const scores = {};
    const peakSets = [];
    for (const h of hands) {
      const P = h.peaks.filter((p) => p.upness <= DOWNWARD);
      peakSets.push(P);
      const s = scoreHand(h, P);
      for (const k of Object.keys(s)) {
        scores[k] = Math.max(scores[k] || 0, s[k] * (hands.length > 1 ? 0.68 : 1));
      }
    }
    if (hands.length >= 2) {
      const ps = scorePair(hands[0], hands[1], mergedHoles);
      for (const k of Object.keys(ps)) scores[k] = Math.max(scores[k] || 0, ps[k]);
    }

    if (opts.detail) res.scores = scores;
    if (opts.detail) res.diag = LAST_DIAG;
    let bestId = null;
    let best = 0;
    let second = 0;
    for (const k of Object.keys(scores)) {
      const v = scores[k];
      if (v > best) {
        second = best;
        best = v;
        bestId = k;
      } else if (v > second) {
        second = v;
      }
    }

    for (let hi = 0; hi < hands.length; hi++) {
      const h = hands[hi];
      const P = peakSets[hi];
      res.palms.push({
        x: clamp01(h.palm.x / W),
        y: clamp01(h.palm.y / H),
        r: Math.max(0.005, h.palmR / W),
      });
      const names = assignNames(P, h.palmR);
      for (let i = 0; i < P.length; i++) {
        const p = P[i];
        res.fingerTips.push({
          name: names[i],
          x: clamp01(p.x / W),
          y: clamp01(p.y / H),
          angle: wrapPi(p.ang),
          extended: p.rr >= 1.5 && p.width < 0.55,
        });
      }
      res.metrics.peaks += P.length;
      res.metrics.holes += h.holes.length;
    }

    if (bestId && best >= 0.45 && best - second >= 0.08) {
      res.candidate = bestId;
      res.confidence = clamp01(best);
      res.hint = null;
    } else {
      res.hint = 'ambiguous';
    }

    if (opts.debug) {
      res.metrics.hands = hands.map((h, i) => ({
        palm: { x: h.palm.x / W, y: h.palm.y / H, r: h.palmR / W },
        axis: h.axis,
        openness: h.openness,
        fill: h.fill,
        extCount: h.extCount,
        peaks: peakSets[i].map((p) => ({
          ang: p.ang,
          delta: p.delta,
          x: p.x / W,
          y: p.y / H,
          rr: p.rr,
          width: p.width,
          thumbness: p.thumbness,
          upness: p.upness,
          asym: p.asym,
        })),
        holes: h.holes.map((o) => ({
          x: o.x / W,
          y: o.y / H,
          area: o.area,
          dist: o.dist / h.palmR,
        })),
      }));
      res.metrics.scores = scores;
      res.metrics.second = second;
    }

    return res;
  } finally {
    scratchExit();
  }
}















