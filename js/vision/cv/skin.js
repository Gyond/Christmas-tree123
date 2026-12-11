/**
 * Skin detection: RGB -> YCbCr, scored against a calibrated Cb/Cr ellipse.
 *
 * The ellipse is flattened into a 64K lookup table so the per-pixel cost is one
 * shift + one array read. Nothing here allocates inside `applySkin`.
 */

/** @type {Readonly<{cb:number,cr:number,cbHalf:number,crHalf:number,yMin:number}>} */
export const BASE_MODEL = { cb: 112, cr: 150, cbHalf: 19, crHalf: 18, yMin: 26 };

/**
 * @param {{cb?:number,cr?:number,cbHalf?:number,crHalf?:number,yMin?:number}} [init]
 */
export function createSkinModel(init) {
  const m = {
    cb: BASE_MODEL.cb,
    cr: BASE_MODEL.cr,
    cbHalf: BASE_MODEL.cbHalf,
    crHalf: BASE_MODEL.crHalf,
    yMin: BASE_MODEL.yMin,
    sensitivity: 0.6,
    lute: new Uint8Array(65536),
    ylut: new Uint8Array(256),
    version: 0,
  };
  if (init) Object.assign(m, init);
  rebuild(m);
  return m;
}

/** 0 = picky (only the tightest skin cluster), 1 = permissive. */
export function setSensitivity(model, s) {
  model.sensitivity = Math.max(0, Math.min(1, s));
  rebuild(model);
}

function rebuild(m) {
  const k = m.sensitivity;
  const cbHalf = m.cbHalf * (0.55 + 0.9 * k);
  const crHalf = m.crHalf * (0.55 + 0.9 * k);
  const yMin = Math.max(4, m.yMin - 18 * k);
  const lut = m.lute;
  for (let cb = 0; cb < 256; cb++) {
    const dcb = (cb - m.cb) / cbHalf;
    const dcb2 = dcb * dcb;
    for (let cr = 0; cr < 256; cr++) {
      const dcr = (cr - m.cr) / crHalf;
      const d2 = dcb2 + dcr * dcr;
      // 1.0 at the centre, soft shoulder out to 1.55, hard zero beyond.
      lut[(cb << 8) | cr] = d2 <= 1 ? 255 : d2 >= 1.55 ? 0 : ((1.55 - d2) / 0.55) * 255;
    }
  }
  for (let y = 0; y < 256; y++) m.ylut[y] = y < yMin ? 0 : y > 245 ? 190 : 255;
  m.version++;
}

/**
 * Write a 0..255 "skinness" value per pixel.
 * @param {Uint8ClampedArray|Uint8Array} rgba source pixels (4 per pixel)
 * @param {number} n pixel count
 * @param {Uint8Array} out destination (n bytes)
 * @param {ReturnType<typeof createSkinModel>} model
 */
export function applySkin(rgba, n, out, model) {
  const lut = model.lute;
  const yl = model.ylut;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const y = (77 * r + 150 * g + 29 * b) >> 8;
    // Chroma is offset by 128; masking the index keeps out-of-gamut values from
    // reading before the table (the table's border is all zero anyway).
    const cb = (((-43 * r - 85 * g + 128 * b) >> 8) + 128) & 255;
    const cr = (((128 * r - 107 * g - 21 * b) >> 8) + 128) & 255;
    const s = lut[(cb << 8) | cr];
    out[i] = yl[y] ? s : (s * 3) >> 2;
  }
}

/** Mean luma of a subsampled pixel buffer, 0..255. Used for lighting hints. */
export function meanLuma(rgba, n, step) {
  const st = step || 16;
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < n; i += st) {
    const p = i * 4;
    sum += (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2]) >> 8;
    cnt++;
  }
  return cnt ? sum / cnt : 0;
}

/**
 * Fold one palm sample into the model: returns the new centre after `n` samples.
 * Samples are (cb, cr) pairs already inside the palm.
 */
export function accumulateSample(acc, cb, cr) {
  acc.cb += cb;
  acc.cr += cr;
  acc.n++;
}

/** Replace the model centre/size with the calibrated statistics. */
export function commitCalibration(model, acc) {
  if (!acc.n) return false;
  const cb = acc.cb / acc.n;
  const cr = acc.cr / acc.n;
  // Second pass would need stored samples; use a fixed percentile margin that
  // is wide enough for the spread we actually see on webcam skin (~9-14).
  model.cb = Math.round(cb);
  model.cr = Math.round(cr);
  model.cbHalf = 16;
  model.crHalf = 15;
  rebuild(model);
  return true;
}
