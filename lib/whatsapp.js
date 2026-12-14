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
  const req = window.require;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { ok: false, favourite: false, sent: false, animated: false };
  let stage = 'prepare';
  try {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/webp' });
    const buffer = await blob.arrayBuffer();

    // WhatsApp's own check for outside stickers: valid WebP, frames >= 8 ms, <= 10 s in total.
    stage = 'validate';
    req('WAWebExternalStickerUtils').validateExternalStickerWebP(buffer);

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
    const same = (a, b) => !!a && !!b && a._serialized === b._serialized;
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
    const text = String(e?.message || e);
    const code = /Unsupported external sticker animation/.test(text)
      ? 'bad-timing'
      : /Invalid external sticker/.test(text)
        ? 'bad-file'
        : stage === 'upload'
          ? 'upload'
          : 'changed';
    return { ...out, code, detail: `${stage}: ${text}`.slice(0, 200) };
  }
}

// ---- runs in the extension page -------------------------------------------

const MESSAGES = {
  'bad-size': 'WhatsApp only takes square stickers up to 512 px.',
  'bad-timing': 'WhatsApp refused the timing. Stickers must be 10 seconds or shorter.',
  'bad-file': 'WhatsApp did not accept this file as a sticker.',
  upload: 'The upload to WhatsApp failed. Check the connection and try again.',
  nothing: 'WhatsApp did not take the sticker. Try again.',
  changed: 'WhatsApp Web has changed and this needs an update. Download the file instead.',
};

export async function sendStickerToWhatsApp(blob, onStatus = () => {}) {
  if (typeof chrome === 'undefined' || !chrome.scripting || !chrome.tabs) {
    throw new WhatsAppError('extension-only', 'Sending to WhatsApp works from the installed extension.');
  }
  onStatus('Looking for WhatsApp Web');
  let [tab] = await chrome.tabs.query({ url: WA_MATCH });
  let opened = false;
  if (!tab) {
    // In the background: the tab you are on stays in front.
    tab = await chrome.tabs.create({ url: WA_URL, active: false });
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
  const [run] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    func: installSticker,
    args: [data],
  });
  const result = run?.result;
  if (!result?.ok) {
    const error = new WhatsAppError(result?.code || 'changed', MESSAGES[result?.code] || MESSAGES.changed, tab.id);
    error.detail = result?.detail || '';
    throw error;
  }
  return result;
}

export async function showWhatsAppTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
}
