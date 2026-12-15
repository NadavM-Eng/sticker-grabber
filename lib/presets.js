// What each destination accepts. `anim` is used for animations, `still` for single frames.
// `more: true` puts a target behind the editor's "More formats" fold.
// Limits: WhatsApp 512x512 WebP, 500 KB animated / 100 KB still.
//         Telegram video sticker: WebM VP9, one side exactly 512, <= 3 s, <= 30 fps, <= 256 KB, no audio.
//         Signal: APNG, 512x512, <= 300 KB. Discord sticker: APNG 320x320, <= 512 KB.

const KB = 1024;
const square = (size) => ({ type: 'square', size });

export const PRESETS = [
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    anim: { format: 'webp', box: square(512), maxBytes: 500 * KB, maxDuration: 10000, fps: 25 },
    still: { format: 'webp', box: square(512), maxBytes: 100 * KB },
    // Shown on the website, where there is no extension to send it for you.
    howtoWeb: [
      'Export, then download the .webp to your phone.',
      'Open a sticker-maker app (Sticker Maker, Sticker.ly…), create a pack and import the file.',
      'Tap “Add to WhatsApp”. WhatsApp wants at least 3 stickers in a pack, all animated or all still.',
      'On a computer, the browser extension does all of this with one button.',
    ],
    howto: [
      'Press “Send to WhatsApp”. Nothing else to do.',
      'It goes through the WhatsApp Web tab in this browser, which must be linked to your phone once.',
      'The sticker lands in your favourites (the star in the sticker tray) and in your chat with yourself.',
      'It is uploaded as it is, so it stays animated. No other chat is touched.',
    ],
  },
  {
    id: 'telegram',
    name: 'Telegram',
    anim: {
      format: 'webm',
      box: { type: 'long', size: 512, even: true },
      maxBytes: 256 * KB,
      maxDuration: 3000,
      fps: 30,
      opaque: true,
    },
    still: { format: 'webp', box: { type: 'long', size: 512 }, maxBytes: 512 * KB },
    howto: [
      'In Telegram, open a chat with @Stickers.',
      'Send /newvideo for an animated pack (or /newpack for still stickers).',
      'Send the file as a document (not as a compressed video/photo), then an emoji for it.',
      'Video stickers made here have no transparency; empty areas are filled with the background colour.',
    ],
  },
  {
    id: 'signal',
    more: true,
    name: 'Signal',
    anim: { format: 'apng', box: square(512), maxBytes: 300 * KB, maxDuration: 3000, fps: 15 },
    still: { format: 'webp', box: square(512), maxBytes: 300 * KB },
    howto: [
      'Open Signal Desktop → File → Create/Upload Sticker Pack.',
      'Add the file, pick an emoji, name the pack and upload.',
      'Signal does not accept GIFs for stickers, which is why this one is an animated PNG.',
    ],
  },
  {
    id: 'discord',
    more: true,
    name: 'Discord sticker',
    anim: { format: 'apng', box: square(320), maxBytes: 512 * KB, maxDuration: 5000, fps: 15 },
    still: { format: 'png', box: square(320), maxBytes: 512 * KB },
    howto: [
      'Server Settings → Stickers → Upload Sticker.',
      'You need the “Manage Expressions” permission, and the server needs a free sticker slot.',
    ],
  },
  {
    id: 'discord-emoji',
    more: true,
    name: 'Discord emoji',
    anim: { format: 'gif', box: square(128), maxBytes: 256 * KB, fps: 20 },
    still: { format: 'png', box: square(128), maxBytes: 256 * KB },
    howto: ['Server Settings → Emoji → Upload Emoji.', 'Using animated emoji outside that server needs Nitro.'],
  },
  {
    id: 'slack',
    more: true,
    name: 'Slack emoji',
    anim: { format: 'gif', box: square(128), maxBytes: 128 * KB, fps: 15 },
    still: { format: 'png', box: square(128), maxBytes: 128 * KB },
    howto: ['Open the emoji picker → Add Emoji → upload the file and give it a name.'],
  },
  {
    id: 'gif',
    name: 'GIF',
    anim: { format: 'gif', box: { type: 'max', size: 480 }, fps: 20 },
    still: { format: 'png', box: { type: 'max', size: 1024 } },
    howto: [
      'Drag it into a chat, post, email or document.',
      'In WhatsApp a GIF is sent as a GIF message, not as a sticker — use the WhatsApp export for that.',
    ],
  },
  {
    id: 'webp',
    more: true,
    name: 'Animated WebP',
    anim: { format: 'webp', box: { type: 'max', size: 720 }, fps: 30, quality: 0.85 },
    still: { format: 'webp', box: { type: 'max', size: 1024 }, quality: 0.9 },
    howto: ['Good for websites and apps that show WebP. Keeps transparency.'],
  },
  {
    id: 'webm',
    more: true,
    name: 'Video (WebM)',
    anim: { format: 'webm', box: { type: 'max', size: 720, even: true }, fps: 30, opaque: true },
    still: null,
    howto: ['Upload as a normal video. No sound, no transparency.'],
  },
];
