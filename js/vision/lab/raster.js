/**
 * Rasterises the primitives from shapes.js into a binary mask.
 *
 * Two back ends share one geometry description:
 *  - renderMask()  pure JS (used by the node selftest, no DOM needed)
 *  - drawPrims()   Canvas2D (used by vision-lab.html and by the live pipeline)
 * Keeping both on the same primitive list means the selftest measures the same
 * pictures the browser draws.
 */

/** Deterministic PRNG so jittered cases are reproducible. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function distToSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > 1e-9) t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = x1 + t * dx - px;
  const qy = y1 + t * dy - py;
  return Math.sqrt(qx * qx + qy * qy);
}

/**
 * @param {number} w
 * @param {number} h
 * @param {Array} prims
 * @param {number} [jitter] 0..1, flips edge pixels to emulate a noisy skin mask
 * @param {number} [seed]
 * @returns {Uint8Array} w*h, 1 = hand
 */
export function renderMask(w, h, prims, jitter, seed) {
  const m = new Uint8Array(w * h);
  for (const p of prims) {
    if (p.t === 'cc') {
      const x0 = Math.max(0, Math.floor(p.x - p.r));
      const x1 = Math.min(w - 1, Math.ceil(p.x + p.r));
      const y0 = Math.max(0, Math.floor(p.y - p.r));
      const y1 = Math.min(h - 1, Math.ceil(p.y + p.r));
      const r2 = p.r * p.r;
      for (let y = y0; y <= y1; y++) {
        const dy = y - p.y;
        for (let x = x0; x <= x1; x++) {
          const dx = x - p.x;
          if (dx * dx + dy * dy <= r2) m[y * w + x] = 1;
        }
      }
    } else if (p.t === 'cap') {
      const r = p.r;
      const x0 = Math.max(0, Math.floor(Math.min(p.x1, p.x2) - r));
      const x1 = Math.min(w - 1, Math.ceil(Math.max(p.x1, p.x2) + r));
      const y0 = Math.max(0, Math.floor(Math.min(p.y1, p.y2) - r));
      const y1 = Math.min(h - 1, Math.ceil(Math.max(p.y1, p.y2) + r));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (distToSeg(x, y, p.x1, p.y1, p.x2, p.y2) <= r) m[y * w + x] = 1;
        }
      }
    }
  }
  if (jitter > 0) {
    const rand = mulberry32(seed == null ? 1234567 : seed);
    const src = m.slice();
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const v = src[i];
        const nb = src[i - 1] !== v || src[i + 1] !== v || src[i - w] !== v || src[i + w] !== v;
        if (nb && rand() < jitter) m[i] = v ? 0 : 1;
      }
    }
  }
  return m;
}

/**
 * Scale + rotate a primitive list about (cx, cy). Used by the stress runner to
 * emulate "hand further from the camera" and "hand tilted".
 */
export function transformPrims(prims, opts) {
  const s = opts.scale == null ? 1 : opts.scale;
  const rot = opts.rot == null ? 0 : opts.rot;
  const cx = opts.cx == null ? 0 : opts.cx;
  const cy = opts.cy == null ? 0 : opts.cy;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const T = (x, y) => {
    const dx = (x - cx) * s;
    const dy = (y - cy) * s;
    return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
  };
  const out = [];
  for (const p of prims) {
    if (p.t === 'cc') {
      const [x, y] = T(p.x, p.y);
      out.push({ t: 'cc', x, y, r: p.r * s });
    } else {
      const [x1, y1] = T(p.x1, p.y1);
      const [x2, y2] = T(p.x2, p.y2);
      out.push({ t: 'cap', x1, y1, x2, y2, r: p.r * s });
    }
  }
  return out;
}

/** Canvas2D twin of renderMask (white = hand, transparent = background). */
export function drawPrims(ctx, prims, color) {
  ctx.save();
  ctx.fillStyle = color || '#ffffff';
  ctx.strokeStyle = color || '#ffffff';
  for (const p of prims) {
    if (p.t === 'cc') {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    } else if (p.t === 'cap') {
      ctx.lineCap = 'round';
      ctx.lineWidth = p.r * 2;
      ctx.beginPath();
      ctx.moveTo(p.x1, p.y1);
      ctx.lineTo(p.x2, p.y2);
      ctx.stroke();
    }
  }
  ctx.restore();
}


/**
 * Analytic-ish coverage raster (4x4 supersampling) used to emulate what a real
 * Canvas2D surface produces, including its antialiased edges. Returns 0..1
 * coverage per pixel. Used by lab/browser-emul.mjs to reproduce browser-only
 * behaviour on a machine without a browser.
 */
export function renderCoverage(w, h, prims, ss = 4) {
  const cov = new Float32Array(w * h);
  const inv = 1 / (ss * ss);
  for (const p of prims) {
    let bx0, bx1, by0, by1;
    if (p.t === 'cc') {
      bx0 = p.x - p.r - 1; bx1 = p.x + p.r + 1;
      by0 = p.y - p.r - 1; by1 = p.y + p.r + 1;
    } else {
      bx0 = Math.min(p.x1, p.x2) - p.r - 1; bx1 = Math.max(p.x1, p.x2) + p.r + 1;
      by0 = Math.min(p.y1, p.y2) - p.r - 1; by1 = Math.max(p.y1, p.y2) + p.r + 1;
    }
    const x0 = Math.max(0, Math.floor(bx0));
    const x1 = Math.min(w - 1, Math.ceil(bx1));
    const y0 = Math.max(0, Math.floor(by0));
    const y1 = Math.min(h - 1, Math.ceil(by1));
    const r2 = p.r * p.r;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        let hits = 0;
        for (let j = 0; j < ss; j++) {
          const py = y + (j + 0.5) / ss;
          for (let i = 0; i < ss; i++) {
            const px = x + (i + 0.5) / ss;
            let inside;
            if (p.t === 'cc') {
              const dx = px - p.x;
              const dy = py - p.y;
              inside = dx * dx + dy * dy <= r2;
            } else {
              inside = distToSeg(px, py, p.x1, p.y1, p.x2, p.y2) <= p.r;
            }
            if (inside) hits++;
          }
        }
        if (hits) {
          const i = y * w + x;
          const v = cov[i] + hits * inv;
          cov[i] = v > 1 ? 1 : v;
        }
      }
    }
  }
  return cov;
}

/**
 * Encode coverage the way different Canvas2D read-back paths would:
 *  - 'alpha'  : threshold the alpha channel at 50% (what vision-lab now uses)
 *  - 'red'    : red channel of an UNPREMULTIPLIED read -> any covered pixel is 255
 *  - 'premul' : red channel of a PREMULTIPLIED read -> round(cov*255)
 */
export function coverageToMask(cov, mode) {
  const n = cov.length;
  const out = new Uint8Array(n);
  if (mode === 'red') {
    for (let i = 0; i < n; i++) out[i] = cov[i] > 0 ? 255 : 0;
  } else if (mode === 'premul') {
    for (let i = 0; i < n; i++) out[i] = Math.round(cov[i] * 255) > 127 ? 255 : 0;
  } else {
    for (let i = 0; i < n; i++) out[i] = cov[i] >= 0.5 ? 255 : 0;
  }
  return out;
}
