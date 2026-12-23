// usage: node run.mjs [--virtual] [--frames N] [--shots 1,60,300] [--out DIR] id...
import { launch } from '../conform/common.mjs'; import { serve } from './server.mjs'; import { mkdirSync, writeFileSync } from 'node:fs';
const A = process.argv.slice(2), opt = k => { const i = A.indexOf(k); return i < 0 ? null : A.splice(i, 2)[1]; }, has = k => { const i = A.indexOf(k); return i >= 0 && A.splice(i, 1).length; };
const frames = +(opt('--frames') ?? 300), shots = (opt('--shots') ?? '').split(',').filter(Boolean).map(Number), out = opt('--out') ?? 'out/ref', virtual = !!has('--virtual'), start = !!has('--start'), page_ = opt('--page') ?? 'tools/ref/index.html';
export const med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
const s = await serve();
const br = await launch();
for (const id of A) { const page = await br.newPage({ viewport: { width: 480, height: 360 } }); const logs = []; page.on('pageerror', e => logs.push(String(e).slice(0, 200)));
  try { await page.goto(`http://127.0.0.1:${s.address().port}/${page_}`); const info = await page.evaluate(([id, virtual]) => ref.load(id, { virtual }), [id, virtual]); await page.evaluate(() => ref.flag()); if (start) await page.evaluate(() => { ref.step(20); ref.key(' ', true); ref.mouse(240, 180, true); ref.step(4); ref.key(' ', false); ref.mouse(240, 180, false); });
    const cpu = [], total = []; let done = 0; const t0 = Date.now(); if (shots.length) mkdirSync(`${out}/${id}`, { recursive: true });
    for (const stop of [...shots.filter(x => x < frames), frames]) { while (done < stop && Date.now() - t0 < +(process.env.CAP ?? 12000)) { const r = await page.evaluate(n => ref.step(n, { gpu: true, budget: 3000 }), stop - done); done += r.cpu.length; cpu.push(...r.cpu); total.push(...r.total); info.threads = r.threads; } if (shots.includes(stop)) writeFileSync(`${out}/${id}/${stop}.png`, Buffer.from((await page.evaluate(() => ref.shot())).split(',')[1], 'base64')); }
    const tail = cpu.slice(-Math.ceil(cpu.length / 3)), tt = total.slice(-Math.ceil(total.length / 3)); mkdirSync(out, { recursive: true }); writeFileSync(`${out}/${id}.json`, JSON.stringify({ id, ...info, cpu, total, logs, errors: await page.evaluate(() => ref.errors) }));
    console.log(JSON.stringify({ id, load: Math.round(info.load_ms), fps: info.framerate, size: info.size.join('x'), n: cpu.length, first5: cpu.slice(0, 5).map(Math.round), sum: Math.round(cpu.reduce((a, b) => a + b, 0)), tail_cpu: +med(tail).toFixed(2), tail_total: +med(tt).toFixed(2), p95: +[...tt].sort((a, b) => a - b)[Math.floor(tt.length * .95)].toFixed(1), threads: info.threads, gpu: /Apple/.test(info.renderer) ? 'metal' : info.renderer, logs: logs.slice(0, 2) }));
  } catch (e) { console.log(id, 'FAILED', String(e).slice(0, 300), logs.slice(0, 2)); } await page.close(); }
await br.close(); s.close();
