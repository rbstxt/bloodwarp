// Probe helper: node tools/conform/probe_input.mjs ID --spec '20:key:space:down,25:key:space:up,...' --shots 30,60,...
import { serve } from '../ref/server.mjs';
import { launch, parseArgs, openProject, applyAction } from './common.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const { opt, pos } = parseArgs();
const id = pos[0];
const frames = +(opt.frames ?? 180), out = opt.out ?? `out/probe-input/${id}`;
const shots = String(opt.shots ?? '30,60,120,180').split(',').filter(Boolean).map(Number);
const actions = String(opt.spec ?? '').split(',').filter(Boolean).map(x => {
  const [frame, type, a, b] = x.split(':');
  return type === 'key' ? { frame: +frame, type, key: a, down: b !== 'up' } : type === 'click' ? { frame: +frame, type, x: +a, y: +b } : { frame: +frame, type, x: +a, y: +b, down: true };
});
const s = await serve(), br = await launch();
const { page, info, errors } = await openProject(br, s, 'tw', id, { virtual: true, seed: 1 });
await page.evaluate(() => ref.flag());
mkdirSync(out, { recursive: true });
for (let f = 1; f <= frames; f++) {
  for (const a of actions) if (a.frame === f) await applyAction(page, a);
  await page.evaluate(() => ref.step(1, { gpu: true, budget: 10000 }));
  if (shots.includes(f)) writeFileSync(`${out}/${f}.png`, Buffer.from((await page.evaluate(() => ref.shot())).split(',')[1], 'base64'));
}
writeFileSync(`${out}/state.json`, JSON.stringify({ info, state: await page.evaluate(() => ref.state()), errors: await page.evaluate(() => ref.errors), pageErrors: errors }, null, 2));
await br.close(); s.close();
