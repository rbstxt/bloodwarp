// usage: node tools/conform/explore.mjs [--frames 600] <id...>
// Plays a project in TurboWarp and BloodWarp with the same keys and clicks, and names the first frame
// where the sprites differ. It reaches the parts of a project a green flag alone does not.
import { serve } from '../ref/server.mjs';
import { launch, openProject, parseArgs, allIds } from './common.mjs';
import { stateDiff } from './state.mjs';
import { compareImages } from './images.mjs';

const { opt, pos } = parseArgs(), CHUNK = 10, chunks = Math.ceil(+(opt.frames ?? 600) / CHUNK);
const server = await serve(), browser = await launch();
const keys = [' ', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'd', 'w', 'a', 's', 'Enter', '1', 'e'];
const spots = [[240, 180], [240, 260], [120, 180], [360, 180], [240, 100], [60, 320], [420, 320], [420, 40]];
// What happens before chunk c: a key held for one chunk, or a click, in turns.
function inputs(c) {
  const out = [];
  if (c < 3) return out;
  const k = c - 3, turn = k >> 1, on = k % 2 === 0;
  if (turn % 2 === 0) out.push(['key', keys[(turn >> 1) % keys.length], on]);
  else out.push(['mouse', ...spots[(turn >> 1) % spots.length], on]);
  return out;
}
const open = async (e, id) => { const { page, errors } = await openProject(browser, server, e, id, { virtual: true, seed: 1 }); await page.evaluate(() => ref.flag()); return { page, errors }; };
const step = (p, n) => p.page.evaluate(async n => { for (let left = n, i = 0; left > 0 && i < 40; i++) left -= (await ref.step(left, { gpu: false, budget: 5000 })).cpu.length; }, n);
const state = p => p.page.evaluate(() => ref.state(true));
const act = (p, c) => p.page.evaluate(list => { for (const [kind, ...args] of list) ref[kind](...args); }, inputs(c));
const both = (ps, f) => Promise.all(ps.map(f));

async function one(id) {
  const started = Date.now(); let pages = [], line = '', failed = false, worst = 0, at = 0;
  try {
    pages = [await open('tw', id), await open('bw', id)];
    let c = 0, found = null;
    for (; c < chunks && Date.now() - started < 240000; c++) {
      await both(pages, p => act(p, c)); await both(pages, p => step(p, CHUNK));
      found = stateDiff(...await both(pages, state));
      if (found) break;
      if (c % 10 === 9) { const d = compareImages(...await both(pages, p => p.page.evaluate(() => ref.shot()))); if (d.shareApart > worst) { worst = d.shareApart; at = (c + 1) * CHUNK; } }
    }
    const errors = pages[1].errors.concat(await pages[1].page.evaluate(() => ref.errors ?? []));
    line = `same through frame ${c * CHUNK}`;
    if (found) {
      // Once more from the start, one frame at a time near the difference.
      await both(pages, p => p.page.close()); pages = [await open('tw', id), await open('bw', id)];
      for (let k = 0; k < c; k++) { await both(pages, p => act(p, k)); await both(pages, p => step(p, CHUNK)); }
      await both(pages, p => act(p, c));
      line = `differs by frame ${(c + 1) * CHUNK} ${JSON.stringify(found).slice(0, 200)}`;
      for (let f = 1; f <= CHUNK; f++) {
        await both(pages, p => step(p, 1));
        const [a, b] = await both(pages, state), d = stateDiff(a, b);
        if (d) { const i = +(/^\$\[(\d+)\]/.exec(d.path)?.[1] ?? -1); line = `differs at frame ${c * CHUNK + f} ${a[i]?.name ?? ''}${a[i]?.clone ? '*' : ''} ${JSON.stringify(d).slice(0, 200)}`; break; }
      }
      failed = true;
    }
    if (worst > 0.01) failed = true;
    if (errors.length) { failed = true; line += ` errors ${errors.slice(0, 3).join(' | ').slice(0, 400)}`; }
  } catch (e) { failed = true; line = 'stopped: ' + String(e).slice(0, 300); }
  await Promise.all(pages.map(p => p.page.close().catch(() => {})));
  console.log(`${id}\t${failed ? 'LOOK' : 'ok'}\t${line}\tpicture ${worst} at ${at}\t${Math.round((Date.now() - started) / 1000)}s`);
  return failed;
}
let failures = 0;
for (const id of pos.length ? pos : allIds) failures += await one(id);
await browser.close(); server.close();
process.exitCode = failures ? 1 : 0;
