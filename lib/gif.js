// GIF89a writer. Takes the output of indexFrames().

import { ByteWriter } from './util.js';
import { TRANSPARENT } from './quant.js';

function lzw(indices, out) {
  const MIN = 8;
  const CLEAR = 1 << MIN;
  const END = CLEAR + 1;
  let codeSize = MIN + 1;
  let next = END + 1;
  let dict = new Map();
  let acc = 0;
  let bits = 0;
  const block = new Uint8Array(255);
  let fill = 0;
  const byte = (v) => {
    block[fill++] = v;
    if (fill === 255) {
      out.u8(255).bytes(block);
      fill = 0;
    }
  };
  const emit = (code) => {
    acc |= code << bits;
    bits += codeSize;
    while (bits >= 8) {
      byte(acc & 255);
      acc >>>= 8;
      bits -= 8;
    }
  };

  out.u8(MIN);
  emit(CLEAR);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = dict.get(key);
    if (hit !== undefined) {
      prefix = hit;
      continue;
    }
    emit(prefix);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      emit(CLEAR);
      dict = new Map();
      codeSize = MIN + 1;
      next = END + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(END);
  if (bits > 0) byte(acc & 255);
  if (fill > 0) out.u8(fill).bytes(block.subarray(0, fill));
  out.u8(0);
}

export function encodeGIF(indexed, { loop = 0 } = {}) {
  const { w, h, palette, mode, frames } = indexed;
  const out = new ByteWriter(1 << 18);
  out.ascii('GIF89a').u16le(w).u16le(h).u8(0xf7).u8(TRANSPARENT).u8(0);
  out.bytes(palette);
  if (frames.length > 1) {
    out.u8(0x21).u8(0xff).u8(11).ascii('NETSCAPE2.0').u8(3).u8(1).u16le(loop).u8(0);
  }
  const disposal = mode === 'diff' ? 1 : 2;
  for (const f of frames) {
    // GIF delays are 1/100 s; players treat anything under 2 as "slow".
    const delay = frames.length > 1 ? Math.max(2, Math.round(f.duration / 10)) : 0;
    out.u8(0x21).u8(0xf9).u8(4).u8((disposal << 2) | 1).u16le(delay).u8(TRANSPARENT).u8(0);
    out.u8(0x2c).u16le(f.x).u16le(f.y).u16le(f.w).u16le(f.h).u8(0);
    lzw(f.indices, out);
  }
  out.u8(0x3b);
  return new Blob([out.result()], { type: 'image/gif' });
}
