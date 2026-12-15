// Runs in every page. Finds media under the cursor (even beneath overlays),
// lists all media on the page for the popup, and provides a click-to-pick mode.

(() => {
  // A newer copy injected by the popup replaces an older one that the page already had.
  // A copy left behind by an extension that has since been reloaded is dead: replace it too.
  const VERSION = 3;
  if (window.__stickerGrabber?.version >= VERSION && window.__stickerGrabber.alive?.()) return;
  try {
    window.__stickerGrabber?.stopPicker?.();
  } catch {
    /* older copy: nothing to stop */
  }

  const ANIM_HINT = /\.(gif|apng|gifv|mp4|webm|mov)(\?|#|$)|animated|giphy|tenor/i;
  const MEDIA_LINK = /\.(gif|webp|apng|mp4|webm)(\?|#|$)/i;

  const abs = (u) => {
    try {
      return new URL(u, document.baseURI).href;
    } catch {
      return null;
    }
  };

  // While pick mode follows the mouse, the same elements are asked again and again.
  // Remember their background images for a moment instead of recomputing styles.
  let styleCache = null;

  function backgroundUrls(el, pseudo) {
    const key = pseudo || 'self';
    const cached = styleCache?.get(el);
    if (cached && key in cached) return cached[key];
    let value;
    try {
      value = getComputedStyle(el, pseudo).backgroundImage;
    } catch {
      return [];
    }
    const out = [];
    if (value && value !== 'none') {
      const re = /url\((["']?)(.*?)\1\)/g;
      let m;
      while ((m = re.exec(value))) out.push(m[2]);
    }
    if (styleCache) styleCache.set(el, { ...(cached || {}), [key]: out });
    return out;
  }

  function describe(url, kind, w, h, el) {
    const full = abs(url);
    if (!full || /^(about|javascript):/i.test(full)) return null;
    const rect = el?.getBoundingClientRect?.();
    return {
      url: full,
      kind,
      w: Math.round(w || 0),
      h: Math.round(h || 0),
      shownW: Math.round(rect?.width || 0),
      shownH: Math.round(rect?.height || 0),
      animated: kind === 'video' || ANIM_HINT.test(full),
    };
  }

  function candidatesFor(el, withStyles = true) {
    const out = [];
    const add = (c) => c && out.push(c);
    const tag = el.tagName?.toLowerCase();
    if (tag === 'img') {
      // No address yet (lazy loading): an empty one would resolve to the page itself.
      const src = el.currentSrc || el.getAttribute('src');
      if (src) add(describe(src, 'image', el.naturalWidth, el.naturalHeight, el));
    } else if (tag === 'video') {
      const src = el.currentSrc || el.src || el.querySelector('source[src]')?.src;
      if (src) add(describe(src, 'video', el.videoWidth, el.videoHeight, el));
    } else if (tag === 'image') {
      const href = el.href?.baseVal || el.getAttribute('href') || el.getAttribute('xlink:href');
      if (href) add(describe(href, 'image', 0, 0, el));
    }
    if (withStyles) {
      for (const pseudo of [null, '::before', '::after']) {
        for (const url of backgroundUrls(el, pseudo)) add(describe(url, 'image', 0, 0, el));
      }
    }
    return out;
  }

  // Everything under a point, deepest first, looking inside shadow roots too.
  // A shadow root's own answer includes its host and the host's ancestors, so
  // each root is visited once; without that this never ends on sites built from
  // web components (Reddit, for one).
  function elementsAt(x, y) {
    const seen = new Set();
    const roots = new Set();
    const out = [];
    const visit = (root) => {
      if (roots.has(root) || roots.size >= 80) return;
      roots.add(root);
      let list;
      try {
        list = root.elementsFromPoint(x, y);
      } catch {
        return;
      }
      for (const el of list) {
        if (seen.has(el) || el.dataset?.stickerGrabber) continue;
        if (el.shadowRoot) visit(el.shadowRoot);
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
    };
    visit(document);
    return out;
  }

  function findAt(x, y) {
    const found = [];
    const seen = new Set();
    for (const el of elementsAt(x, y)) {
      for (const c of candidatesFor(el)) {
        if (seen.has(c.url)) continue;
        seen.add(c.url);
        c.rect = el.getBoundingClientRect();
        found.push(c);
      }
    }
    return found;
  }

  function* allElements(root, budget) {
    for (const el of root.querySelectorAll('*')) {
      if (budget.left-- <= 0) return;
      yield el;
      if (el.shadowRoot) yield* allElements(el.shadowRoot, budget);
    }
  }

  function scan() {
    const items = new Map();
    const add = (c) => {
      if (!c || items.has(c.url)) return;
      const big = Math.max(c.w, c.h, c.shownW, c.shownH);
      if (c.kind === 'image' && big > 0 && big < 24) return; // spacers, tracking pixels
      items.set(c.url, c);
    };
    // Every element is checked for an image or video of its own; that is cheap.
    // Asking for computed styles (CSS backgrounds) is not, so only the first
    // 6000 elements get that.
    let styled = 0;
    for (const el of allElements(document, { left: 200000 })) {
      for (const c of candidatesFor(el, styled++ < 6000)) add(c);
      const tag = el.tagName?.toLowerCase();
      if (tag === 'source' && el.src && el.parentElement?.tagName === 'VIDEO') {
        add(describe(el.src, 'video', 0, 0, el.parentElement));
      }
      if (tag === 'a' && el.href && MEDIA_LINK.test(el.href)) {
        add(describe(el.href, /\.(mp4|webm)(\?|#|$)/i.test(el.href) ? 'video' : 'image', 0, 0, el));
      }
    }
    return [...items.values()];
  }

  // ---- click-to-pick mode -------------------------------------------------
  let picker = null;

  function stopPicker() {
    if (!picker) return;
    picker.abort.abort();
    cancelAnimationFrame(picker.frame);
    picker.box.remove();
    picker.tip.remove();
    picker = null;
    styleCache = null;
  }

  function startPicker() {
    stopPicker();
    const box = document.createElement('div');
    box.dataset.stickerGrabber = '1';
    box.style.cssText =
      'position:fixed;z-index:2147483646;pointer-events:none;border:2px dashed #5fae6e;border-radius:14px;' +
      'box-shadow:0 0 0 100vmax rgba(27,27,26,.45);display:none;box-sizing:border-box;';
    const tip = document.createElement('div');
    if (window !== window.top) tip.hidden = true; // one hint per page, not one per embedded frame
    tip.dataset.stickerGrabber = '1';
    tip.textContent = 'Click a GIF, sticker or video. Esc cancels.';
    tip.style.cssText =
      'position:fixed;z-index:2147483647;top:12px;left:50%;transform:translateX(-50%);pointer-events:none;' +
      'background:#f4f3ef;color:#1d1d1b;border:1px solid #d3d1ca;box-shadow:0 1px 2px rgba(40,38,30,.05),0 6px 18px rgba(40,38,30,.05);' +
      'font:500 14px/1.2 Archivo,system-ui,-apple-system,"Segoe UI",sans-serif;padding:11px 16px;border-radius:999px;';
    document.documentElement.append(box, tip);
    const abort = new AbortController();
    const opts = { capture: true, signal: abort.signal };
    let current = null;
    let pointer = null;
    styleCache = new WeakMap();
    const state = { box, tip, abort, frame: 0 };

    // At most one lookup per frame, however fast the mouse moves.
    const highlight = () => {
      state.frame = 0;
      if (!pointer) return;
      try {
        current = findAt(pointer.x, pointer.y)[0] || null;
      } catch {
        current = null;
      }
      if (!current) {
        box.style.display = 'none';
        return;
      }
      const r = current.rect;
      box.style.display = 'block';
      box.style.left = `${r.left}px`;
      box.style.top = `${r.top}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;
    };
    addEventListener(
      'mousemove',
      (e) => {
        pointer = { x: e.clientX, y: e.clientY };
        if (!state.frame) state.frame = requestAnimationFrame(highlight);
      },
      opts,
    );
    // Pages change under the cursor while scrolling; drop remembered styles.
    addEventListener('scroll', () => (styleCache = new WeakMap()), { ...opts, passive: true });
    const swallow = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) addEventListener(type, swallow, opts);
    addEventListener(
      'click',
      (e) => {
        swallow(e);
        const chosen = findAt(e.clientX, e.clientY)[0] || current;
        stopPicker();
        // Either message also makes the background end pick mode in the page's other frames.
        if (chosen) {
          const { rect, ...candidate } = chosen;
          chrome.runtime.sendMessage({ type: 'sg-open-editor', candidate });
        } else {
          chrome.runtime.sendMessage({ type: 'sg-stop-picker' });
        }
      },
      opts,
    );
    addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return;
        swallow(e);
        stopPicker();
        chrome.runtime.sendMessage({ type: 'sg-stop-picker' });
      },
      opts,
    );
    picker = state;
  }

  // ---- wiring -------------------------------------------------------------
  let lastTarget = [];
  addEventListener(
    'contextmenu',
    (e) => {
      try {
        lastTarget = findAt(e.clientX, e.clientY).map(({ rect, ...c }) => c);
      } catch {
        lastTarget = [];
      }
    },
    true,
  );

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type === 'sg-last-target') reply({ candidates: lastTarget });
    return false;
  });

  window.__stickerGrabber = { version: VERSION, alive: () => !!chrome.runtime?.id, scan, startPicker, stopPicker, findAt };
})();
