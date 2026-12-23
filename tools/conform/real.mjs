// usage: node tools/conform/real.mjs [--frames 75] [--skip 30] [--reps 1] [--limit 6000] [--shard 1/5] [ids...]
// With --reps, each repetition opens fresh pages, the engines take turns going first, and a RESULT line
// per project holds every repetition. Only the frames both engines reached within --limit are compared,
// so a slow engine is never measured on an earlier part of the project than a fast one.
// Real-clock comparison with TurboWarp, one engine at a time so they never share the CPU.
import { appendFileSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { pathToFileURL } from 'node:url';
import { serve } from '../ref/server.mjs';
import { corpus, allIds, launch, openProject, parseArgs, median, quantile, round, writeJson, root } from './common.mjs';

const LOAD_TIMEOUT_MS = 30000;
const LIMIT_MS = 6000;
const PERIOD_MS = 1000 / 30;
const TIME_BOUND_MS = 20;
// A frame reads the clock a few times however little it repeats; below this it made one pass or so.
const REPEATS = 8;

const fmt = (x, digits = 2) => x == null || !Number.isFinite(x) ? '-' : x.toFixed(digits);
const markdownCell = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();

// Per-frame statistics over the frames after `skip`.
export function frameStats(cpu, passes = [], skip = 0) {
  const c = [], p = [];
  for (let i = skip; i < cpu.length; i++) {
    if (cpu[i] == null || !Number.isFinite(cpu[i])) continue;
    c.push(cpu[i]);
    if (passes[i] != null && Number.isFinite(passes[i])) p.push(passes[i]);
  }
  if (!c.length) return { count: 0, cpuMean: null, cpuMedian: null, cpuP95: null, cpuMax: null, passesMean: null, passesMedian: null, passesP95: null };
  return {
    count: c.length,
    cpuMean: round(c.reduce((a, b) => a + b, 0) / c.length, 3),
    cpuMedian: round(median(c), 3),
    cpuP95: round(quantile(c, 0.95), 3),
    cpuMax: round(Math.max(...c), 3),
    passesMean: p.length ? round(p.reduce((a, b) => a + b, 0) / p.length, 3) : null,
    passesMedian: p.length ? round(median(p), 3) : null,
    passesP95: p.length ? round(quantile(p, 0.95), 3) : null,
  };
}

// Pure statistics, table and summary builder. Entries are { id, title, tw, bw };
// an engine measurement has ok, error, the frameStats fields, errors.
export function buildReport(entries) {
  const rows = entries.map(({ id, title, tw, bw }) => {
    let twWaits = false;
    const twOk = !!tw?.ok, bwOk = !!bw?.ok;
    let ratio = null, usesAllTime = false, note = '';
    if (!twOk || !bwOk) {
      const reasons = [];
      if (!twOk) reasons.push(`TurboWarp failed${tw?.error ? `: ${tw.error}` : ''}`);
      if (!bwOk) reasons.push(`BloodWarp failed${bw?.error ? `: ${bw.error}` : ''}`);
      note = reasons.join('; ');
    } else if (tw.cpuMedian == null || bw.cpuMedian == null) {
      note = 'no frames after skip';
    } else {
      usesAllTime = tw.cpuMedian > TIME_BOUND_MS && bw.cpuMedian > TIME_BOUND_MS &&
        tw.passesMedian > REPEATS && bw.passesMedian > REPEATS;
      // TurboWarp repeats a waiting loop until its time is up while BloodWarp stops: less CPU, not a faster project.
      twWaits = !usesAllTime && tw.cpuMedian > TIME_BOUND_MS && tw.passesMedian > REPEATS && bw.passesMedian <= REPEATS;
      if (usesAllTime) {
        // By the millisecond: a slow pass can overrun the frame, and then more of them fit only on paper.
        ratio = (bw.passesMedian / bw.cpuMedian) / (tw.passesMedian / tw.cpuMedian);
        note = `uses all its time; passes/frame ${fmt(tw.passesMedian, 0)} -> ${fmt(bw.passesMedian, 0)}`;
      } else if (bw.cpuMedian > 0) {
        ratio = tw.cpuMedian / bw.cpuMedian;
      } else {
        note = 'BloodWarp median is zero';
      }
    }
    if (twWaits) note = 'TurboWarp spins in a waiting loop';
    const errNotes = [];
    if (twOk && tw.errors?.length) errNotes.push(`TW errors ${tw.errors.length}`);
    if (bwOk && bw.errors?.length) errNotes.push(`BW errors ${bw.errors.length}`);
    if (errNotes.length) note = note ? `${note}; ${errNotes.join('; ')}` : errNotes.join('; ');
    const summary = result => result?.ok
      ? { cpuMean: result.cpuMean, cpuMedian: result.cpuMedian, cpuP95: result.cpuP95, cpuMax: result.cpuMax, passesMedian: result.passesMedian, counted: result.counted }
      : null;
    return {
      id: String(id), title: title || '', usesAllTime, twWaits,
      ok: twOk && bwOk && ratio != null,
      tw: summary(tw), bw: summary(bw),
      ratio, note,
    };
  });
  const ratios = rows.map(row => row.ratio).filter(Number.isFinite);
  const summary = {
    total: rows.length,
    compared: ratios.length,
    failed: rows.filter(row => !row.ok).length,
    medianRatio: ratios.length ? round(median(ratios), 3) : null,
    atLeast2x: ratios.filter(x => x >= 2).length,
    atLeast5x: ratios.filter(x => x >= 5).length,
    below1x: ratios.filter(x => x < 1).length,
  };
  const lines = [
    '### Real-clock comparison',
    '',
    '| id | title | TurboWarp ms (median / p95 / max) | BloodWarp ms (median / p95 / max) | ratio | note |',
    '| --- | --- | ---: | ---: | ---: | --- |',
  ];
  for (const row of rows) {
    const twCell = row.tw ? `${fmt(row.tw.cpuMedian)} / ${fmt(row.tw.cpuP95)} / ${fmt(row.tw.cpuMax)}` : '-';
    const bwCell = row.bw ? `${fmt(row.bw.cpuMedian)} / ${fmt(row.bw.cpuP95)} / ${fmt(row.bw.cpuMax)}` : '-';
    const ratioCell = row.ratio == null ? '-' : `${fmt(row.ratio, 2)}x${row.usesAllTime ? ' (passes)' : ''}`;
    lines.push(`| ${markdownCell(row.id)} | ${markdownCell(row.title || '-')} | ${twCell} | ${bwCell} | ${ratioCell} | ${markdownCell(row.note)} |`);
  }
  lines.push('', 'Ratios compare medians, TurboWarp ms / BloodWarp ms, so one long stall shows under max and not in the ratio; rows marked uses all its time compare passes per millisecond instead. Both engines are measured over the same frames.', '');
  lines.push(`**Summary:** median ratio ${fmt(summary.medianRatio, 2)}x over ${summary.compared} compared projects; at least 2x: ${summary.atLeast2x}; at least 5x: ${summary.atLeast5x}; below 1x: ${summary.below1x}; failed: ${summary.failed}.`);
  return { rows, summary, markdown: lines.join('\n') };
}

function projectTitle(id) {
  try {
    return JSON.parse(readFileSync(`${root}corpus/${id}/meta.json`, 'utf8')).title || '';
  } catch {
    return '';
  }
}

function openWithTimeout(browser, server, engine, id) {
  let expired = false;
  const pending = openProject(browser, server, engine, id, { virtual: false, seed: 1 });
  pending.then(opened => { if (expired) opened.page.close().catch(() => {}); }, () => {});
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new Error(`load timed out after ${LOAD_TIMEOUT_MS} ms`));
    }, LOAD_TIMEOUT_MS);
  });
  return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
}

async function measure(browser, server, engine, id, { frames, skip, limit }) {
  let page;
  const started = Date.now();
  try {
    const opened = await openWithTimeout(browser, server, engine, id);
    page = opened.page;
    const raw = await page.evaluate(async ([maxFrames, periodMs, limitMs]) => {
      const now = () => new Event('x').timeStamp;
      const realDateNow = Date.now.bind(Date);
      let dateCalls = 0;
      Date.now = () => { dateCalls++; return realDateNow(); };
      try {
        ref.flag();
        const start = now();
        const cpu = [], passes = [];
        while (cpu.length < maxFrames && now() - start < limitMs) {
          const t = now();
          dateCalls = 0;
          const unclocked = ref.player?.runtime?.scheduler?.unclocked ?? 0;
          const r = await ref.step(1, { budget: 1e9 });
          cpu.push(r.cpu?.[0] ?? null);
          passes.push(dateCalls + (ref.player?.runtime?.scheduler?.unclocked ?? 0) - unclocked);
          const rest = periodMs - (now() - t);
          if (rest > 0) await new Promise(resolve => setTimeout(resolve, rest));
        }
        const errors = Array.isArray(ref.errors) ? ref.errors.slice(0, 20) : [];
        const threads = ref.vm?.runtime?.threads?.length ?? ref.player?.runtime?.threads?.length ?? null;
        return { cpu, passes, errors, threads };
      } finally {
        Date.now = realDateNow;
      }
    }, [frames, PERIOD_MS, limit]);
    const st = frameStats(raw.cpu, raw.passes, skip);
    const errors = [...opened.errors, ...raw.errors].filter(Boolean).map(e => String(e).slice(0, 500));
    const ok = st.count > 0;
    return {
      engine, id, ok,
      error: ok ? null : (raw.cpu.length <= skip ? `no frames after skip (${raw.cpu.length} stepped)` : 'no CPU samples'),
      errors, stepped: raw.cpu.length, counted: st.count,
      ...st,
      threads: raw.threads, wall_ms: Date.now() - started,
      samples: { cpu: raw.cpu, passes: raw.passes },
    };
  } catch (e) {
    return {
      engine, id, ok: false,
      ...frameStats([]),
      error: String(e?.message ?? e).slice(0, 500),
      errors: [], stepped: 0, counted: 0,
      wall_ms: Date.now() - started,
    };
  } finally {
    if (page) await page.close().catch(() => {});
  }
}

// Share of the counted frames that missed 30 per second.
const late = (m, skip) => {
  const cpu = m.samples?.cpu.slice(skip, skip + m.counted) ?? [];
  return cpu.length ? round(cpu.filter(x => x > PERIOD_MS).length / cpu.length, 3) : null;
};

async function renderer(browser) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'no WebGL';
    });
  } finally { await page.close(); }
}

async function main() {
  const { opt, pos } = parseArgs();
  const frames = +(opt.frames ?? 75), skip = +(opt.skip ?? 30);
  if (!Number.isInteger(frames) || frames < 1) throw new Error('--frames must be a positive integer');
  if (!Number.isInteger(skip) || skip < 0) throw new Error('--skip must be a non-negative integer');
  const reps = +(opt.reps ?? 1), limit = +(opt.limit ?? LIMIT_MS);
  if (!Number.isInteger(reps) || reps < 1) throw new Error('--reps must be a positive integer');
  let ids = pos.length ? pos : opt.group ? corpus[opt.group] : allIds;
  if (opt.shard) {
    const [part, of] = String(opt.shard).split('/').map(Number);
    if (!(part >= 1 && part <= of)) throw new Error('--shard must look like 1/5');
    ids = ids.filter((_, i) => i % of === part - 1);
  }
  if (!ids?.length) throw new Error('no projects selected');
  const server = await serve();
  let browser;
  try {
    browser = await launch();
    const gpu = await renderer(browser);
    console.error(`drawing with ${gpu}`);
    if (opt.gpu && /swiftshader|software|llvmpipe/i.test(gpu)) throw new Error(`no GPU here: ${gpu}`);
    const entries = [];
    for (const id of ids) {
      const title = projectTitle(id);
      const all = [];
      for (let rep = 0; rep < reps; rep++) {
        const got = {};
        for (const engine of rep % 2 ? ['bw', 'tw'] : ['tw', 'bw']) got[engine] = await measure(browser, server, engine, id, { frames, skip, limit });
        if (got.tw.ok && got.bw.ok) {
          const reached = Math.min(got.tw.stepped, got.bw.stepped);
          for (const m of [got.tw, got.bw]) {
            const { count, ...stats } = frameStats(m.samples.cpu.slice(0, reached), m.samples.passes.slice(0, reached), skip);
            Object.assign(m, stats, { counted: count });
          }
        }
        all.push({ ...got, row: buildReport([{ id, title, ...got }]).rows[0] });
      }
      // The repetition in the middle by ratio stands for the project; failed ones go last.
      const order = [...all].sort((a, b) => (a.row.ratio ?? Infinity) - (b.row.ratio ?? Infinity));
      const good = order.filter(x => x.row.ok).length;
      const { tw, bw } = order[good ? Math.floor((good - 1) / 2) : 0];
      if (reps > 1) console.log('RESULT ' + JSON.stringify({ id, cpu: cpus()[0]?.model, gpu, reps: all.map(({ tw, bw, row }) => ({
        ratio: round(row.ratio, 3), passes: row.usesAllTime, waits: row.twWaits, tw: tw.cpuMedian, bw: bw.cpuMedian, twP95: tw.cpuP95, bwP95: bw.cpuP95,
        twLate: late(tw, skip), bwLate: late(bw, skip), twPasses: tw.passesMedian, bwPasses: bw.passesMedian, frames: [tw.counted, bw.counted], errors: [tw.error, bw.error, tw.errors.length, bw.errors.length],
      })) }));
      entries.push({ id, title, tw, bw });
      console.error(`${id} tw ${tw.ok ? `${fmt(tw.cpuMedian)}ms` : `FAILED ${tw.error}`} bw ${bw.ok ? `${fmt(bw.cpuMedian)}ms` : `FAILED ${bw.error}`}`);
    }
    const report = buildReport(entries);
    const outFile = opt.out ?? `out/real/${ids.length === 1 ? ids[0] : 'all'}.json`;
    writeJson(outFile, {
      options: { frames, skip, seed: 1, virtual: false, loadTimeoutMs: LOAD_TIMEOUT_MS, limitMs: limit, periodMs: PERIOD_MS, passesThresholdMs: TIME_BOUND_MS },
      summary: report.summary,
      rows: report.rows,
      projects: Object.fromEntries(entries.map(entry => [entry.id, entry])),
    });
    console.log(report.markdown);
    console.log(`wrote ${outFile}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.markdown + '\n');
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
