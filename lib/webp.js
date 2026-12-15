// Animated WebP: the browser encodes each frame as a still WebP, and this file
// stitches those into one animated container (VP8X + ANIM + ANMF chunks).

import { ByteWriter, breathe } from './util.js';

function parseStill(bytes) {
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') throw new Error('The browser did not produce WebP data.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const keep = [];
  let alpha = false;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = tag(pos);
    const size = view.getUint32(pos + 4, true);
    const end = pos + 8 + size + (size & 1);
    if (id === 'VP8X') alpha = alpha || (bytes[pos + 8] & 0x10) !== 0;
    if (id === 'ALPH') alpha = true;
    if (id === 'VP8L') alpha = alpha || ((bytes[pos + 12] >> 4) & 1) === 1;
    if (id === 'ALPH' || id === 'VP8 ' || id === 'VP8L') {
      const chunk = new Uint8Array(8 + size + (size & 1)); // zero padded
      chunk.set(bytes.subarray(pos, Math.min(end, bytes.length)));
      keep.push(chunk);
    }
    pos = end;
  }
  if (!keep.length) throw new Error('Unexpected WebP frame layout.');
  return { chunks: keep, alpha };
}

export async function encodeStillWebP(job, quality) {
  const canvas = job.drawFrame(0);
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
  if (blob.type !== 'image/webp') throw new Error('This browser cannot encode WebP.');
  return blob;
}

export async function encodeWebP(job, { quality = 0.8 } = {}, onProgress = () => {}) {
  if (job.frames.length === 1) return encodeStillWebP(job, quality);
  const { w, h } = job;
  const parsed = [];
  let alpha = false;
  for (let i = 0; i < job.frames.length; i++) {
    const canvas = job.drawFrame(i);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
    if (blob.type !== 'image/webp') throw new Error('This browser cannot encode WebP.');
    const frame = parseStill(new Uint8Array(await blob.arrayBuffer()));
    alpha = alpha || frame.alpha;
    parsed.push(frame);
    onProgress({ phase: 'Encoding WebP', done: i + 1, total: job.frames.length });
    if (i % 8 === 7) await breathe();
  }

  const out = new ByteWriter(1 << 18);
  out.ascii('RIFF').u32le(0).ascii('WEBP');
  out.ascii('VP8X').u32le(10).u8(0x02 | (alpha ? 0x10 : 0)).u24le(0).u24le(w - 1).u24le(h - 1);
  out.ascii('ANIM').u32le(6).u32le(0).u16le(0); // loop forever
  parsed.forEach((frame, i) => {
    const payload = frame.chunks.reduce((n, c) => n + c.length, 0);
    out.ascii('ANMF').u32le(16 + payload);
    out.u24le(0).u24le(0).u24le(w - 1).u24le(h - 1);
    out.u24le(Math.min(0xffffff, job.frames[i].duration));
    out.u8(0x02); // do not blend: every frame replaces the whole canvas
    for (const c of frame.chunks) out.bytes(c);
  });
  const bytes = out.result();
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(4, bytes.length - 8, true);
  return new Blob([bytes], { type: 'image/webp' });
}
