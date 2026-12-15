// Puts a finished sticker straight into WhatsApp, through the WhatsApp Web tab
// of this browser: it is uploaded untouched (so it stays animated), added to the
// sticker favourites, which sync to the phone, and sent to the user's own
// "message yourself" chat. No other chat is ever touched.
//
// This relies on WhatsApp Web's internal code, which is not a public interface.
// If WhatsApp changes it, sending fails with a clear message and nothing is sent.

const WA_MATCH = 'https://web.whatsapp.com/*';
const WA_URL = 'https://web.whatsapp.com/';

export class WhatsAppError extends Error {
  constructor(code, message, tabId = null) {
    super(message);
    this.code = code;
    this.tabId = tabId;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ---- runs inside the WhatsApp Web page ------------------------------------

function pageState() {
  try {
    if (typeof window.require !== 'function') return 'loading';
    if (window.require('WAWebUserPrefsMeUser').getMaybeMePnUser()) return 'ready';
  } catch {
    /* modules not defined yet */
  }
  return document.querySelector('canvas') ? 'needs-link' : 'loading';
}

async function installSticker(data) {
  // WhatsApp Web loads parts of itself only when they are first needed, and asking
  // for a part that is not there yet gives nothing back instead of an error.
  const req = (name) => {
    const module = window.require(name);
    if (!module) throw new Error(`missing ${name}`);
    return module;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { ok: false, favourite: false, sent: false, animated: false };
  let stage = 'prepare';
  try {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/webp' });
    const buffer = await blob.arrayBuffer();

    stage = 'register';
    const filehash = await req('WAMediaCalculateFilehash').calculateFilehash(buffer);
    const { MediaObject } = req('WAWebMediaObject');
    const meta = await req('WAWebStickerUtils').parseStickerMetadata(blob, new MediaObject());
    if (!(meta.fullWidth > 0) || meta.fullWidth !== meta.fullHeight || meta.fullWidth > 512) {
      return { ...out, code: 'bad-size' };
    }
    out.animated = !!meta.isAnimated;
    const { StickerModel } = req('WAWebStickerModel');
    const draft = new StickerModel({
      id: filehash,
      mimetype: 'image/webp',
      width: meta.fullWidth,
      height: meta.fullHeight,
      filehash,
      size: blob.size,
      mediaKeyTimestamp: 0,
    });
    const media = draft.mediaObject;
    if (!media) return { ...out, code: 'changed', detail: 'no media object' };
    req('WAWebMediaInMemoryBlobCache').InMemoryMediaBlobCache.put(filehash, blob);
    media.consolidate({
      fullWidth: meta.fullWidth,
      fullHeight: meta.fullHeight,
      animationDuration: meta.animationDuration,
      firstFrameLength: meta.firstFrameLength,
      singleLoopDuration: meta.singleLoopDuration,
      isAnimated: meta.isAnimated,
      isAvatar: false,
      isAiSticker: false,
      isFromStickerMaker: false,
      size: blob.size,
      downloadStage: req('WAWebMediaTypes').DownloadStage.RESOLVED,
      isFirstParty: false,
    });
    await media.resolveWhenConsolidated();

    // Upload the file exactly as it is. WhatsApp's sticker editor would flatten it to a still.
    stage = 'upload';
    const Upload = req('WAWebMediaMmsV4Upload');
    const up = await Upload.uploadMedia({
      mimetype: 'image/webp',
      mediaObject: media,
      mediaType: 'sticker',
      forwardedFromWeb: false,
      uploadOrigin: req('WAWebWamEnumUploadOriginType').UPLOAD_ORIGIN_TYPE.STICKER_WEB,
      fileOrigin: null,
      isViewOnce: false,
    });
    if (up?.kind !== Upload.UploadMediaResultKind.SUCCESS || !up.mediaEntry) return { ...out, code: 'upload' };
    const entry = up.mediaEntry;
    draft.set({
      directPath: entry.directPath,
      encFilehash: entry.encFilehash,
      mediaKey: entry.mediaKey,
      mediaKeyTimestamp: entry.mediaKeyTimestamp,
    });
    const sticker = new StickerModel(draft.toDbData());

    stage = 'favourite';
    const Fav = req('WAWebFavoriteStickerAction');
    if (!Fav.isStickerFilehashFavorited(filehash)) Fav.addStickerToFavorites(sticker);
    for (let i = 0; i < 12 && !Fav.isStickerFilehashFavorited(filehash); i++) await sleep(500);
    out.favourite = !!Fav.isStickerFilehashFavorited(filehash);

    // Only ever the user's own chat: found from their own id and checked again before sending.
    stage = 'send';
    const Me = req('WAWebUserPrefsMeUser');
    const pn = Me.getMaybeMePnUser();
    const lid = Me.getMaybeMeLidUser();
    // Fails closed: if WhatsApp ever drops this field, no chat counts as the user's own.
    const same = (a, b) => typeof a?._serialized === 'string' && a._serialized === b?._serialized;
    const found = await req('WAWebFindChatAction').findOrCreateLatestChat(pn);
    const chat = found?.chat;
    if (chat && (same(chat.id, pn) || same(chat.id, lid))) {
      const res = await req('WAWebSendStickerAction').sendStickerToChat(chat, sticker, {});
      out.sent = String(res?.messageSendResult) === 'OK';
    }
    out.ok = out.favourite || out.sent;
    if (!out.ok) out.code = 'nothing';
    return out;
  } catch (e) {
    if (out.favourite) return { ...out, ok: true }; // already in the favourites; only the message to yourself failed
    return { ...out, code: stage === 'upload' ? 'upload' : 'changed', detail: `${stage}: ${String(e?.message || e)}`.slice(0, 200) };
  }
}

// ---- runs in the extension page -------------------------------------------

/**
 * WhatsApp's rules for a sticker that was not made in WhatsApp: a sound WebP under
 * 500 KB, frames of at least 8 ms, at most 10 s in total. Returns an error code or null.
 */
export function checkSticker(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length < 20 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP' || view.getUint32(4, true) + 8 !== bytes.length) return 'bad-file';
  if (bytes.length > 500 * 1024) return 'too-big';
  let total = 0;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === 'ANMF') {
      const duration = bytes[at + 20] | (bytes[at + 21] << 8) | (bytes[at + 22] << 16);
      total += duration;
      if (duration < 8 || total > 10000) return 'bad-timing';
    }
    at += 8 + size + (size & 1);
  }
  return null;
}

const MESSAGES = {
  'too-big': 'WhatsApp stickers must be under 500 KB.',
  'bad-size': 'WhatsApp only takes square stickers up to 512 px.',
  'bad-timing': 'WhatsApp needs stickers of 10 seconds or less, with no frame shorter than 8 ms.',
  'bad-file': 'WhatsApp did not accept this file as a sticker.',
  upload: 'The upload to WhatsApp failed. Check the connection and try again.',
  nothing: 'WhatsApp did not take the sticker. Try again.',
  changed: 'WhatsApp Web has changed and this needs an update. Download the file instead.',
};

// `where` exists for the tests, which point this at a stand-in page instead of WhatsApp.
export async function sendStickerToWhatsApp(blob, onStatus = () => {}, where = { match: WA_MATCH, url: WA_URL, timeoutMs: 90000 }) {
  if (typeof chrome === 'undefined' || !chrome.scripting || !chrome.tabs) {
    throw new WhatsAppError('extension-only', 'Sending to WhatsApp works from the installed extension.');
  }
  const problem = checkSticker(new Uint8Array(await blob.arrayBuffer()));
  if (problem) throw new WhatsAppError(problem, MESSAGES[problem]);
  onStatus('Looking for WhatsApp Web');
  let [tab] = await chrome.tabs.query({ url: where.match });
  let opened = false;
  if (!tab) {
    // In the background: the tab you are on stays in front.
    tab = await chrome.tabs.create({ url: where.url, active: false });
    opened = true;
  } else if (tab.discarded) {
    await chrome.tabs.reload(tab.id);
    opened = true;
  }

  const started = Date.now();
  const limit = opened ? 70000 : 25000;
  let state = 'loading';
  while (Date.now() - started < limit) {
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: pageState });
      state = res?.result || 'loading';
    } catch {
      state = 'loading';
    }
    if (state === 'ready') break;
    if (state === 'needs-link' && Date.now() - started > 6000) break;
    if (opened) onStatus('Opening WhatsApp Web');
    await sleep(1000);
  }
  if (state === 'needs-link') {
    throw new WhatsAppError('needs-link', 'WhatsApp Web is not linked yet. Open its tab and scan the code with your phone, once.', tab.id);
  }
  if (state !== 'ready') {
    throw new WhatsAppError('not-ready', 'WhatsApp Web did not finish loading. Open its tab once and try again.', tab.id);
  }

  onStatus('Sending to WhatsApp');
  const data = await toBase64(blob);
  // WhatsApp's own steps can wait forever (an upload while offline). Do not let that
  // hold up every other export queued behind this one.
  let timer;
  const gaveUp = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new WhatsAppError('timeout', 'WhatsApp is not answering. The sticker may still arrive; check before sending again.', tab.id)), where.timeoutMs ?? 90000);
  });
  const sending = chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: installSticker, args: [data] });
  const [run] = await Promise.race([sending, gaveUp]).finally(() => clearTimeout(timer));
  const result = run?.result;
  if (!result?.ok) {
    const error = new WhatsAppError(result?.code || 'changed', MESSAGES[result?.code] || MESSAGES.changed, tab.id);
    error.detail = result?.detail || ''; // which step failed, shown small under the message
    throw error;
  }
  return result;
}

export async function showWhatsAppTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
}
