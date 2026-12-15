// Tests that drive the editor, the popup and the WhatsApp hand-over like a person
// would: real mouse and key events, then looking at pixels and layout.

import fs from 'node:fs';
import path from 'node:path';

export default function uiSuites({ browser, id, base, check, assert, sleep, args, Page, OUT }) {
  const ext = `chrome-extension://${id}`;

  const rect = (page, selector) =>
    page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
  const clickOn = async (page, selector) => {
    const [x, y, w, h] = await rect(page, selector);
    await page.click(x + w / 2, y + h / 2);
  };
  const drag = async (page, selector, from, to, modifiers = 0) => {
    const [x, y, w, h] = await rect(page, selector);
    const a = [x + w * from[0], y + h * from[1]];
    const b = [x + w * to[0], y + h * to[1]];
    await page.mouse('mouseMoved', ...a);
    await page.mouse('mousePressed', ...a, { modifiers });
    for (let i = 1; i <= 6; i++) await page.mouse('mouseMoved', a[0] + ((b[0] - a[0]) * i) / 6, a[1] + ((b[1] - a[1]) * i) / 6, { button: 'left', buttons: 1, modifiers });
    await page.mouse('mouseReleased', ...b, { modifiers });
  };
  const stickerPixel = (page, x, y) => page.eval(`[...document.getElementById('sticker').getContext('2d').getImageData(${x}, ${y}, 1, 1).data]`);
  const openEditor = async (fixture) => {
    const page = await browser.open(`${ext}/editor.html?src=test/fixtures/${fixture}`);
    await page.waitFor('!!window.__editor?.state.src || !document.getElementById("banner").hidden', 20000);
    await page.eval(`__editor.state.playing = false`);
    return page;
  };
  const crop = (page) => page.eval(`JSON.stringify(__editor.state.settings.crop)`).then((s) => JSON.parse(s));

  async function editor() {
    console.log('Editor');
    const page = await openEditor('quad.gif');
    await page.size(1280, 900);

    await check('editor', 'opens a picture: title, facts, three main targets and six folded away', async () => {
      assert((await page.eval('document.title')).startsWith('quad'), 'tab title');
      const repo = await page.eval(`(() => { const a = document.getElementById('repoLink'); return [a.href, a.target, a.rel, a.getAttribute('aria-label')].join(' | '); })()`);
      assert(repo === 'https://github.com/NadavM-Eng/sticker-grabber | _blank | noopener | Sticker Grabber on GitHub', `repo link: ${repo}`);
      const info = await page.eval(`document.getElementById('srcInfo').textContent`);
      assert(/200×120/.test(info) && /12 frames/.test(info) && /GIF/.test(info), `facts line: ${info}`);
      const main = await page.eval(`[...document.querySelectorAll('#cards .tile')].map(t => t.dataset.preset).join()`);
      const more = await page.eval(`document.querySelectorAll('#cardsMore .tile').length`);
      assert(main === 'whatsapp,telegram,gif' && more === 6, `tiles: ${main} + ${more}`);
      assert((await page.eval(`document.getElementById('moreBox').open`)) === false, 'extra formats should start folded');
    });

    await check('editor', 'sticker preview shows the real shape: keep all, fill square, margin, fill colour', async () => {
      let corner = await stickerPixel(page, 4, 4);
      const centre = await stickerPixel(page, 128, 200);
      assert(corner[3] === 0, `keep all: corner should be empty, alpha ${corner[3]}`);
      assert(centre[3] === 255 && centre[0] > 180 && centre[2] < 90, `keep all: red expected, got ${centre}`);
      await clickOn(page, '#fit [data-value="cover"]');
      corner = await stickerPixel(page, 4, 4);
      assert(corner[3] === 255 && corner[0] > 180, `fill square: corner should be red, got ${corner}`);
      await clickOn(page, '#fit [data-value="contain"]');
      await page.eval(`(() => { const m = document.getElementById('margin'); m.value = 32; m.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      assert((await stickerPixel(page, 16, 256))[3] === 0 && (await stickerPixel(page, 48, 220))[3] === 255, 'margin not applied in the preview');
      await page.eval(`(() => { const m = document.getElementById('margin'); m.value = 0; m.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await clickOn(page, '#bgOn');
      corner = await stickerPixel(page, 4, 4);
      assert(corner[3] === 255 && corner[0] > 240 && corner[1] > 240, `fill colour: corner ${corner}`);
      await clickOn(page, '#bgOn');
    });

    await check('editor', 'crop with the mouse: draw, move, square with Shift, reset', async () => {
      await drag(page, '#view', [0.1, 0.1], [0.45, 0.45]);
      let c = await crop(page);
      assert(c && Math.abs(c.x - 20) < 4 && Math.abs(c.y - 12) < 4 && Math.abs(c.w - 70) < 5 && Math.abs(c.h - 42) < 5, `drawn crop ${JSON.stringify(c)}`);
      assert(/70×42|7\d×4\d/.test(await page.eval(`document.getElementById('chipSize').textContent`)), 'size chip did not follow the crop');
      // The preview must now show only red (the crop is inside the red quadrant).
      const p = await stickerPixel(page, 256, 256);
      assert(p[0] > 180 && p[1] < 90 && p[2] < 90, `preview after crop: ${p}`);
      await drag(page, '#view', [0.25, 0.25], [0.55, 0.45]);
      const moved = await crop(page);
      assert(Math.abs(moved.w - c.w) < 0.01 && Math.abs(moved.h - c.h) < 0.01 && moved.x > c.x + 40 && moved.y > c.y + 15, `moved crop ${JSON.stringify(moved)}`);
      await drag(page, '#view', [0.05, 0.6], [0.3, 0.95], 8);
      c = await crop(page);
      assert(Math.abs(c.w - c.h) < 0.01 && c.w > 20, `Shift should give a square, got ${c.w.toFixed(1)}×${c.h.toFixed(1)}`);
      // A plain click inside the crop changes nothing and must not mark exports as out of date.
      await page.eval(`document.querySelector('[data-preset="gif"]').classList.remove('stale'); __editor.state.results.set('probe', {})`);
      const [vx, vy, vw, vh] = await rect(page, '#view');
      const scale = vw / 200;
      await page.click(vx + (c.x + c.w / 2) * scale, vy + (c.y + c.h / 2) * scale);
      const after = await crop(page);
      assert(after.x === c.x && after.y === c.y, 'a click moved the crop');
      assert((await page.eval(`document.getElementById('view').style.cursor`)) === 'move', 'cursor over the crop should say move');
      await page.eval(`__editor.state.results.delete('probe')`);
      await clickOn(page, '#resetCrop');
      assert((await crop(page)) === null, 'reset did not clear the crop');
      const [rx, ry, rw, rh] = await rect(page, '#view');
      await page.mouse('mouseMoved', rx + rw / 2, ry + rh / 2);
      assert((await page.eval(`document.getElementById('view').style.cursor`)) === '', 'cursor still says move after the crop is gone');
    });

    await check('editor', 'keyboard: Space, arrows, [ and ]', async () => {
      await page.eval(`document.activeElement?.blur(); __editor.state.frame = 0`);
      const playing = () => page.eval('__editor.state.playing');
      await page.key(' ', 'Space');
      assert((await playing()) === true, 'Space should play');
      await page.key(' ', 'Space');
      assert((await playing()) === false, 'Space should pause');
      await page.eval('__editor.state.frame = 3');
      await page.key('ArrowRight');
      await page.key('ArrowRight');
      assert((await page.eval('__editor.state.frame')) === 5, 'arrow right');
      await page.key('[', 'BracketLeft');
      await page.key('ArrowRight');
      await page.key('ArrowRight');
      await page.key('ArrowRight');
      await page.key(']', 'BracketRight');
      const trim = await page.eval('[__editor.state.settings.trimStart, __editor.state.settings.trimEnd].join()');
      assert(trim === '5,8', `trim ${trim}`);
      await page.key('ArrowRight');
      assert((await page.eval('__editor.state.frame')) === 8, 'arrows must stay inside the trim');
      // Right after clicking a button the shortcuts must still work (the button keeps the focus).
      await clickOn(page, '#fit [data-value="contain"]');
      await page.key('ArrowLeft');
      assert((await page.eval('__editor.state.frame')) === 7, 'arrow keys are dead after clicking a button');
      await page.key('ArrowRight');
      // A focused slider keeps its own arrow keys.
      await page.eval(`document.getElementById('margin').focus()`);
      await page.key('ArrowLeft');
      assert((await page.eval('__editor.state.frame')) === 8, 'arrow moved the frame while a slider had focus');
      await page.eval(`document.activeElement.blur(); __editor.state.settings.trimStart = 0; __editor.state.settings.trimEnd = 11;`);
    });

    await check('editor', 'export a tile: numbers, limit bar, download button, then a change marks it stale', async () => {
      await clickOn(page, '[data-preset="telegram"] .tile-head button');
      await page.waitFor(`!!document.querySelector('[data-preset="telegram"] .big')`, 30000);
      const text = await page.eval(`(() => { const t = document.querySelector('[data-preset="telegram"]'); return [t.querySelector('.big').textContent, t.querySelector('.nums .meta').textContent, t.querySelector('.verdict').textContent, t.querySelector('.btn-row button').textContent, !!t.querySelector('.thumb video'), t.querySelector('.track span').style.getPropertyValue('--w')].join(' | '); })()`);
      assert(/KB/.test(text) && /512×308/.test(text) && /under the 256 KB limit/.test(text) && /Download \.webm/.test(text) && /true/.test(text), text);
      await clickOn(page, '#fit [data-value="cover"]');
      const stale = await page.eval(`(() => { const t = document.querySelector('[data-preset="telegram"]'); return t.classList.contains('stale') && getComputedStyle(t.querySelector('.stale-note')).display !== 'none'; })()`);
      assert(stale, 'no "settings changed" note');
      await clickOn(page, '#fit [data-value="contain"]');
    });

    await check('editor', 'Export all as ZIP saves one file holding all nine formats', async () => {
      await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT, eventsEnabled: false });
      await clickOn(page, '#exportAll');
      let file;
      for (let i = 0; i < 240 && !file; i++) {
        await sleep(500);
        file = fs.readdirSync(OUT).find((f) => f.endsWith('-stickers.zip'));
      }
      assert(file, 'no zip was saved');
      await sleep(500);
      const b = fs.readFileSync(path.join(OUT, file));
      assert(b.readUInt32LE(b.length - 22) === 0x06054b50 && b.readUInt16LE(b.length - 12) === 9, `zip holds ${b.readUInt16LE(b.length - 12)} files`);
    });

    await check('editor', 'theme switch flips the colours and is remembered', async () => {
      const bg = () => page.eval('getComputedStyle(document.body).backgroundColor');
      const before = await bg();
      await clickOn(page, '#themeBtn');
      const after = await bg();
      assert(before !== after, 'colours did not change');
      const saved = await page.eval(`localStorage.getItem('sg-theme')`);
      await page.send('Page.reload');
      await page.waitFor('!!window.__editor?.state.src', 20000);
      assert((await bg()) === after && (await page.eval('document.documentElement.dataset.theme')) === saved, 'theme was not kept');
      await page.eval(`localStorage.removeItem('sg-theme'); delete document.documentElement.dataset.theme`);
    });

    await check('editor', 'every control has a name a screen reader can say', async () => {
      const unnamed = await page.eval(`[...document.querySelectorAll('button, input:not([type=file]), select, summary, canvas')].filter((e) => !(e.textContent.trim() || e.getAttribute('aria-label') || e.title || (e.id && document.querySelector('label[for="' + e.id + '"]')))).map((e) => e.id || e.className || e.tagName).join()`);
      assert(unnamed === '', `unnamed: ${unnamed}`);
    });
    await page.close();

    await check('editor', 'a setting changed while an export runs leaves that result marked out of date', async () => {
      const busy = await openEditor('photo.webp');
      await busy.eval(`document.querySelector('[data-preset="whatsapp"]'); document.querySelector('[data-preset="gif"] .tile-head button').click()`);
      await busy.eval(`(() => { const m = document.getElementById('margin'); m.value = 16; m.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await busy.waitFor(`!!document.querySelector('[data-preset="gif"] .big')`, 60000);
      assert((await busy.eval(`document.querySelector('[data-preset="gif"]').classList.contains('stale')`)) === true, 'the result looks current although the margin changed');
      await busy.close();
    });

    await check('editor', 'opening another file while exports run does not put the old file’s result on the new one', async () => {
      const busy = await openEditor('photo.webp');
      await busy.eval(`document.querySelector('[data-preset="gif"] .tile-head button').click(); document.querySelector('[data-preset="telegram"] .tile-head button').click()`);
      await busy.eval(`fetch('test/fixtures/still.png').then((r) => r.blob()).then((b) => __editor.loadBlob(b, 'second'))`);
      await busy.waitFor(`__editor.state.src.name === 'second'`, 15000);
      await sleep(4000);
      const leaked = await busy.eval(`document.querySelectorAll('.tile .big, .tile .msg').length`);
      assert(leaked === 0, `${leaked} results or messages from the first file showed up`);
      assert((await busy.eval(`document.getElementById('exportAll').disabled`)) === false, 'the export queue is stuck');
      await busy.close();
    });

    await check('editor', 'an order to send to WhatsApp is used once: reloading the tab does not send again', async () => {
      const helper = await browser.open(`${ext}/test/suite.html?only=__none__`);
      await helper.eval(`chrome.storage.session.set({ 'job:once': { url: '${ext}/test/fixtures/quad.gif', tabId: null, frameId: 0, auto: 'whatsapp' } })`);
      const tab = await browser.open(`${ext}/editor.html#job=once`);
      await tab.waitFor('!!window.__editor?.state.src', 20000);
      const after = JSON.parse(await helper.eval(`chrome.storage.session.get('job:once').then((o) => JSON.stringify(o['job:once']))`));
      assert(after.auto === null && after.url.endsWith('quad.gif'), `stored job: ${JSON.stringify(after)}`);
      await tab.close();
      await helper.close();
    });

    await check('editor', 'as a plain website: opens, exports for WhatsApp, and does not offer what only the extension can do', async () => {
      const home = await browser.open(`${base}/index.html`);
      await home.waitFor(`location.pathname.endsWith('/editor.html') && !!window.__editor`, 15000);
      assert(/Everything stays on this device/.test(await home.eval(`document.getElementById('emptyHint').textContent`)), 'website hint');
      await home.close();
      const web = await browser.open(`${base}/editor.html?src=test/fixtures/quad.gif`);
      await web.waitFor('!!window.__editor?.state.src', 20000);
      await web.size(375, 800);
      const label = await web.eval(`document.querySelector('[data-preset="whatsapp"] .tile-head button').textContent`);
      assert(label === 'Export', `WhatsApp button says "${label}"`);
      assert(/sticker-maker app/.test(await web.eval(`document.querySelector('[data-preset="whatsapp"] details').textContent`)), 'how-to for the phone');
      await web.eval(`document.querySelector('[data-preset="whatsapp"] .tile-head button').click()`);
      await web.waitFor(`!!document.querySelector('[data-preset="whatsapp"] .big')`, 30000);
      const done = await web.eval(`(() => { const t = document.querySelector('[data-preset="whatsapp"]'); return t.querySelector('.verdict').textContent + ' | ' + t.querySelector('.btn-row button').textContent + ' | ' + !!t.querySelector('.wa-note'); })()`);
      assert(/under the 500 KB limit/.test(done) && /Download \.webp/.test(done) && /false$/.test(done), done);
      // Touch: a finger drag on the picture crops, like the mouse does.
      const [x, y, w, h] = await rect(web, '#view');
      const touch = (type, px, py) => web.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: px, y: py }] });
      await touch('touchStart', x + w * 0.2, y + h * 0.2);
      await touch('touchMove', x + w * 0.5, y + h * 0.5);
      await touch('touchMove', x + w * 0.8, y + h * 0.8);
      await touch('touchEnd');
      const c = await crop(web);
      assert(c && c.w > 80 && c.h > 40, `finger crop: ${JSON.stringify(c)}`);
      await web.shot('website-375');
      await web.close();
    });

    await check('editor', 'a still image hides the timing controls and refuses video with a reason', async () => {
      const still = await openEditor('still.png');
      const facts = await still.eval(`[document.getElementById('transport').hidden, document.getElementById('timeBox').hidden, document.querySelector('[data-preset="webm"] .tile-head button').disabled, document.querySelector('[data-preset="webm"] .tile-head .meta').textContent].join()`);
      assert(facts === 'true,true,true,Needs an animation', facts);
      await still.close();
    });

    await check('editor', 'a web page instead of a picture gives a plain explanation', async () => {
      const bad = await openEditor('page.png');
      const text = await bad.eval(`document.getElementById('banner').hidden ? '' : document.getElementById('banner').textContent`);
      assert(/web page/i.test(text), `banner: "${text}"`);
      await bad.close();
    });

    await check('editor', 'dropping a file and pasting an address both load it', async () => {
      const empty = await browser.open(`${ext}/editor.html`);
      await empty.waitFor('!!window.__editor', 10000);
      await empty.eval(`(async () => { const blob = await (await fetch('test/fixtures/alpha.gif')).blob(); const dt = new DataTransfer(); dt.items.add(new File([blob], 'my sticker.gif', { type: 'image/gif' })); dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
      await empty.waitFor(`window.__editor.state.src?.width === 160`, 15000);
      assert((await empty.eval('__editor.state.src.name')) === 'my-sticker', 'file name was not cleaned');
      await empty.eval(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', '${ext}/test/fixtures/still.png'.replace('chrome-extension', 'chrome-extension')); const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }); dispatchEvent(e); })()`);
      // Only http(s) addresses are accepted from the clipboard; an extension address must be ignored.
      await sleep(600);
      assert((await empty.eval('__editor.state.src.width')) === 160, 'a non-web address was loaded from the clipboard');
      await empty.eval(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', '${base}/test/fixtures/still.png'); dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true })); })()`);
      await empty.waitFor(`window.__editor.state.src?.width === 300`, 15000);
      await empty.close();
    });
  }

  async function layout() {
    console.log('Layout and colours');
    const page = await openEditor('photo.webp');
    await page.eval(`document.querySelector('[data-preset="telegram"] .tile-head button').click(); document.querySelector('[data-preset="gif"] .tile-head button').click()`);
    await page.waitFor(`!!document.querySelector('[data-preset="gif"] .big')`, 60000);
    await page.eval(`document.getElementById('moreBox').open = true`);
    for (const scheme of ['light', 'dark']) {
      await page.scheme(scheme);
      for (const [width, height] of [[1280, 900], [768, 1000], [375, 800]]) {
        await check('layout', `${width} px wide, ${scheme}: nothing sticks out sideways, nothing overlaps`, async () => {
          await page.size(width, height);
          await sleep(250);
          const report = JSON.parse(await page.eval(`(() => {
            const vw = document.documentElement.clientWidth;
            const wide = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 1 || r.left < -1); }).map((e) => e.id || e.className || e.tagName).slice(0, 5);
            const clipped = [...document.querySelectorAll('button, .pill, h1, h2, .meta, .lab')].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis').map((e) => e.id || e.textContent.trim().slice(0, 20)).slice(0, 5);
            return JSON.stringify({ scroll: document.documentElement.scrollWidth - vw, wide, clipped });
          })()`));
          assert(report.scroll <= 0, `page scrolls sideways by ${report.scroll}px (${report.wide})`);
          assert(report.wide.length === 0, `outside the viewport: ${report.wide}`);
          assert(report.clipped.length === 0, `text cut off: ${report.clipped}`);
          await page.eval('scrollTo(0, 0)');
          await page.shot(`editor-${width}-${scheme}`);
        });
      }
      await check('layout', `${scheme}: text is readable against its background (WCAG AA)`, async () => {
        const ratios = JSON.parse(await page.eval(`(() => {
          const css = getComputedStyle(document.documentElement);
          const lum = (hex) => { const n = parseInt(hex.trim().slice(1).padEnd(6, 'f').slice(0, 6), 16); const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
          const full = (v) => { v = v.trim(); return v.length === 4 ? '#' + [...v.slice(1)].map((c) => c + c).join('') : v; };
          const ratio = (a, b) => { const x = lum(full(css.getPropertyValue(a))), y = lum(full(css.getPropertyValue(b))); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
          return JSON.stringify({ 'text on cards': ratio('--ink', '--surface'), 'text on the page': ratio('--ink', '--page'), 'labels on cards': ratio('--muted', '--surface'), 'labels on the page': ratio('--muted', '--page'), 'primary button': ratio('--on-accent', '--accent-fill'), 'dark button': ratio('--on-ink', '--ink') });
        })()`));
        const low = Object.entries(ratios).filter(([, r]) => r < 4.5).map(([k, r]) => `${k} ${r.toFixed(2)}`);
        assert(low.length === 0, `below 4.5: ${low}`);
        return Object.entries(ratios).map(([k, r]) => `${k} ${r.toFixed(1)}`).join(', ');
      });
    }
    await page.scheme('light');
    await page.size(1280, 900);
    await page.eval(`document.querySelector('[data-preset="telegram"]').scrollIntoView({ block: 'center' })`);
    await page.shot('editor-results-light');
    await page.close();

    const empty = await browser.open(`${ext}/editor.html`);
    await empty.waitFor('!!window.__editor', 10000);
    await empty.scheme('light');
    await empty.size(1280, 700);
    await sleep(400);
    await empty.shot('editor-empty-light');
    await empty.close();
  }

  async function popup() {
    console.log('Toolbar popup');
    const target = await browser.open(`${base}/test/pages/basic.html`);
    await target.waitFor(`document.readyState === 'complete'`, 15000);
    const page = await browser.open(`${ext}/popup.html?tab=${encodeURIComponent('/test/pages/basic.html')}`);
    await page.size(400, 580);
    await page.waitFor(`document.querySelectorAll('#grid .item').length > 0`, 15000).catch(async () => {
      throw new Error(`the popup listed nothing; it says: ${await page.eval(`document.getElementById('status').textContent`)}`);
    });

    await check('popup', 'lists what the page holds, animations first, with sizes', async () => {
      const tags = JSON.parse(await page.eval(`JSON.stringify([...document.querySelectorAll('#grid .tag')].map((t) => t.textContent))`));
      assert(tags.length >= 8, `only ${tags.length} items`);
      assert(/^(gif|video)/.test(tags[0]), `first item is "${tags[0]}"`);
      assert(tags.some((t) => /gif · 200×120/.test(t)), `no size shown: ${tags.slice(0, 4)}`);
      assert(/found\. Click one\./.test(await page.eval(`document.getElementById('status').textContent`)), 'status line');
    });
    await check('popup', '"Animations only" narrows the list', async () => {
      const before = await page.eval(`document.querySelectorAll('#grid .item').length`);
      await clickOn(page, '#animatedOnly');
      const after = await page.eval(`document.querySelectorAll('#grid .item').length`);
      assert(after < before && after >= 3, `${before} → ${after}`);
      await clickOn(page, '#animatedOnly');
    });
    // Colours fade over 150 ms when the theme flips; wait for that before each picture.
    await page.scheme('light');
    await sleep(400);
    await page.shot('popup-light');
    await page.scheme('dark');
    await sleep(400);
    await page.shot('popup-dark');
    await page.scheme('light');
    await check('popup', 'every tile can be reached by keyboard and has a spoken name', async () => {
      const unnamed = await page.eval(`[...document.querySelectorAll('button')].filter((b) => !(b.textContent.trim() || b.getAttribute('aria-label'))).length`);
      assert(unnamed === 0, `${unnamed} unnamed buttons`);
    });

    const newEditor = async (action) => {
      const before = new Set((await browser.targets()).map((t) => t.targetId));
      await action();
      for (let i = 0; i < 40; i++) {
        await sleep(150);
        const t = (await browser.targets()).find((x) => !before.has(x.targetId) && x.url.includes('editor.html#job='));
        if (t) return t;
      }
      return null;
    };
    await check('popup', 'the send button opens the editor with an order to send to WhatsApp', async () => {
      // The popup closes itself after a click, so read the stored job from another extension page.
      const helper = await browser.open(`${ext}/test/suite.html?only=__none__`);
      const opened = await newEditor(() => page.eval(`document.querySelector('#grid .item .send').click()`));
      assert(opened, 'no editor tab opened');
      const { sessionId } = await browser.send('Target.attachToTarget', { targetId: opened.targetId, flatten: true });
      const editorTab = new Page(browser, opened.targetId, sessionId);
      // The editor must start sending by itself. (WhatsApp is unreachable in the test browser, so it only gets as far as looking for it.)
      const note = await editorTab.waitFor(`document.querySelector('[data-preset="whatsapp"] .wa-note')?.textContent || ''`, 60000);
      assert(/WhatsApp/.test(note), `note: ${note}`);
      await editorTab.close();
      await helper.eval(`chrome.tabs.query({}).then((tabs) => Promise.all(tabs.filter((t) => (t.url || t.pendingUrl || '').includes('web.whatsapp.com')).map((t) => chrome.tabs.remove(t.id))))`);
      await helper.close();
    });
    await target.close();
  }

  async function whatsapp() {
    console.log('WhatsApp hand-over (against a stand-in page)');
    const page = await browser.open(`${ext}/test/suite.html?only=__none__`);
    await page.waitFor('window.__done === true', 20000);
    const run = async (mode) =>
      JSON.parse(await page.eval(`(async () => {
        const { sendStickerToWhatsApp } = await import('../lib/whatsapp.js');
        const blob = await (await fetch('fixtures/photo.webp')).blob();
        const where = { match: 'http://127.0.0.1/test/pages/fake-whatsapp.html*', url: '${base}/test/pages/fake-whatsapp.html?mode=${mode}', timeoutMs: 2500 };
        const out = { statuses: [] };
        try { out.result = await sendStickerToWhatsApp(blob, (s) => out.statuses.push(s), where); } catch (e) { out.error = { code: e.code, message: e.message, detail: e.detail, hasTab: e.tabId != null }; }
        const [tab] = await chrome.tabs.query({ url: where.match });
        if (tab) {
          out.active = tab.active;
          const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: () => window.__log });
          out.log = r.result;
          await chrome.tabs.remove(tab.id);
        }
        return JSON.stringify(out);
      })()`));

    await check('whatsapp', 'normal case: uploaded once, favourited, sent to the own chat only, in the background', async () => {
      const o = await run('ok');
      assert(o.result?.ok && o.result.favourite && o.result.sent && o.result.animated, JSON.stringify(o.result || o.error));
      assert(o.log.uploads === 1 && o.log.favourited.length === 1, `uploads ${o.log.uploads}, favourites ${o.log.favourited.length}`);
      assert(o.log.sent.length === 1 && o.log.sent[0].to === '999@lid' && o.log.sent[0].hasPath, `sent: ${JSON.stringify(o.log.sent)}`);
      assert(o.active === false, 'the WhatsApp tab was brought to the front');
    });
    await check('whatsapp', 'if WhatsApp hands back someone else’s chat, nothing is sent there', async () => {
      const o = await run('wrong-chat');
      assert(o.log.sent.length === 0, `SENT TO ${JSON.stringify(o.log.sent)}`);
      assert(o.result?.favourite === true && o.result.sent === false, JSON.stringify(o.result || o.error));
    });
    await check('whatsapp', 'not linked yet: says so and offers the tab, sends nothing', async () => {
      const o = await run('unlinked');
      assert(o.error?.code === 'needs-link' && o.error.hasTab && /scan the code/.test(o.error.message), JSON.stringify(o.error || o.result));
      assert(o.log.uploads === 0 && o.log.sent.length === 0, 'something was sent');
    });
    await check('whatsapp', 'upload failure is reported, nothing is favourited or sent', async () => {
      const o = await run('upload-fail');
      assert(o.error?.code === 'upload' && o.log.favourited.length === 0 && o.log.sent.length === 0, JSON.stringify(o));
    });
    await check('whatsapp', 'wrong size and a missing WhatsApp part each get their own message, naming the step', async () => {
      const size = await run('bad-size');
      const changed = await run('changed');
      assert(size.error?.code === 'bad-size', JSON.stringify(size.error));
      assert(changed.error?.code === 'changed' && /has changed/.test(changed.error.message), JSON.stringify(changed.error));
      assert(/register: missing WAWebStickerModel/.test(changed.error.detail), `detail: ${changed.error.detail}`);
      for (const o of [size, changed]) assert(o.log.uploads === 0 && o.log.sent.length === 0, 'something went out despite the failure');
    });
    await check('whatsapp', 'a file WhatsApp would refuse is stopped before anything is opened or sent', async () => {
      const verdicts = JSON.parse(await page.eval(`(async () => {
        const { checkSticker, sendStickerToWhatsApp } = await import('../lib/whatsapp.js');
        const good = new Uint8Array(await (await fetch('fixtures/photo.webp')).arrayBuffer());
        const fast = good.slice(); // make the first frame 5 ms long
        for (let at = 12; at + 8 < fast.length; ) { const size = new DataView(fast.buffer).getUint32(at + 4, true); if (String.fromCharCode(...fast.subarray(at, at + 4)) === 'ANMF') { fast[at + 20] = 5; fast[at + 21] = 0; fast[at + 22] = 0; break; } at += 8 + size + (size & 1); }
        const big = new Uint8Array(600 * 1024); big.set(good); new DataView(big.buffer).setUint32(4, big.length - 8, true);
        let thrown = '';
        try { await sendStickerToWhatsApp(new Blob(['not a picture at all']), () => {}, { match: 'http://127.0.0.1/none*', url: 'about:blank' }); } catch (e) { thrown = e.code; }
        const tabs = (await chrome.tabs.query({ url: 'http://127.0.0.1/none*' })).length;
        return JSON.stringify({ good: checkSticker(good), fast: checkSticker(fast), big: checkSticker(big), junk: checkSticker(new TextEncoder().encode('not a picture at all')), thrown, tabs });
      })()`));
      assert(verdicts.good === null && verdicts.fast === 'bad-timing' && verdicts.big === 'too-big' && verdicts.junk === 'bad-file', JSON.stringify(verdicts));
      assert(verdicts.thrown === 'bad-file' && verdicts.tabs === 0, JSON.stringify(verdicts));
    });
    await check('whatsapp', 'favourited but the message to yourself failed: reported as done, not as broken', async () => {
      const o = await run('send-throws');
      assert(o.result?.ok && o.result.favourite && o.result.sent === false, JSON.stringify(o.result || o.error));
    });
    await check('whatsapp', 'if WhatsApp never answers, it gives up with a clear message instead of hanging', async () => {
      const started = Date.now();
      const o = await run('hang');
      assert(o.error?.code === 'timeout' && /may still arrive/.test(o.error.message), JSON.stringify(o.error || o.result));
      assert(Date.now() - started < 15000, 'took too long to give up');
    });
    await page.close();
  }

  return { editor, layout, popup, whatsapp };
}
