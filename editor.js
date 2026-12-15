import { decodeBlob, sniffType } from './lib/decode.js';
import { defaultSettings, effectiveCrop, floodKey, renderFrame } from './lib/render.js';
import { PRESETS } from './lib/presets.js';
import { runPreset } from './lib/exporter.js';
import { makeZip } from './lib/zip.js';
import { formatBytes } from './lib/util.js';
import { sendStickerToWhatsApp, showWhatsAppTab } from './lib/whatsapp.js';

const $ = (id) => document.getElementById(id);
const hasChrome = typeof chrome !== 'undefined' && !!chrome.runtime?.id;

const state = {
  src: null, // { blob, name, width, height, frames, kind, mime }
  settings: defaultSettings(null),
  frame: 0,
  playing: true,
  elapsed: 0,
  lastTick: 0,
  viewScale: 1,
  drag: null,
  eyedrop: false,
  results: new Map(), // presetId -> { result, url }
  cards: new Map(), // presetId -> elements
  queue: Promise.resolve(),
  pending: 0,
  gen: 0, // goes up with every file opened, so work started on an older file is dropped
  rev: 0, // goes up with every settings change, so a result made meanwhile is marked out of date
};

const ICON = {
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg>',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// ---------------------------------------------------------------- messages

function banner(text) {
  $('banner').textContent = text || '';
  $('banner').hidden = !text;
}

function setLoading(text) {
  $('status').textContent = text || '';
  $('status').hidden = !text;
}

// ----------------------------------------------------------------- loading

function nameFromUrl(url) {
  try {
    if (/^(data|blob):/.test(url)) return 'sticker';
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    const clean = last.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '');
    return clean.slice(0, 40) || 'sticker';
  } catch {
    return 'sticker';
  }
}

const cleanFileName = (name) => name.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-').slice(0, 40) || 'sticker';

async function loadBlob(blob, name) {
  banner('');
  setLoading('Reading frames');
  try {
    const decoded = await decodeBlob(blob, {}, (p) => setLoading(`${p.phase} ${p.done} of ${p.total}`));
    state.gen++;
    for (const entry of state.results.values()) URL.revokeObjectURL(entry.url);
    state.results.clear();
    state.src?.frames.forEach((f) => f.bitmap.close());
    state.src = { ...decoded, blob, name: name || 'sticker' };
    state.settings = defaultSettings(state.src);
    state.frame = 0;
    state.elapsed = 0;
    state.playing = true;
    // Without the frame reader (Safari, older browsers) an animation arrives as its first frame only.
    if (decoded.frames.length === 1 && !('ImageDecoder' in self) && /gif|webp|png/.test(decoded.mime)) {
      banner('This browser can only read the first frame of an animation. For animated stickers use Chrome, Brave or Edge.');
    }
    if (decoded.truncated) {
      banner(
        decoded.kind === 'video'
          ? 'Long video. Only the first 15 seconds were loaded; sticker formats allow 3 to 10.'
          : 'Long animation. Only the first 400 frames were loaded.',
      );
    }
    showWork();
  } catch (e) {
    banner(e.message || String(e));
  } finally {
    setLoading('');
  }
}

async function loadUrl(url, job) {
  banner('');
  setLoading('Downloading');
  let blob = null;
  let problem = null;
  if (!url.startsWith('blob:')) {
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error(`The site answered ${res.status}.`);
      if (Number(res.headers.get('content-length')) > 40 * 1024 * 1024) throw new Error('That file is larger than 40 MB.');
      const got = await res.blob();
      if ((await sniffType(got)) === 'text/html') throw new Error('The site sent a web page instead of the file.');
      blob = got;
    } catch (e) {
      problem = e;
    }
  }
  if (!blob && hasChrome && job?.tabId != null) {
    // Hotlink protection, sign-in walls and blob: URLs: fetch it from inside the original page.
    const res = await chrome.runtime.sendMessage({ type: 'sg-fetch-via-tab', tabId: job.tabId, frameId: job.frameId, url });
    if (res?.dataUrl) blob = await (await fetch(res.dataUrl)).blob();
    else problem = new Error(res?.error || 'The page did not hand over the file.');
  }
  setLoading('');
  if (!blob) {
    const streamed = url.startsWith('blob:') ? ' This looks like a streamed video, which cannot be copied.' : '';
    // On the website, other sites usually refuse to hand their files to a page that is not theirs.
    const blocked = hasChrome ? '' : ' Most sites block this from a web page: save the file and open it here instead.';
    banner(`Could not get that file. ${problem?.message || ''}${streamed}${blocked}`);
    return;
  }
  await loadBlob(blob, nameFromUrl(url));
}

async function loadFromLocation() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const query = new URLSearchParams(location.search);
  if (hasChrome && hash.get('job')) {
    const key = `job:${hash.get('job')}`;
    const job = (await chrome.storage.session.get(key))[key];
    if (!job) return banner('This tab has lost its source. Right-click the image again.');
    if (job.missed) {
      return banner('Nothing usable under the cursor. Use the toolbar button to list the page, or “Pick on page”.');
    }
    if (job.tooBig) return banner('That image is embedded in the page and too large to pass along. Save it and open the file here.');
    // Use the order once: reloading or reopening this tab must not send again.
    if (job.auto) await chrome.storage.session.set({ [key]: { ...job, auto: null } });
    await loadUrl(job.url, job);
    if (job.auto === 'whatsapp' && state.src) enqueue(PRESETS.find((p) => p.id === 'whatsapp'), sendOne);
    return;
  }
  if (query.get('src')) return loadUrl(new URL(query.get('src'), location.href).href, null);
}

// ------------------------------------------------------------------ viewer

const view = $('view');
const vctx = view.getContext('2d', { willReadFrequently: true });
const sticker = $('sticker');
const sctx = sticker.getContext('2d', { willReadFrequently: true });
const SQUARE = { type: 'square', size: 512 };

/** The square sticker exactly as an export would draw it: crop, fit, margin, background. */
function drawSticker() {
  const { src, settings } = state;
  const crop = state.drag?.rect && state.drag.rect.w >= 8 && state.drag.rect.h >= 8 ? { ...settings, crop: state.drag.rect } : settings;
  renderFrame(sctx, 512, 512, src.frames[state.frame].bitmap, effectiveCrop(src, crop), settings, SQUARE, settings.bg);
}

function drawView() {
  const { src } = state;
  if (!src) return;
  const s = state.viewScale;
  vctx.clearRect(0, 0, view.width, view.height);
  vctx.imageSmoothingQuality = 'high';
  vctx.drawImage(src.frames[state.frame].bitmap, 0, 0, view.width, view.height);
  if (state.settings.key.enabled) {
    const id = vctx.getImageData(0, 0, view.width, view.height);
    floodKey(id, state.settings.key);
    vctx.putImageData(id, 0, 0);
  }
  const c = state.drag?.rect || state.settings.crop;
  if (c) {
    const x = c.x * s, y = c.y * s, w = c.w * s, h = c.h * s;
    vctx.fillStyle = 'rgba(27,27,26,0.6)';
    vctx.fillRect(0, 0, view.width, y);
    vctx.fillRect(0, y + h, view.width, view.height - y - h);
    vctx.fillRect(0, y, x, h);
    vctx.fillRect(x + w, y, view.width - x - w, h);
    vctx.strokeStyle = '#f4f3ef';
    vctx.lineWidth = 1.5;
    vctx.setLineDash([6, 4]);
    vctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    vctx.setLineDash([]);
  }
  drawSticker();
}

/** Fills the slider track up to the thumb, as the design calls for. */
function syncRange(input) {
  const min = Number(input.min) || 0;
  const max = Number(input.max) || 0;
  const p = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--p', `${p}%`);
}

function setOutput(node, value, unit) {
  node.textContent = value;
  if (unit) node.append(el('small', null, unit));
}

function timeAt(frameIndex) {
  let ms = 0;
  for (let i = 0; i < frameIndex; i++) ms += state.src.frames[i].duration;
  return ms / 1000;
}

function updateLabels() {
  const { src, settings } = state;
  if (!src) return;
  const total = src.frames.length;
  $('timeLabel').textContent = `${state.frame + 1} of ${total}`;
  $('scrub').value = state.frame;
  setOutput($('trimStartOut'), `${timeAt(settings.trimStart).toFixed(2)}`, 's');
  setOutput($('trimEndOut'), `${timeAt(settings.trimEnd + 1).toFixed(2)}`, 's');
  let ms = 0;
  for (let i = settings.trimStart; i <= settings.trimEnd; i++) ms += src.frames[i].duration / settings.speed;
  const crop = effectiveCrop(src, settings);
  $('chipSize').textContent =
    total > 1 ? `${crop.w}×${crop.h} · ${(ms / 1000).toFixed(1)} s` : `${crop.w}×${crop.h}`;
  for (const id of ['scrub', 'trimStart', 'trimEnd', 'margin', 'keyTol']) syncRange($(id));
}

function tick(now) {
  requestAnimationFrame(tick);
  const { src } = state;
  if (!src || src.frames.length < 2 || !state.playing) {
    state.lastTick = now;
    return;
  }
  const a = state.settings.trimStart;
  const b = state.settings.trimEnd;
  state.elapsed += Math.min(250, now - (state.lastTick || now));
  state.lastTick = now;
  let changed = false;
  let guard = 0;
  while (guard++ < 50) {
    const d = Math.max(8, src.frames[state.frame].duration / state.settings.speed);
    if (state.elapsed < d) break;
    state.elapsed -= d;
    state.frame = state.frame >= b || state.frame < a ? a : state.frame + 1;
    changed = true;
  }
  if (changed) {
    drawView();
    updateLabels();
  }
}

function setPlaying(on) {
  state.playing = on;
  $('play').innerHTML = on ? ICON.pause : ICON.play;
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
}

function setSeg(id, value) {
  for (const b of $(id).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === String(value)));
}

function showWork() {
  const { src } = state;
  $('empty').hidden = true;
  $('work').hidden = false;
  document.body.classList.add('has-work');
  const long = Math.max(src.width, src.height);
  state.viewScale = Math.min(3, 380 / long);
  view.width = Math.round(src.width * state.viewScale);
  view.height = Math.round(src.height * state.viewScale);
  state.viewScale = view.width / src.width;

  const animated = src.frames.length > 1;
  const seconds = src.frames.reduce((n, f) => n + f.duration, 0) / 1000;
  $('srcInfo').textContent = [
    `${src.width}×${src.height}`,
    animated ? `${src.frames.length} frames, ${seconds.toFixed(1)} s` : 'still image',
    formatBytes(src.blob.size),
    (src.mime || '').replace(/^(image|video)\//, '').toUpperCase(),
  ].join(' · ');

  $('transport').hidden = !animated;
  $('timeBox').hidden = !animated;
  document.title = `${src.name} · Sticker Grabber`;
  for (const id of ['scrub', 'trimStart', 'trimEnd']) $(id).max = src.frames.length - 1;
  $('trimStart').value = 0;
  $('trimEnd').value = src.frames.length - 1;
  setSeg('speed', 1);
  setSeg('fit', 'contain');
  $('margin').value = 0;
  setOutput($('marginOut'), '0', 'px');
  $('keyOn').setAttribute('aria-pressed', 'false');
  $('bgOn').setAttribute('aria-pressed', 'false');
  $('keyTol').value = 28;
  $('keyTolOut').textContent = '28';
  $('keyColor').value = '#ffffff';
  $('resetCrop').disabled = true;
  // People who asked their system for less motion start paused.
  setPlaying(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  buildCards();
  drawView();
  updateLabels();
}

// --------------------------------------------------------- crop + eyedropper

function pointerToSource(e) {
  const r = view.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * state.src.width;
  const y = ((e.clientY - r.top) / r.height) * state.src.height;
  return {
    x: Math.max(0, Math.min(state.src.width, x)),
    y: Math.max(0, Math.min(state.src.height, y)),
  };
}

function setEyedrop(on) {
  state.eyedrop = on;
  $('eyedrop').classList.toggle('armed', on);
  view.style.cursor = on ? 'copy' : '';
}

function pickColour(point) {
  const probe = new OffscreenCanvas(1, 1);
  const pctx = probe.getContext('2d');
  const x = Math.min(state.src.width - 1, Math.floor(point.x));
  const y = Math.min(state.src.height - 1, Math.floor(point.y));
  pctx.drawImage(state.src.frames[state.frame].bitmap, x, y, 1, 1, 0, 0, 1, 1);
  const [r, g, b] = pctx.getImageData(0, 0, 1, 1).data;
  state.settings.key.color = [r, g, b];
  state.settings.key.enabled = true;
  $('keyOn').setAttribute('aria-pressed', 'true');
  $('keyColor').value = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

view.addEventListener('pointerdown', (e) => {
  if (!state.src) return;
  const p = pointerToSource(e);
  if (state.eyedrop) {
    pickColour(p);
    setEyedrop(false);
    settingsChanged();
    return;
  }
  view.setPointerCapture(e.pointerId);
  const c = state.settings.crop;
  const inside = c && p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h;
  // Inside the crop: move it. Anywhere else: draw a new one.
  state.drag = inside ? { start: p, rect: { ...c }, from: { ...c } } : { start: p, rect: null };
});

view.addEventListener('pointermove', (e) => {
  if (!state.drag) {
    if (state.src && !state.eyedrop) {
      const c = state.settings.crop;
      const p = pointerToSource(e);
      view.style.cursor = c && p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h ? 'move' : '';
    }
    return;
  }
  const p = pointerToSource(e);
  const s = state.drag.start;
  const { width, height } = state.src;
  if (state.drag.from) {
    const f = state.drag.from;
    state.drag.rect = {
      x: Math.max(0, Math.min(width - f.w, f.x + p.x - s.x)),
      y: Math.max(0, Math.min(height - f.h, f.y + p.y - s.y)),
      w: f.w,
      h: f.h,
    };
  } else {
    let w = Math.abs(p.x - s.x);
    let h = Math.abs(p.y - s.y);
    if (e.shiftKey) {
      // Square, as large as the drag and the picture allow in that direction.
      const side = Math.min(Math.max(w, h), p.x < s.x ? s.x : width - s.x, p.y < s.y ? s.y : height - s.y);
      w = side;
      h = side;
    }
    state.drag.rect = { x: p.x < s.x ? s.x - w : s.x, y: p.y < s.y ? s.y - h : s.y, w, h };
  }
  drawView();
});

const endDrag = () => {
  if (!state.drag) return;
  const { rect, from } = state.drag;
  state.drag = null;
  const unmoved = from && rect.x === from.x && rect.y === from.y; // a plain click inside the crop
  if (rect && rect.w >= 8 && rect.h >= 8 && !unmoved) {
    state.settings.crop = rect;
    $('resetCrop').disabled = false;
    settingsChanged();
  } else {
    drawView();
  }
};
view.addEventListener('pointerup', endDrag);
view.addEventListener('pointercancel', endDrag);

// ---------------------------------------------------------------- controls

function settingsChanged() {
  state.rev++;
  for (const id of state.results.keys()) state.cards.get(id)?.root.classList.add('stale');
  drawView();
  updateLabels();
}

$('play').addEventListener('click', () => setPlaying(!state.playing));
$('scrub').addEventListener('input', (e) => {
  setPlaying(false);
  state.frame = Number(e.target.value);
  state.elapsed = 0;
  drawView();
  updateLabels();
});
$('trimStart').addEventListener('input', (e) => {
  const v = Math.min(Number(e.target.value), state.settings.trimEnd);
  e.target.value = v;
  state.settings.trimStart = v;
  state.frame = v;
  state.elapsed = 0;
  settingsChanged();
});
$('trimEnd').addEventListener('input', (e) => {
  const v = Math.max(Number(e.target.value), state.settings.trimStart);
  e.target.value = v;
  state.settings.trimEnd = v;
  state.frame = v;
  state.elapsed = 0;
  settingsChanged();
});
$('resetCrop').addEventListener('click', () => {
  state.settings.crop = null;
  $('resetCrop').disabled = true;
  settingsChanged();
});
$('fit').addEventListener('click', (e) => {
  const value = e.target.closest('button')?.dataset.value;
  if (!value) return;
  state.settings.fit = value;
  setSeg('fit', value);
  settingsChanged();
});
$('speed').addEventListener('click', (e) => {
  const value = e.target.closest('button')?.dataset.value;
  if (!value) return;
  state.settings.speed = Number(value);
  setSeg('speed', value);
  settingsChanged();
});
$('margin').addEventListener('input', (e) => {
  state.settings.margin = Number(e.target.value);
  setOutput($('marginOut'), e.target.value, 'px');
  settingsChanged();
});
$('keyOn').addEventListener('click', (e) => {
  const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
  e.currentTarget.setAttribute('aria-pressed', String(on));
  state.settings.key.enabled = on;
  settingsChanged();
});
$('keyColor').addEventListener('input', (e) => {
  const hex = e.target.value;
  state.settings.key.color = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  settingsChanged();
});
$('keyTol').addEventListener('input', (e) => {
  state.settings.key.tolerance = Number(e.target.value);
  $('keyTolOut').textContent = e.target.value;
  settingsChanged();
});
$('eyedrop').addEventListener('click', () => setEyedrop(!state.eyedrop));
const syncBg = () => {
  state.settings.bg = $('bgOn').getAttribute('aria-pressed') === 'true' ? $('bgColor').value : null;
  settingsChanged();
};
$('bgOn').addEventListener('click', (e) => {
  e.currentTarget.setAttribute('aria-pressed', String(e.currentTarget.getAttribute('aria-pressed') !== 'true'));
  syncBg();
});
$('bgColor').addEventListener('input', syncBg);

function setTrim(which, frame) {
  const s = state.settings;
  if (which === 'start') s.trimStart = Math.min(frame, s.trimEnd);
  else s.trimEnd = Math.max(frame, s.trimStart);
  $('trimStart').value = s.trimStart;
  $('trimEnd').value = s.trimEnd;
  settingsChanged();
}
$('trimStartHere').addEventListener('click', () => setTrim('start', state.frame));
$('trimEndHere').addEventListener('click', () => setTrim('end', state.frame));

function stepFrame(by) {
  const { trimStart: a, trimEnd: b } = state.settings;
  setPlaying(false);
  state.frame = Math.max(a, Math.min(b, state.frame + by));
  state.elapsed = 0;
  drawView();
  updateLabels();
}

addEventListener('keydown', (e) => {
  if (!state.src || e.ctrlKey || e.metaKey || e.altKey) return;
  // Sliders and text fields keep all their keys. A button that was just clicked
  // keeps the focus, so only Space (which presses it) is left to the button.
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest('input, select, textarea, [contenteditable]')) return;
  if (e.key === ' ' && target?.closest('button, summary, a')) return;
  const animated = state.src.frames.length > 1;
  if (e.key === 'Escape' && (state.eyedrop || state.drag)) {
    setEyedrop(false);
    state.drag = null;
    drawView();
  } else if (animated && e.key === ' ') setPlaying(!state.playing);
  else if (animated && e.key === 'ArrowRight') stepFrame(1);
  else if (animated && e.key === 'ArrowLeft') stepFrame(-1);
  else if (animated && e.key === '[') setTrim('start', state.frame);
  else if (animated && e.key === ']') setTrim('end', state.frame);
  else return;
  e.preventDefault();
});

$('themeBtn').addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try {
    localStorage.setItem('sg-theme', root.dataset.theme);
  } catch {
    /* not saved; still applies to this page */
  }
});

// ------------------------------------------------------------------ export

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const fileName = (result) => `${state.src.name}-${result.presetId}.${result.ext}`;

function isStill() {
  return state.src.frames.length === 1 || state.settings.trimStart === state.settings.trimEnd;
}

const FORMAT_NAME = { webp: 'WebP', webm: 'WebM', apng: 'Animated PNG', png: 'PNG', gif: 'GIF' };

function limitText(spec) {
  const box = spec.box;
  const size = box.type === 'square' ? `${box.size}×${box.size}` : box.type === 'long' ? `${box.size} px long side` : `up to ${box.size} px`;
  const parts = [FORMAT_NAME[spec.format], size];
  if (spec.maxBytes) parts.push(`max ${formatBytes(spec.maxBytes)}`);
  if (spec.maxDuration) parts.push(`max ${spec.maxDuration / 1000} s`);
  return parts.join(' · ');
}

function buildCards() {
  $('cards').textContent = '';
  $('cardsMore').textContent = '';
  state.cards.clear();
  const still = isStill();
  for (const preset of PRESETS) {
    const spec = still ? preset.still : preset.anim;
    const root = el('article', 'tile');
    root.dataset.preset = preset.id;

    const head = el('div', 'tile-head');
    const titles = el('div');
    titles.append(el('h2', null, preset.name), el('div', 'meta', spec ? limitText(spec) : 'Needs an animation'));
    // WhatsApp gets the one-click path: export, then straight into WhatsApp.
    const sender = preset.id === 'whatsapp' && hasChrome;
    const button = el('button', sender ? 'pill primary' : 'pill', sender ? 'Send to WhatsApp' : 'Export');
    button.type = 'button';
    button.disabled = !spec;
    head.append(titles, button);

    const body = el('div', 'body');

    const details = el('details', 'more');
    const list = el('ol');
    for (const step of (!hasChrome && preset.howtoWeb) || preset.howto) list.append(el('li', null, step));
    details.append(el('summary', null, 'How to add it'), list);

    const staleNote = el('p', 'stale-note', 'Settings changed since this export.');
    root.append(head, body, staleNote, details);
    $(preset.more ? 'cardsMore' : 'cards').append(root);
    state.cards.set(preset.id, { root, button, body, sender });
    button.addEventListener('click', () => enqueue(preset, sender ? sendOne : exportOne));
  }
}

function showResult(preset, result) {
  const card = state.cards.get(preset.id);
  const old = state.results.get(preset.id);
  if (old) URL.revokeObjectURL(old.url);
  const url = URL.createObjectURL(result.blob);
  state.results.set(preset.id, { result, url });

  card.root.classList.remove('stale');
  card.root.classList.toggle('over', !result.fits);
  if (!card.sender) card.button.textContent = 'Export again';
  card.body.textContent = '';

  const res = el('div', 'res');
  const thumb = el('div', 'thumb checker');
  let media;
  if (result.format === 'webm') {
    media = document.createElement('video');
    media.muted = true;
    media.loop = true;
    media.autoplay = true;
    media.playsInline = true;
  } else {
    media = document.createElement('img');
    media.alt = `${preset.name} result`;
  }
  media.src = url;
  thumb.append(media);

  const nums = el('div', 'nums');
  const [amount, unit] = formatBytes(result.bytes).split(' ');
  const big = el('div', 'big', amount);
  big.append(el('small', null, unit));
  const shape =
    result.frames > 1
      ? `${result.width}×${result.height} · ${result.frames} frames · ${(result.durationMs / 1000).toFixed(1)} s`
      : `${result.width}×${result.height} · still`;
  nums.append(big, el('div', 'meta', shape));
  if (result.maxBytes) {
    const track = el('div', 'track');
    const fill = el('span');
    fill.style.setProperty('--w', `${Math.min(100, (result.bytes / result.maxBytes) * 100)}%`);
    track.append(fill);
    nums.append(track);
  }
  res.append(thumb, nums);
  card.body.append(res);

  const verdict = el('p', 'verdict');
  if (!result.maxBytes) verdict.textContent = 'No size limit for this one.';
  else if (result.fits) {
    const room = el('b', null, formatBytes(result.maxBytes - result.bytes));
    verdict.append(room, ` under the ${formatBytes(result.maxBytes)} limit.`);
  } else {
    verdict.textContent = `${formatBytes(result.bytes - result.maxBytes)} over the ${formatBytes(result.maxBytes)} limit.`;
  }
  card.body.append(verdict);

  if (result.notes.length) {
    const notes = el('ul', 'notes');
    for (const n of result.notes) notes.append(el('li', null, n));
    card.body.append(notes);
  }

  const row = el('div', 'btn-row');
  const dl = el('button', 'pill pri', `Download .${result.ext}`);
  dl.type = 'button';
  dl.addEventListener('click', () => download(result.blob, fileName(result)));
  row.append(dl);
  card.body.append(row);
}

async function exportOne(preset) {
  const card = state.cards.get(preset.id);
  card.button.disabled = true;
  card.root.classList.remove('over');
  card.body.textContent = '';
  const msg = el('div', 'msg');
  const label = el('span', null, 'Starting');
  const bar = el('span', 'bar');
  const fill = el('span');
  bar.append(fill);
  msg.append(label, bar);
  card.body.append(msg);
  const { gen, rev } = state;
  try {
    // Snapshot the settings so edits made during a long export do not mix in.
    const settings = structuredClone(state.settings);
    const result = await runPreset(state.src, settings, preset, (p) => {
      fill.style.setProperty('--p', `${p.total ? (p.done / p.total) * 100 : 0}%`);
      label.textContent = p.phase;
    });
    if (gen !== state.gen) return null; // another file was opened meanwhile: this result belongs to the old one
    showResult(preset, result);
    if (rev !== state.rev) card.root.classList.add('stale'); // settings moved on while this was being made
    return result;
  } catch (e) {
    if (gen !== state.gen) return null;
    card.body.textContent = '';
    card.body.append(el('div', 'msg warn', e.message || String(e)));
    return null;
  } finally {
    card.button.disabled = false;
  }
}

async function sendOne(preset) {
  const card = state.cards.get(preset.id);
  const { gen } = state;
  let entry = state.results.get(preset.id);
  if (!entry || card.root.classList.contains('stale')) {
    if (!(await exportOne(preset))) return null;
    entry = state.results.get(preset.id);
  }
  if (gen !== state.gen || !entry) return null;
  card.body.querySelector('.wa-note')?.remove();
  const note = el('div', 'msg wa-note', 'Sending to WhatsApp');
  card.body.append(note);
  if (!entry.result.fits) {
    note.classList.add('warn');
    note.textContent = 'Still over the WhatsApp limit. Trim it shorter, then send again.';
    return null;
  }
  card.button.disabled = true;
  try {
    const sent = await sendStickerToWhatsApp(entry.result.blob, (text) => {
      note.textContent = text;
    });
    note.textContent =
      sent.favourite && sent.sent
        ? 'In WhatsApp: in your sticker favourites and in your chat with yourself.'
        : sent.favourite
          ? 'In WhatsApp: in your sticker favourites.'
          : 'In WhatsApp: in your chat with yourself. Tap it there to add it to favourites.';
    return sent;
  } catch (e) {
    note.classList.add('warn');
    note.textContent = e.message || String(e);
    // The failing step, for bug reports: WhatsApp Web changes without notice.
    if (e.detail) note.append(el('small', 'why', ` (${e.detail})`));
    if (e.tabId != null && (e.code === 'needs-link' || e.code === 'not-ready')) {
      const open = el('button', 'link', 'Open the WhatsApp tab');
      open.type = 'button';
      open.addEventListener('click', () => showWhatsAppTab(e.tabId));
      note.append(' ', open);
    }
    return null;
  } finally {
    card.button.disabled = false;
  }
}

function enqueue(preset, task = exportOne) {
  state.pending++;
  $('exportAll').disabled = true;
  const { gen } = state;
  const run = state.queue.then(() => (gen === state.gen ? task(preset) : null));
  state.queue = run
    .catch(() => {})
    .then(() => {
      state.pending--;
      if (!state.pending) $('exportAll').disabled = false;
    });
  return run;
}

$('exportAll').addEventListener('click', async () => {
  const still = isStill();
  const { gen } = state;
  const { name } = state.src;
  const jobs = PRESETS.filter((p) => (still ? p.still : p.anim)).map((p) => enqueue(p));
  const results = (await Promise.all(jobs)).filter(Boolean);
  if (gen !== state.gen) return;
  // Do not let a format that failed or is over its limit hide inside the fold.
  if ($('cardsMore').querySelector('.tile.over, .msg.warn')) $('moreBox').open = true;
  if (!results.length) return;
  const files = results.map((r) => ({ name: fileName(r), blob: r.blob }));
  download(await makeZip(files), `${name}-stickers.zip`);
});

$('dlOriginal').addEventListener('click', () => {
  // The file type comes from the site that served it, so only known picture and video endings are used.
  const ext = { gif: 'gif', webp: 'webp', png: 'png', jpeg: 'jpg', avif: 'avif', bmp: 'bmp', 'svg+xml': 'svg', mp4: 'mp4', webm: 'webm' }[(state.src.mime || '').split('/')[1]] || 'bin';
  download(state.src.blob, `${state.src.name}.${ext}`);
});

$('dlFrame').addEventListener('click', async () => {
  const crop = effectiveCrop(state.src, state.settings);
  const canvas = new OffscreenCanvas(crop.w, crop.h);
  canvas.getContext('2d').drawImage(state.src.frames[state.frame].bitmap, -crop.x, -crop.y);
  download(await canvas.convertToBlob({ type: 'image/png' }), `${state.src.name}-frame${state.frame + 1}.png`);
});

// ----------------------------------------------------- file / drop / paste

const pickFile = () => $('fileInput').click();
$('openFile').addEventListener('click', pickFile);
$('openFile2').addEventListener('click', pickFile);
$('fileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (file) loadBlob(file, cleanFileName(file.name));
  e.target.value = '';
});

let dragDepth = 0;
addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  document.body.classList.add('dragging');
});
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('dragging');
});
addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const file = e.dataTransfer.files[0];
  if (file) return loadBlob(file, cleanFileName(file.name));
  const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').split('\n')[0].trim();
  if (/^https?:\/\//i.test(url)) loadUrl(url, null);
});
addEventListener('paste', (e) => {
  const file = [...(e.clipboardData?.files || [])][0];
  if (file) return loadBlob(file, 'pasted');
  const text = (e.clipboardData?.getData('text/plain') || '').trim();
  if (/^https?:\/\/\S+$/i.test(text)) loadUrl(text, null);
});

if (!hasChrome) {
  // Running as a plain web page (GitHub Pages): no right-click menu and no WhatsApp hand-over here.
  $('emptyHint').textContent = 'Or paste an image. Everything stays on this device. The browser extension can also grab straight from any page and send to WhatsApp; the link is next to the title.';
}
setPlaying(true);
requestAnimationFrame(tick);
loadFromLocation();

// For automated checks.
window.__editor = { state, loadBlob, loadUrl, enqueue, PRESETS };
