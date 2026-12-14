// WebM video: the browser's own VP9 encoder (WebCodecs) plus a minimal muxer.
// No audio and no alpha channel.

import { ByteWriter, ascii } from './util.js';

function vint(n) {
  let len = 1;
  while (len < 8 && n >= 2 ** (7 * len) - 1) len++;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[len - 1 - i] = Math.floor(n / 2 ** (8 * i)) % 256;
  out[0] |= 1 << (8 - len);
  return out;
}

function uint(n) {
  const bytes = [];
  do {
    bytes.unshift(n % 256);
    n = Math.floor(n / 256);
  } while (n > 0);
  return new Uint8Array(bytes);
}

function float64(v) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setFloat64(0, v, false);
  return out;
}

function el(id, ...parts) {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new ByteWriter(id.length + 8 + size);
  out.bytes(new Uint8Array(id)).bytes(vint(size));
  for (const p of parts) out.bytes(p);
  return out.result();
}

function mux({ w, h, codecId, chunks, durationMs, frameMs }) {
  const header = el(
    [0x1a, 0x45, 0xdf, 0xa3],
    el([0x42, 0x86], uint(1)),
    el([0x42, 0xf7], uint(1)),
    el([0x42, 0xf2], uint(4)),
    el([0x42, 0xf3], uint(8)),
    el([0x42, 0x82], ascii('webm')),
    el([0x42, 0x87], uint(2)),
    el([0x42, 0x85], uint(2)),
  );
  const info = el(
    [0x15, 0x49, 0xa9, 0x66],
    el([0x2a, 0xd7, 0xb1], uint(1000000)),
    el([0x4d, 0x80], ascii('StickerGrabber')),
    el([0x57, 0x41], ascii('StickerGrabber')),
    el([0x44, 0x89], float64(durationMs)),
  );
  const tracks = el(
    [0x16, 0x54, 0xae, 0x6b],
    el(
      [0xae],
      el([0xd7], uint(1)),
      el([0x73, 0xc5], uint(1)),
      el([0x9c], uint(0)),
      el([0x86], ascii(codecId)),
      el([0x83], uint(1)),
      el([0x23, 0xe3, 0x83], uint(Math.round(frameMs * 1e6))),
      el([0xe0], el([0xb0], uint(w)), el([0xba], uint(h))),
    ),
  );
  const clusters = [];
  const clusterTimes = [];
  let current = null;
  const flush = () => {
    if (!current) return;
    clusters.push(el([0x1f, 0x43, 0xb6, 0x75], el([0xe7], uint(current.time)), ...current.blocks));
    clusterTimes.push(current.time);
  };
  for (const c of chunks) {
    const t = Math.round(c.time);
    if (!current || c.key || t - current.time > 30000) {
      flush();
      current = { time: t, blocks: [] };
    }
    const rel = t - current.time;
    const head = new Uint8Array([0x81, (rel >> 8) & 255, rel & 255, c.key ? 0x80 : 0]);
    current.blocks.push(el([0xa3], head, c.data));
  }
  flush();

  // Cue index, placed before the clusters so players can seek straight away.
  // Positions use a fixed 8 bytes so the index size is known before the
  // cluster offsets are.
  const fixed8 = (n) => {
    const out = new Uint8Array(8);
    for (let i = 0; i < 8; i++) out[7 - i] = Math.floor(n / 2 ** (8 * i)) % 256;
    return out;
  };
  const buildCues = (base) => {
    let offset = base;
    const points = clusters.map((cluster, i) => {
      const point = el(
        [0xbb],
        el([0xb3], uint(clusterTimes[i])),
        el([0xb7], el([0xf7], uint(1)), el([0xf1], fixed8(offset))),
      );
      offset += cluster.length;
      return point;
    });
    return el([0x1c, 0x53, 0xbb, 0x6b], ...points);
  };
  const cuesSize = buildCues(0).length;
  const cues = buildCues(info.length + tracks.length + cuesSize);
  const segment = el([0x18, 0x53, 0x80, 0x67], info, tracks, cues, ...clusters);
  return new Blob([header, segment], { type: 'video/webm' });
}

/**
 * RGBA -> planar YUV 4:2:0, BT.709, limited ("TV") range. Handing the encoder
 * frames in this form makes it write standard-range video. Left to convert
 * canvas pixels itself, Chrome tags the stream full-range, which some players
 * handle badly.
 */
function toI420(rgba, w, h) {
  const cw = (w + 1) >> 1;
  const ch = (h + 1) >> 1;
  const out = new Uint8Array(w * h + 2 * cw * ch);
  const uPlane = w * h;
  const vPlane = uPlane + cw * ch;
  for (let y = 0; y < h; y++) {
    for (let x = 0, o = y * w * 4; x < w; x++, o += 4) {
      out[y * w + x] = 16 + 0.1826 * rgba[o] + 0.6142 * rgba[o + 1] + 0.062 * rgba[o + 2] + 0.5;
    }
  }
  for (let cy = 0; cy < ch; cy++) {
    const y0 = cy * 2;
    const y1 = Math.min(h - 1, y0 + 1);
    for (let cx = 0; cx < cw; cx++) {
      const x0 = cx * 2;
      const x1 = Math.min(w - 1, x0 + 1);
      const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4;
      const r = (rgba[a] + rgba[b] + rgba[c] + rgba[d]) / 4;
      const g = (rgba[a + 1] + rgba[b + 1] + rgba[c + 1] + rgba[d + 1]) / 4;
      const bl = (rgba[a + 2] + rgba[b + 2] + rgba[c + 2] + rgba[d + 2]) / 4;
      out[uPlane + cy * cw + cx] = 128 - 0.1006 * r - 0.3386 * g + 0.4392 * bl + 0.5;
      out[vPlane + cy * cw + cx] = 128 + 0.4392 * r - 0.3989 * g - 0.0403 * bl + 0.5;
    }
  }
  return out;
}

export async function encodeWebM(job, { bitrate = 1_000_000 } = {}, onProgress = () => {}) {
  if (!('VideoEncoder' in self)) throw new Error('This browser has no video encoder (WebCodecs).');
  const { w, h } = job;
  const fps = Math.max(1, Math.round((job.frames.length * 1000) / Math.max(1, job.timeline.total)));
  let codec = 'vp09.00.10.08';
  let codecId = 'V_VP9';
  const base = { width: w, height: h, bitrate: Math.round(bitrate), framerate: fps };
  if (!(await VideoEncoder.isConfigSupported({ codec, ...base })).supported) {
    codec = 'vp8';
    codecId = 'V_VP8';
    if (!(await VideoEncoder.isConfigSupported({ codec, ...base })).supported) {
      throw new Error('This browser cannot encode VP9 or VP8 video.');
    }
  }

  const chunks = [];
  let failure = null;
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ data, time: chunk.timestamp / 1000, key: chunk.type === 'key' });
    },
    error: (e) => {
      failure = e;
    },
  });
  encoder.configure({ codec, ...base });

  let t = 0;
  let lastKey = -Infinity;
  for (let i = 0; i < job.frames.length; i++) {
    if (failure) break;
    const d = job.frames[i].duration;
    const frame = new VideoFrame(toI420(job.getImageData(i).data, w, h), {
      format: 'I420',
      codedWidth: w,
      codedHeight: h,
      timestamp: Math.round(t * 1000),
      duration: Math.round(d * 1000),
      colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
    });
    const key = t - lastKey >= 2000;
    if (key) lastKey = t;
    encoder.encode(frame, { keyFrame: key });
    frame.close();
    t += d;
    while (encoder.encodeQueueSize > 4 && !failure) {
      await new Promise((r) => encoder.addEventListener('dequeue', r, { once: true }));
    }
    onProgress({ phase: 'Encoding video', done: i + 1, total: job.frames.length });
  }
  if (!failure) await encoder.flush();
  if (encoder.state !== 'closed') encoder.close();
  if (failure) throw new Error(`Video encoding failed: ${failure.message}`);
  chunks.sort((a, b) => a.time - b.time);
  const blob = mux({ w, h, codecId, chunks, durationMs: t, frameMs: 1000 / fps });
  blob.codec = codecId === 'V_VP9' ? 'VP9' : 'VP8';
  return blob;
}
