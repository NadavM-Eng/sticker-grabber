// Toolbar popup: lists every image and video found on the current page.

const grid = document.getElementById('grid');
const status = document.getElementById('status');
const animatedOnly = document.getElementById('animatedOnly');
let tab = null;
let items = [];

function labelFor(item) {
  if (item.kind === 'video') return 'video';
  const m = /\.(gif|webp|apng|png|avif|jpe?g|svg)(\?|#|$)/i.exec(item.url);
  if (m) return m[1].toLowerCase();
  return item.url.startsWith('data:') ? 'data' : item.url.startsWith('blob:') ? 'blob' : 'image';
}

function render() {
  grid.textContent = '';
  const only = animatedOnly.getAttribute('aria-pressed') === 'true';
  const shown = items.filter((i) => !only || i.animated || /\.webp(\?|#|$)/i.test(i.url));
  status.textContent = shown.length
    ? `${shown.length} found. Click one.`
    : 'Nothing found. Try “Pick on page”.';
  for (const item of shown) {
    const button = document.createElement('button');
    button.className = 'item';
    button.title = item.url.slice(0, 300);
    let media;
    if (item.kind === 'video') {
      media = document.createElement('video');
      media.muted = true;
      media.loop = true;
      media.autoplay = true;
      media.playsInline = true;
    } else {
      media = document.createElement('img');
      media.loading = 'lazy';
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
    button.append(media, tag);
    button.addEventListener('click', async () => {
      const { frameId, ...candidate } = item;
      await chrome.runtime.sendMessage({
        type: 'sg-open-editor',
        candidate,
        frameId,
        tab: { id: tab.id, index: tab.index, url: tab.url },
      });
      window.close();
    });
    grid.append(button);
  }
}

async function inject() {
  await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] });
}

async function init() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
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
