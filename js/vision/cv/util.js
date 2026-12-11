/**
 * Small numeric helpers + a size-keyed scratch buffer pool.
 *
 * Everything in js/vision is dependency-free and runs as a native ES module in
 * the browser (no bundler, no Node). The pool exists so the per-frame pipeline
 * never allocates large typed arrays: buffers are keyed by (name, length) and
 * reused. `classifyMask` is not re-entrant (no async work inside it), so a
 * single cached buffer per key is enough; `scratchNested` hands out throw-away
 * buffers for the rare re-entrant call.
 */

export const TAU = Math.PI * 2;

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Wrap to [-PI, PI]. */
export function wrapPi(a) {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

export function angDelta(a, b) {
  return wrapPi(a - b);
}

export function dist(x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Linear ramp: 1 inside [lo,hi], fading to 0 over `soft` outside it. */
export function band(v, lo, hi, soft) {
  if (v >= lo && v <= hi) return 1;
  const d = v < lo ? lo - v : v - hi;
  if (soft <= 0) return 0;
  return Math.max(0, 1 - d / soft);
}

/** Circular mean of (angle, weight) pairs. Returns 0 for zero total weight. */
export function circMeanWeighted(pairs) {
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < pairs.length; i++) {
    const w = pairs[i][1];
    if (!(w > 0)) continue;
    sx += Math.cos(pairs[i][0]) * w;
    sy += Math.sin(pairs[i][0]) * w;
  }
  if (sx === 0 && sy === 0) return null;
  return Math.atan2(sy, sx);
}

// ---------------------------------------------------------------------------
// scratch pool
// ---------------------------------------------------------------------------

const pool = new Map();
let depth = 0;

/**
 * Reused typed array keyed by `name` + length. Never freed during a session;
 * key lengths must be canvas-sized (not bbox-sized) to keep the pool bounded.
 */
export function scratch(name, Ctor, len) {
  if (depth > 1) return new Ctor(len);
  const key = name + '@' + len;
  let a = pool.get(key);
  if (!a || a.length !== len) {
    a = new Ctor(len);
    pool.set(key, a);
  }
  return a;
}

/** Marks the outer call so nested calls get fresh buffers instead of pooled. */
export function scratchEnter() {
  depth++;
}

export function scratchExit() {
  depth--;
}

export function scratchStats() {
  return { keys: pool.size, depth };
}
