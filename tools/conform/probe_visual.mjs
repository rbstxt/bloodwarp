// usage: node tools/conform/probe_visual.mjs ID --frames 240 --out out/probe-visual/ID.json
import { serve } from '../ref/server.mjs';
import { launch, parseArgs, openProject, scenarioFor, applyAction, writeJson } from './common.mjs';
import { pngFromDataURL } from './png.mjs';
const { opt, pos } = parseArgs(); const id = pos[0], frames = +(opt.frames ?? 240);
const s = await serve(), br = await launch();
const { page, info, errors: pageErrors } = await openProject(br, s, 'tw', id, { virtual: opt.virtual === undefined ? true : opt.virtual !== 'false', seed: 1 });
await page.evaluate(() => ref.flag());
const sc = scenarioFor(id), samples = [];
for (let f = 1; f <= frames; f++) {
  for (const a of sc.actions ?? []) if (+a.frame === f) await applyAction(page, a);
  const r = await page.evaluate(() => ref.step(1, { gpu: true, budget: 10000 }));
  const shot = await page.evaluate(() => ref.shot());
  const im = pngFromDataURL(shot); const colors = new Set(); let nonBlack = 0, nonWhite = 0, lum = 0;
  for (let i = 0; i < im.data.length; i += 4) {
    const rr = im.data[i], g = im.data[i + 1], b = im.data[i + 2];
    colors.add((rr << 16) | (g << 8) | b); lum += .2126 * rr + .7152 * g + .0722 * b;
    if (rr + g + b > 24) nonBlack++; if (rr + g + b < 741) nonWhite++;
  }
  const pixels = im.width * im.height;
  samples.push({ frame: f, cpu: r.cpu[0] ?? null, threads: r.threads, colors: colors.size, meanLuma: +(lum / pixels).toFixed(3), nonBlack: +(nonBlack / pixels).toFixed(5), nonWhite: +(nonWhite / pixels).toFixed(5) });
  if (!r.cpu.length) break;
}
writeJson(opt.out ?? `out/probe-visual/${id}.json`, { id, info, samples, errors: [...pageErrors, ...await page.evaluate(() => ref.errors ?? [])] });
console.log(opt.out ?? `out/probe-visual/${id}.json`);
await br.close(); s.close();
