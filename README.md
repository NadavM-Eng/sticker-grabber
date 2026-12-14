# Sticker Grabber

A Chrome extension that grabs any GIF, animated image or short video from a web page and
exports it in the exact format each app accepts as a sticker. Everything runs on your
computer — nothing is uploaded.

## Install

1. Put this `sticker-grabber` folder somewhere permanent (Chrome loads it from disk every time).
2. Open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and choose the folder.
4. Pin the green icon from the puzzle-piece menu.

Reload tabs that were already open, or the right-click menu will only see plain images in them.

## Grab something

- **Right-click → “Make sticker from this…”** on any image or video. It also works when the
  site covers the image with an invisible layer or draws it as a CSS background.
- **Toolbar icon** lists every image and video on the page. Click one.
- **Pick on page** (in the toolbar popup): hover to highlight, click to grab.
- **Open a file**: drop, paste or choose a file. Pasting an image address works too.

## Edit

Trim the start and end, drag on the preview to crop, change speed, choose whether a square
sticker keeps everything (padded) or fills the square (cropped), add a margin, remove a plain
background colour, or fill transparent areas.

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

When a file is over the limit, quality, colours and then frame rate are lowered until it
fits; each card says what was changed. **Export everything as ZIP** makes all of them at once.
Each card has a “How to add it” list for the last step into that app.

## Known limits

- Stickers drawn by code rather than stored as a file (Telegram Web’s and Discord’s Lottie
  stickers, anything on a `<canvas>`) are not picked up.
- Streamed video (YouTube, Netflix, most players with a seek bar) cannot be copied. Short
  looping MP4/WebM “GIFs” (Giphy, Tenor, Reddit, X) can.
- Video exports have no transparency.
- Animations are read up to 400 frames and videos up to 15 seconds.
