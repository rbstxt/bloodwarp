# usage: python3 montage.py DIR OUT.png — 各作品のスクリーンショットを1枚に並べる
import sys, glob, os
from PIL import Image
d = sys.argv[1]; rows = [(i, sorted(glob.glob(f'{d}/{i}/*.png'), key=lambda p: int(os.path.basename(p)[:-4]))) for i in sorted(os.listdir(d)) if os.path.isdir(f'{d}/{i}')]
w, h = 240, 180; m = Image.new('RGB', (w * max(len(r[1]) for r in rows), h * len(rows)), 'gray')
for y, (_, ps) in enumerate(rows):
    for x, p in enumerate(ps): m.paste(Image.open(p).convert('RGB').resize((w, h)), (x * w, y * h))
m.save(sys.argv[2]); print([r[0] for r in rows])
