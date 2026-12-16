"""Render receipt texts as realistic images for OCR evaluation (Phase 3 gate).
Usage: python3 scripts/make-receipt-images.py OUT_DIR file1.txt file2.txt ...
Each receipt is rendered three ways: a clean scan, a phone photo (tilt, blur, shadow, noise),
and a faded thermal print photographed in poor light."""
import random, sys, os
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import numpy as np

FONT = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', 26)

def render(lines, ink=20):
    w = 640
    h = 60 + 36 * len(lines)
    img = Image.new('L', (w, h), 250)
    d = ImageDraw.Draw(img)
    for i, line in enumerate(lines):
        d.text((24, 30 + 36 * i), line, font=FONT, fill=ink)
    return img

def photo(img, angle, blur, noise, shade, fade):
    rnd = random.Random(42)
    if fade:
        a = np.asarray(img).astype(np.int16)
        a = 250 - ((250 - a) * fade).astype(np.int16)
        img = Image.fromarray(a.clip(0, 255).astype(np.uint8))
    bg = Image.new('L', (img.width + 300, img.height + 300), 70)
    bg.paste(img, (150, 150))
    img = bg.rotate(angle, resample=Image.BICUBIC, fillcolor=70)
    img = img.filter(ImageFilter.GaussianBlur(blur))
    a = np.asarray(img).astype(np.int16)
    if shade:
        grad = np.linspace(0, shade, a.shape[1])[None, :]
        a = a - grad.astype(np.int16)
    rng = np.random.default_rng(7)
    a = a + rng.normal(0, noise, a.shape).astype(np.int16)
    return Image.fromarray(a.clip(0, 255).astype(np.uint8)).convert('RGB')

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
for path in sys.argv[2:]:
    name = os.path.splitext(os.path.basename(path))[0]
    lines = open(path).read().splitlines()
    base = render(lines)
    base.convert('RGB').save(f'{out}/{name}-scan.jpg', quality=85)
    photo(base, 2.5, 1.0, 8, 60, None).save(f'{out}/{name}-photo.jpg', quality=80)
    photo(render(lines), -3.5, 1.4, 12, 90, 0.45).save(f'{out}/{name}-faded.jpg', quality=75)
