// どちらのエンジンでも使えるCPUプロファイル。usage: node tools/ref/prof.mjs <page.html> <warmup frames> <frames> id...
import { launch } from '../conform/common.mjs'; import { serve } from './server.mjs';
const [page0, warm, n, ...ids] = process.argv.slice(2);
const s = await serve();
const br = await launch();
for (const id of ids) {
  const page = await br.newPage({ viewport: { width: 480, height: 360 } }); page.on('pageerror', e => console.log('ERR', String(e).slice(0, 200)));
  await page.goto(`http://127.0.0.1:${s.address().port}/${page0}`); await page.evaluate(id => ref.load(id, { virtual: true }), id);
  await page.evaluate(async () => { ref.flag(); await ref.step(20); ref.key(' ', true); ref.mouse(240, 180, true); await ref.step(4); ref.key(' ', false); ref.mouse(240, 180, false); });
  await page.evaluate(k => ref.step(k, { budget: 8000 }), +warm);
  const c = await page.context().newCDPSession(page); await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 200 }); await c.send('Profiler.start');
  const r = await page.evaluate(k => ref.step(k, { budget: 5000 }), +n); const { profile } = await c.send('Profiler.stop');
  const self = {}; const by = new Map(profile.nodes.map(x => [x.id, x])); let tot = 0;
  profile.samples.forEach((x, i) => { const f = by.get(x).callFrame, k = (f.functionName || '(anon)') + (f.url.startsWith('wasm') ? ' [wasm]' : ''); const d = profile.timeDeltas[i]; tot += d; self[k] = (self[k] ?? 0) + d; });
  console.log(id, 'frames', r.cpu.length, 'ms/frame', (r.cpu.reduce((a, b) => a + b, 0) / r.cpu.length).toFixed(2));
  console.log('  ' + Object.entries(self).sort((a, b) => b[1] - a[1]).slice(0, 18).map(([k, v]) => `${k.replace(/blood\$bwrt_bwrt\.|\$[0-9a-f]{32}\S*/g, '')} ${(v / tot * 100).toFixed(1)}%`).join(', '));
  // CALLERS=regex : who (outside the runtime) asked for that work
  if (process.env.CALLERS) {
    const re = new RegExp(process.env.CALLERS), up = new Map(), out = {};
    for (const x of profile.nodes) for (const c of x.children ?? []) up.set(c, x.id);
    profile.samples.forEach((x, i) => { if (!re.test(by.get(x).callFrame.functionName)) return; const path = []; for (let q = up.get(x); q && path.length < 5; q = up.get(q)) { const f = by.get(q).callFrame.functionName.replace(/blood\$bwrt_bwrt\.|\$[0-9a-f]{32}.*/g, ''); path.push(f); if (!/^(rt_|blood|[a-z_]+$)/.test(f)) break; } const k = path.join(' < '); out[k] = (out[k] ?? 0) + profile.timeDeltas[i]; });
    for (const [k, v] of Object.entries(out).sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`   ${(v / tot * 100).toFixed(1)}%  ${k}`);
  }
  await page.close();
}
await br.close(); s.close();
