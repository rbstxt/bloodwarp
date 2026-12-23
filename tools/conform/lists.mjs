// usage: node tools/conform/lists.mjs <id> <frame> : full contents of every list on both engines, first difference of each.
import { serve } from '../ref/server.mjs';
import { launch, openProject } from './common.mjs';
const [id, frame] = process.argv.slice(2);
const s = await serve(), br = await launch();
const run = async engine => {
  let page;
  try {
    ({ page } = await openProject(br, s, engine, id, { virtual: true, seed: 1 }));
    await page.evaluate(() => ref.flag());
    await page.evaluate(n => ref.step(n, { gpu: false, budget: 40000 }), +frame);
    const js = engine === 'tw'
      ? '(()=>{const o=[];for(const t of ref.vm.runtime.targets)for(const v of Object.values(t.variables))if(v.type==="list")o.push([t.getName()+"/"+v.name,v.value.map(x=>typeof x+":"+x).join("\\n")]);return o})()'
      : '(()=>{const o=[];for(const t of ref.player.runtime.targets)for(const v of t.info.lists||[])o.push([t.name+"/"+v.name,t.readListItems(v).map(x=>typeof x+":"+x).join("\\n")]);return o})()';
    return new Map(await page.evaluate(js));
  } finally { await page?.close(); }
};
const a = await run('tw'), b = await run('bw');
await br.close(); s.close();
const strip = x => x?.replace(/^\w+:/, '');
for (const [k, v] of a) {
  const x = v.split('\n'), y = (b.get(k) ?? '').split('\n');
  let n = 0, first = -1;
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (strip(x[i]) !== strip(y[i])) { n++; if (first < 0) first = i; }
  if (n) console.log(`${k}: tw ${x.length} bw ${y.length}, ${n} differ, first #${first + 1}: tw ${x[first]?.slice(0, 60)} bw ${y[first]?.slice(0, 60)}`);
}
