import { pngFromDataURL } from './png.mjs';
import { round } from './common.mjs';

// Whether `b` has the color of pixel `i` of `a` in the same place or right beside it. An edge that lies
// exactly between two pixels falls to either side, depending on the graphics card.
function near(a, b, i) {
  const w = a.width, x = (i / 4) % w, y = Math.floor(i / 4 / w);
  for (let v = Math.max(0, y - 1); v <= Math.min(a.height - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
    const j = (v * w + u) * 4;
    if ([0, 1, 2, 3].every(c => Math.abs(a.data[i + c] - b.data[j + c]) <= 8)) return true;
  }
  return false;
}
export function compareImages(a0, b0) {
  const a = pngFromDataURL(a0), b = pngFromDataURL(b0);
  if (a.width !== b.width || a.height !== b.height) return { error: `dimension mismatch ${a.width}x${a.height} vs ${b.width}x${b.height}` };
  let max = 0, total = 0, differing = 0, apart = 0; const diff = Buffer.alloc(a.width * a.height * 4);
  for (let i = 0; i < a.data.length; i += 4) {
    let pd = 0;
    for (let c = 0; c < 4; c++) { const d = Math.abs(a.data[i + c] - b.data[i + c]); pd = Math.max(pd, d); total += d; max = Math.max(max, d); }
    if (pd > 8) { differing++; if (!near(a, b, i) || !near(b, a, i)) apart++; }
    diff[i] = Math.min(255, pd * 8); diff[i + 1] = Math.max(0, 80 - pd * 4); diff[i + 2] = 0; diff[i + 3] = 255;
  }
  return { maxDiff: max, meanDiff: round(total / (a.data.length), 5), pixelsOver8: differing, shareOver8: round(differing / (a.width * a.height), 6), shareApart: round(apart / (a.width * a.height), 6), identical: differing === 0, diff: { width: a.width, height: a.height, data: diff } };
}
