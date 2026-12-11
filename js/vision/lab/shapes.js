/**
 * Synthetic hand masks for verification.
 *
 * The analyser is verified against hand-built geometry instead of a camera:
 * every case below is a union of circles/capsules in *mask space* (x right,
 * y down), rendered by lab/raster.js (node) or by the Canvas2D helpers in
 * vision-lab.html (browser). Both paths use the same primitives, so a case that
 * passes in node is the same picture the lab shows.
 *
 * Left-handed by default: the thumb is on the -x side.
 */

export const W = 256;
export const H = 192;

/** Finger centre-line offsets from "up", radians (left hand). */
const F = {
  index: -0.22,
  middle: 0.0,
  ring: 0.24,
  pinky: 0.5,
  thumb: -1.12,
};

function cap(x1, y1, x2, y2, r) {
  return { t: 'cap', x1, y1, x2, y2, r };
}

function circ(x, y, r) {
  return { t: 'cc', x, y, r };
}

/** Palm + short wrist stub for one hand centred at (cx, cy). */
function palm(cx, cy, R) {
  return [
    circ(cx, cy, R * 0.98),
    cap(cx, cy + R * 0.2, cx, cy - R * 0.25, R * 0.94),
    // wrist: points straight down, filtered out as "not a finger"
    cap(cx, cy + R * 0.45, cx, cy + R * 1.0, R * 0.46),
  ];
}

/**
 * One finger as a capsule, optionally with a bent tip.
 * @param delta angle away from "up" (-PI/2), rr reach in palm radii, w thickness
 */
function finger(cx, cy, R, delta, rr, w, curl) {
  const a = -Math.PI / 2 + delta;
  const bx = cx + Math.cos(a) * R * 0.5;
  const by = cy + Math.sin(a) * R * 0.5;
  const tx = cx + Math.cos(a) * R * rr;
  const ty = cy + Math.sin(a) * R * rr;
  const out = [cap(bx, by, tx, ty, w * R * 0.5)];
  if (curl) {
    const b = a + curl.ang;
    const len = Math.max(0, rr - curl.at) * R;
    out.push(cap(tx, ty, tx + Math.cos(b) * len, ty + Math.sin(b) * len, w * R * 0.44));
  }
  return out;
}

/** Folded fingers: one shallow ridge that stays inside the palm silhouette. */
function foldedRow(cx, cy, R) {
  return [cap(cx - R * 0.45, cy - R * 0.5, cx + R * 0.45, cy - R * 0.46, R * 0.26)];
}

/** Folded thumb lying across the palm. */
function foldedThumb(cx, cy, R) {
  return [cap(cx - R * 0.25, cy + R * 0.22, cx + R * 0.4, cy - R * 0.12, R * 0.3)];
}

function fist(cx, cy, R) {
  return [...palm(cx, cy, R), ...foldedRow(cx, cy, R), ...foldedThumb(cx, cy, R)];
}

/** Generic hand: ext = {index,middle,ring,pinky,thumb: reach}, others folded. */
function hand(cx, cy, R, opts) {
  const o = opts || {};
  const out = palm(cx, cy, R);
  const ext = o.ext || {};
  const w = o.w == null ? 0.38 : o.w;
  let anyFolded = false;
  for (const name of ['index', 'middle', 'ring', 'pinky']) {
    if (ext[name]) {
      out.push(...finger(cx, cy, R, o.delta && o.delta[name] != null ? o.delta[name] : F[name], ext[name], w, o.curl && o.curl[name]));
    } else {
      anyFolded = true;
    }
  }
  if (anyFolded) out.push(...foldedRow(cx, cy, R));
  if (ext.thumb) out.push(...finger(cx, cy, R, o.thumbDelta == null ? F.thumb : o.thumbDelta, ext.thumb, o.thumbW || 0.52, null));
  else out.push(...foldedThumb(cx, cy, R));
  return out;
}

/**
 * @returns {Array<{id:string, expect:string|null, note:string, prims:Array, jitter:number}>}
 */
export function syntheticCases() {
  const cases = [];
  const P = { x: 128, y: 112 };
  const R = 23;

  cases.push({ id: 'fist', expect: 'n0', note: 'closed fist', prims: fist(P.x, P.y, R) });

  cases.push({
    id: 'one',
    expect: 'n1',
    note: 'index up, rest folded',
    prims: hand(P.x, P.y, R, { ext: { index: 2.35 } }),
  });

  cases.push({
    id: 'two',
    expect: 'n2',
    note: 'index+middle, small gap',
    prims: hand(P.x, P.y, R, {
      ext: { index: 2.35, middle: 2.3 },
      delta: { index: -0.26, middle: 0.22 },
    }),
  });

  cases.push({
    id: 'three',
    expect: 'n3',
    note: 'index+middle+ring',
    prims: hand(P.x, P.y, R, {
      ext: { index: 2.3, middle: 2.32, ring: 2.1 },
      delta: { index: -0.32, middle: 0.0, ring: 0.32 },
    }),
  });

  cases.push({
    id: 'four',
    expect: 'n4',
    note: 'four fingers, thumb folded',
    prims: hand(P.x, P.y, R, { ext: { index: 2.25, middle: 2.3, ring: 2.1, pinky: 1.85 } }),
  });

  cases.push({
    id: 'five',
    expect: 'n5',
    note: 'open palm, thumb out',
    prims: hand(P.x, P.y, R, {
      ext: { index: 2.25, middle: 2.32, ring: 2.12, pinky: 1.85, thumb: 1.6 },
      thumbDelta: -1.15,
      thumbW: 0.55,
    }),
  });

  cases.push({
    id: 'shaka',
    expect: 'n6',
    note: 'thumb + pinky',
    prims: hand(P.x, P.y, R, {
      ext: { thumb: 1.55, pinky: 1.85 },
      thumbDelta: -1.05,
      thumbW: 0.55,
    }),
  });

  cases.push({
    id: 'gun',
    expect: 'n8',
    note: 'index forward, thumb cocked up',
    prims: hand(P.x, P.y, R, {
      ext: { index: 2.35, thumb: 1.7 },
      delta: { index: -0.1 },
      thumbDelta: -0.75,
      thumbW: 0.52,
    }),
  });

  cases.push({
    id: 'thumbUp',
    expect: 'thumbUp',
    note: 'fist with thumb straight up',
    prims: [...fist(P.x, P.y, R), ...finger(P.x - R * 0.35, P.y, R, -0.06, 1.62, 0.58)],
  });

  cases.push({
    id: 'ok',
    expect: 'ok',
    note: 'thumb+index ring, three fingers up',
    prims: [
      ...hand(P.x, P.y, R, { ext: { middle: 2.25, ring: 2.05, pinky: 1.8 } }),
      cap(P.x - R * 0.15, P.y - R * 0.5, P.x - R * 0.42, P.y - R * 1.72, R * 0.2),
      cap(P.x - R * 0.42, P.y - R * 1.72, P.x - R * 1.0, P.y - R * 1.3, R * 0.18),
      cap(P.x - R * 0.9, P.y - R * 0.45, P.x - R * 1.0, P.y - R * 1.3, R * 0.24),
    ],
  });

  cases.push({
    id: 'pinch',
    expect: 'n7',
    note: 'tips touching, other fingers folded',
    prims: [
      ...hand(P.x, P.y, R, { ext: {} }),
      cap(P.x - R * 0.15, P.y - R * 0.5, P.x - R * 0.34, P.y - R * 1.6, R * 0.2),
      cap(P.x - R * 0.34, P.y - R * 1.6, P.x - R * 0.84, P.y - R * 1.24, R * 0.18),
      cap(P.x - R * 0.86, P.y - R * 0.45, P.x - R * 0.84, P.y - R * 1.24, R * 0.24),
    ],
  });

  cases.push({
    id: 'hook',
    expect: 'n9',
    note: 'curled index, tip bent sideways',
    prims: hand(P.x, P.y, R, { ext: { index: 1.4 }, curl: { index: { at: 0.95, ang: 2.1 } }, w: 0.46 }),
  });

  cases.push({
    id: 'five-mirror',
    expect: 'n5',
    note: 'mirrored open palm (thumb on +x)',
    prims: hand(W - P.x, P.y, R, {
      ext: { index: 2.25, middle: 2.32, ring: 2.12, pinky: 1.85, thumb: 1.6 },
      delta: { index: 0.22, middle: 0.0, ring: -0.24, pinky: -0.5 },
      thumbDelta: 1.15,
      thumbW: 0.55,
    }),
  });

  // --- two hands ----------------------------------------------------------
  {
    const r = 20;
    const openHand = (cx, mir) =>
      hand(cx, 110, r, {
        ext: { index: 2.2, middle: 2.3, ring: 2.05, pinky: 1.8, thumb: 1.55 },
        delta: mir ? { index: 0.22, middle: 0.0, ring: -0.24, pinky: -0.5 } : undefined,
        thumbDelta: mir ? 1.15 : -1.15,
        thumbW: 0.55,
      });
    cases.push({
      id: 'openBoth',
      expect: 'openBoth',
      note: 'two open palms, apart',
      prims: [...openHand(86, false), ...openHand(170, true)],
    });
    cases.push({
      id: 'pray',
      expect: 'pray',
      note: 'palms together, vertical',
      prims: [
        ...hand(104, 112, r, { ext: { index: 2.2, middle: 2.3, ring: 2.05, pinky: 1.8, thumb: 1.5 }, thumbDelta: -0.95, thumbW: 0.5 }),
        ...hand(152, 112, r, {
          ext: { index: 2.2, middle: 2.3, ring: 2.05, pinky: 1.8, thumb: 1.5 },
          delta: { index: 0.22, middle: 0.0, ring: -0.24, pinky: -0.5 },
          thumbDelta: 0.95,
          thumbW: 0.5,
        }),
      ],
      jitter: 0.08,
    });
    cases.push({
      id: 'heart',
      expect: 'heart',
      note: 'two hands tip together, V shape',
      prims: [
        ...hand(108, 124, r, {
          ext: { index: 2.15, middle: 2.2, ring: 1.95, pinky: 1.65, thumb: 1.4 },
          delta: { index: 0.36, middle: 0.54, ring: 0.76, pinky: 0.98 },
          thumbDelta: -0.5,
          thumbW: 0.5,
        }),
        ...hand(148, 124, r, {
          ext: { index: 2.15, middle: 2.2, ring: 1.95, pinky: 1.65, thumb: 1.4 },
          delta: { index: -0.36, middle: -0.54, ring: -0.76, pinky: -0.98 },
          thumbDelta: 0.5,
          thumbW: 0.5,
        }),
      ],
      jitter: 0.08,
    });
    cases.push({
      id: 'antlers',
      expect: 'antlers',
      note: 'index+pinky per hand, apart',
      prims: [
        ...hand(84, 118, r + 2, { ext: { index: 2.25, pinky: 1.8 }, delta: { index: -0.42, pinky: 0.72 } }),
        ...hand(172, 118, r + 2, {
          ext: { index: 2.25, pinky: 1.8 },
          delta: { index: 0.42, pinky: -0.72 },
        }),
      ],
    });
  }

  return cases.map((c) => ({ jitter: 0, ...c }));
}

export const DEFAULT_SIZE = { W, H };


