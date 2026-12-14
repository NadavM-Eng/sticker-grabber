// Palette PNG / APNG writer. Takes the output of indexFrames().
// A single frame produces an ordinary PNG.

import { ByteWriter, ascii, crc32 } from './util.js';
import { TRANSPARENT } from './quant.js';

async function zlib(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function chunk(out, type, data) {
  const name = ascii(type);
  out.u32be(data.length).bytes(name).bytes(data).u32be(crc32(name, data));
}

async function frameData(f) {
  const raw = new Uint8Array((f.w + 1) * f.h);
  for (let y = 0; y < f.h; y++) {
    raw[y * (f.w + 1)] = 0; // filter: none
    raw.set(f.indices.subarray(y * f.w, (y + 1) * f.w), y * (f.w + 1) + 1);
  }
  return zlib(raw);
}

export async function encodePNG(indexed, { loop = 0 } = {}, onProgress = () => {}) {
  const { w, h, palette, mode, frames } = indexed;
  const animated = frames.length > 1;
  const out = new ByteWriter(1 << 18);
  out.bytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  chunk(out, 'IHDR', new ByteWriter(13).u32be(w).u32be(h).u8(8).u8(3).u8(0).u8(0).u8(0).result());
  if (animated) chunk(out, 'acTL', new ByteWriter(8).u32be(frames.length).u32be(loop).result());
  chunk(out, 'PLTE', palette);
  const trns = new Uint8Array(256).fill(255);
  trns[TRANSPARENT] = 0;
  chunk(out, 'tRNS', trns);

  let seq = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (animated) {
      const fc = new ByteWriter(26);
      fc.u32be(seq++).u32be(f.w).u32be(f.h).u32be(f.x).u32be(f.y);
      fc.u16be(Math.min(65535, Math.round(f.duration))).u16be(1000);
      fc.u8(0); // leave the frame in place
      fc.u8(mode === 'diff' && i > 0 ? 1 : 0); // diff frames draw over, full frames replace
      chunk(out, 'fcTL', fc.result());
    }
    const data = await frameData(f);
    if (i === 0) {
      chunk(out, 'IDAT', data);
    } else {
      const fd = new ByteWriter(data.length + 4).u32be(seq++).bytes(data);
      chunk(out, 'fdAT', fd.result());
    }
    onProgress({ phase: 'Writing PNG', done: i + 1, total: frames.length });
  }
  chunk(out, 'IEND', new Uint8Array(0));
  return new Blob([out.result()], { type: animated ? 'image/apng' : 'image/png' });
}
