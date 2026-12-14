// Minimal ZIP writer (stored, no compression — the contents are already compressed).

import { ByteWriter, crc32 } from './util.js';

export async function makeZip(files) {
  const out = new ByteWriter(1 << 20);
  const central = new ByteWriter(1 << 12);
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  let count = 0;
  for (const file of files) {
    const data = new Uint8Array(await file.blob.arrayBuffer());
    const name = new TextEncoder().encode(file.name);
    const crc = crc32(data);
    const offset = out.len;
    out.u32le(0x04034b50).u16le(20).u16le(0x0800).u16le(0).u16le(time).u16le(date);
    out.u32le(crc).u32le(data.length).u32le(data.length).u16le(name.length).u16le(0);
    out.bytes(name).bytes(data);
    central.u32le(0x02014b50).u16le(20).u16le(20).u16le(0x0800).u16le(0).u16le(time).u16le(date);
    central.u32le(crc).u32le(data.length).u32le(data.length).u16le(name.length).u16le(0).u16le(0);
    central.u16le(0).u16le(0).u32le(0).u32le(offset).bytes(name);
    count++;
  }
  const dirOffset = out.len;
  const dir = central.result();
  out.bytes(dir);
  out.u32le(0x06054b50).u16le(0).u16le(0).u16le(count).u16le(count).u32le(dir.length).u32le(dirOffset).u16le(0);
  return new Blob([out.result()], { type: 'application/zip' });
}
