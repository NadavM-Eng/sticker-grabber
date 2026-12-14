# Second opinion on the files the tests wrote: opens each one with Pillow (images)
# or ffprobe/ffmpeg (video), independent of the browser that produced them.
# Exit code 0 = all fine, 1 = something failed, 2 = Pillow missing.
import glob
import os
import shutil
import subprocess
import sys

try:
    from PIL import Image
except ImportError:
    sys.exit(2)

folder = sys.argv[1]
bad = 0
counts = {}
for path in sorted(glob.glob(os.path.join(folder, "*"))):
    name = os.path.basename(path)
    ext = name.rsplit(".", 1)[-1]
    try:
        if ext == "webm":
            if not shutil.which("ffprobe"):
                continue
            probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,color_range", "-of", "csv=p=0", path], capture_output=True, text=True)
            decode = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "null", "-"], capture_output=True, text=True)
            assert probe.stdout.strip().startswith("vp9"), f"codec {probe.stdout.strip()}"
            assert "tv" in probe.stdout, "colour range is not limited"
            assert not decode.stderr.strip(), decode.stderr.strip()[:120]
        elif ext in ("webp", "gif", "png"):
            im = Image.open(path)
            frames = getattr(im, "n_frames", 1)
            for i in range(frames):
                im.seek(i)
                im.convert("RGBA")
            if name.startswith(("whatsapp.", "signal.")):
                assert im.size == (512, 512), f"size {im.size}"
        else:
            continue
        counts[ext] = counts.get(ext, 0) + 1
    except Exception as e:  # noqa: BLE001 - report every failure, whatever it is
        bad += 1
        print(f"  FAIL  {name}: {e}")
print("  " + ", ".join(f"{n} {ext}" for ext, n in sorted(counts.items())) + f" opened cleanly, {bad} failed")
sys.exit(1 if bad else 0)
