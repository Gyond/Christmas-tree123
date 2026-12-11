/**
 * Per-blob shape analysis: palm centre + radius (distance transform), radial
 * profile, finger peaks, thumb-vs-index identity, enclosed holes.
 *
 * Works on a bbox-local binary buffer (`cm`, stride `bw`) so the rest of the
 * pipeline never touches the full frame. Coordinates handed back are in mask
 * space (offset by ox/oy), the same space the caller normalises from.
 */
import { TAU, wrapPi, clamp01, band, scratch } from './util.js';
import { distanceTransform, distancePeaks, findHoles } from './mask.js';

export const NB = 180; // radial profile bins (2 degrees each)
export const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
export const EXPECTED_DELTA = [-1.3, -0.16, 0.06, 0.3, 0.55];
export const EXPECTED_RR = [1.62, 2.2, 2.32, 2.15, 1.88];

const HOLE_MIN_AREA = 6;

/** Thumb-likeness of one peak: short and fat. */
export function thumbScore(peak, palmR) {
  const rr = peak.r / palmR;
  return (
    clamp01((2.02 - rr) / 0.5) * 0.55 + clamp01((peak.width - 0.16) / 0.16) * 0.45
  );
}

function fillProfileGaps(prof, profX, profY) {
  for (let pass = 0; pass < 3; pass++) {
    let any = false;
    for (let i = 0; i < NB; i++) {
      if (prof[i] > 0) continue;
      const l = (i - 1 + NB) % NB;
      const r = (i + 1) % NB;
      const src = prof[l] >= prof[r] ? l : r;
      if (prof[src] > 0) {
        prof[i] = prof[src];
        profX[i] = profX[src];
        profY[i] = profY[src];
        any = true;
      }
    }
    if (!any) break;
  }
}

/**
 * Peaks of the radial max-profile (fingers).
 * @returns {Array} peaks sorted by angle
 */
function profilePeaks(prof, profX, profY, palmR, binRad) {
  const peaks = [];
  for (let i = 0; i < NB; i++) {
    const v = prof[i];
    if (v < palmR * 1.18) continue;
    const l = prof[(i - 1 + NB) % NB];
    const r = prof[(i + 1) % NB];
    if (!(v >= l && v >= r && (v > l || v > r))) continue;

    // prominence: walk both ways until a higher bin, track the lowest point
    let minL = v;
    let minR = v;
    for (let k = 1; k <= 30; k++) {
      const p = prof[(i - k + 2 * NB) % NB];
      if (p > v) break;
      if (p < minL) minL = p;
    }
    for (let k = 1; k <= 30; k++) {
      const p = prof[(i + k) % NB];
      if (p > v) break;
      if (p < minR) minR = p;
    }
    const prom = v - Math.max(minL, minR);
    if (prom < palmR * 0.15) continue;

    // width near the tip: adjacent fingers stay separate out here
    const level = v - prom * 0.15;
    let wl = 0;
    while (wl < 45 && prof[(i - wl - 1 + NB) % NB] >= level) wl++;
    let wr = 0;
    while (wr < 45 && prof[(i + wr + 1) % NB] >= level) wr++;
    const width = (wl + wr + 1) * binRad;

    // lateral asymmetry near the tip (curled finger / hook signature)
    const a0 = prof[(i - 3 + NB) % NB];
    const a1 = prof[(i + 3) % NB];
    const asym = Math.abs(a0 - a1) / Math.max(1e-6, 0.5 * (a0 + a1));

    peaks.push({
      bin: i,
      ang: -Math.PI + (i + 0.5) * binRad,
      x: profX[i],
      y: profY[i],
      r: v,
      rr: v / palmR,
      prom,
      width,
      asym,
    });
  }

  // merge peaks closer than 0.2 rad, keep the longer
  peaks.sort((a, b) => a.ang - b.ang);
  const merged = [];
  for (const p of peaks) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(wrapPi(p.ang - last.ang)) < 0.2) {
      if (p.r > last.r) merged[merged.length - 1] = p;
    } else {
      merged.push(p);
    }
  }
  // merge across the -PI/PI seam
  if (merged.length > 1) {
    const a = merged[0];
    const b = merged[merged.length - 1];
    if (Math.abs(wrapPi(a.ang - b.ang)) < 0.2 && a.r < b.r) merged.shift();
    else if (Math.abs(wrapPi(a.ang - b.ang)) < 0.2) merged.pop();
  }
  return merged;
}

/**
 * Contiguous-window fit of peaks onto [thumb,index,middle,ring,pinky].
 * Used only by the 1..5 finger counting family. Returns slot map or null.
 */
export function fitSlots(peaks, palmR) {
  if (!peaks.length) return null;
  let best = null;
  for (const flip of [1, -1]) {
    const keyed = peaks
      .map((p) => ({ p, d: flip * p.ang }))
      .sort((a, b) => a.d - b.d);
    const k = keyed.length;
    for (let start = 0; start + k <= 5; start++) {
      let cost = 0;
      for (let i = 0; i < k; i++) {
        const slot = start + i;
        const expD = EXPECTED_DELTA[slot] * flip;
        const expR = EXPECTED_RR[slot];
        cost += Math.abs(wrapPi(keyed[i].d - expD));
        cost += Math.abs(keyed[i].p.rr - expR) * 0.3;
      }
      // contiguous fingers should not need a fake slot between them
      if (!best || cost < best.cost) best = { cost, start, flip, keyed };
    }
  }
  if (!best) return null;
  const slots = {};
  for (let i = 0; i < best.keyed.length; i++) {
    const slot = best.start + i;
    if (slot >= 0 && slot < 5) slots[FINGERS[slot]] = best.keyed[i].p;
  }
  return { slots, cost: best.cost, start: best.start, flip: best.flip };
}

/**
 * Analyse one binary blob.
 * @param {Uint8Array} cm bbox-local binary, stride bw
 * @param {number} bw bbox width
 * @param {number} bh bbox height
 * @param {number} ox bbox offset in mask space
 * @param {number} oy
 * @param {number} W full mask width (for scratch sizing)
 * @param {number} H full mask height
 * @param {object} opts
 * @param {{x:number,y:number}} [seedHint] force palm centre (split halves)
 */
export function analyzeBlob(cm, bw, bh, ox, oy, W, H, opts, seedHint) {
  const n = bw * bh;
  let area = 0;
  for (let i = 0; i < n; i++) if (cm[i]) area++;
  if (!area) return null;

  const d = scratch('dt', Int32Array, W * H);
  distanceTransform(cm, bw, bh, d);

  let maxD = 0;
  let maxIdx = 0;
  for (let i = 0; i < n; i++) {
    if (d[i] > maxD) {
      maxD = d[i];
      maxIdx = i;
    }
  }
  if (maxD < 6) return null; // thinner than ~2px: noise

  let px = maxIdx % bw;
  let py = (maxIdx - px) / bw;
  if (seedHint) {
    px = seedHint.x;
    py = seedHint.y;
  } else {
    // refine: mean of the DT plateau around the maximum
    let sx = 0;
    let sy = 0;
    let c = 0;
    const lim = maxD * 0.86;
    for (let i = 0; i < n; i++) {
      if (d[i] < lim) continue;
      const x = i % bw;
      sx += x;
      sy += (i - x) / bw;
      c++;
    }
    if (c > 0) {
      px = sx / c;
      py = sy / c;
    }
  }
  const palmR = maxD / 3;
  const dScale = 1 / 3;

  // distance-transform maxima -> candidate palms (for merged two-hand blobs)
  const seedsRaw = scratch('seeds', Float32Array, 24);
  const nSeeds = distancePeaks(d, bw, bh, Math.max(8, maxD * 0.55), seedsRaw, 8);
  const seeds = [];
  for (let i = 0; i < nSeeds; i++) {
    const x = seedsRaw[i * 3];
    const y = seedsRaw[i * 3 + 1];
    const val = seedsRaw[i * 3 + 2] * dScale;
    let merged = false;
    for (const s of seeds) {
      if (Math.hypot(s.x - x, s.y - y) < palmR * 0.85) {
        merged = true;
        break;
      }
    }
    if (!merged) seeds.push({ x, y, r: val });
  }

  // radial max profile around the palm
  const prof = scratch('prof', Float32Array, NB);
  const profX = scratch('profX', Int16Array, NB);
  const profY = scratch('profY', Int16Array, NB);
  prof.fill(0, 0, NB);
  profX.fill(0, 0, NB);
  profY.fill(0, 0, NB);
  const binRad = TAU / NB;
  let maxR = 0;
  let tipX = px;
  let tipY = py;
  for (let i = 0; i < n; i++) {
    if (!cm[i]) continue;
    const x = i % bw;
    const y = (i - x) / bw;
    const dx = x - px;
    const dy = y - py;
    const r2v = dx * dx + dy * dy;
    if (r2v > maxR) {
      maxR = r2v;
      tipX = x;
      tipY = y;
    }
    const ang = Math.atan2(dy, dx);
    let bin = Math.floor(((ang + Math.PI) / TAU) * NB);
    if (bin < 0) bin = 0;
    else if (bin >= NB) bin = NB - 1;
    const val = Math.sqrt(r2v);
    if (val > prof[bin]) {
      prof[bin] = val;
      profX[bin] = x;
      profY[bin] = y;
    }
  }
  maxR = Math.sqrt(maxR);
  fillProfileGaps(prof, profX, profY);

  const peaks = profilePeaks(prof, profX, profY, palmR, binRad);
  for (const p of peaks) {
    p.delta = wrapPi(p.ang + Math.PI / 2); // relative to "up" by default
    p.upness = Math.abs(p.delta);
  }

  // hand axis from the peaks (weighted circular mean), fallback: mass offset
  let axis = null;
  if (peaks.length) {
    let sx = 0;
    let sy = 0;
    for (const p of peaks) {
      const w = Math.max(0.05, p.r - palmR * 1.1);
      sx += Math.cos(p.ang) * w;
      sy += Math.sin(p.ang) * w;
    }
    if (sx !== 0 || sy !== 0) axis = Math.atan2(sy, sx);
  }
  let axisOk = false;
  if (axis !== null) {
    // orient the axis toward the fingers: the side with more far pixels wins
    let fwd = 0;
    let back = 0;
    for (let i = 0; i < n; i += 2) {
      if (!cm[i]) continue;
      const x = i % bw;
      const y = (i - x) / bw;
      const dx = x - px;
      const dy = y - py;
      const r = Math.hypot(dx, dy);
      if (r < palmR * 1.25) continue;
      const c = Math.cos(Math.atan2(dy, dx) - axis);
      if (c > 0.5) fwd++;
      else if (c < -0.5) back++;
    }
    if (back > fwd * 1.15) axis = wrapPi(axis + Math.PI);
    axisOk = fwd + back > 0;
  }
  if (axis === null) {
    // no peaks: use the far-pixel mass direction if any
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i += 2) {
      if (!cm[i]) continue;
      const x = i % bw;
      const y = (i - x) / bw;
      const dx = x - px;
      const dy = y - py;
      const r = Math.hypot(dx, dy);
      if (r < palmR * 1.2) continue;
      sx += dx;
      sy += dy;
    }
    if (sx !== 0 || sy !== 0) {
      axis = Math.atan2(sy, sx);
      axisOk = true;
    }
  }
  if (axis !== null) {
    for (const p of peaks) {
      p.delta = wrapPi(p.ang - axis);
      p.upness = Math.abs(wrapPi(p.ang + Math.PI / 2));
    }
  }

  // holes (enclosed background inside the bbox)
  const visited = scratch('vis', Uint8Array, W * H);
  const queue = scratch('queue', Int32Array, W * H);
  const holeRaw = scratch('holes', Float32Array, 9);
  const holeCount = findHoles(cm, bw, bh, visited, queue, holeRaw, 3, HOLE_MIN_AREA);
  const holes = [];
  for (let i = 0; i < holeCount; i++) {
    const hx = holeRaw[i * 3];
    const hy = holeRaw[i * 3 + 1];
    const ha = holeRaw[i * 3 + 2];
    holes.push({
      x: ox + hx,
      y: oy + hy,
      area: ha,
      dist: Math.hypot(hx - px, hy - py), // local, in px
      r: Math.sqrt(ha / Math.PI),
    });
  }

  let thumb = null;
  let extCount = 0;
  const fit = fitSlots(peaks, palmR);
  if (fit) thumb = fit.slots.thumb || null;

  // "raw" geometry: independent of slot fitting, used for shaka/gun/thumbUp
  const sideX = (p) => (p.x - px) / palmR;
  for (const p of peaks) {
    p.thumbness = thumbScore(p, palmR);
    p.sideX = sideX(p);
    p.extended = p.rr >= 1.5 && p.upness < 1.35;
    if (p.extended) extCount++;
    // peaks are found in bbox-local coords; hand them back in mask space
    p.lx = p.x;
    p.ly = p.y;
    p.x = ox + p.x;
    p.y = oy + p.y;
  }

  const palm = { x: ox + px, y: oy + py, r: palmR };
  let maxUp = 0;
  for (let i = 0; i < NB; i++) {
    const a = -Math.PI + (i + 0.5) * binRad;
    if (Math.abs(wrapPi(a + Math.PI / 2)) > 1.45) continue;
    if (prof[i] > maxUp) maxUp = prof[i];
  }
  const openness = (maxUp > 0 ? maxUp : maxR) / palmR;
  const fill = area / (Math.PI * palmR * palmR);
  const palmArea = Math.PI * palmR * palmR;

  // convexity of the silhouette, cheap proxy: area / bbox area
  const extent = area / (bw * bh);

  return {
    area,
    palm,
    palmR,
    maxR,
    openness,
    fill,
    extent,
    bbox: { x: ox, y: oy, w: bw, h: bh },
    peaks,
    fit,
    slots: fit ? fit.slots : {},
    thumb,
    extCount,
    holes,
    palmArea,
    axis,
    axisOk,
    seeds,
    px,
    py,
    tip: { x: ox + tipX, y: oy + tipY, r: maxR },
    tilt: wrapPi(Math.atan2(tipY - py, tipX - px) + Math.PI / 2),
  };
}



