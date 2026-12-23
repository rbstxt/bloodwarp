// usage: node tools/conform/interpolate.mjs [--frames 90] [--skip 30] [--times 0.25,0.5,0.75,1] [id...]
// The pictures between two steps in TurboWarp and BloodWarp: what they show, and what they cost.
import { serve } from '../ref/server.mjs';
import { launch, openProject, parseArgs, allIds, median } from './common.mjs';
import { compareImages } from './images.mjs';

const { opt, pos } = parseArgs(), frames = +(opt.frames ?? 90), skip = +(opt.skip ?? 30);
const times = String(opt.times ?? '0.25,0.5,0.75,1').split(',').map(Number);
const server = await serve(), browser = await launch();
let failures = 0;
const sum = xs => xs.reduce((a, b) => a + b, 0), ms = x => x.toFixed(3);
for (const id of pos.length ? pos : allIds) {
  const cost = {}, shots = {};
  try {
    for (const e of ['tw', 'bw']) {
      const { page } = await openProject(browser, server, e, id, { virtual: true, seed: 1 });
      await page.evaluate(() => ref.flag());
      await page.evaluate(n => ref.step(n, { gpu: false }), skip);
      const run = await page.evaluate(async ([n, times]) => { const out = []; for (let i = 0; i < 40; i++) await ref.between(times); /* until the code is compiled for good */ for (let i = 0; i < n; i++) { const r = await ref.between(times); out.push([r.step, ...r.draws]); } return out; }, [frames, times]);
      cost[e] = { step: median(run.map(r => r[0])), draws: median(run.map(r => sum(r.slice(1)))), all: median(run.map(sum)) };
      shots[e] = (await page.evaluate(times => ref.between(times, { shots: true }), times)).shots;
      await page.close();
    }
    const apart = times.map((_, i) => compareImages(shots.tw[i], shots.bw[i]).shareApart);
    const bad = Math.max(...apart) > 0.01;
    failures += bad;
    console.log(`${id}\t${bad ? 'LOOK' : 'ok'}\tdraws ${ms(cost.tw.draws)} -> ${ms(cost.bw.draws)} ms (${(cost.tw.draws / Math.max(cost.bw.draws, 0.001)).toFixed(1)}x)\tstep and draws ${ms(cost.tw.all)} -> ${ms(cost.bw.all)} ms (${(cost.tw.all / Math.max(cost.bw.all, 0.001)).toFixed(1)}x)\tpicture ${apart.join(' ')}`);
  } catch (e) { failures++; console.log(`${id}\tLOOK\tstopped: ${String(e).slice(0, 200)}`); }
}
await browser.close(); server.close();
process.exitCode = failures ? 1 : 0;
