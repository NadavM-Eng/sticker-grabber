// Service worker: context menu, handing media over to the editor tab, and
// fetching media through the source tab when a direct download is refused.

const MENU_ID = 'sticker-grabber';
const MENU_WHATSAPP = 'sticker-grabber-whatsapp';
const MEDIA_LINK = /\.(gif|webp|apng|png|avif|jpe?g|mp4|webm|mov)(\?|#|$)/i;

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title: 'Make sticker from this…', contexts: ['all'] });
    chrome.contextMenus.create({ id: MENU_WHATSAPP, title: 'Send to WhatsApp as a sticker', contexts: ['all'] });
  });
}
chrome.runtime.onInstalled.addListener(createMenus);
chrome.runtime.onStartup.addListener(createMenus);

async function openEditor(candidate, tab, frameId, auto = null) {
  const id = crypto.randomUUID();
  const job = candidate
    ? { url: candidate.url, kind: candidate.kind || null, tabId: tab?.id ?? null, frameId: frameId ?? 0, page: tab?.url || '', auto }
    : { url: null, missed: true };
  let hash = `#job=${id}`;
  try {
    await chrome.storage.session.set({ [`job:${id}`]: job });
  } catch {
    // Usually an enormous data: URL that does not fit in session storage.
    await chrome.storage.session.set({ [`job:${id}`]: { url: null, tooBig: true } });
  }
  const create = { url: chrome.runtime.getURL(`editor.html${hash}`) };
  if (tab?.index != null) create.index = tab.index + 1;
  if (tab?.id != null) create.openerTabId = tab.id;
  await chrome.tabs.create(create);
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID && info.menuItemId !== MENU_WHATSAPP) return;
  let candidate = null;
  if (info.srcUrl && (info.mediaType === 'image' || info.mediaType === 'video')) {
    candidate = { url: info.srcUrl, kind: info.mediaType };
  }
  if (!candidate && tab?.id != null) {
    // Nothing directly under the cursor (overlays, background images, blocked
    // right-click targets): ask the page what sits beneath that point.
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'sg-last-target' }, { frameId: info.frameId ?? 0 });
      candidate = res?.candidates?.[0] || null;
    } catch {
      /* page loaded before the extension, or a restricted page */
    }
  }
  if (!candidate && info.linkUrl && MEDIA_LINK.test(info.linkUrl)) candidate = { url: info.linkUrl };
  await openEditor(candidate, tab, info.frameId, info.menuItemId === MENU_WHATSAPP ? 'whatsapp' : null);
});

// Runs inside the source page, so it sees what the page sees: its cookies,
// its referrer, and its own blob: URLs.
async function fetchInPage(url) {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return { error: `The site answered ${res.status}.` };
    const blob = await res.blob();
    if (blob.size > 40 * 1024 * 1024) return { error: 'That file is larger than 40 MB.' };
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    return { dataUrl, type: blob.type };
  } catch (e) {
    return { error: String(e?.message || e) };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === 'sg-open-editor') {
    const tab = sender.tab || msg.tab || null;
    openEditor(msg.candidate || null, tab, sender.frameId ?? msg.frameId ?? 0).then(() => reply({ ok: true }));
    return true;
  }
  if (msg?.type === 'sg-fetch-via-tab') {
    chrome.scripting
      .executeScript({ target: { tabId: msg.tabId, frameIds: [msg.frameId ?? 0] }, func: fetchInPage, args: [msg.url] })
      .then((results) => reply(results?.[0]?.result || { error: 'The page did not answer.' }))
      .catch((e) => reply({ error: `The original tab is not available (${e.message}).` }));
    return true;
  }
  return false;
});
