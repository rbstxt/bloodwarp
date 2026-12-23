// usage: node tools/conform/compare.mjs [--a tw] [--b bw] [--group movie|3d] [--frames 10,60] [ids...]
// TurboWarp-vs-TurboWarp proof: node tools/conform/compare.mjs --a tw --b tw ID
import { serve } from '../ref/server.mjs';
import { corpus, allIds, launch, openProject, runFramesFast, scenarioFor, getState, writeJson, parseArgs, round, root, software } from './common.mjs';
import { stateDiff } from './state.mjs';
import { compareImages } from './images.mjs';
import { encodePng } from './png.mjs';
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
const refHash = createHash('sha1').update(readFileSync(root + 'tools/ref/page.js')).update(readFileSync(root + 'tools/ref/build.mjs')).digest('hex').slice(0, 8);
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
    ent.state = stateDiff(ca.states[f], cb.states[f]) ?? 'identical';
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
  for (const f of framesWanted) console.log(`   f${f} share>8 ${frames[f].screenshot.shareOver8 ?? frames[f].screenshot.error} apart ${frames[f].screenshot.shareApart} mean ${frames[f].screenshot.meanDiff} state ${JSON.stringify(frames[f].state).slice(0, 160)}`);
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
