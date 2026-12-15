// Turns any image or video blob into a list of frames: { bitmap, duration (ms) }.

export async function sniffType(blob) {
  const b = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
  const s = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
  if (s(0, 4) === 'GIF8') return 'image/gif';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'image/webp';
  if (b[0] === 0x89 && s(1, 3) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  if (s(4, 4) === 'ftyp') return /^avi[fs]/.test(s(8, 4)) ? 'image/avif' : 'video/mp4';
  if (s(0, 2) === 'BM') return 'image/bmp';
  const text = s(0, 64).trimStart().toLowerCase();
  if (text.startsWith('<svg') || text.startsWith('<?xml')) return 'image/svg+xml';
  if (text.startsWith('<!doctype') || text.startsWith('<html')) return 'text/html';
  return (blob.type || '').split(';')[0];
}

const DEFAULTS = { maxFrames: 400, maxSide: 1024, videoFps: 20, maxSeconds: 15 };
// No animated export is larger than 720 px, and hundreds of bigger frames would need gigabytes.
const ANIMATED_SIDE = 720;

export async function decodeBlob(blob, options = {}, onProgress = () => {}) {
  const opts = { ...DEFAULTS, ...options };
  const type = await sniffType(blob);
  if (type === 'text/html') {
    throw new Error('That address returned a web page, not an image or video.');
  }
  let out;
  if (type.startsWith('video/')) out = await decodeVideo(blob, opts, onProgress);
  else if (type.startsWith('image/')) out = await decodeImage(blob, type, opts, onProgress);
  else throw new Error(`Unsupported file type${type ? ` (${type})` : ''}.`);
  out.mime = type;
  return out;
}

function fitScale(w, h, maxSide) {
  return Math.min(1, maxSide / Math.max(w, h));
}

async function decodeImage(blob, type, opts, onProgress) {
  const supported = 'ImageDecoder' in self && (await ImageDecoder.isTypeSupported(type));
  if (!supported) return decodeViaImg(blob, type, opts);

  const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type, preferAnimation: true });
  await decoder.tracks.ready;
  await decoder.completed;
  const track = decoder.tracks.selectedTrack;
  const total = track.frameCount;
  const count = Math.min(total, opts.maxFrames);
  const frames = [];
  let width = 0;
  let height = 0;
  for (let i = 0; i < count; i++) {
    const { image } = await decoder.decode({ frameIndex: i });
    const scale = fitScale(image.displayWidth, image.displayHeight, count > 1 ? Math.min(opts.maxSide, ANIMATED_SIDE) : opts.maxSide);
    const w = Math.max(1, Math.round(image.displayWidth * scale));
    const h = Math.max(1, Math.round(image.displayHeight * scale));
    const bitmap = await createImageBitmap(image, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
    let duration = (image.duration || 0) / 1000;
    // Browsers play frames marked 10 ms or faster at 100 ms; do the same.
    if (count > 1 && duration <= 10) duration = 100;
    image.close();
    frames.push({ bitmap, duration });
    width = w;
    height = h;
    onProgress({ phase: 'Reading frames', done: i + 1, total: count });
  }
  decoder.close();
  return { kind: 'image', width, height, frames, truncated: total > count };
}

async function decodeViaImg(blob, type, opts) {
  const url = URL.createObjectURL(type && blob.type !== type ? new Blob([blob], { type }) : blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const nw = img.naturalWidth || 512;
    const nh = img.naturalHeight || 512;
    const scale = fitScale(nw, nh, opts.maxSide);
    const w = Math.max(1, Math.round(nw * scale));
    const h = Math.max(1, Math.round(nh * scale));
    const bitmap = await createImageBitmap(img, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
    return { kind: 'image', width: w, height: h, frames: [{ bitmap, duration: 0 }], truncated: false };
  } catch {
    throw new Error('This image could not be decoded.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Resolves true when the seek landed, false if the player did not answer in time. */
function seek(video, t) {
  return new Promise((resolve) => {
    let finished = false;
    const done = (ok) => {
      if (finished) return;
      finished = true;
      video.removeEventListener('seeked', onSeeked);
      resolve(ok);
    };
    const onSeeked = () => done(true);
    video.addEventListener('seeked', onSeeked);
    setTimeout(() => done(false), 2500);
    video.currentTime = t;
  });
}

async function decodeVideo(blob, opts, onProgress) {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('This video could not be decoded (unsupported codec or a streamed video).'));
      video.src = url;
    });
    let duration = video.duration;
    if (!Number.isFinite(duration)) {
      // Recorder-style files without a duration: seek far to find the end.
      await seek(video, 1e7);
      duration = video.currentTime;
    }
    const usable = Math.min(duration, opts.maxSeconds);
    const step = 1 / opts.videoFps;
    const count = Math.max(1, Math.min(opts.maxFrames, Math.round(usable / step)));
    const scale = fitScale(video.videoWidth, video.videoHeight, Math.min(opts.maxSide, ANIMATED_SIDE));
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));
    const frames = [];
    let stalls = 0;
    for (let i = 0; i < count; i++) {
      const landed = await seek(video, Math.min(i * step + 0.001, Math.max(0, duration - 0.001)));
      stalls = landed ? 0 : stalls + 1;
      if (stalls >= 2) {
        frames.forEach((f) => f.bitmap.close());
        throw new Error('The browser stalled while reading this video. Keep this tab in front and try again.');
      }
      const bitmap = await createImageBitmap(video, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      frames.push({ bitmap, duration: step * 1000 });
      onProgress({ phase: 'Reading video', done: i + 1, total: count });
    }
    return { kind: 'video', width: w, height: h, frames, truncated: duration > usable + step };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
