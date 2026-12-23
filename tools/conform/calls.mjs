// usage: node tools/conform/calls.mjs [--from 30] [--frames 20] [--top 30] <id...>
// Which runtime functions the compiled project calls, how often per frame, from where, and with what kinds of values.
import { serve } from '../ref/server.mjs';
import { launch, openProject, parseArgs, allIds } from './common.mjs';

const { opt, pos } = parseArgs(), from = +(opt.from ?? 30), frames = +(opt.frames ?? 20), top = +(opt.top ?? 30);
const server = await serve(), browser = await launch();
const watch = () => {
  const real = WebAssembly.instantiate, seen = self.__calls = new Map();
  self.__counting = false;
  const kind = v => typeof v !== 'bigint' ? (typeof v === 'number' && v !== v ? 'nan' : 'n') : (v &= 0xffffffffffffffffn, v < 0xfff9000000000000n ? 'num' : v < 0xfffa000000000000n ? 'bool' : 'text');
  let turn = 0;
  WebAssembly.instantiate = (source, imports) => {
    const next = {};
    for (const [m, fs] of Object.entries(imports ?? {})) {
      next[m] = {};
      for (const [k, f] of Object.entries(fs)) next[m][k] = typeof f !== 'function' || !/^rt_/.test(k) ? f : (...a) => {
        if (self.__counting) {
          const key = `${k}(${a.map(kind)})`, e = seen.get(key) ?? seen.set(key, { n: 0, at: {} }).get(key);
          e.n++;
          if (++turn % 37 === 0) { const l = (new Error().stack.split('\n')[2] ?? '').replace(/^\s*at /, '').replace(/\(?wasm:.*?wasm-function/, '').slice(0, 70); e.at[l] = (e.at[l] ?? 0) + 1; }
        }
        return f(...a);
      };
    }
    return real.call(WebAssembly, source, next);
  };
};
for (const id of pos.length ? pos : allIds) {
  try {
    const context = await browser.newContext({ viewport: { width: 480, height: 360 } });
    await context.addInitScript(watch);
    const { page } = await openProject({ newPage: () => context.newPage() }, server, 'bw', id, { virtual: true, seed: 1 });
    const out = await page.evaluate(async ([from, n]) => {
      ref.flag();
      for (let i = 0; i < from; i += 10) await ref.step(10);
      self.__counting = true;
      for (let i = 0; i < n; i += 10) await ref.step(10);
      return [...self.__calls].map(([k, v]) => [k, v.n / n, Object.entries(v.at).sort((a, b) => b[1] - a[1]).slice(0, 3)]).sort((a, b) => b[1] - a[1]);
    }, [from, frames]);
    console.log(`${id}\t${Math.round(out.reduce((s, x) => s + x[1], 0))} calls/frame`);
    for (const [k, n, at] of out.slice(0, top)) console.log(`   ${n.toFixed(0).padStart(7)} ${k}   ${at.map(([l, c]) => `${l} x${c}`).join(' | ')}`);
    await context.close();
  } catch (e) { console.log(`${id}\tstopped: ${String(e).slice(0, 200)}`); process.exitCode = 1; }
}
await browser.close(); server.close();
