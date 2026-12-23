// usage: node tools/conform/bench.mjs [--engine tw|bw|both] [--group movie|3d] [--reps 3] [--steady 90] [ids...]
import { serve } from '../ref/server.mjs';
import { corpus, allIds, launch, openProject, runFramesFast, scenarioFor, getState, getErrors, median, quantile, sum, round, writeJson, parseArgs } from './common.mjs';
import { pngFromDataURL } from './png.mjs';

const { opt, pos } = parseArgs();
const engineOpt = opt.engine ?? 'tw';
const engines = engineOpt === 'both' ? ['tw', 'bw'] : [engineOpt];
const ids = pos.length ? pos : opt.group ? corpus[opt.group] : allIds;
const reps = +(opt.reps ?? 3), seed = +(opt.seed ?? 1);
const virtual = opt.virtual === undefined ? true : !(opt.virtual === 'false' || opt.virtual === false);
if (!ids?.length) throw new Error('no projects selected');

function stats(a) {
  const v = a.filter(x => x != null);
  return { median: round(median(v)), p95: round(quantile(v, .95)), max: round(v.length ? Math.max(...v) : null), sum: round(sum(v), 2), n: v.length };
}
function imageStats(dataUrl) {
  const im = pngFromDataURL(dataUrl), colors = new Set(); let nonBlack = 0, nonWhite = 0, lum = 0;
  for (let i = 0; i < im.data.length; i += 4) {
    const r = im.data[i], g = im.data[i + 1], b = im.data[i + 2];
    colors.add((r << 16) | (g << 8) | b); lum += .2126 * r + .7152 * g + .0722 * b;
    if (r + g + b > 24) nonBlack++; if (r + g + b < 741) nonWhite++;
  }
  const pixels = im.width * im.height;
  return { width: im.width, height: im.height, colors: colors.size, meanLuma: round(lum / pixels, 2), nonBlack: round(nonBlack / pixels, 4), nonWhite: round(nonWhite / pixels, 4), uniform: colors.size <= 2 };
}
async function measure(engine, id, rep) {
  const s = await serve(); let br;
  try {
    br = await launch();
    const sc = scenarioFor(id), started = Date.now();
    const steadyFrames = +(opt.steady ?? sc.benchSteadyFrames ?? 90);
    const { page, info, errors: pageErrors } = await openProject(br, s, engine, id, { virtual, seed });
    await page.evaluate(() => ref.flag());
    const loadingEnd = Math.max(1, +(sc.loadingEnd ?? 1));
    const first = await runFramesFast(page, loadingEnd, sc, { gpu: true, startFrame: 1 });
    const steadyStart = loadingEnd + 1, steadyEnd = loadingEnd + steadyFrames;
    const shotFrames = [...new Set([steadyStart, steadyStart + Math.floor((steadyFrames - 1) / 2), steadyEnd])];
    const second = await runFramesFast(page, steadyFrames, sc, { gpu: true, startFrame: steadyStart, shotsAt: shotFrames });
    const state = await getState(page).catch(e => null);
    const refErrors = await getErrors(page).catch(e => []);
    const visuals = {};
    for (const f of shotFrames) if (second.shots[f]) visuals[f] = imageStats(second.shots[f]);
    const shot = second.shots[steadyEnd] ?? await page.evaluate(() => ref.shot()).catch(() => null);
    const visual = shot ? imageStats(shot) : null;
    if (visual && !visuals[steadyEnd]) visuals[steadyEnd] = visual;
    const missing = Math.max(0, loadingEnd - first.frames.length) + Math.max(0, steadyFrames - second.frames.length);
    const errors = [...pageErrors, ...refErrors];
    const noRenderEvidence = !Object.values(visuals).some(v => v && !v.uniform);
    const failed = !state?.length || missing || errors.length || noRenderEvidence;
    return {
      engine, id, repetition: rep, ok: !failed, wall_ms: Date.now() - started,
      failReasons: [!state?.length && 'no-state', missing && 'incomplete-stepping', errors.length && 'page-or-compile-error', noRenderEvidence && 'blank-or-missing-render'].filter(Boolean),
      errors, scenarioConfidence: sc.confidence ?? 'missing', loadingEnd,
      assetLoad: { fetch_ms: round(info.fetch_ms), project_load_ms: round(info.load_ms), total_ms: round((info.fetch_ms ?? 0) + (info.load_ms ?? 0)) },
      initialLoading: { total_cpu_ms: round(sum(first.frames.map(x => x.cpu ?? 0)), 2), worst_frame_cpu_ms: round(Math.max(0, ...first.frames.map(x => x.cpu ?? 0))), frames: first.frames.length },
      steady: { cpu: stats(second.frames.map(x => x.cpu)), total: stats(second.frames.map(x => x.total)), frames: second.frames.length },
      threadsEnd: second.frames.at(-1)?.threads, visual, visuals,
      raw: opt.raw ? { first, second, state } : undefined
    };
  } catch (e) {
    return { engine, id, repetition: rep, ok: false, failReasons: ['exception'], errors: [String(e).slice(0, 600)] };
  } finally { if (br) await br.close().catch(() => {}); s.close(); }
}
function combine(rs) {
  const vals = fn => rs.filter(r => r.ok).map(fn).filter(x => x != null);
  const one = xs => xs.length ? { median: round(median(xs)), min: round(Math.min(...xs)), max: round(Math.max(...xs)), spread: round((Math.max(...xs) - Math.min(...xs)) / Math.max(1e-9, median(xs)), 3), n: xs.length } : null;
  return {
    asset_ms: one(vals(r => r.assetLoad?.total_ms)), initial_total_cpu_ms: one(vals(r => r.initialLoading?.total_cpu_ms)), initial_worst_cpu_ms: one(vals(r => r.initialLoading?.worst_frame_cpu_ms)),
    steady_cpu_median_ms: one(vals(r => r.steady?.cpu?.median)), steady_cpu_p95_ms: one(vals(r => r.steady?.cpu?.p95)), steady_cpu_max_ms: one(vals(r => r.steady?.cpu?.max)), steady_total_median_ms: one(vals(r => r.steady?.total?.median)), steady_total_p95_ms: one(vals(r => r.steady?.total?.p95)), steady_total_max_ms: one(vals(r => r.steady?.total?.max)),
    successful: rs.filter(r => r.ok).length, failed: rs.filter(r => !r.ok).length
  };
}
const results = [];
for (const id of ids) {
  for (let rep = 1; rep <= reps; rep++) for (const engine of engines) {
    const r = await measure(engine, id, rep); results.push(r);
    console.error(`${engine} ${id} rep${rep}: ${r.ok ? 'ok' : 'FAILED ' + r.failReasons.join(',')}`);
  }
}
const byProject = {};
for (const id of ids) {
  const ent = byProject[id] = { engines: {}, ratios: {}, inconclusive: [] };
  for (const engine of engines) ent.engines[engine] = combine(results.filter(r => r.id === id && r.engine === engine));
  const a = ent.engines.tw, b = ent.engines.bw;
  if (a && b) for (const [name, aa, bb] of [['asset', a.asset_ms, b.asset_ms], ['initial_total_cpu', a.initial_total_cpu_ms, b.initial_total_cpu_ms], ['steady_cpu_median', a.steady_cpu_median_ms, b.steady_cpu_median_ms], ['steady_cpu_p95', a.steady_cpu_p95_ms, b.steady_cpu_p95_ms], ['steady_total_median', a.steady_total_median_ms, b.steady_total_median_ms]]) {
    ent.ratios[name] = aa?.median && bb?.median ? round(aa.median / bb.median, 3) : null;
    if ((aa?.spread ?? 0) > .25 || (bb?.spread ?? 0) > .25) ent.inconclusive.push(`${name}: repetition spread too large (tw ${aa?.spread}, bw ${bb?.spread})`);
  }
}
const output = { provisional: true, note: 'collected while other agents may share this machine; timing is provisional', options: { engines, ids, reps, steadyFrames: opt.steady ?? 'scenario-or-90', seed, virtual }, byProject, results };
const outFile = opt.out ?? `out/bench/${opt.group ?? (ids.length === 1 ? ids[0] : 'all')}-${engines.join('-')}.json`;
writeJson(outFile, output);
const cols = ['project', 'engine', 'asset ms', 'init CPU', 'init worst', 'steady med', 'steady p95', 'steady max', 'total med', 'total p95', 'total max', 'ok'];
console.log(cols.join('\t'));
for (const id of ids) for (const engine of engines) {
  const x = byProject[id].engines[engine];
  console.log([id, engine, x.asset_ms?.median ?? '-', x.initial_total_cpu_ms?.median ?? '-', x.initial_worst_cpu_ms?.median ?? '-', x.steady_cpu_median_ms?.median ?? '-', x.steady_cpu_p95_ms?.median ?? '-', x.steady_cpu_max_ms?.median ?? '-', x.steady_total_median_ms?.median ?? '-', x.steady_total_p95_ms?.median ?? '-', x.steady_total_max_ms?.median ?? '-', `${x.successful}/${x.successful + x.failed}`].join('\t'));
}
for (const id of ids) for (const engine of engines) {
  const x = byProject[id].engines[engine], warnings = [];
  for (const [label, v] of [['asset', x.asset_ms], ['initial', x.initial_total_cpu_ms], ['steady-median', x.steady_cpu_median_ms], ['steady-p95', x.steady_cpu_p95_ms]]) if ((v?.spread ?? 0) > .25) warnings.push(`${label} spread ${v.spread}`);
  if (warnings.length) console.log(`${id}\t${engine}\tSPREAD-WARNING\t${warnings.join('; ')}; repetition spread is too large for a firm timing conclusion`);
}
if (engines.length === 2) for (const id of ids) console.log(`${id}\tspeedup-tw-ms-per-bw-ms asset=${byProject[id].ratios.asset}\tinitial=${byProject[id].ratios.initial_total_cpu}\tsteady-med=${byProject[id].ratios.steady_cpu_median}\tsteady-p95=${byProject[id].ratios.steady_cpu_p95}${byProject[id].inconclusive.length ? '\tINCONCLUSIVE ' + byProject[id].inconclusive.join('; ') : ''}`);
console.log(`wrote ${outFile}`);
