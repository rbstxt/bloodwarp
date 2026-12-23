// usage: node tools/conform/alldiff.mjs [case...] : lists every differing variable, by name.
import { serve } from '../ref/server.mjs';
import { launch, openProject } from './common.mjs';
import { readdirSync, existsSync, readFileSync } from 'node:fs';
const root = new URL('../../tests/projects/', import.meta.url).pathname;
const pos = process.argv.slice(2);
const cases = pos.length ? pos : readdirSync(root).filter(x => x !== 'smoke' && existsSync(root + x + '/project.json')).sort();
const show = v => JSON.stringify(v, (k, x) => typeof x === 'number' && (!Number.isFinite(x) || Object.is(x, -0)) ? 'num:' + (Object.is(x, -0) ? '-0' : x) : x)?.slice(0, 160);
async function one(name) {
  const meta = JSON.parse(readFileSync(root + name + '/test.json', 'utf8'));
  const got = {};
  for (const engine of ['tw', 'bw']) {
    const s = await serve(), br = await launch();
    try {
      const { page, errors } = await openProject(br, s, engine, '../tests/projects/' + name, { virtual: true, seed: meta.seed ?? 1 });
      await page.evaluate(() => ref.flag());
      await page.evaluate(n => ref.step(n, { gpu: false, budget: 20000 }), meta.frames ?? 8);
      // JSON would lose NaN and -0, so tag them on the page.
      got[engine] = { st: await page.evaluate(() => ref.state()), errors: [...errors, ...await page.evaluate(() => ref.errors ?? [])] };
    } finally { await br.close().catch(() => {}); s.close(); }
  }
  console.log('== ' + name, got.tw.errors.join('|').slice(0, 300), '/', got.bw.errors.join('|').slice(0, 600));
  const flat = (v, p, out) => {
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && !Array.isArray(v[0])) { out.set(p + '/' + v[0], show(v[1])); return; }
    if (Array.isArray(v)) { out.set(p + '#', String(v.length)); v.forEach((x, i) => flat(x, `${p}[${i}]`.replace(/(vars|lists)\[\d+\]$/, '$1'), out)); return; }
    if (v && typeof v === 'object') { for (const k in v) flat(v[k], p + '.' + k, out); return; }
    out.set(p, show(v));
  };
  const a = new Map(), b = new Map();
  flat(got.tw.st, '', a); flat(got.bw.st, '', b);
  let n = 0;
  for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k) && ++n <= 40) console.log(`  ${k}: tw ${a.get(k)}  bw ${b.get(k)}`);
}
const queue = [...cases];
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await one(queue.shift()); }));
