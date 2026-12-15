// In-browser tests for everything under lib/. Open test/suite.html from the loaded
// extension (or over http) to run them by hand; test/run.mjs runs them headless.
//
// Besides structure checks on every written file, the outputs are decoded again
// and looked at: known colours must be where they belong, the moving box must
// still move, padding must be transparent, and quality must not fall through the floor.

import { decodeBlob } from '../lib/decode.js';
import { defaultSettings, makeJob, planTimeline, targetSize, effectiveCrop } from '../lib/render.js';
import { encodeWebP } from '../lib/webp.js';
import { PRESETS } from '../lib/presets.js';
import { runPreset } from '../lib/exporter.js';
import { makeZip } from '../lib/zip.js';
import { crc32 } from '../lib/util.js';

const params = new URLSearchParams(location.search);
const SINK = params.get('sink'); // port of the runner's upload sink, if any
const ONLY = params.get('only');
const results = [];
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function assert(cond, message) {
  if (!cond) throw new Error(message);
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ------------------------------------------------------------------ helpers

const cache = new Map();
async function fixture(name) {
  if (!cache.has(name)) {
    const blob = await (await fetch(`fixtures/${name}`)).blob();
    cache.set(name, await decodeBlob(blob));
  }
  return cache.get(name);
}
const fixtureBlob = async (name) => (await fetch(`fixtures/${name}`)).blob();
const preset = (id) => PRESETS.find((p) => p.id === id);

async function exportWith(src, id, patch = {}) {
  const settings = { ...defaultSettings(src), ...patch };
  const result = await runPreset(src, settings, preset(id));
  if (SINK) {
    const tag = [id, src.tag, Object.keys(patch).join('-') || 'plain'].filter(Boolean).join('.');
    fetch(`http://127.0.0.1:${SINK}/out/${tag}.${result.ext}`, { method: 'POST', body: result.blob }).catch(() => {});
  }
  return { result, settings };
}

const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
const tag4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const u24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);

function parseWebP(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = { riffOk: tag4(b, 0) === 'RIFF' && tag4(b, 8) === 'WEBP' && view.getUint32(4, true) + 8 === b.length, frames: [], chunks: [] };
  for (let at = 12; at + 8 <= b.length; ) {
    const id = tag4(b, at);
    const size = view.getUint32(at + 4, true);
    out.chunks.push(id);
    if (id === 'VP8X') Object.assign(out, { flags: b[at + 8], width: u24(b, at + 12) + 1, height: u24(b, at + 15) + 1 });
    if (id === 'ANIM') out.loop = view.getUint16(at + 12, true);
    if (id === 'ANMF') {
      out.frames.push({ x: u24(b, at + 8) * 2, y: u24(b, at + 11) * 2, w: u24(b, at + 14) + 1, h: u24(b, at + 17) + 1, duration: u24(b, at + 20), flags: b[at + 23], inner: tag4(b, at + 24) });
    }
    at += 8 + size + (size & 1);
    out.end = at;
  }
  return out;
}

function parseGif(b) {
  const out = { ok: tag4(b, 0) === 'GIF8', width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8), frames: [], loop: null };
  let at = 13 + (b[10] & 0x80 ? 3 * (1 << ((b[10] & 7) + 1)) : 0);
  let gce = null;
  const skipBlocks = () => {
    while (b[at]) at += b[at] + 1;
    at++;
  };
  while (at < b.length) {
    const lead = b[at++];
    if (lead === 0x3b) { out.trailer = true; break; }
    if (lead === 0x21) {
      const label = b[at++];
      if (label === 0xf9) gce = { disposal: (b[at + 1] >> 2) & 7, transparent: (b[at + 1] & 1) === 1, delay: (b[at + 2] | (b[at + 3] << 8)) * 10 };
      if (label === 0xff && tag4(b, at + 1) === 'NETS') out.loop = b[at + 14] | (b[at + 15] << 8);
      skipBlocks();
    } else if (lead === 0x2c) {
      const f = { x: b[at] | (b[at + 1] << 8), y: b[at + 2] | (b[at + 3] << 8), w: b[at + 4] | (b[at + 5] << 8), h: b[at + 6] | (b[at + 7] << 8), ...gce };
      at += 9 + (b[at + 8] & 0x80 ? 3 * (1 << ((b[at + 8] & 7) + 1)) : 0);
      at++; // LZW minimum code size
      skipBlocks();
      out.frames.push(f);
      gce = null;
    } else {
      out.ok = false;
      break;
    }
  }
  return out;
}

function parsePng(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = { ok: b[0] === 0x89 && tag4(b, 0).slice(1) === 'PNG', chunks: [], frames: [], crcOk: true, sequence: [] };
  for (let at = 8; at + 12 <= b.length; ) {
    const size = view.getUint32(at);
    const id = tag4(b, at + 4);
    const data = b.subarray(at + 8, at + 8 + size);
    if (crc32(b.subarray(at + 4, at + 8), data) !== view.getUint32(at + 8 + size)) out.crcOk = false;
    out.chunks.push(id);
    if (id === 'IHDR') Object.assign(out, { width: view.getUint32(at + 8), height: view.getUint32(at + 12), colorType: b[at + 17] });
    if (id === 'acTL') out.declaredFrames = view.getUint32(at + 8);
    if (id === 'fcTL') {
      out.sequence.push(view.getUint32(at + 8));
      out.frames.push({ w: view.getUint32(at + 12), h: view.getUint32(at + 16), x: view.getUint32(at + 20), y: view.getUint32(at + 24), duration: (view.getUint16(at + 28) / (view.getUint16(at + 30) || 100)) * 1000 });
    }
    if (id === 'fdAT') out.sequence.push(view.getUint32(at + 8));
    at += 12 + size;
  }
  return out;
}

function canvasOf(bitmap) {
  const c = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  return ctx;
}
const pixel = (ctx, x, y) => [...ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data];
const colourNear = (p, c, tol) => near(p[0], c[0], tol) && near(p[1], c[1], tol) && near(p[2], c[2], tol);

/** Peak signal-to-noise ratio between two same-sized RGBA buffers, on opaque pixels. */
function psnr(a, b) {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i + 3] < 128 || b[i + 3] < 128) continue;
    for (let k = 0; k < 3; k++) sum += (a[i + k] - b[i + k]) ** 2;
    n += 3;
  }
  return n && sum ? 10 * Math.log10((255 * 255) / (sum / n)) : 99;
}

const RED = [220, 40, 40], GREEN = [40, 170, 70], BLUE = [40, 80, 210], YELLOW = [235, 200, 40];
const QUADS = [[0.25, 0.2, RED], [0.75, 0.2, GREEN], [0.25, 0.85, BLUE], [0.75, 0.85, YELLOW]];

/** Where a point of the (cropped) source lands in a preset's output. */
function place(src, settings, spec, fx, fy) {
  const crop = effectiveCrop(src, settings);
  const { w, h } = targetSize(crop, spec.box);
  if (spec.box.type !== 'square') return [fx * w, fy * h];
  const s = Math.min(w / crop.w, h / crop.h);
  return [(w - crop.w * s) / 2 + fx * crop.w * s, (h - crop.h * s) / 2 + fy * crop.h * s];
}

const TOLERANCE = { webp: 28, gif: 30, apng: 30, png: 6, webm: 40 };

// --------------------------------------------------------------- unit tests

test('timeline keeps source timing when it is slow enough', async () => {
  const src = { frames: Array.from({ length: 10 }, () => ({ duration: 100 })) };
  const t = planTimeline(src, defaultSettings(src), { fps: 25 });
  assert(t.frames.length === 10 && t.total === 1000, `got ${t.frames.length} frames, ${t.total} ms`);
});

test('timeline resamples fast sources and keeps the total length', async () => {
  const src = { frames: Array.from({ length: 100 }, () => ({ duration: 10 })) };
  const t = planTimeline(src, defaultSettings(src), { fps: 20 });
  assert(t.frames.length === 20, `expected 20 frames, got ${t.frames.length}`);
  assert(near(t.total, 1000, 5), `total ${t.total}`);
  assert(t.frames.every((f, i) => i === 0 || f.src > t.frames[i - 1].src), 'frame order');
});

test('timeline cuts at the limit, applies speed and trim', async () => {
  const src = { frames: Array.from({ length: 50 }, () => ({ duration: 100 })) };
  const cut = planTimeline(src, defaultSettings(src), { fps: 25, maxDuration: 3000 });
  assert(cut.truncated && cut.total === 3000 && cut.frames.length === 30, `cut ${cut.total}/${cut.frames.length}`);
  const fast = planTimeline(src, { ...defaultSettings(src), speed: 2 }, { fps: 25 });
  assert(near(fast.total, 2500, 5), `speed total ${fast.total}`);
  const trimmed = planTimeline(src, { ...defaultSettings(src), trimStart: 10, trimEnd: 19 }, { fps: 25 });
  assert(trimmed.frames.length === 10 && trimmed.frames[0].src === 10 && trimmed.frames[9].src === 19, 'trim range');
  const one = planTimeline(src, { ...defaultSettings(src), trimStart: 7, trimEnd: 7 }, { fps: 25 });
  assert(one.still && one.frames.length === 1 && one.frames[0].src === 7, 'single frame');
});

test('timeline rounding does not drift past a limit', async () => {
  const src = { frames: Array.from({ length: 75 }, () => ({ duration: 40 })) }; // 3 s at 25 fps
  for (const fps of [15, 12, 7]) {
    const t = planTimeline(src, defaultSettings(src), { fps, maxDuration: 3000 });
    assert(t.total <= 3000, `${fps} fps gave ${t.total} ms`);
    assert(t.total === t.frames.reduce((n, f) => n + f.duration, 0), 'total does not match the frames');
  }
});

test('a sliver left at the cut does not push the clip over its limit', async () => {
  // 290 ms frames at 3x speed: the cut at 3 s leaves a 4 ms piece of the last frame.
  const src = { frames: Array.from({ length: 40 }, () => ({ duration: 290 })) };
  for (const [speed, fps, minFrameMs] of [[3, 30, 10], [3, 25, 8], [1.5, 15, 10], [2, 20, 20]]) {
    const t = planTimeline(src, { ...defaultSettings(src), speed }, { fps, maxDuration: 3000, minFrameMs });
    assert(t.total <= 3000, `speed ${speed}, ${fps} fps: ${t.total} ms`);
    assert(t.frames.every((f) => f.duration >= minFrameMs), 'short frame');
  }
});

test('a 60 fps animation is not slowed down when it is read', async () => {
  const frames = [];
  for (let i = 0; i < 12; i++) {
    const c = new OffscreenCanvas(64, 64);
    const ctx = c.getContext('2d');
    ctx.fillStyle = `hsl(${i * 30} 80% 50%)`;
    ctx.fillRect(0, 0, 64, 64);
    frames.push({ bitmap: c.transferToImageBitmap(), duration: 16 });
  }
  const src = { width: 64, height: 64, frames };
  const job = makeJob(src, defaultSettings(src), { box: { type: 'max', size: 64 } }, 60);
  const back = await decodeBlob(await encodeWebP(job, { quality: 0.8 }));
  const total = back.frames.reduce((n, f) => n + f.duration, 0);
  assert(near(total, 192, 12), `read back as ${Math.round(total)} ms, should be about 192`);
});

test('timeline never emits a frame shorter than the minimum', async () => {
  const src = { frames: Array.from({ length: 300 }, (_, i) => ({ duration: i % 3 ? 4 : 1 })) };
  const t = planTimeline(src, defaultSettings(src), { fps: 30, minFrameMs: 8 });
  assert(t.frames.every((f) => f.duration >= 8), 'short frame');
});

test('target sizes: square, exact long side, never upscaled', async () => {
  const crop = { w: 200, h: 120 };
  assert(JSON.stringify(targetSize(crop, { type: 'square', size: 512 })) === '{"w":512,"h":512}', 'square');
  const long = targetSize(crop, { type: 'long', size: 512, even: true });
  assert(long.w === 512 && long.h === 308, `long ${long.w}x${long.h}`);
  const max = targetSize(crop, { type: 'max', size: 480 });
  assert(max.w === 200 && max.h === 120, 'max must not upscale');
});

test('zip holds every file with correct checksums', async () => {
  const files = [
    { name: 'a.webp', blob: new Blob([new Uint8Array([1, 2, 3, 4, 5])]) },
    { name: 'שלום.gif', blob: new Blob(['hello']) },
    { name: 'empty.png', blob: new Blob([]) },
  ];
  const b = await bytesOf(await makeZip(files));
  const view = new DataView(b.buffer);
  const eocd = b.length - 22;
  assert(view.getUint32(eocd, true) === 0x06054b50, 'end record');
  assert(view.getUint16(eocd + 10, true) === 3, 'file count');
  let at = view.getUint32(eocd + 16, true);
  for (const file of files) {
    assert(view.getUint32(at, true) === 0x02014b50, 'central header');
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(b.subarray(at + 46, at + 46 + nameLen));
    assert(name === file.name, `name ${name}`);
    const dataAt = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    assert(crc32(b.subarray(dataAt, dataAt + size)) === view.getUint32(at + 16, true), `checksum of ${name}`);
    at += 46 + nameLen;
  }
});

// ---------------------------------------------------------------- decoding

const DECODE = [
  ['quad.gif', 200, 120, 12, 960],
  ['alpha.gif', 160, 160, 16, 1120],
  ['photo.webp', 240, 356, 30, 1800],
  ['anim.png', 96, 96, 8, 800],
  ['fast.gif', 60, 60, 2, 200],
  ['still.png', 300, 200, 1, 0],
  ['still.jpg', 300, 200, 1, 0],
  ['still.svg', 120, 80, 1, 0],
  ['tiny.png', 1, 1, 1, 0],
  ['wide.png', 1024, 10, 1, 0],
  ['clip.mp4', 320, 240, 60, 3000],
  ['clip.webm', 320, 240, 60, 3000],
];
for (const [name, w, h, frames, total] of DECODE) {
  test(`decode ${name}`, async () => {
    const src = await fixture(name);
    const sum = Math.round(src.frames.reduce((n, f) => n + f.duration, 0));
    assert(src.width === w && src.height === h, `size ${src.width}x${src.height}`);
    assert(near(src.frames.length, frames, name.startsWith('clip') ? 2 : 0), `frames ${src.frames.length}`);
    assert(near(sum, total, name.startsWith('clip') ? 120 : 1), `duration ${sum}`);
  });
}

test('decode long.gif stops at 400 frames and says so', async () => {
  const src = await fixture('long.gif');
  assert(src.frames.length === 400 && src.truncated === true, `${src.frames.length} frames, truncated ${src.truncated}`);
});

for (const [name, expect] of [['page.png', /web page/i], ['empty.gif', /./], ['truncated.gif', null]]) {
  test(`broken input ${name} fails cleanly`, async () => {
    const blob = await fixtureBlob(name);
    let outcome;
    try {
      const src = await Promise.race([decodeBlob(blob), new Promise((_, r) => setTimeout(() => r(new Error('hung')), 8000))]);
      outcome = `decoded ${src.frames.length} frames`;
      assert(expect === null && src.frames.length >= 1, `should not decode: ${outcome}`);
    } catch (e) {
      assert(e.message !== 'hung', 'decoder hung');
      assert(!expect || expect.test(e.message), `unhelpful error: ${e.message}`);
    }
  });
}

// ------------------------------------------------- every preset, many sources

async function checkExport(src, id, result, settings) {
  const p = preset(id);
  const still = src.frames.length === 1 || settings.trimStart === settings.trimEnd;
  const spec = still ? p.still : p.anim;
  const want = targetSize(effectiveCrop(src, settings), spec.box);
  assert(result.width === want.w && result.height === want.h, `size ${result.width}x${result.height}, wanted ${want.w}x${want.h}`);
  assert(result.fits, `over the limit: ${result.bytes} > ${result.maxBytes}`);
  if (spec.maxBytes) assert(result.blob.size <= spec.maxBytes, `bytes ${result.blob.size}`);
  if (spec.maxDuration && !still) assert(result.durationMs <= spec.maxDuration + 1, `duration ${result.durationMs}`);

  const b = await bytesOf(result.blob);
  let written = null; // total duration as written in the file
  if (result.format === 'webp') {
    const w = parseWebP(b);
    assert(w.riffOk && w.end === b.length, 'WebP container size');
    if (!still) {
      assert(w.chunks[0] === 'VP8X' && w.chunks[1] === 'ANIM' && (w.flags & 2) === 2, 'animated WebP header');
      assert(w.width === want.w && w.height === want.h, 'WebP canvas size');
      assert(w.frames.length === result.frames, `WebP frames ${w.frames.length} vs ${result.frames}`);
      assert(w.frames.every((f) => f.w === want.w && f.h === want.h && f.x === 0 && f.y === 0), 'WebP frame rectangles');
      assert(w.frames.every((f) => f.duration > 10), 'WebP frame of 10 ms or less, which browsers play at 100 ms');
      assert(w.frames.every((f) => ['VP8 ', 'VP8L', 'ALPH'].includes(f.inner)), 'WebP frame payload');
      written = w.frames.reduce((n, f) => n + f.duration, 0);
    }
  } else if (result.format === 'gif') {
    const g = parseGif(b);
    assert(g.ok && g.trailer, 'GIF structure');
    assert(g.width === want.w && g.height === want.h, 'GIF size');
    assert(g.frames.length >= 1 && g.frames.length <= result.frames, `GIF frames ${g.frames.length}`);
    assert(g.frames.every((f) => f.x + f.w <= g.width && f.y + f.h <= g.height && f.w > 0 && f.h > 0), 'GIF frame outside the canvas');
    if (!still) {
      assert(g.loop === 0, 'GIF must loop forever');
      assert(g.frames.every((f) => f.delay >= 20), 'GIF delay under 20 ms');
      written = g.frames.reduce((n, f) => n + f.delay, 0);
    }
  } else if (result.format === 'apng' || result.format === 'png') {
    const png = parsePng(b);
    assert(png.ok && png.crcOk, 'PNG signature or checksum');
    assert(png.width === want.w && png.height === want.h, 'PNG size');
    assert(png.chunks[0] === 'IHDR' && png.chunks.at(-1) === 'IEND' && png.chunks.includes('IDAT'), 'PNG chunk order');
    if (result.format === 'apng' && !still) {
      assert(png.chunks.indexOf('acTL') < png.chunks.indexOf('IDAT'), 'acTL must come before the image data');
      assert(png.declaredFrames === png.frames.length, `APNG declares ${png.declaredFrames}, has ${png.frames.length}`);
      assert(png.sequence.every((n, i) => n === i), 'APNG sequence numbers');
      assert(png.frames[0].w === want.w && png.frames[0].h === want.h, 'APNG first frame must cover the canvas');
      assert(png.frames.every((f) => f.x + f.w <= png.width && f.y + f.h <= png.height), 'APNG frame outside the canvas');
      written = png.frames.reduce((n, f) => n + f.duration, 0);
    }
  } else if (result.format === 'webm') {
    assert(b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3, 'WebM header');
  }
  if (written != null) assert(near(written, result.durationMs, Math.max(60, result.durationMs * 0.06)), `duration in file ${written} vs ${result.durationMs}`);

  // The browser's own decoders must read it back.
  const back = await decodeBlob(result.blob);
  assert(back.width === want.w && back.height === want.h, `decodes as ${back.width}x${back.height}`);
  if (!still) {
    const total = back.frames.reduce((n, f) => n + f.duration, 0);
    assert(back.frames.length > 1, 'decoded as a still');
    assert(near(total, result.durationMs, Math.max(120, result.durationMs * 0.1)), `decoded duration ${Math.round(total)} vs ${result.durationMs}`);
  }
  return { back, spec, want, still };
}

const SOURCES = ['quad.gif', 'alpha.gif', 'photo.webp', 'anim.png', 'clip.mp4', 'still.png', 'wide.png', 'tiny.png', 'still.svg'];
for (const name of SOURCES) {
  for (const p of PRESETS) {
    test(`export ${name} → ${p.id}`, async () => {
      const src = await fixture(name);
      src.tag = name.split('.')[0];
      if (src.frames.length === 1 && !p.still) {
        let message = '';
        await exportWith(src, p.id).catch((e) => (message = e.message));
        assert(/needs an animation/.test(message), 'a still must be refused with a reason');
        return;
      }
      const { result, settings } = await exportWith(src, p.id);
      const { back } = await checkExport(src, p.id, result, settings);
      back.frames.forEach((f) => f.bitmap.close());
    });
  }
}

// ------------------------------------------------------- looking at the result

for (const p of PRESETS) {
  test(`colours and motion survive → ${p.id}`, async () => {
    const src = await fixture('quad.gif');
    const { result, settings } = await exportWith(src, p.id);
    const { back, spec, want } = await checkExport(src, p.id, result, settings);
    const tol = TOLERANCE[result.format];
    const first = canvasOf(back.frames[0].bitmap);
    for (const [fx, fy, colour] of QUADS) {
      const [x, y] = place(src, settings, spec, fx, fy);
      const got = pixel(first, x, y);
      assert(colourNear(got, colour, tol), `at ${fx},${fy} expected ${colour}, got ${got.slice(0, 3)}`);
    }
    if (spec.box.type === 'square') {
      const corner = pixel(first, 2, 2);
      if (spec.opaque) assert(colourNear(corner, [255, 255, 255], 12), `padding should be white, got ${corner}`);
      else assert(corner[3] === 0, `padding should be transparent, alpha ${corner[3]}`);
    }
    // The white box travels left to right: find it in the band where it lives.
    const [, bandY] = place(src, settings, spec, 0.5, 60 / 120);
    const positions = back.frames.map((f) => {
      const ctx = canvasOf(f.bitmap);
      const row = ctx.getImageData(0, Math.round(bandY), want.w, 1).data;
      let sum = 0;
      let n = 0;
      for (let x = 0; x < want.w; x++) if (row[x * 4] > 215 && row[x * 4 + 1] > 215 && row[x * 4 + 2] > 215 && row[x * 4 + 3] > 128) { sum += x; n++; }
      return n ? sum / n : null;
    }).filter((v) => v != null);
    assert(positions.length >= 3, `box found in only ${positions.length} frames`);
    assert(positions.at(-1) - positions[0] > want.w * 0.3, `box barely moved: ${Math.round(positions[0])} → ${Math.round(positions.at(-1))}`);
    assert(positions.every((v, i) => i === 0 || v >= positions[i - 1] - 2), 'box moved backwards');
    back.frames.forEach((f) => f.bitmap.close());
  });
}

const QUALITY_FLOOR = { webp: 24, webm: 22, gif: 15, apng: 15 };
for (const p of PRESETS) {
  test(`picture quality holds on a noisy clip → ${p.id}`, async () => {
    const src = await fixture('photo.webp');
    const { result, settings } = await exportWith(src, p.id);
    const { back, spec, want } = await checkExport(src, p.id, result, settings);
    const reference = makeJob(src, settings, spec, 30).getImageData(0).data;
    const got = canvasOf(back.frames[0].bitmap).getImageData(0, 0, want.w, want.h).data;
    const db = psnr(reference, got);
    assert(db >= QUALITY_FLOOR[result.format], `${db.toFixed(1)} dB, floor ${QUALITY_FLOOR[result.format]}`);
    back.frames.forEach((f) => f.bitmap.close());
    return `${db.toFixed(1)} dB at ${(result.bytes / 1024).toFixed(0)} KB`;
  });
}

test('transparent source stays transparent', async () => {
  const src = await fixture('alpha.gif');
  for (const id of ['whatsapp', 'signal', 'discord', 'discord-emoji', 'gif', 'webp']) {
    const { result } = await exportWith(src, id);
    const back = await decodeBlob(result.blob);
    for (const i of [0, Math.floor(back.frames.length / 2)]) {
      const ctx = canvasOf(back.frames[i].bitmap);
      const corner = pixel(ctx, 3, 3);
      const centre = pixel(ctx, back.width / 2, back.height / 2);
      assert(corner[3] === 0, `${id} frame ${i}: corner alpha ${corner[3]}`);
      assert(centre[3] === 255 && colourNear(centre, [230, 60, 90], 30), `${id} frame ${i}: centre ${centre}`);
    }
    // The disc shrinks again: pixels it has left must go back to transparent, not smear.
    const sizes = back.frames.map((f) => {
      const d = canvasOf(f.bitmap).getImageData(0, Math.round(back.height / 2), back.width, 1).data;
      let n = 0;
      for (let x = 0; x < back.width; x++) if (d[x * 4 + 3] > 128) n++;
      return n;
    });
    assert(Math.min(...sizes) < Math.max(...sizes) * 0.6, `${id}: disc never shrinks (${Math.min(...sizes)}..${Math.max(...sizes)})`);
    back.frames.forEach((f) => f.bitmap.close());
  }
});

test('crop keeps only the chosen part', async () => {
  const src = await fixture('quad.gif');
  for (const id of ['whatsapp', 'gif', 'telegram']) {
    const { result, settings } = await exportWith(src, id, { crop: { x: 0, y: 0, w: 100, h: 60 } });
    const { back, spec } = await checkExport(src, id, result, settings);
    const ctx = canvasOf(back.frames[0].bitmap);
    for (const [fx, fy] of [[0.2, 0.2], [0.8, 0.3], [0.5, 0.7]]) {
      const [x, y] = place(src, settings, spec, fx, fy);
      assert(colourNear(pixel(ctx, x, y), RED, TOLERANCE[result.format]), `${id}: not red at ${fx},${fy}: ${pixel(ctx, x, y)}`);
    }
    back.frames.forEach((f) => f.bitmap.close());
  }
});

test('fill the square, margin and background colour', async () => {
  const src = await fixture('quad.gif');
  const cover = await exportWith(src, 'whatsapp', { fit: 'cover' });
  let back = await decodeBlob(cover.result.blob);
  let ctx = canvasOf(back.frames[0].bitmap);
  assert(pixel(ctx, 4, 4)[3] === 255 && colourNear(pixel(ctx, 40, 40), RED, 28), 'cover: top-left should be red and opaque');
  assert(colourNear(pixel(ctx, 470, 470), YELLOW, 28), 'cover: bottom-right should be yellow');

  const margin = await exportWith(src, 'whatsapp', { margin: 32 });
  back = await decodeBlob(margin.result.blob);
  ctx = canvasOf(back.frames[0].bitmap);
  assert(pixel(ctx, 16, 256)[3] === 0, 'margin: 16 px in should be empty');
  assert(pixel(ctx, 48, 200)[3] === 255, 'margin: 48 px in should be picture');

  const filled = await exportWith(src, 'whatsapp', { bg: '#00ff00' });
  back = await decodeBlob(filled.result.blob);
  ctx = canvasOf(back.frames[0].bitmap);
  assert(colourNear(pixel(ctx, 5, 5), [0, 255, 0], 30) && pixel(ctx, 5, 5)[3] === 255, `fill: corner ${pixel(ctx, 5, 5)}`);
});

test('speed and trim change the length', async () => {
  const src = await fixture('quad.gif');
  const normal = (await exportWith(src, 'webp')).result;
  const fast = (await exportWith(src, 'webp', { speed: 2 })).result;
  const slow = (await exportWith(src, 'webp', { speed: 0.5 })).result;
  assert(near(fast.durationMs, normal.durationMs / 2, 30), `2× gave ${fast.durationMs} from ${normal.durationMs}`);
  assert(near(slow.durationMs, normal.durationMs * 2, 30), `0.5× gave ${slow.durationMs}`);
  const cut = (await exportWith(src, 'webp', { trimStart: 3, trimEnd: 8 })).result;
  assert(cut.frames === 6 && cut.durationMs === 480, `trim gave ${cut.frames} frames, ${cut.durationMs} ms`);
  const single = await exportWith(src, 'whatsapp', { trimStart: 5, trimEnd: 5 });
  assert(single.result.frames === 1 && single.result.maxBytes === 100 * 1024, 'one frame should use the still limit');
});

test('background removal clears the outside and keeps the inside', async () => {
  const src = await fixture('whitebg.png');
  const { result } = await exportWith(src, 'whatsapp', { key: { enabled: true, color: [255, 255, 255], tolerance: 28 } });
  const back = await decodeBlob(result.blob);
  const ctx = canvasOf(back.frames[0].bitmap);
  const at = (x, y) => pixel(ctx, (512 - 300 * (512 / 300)) / 2 + x * (512 / 300), (512 - 240 * (512 / 300)) / 2 + y * (512 / 300));
  assert(at(10, 10)[3] === 0, 'outside white should be gone');
  assert(at(80, 120)[3] === 255 && colourNear(at(80, 120), BLUE, 30), 'the blue body should stay');
  assert(at(150, 120)[3] === 255 && colourNear(at(150, 120), [255, 255, 255], 20), 'white inside the subject should stay');
});

test('WhatsApp output passes WhatsApp’s own sticker rules', async () => {
  for (const name of ['quad.gif', 'alpha.gif', 'photo.webp', 'clip.mp4', 'long.gif']) {
    const src = await fixture(name);
    const { result } = await exportWith(src, 'whatsapp');
    const b = await bytesOf(result.blob);
    const w = parseWebP(b);
    assert(w.riffOk, `${name}: container`);
    assert(b.length < 512000, `${name}: ${b.length} bytes`);
    assert(w.width === 512 && w.height === 512, `${name}: size`);
    assert(w.frames.every((f) => f.duration >= 8), `${name}: frame under 8 ms`);
    assert(w.frames.reduce((n, f) => n + f.duration, 0) <= 10000, `${name}: longer than 10 s`);
  }
});

test('a clip too long for a target is cut, and says so', async () => {
  const src = await fixture('clip.mp4');
  const { result } = await exportWith(src, 'slack');
  assert(result.fits, 'slack emoji should fit');
  const tg = (await exportWith(await fixture('long.gif'), 'telegram')).result;
  assert(tg.durationMs <= 3000 && tg.notes.some((n) => /Cut to the first 3 s/.test(n)), `telegram: ${tg.durationMs} ms, notes ${tg.notes}`);
});

test('worst case: pure noise is either squeezed under the limit or reported honestly', async () => {
  const frames = [];
  for (let i = 0; i < 40; i++) {
    const c = new OffscreenCanvas(256, 256);
    const ctx = c.getContext('2d');
    const id = ctx.createImageData(256, 256);
    for (let k = 0; k < id.data.length; k++) id.data[k] = k % 4 === 3 ? 255 : (Math.random() * 256) | 0;
    ctx.putImageData(id, 0, 0);
    frames.push({ bitmap: c.transferToImageBitmap(), duration: 50 });
  }
  const src = { width: 256, height: 256, frames, tag: 'noise' };
  const started = performance.now();
  for (const id of ['whatsapp', 'slack', 'signal']) {
    const { result } = await exportWith(src, id);
    const limit = preset(id).anim.maxBytes;
    if (result.fits) assert(result.bytes <= limit, `${id}: claims to fit at ${result.bytes}`);
    else assert(result.bytes > limit && result.notes.some((n) => /Could not get under/.test(n)), `${id}: over the limit without saying so`);
  }
  const seconds = (performance.now() - started) / 1000;
  assert(seconds < 90, `took ${seconds.toFixed(0)} s`);
  return `${seconds.toFixed(1)} s`;
});

// ------------------------------------------------------------------ running

const log = document.getElementById('log');
for (const t of tests) {
  if (ONLY && !t.name.includes(ONLY)) continue;
  const started = performance.now();
  const entry = { name: t.name, ok: true, note: '', ms: 0 };
  try {
    entry.note = (await t.fn()) || '';
  } catch (e) {
    entry.ok = false;
    entry.note = String(e?.message || e);
  }
  entry.ms = Math.round(performance.now() - started);
  results.push(entry);
  const line = document.createElement('div');
  line.className = entry.ok ? 'ok' : 'bad';
  line.textContent = `${entry.ok ? 'pass' : 'FAIL'}  ${entry.name}${entry.note ? ` — ${entry.note}` : ''}  (${entry.ms} ms)`;
  log.append(line);
  document.getElementById('summary').textContent = `${results.filter((r) => r.ok).length} passed, ${results.filter((r) => !r.ok).length} failed, of ${tests.length}`;
}
window.__results = results;
window.__done = true;
