// Runs one preset: encodes, checks the size limit, and steps quality / colours /
// frame rate down until the file fits.

import { makeJob } from './render.js';
import { encodeWebP, encodeStillWebP } from './webp.js';
import { indexFrames } from './quant.js';
import { encodeGIF } from './gif.js';
import { encodePNG } from './apng.js';
import { encodeWebM } from './webm.js';

const EXT = { webp: 'webp', gif: 'gif', apng: 'png', png: 'png', webm: 'webm' };
const MIN_FPS = 4;

const fits = (blob, spec) => !spec.maxBytes || blob.size <= spec.maxBytes;

function lowerFps(fps, size, max) {
  const next = Math.floor(fps * (max / size) * 0.92);
  return Math.max(MIN_FPS, Math.min(fps - 1, next));
}

async function fitWebP(mk, spec, notes, progress) {
  if (!spec.maxBytes) {
    const job = mk(spec.fps);
    return { job, blob: await encodeWebP(job, { quality: spec.quality ?? 0.85 }, progress) };
  }
  const ladder = [0.82, 0.62, 0.45, 0.3, 0.18];
  let fps = spec.fps;
  let best = null;
  for (let round = 0; round < 6; round++) {
    const job = mk(fps);
    let i = 0;
    let last = null;
    while (i < ladder.length) {
      const blob = await encodeWebP(job, { quality: ladder[i] }, progress);
      last = blob;
      if (!best || blob.size < best.blob.size) best = { job, blob };
      if (fits(blob, spec)) {
        if (ladder[i] < 0.5) notes.push(`Quality lowered to ${Math.round(ladder[i] * 100)}% to fit the limit.`);
        if (fps < spec.fps) notes.push(`Frame rate lowered to ${fps} fps to fit the limit.`);
        return { job, blob };
      }
      const over = blob.size / spec.maxBytes;
      const jump = over > 2.5 ? 2 : 1;
      i = i === ladder.length - 1 ? ladder.length : Math.min(ladder.length - 1, i + jump);
    }
    if (fps <= MIN_FPS) break;
    fps = lowerFps(fps, last.size, spec.maxBytes);
  }
  return { ...best, over: true };
}

async function fitIndexed(mk, spec, notes, progress, write) {
  if (!spec.maxBytes) {
    const job = mk(spec.fps);
    const indexed = await indexFrames(job, { maxColors: 255 }, progress);
    return { job, blob: await write(indexed) };
  }
  const ladder = [255, 128, 64, 32];
  let fps = spec.fps;
  let best = null;
  for (let round = 0; round < 6; round++) {
    const job = mk(fps);
    let last = null;
    for (const colors of ladder) {
      const indexed = await indexFrames(job, { maxColors: colors }, progress);
      const blob = await write(indexed);
      last = blob;
      if (!best || blob.size < best.blob.size) best = { job, blob };
      if (fits(blob, spec)) {
        if (colors < 255) notes.push(`Reduced to ${colors} colours to fit the limit.`);
        if (fps < spec.fps) notes.push(`Frame rate lowered to ${fps} fps to fit the limit.`);
        return { job, blob };
      }
      // Fewer colours rarely saves more than half; go straight to fewer frames.
      if (blob.size > spec.maxBytes * 2.2) break;
    }
    if (fps <= MIN_FPS || job.frames.length <= 2) break;
    fps = lowerFps(fps, last.size, spec.maxBytes);
  }
  return { ...best, over: true };
}

async function fitWebM(mk, spec, notes, progress) {
  const job = mk(spec.fps);
  const seconds = Math.max(0.1, job.timeline.total / 1000);
  let bitrate = spec.maxBytes ? Math.max(60_000, ((spec.maxBytes * 8) / seconds) * 0.88) : 2_000_000;
  bitrate = Math.min(bitrate, 4_000_000);
  let best = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const blob = await encodeWebM(job, { bitrate }, progress);
    if (!best || blob.size < best.blob.size) best = { job, blob };
    if (fits(blob, spec)) {
      if (blob.codec !== 'VP9') notes.push('This browser fell back to VP8; Telegram needs VP9.');
      return { job, blob };
    }
    bitrate = Math.max(30_000, bitrate * (spec.maxBytes / blob.size) * 0.88);
  }
  return { ...best, over: true };
}

async function fitStill(mk, spec, notes, progress) {
  const job = mk(30);
  if (spec.format === 'webp') {
    const ladder = spec.maxBytes ? [0.92, 0.8, 0.65, 0.5, 0.35, 0.2, 0.1] : [spec.quality ?? 0.9];
    let best = null;
    for (const q of ladder) {
      const blob = await encodeStillWebP(job, q);
      if (!best || blob.size < best.blob.size) best = { job, blob };
      if (fits(blob, spec)) return { job, blob };
    }
    return { ...best, over: true };
  }
  // PNG: full colour first, palette PNG if that is too big.
  const full = await job.drawFrame(0).convertToBlob({ type: 'image/png' });
  if (fits(full, spec)) return { job, blob: full };
  let best = { job, blob: full };
  for (const colors of [255, 128, 64, 32]) {
    const blob = await encodePNG(await indexFrames(job, { maxColors: colors }, progress));
    if (blob.size < best.blob.size) best = { job, blob };
    if (fits(blob, spec)) {
      notes.push(`Reduced to ${colors} colours to fit the limit.`);
      return { job, blob };
    }
  }
  return { ...best, over: true };
}

export async function runPreset(src, settings, preset, onProgress = () => {}) {
  const start = settings.trimStart ?? 0;
  const end = settings.trimEnd ?? src.frames.length - 1;
  const isStill = src.frames.length === 1 || start === end;
  const spec = isStill ? preset.still : preset.anim;
  if (!spec) throw new Error(`${preset.name} needs an animation, and this is a single frame.`);

  const notes = [];
  const mk = (fps) => makeJob(src, settings, spec, fps);
  let out;
  if (isStill) out = await fitStill(mk, spec, notes, onProgress);
  else if (spec.format === 'webp') out = await fitWebP(mk, spec, notes, onProgress);
  else if (spec.format === 'gif') out = await fitIndexed(mk, spec, notes, onProgress, (ix) => encodeGIF(ix));
  else if (spec.format === 'apng') out = await fitIndexed(mk, spec, notes, onProgress, (ix) => encodePNG(ix));
  else if (spec.format === 'webm') out = await fitWebM(mk, spec, notes, onProgress);
  else throw new Error(`Unknown format ${spec.format}`);

  const { job, blob } = out;
  if (job.timeline.truncated) {
    notes.unshift(`Cut to the first ${spec.maxDuration / 1000} s — the limit for ${preset.name}.`);
  }
  if (out.over) notes.unshift('Could not get under the size limit. Trim it shorter or crop tighter and export again.');
  if (spec.opaque && !isStill) notes.push('No transparency in this format.');
  const format = isStill ? spec.format : spec.format;
  return {
    presetId: preset.id,
    blob,
    ext: EXT[format],
    format,
    width: job.w,
    height: job.h,
    frames: job.frames.length,
    durationMs: job.timeline.total,
    bytes: blob.size,
    maxBytes: spec.maxBytes || null,
    fits: !out.over,
    notes,
  };
}
