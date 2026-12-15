#!/usr/bin/env node
// Runs every test against a real browser with the extension loaded, in a
// throwaway profile (your own browser profile is never touched).
//
//   node test/run.mjs                 everything
//   node test/run.mjs --only=whatsapp only tests whose name contains the text
//   node test/run.mjs --shots         also save screenshots to test/out
//   BROWSER=/path/to/chrome node test/run.mjs
//
// Needs Node 22+ and Brave, Chrome, Edge or Chromium. No packages to install.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test', 'out');
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const home = os.homedir();
  const candidates = [
    process.env.BROWSER,
    'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    `${home}/AppData/Local/Google/Chrome/Application/chrome.exe`,
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/brave-browser',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

// ------------------------------------------------------------ local server

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm', '.woff2': 'font/woff2' };

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'POST' && url.pathname.startsWith('/out/')) {
      const name = path.basename(url.pathname).replace(/[^\w.\-]/g, '_');
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        fs.writeFileSync(path.join(OUT, name), Buffer.concat(chunks));
        res.end('ok');
      });
      return;
    }
    const file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.statusCode = 404;
      return res.end('not found');
    }
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Accept-Ranges', 'bytes');
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// --------------------------------------------------------- browser control

class Browser {
  static async launch(exe, extension) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-grabber-test-'));
    const flags = [`--load-extension=${extension}`, `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-search-engine-choice-screen', '--host-resolver-rules=MAP web.whatsapp.com 127.0.0.1', '--window-size=1280,900', 'about:blank'];
    if (!args.headed) flags.unshift('--headless=new');
    const proc = spawn(exe, flags, { stdio: 'ignore' });
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 120 && !fs.existsSync(portFile); i++) await sleep(250);
    const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    return new Browser(proc, profile, ws);
  }

  constructor(proc, profile, ws) {
    Object.assign(this, { proc, profile, ws, seq: 0, waiting: new Map(), events: [] });
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.waiting.has(d.id)) {
        this.waiting.get(d.id)(d);
        this.waiting.delete(d.id);
      } else this.events.push(d);
    };
  }

  send(method, params = {}, sessionId) {
    return new Promise((resolve) => {
      const id = ++this.seq;
      this.waiting.set(id, (d) => resolve(d.result ?? { error: d.error }));
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async targets() {
    return (await this.send('Target.getTargets')).targetInfos;
  }

  async open(url) {
    const { targetId } = await this.send('Target.createTarget', { url });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    await this.send('Runtime.enable', {}, sessionId);
    await this.send('Page.enable', {}, sessionId);
    return new Page(this, targetId, sessionId);
  }

  async extensionId() {
    for (let i = 0; i < 60; i++) {
      const t = (await this.targets()).find((x) => x.url.startsWith('chrome-extension://') && x.url.endsWith('/background.js'));
      if (t) return new URL(t.url).host;
      await sleep(250);
    }
    throw new Error('The extension did not load in the test browser.');
  }

  async close() {
    await Promise.race([this.send('Browser.close'), sleep(3000)]);
    await sleep(500);
    try {
      this.proc.kill();
    } catch {
      /* already gone */
    }
    fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

class Page {
  constructor(browser, targetId, sessionId) {
    Object.assign(this, { browser, targetId, sessionId });
  }

  send(method, params) {
    return this.browser.send(method, params, this.sessionId);
  }

  /** Evaluates in the page, or in the extension's content-script world when `world` is the extension id. */
  async eval(expression, world) {
    let contextId;
    if (world) {
      const ctx = this.browser.events
        .filter((e) => e.sessionId === this.sessionId && e.method === 'Runtime.executionContextCreated')
        .map((e) => e.params.context)
        .filter((c) => c.auxData?.type === 'isolated' && c.origin.includes(world))
        .at(-1);
      if (!ctx) throw new Error('content script world not found');
      contextId = ctx.id;
    }
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, contextId });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }

  async waitFor(expression, timeout = 30000, world) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      try {
        const v = await this.eval(expression, world);
        if (v) return v;
      } catch {
        /* page still loading */
      }
      await sleep(200);
    }
    throw new Error(`timed out waiting for: ${expression.slice(0, 80)}`);
  }

  async size(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }

  async scheme(value) {
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  }

  async shot(name) {
    if (!args.shots) return;
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  }

  async mouse(type, x, y, extra = {}) {
    await this.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...extra });
  }

  async click(x, y) {
    await this.mouse('mouseMoved', x, y);
    await this.mouse('mousePressed', x, y);
    await this.mouse('mouseReleased', x, y);
  }

  async key(key, code = key, extra = {}) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, ...extra });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, ...extra });
  }

  close() {
    return this.browser.send('Target.closeTarget', { targetId: this.targetId });
  }
}

// ------------------------------------------------------------------- tests

const results = [];
function record(group, name, ok, note = '') {
  results.push({ group, name, ok, note });
  if (!ok || args.verbose) console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}${note ? `  — ${note}` : ''}`);
}
async function check(group, name, fn) {
  try {
    record(group, name, true, (await fn()) || '');
  } catch (e) {
    record(group, name, false, String(e?.message || e).split('\n')[0]);
  }
}
const assert = (cond, message) => {
  if (!cond) throw new Error(message);
};

async function libraryTests(browser, id, port) {
  console.log('Export formats (in the browser)');
  const page = await browser.open(`chrome-extension://${id}/test/suite.html?sink=${port}${args.only ? `&only=${encodeURIComponent(args.only)}` : ''}`);
  await page.waitFor('window.__done === true', 600000);
  for (const r of await page.eval('window.__results')) record('formats', r.name, r.ok, r.note);
  await page.close();
}

async function captureTests(browser, id, base) {
  console.log('Finding media on pages');
  const names = (list) => list.map((c) => `${c.url.split('/').pop().split('?')[0]}:${c.kind}`).sort();

  const basic = await browser.open(`${base}/test/pages/basic.html`);
  await basic.waitFor('!!window.__stickerGrabber', 15000, id);
  await basic.waitFor(`document.readyState === 'complete'`, 15000);
  const at = async (selector) => JSON.parse(await basic.eval(`(() => { const el = document.querySelector('${selector}'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return JSON.stringify(__stickerGrabber.findAt(r.left + r.width / 2, r.top + r.height / 2).map(({ rect, ...c }) => c)); })()`, id));

  await check('capture', 'page scan lists images, videos, backgrounds and links, without tiny pixels', async () => {
    const found = names(JSON.parse(await basic.eval('JSON.stringify(__stickerGrabber.scan())', id)));
    for (const want of ['quad.gif:image', 'alpha.gif:image', 'photo.webp:image', 'still.png:image', 'clip.mp4:video', 'clip.webm:video', 'anim.png:image']) {
      assert(found.includes(want), `missing ${want} in ${found}`);
    }
    assert(!found.some((f) => f.startsWith('tiny.png')), 'a 1 px image was listed');
  });
  await check('capture', 'animated guesses: GIF and video yes, PNG no', async () => {
    const items = JSON.parse(await basic.eval('JSON.stringify(__stickerGrabber.scan())', id));
    const flag = (n) => items.find((i) => i.url.includes(n))?.animated;
    assert(flag('quad.gif') === true && flag('clip.mp4') === true && flag('still.png') === false, 'wrong guess');
  });
  for (const [selector, want, why] of [
    ['#plain', 'quad.gif', 'a plain image'],
    ['#covered', 'alpha.gif', 'an image under a transparent overlay'],
    ['#background', 'photo.webp', 'a CSS background'],
    ['#pseudo', 'still.png', 'a ::before background'],
    ['#video', 'clip.mp4', 'a video'],
    ['#picture img', 'anim.png', 'a <picture> source'],
    ['#svg', 'still.jpg', 'an SVG <image>'],
    ['#lazy', 'whitebg.png', 'the background behind a lazy <img> that has no address yet'],
  ]) {
    await check('capture', `under the cursor: ${why}`, async () => {
      const found = await at(selector);
      assert(found[0]?.url.includes(want), `got ${found.map((c) => c.url.split('/').pop())}`);
    });
  }
  await check('capture', 'an <img> without an address is not mistaken for the page itself', async () => {
    const urls = JSON.parse(await basic.eval('JSON.stringify(__stickerGrabber.scan().map((c) => c.url))', id));
    assert(!urls.some((u) => u.endsWith('basic.html')), 'the page address was listed as a picture');
  });
  await check('capture', 'nothing under the cursor on plain text', async () => {
    assert((await at('#text')).length === 0, 'found media where there is none');
  });
  await basic.close();

  const shadow = await browser.open(`${base}/test/pages/shadow.html`);
  await shadow.waitFor('!!window.__stickerGrabber', 15000, id);
  await check('capture', 'nested web components (Reddit-style) do not loop', async () => {
    const out = JSON.parse(await shadow.eval(`(() => { const r = document.querySelector('x-post').getBoundingClientRect(); const t = performance.now(); let f; for (let i = 0; i < 100; i++) f = __stickerGrabber.findAt(r.left + 150, r.top + 150); return JSON.stringify({ ms: (performance.now() - t) / 100, n: f.length, url: f[0]?.url }); })()`, id));
    assert(out.n === 1 && out.url.includes('icon128.png'), `found ${out.n}`);
    assert(out.ms < 5, `${out.ms.toFixed(2)} ms per lookup`);
    return `${out.ms.toFixed(2)} ms per lookup`;
  });
  await check('capture', 'page scan reaches inside web components', async () => {
    assert((await shadow.eval('__stickerGrabber.scan().length', id)) === 40, 'expected 40 images');
  });

  await check('capture', 'pick mode: highlight, click, editor opens with the picture loaded', async () => {
    await shadow.eval('__stickerGrabber.startPicker()', id);
    const before = new Set((await browser.targets()).map((t) => t.targetId));
    await shadow.mouse('mouseMoved', 150, 150);
    await sleep(200);
    const box = await shadow.eval(`(() => { const b = document.querySelector('[data-sticker-grabber]'); return b.style.display + ' ' + b.style.width; })()`);
    assert(box === 'block 300px', `highlight is "${box}"`);
    await shadow.click(150, 150);
    let opened;
    for (let i = 0; i < 40 && !opened; i++) {
      await sleep(250);
      opened = (await browser.targets()).find((t) => !before.has(t.targetId) && t.url.includes('editor.html#job='));
    }
    assert(opened, 'no editor tab opened');
    assert((await shadow.eval(`!document.querySelector('[data-sticker-grabber]')`)) === true, 'pick mode did not clean up');
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId: opened.targetId, flatten: true });
    const editor = new Page(browser, opened.targetId, sessionId);
    const size = await editor.waitFor(`window.__editor?.state.src ? __editor.state.src.width + 'x' + __editor.state.src.height : ''`, 15000);
    assert(size === '128x128', `loaded ${size}`);
    await editor.close();
  });
  await check('capture', 'pick mode: Escape cancels and leaves the page usable', async () => {
    await shadow.eval('__stickerGrabber.startPicker()', id);
    await shadow.key('Escape');
    await sleep(100);
    assert((await shadow.eval(`!document.querySelector('[data-sticker-grabber]')`)) === true, 'overlay still there');
    await shadow.eval(`window.__clicked = false; document.querySelector('x-post').addEventListener('click', () => (window.__clicked = true))`);
    await shadow.click(150, 150);
    assert((await shadow.eval('window.__clicked')) === true, 'page clicks are still swallowed');
  });
  await shadow.close();

  const framed = await browser.open(`${base}/test/pages/frames.html`);
  await framed.waitFor(`document.readyState === 'complete'`, 15000);
  const helper = await browser.open(`chrome-extension://${id}/test/suite.html?only=__none__`);
  const pickEverywhere = () => helper.eval(`chrome.tabs.query({ url: 'http://127.0.0.1/test/pages/frames.html*' }).then(([t]) => chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['content.js'] }).then(() => chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, func: () => { window.__stickerGrabber.startPicker(); return true; } }))).then((r) => r.filter((x) => x.result === true).length)`); // the same two steps the popup takes
  const overlays = () => framed.eval(`[document, document.getElementById('inner').contentDocument].map((d) => d.querySelectorAll('[data-sticker-grabber]').length).join()`);
  const hints = () => framed.eval(`[document, document.getElementById('inner').contentDocument].map((d) => [...d.querySelectorAll('[data-sticker-grabber]')].filter((e) => e.textContent && !e.hidden).length).join()`);
  await check('capture', 'pick mode on a page with an embedded frame: one hint, and Escape ends it everywhere', async () => {
    let started = 0;
    for (let i = 0; i < 10 && started !== 2; i++) {
      started = await pickEverywhere().catch(() => 0); // the embedded page may still be starting
      if (started !== 2) await sleep(300);
    }
    assert(started === 2, `expected two frames, got ${started}`);
    assert((await overlays()) === '2,2', `overlays ${await overlays()}`);
    assert((await hints()) === '1,0', `hints shown: ${await hints()}`);
    await framed.eval('window.focus()');
    await framed.key('Escape');
    await sleep(600);
    assert((await overlays()) === '0,0', `pick mode still on somewhere: ${await overlays()}`);
  });
  await check('capture', 'picking in the page also ends pick mode inside the embedded frame', async () => {
    await pickEverywhere();
    const before = new Set((await browser.targets()).map((t) => t.targetId));
    await framed.click(100, 60);
    await sleep(800);
    assert((await overlays()) === '0,0', `pick mode still on somewhere: ${await overlays()}`);
    for (const t of await browser.targets()) if (!before.has(t.targetId) && t.url.includes('editor.html')) await browser.send('Target.closeTarget', { targetId: t.targetId });
  });
  await helper.close();
  await framed.close();
}

// -------------------------------------------------------------------- main

const exe = findBrowser();
if (!exe) {
  console.error('No Brave, Chrome, Edge or Chromium found. Set BROWSER=/path/to/browser.');
  process.exit(2);
}
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const server = await startServer();
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const browser = await Browser.launch(exe, ROOT);
let failed = true;
try {
  const id = await browser.extensionId();
  console.log(`Browser: ${path.basename(exe)}   extension: ${id}\n`);
  const suites = { formats: () => libraryTests(browser, id, port), capture: () => captureTests(browser, id, base) };
  const { default: more } = await import('./ui-tests.mjs').catch(() => ({ default: null }));
  if (more) Object.assign(suites, more({ browser, id, base, port, check, assert, sleep, args, Page, OUT }));
  for (const [name, run] of Object.entries(suites)) {
    if (args.suite && args.suite !== name) continue;
    await run();
  }
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
  for (const group of [...new Set(results.map((r) => r.group))]) {
    const g = results.filter((r) => r.group === group);
    console.log(`  ${group}: ${g.filter((r) => r.ok).length}/${g.length}`);
  }
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  failed = bad.length > 0;
} finally {
  await browser.close();
  server.close();
}

// Optional second opinion on the written files, when Pillow / ffprobe are around.
if (!args['no-external'] && fs.readdirSync(OUT).some((f) => /\.(webp|gif|png|webm)$/.test(f))) {
  let py = null;
  for (const command of ['python', 'python3', 'py']) {
    py = spawnSync(command, [path.join(ROOT, 'test', 'verify-files.py'), OUT], { encoding: 'utf8' });
    if (/opened cleanly/.test(py.stdout || '')) break;
  }
  if (/opened cleanly/.test(py.stdout || '')) {
    process.stdout.write(`\nSecond opinion (Pillow, ffprobe)\n${py.stdout}`);
    if (py.status === 1) failed = true;
  } else {
    console.log('\nSecond opinion skipped (Python with Pillow not found).');
  }
}
process.exit(failed ? 1 : 0);
