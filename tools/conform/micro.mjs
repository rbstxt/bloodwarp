// usage: node tools/conform/micro.mjs [--engine tw|bw] [--capture] [case...]
import { serve } from '../ref/server.mjs';
import { launch, openProject, parseArgs, writeJson } from './common.mjs';
import { readdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

// "random" as a list position uses our own random numbers, so these results cannot match.
const ignored = name => /random/.test(name);
const { opt, pos } = parseArgs();
const engine = opt.engine ?? 'tw';
const root = new URL('../../tests/projects/', import.meta.url).pathname;
const cases = pos.length ? pos : readdirSync(root).filter(x => x !== 'smoke' && existsSync(root + x + '/project.json') && existsSync(root + x + '/test.json')).sort();
function encode(v) {
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return { $number: 'NaN' };
    if (v === Infinity) return { $number: 'Infinity' };
    if (v === -Infinity) return { $number: '-Infinity' };
    if (Object.is(v, -0)) return { $number: '-0' };
    return v;
  }
  if (Array.isArray(v)) return v.map(encode);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]));
  return v;
}
function diff(a, b, path = '$') {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return { path: path + '.length', a: a.length, b: b.length };
    for (let i = 0; i < a.length; i++) { const d = diff(a[i], b[i], `${path}[${i}]`); if (d) return d; }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])]) { const d = diff(a[k], b[k], path + '.' + k); if (d) return d; }
    return null;
  }
  return JSON.stringify(a) === JSON.stringify(b) ? null : { path, a, b };
}
async function runCase(name) {
  const meta = JSON.parse(readFileSync(root + name + '/test.json', 'utf8'));
  const frames = +(opt.frames ?? meta.frames ?? 8), seed = +(opt.seed ?? meta.seed ?? 1);
  let page;
  try {
    const { page: opened, info, errors: pageErrors } = await openProject(br, s, engine, '../tests/projects/' + name, { virtual: true, seed });
    page = opened;
    await page.evaluate(keys => { ref.flag(); for (const key of keys) ref.key(key, true); }, meta.keys ?? []);
    const stepped = await page.evaluate(([n]) => ref.step(n, { gpu: false, budget: 20000 }), [frames]);
    const state = await page.evaluate(looks => ref.state(looks), !!meta.looks);
    const errors = [...pageErrors, ...await page.evaluate(() => ref.errors ?? [])];
    return { name, frames, stepped: stepped.cpu.length, state, encodedState: encode(state.map(t => ({ ...t, vars: t.vars.filter(([name]) => !ignored(name)) }))), errors, info };
  } catch (e) { return { name, errors: [String(e).slice(0, 800)], encodedState: null, state: null, frames, stepped: 0 }; }
  finally { await page?.close().catch(() => {}); }
}
const s = await serve(), br = await launch();
let failures = 0;
for (const name of cases) {
  const r = await runCase(name);
  if (opt.capture) {
    if (engine !== 'tw') throw new Error('expected values may only be captured with --engine tw');
    writeFileSync(root + name + '/expected.json', JSON.stringify({ frames: r.frames, state: r.encodedState, capturedWith: 'TurboWarp pinned tools/ref', seed: +(opt.seed ?? JSON.parse(readFileSync(root + name + '/test.json', 'utf8')).seed ?? 1) }, null, 2));
    console.log(`${name}\tCAPTURED${r.errors.length ? ` (errors!) ${r.errors.join(' | ').slice(0, 300)}` : ''}`);
    if (r.errors.length) failures++;
    continue;
  }
  const ep = root + name + '/expected.json';
  if (!existsSync(ep)) { console.log(`${name}\tFAIL\tmissing expected.json`); failures++; continue; }
  const expected = JSON.parse(readFileSync(ep, 'utf8'));
  const d = r.encodedState && diff(expected.state, r.encodedState);
  const ok = !d && !r.errors.length && r.stepped === r.frames;
  console.log(`${name}\t${ok ? 'PASS' : 'FAIL'}${d ? '\t' + JSON.stringify(d).slice(0, 500) : ''}${r.errors.length ? '\terrors: ' + r.errors.join(' | ').slice(0, 300) : ''}${r.stepped !== r.frames ? `\tstepped ${r.stepped}/${r.frames}` : ''}`);
  if (!ok) failures++;
}
await br.close(); s.close();
writeJson(`out/micro/${engine}.json`, { engine, cases, failures, capture: !!opt.capture, time: new Date().toISOString() });
process.exitCode = failures ? 1 : 0;
