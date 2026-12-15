// Applies the editor settings (trim, speed, crop, fit, background) and produces
// frames at the size a target wants.

export function defaultSettings(src) {
  return {
    trimStart: 0,
    trimEnd: src ? src.frames.length - 1 : 0,
    speed: 1,
    crop: null, // { x, y, w, h } in source pixels
    fit: 'contain', // 'contain' pads to a square, 'cover' crops to a square
    margin: 0, // px of empty border inside square targets
    bg: null, // '#rrggbb' fills transparent areas
    key: { enabled: false, color: [255, 255, 255], tolerance: 28 },
  };
}

export function effectiveCrop(src, settings) {
  const c = settings.crop;
  if (!c) return { x: 0, y: 0, w: src.width, h: src.height };
  const x = Math.max(0, Math.min(src.width - 1, Math.round(c.x)));
  const y = Math.max(0, Math.min(src.height - 1, Math.round(c.y)));
  const w = Math.max(1, Math.min(src.width - x, Math.round(c.w)));
  const h = Math.max(1, Math.min(src.height - y, Math.round(c.h)));
  return { x, y, w, h };
}

/** box: {type:'square',size} | {type:'long',size} (long side exactly size) | {type:'max',size} (never upscales) */
export function targetSize(crop, box) {
  if (box.type === 'square') return { w: box.size, h: box.size };
  const long = Math.max(crop.w, crop.h);
  const scale = box.type === 'long' ? box.size / long : Math.min(1, box.size / long);
  let w = Math.max(1, Math.round(crop.w * scale));
  let h = Math.max(1, Math.round(crop.h * scale));
  if (box.even) {
    w += w & 1;
    h += h & 1;
  }
  return { w, h };
}

/**
 * Builds the output frame list. Keeps the source's own frame timing when it is
 * already slow enough, otherwise samples it at `fps`.
 */
// minFrameMs: browsers play frames of 10 ms or less at 100 ms, so nothing that short is ever written.
export function planTimeline(src, settings, { maxDuration, fps = 30, minFrameMs = 16 } = {}) {
  const start = Math.max(0, Math.min(src.frames.length - 1, settings.trimStart ?? 0));
  const end = Math.max(start, Math.min(src.frames.length - 1, settings.trimEnd ?? src.frames.length - 1));
  const speed = settings.speed || 1;
  const srcFrames = [];
  let sourceTotal = 0;
  for (let i = start; i <= end; i++) {
    const d = Math.max(1, src.frames[i].duration / speed);
    srcFrames.push({ src: i, start: sourceTotal, duration: d });
    sourceTotal += d;
  }
  if (srcFrames.length === 1) {
    return { frames: [{ src: start, duration: 0 }], total: 0, sourceTotal: 0, truncated: false, still: true };
  }
  const truncated = !!maxDuration && sourceTotal > maxDuration + 1;
  const total = truncated ? maxDuration : sourceTotal;
  const step = Math.max(minFrameMs, 1000 / fps);
  const minDur = Math.min(...srcFrames.map((f) => f.duration));
  const out = [];
  // A sliver left over where the clip is cut would be stretched to the minimum
  // frame time and push the total past the limit, so it joins the frame before it.
  const push = (src, duration) => {
    const last = out[out.length - 1];
    if (last && (last.src === src || duration < minFrameMs)) last.duration += duration;
    else out.push({ src, duration });
  };

  if (minDur >= step - 0.5) {
    for (const f of srcFrames) {
      if (f.start >= total - 0.5) break;
      push(f.src, Math.min(f.duration, total - f.start));
    }
  } else {
    let k = 0;
    for (let t = 0; t < total - 0.5; t += step) {
      while (k < srcFrames.length - 1 && srcFrames[k].start + srcFrames[k].duration <= t + 0.01) k++;
      push(srcFrames[k].src, Math.min(step, total - t));
    }
  }
  // Round on the running total, not frame by frame, so the rounding errors do
  // not add up and push a clip past its limit (45 frames of 66.67 ms are 3 s,
  // not 45 x 67 = 3.015 s).
  let exact = 0;
  let sum = 0;
  for (const f of out) {
    exact += f.duration;
    f.duration = Math.max(minFrameMs, Math.round(exact) - sum);
    sum += f.duration;
  }
  return { frames: out, total: sum, sourceTotal, truncated, still: false };
}

/** Clears pixels of (roughly) the key colour that are connected to the image border. */
export function floodKey(imageData, key) {
  const { width: w, height: h, data: d } = imageData;
  const [r, g, b] = key.color;
  const tol = key.tolerance;
  const n = w * h;
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  let sp = 0;
  const push = (p) => {
    if (seen[p]) return;
    seen[p] = 1;
    const o = p * 4;
    if (
      d[o + 3] < 16 ||
      (Math.abs(d[o] - r) <= tol && Math.abs(d[o + 1] - g) <= tol && Math.abs(d[o + 2] - b) <= tol)
    ) {
      stack[sp++] = p;
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (sp) {
    const p = stack[--sp];
    d[p * 4 + 3] = 0;
    const x = p % w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < n - w) push(p + w);
  }
}

export function renderFrame(ctx, w, h, bitmap, crop, settings, box, bg) {
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, w, h);
  let sx = crop.x;
  let sy = crop.y;
  let sw = crop.w;
  let sh = crop.h;
  let dx = 0;
  let dy = 0;
  let dw = w;
  let dh = h;
  if (box.type === 'square') {
    if (settings.fit === 'cover') {
      const side = Math.min(sw, sh);
      sx += (sw - side) / 2;
      sy += (sh - side) / 2;
      sw = side;
      sh = side;
    } else {
      const m = Math.min(settings.margin || 0, w / 2 - 4) * (w / 512);
      const s = Math.min((w - 2 * m) / sw, (h - 2 * m) / sh);
      dw = sw * s;
      dh = sh * s;
      dx = (w - dw) / 2;
      dy = (h - dh) / 2;
    }
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, sw, sh, dx, dy, dw, dh);
  if (settings.key?.enabled) {
    const id = ctx.getImageData(0, 0, w, h);
    floodKey(id, settings.key);
    ctx.putImageData(id, 0, 0);
  }
  if (bg) {
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
  }
}

/** A job is what the encoders consume: fixed size, a timeline, and a way to draw each frame. */
export function makeJob(src, settings, spec, fps) {
  const crop = effectiveCrop(src, settings);
  const { w, h } = targetSize(crop, spec.box);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const timeline = planTimeline(src, settings, {
    maxDuration: spec.maxDuration,
    fps,
    minFrameMs: spec.minFrameMs,
  });
  const bg = settings.bg || (spec.opaque ? '#ffffff' : null);
  const drawFrame = (i) => {
    renderFrame(ctx, w, h, src.frames[timeline.frames[i].src].bitmap, crop, settings, spec.box, bg);
    return canvas;
  };
  return {
    w,
    h,
    timeline,
    frames: timeline.frames,
    drawFrame,
    getImageData: (i) => {
      drawFrame(i);
      return ctx.getImageData(0, 0, w, h);
    },
  };
}
