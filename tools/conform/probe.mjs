// usage: node tools/conform/probe.mjs <engine> <id> <frames> '<js expression evaluated on the page>' : one-off look inside a run.
import { serve } from '../ref/server.mjs';
import { launch, openProject } from './common.mjs';
const [engine, id, frames, expr] = process.argv.slice(2);
const s = await serve(), br = await launch();
try {
  const { page, errors, info } = await openProject(br, s, engine, id, { virtual: true, seed: 1 });
  page.on('console', m => console.log('console:', m.text().slice(0, 600)));
  page.on('requestfailed', r => console.log('failed', r.url()));
  await page.evaluate(() => ref.flag());
  if (+frames) await page.evaluate(n => ref.step(n, { gpu: false, budget: 40000 }), +frames).catch(e => console.log(String(e).slice(0, 1500)));
  console.log(JSON.stringify(await page.evaluate(expr), null, 1)?.slice(0, 6000));
  const e = [...errors, ...await page.evaluate(() => ref.errors ?? [])]; if (e.length) console.log('errors', e.join('\n').slice(0, 1500));
} finally { await br.close(); s.close(); }
