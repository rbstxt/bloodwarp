import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { serve } from '../ref/server.mjs';

const req = createRequire(new URL('../ref/package.json', import.meta.url));
export const { chromium } = req('playwright-core');
export const root = new URL('../../', import.meta.url).pathname;
export const corpus = JSON.parse(readFileSync(root + 'tools/corpus/projects.json', 'utf8'));
export const allIds = Object.values(corpus).flat();
export const scenarios = existsSync(root + 'tools/conform/scenarios.json') ? JSON.parse(readFileSync(root + 'tools/conform/scenarios.json', 'utf8')) : {};

export function parseArgs(argv = process.argv.slice(2)) {
  const opt = {}, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq >= 0) opt[a.slice(2, eq)] = a.slice(eq + 1);
    else if (!['capture', 'virtual', 'raw', 'shots', 'fresh', 'gpu'].includes(a.slice(2)) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) opt[a.slice(2)] = argv[++i];
    else opt[a.slice(2)] = true;
  }
  return { opt, pos };
}
// CHROME, else on a Mac the newest headless shell Playwright has downloaded, else Playwright's own choice.
const mac = process.platform === 'darwin';
// SOFT=1 draws without the GPU, as CI does.
export const software = !mac || !!process.env.SOFT;
export const chromeExe = () => process.env.CHROME ?? (!software ? execSync('ls -d ~/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-mac*/headless_shell | tail -1', { shell: '/bin/sh' }).toString().trim() : undefined);
export const launch = () => chromium.launch({ executablePath: chromeExe(), args: ['--autoplay-policy=no-user-gesture-required', '--ignore-gpu-blocklist',
  ...(!software ? ['--use-angle=metal', '--enable-gpu'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])] });
export function pagePath(engine) {
  if (engine === 'tw') return 'tools/ref/index.html';
  if (engine === 'bw') return 'web/index.html?headless';
  throw new Error(`unknown engine ${engine}`);
}
export async function openProject(browser, server, engine, id, { virtual = false, seed = 1 } = {}) {
  const page = await browser.newPage({ viewport: { width: 480, height: 360 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e).slice(0, 500)));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/${pagePath(engine)}`);
    const info = await page.evaluate(([id, virtual, seed]) => ref.load(id, { virtual, seed }), [id, virtual, seed]);
    return { page, info, errors };
  } catch (e) {
    await page.close().catch(() => {});
    throw e;
  }
}
export function scenarioFor(id) {
  return scenarios.projects?.[id] ?? { loadingEnd: 1, actions: [], confidence: 'missing' };
}
export async function applyAction(page, a) {
  if (a.type === 'key' || a.key) await page.evaluate(([key, down]) => ref.key(key, down), [a.key, a.down !== false]);
  else if (a.type === 'mouse' || a.x !== undefined) await page.evaluate(([x, y, down]) => ref.mouse(x, y, down), [a.x ?? 240, a.y ?? 180, !!a.down]);
  else if (a.type === 'click') {
    await page.evaluate(([x, y]) => { ref.mouse(x, y, true); }, [a.x ?? 240, a.y ?? 180]);
    await page.evaluate(([x, y]) => { ref.mouse(x, y, false); }, [a.x ?? 240, a.y ?? 180]);
  }
}
export async function stepOne(page, frame, scenario, gpu = true) {
  for (const a of scenario.actions ?? []) if (+a.frame === frame) await applyAction(page, a);
  const r = await page.evaluate(gpu => ref.step(1, { gpu, budget: 10000 }), gpu);
  return { frame, cpu: r.cpu[0] ?? null, total: r.total[0] ?? null, threads: r.threads, frames: r.cpu.length };
}
export async function runFrames(page, count, scenario, { gpu = true, startFrame = 1, shotsAt = [], statesAt = [] } = {}) {
  const frames = [], shots = {}, states = {};
  for (let f = startFrame; f < startFrame + count; f++) {
    const r = await stepOne(page, f, scenario, gpu); frames.push(r);
    if (shotsAt.includes(f)) shots[f] = await page.evaluate(() => ref.shot());
    if (statesAt.includes(f)) states[f] = await page.evaluate(() => ref.state(true));
    if (!r.frames) break;
  }
  return { frames, shots, states };
}

export async function runFramesFast(page, count, scenario, { gpu = true, startFrame = 1, shotsAt = [], statesAt = [], chunk = 100 } = {}) {
  const frames = [], shots = {}, states = {}, end = startFrame + count;
  const actions = [...(scenario.actions ?? [])].sort((a, b) => +a.frame - +b.frame);
  let frame = startFrame;
  while (frame < end) {
    while (actions.length && +actions[0].frame < frame) actions.shift();
    while (actions.length && +actions[0].frame === frame) await applyAction(page, actions.shift());
    const nextAction = actions.length ? +actions[0].frame : Infinity;
    const nextCapture = [...shotsAt, ...statesAt].filter(x => x >= frame).sort((a, b) => a - b)[0] ?? Infinity;
    const limit = Math.min(end, nextAction, nextCapture === Infinity ? Infinity : nextCapture + 1, frame + chunk);
    const n = limit - frame;
    if (n <= 0) { frame++; continue; }
    const r = await page.evaluate(([n, gpu]) => ref.step(n, { gpu, budget: 30000 }), [n, gpu]);
    for (let i = 0; i < r.cpu.length; i++) frames.push({ frame: frame + i, cpu: r.cpu[i] ?? null, total: r.total[i] ?? null, threads: r.threads, frames: 1 });
    frame += r.cpu.length;
    for (const f of shotsAt) if (f < frame && shots[f] == null) shots[f] = await page.evaluate(() => ref.shot());
    for (const f of statesAt) if (f < frame && states[f] == null) states[f] = await page.evaluate(() => ref.state(true));
    if (!r.cpu.length) break;
  }
  return { frames, shots, states };
}

export async function getState(page) { return page.evaluate(() => ref.state(true)); }
export async function getErrors(page) { return page.evaluate(() => ref.errors ?? []); }
export function median(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; }
export function quantile(a, q) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; }
export const sum = a => a.reduce((x, y) => x + y, 0);
export const round = (x, n = 3) => x == null ? null : +x.toFixed(n);
export function writeJson(path, data) { mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true }); writeFileSync(path, JSON.stringify(data, null, 2)); }
export function shotPixels(dataUrl) {
  const b = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  return b;
}
