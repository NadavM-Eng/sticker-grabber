// Colour reduction shared by GIF and APNG: one palette for the whole animation,
// then each frame becomes palette indices. Index 255 is always "transparent".

import { breathe } from './util.js';

export const TRANSPARENT = 255;

function makeBox(bins, count) {
  let rmin = 31, rmax = 0, gmin = 31, gmax = 0, bmin = 31, bmax = 0, total = 0;
  for (const k of bins) {
    const r = k >> 10, g = (k >> 5) & 31, b = k & 31;
    if (r < rmin) rmin = r; if (r > rmax) rmax = r;
    if (g < gmin) gmin = g; if (g > gmax) gmax = g;
    if (b < bmin) bmin = b; if (b > bmax) bmax = b;
    total += count[k];
  }
  const ranges = [rmax - rmin, gmax - gmin, bmax - bmin];
  // Green matters most to the eye; break ties in its favour.
  let axis = 1;
  if (ranges[0] > ranges[axis]) axis = 0;
  if (ranges[2] > ranges[axis]) axis = 2;
  return { bins, total, range: ranges[axis] + 1, axis };
}

/** Median cut over a 15-bit histogram. Returns Uint8Array of r,g,b triples. */
export function buildPalette(hist, maxColors) {
  const { count, r, g, b } = hist;
  const bins = [];
  for (let i = 0; i < 32768; i++) if (count[i]) bins.push(i);
  if (!bins.length) return new Uint8Array([0, 0, 0]);
  const boxes = [makeBox(bins, count)];
  while (boxes.length < maxColors) {
    let pick = -1;
    let best = 0;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.bins.length < 2) continue;
      const score = box.total * box.range;
      if (score > best) { best = score; pick = i; }
    }
    if (pick < 0) break;
    const box = boxes[pick];
    const shift = [10, 5, 0][box.axis];
    box.bins.sort((a, c) => ((a >> shift) & 31) - ((c >> shift) & 31));
    const half = box.total / 2;
    let cut = 0;
    let acc = count[box.bins[0]];
    while (cut < box.bins.length - 2 && acc < half) {
      cut++;
      acc += count[box.bins[cut]];
    }
    boxes.splice(pick, 1, makeBox(box.bins.slice(0, cut + 1), count), makeBox(box.bins.slice(cut + 1), count));
  }
  const palette = new Uint8Array(boxes.length * 3);
  boxes.forEach((box, i) => {
    let sr = 0, sg = 0, sb = 0, n = 0;
    for (const k of box.bins) { sr += r[k]; sg += g[k]; sb += b[k]; n += count[k]; }
    palette[i * 3] = Math.round(sr / n);
    palette[i * 3 + 1] = Math.round(sg / n);
    palette[i * 3 + 2] = Math.round(sb / n);
  });
  return palette;
}

function makeMapper(palette) {
  const n = palette.length / 3;
  const cache = new Int16Array(32768).fill(-1);
  return (r, g, b) => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let idx = cache[key];
    if (idx >= 0) return idx;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const dr = r - palette[i * 3], dg = g - palette[i * 3 + 1], db = b - palette[i * 3 + 2];
      const dist = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (dist < best) { best = dist; idx = i; }
    }
    cache[key] = idx;
    return idx;
  };
}

/**
 * Returns { w, h, palette (768 bytes), mode, frames: [{x, y, w, h, indices, duration}] }.
 * mode 'diff': opaque animation; frames only carry the pixels that changed.
 * mode 'full': has transparency; every frame is complete and replaces the last.
 */
export async function indexFrames(job, { maxColors = 255 } = {}, onProgress = () => {}) {
  const { w, h } = job;
  const n = w * h;
  const count = job.frames.length;
  const colors = Math.max(2, Math.min(255, maxColors));

  // Pass 1: sample colours from every frame and look for transparency.
  const hist = {
    count: new Uint32Array(32768),
    r: new Float64Array(32768),
    g: new Float64Array(32768),
    b: new Float64Array(32768),
  };
  const step = Math.max(1, Math.floor(n / 24000)) | 1;
  let transparent = false;
  for (let i = 0; i < count; i++) {
    const d = job.getImageData(i).data;
    for (let p = (i * 7) % step; p < n; p += step) {
      const o = p * 4;
      if (d[o + 3] < 128) { transparent = true; continue; }
      const key = ((d[o] >> 3) << 10) | ((d[o + 1] >> 3) << 5) | (d[o + 2] >> 3);
      hist.count[key]++;
      hist.r[key] += d[o];
      hist.g[key] += d[o + 1];
      hist.b[key] += d[o + 2];
    }
    onProgress({ phase: 'Choosing colours', done: i + 1, total: count });
    if (i % 16 === 15) await breathe();
  }
  const small = buildPalette(hist, colors);
  const palette = new Uint8Array(768);
  palette.set(small);
  const map = makeMapper(small);
  const mode = transparent || count === 1 ? 'full' : 'diff';

  // Pass 2: map every frame to palette indices.
  const frames = [];
  const shown = new Int16Array(n).fill(-1);
  for (let i = 0; i < count; i++) {
    const d = job.getImageData(i).data;
    const duration = job.frames[i].duration;
    if (mode === 'full') {
      const indices = new Uint8Array(n);
      for (let p = 0, o = 0; p < n; p++, o += 4) {
        indices[p] = d[o + 3] < 128 ? TRANSPARENT : map(d[o], d[o + 1], d[o + 2]);
      }
      frames.push({ x: 0, y: 0, w, h, indices, duration });
    } else {
      const full = new Uint8Array(n);
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let p = 0, o = 0; p < n; p++, o += 4) {
        const idx = d[o + 3] < 128 ? shown[p] : map(d[o], d[o + 1], d[o + 2]);
        if (idx === shown[p] && i > 0) {
          full[p] = TRANSPARENT;
        } else {
          full[p] = idx < 0 ? 0 : idx;
          shown[p] = full[p];
          const x = p % w, y = (p / w) | 0;
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
      if (x1 < 0) {
        // Nothing changed: just hold the previous frame longer.
        if (frames.length) frames[frames.length - 1].duration += duration;
        continue;
      }
      if (i === 0) { x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; }
      const fw = x1 - x0 + 1, fh = y1 - y0 + 1;
      const indices = new Uint8Array(fw * fh);
      for (let y = 0; y < fh; y++) {
        indices.set(full.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + fw), y * fw);
      }
      frames.push({ x: x0, y: y0, w: fw, h: fh, indices, duration });
    }
    onProgress({ phase: 'Reducing colours', done: i + 1, total: count });
    if (i % 8 === 7) await breathe();
  }
  return { w, h, palette, mode, frames, colors: small.length / 3 };
}
