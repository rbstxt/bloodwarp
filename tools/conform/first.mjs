// usage: node tools/conform/first.mjs <id> <from> <to> : the first frame where the states differ, with every difference in it.
import { serve } from '../ref/server.mjs';
import { launch, openProject } from './common.mjs';
const [id, from, to] = process.argv.slice(2);
const s = await serve(), br = await launch(), pages = [];
try {
  for (const e of ['tw', 'bw']) { const { page } = await openProject(br, s, e, id, { virtual: true, seed: 1 }); pages.push(page); }
  const step = async n => { const r = []; for (const p of pages) r.push(await p.evaluate(async n => { await ref.step(n, { gpu: false, budget: 30000 }); return ref.state(true).map(t => ({ name: t.name + (t.clone ? '*' : ''), x: t.x, y: t.y, direction: t.direction, size: t.size, costume: t.costume, visible: t.visible, effects: t.effects.join(), ...Object.fromEntries(t.vars.map(v => ['$' + v[0], v[1]])), ...Object.fromEntries(t.lists.map(l => ['#' + l[0], l[1]])) })); }, n)); return r; };
  await Promise.all(pages.map(p => p.evaluate(() => ref.flag())));
  if (+from > 1) await step(+from - 1);
  let f = +from;
  for (; f <= +to; f++) {
    const [a, b] = await step(1), out = [];
    if (a.length !== b.length) out.push(`targets ${a.length} ${b.length}`);
    a.forEach((t, i) => { const q = b[i] ?? {}; for (const k of Object.keys(t)) if (String(t[k]) !== String(q[k])) out.push(`${i} ${t.name} ${k}: tw ${t[k]} bw ${q[k]}`); });
    if (out.length) { console.log(id, 'frame', f, out.length, 'differences'); console.log(out.slice(0, 12).map(x => '   ' + x.slice(0, 160)).join('\n')); break; }
  }
  if (f > +to) console.log(id, 'same through', to);
} finally { await br.close(); s.close(); }
