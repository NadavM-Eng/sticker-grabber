// Toolbar popup: lists every image and video found on the current page.
// Click one to edit it, or use its small button to send it straight to WhatsApp.

const grid = document.getElementById('grid');
const status = document.getElementById('status');
const animatedOnly = document.getElementById('animatedOnly');
let tab = null;
let items = [];

const SEND_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12l16-7-6 16-3-7z"/></svg>';

function labelFor(item) {
  let kind = 'image';
  if (item.kind === 'video') kind = 'video';
  else {
    const m = /\.(gif|webp|apng|png|avif|jpe?g|svg)(\?|#|$)/i.exec(item.url);
    if (m) kind = m[1].toLowerCase();
  }
  const w = item.w || item.shownW;
  const h = item.h || item.shownH;
  return w && h ? `${kind} · ${w}×${h}` : kind;
}

/** Hands the picture to a new editor tab. `auto` makes the editor send it to WhatsApp by itself. */
async function openEditor(item, auto = null) {
  const { frameId, ...candidate } = item;
  const id = crypto.randomUUID();
  try {
    await chrome.storage.session.set({
      [`job:${id}`]: { url: candidate.url, tabId: tab.id, frameId: frameId ?? 0, auto },
    });
  } catch {
    // An enormous picture embedded in the page itself does not fit in session storage.
    await chrome.storage.session.set({ [`job:${id}`]: { url: null, tooBig: true } });
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL(`editor.html#job=${id}`), index: tab.index + 1, openerTabId: tab.id });
  window.close();
}

function render() {
  grid.textContent = '';
  const only = animatedOnly.getAttribute('aria-pressed') === 'true';
  const shown = items.filter((i) => !only || i.animated || /\.webp(\?|#|$)/i.test(i.url));
  status.textContent = shown.length ? `${shown.length} found. Click one.` : 'Nothing found. Try “Pick on page”.';
  for (const item of shown) {
    const cell = document.createElement('div');
    cell.className = 'item';

    const open = document.createElement('button');
    open.className = 'open';
    open.type = 'button';
    open.title = item.url.slice(0, 300);
    let media;
    if (item.kind === 'video') {
      // A page can hold dozens of clips: show the first frame, play only the one under the pointer.
      media = document.createElement('video');
      media.muted = true;
      media.loop = true;
      media.preload = 'metadata';
      media.playsInline = true;
      open.addEventListener('pointerenter', () => media.play?.().catch(() => {}));
      open.addEventListener('pointerleave', () => media.pause?.());
    } else {
      media = document.createElement('img');
      media.loading = 'lazy';
      media.alt = '';
      media.referrerPolicy = 'no-referrer';
    }
    media.src = item.url;
    media.onerror = () => {
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = item.url.split(/[?#]/)[0].split('/').pop().slice(0, 60) || 'preview blocked';
      media.replaceWith(name);
    };
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = labelFor(item);
    open.setAttribute('aria-label', `Edit ${labelFor(item)}`);
    open.append(media, tag);
    open.addEventListener('click', () => openEditor(item));

    const send = document.createElement('button');
    send.className = 'send';
    send.type = 'button';
    send.title = 'Send to WhatsApp as a sticker';
    send.setAttribute('aria-label', 'Send to WhatsApp as a sticker');
    send.innerHTML = SEND_ICON;
    send.addEventListener('click', () => openEditor(item, 'whatsapp'));

    cell.append(open, send);
    grid.append(cell);
  }
}

async function inject() {
  await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] });
}

async function findTab() {
  // Tests open this page as a normal tab and name the page to scan.
  const wanted = new URLSearchParams(location.search).get('tab');
  // (A browser that has only just started may not report tab addresses yet, so ask a few times.)
  for (let i = 0; wanted && i < 15; i++) {
    const found = (await chrome.tabs.query({})).find((t) => t.url?.includes(wanted));
    if (found) return found;
    await new Promise((r) => setTimeout(r, 200));
  }
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  return active || null;
}

async function init() {
  tab = await findTab();
  try {
    await inject();
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => window.__stickerGrabber?.scan() || [],
    });
    const seen = new Set();
    for (const r of results) {
      for (const item of r.result || []) {
        if (seen.has(item.url)) continue;
        seen.add(item.url);
        items.push({ ...item, frameId: r.frameId });
      }
    }
    const area = (i) => Math.max(i.w * i.h, i.shownW * i.shownH);
    items.sort((a, b) => Number(b.animated) - Number(a.animated) || area(b) - area(a));
    render();
  } catch {
    status.textContent = 'The browser does not let extensions read this page.';
  }
}

animatedOnly.addEventListener('click', () => {
  animatedOnly.setAttribute('aria-pressed', String(animatedOnly.getAttribute('aria-pressed') !== 'true'));
  render();
});

document.getElementById('pick').addEventListener('click', async () => {
  try {
    await inject();
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => window.__stickerGrabber?.startPicker(),
    });
    window.close();
  } catch {
    status.textContent = 'The browser does not let extensions read this page.';
  }
});

document.getElementById('open').addEventListener('click', async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('editor.html') });
  window.close();
});

init();
