/**
 * Binary mask plumbing: thresholding, morphology, connected components,
 * chamfer distance transform, hole (enclosed background) detection.
 *
 * All functions are pure w.r.t. their arguments and take pre-allocated buffers
 * from cv/util.js `scratch()`; nothing here allocates on the hot path.
 */

/** Non-zero means "hand". Masks may be 0/255 (canvas) or 0/1. */
export function estimateThreshold(samples, n) {
  let max = 0;
  const step = n > 4096 ? 7 : 1;
  for (let i = 0; i < n; i += step) {
    const v = samples[i];
    if (v > max) max = v;
  }
  return max > 2 ? 127 : 0.5;
}

export function binarize(src, n, out, thr) {
  for (let i = 0; i < n; i++) out[i] = src[i] > thr ? 1 : 0;
}

/** 4-connected erosion (borders count as background). out may alias tmp only. */
export function erode4(bin, tmp, w, h) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!bin[i]) {
        tmp[i] = 0;
        continue;
      }
      tmp[i] =
        (x > 0 ? bin[i - 1] : 0) &&
        (x < w - 1 ? bin[i + 1] : 0) &&
        (y > 0 ? bin[i - w] : 0) &&
        (y < h - 1 ? bin[i + w] : 0)
          ? 1
          : 0;
    }
  }
}

/** 4-connected dilation; `bin` in place, `tmp` scratch. */
export function dilate4(tmp, bin, w, h) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (
        tmp[i] ||
        (x > 0 && tmp[i - 1]) ||
        (x < w - 1 && tmp[i + 1]) ||
        (y > 0 && tmp[i - w]) ||
        (y < h - 1 && tmp[i + w])
      ) {
        bin[i] = 1;
      } else {
        bin[i] = 0;
      }
    }
  }
}

/** Opening = erode then dilate: kills speckle without glueing fingers. */
export function open4(bin, tmp, w, h) {
  erode4(bin, tmp, w, h);
  dilate4(tmp, bin, w, h);
}

/** Closing = dilate then erode: bridges 1px gaps (helps the OK ring). */
export function close4(bin, tmp, w, h) {
  dilate4(bin, tmp, w, h);
  erode4(tmp, bin, w, h);
}

// ---------------------------------------------------------------------------
// connected components (8-connected, union-find, two passes)
// ---------------------------------------------------------------------------

function find(parent, a) {
  let r = a;
  while (parent[r] !== r) r = parent[r];
  while (parent[a] !== r) {
    const next = parent[a];
    parent[a] = r;
    a = next;
  }
  return r;
}

function union(parent, a, b) {
  const ra = find(parent, a);
  const rb = find(parent, b);
  if (ra === rb) return ra;
  // keep the smaller root id as the label so labels stay stable-ish
  if (ra < rb) {
    parent[rb] = ra;
    return ra;
  }
  parent[ra] = rb;
  return rb;
}

/**
 * Labels `bin` into 8-connected components. Writes root ids into `labels`
 * (0 = background) and returns the number of label slots used (root ids are
 * < the return value, but not contiguous). `areas` must be at least as long as
 * the return value; it is zeroed for used slots by the caller via `clearAreas`.
 */
export function label8(bin, w, h, labels, parent, areas) {
  const cap = parent.length;
  let next = 1;
  parent[0] = 0;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!bin[i]) {
        labels[i] = 0;
        continue;
      }
      let lab = 0;
      // already-visited 8-neighbours: W, NW, N, NE
      if (x > 0 && labels[i - 1]) lab = labels[i - 1];
      if (y > 0) {
        if (x > 0 && labels[i - w - 1]) {
          lab = lab ? union(parent, lab, labels[i - w - 1]) : labels[i - w - 1];
        }
        if (labels[i - w]) {
          lab = lab ? union(parent, lab, labels[i - w]) : labels[i - w];
        }
        if (x < w - 1 && labels[i - w + 1]) {
          lab = lab ? union(parent, lab, labels[i - w + 1]) : labels[i - w + 1];
        }
      }
      if (!lab) {
        if (next >= cap) continue; // pathological; drop pixel
        lab = next;
        parent[lab] = lab;
        next++;
      }
      labels[i] = lab;
    }
  }

  // resolve roots + count areas
  const used = next;
  for (let i = 0; i < areas.length && i < used; i++) areas[i] = 0;
  for (let i = 0, n = w * h; i < n; i++) {
    const lab = labels[i];
    if (!lab) continue;
    const r = find(parent, lab);
    labels[i] = r;
    if (areas[r] !== undefined) areas[r]++;
  }
  return used;
}

/** Bounding box + pixel count for one label. */
export function componentBox(labels, w, h, label, out) {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  let area = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (labels[row + x] !== label) continue;
      area++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  out.minX = minX;
  out.minY = minY;
  out.maxX = maxX;
  out.maxY = maxY;
  out.area = area;
  out.w = maxX >= 0 ? maxX - minX + 1 : 0;
  out.h = maxY >= 0 ? maxY - minY + 1 : 0;
  return out;
}

/** Copy label `label` into a bbox-local binary buffer (stride bw). */
export function extractComponent(labels, w, h, label, box, out, bw) {
  const { minX, minY, w: bwidth, h: bheight } = box;
  for (let y = 0; y < bheight; y++) {
    const src = (minY + y) * w + minX;
    const dst = y * bw;
    for (let x = 0; x < bwidth; x++) out[dst + x] = labels[src + x] === label ? 1 : 0;
  }
  return out;
}

// ---------------------------------------------------------------------------
// distance transform (3-4 chamfer, returns units of 1/3 px)
// ---------------------------------------------------------------------------

export function distanceTransform(cm, w, h, d) {
  const BIG = 1 << 16;
  const n = w * h;
  for (let i = 0; i < n; i++) d[i] = cm[i] ? BIG : 0;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x > 0 && d[i - 1] + 3 < v) v = d[i - 1] + 3;
      if (y > 0) {
        if (d[i - w] + 3 < v) v = d[i - w] + 3;
        if (x > 0 && d[i - w - 1] + 4 < v) v = d[i - w - 1] + 4;
        if (x < w - 1 && d[i - w + 1] + 4 < v) v = d[i - w + 1] + 4;
      }
      d[i] = v;
    }
  }

  for (let y = h - 1; y >= 0; y--) {
    const row = y * w;
    for (let x = w - 1; x >= 0; x--) {
      const i = row + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x < w - 1 && d[i + 1] + 3 < v) v = d[i + 1] + 3;
      if (y < h - 1) {
        if (d[i + w] + 3 < v) v = d[i + w] + 3;
        if (x < w - 1 && d[i + w + 1] + 4 < v) v = d[i + w + 1] + 4;
        if (x > 0 && d[i + w - 1] + 4 < v) v = d[i + w - 1] + 4;
      }
      d[i] = v;
    }
  }
}

/** Local maxima of the distance map (5x5 plateau test), best first. */
export function distancePeaks(d, w, h, minVal, out, maxOut) {
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = d[i];
      if (v < minVal) continue;
      let isMax = true;
      for (let dy = -2; dy <= 2 && isMax; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          if (d[yy * w + xx] > v) {
            isMax = false;
            break;
          }
        }
      }
      if (!isMax) continue;
      if (count < maxOut) {
        out[count * 3] = x;
        out[count * 3 + 1] = y;
        out[count * 3 + 2] = v;
        count++;
      }
    }
  }
  // insertion sort by value, desc (count is tiny)
  for (let a = 1; a < count; a++) {
    for (let b = a; b > 0 && out[(b - 1) * 3 + 2] < out[b * 3 + 2]; b--) {
      const t0 = out[(b - 1) * 3];
      const t1 = out[(b - 1) * 3 + 1];
      const t2 = out[(b - 1) * 3 + 2];
      out[(b - 1) * 3] = out[b * 3];
      out[(b - 1) * 3 + 1] = out[b * 3 + 1];
      out[(b - 1) * 3 + 2] = out[b * 3 + 2];
      out[b * 3] = t0;
      out[b * 3 + 1] = t1;
      out[b * 3 + 2] = t2;
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// holes: background regions not reachable from the bbox border
// ---------------------------------------------------------------------------

/**
 * @param {Uint8Array} cm bbox-local binary (1 = hand)
 * @param {Uint8Array} visited scratch w*h
 * @param {Int32Array} queue scratch w*h
 * @param {Float32Array} out flat [x, y, area] triples (local coords)
 * @returns {number} hole count (largest first)
 */
export function findHoles(cm, w, h, visited, queue, out, maxHoles, minArea) {
  const n = w * h;
  visited.fill(0, 0, n);
  let head = 0;
  let tail = 0;

  const push = (i) => {
    visited[i] = 1;
    queue[tail++] = i;
  };

  for (let x = 0; x < w; x++) {
    if (!cm[x] && !visited[x]) push(x);
    const b = (h - 1) * w + x;
    if (!cm[b] && !visited[b]) push(b);
  }
  for (let y = 0; y < h; y++) {
    const l = y * w;
    if (!cm[l] && !visited[l]) push(l);
    const r = l + w - 1;
    if (!cm[r] && !visited[r]) push(r);
  }

  while (head < tail) {
    const i = queue[head++];
    const x = i % w;
    if (x > 0 && !cm[i - 1] && !visited[i - 1]) push(i - 1);
    if (x < w - 1 && !cm[i + 1] && !visited[i + 1]) push(i + 1);
    if (i >= w && !cm[i - w] && !visited[i - w]) push(i - w);
    if (i < n - w && !cm[i + w] && !visited[i + w]) push(i + w);
  }

  // count enclosed regions
  let holes = 0;
  const areas = [];
  for (let i = 0; i < n && holes < maxHoles; i++) {
    if (cm[i] || visited[i]) continue;
    // BFS this enclosed region
    head = 0;
    tail = 0;
    queue[tail++] = i;
    visited[i] = 1;
    let area = 0;
    let sx = 0;
    let sy = 0;
    while (head < tail) {
      const j = queue[head++];
      const x = j % w;
      const y = (j - x) / w;
      area++;
      sx += x;
      sy += y;
      if (x > 0 && !cm[j - 1] && !visited[j - 1]) {
        visited[j - 1] = 1;
        queue[tail++] = j - 1;
      }
      if (x < w - 1 && !cm[j + 1] && !visited[j + 1]) {
        visited[j + 1] = 1;
        queue[tail++] = j + 1;
      }
      if (j >= w && !cm[j - w] && !visited[j - w]) {
        visited[j - w] = 1;
        queue[tail++] = j - w;
      }
      if (j < n - w && !cm[j + w] && !visited[j + w]) {
        visited[j + w] = 1;
        queue[tail++] = j + w;
      }
    }
    if (area >= minArea) {
      out[holes * 3] = sx / area;
      out[holes * 3 + 1] = sy / area;
      out[holes * 3 + 2] = area;
      areas.push(area);
      holes++;
    }
  }

  // bubble sort by area desc (max 3 holes)
  for (let a = 1; a < holes; a++) {
    for (let b = a; b > 0 && out[(b - 1) * 3 + 2] < out[b * 3 + 2]; b--) {
      const t0 = out[(b - 1) * 3];
      const t1 = out[(b - 1) * 3 + 1];
      const t2 = out[(b - 1) * 3 + 2];
      out[(b - 1) * 3] = out[b * 3];
      out[(b - 1) * 3 + 1] = out[b * 3 + 1];
      out[(b - 1) * 3 + 2] = out[b * 3 + 2];
      out[b * 3] = t0;
      out[b * 3 + 1] = t1;
      out[b * 3 + 2] = t2;
    }
  }
  return holes;
}

/** Compact list of boundary pixels (4-neighbour background contact). */
export function boundaryPoints(cm, w, h, outX, outY, maxOut) {
  let count = 0;
  for (let y = 1; y < h - 1 && count < maxOut; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (!cm[i]) continue;
      if (!cm[i - 1] || !cm[i + 1] || !cm[i - w] || !cm[i + w]) {
        outX[count] = x;
        outY[count] = y;
        count++;
        if (count >= maxOut) break;
      }
    }
  }
  return count;
}

/**
 * 3x3 majority filter on a binary mask. Kills the one-pixel edge jitter that
 * antialiased rasterisation (and real camera skin masks) introduce, without
 * moving the shape: a pixel flips only when at least 5 of its 8 neighbours
 * disagree with it. Borders are copied through unchanged.
 */
export function majority3(bin, tmp, w, h) {
  tmp.set(bin);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const s =
        bin[i - w - 1] + bin[i - w] + bin[i - w + 1] +
        bin[i - 1] + bin[i] + bin[i + 1] +
        bin[i + w - 1] + bin[i + w] + bin[i + w + 1];
      tmp[i] = s >= 5 ? 1 : s <= 3 ? 0 : bin[i];
    }
  }
  bin.set(tmp);
}
