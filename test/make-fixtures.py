# Regenerates the small media files in test/fixtures. Needs Pillow and ffmpeg.
# The files are committed, so this only has to run when a fixture changes.
#
#   python test/make-fixtures.py
import math
import os
import random
import subprocess

from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
os.makedirs(OUT, exist_ok=True)
RED, GREEN, BLUE, YELLOW, WHITE = (220, 40, 40), (40, 170, 70), (40, 80, 210), (235, 200, 40), (255, 255, 255)


def quadrants(w, h):
    """Four flat colour quadrants: red top-left, green top-right, blue bottom-left, yellow bottom-right."""
    im = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, w // 2 - 1, h // 2 - 1], fill=RED)
    d.rectangle([w // 2, 0, w, h // 2 - 1], fill=GREEN)
    d.rectangle([0, h // 2, w // 2 - 1, h], fill=BLUE)
    d.rectangle([w // 2, h // 2, w, h], fill=YELLOW)
    return im


def save_anim(frames, name, duration, **kw):
    frames[0].save(os.path.join(OUT, name), save_all=True, append_images=frames[1:], duration=duration, loop=0, **kw)


# quad.gif: quadrants with a white square that travels left to right (lets tests track motion).
W, H, N = 200, 120, 12
frames = []
for i in range(N):
    f = quadrants(W, H)
    x = 10 + i * 14
    ImageDraw.Draw(f).rectangle([x, 50, x + 19, 69], fill=WHITE)
    frames.append(f)
save_anim(frames, "quad.gif", 80)

# alpha.gif: transparent background, a disc that grows and shrinks.
frames = []
for i in range(16):
    f = Image.new("RGBA", (160, 160), (0, 0, 0, 0))
    r = 40 + 20 * math.sin(i / 16 * 2 * math.pi)
    ImageDraw.Draw(f).ellipse([80 - r, 80 - r, 80 + r, 80 + r], fill=(230, 60, 90, 255))
    frames.append(f)
save_anim(frames, "alpha.gif", 70, disposal=2, transparency=0)

# photo.webp: noisy portrait clip, the hard case for size limits.
random.seed(7)
W, H, N = 240, 356, 30
base = Image.new("RGB", (W, H))
px = base.load()
for y in range(H):
    for x in range(W):
        px[x, y] = (int(150 + 80 * math.sin(x / 31)), int(130 + 90 * math.cos(y / 43)), int(120 + 70 * math.sin((x + y) / 57)))
base = Image.blend(base, Image.effect_noise((W, H), 30).convert("RGB"), 0.2)
frames = []
for i in range(N):
    f = base.copy()
    t = i / N * 2 * math.pi
    cx, cy = W / 2 + 60 * math.cos(t), H / 2 + 90 * math.sin(t)
    ImageDraw.Draw(f).ellipse([cx - 36, cy - 36, cx + 36, cy + 36], fill=YELLOW)
    frames.append(f)
save_anim(frames, "photo.webp", 60, quality=75)

# anim.png: animated PNG.
frames = []
for i in range(8):
    f = Image.new("RGBA", (96, 96), (0, 0, 0, 0))
    ImageDraw.Draw(f).rectangle([i * 8, 30, i * 8 + 30, 60], fill=(40, 80, 210, 255))
    frames.append(f)
save_anim(frames, "anim.png", 100)

# fast.gif: frames marked with a 10 ms delay, which browsers play at 100 ms.
save_anim([quadrants(60, 60), quadrants(60, 60).transpose(Image.ROTATE_90)], "fast.gif", 10)

# long.gif: more frames than the editor loads (cap is 400).
frames = []
for i in range(430):
    f = Image.new("P", (16, 16), 0)
    f.putpalette([0, 0, 0, 255, 255, 255] + [0] * 762)
    ImageDraw.Draw(f).point((i % 16, (i // 16) % 16), fill=1)
    frames.append(f)
save_anim(frames, "long.gif", 20)

# Stills.
quadrants(300, 200).save(os.path.join(OUT, "still.png"))
quadrants(300, 200).save(os.path.join(OUT, "still.jpg"), quality=92)
quadrants(2000, 20).save(os.path.join(OUT, "wide.png"))
Image.new("RGB", (1, 1), RED).save(os.path.join(OUT, "tiny.png"))
f = Image.new("RGB", (300, 240), WHITE)
d = ImageDraw.Draw(f)
d.rounded_rectangle([60, 40, 240, 200], radius=30, fill=BLUE)
d.ellipse([120, 90, 180, 150], fill=WHITE)  # white inside the subject must survive background removal
f.save(os.path.join(OUT, "whitebg.png"))
open(os.path.join(OUT, "still.svg"), "w", encoding="utf-8").write(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80">'
    '<rect width="60" height="40" fill="#dc2828"/><rect x="60" width="60" height="40" fill="#28aa46"/>'
    '<rect y="40" width="60" height="40" fill="#2850d2"/><rect x="60" y="40" width="60" height="40" fill="#ebc828"/></svg>'
)

# Broken inputs.
data = open(os.path.join(OUT, "quad.gif"), "rb").read()
open(os.path.join(OUT, "truncated.gif"), "wb").write(data[: len(data) // 3])
open(os.path.join(OUT, "page.png"), "w", encoding="utf-8").write("<!doctype html><html><body>not an image</body></html>")
open(os.path.join(OUT, "empty.gif"), "wb").close()

# Videos: quadrant colours with a moving white box.
vf = "color=c=0xdc2828:s=160x120[a];color=c=0x28aa46:s=160x120[b];color=c=0x2850d2:s=160x120[c];color=c=0xebc828:s=160x120[d];[a][b]hstack[t];[c][d]hstack[u];[t][u]vstack[bg];color=c=white:s=40x40[box];[bg][box]overlay=x='20+t*80':y=100"
common = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", vf, "-t", "3", "-r", "25"]
subprocess.run(common + ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", os.path.join(OUT, "clip.mp4")], check=True)
subprocess.run(common + ["-c:v", "libvpx-vp9", "-b:v", "150k", os.path.join(OUT, "clip.webm")], check=True)

for name in sorted(os.listdir(OUT)):
    print(f"{os.path.getsize(os.path.join(OUT, name)):>8}  {name}")
