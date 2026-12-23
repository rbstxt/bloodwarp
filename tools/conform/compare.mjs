// usage: node tools/conform/compare.mjs [--a tw] [--b bw] [--group movie|3d] [--frames 10,60] [ids...]
// TurboWarp-vs-TurboWarp proof: node tools/conform/compare.mjs --a tw --b tw ID
import { serve } from '../ref/server.mjs';
import { corpus, allIds, launch, openProject, runFramesFast, scenarioFor, getState, writeJson, parseArgs, round, root, software } from './common.mjs';
import { pngFromDataURL, encodePng } from './png.mjs';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const { opt, pos } = parseArgs();
const A = opt.a ?? 'tw', B = opt.b ?? 'bw';
const ids = pos.length ? pos : opt.group ? corpus[opt.group] : allIds;
const seed = +(opt.seed ?? 1);
// One browser, one page at a time: the pages of big projects take hundreds of MB each.
const server = await serve(), browser = await launch();
// TurboWarp's answers never change (virtual clock, fixed seed), so they are kept in out/tw-cache.
const refHash = createHash('sha1').update(readFileSync(root + 'tools/ref/page.js')).digest('hex').slice(0, 8);
const tag = (k, v) => typeof v === 'number' && !Number.isFinite(v) ? 'num:' + v : v;
async function capture(engine, id, framesWanted) {
  const sc = scenarioFor(id), key = createHash('sha1').update(JSON.stringify([refHash, seed, framesWanted, sc])).digest('hex').slice(0, 12);
  const file = `${root}out/tw-cache/${id}-${key}.json.gz`;
  if (engine === 'tw' && !opt.fresh && existsSync(file)) return JSON.parse(gunzipSync(readFileSync(file)));
  let page;
  try {
    const maxFrame = Math.max(...framesWanted), o = await openProject(browser, server, engine, id, { virtual: true, seed });
    page = o.page;
    await page.evaluate(() => ref.flag());
    const r = await runFramesFast(page, maxFrame, sc, { gpu: true, startFrame: 1, shotsAt: framesWanted, statesAt: framesWanted });
    const states = r.states, errors = [...o.errors, ...await page.evaluate(() => ref.errors ?? [])];
    states[maxFrame] ??= await getState(page);
    const out = { engine, id, info: o.info, frames: r.frames, shots: r.shots, states, errors, exception: null };
    if (engine === 'tw' && r.frames.length >= maxFrame) { mkdirSync(root + 'out/tw-cache', { recursive: true }); writeFileSync(file, gzipSync(JSON.stringify(out, tag))); }
    return JSON.parse(JSON.stringify(out, tag));
  } catch (e) { return { engine, id, errors: [String(e).slice(0, 500)], exception: String(e).slice(0, 500), shots: {}, states: {}, frames: [] }; }
  finally { await page?.close().catch(() => {}); }
}
function compareImages(a0, b0) {
  const a = pngFromDataURL(a0), b = pngFromDataURL(b0);
  if (a.width !== b.width || a.height !== b.height) return { error: `dimension mismatch ${a.width}x${a.height} vs ${b.width}x${b.height}` };
  let max = 0, total = 0, differing = 0; const diff = Buffer.alloc(a.width * a.height * 4);
  for (let i = 0; i < a.data.length; i += 4) {
    let pd = 0;
    for (let c = 0; c < 4; c++) { const d = Math.abs(a.data[i + c] - b.data[i + c]); pd = Math.max(pd, d); total += d; max = Math.max(max, d); }
    if (pd > 8) differing++;
    diff[i] = Math.min(255, pd * 8); diff[i + 1] = Math.max(0, 80 - pd * 4); diff[i + 2] = 0; diff[i + 3] = 255;
  }
  return { maxDiff: max, meanDiff: round(total / (a.data.length), 5), pixelsOver8: differing, shareOver8: round(differing / (a.width * a.height), 6), identical: differing === 0, diff: { width: a.width, height: a.height, data: diff } };
}
function valEq(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));
  // Bloodwarp stores "12" as 12 when the text is exactly how the number prints; Scratch code cannot tell.
  if (typeof a !== typeof b && ['number', 'string'].includes(typeof a) && ['number', 'string'].includes(typeof b)) return String(a) === String(b);
  return JSON.stringify(a) === JSON.stringify(b);
}
function firstDiff(a, b, path = '$') {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return { path: path + '.length', a: a.length, b: b.length };
    for (let i = 0; i < Math.max(a.length, b.length); i++) { const r = firstDiff(a[i], b[i], `${path}[${i}]`); if (r) return r; }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])]) { const r = firstDiff(a[k], b[k], path + '.' + k); if (r) return r; }
    return null;
  }
  return valEq(a, b) ? null : { path, a, b };
}
// Different state or a script error fails the run, and so does a picture with more than this share of
// pixels off by over 8 levels.
const allowed = +(opt.allow ?? 0.01);
let failures = 0;
const report = { a: A, b: B, seed, projects: {}, note: 'virtual clock and deterministic Math.random seed on both sides' };
async function one(id) {
  const sc = scenarioFor(id);
  const framesWanted = String(opt.frames ?? '').split(',').filter(Boolean).map(Number);
  if (!framesWanted.length) framesWanted.push(...new Set((sc.compareOffsets ?? [0, 30, 90]).map(o => Math.max(1, (sc.loadingEnd ?? 1) + o))));
  const ca = await capture(A, id, framesWanted), cb = await capture(B, id, framesWanted);
  const frames = {};
  let firstFrame = null, firstItem = null;
  mkdirSync(`out/compare/${id}`, { recursive: true });
  for (const f of framesWanted) {
    const ent = {};
    if (ca.shots[f] && cb.shots[f]) {
      ent.screenshot = compareImages(ca.shots[f], cb.shots[f]);
      if (ent.screenshot.diff) { writeFileSync(`out/compare/${id}/${f}-${A}-${B}-diff.png`, encodePng(ent.screenshot.diff)); ent.screenshot.diffFile = `out/compare/${id}/${f}-${A}-${B}-diff.png`; delete ent.screenshot.diff; }
    } else ent.screenshot = { error: 'missing shot' };
    ent.state = firstDiff(ca.states[f], cb.states[f]) ?? 'identical';
    frames[f] = ent;
  }
  for (const f of [...framesWanted].sort((x, y) => x - y)) {
    if (firstFrame != null) break;
    if (frames[f].state !== 'identical') { firstFrame = f; firstItem = 'state ' + frames[f].state.path; }
    else if (frames[f].screenshot && frames[f].screenshot.identical === false) { firstFrame = f; firstItem = 'screenshot'; }
    else if (frames[f].screenshot?.error) { firstFrame = f; firstItem = 'screenshot ' + frames[f].screenshot.error; }
  }
  report.projects[id] = { framesWanted, frames, firstDifferingFrame: firstFrame, firstDifferingItem: firstItem, errors: { [A]: ca.errors, [B]: cb.errors }, deterministicIdentical: firstFrame == null && !ca.errors.length && !cb.errors.length };
  console.log(`${id}\t${report.projects[id].deterministicIdentical ? 'IDENTICAL' : 'DIFFER'}\tfirst=${firstFrame ?? '-'} ${firstItem ?? ''}`);
  for (const f of framesWanted) console.log(`   f${f} share>8 ${frames[f].screenshot.shareOver8 ?? frames[f].screenshot.error} mean ${frames[f].screenshot.meanDiff} state ${JSON.stringify(frames[f].state).slice(0, 160)}`);
  for (const [n, c] of [[A, ca], [B, cb]]) if (c.errors.length) console.log(`   ${n} errors(${c.errors.length}): ${c.errors[0].slice(0, 300)}`);
  if (cb.errors.length || framesWanted.some(f => frames[f].state !== 'identical' || !(frames[f].screenshot.shareOver8 <= allowed))) {
    // Its picture is read exactly on the border between two pixels, where each GPU rounds its own way.
    if (software && sc.needsGpu && !cb.errors.length) console.log(`${id}\tNOT JUDGED without a GPU: ${sc.needsGpu}`);
    else { failures++; console.log(`${id}\tFAIL`); }
  }
  if (opt.shots) for (const f of framesWanted) for (const [n, c] of [[A, ca], [B, cb]]) if (c.shots[f]) writeFileSync(`out/compare/${id}/${f}-${n}.png`, Buffer.from(c.shots[f].split(',')[1], 'base64'));
}
for (const id of ids) await one(id);
await browser.close(); server.close();
const outFile = opt.out ?? `out/compare/${A}-${B}${ids.length === 1 ? '-' + ids[0] : ''}.json`;
writeJson(outFile, report);
console.log(`wrote ${outFile}`);
if (failures) { console.log(`${failures} of ${ids.length} failed`); process.exitCode = 1; }
