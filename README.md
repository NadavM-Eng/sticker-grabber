# Sticker Grabber

A browser extension that turns any GIF, animated image or short video on a web page into a sticker, in
the exact format each app accepts, and can put it straight into WhatsApp. Works in Chrome, Brave and Edge.

![The editor: the picture on the left, WhatsApp and the other targets on the right](docs/editor.jpg)

**Try the editor in your browser, phone included: <https://nadavm-eng.github.io/sticker-grabber/>.** It is the
same editor with a file you open or paste; grabbing from pages and sending to WhatsApp need the extension.

## The problem

You see a good GIF and want it as a sticker. The file is the wrong size, too heavy, or not even a GIF
(most "GIFs" on the web are videos). WhatsApp wants an animated WebP of exactly 512×512 under 500 KB,
Telegram wants a 3 second VP9 video, Signal wants an animated PNG, Slack wants 128 KB. Then the file
still has to get into the app somehow.

## How this fixes it

- **Grab** the picture from the page: right-click it, pick it from a list of everything on the page, or
  click it in pick mode. It works when the site covers the picture with an invisible layer, draws it as
  a CSS background, or hides it inside web components.
- **Edit** if you want: trim, crop, speed, square fit, margin, remove a plain background.
- **Send**: one button exports it and puts it in WhatsApp. Or export any of nine formats; each is squeezed
  until it fits its limit, and the tile says what was changed.

Everything runs on your computer. Nothing is uploaded anywhere except, when you ask for it, to your own
WhatsApp.

## Install

1. Download this repository (Code → Download ZIP, then unzip) or clone it.
2. Open `chrome://extensions` (or `brave://extensions`) and switch on **Developer mode**.
3. Click **Load unpacked** and choose the folder.
4. Pin the green icon from the puzzle-piece menu.

Reload tabs that were already open, or the right-click menu will only see plain images in them.

## Grab something

![The toolbar popup lists every picture and video on the page](docs/popup.jpg)

- **Right-click → "Make sticker from this…"** on any image or video.
- **Right-click → "Send to WhatsApp as a sticker"** does everything in one step.
- **Toolbar icon** lists every image and video on the page. Click one to edit it, or use its small
  arrow button to send it to WhatsApp directly.
- **Pick on page**, in the popup: hover to highlight, click to grab, Esc to cancel.
- **Open a file**: drop, paste or choose a file. Pasting an image address works too.

## Edit

- **Crop**: drag on the picture. Drag inside the crop to move it. Hold Shift for a square.
- **Sticker shape**: a live preview shows the square sticker as it will be exported. "Keep all" pads it,
  "Fill square" cuts the edges. Margin adds empty space around it.
- **Length**: start, end and speed. Faster also means shorter, which helps with time limits.
- **Background**: remove a plain colour (only where it touches the outer edge, so the subject keeps its
  own whites), or fill empty areas with a colour.
- **Keys**: Space plays and pauses, the arrow keys step one frame, `[` and `]` set the start and end.

## Straight into WhatsApp

Press **Send to WhatsApp**. The sticker is exported and put into WhatsApp in one go, through the
WhatsApp Web tab of the same browser (opened in the background if needed; it must be linked to your
phone once). It is uploaded exactly as exported, so it stays animated, then added to your sticker
favourites, which sync to your phone, and sent to your own "message yourself" chat. No other chat is
touched.

This uses WhatsApp Web's internal code, which is not a public interface, and this project is not
affiliated with WhatsApp. If WhatsApp changes that code, the button says so and nothing is sent;
**Download** still works.

## Export

| Target | File | Size | Limit |
| --- | --- | --- | --- |
| WhatsApp | animated WebP | 512×512 | 500 KB, 10 s (still: 100 KB) |
| Telegram | WebM VP9 video sticker | 512 px long side | 256 KB, 3 s |
| GIF | GIF | up to 480 px | none |
| Signal | animated PNG | 512×512 | 300 KB, 3 s |
| Discord sticker | animated PNG | 320×320 | 512 KB, 5 s |
| Discord emoji | GIF | 128×128 | 256 KB |
| Slack emoji | GIF | 128×128 | 128 KB |
| Animated WebP | WebP | up to 720 px | none |
| Video | WebM | up to 720 px | none |

When a file is over the limit, quality, colours and then frame rate are lowered until it fits. "Export
all as ZIP" makes all of them at once, and each tile has a "How to add it" list for the last step into
that app.

## How it is built

No build step and no dependencies. The browser decodes the source (`ImageDecoder`, `<video>`); the
encoders are written here in plain JavaScript.

| File | What it does |
| --- | --- |
| `lib/decode.js` | any image or video into frames |
| `lib/render.js` | trim, speed, crop, fit, background removal |
| `lib/webp.js` | animated WebP container around browser-encoded frames |
| `lib/quant.js` | one colour palette per animation, frame differencing |
| `lib/gif.js`, `lib/apng.js` | GIF and animated PNG writers |
| `lib/webm.js` | VP9 through WebCodecs, plus a small WebM muxer |
| `lib/exporter.js` | steps quality down until a file fits its limit |
| `lib/whatsapp.js` | uploads the sticker through WhatsApp Web, favourites it, sends it to yourself |
| `content.js` | finds media under the cursor, lists the page, pick mode |
| `editor.*`, `popup.*` | the two screens |

## Tests

```
node test/run.mjs
```

This loads the extension into a throwaway browser profile (your own profile is never touched) and runs
about 190 checks. Needs Node 22+ and Brave, Chrome, Edge or Chromium; nothing to install.

- **Every format, many sources**: file structure, size and time limits, and that the browser can read
  each result back. If Python with Pillow and ffprobe are around, they open every file as a second opinion.
- **Looking at the result**: known colours must be where they belong, a moving box must still move,
  padding must be transparent, a noisy clip must keep a minimum picture quality.
- **Pages**: overlays, CSS backgrounds, `<picture>`, SVG, lazy images, nested web components, embedded
  frames, pick mode.
- **The screens**: real mouse and key events on the editor and popup, three widths, light and dark,
  text contrast.
- **WhatsApp**: the send logic runs against a stand-in page, including "never send to someone else's chat".

`node test/run.mjs --shots` also saves screenshots to `test/out`.

## Design

The look follows the Size Lab design language from
[printers-size-lab](https://github.com/NadavM-Eng/printers-size-lab/blob/main/DESIGN.md): warm paper
and charcoal, Archivo, hairline borders, pills for everything interactive, green for "on" and the
primary action. The tokens live in `tokens.css`.

![The same screen in dark mode](docs/editor-dark.jpg)

## Known limits

- Stickers drawn by code rather than stored as a file (Telegram Web's and Discord's Lottie stickers,
  anything on a `<canvas>`) are not picked up.
- Streamed video (YouTube, most players with a seek bar) cannot be copied. Short looping MP4 or WebM
  "GIFs" (Giphy, Tenor, Reddit, X) can.
- Video exports have no transparency.
- Animations are read up to 400 frames and videos up to 15 seconds.
- Only grab what you have the right to use. Pictures on the web belong to someone.

## Privacy

The extension has no server and collects nothing. It asks for access to all sites because a picture can
be on any page. It talks to the network only to fetch the picture you picked and, when you press Send
to WhatsApp, to WhatsApp through your own WhatsApp Web tab.

## Licence

MIT, see `LICENSE`. Archivo is bundled under the SIL Open Font License (`fonts/OFL.txt`).

To have Brave load the extension on every start without the extensions page, there is
`tools/add-to-brave-shortcuts.ps1` (adds `--load-extension` to Brave's shortcuts; `-Remove` undoes it).
