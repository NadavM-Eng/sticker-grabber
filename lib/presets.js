// What each destination accepts. `anim` is used for animations, `still` for single frames.
// Limits: WhatsApp 512x512 WebP, 500 KB animated / 100 KB still.
//         Telegram video sticker: WebM VP9, one side exactly 512, <= 3 s, <= 30 fps, <= 256 KB, no audio.
//         Signal: APNG, 512x512, <= 300 KB. Discord sticker: APNG 320x320, <= 512 KB.

const KB = 1024;
const square = (size) => ({ type: 'square', size });

export const PRESETS = [
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    sub: 'Sticker · WebP 512×512',
    anim: { format: 'webp', box: square(512), maxBytes: 500 * KB, maxDuration: 10000, fps: 25, minFrameMs: 8 },
    still: { format: 'webp', box: square(512), maxBytes: 100 * KB },
    howto: [
      'Get the .webp onto your phone (message it to yourself, Drive, email, cable).',
      'Open a sticker-maker app (Sticker Maker, Sticker.ly…), create a pack and import the file.',
      'Tap “Add to WhatsApp”. It then lives in your sticker tray.',
      'WhatsApp wants at least 3 stickers in a pack, and a pack is either all animated or all still.',
      'Still images only: WhatsApp Web’s own sticker maker (attach menu) can take the file directly.',
    ],
  },
  {
    id: 'telegram',
    name: 'Telegram',
    sub: 'Video sticker · WebM, 512 px, max 3 s',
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
    name: 'Signal',
    sub: 'Sticker · APNG 512×512, max 3 s',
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
    name: 'Discord sticker',
    sub: 'APNG 320×320, max 5 s',
    anim: { format: 'apng', box: square(320), maxBytes: 512 * KB, maxDuration: 5000, fps: 15 },
    still: { format: 'png', box: square(320), maxBytes: 512 * KB },
    howto: [
      'Server Settings → Stickers → Upload Sticker.',
      'You need the “Manage Expressions” permission, and the server needs a free sticker slot.',
    ],
  },
  {
    id: 'discord-emoji',
    name: 'Discord emoji',
    sub: 'GIF 128×128',
    anim: { format: 'gif', box: square(128), maxBytes: 256 * KB, fps: 20 },
    still: { format: 'png', box: square(128), maxBytes: 256 * KB },
    howto: ['Server Settings → Emoji → Upload Emoji.', 'Using animated emoji outside that server needs Nitro.'],
  },
  {
    id: 'slack',
    name: 'Slack emoji',
    sub: 'GIF 128×128',
    anim: { format: 'gif', box: square(128), maxBytes: 128 * KB, fps: 15 },
    still: { format: 'png', box: square(128), maxBytes: 128 * KB },
    howto: ['Open the emoji picker → Add Emoji → upload the file and give it a name.'],
  },
  {
    id: 'gif',
    name: 'GIF',
    sub: 'Plays almost anywhere',
    anim: { format: 'gif', box: { type: 'max', size: 480 }, fps: 20 },
    still: { format: 'png', box: { type: 'max', size: 1024 } },
    howto: [
      'Drag it into a chat, post, email or document.',
      'In WhatsApp a GIF is sent as a GIF message, not as a sticker — use the WhatsApp export for that.',
    ],
  },
  {
    id: 'webp',
    name: 'Animated WebP',
    sub: 'Smaller and sharper than GIF',
    anim: { format: 'webp', box: { type: 'max', size: 720 }, fps: 30, quality: 0.85 },
    still: { format: 'webp', box: { type: 'max', size: 1024 }, quality: 0.9 },
    howto: ['Good for websites and apps that show WebP. Keeps transparency.'],
  },
  {
    id: 'webm',
    name: 'Video (WebM)',
    sub: 'For places that take video, not GIFs',
    anim: { format: 'webm', box: { type: 'max', size: 720, even: true }, fps: 30, opaque: true },
    still: null,
    howto: ['Upload as a normal video. No sound, no transparency.'],
  },
];
