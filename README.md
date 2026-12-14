# Sticker Grabber

A browser extension that grabs any GIF, animated image or short video from a web page and exports it
in the exact format each app accepts as a sticker. Works in Chrome, Brave and Edge.

Everything runs on your computer. Nothing is uploaded, and the extension makes no network requests of
its own apart from fetching the image you picked.

## Install

1. Open `chrome://extensions` (or `brave://extensions`) and switch on **Developer mode**.
2. Click **Load unpacked** and choose this folder.
3. Pin the green icon from the puzzle-piece menu.

Reload tabs that were already open, or the right-click menu will only see plain images in them.

To have Brave load it on every start without the extensions page, run
`tools/add-to-brave-shortcuts.ps1` (adds `--load-extension` to Brave's shortcuts; `-Remove` undoes it).

## Grab something

- **Right-click, "Make sticker from this…"** on any image or video. It also works when the site covers
  the image with an invisible layer or draws it as a CSS background.
- **Toolbar icon** lists every image and video on the page. Click one.
- **Pick on page**, in the toolbar popup: hover to highlight, click to grab.
- **Open a file**: drop, paste or choose a file. Pasting an image address works too.

## Straight into WhatsApp

On the WhatsApp tile, press **Send to WhatsApp**. The sticker is exported and put into WhatsApp in one
go, through the WhatsApp Web tab of the same browser (opened in the background if needed; it must be
linked to your phone once). It is uploaded exactly as exported, so it stays animated, then added to
your sticker favourites, which sync to your phone, and sent to your own "message yourself" chat. No
other chat is touched. The right-click menu also has **Send to WhatsApp as a sticker**, which does all
of it from the page.

This uses WhatsApp Web's internal code, which is not a public interface. If WhatsApp changes it, the
button reports that and nothing is sent; **Download** still works.

## Edit

Trim the start and end, drag on the preview to crop, change speed, choose whether a square sticker keeps
everything (padded) or fills the square (cropped), add a margin, remove a plain background colour, or
fill transparent areas.

## Export

| Target | File | Size | Limit |
| --- | --- | --- | --- |
| WhatsApp | animated WebP | 512×512 | 500 KB, 10 s (still: 100 KB) |
| Telegram | WebM VP9 video sticker | 512 px long side | 256 KB, 3 s |
| Signal | animated PNG | 512×512 | 300 KB, 3 s |
| Discord sticker | animated PNG | 320×320 | 512 KB, 5 s |
| Discord emoji | GIF | 128×128 | 256 KB |
| Slack emoji | GIF | 128×128 | 128 KB |
| GIF | GIF | up to 480 px | none |
| Animated WebP | WebP | up to 720 px | none |
| Video | WebM | up to 720 px | none |

When a file is over the limit, quality, colours and then frame rate are lowered until it fits. Each
tile says what was changed. "Export all as ZIP" makes all of them at once, and each tile has a
"How to add it" list for the last step into that app.

## How it is built

No build step and no dependencies. The browser decodes the source (`ImageDecoder`, `<video>`), and the
encoders are written here:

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

## Design

The look follows the Size Lab design language from
[printers-size-lab](https://github.com/NadavM-Eng/printers-size-lab/blob/main/DESIGN.md): warm paper
and charcoal, Archivo, hairline borders, pills for everything interactive, green for "on" and the
primary action. The tokens live in `tokens.css`.

## Known limits

- Stickers drawn by code rather than stored as a file (Telegram Web's and Discord's Lottie stickers,
  anything on a `<canvas>`) are not picked up.
- Streamed video (YouTube, most players with a seek bar) cannot be copied. Short looping MP4 or WebM
  "GIFs" (Giphy, Tenor, Reddit, X) can.
- Video exports have no transparency.
- Animations are read up to 400 frames and videos up to 15 seconds.

Archivo is bundled under the SIL Open Font License (`fonts/OFL.txt`).
