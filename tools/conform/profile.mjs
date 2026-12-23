// usage: node tools/conform/profile.mjs [--from 30] [--frames 240] [--top 0] <id...>
// Where BloodWarp spends its CPU time: the project's own compiled code, the runtime, the host, drawing.
import { serve } from '../ref/server.mjs';
import { launch, openProject, parseArgs, allIds } from './common.mjs';

const { opt, pos } = parseArgs(), from = +(opt.from ?? 30), frames = +(opt.frames ?? 240), top = +(opt.top ?? 0);
const server = await serve(), browser = await launch();
const kind = ({ functionName: name, url }) => {
  if (/rt\.wasm/.test(url)) return 'runtime';
  if (/^wasm:|wasm-function/.test(url) || /^wasm-function/.test(name)) return 'code';
  if (/web\/render\//.test(url)) return 'draw';
  if (name === '(idle)' || name === '(program)' || name === '(root)' || name === 'readPixels') return null;
  if (name === '(garbage collector)') return 'gc';
  return url ? 'host' : 'browser';
};
for (const id of pos.length ? pos : allIds) {
  try {
    const { page } = await openProject(browser, server, 'bw', id, { virtual: true, seed: 1 });
    await page.evaluate(async n => { ref.flag(); for (let i = 0; i < n; i += 10) await ref.step(10, { gpu: true }); }, from);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 250 }); await cdp.send('Profiler.start');
    const cpu = await page.evaluate(async n => { const out = [], start = new Event('x').timeStamp; while (out.length < n && new Event('x').timeStamp - start < 30000) out.push(...(await ref.step(10, { gpu: true })).cpu); return out; }, frames);
    const { profile } = await cdp.send('Profiler.stop'), nodes = new Map(profile.nodes.map(n => [n.id, n.callFrame])), sum = {}, by = {};
    profile.samples.forEach((s, i) => {
      const f = nodes.get(s), k = kind(f), ms = profile.timeDeltas[i] / 1000 / cpu.length;
      if (!k) return;
      sum[k] = (sum[k] ?? 0) + ms;
      const name = `${k} ${f.functionName.slice(0, 60)}:${f.columnNumber}`;
      by[name] = (by[name] ?? 0) + ms;
    });
    const all = Object.values(sum).reduce((a, b) => a + b, 0), share = k => `${k} ${(sum[k] ?? 0).toFixed(2)} (${Math.round(100 * (sum[k] ?? 0) / all)}%)`;
    console.log(`${id}\tms/frame ${all.toFixed(2)}\t${['code', 'runtime', 'host', 'draw', 'browser', 'gc'].map(share).join('\t')}`);
    for (const [k, v] of Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`   ${v.toFixed(3)} ${k}`);
    await page.close();
  } catch (e) { console.log(`${id}\tstopped: ${String(e).slice(0, 200)}`); process.exitCode = 1; }
}
await browser.close(); server.close();
