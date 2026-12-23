// 旗を押した直後(作品内の読み込み)のプロファイル。usage: node tools/ref/profload.mjs <page.html> <秒> id...  指定秒までに進めたフレーム数も出す
import { launch } from '../conform/common.mjs'; import { serve } from './server.mjs';
const [page0, sec, ...ids] = process.argv.slice(2);
const s = await serve();
const br = await launch();
for (const id of ids) {
  const page = await br.newPage({ viewport: { width: 480, height: 360 } }); page.on('pageerror', e => console.log('ERR', String(e).slice(0, 200)));
  await page.goto(`http://127.0.0.1:${s.address().port}/${page0}`); await page.evaluate(id => ref.load(id, { virtual: true }), id);
  const c = await page.context().newCDPSession(page); await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 500 }); await c.send('Profiler.start');
  const cpu = await page.evaluate(async sec => { ref.flag(); const all = []; let sum = 0; while (sum < sec * 1000) { const r = await ref.step(1); all.push(r.cpu[0]); sum += r.cpu[0]; await new Promise(r => setTimeout(r)); } return all; }, +sec);
  const { profile } = await c.send('Profiler.stop'), self = {}, by = new Map(profile.nodes.map(x => [x.id, x])); let tot = 0;
  profile.samples.forEach((x, i) => { const f = by.get(x).callFrame, k = (f.functionName || '(anon)') + (f.url.startsWith('wasm') ? ' [wasm]' : ''); if (/^\((idle|program)/.test(k)) return; const d = profile.timeDeltas[i]; tot += d; self[k] = (self[k] ?? 0) + d; });
  console.log(id, 'frames', cpu.length, 'first ms', cpu.slice(0, 8).map(x => x.toFixed(0)).join(' '), 'max', Math.max(...cpu).toFixed(0));
  console.log('  ' + Object.entries(self).sort((a, b) => b[1] - a[1]).slice(0, 22).map(([k, v]) => `${k.replace(/blood\$bwrt_bwrt\.|\$[0-9a-f]{32}\S*/g, '')} ${(v / tot * 100).toFixed(1)}%`).join(', '));
  await page.close();
}
await br.close(); s.close();
