// Probe state evolution: node tools/conform/probe_state.mjs ID --every 25 --frames 500
import { serve } from '../ref/server.mjs';
import { launch, parseArgs, openProject, writeJson } from './common.mjs';
const { opt, pos } = parseArgs(); const id = pos[0], frames = +(opt.frames ?? 500), every = +(opt.every ?? 25);
const s = await serve(), br = await launch(); const { page, info, errors } = await openProject(br, s, 'tw', id, { virtual: true, seed: 1 });
await page.evaluate(() => ref.flag());
const samples=[];let done=0;
while(done<frames){const n=Math.min(every,frames-done);const r=await page.evaluate(n=>ref.step(n,{gpu:false,budget:10000}),n);done+=r.cpu.length;const state=await page.evaluate(()=>ref.state());samples.push({frame:done,cpu:r.cpu,threads:r.threads,state});const log=state.find(t=>t.name==='Stage')?.vars?.find(v=>v[0]==='log')?.[1];if(opt.stoplog&&String(log).includes(opt.stoplog))break;if(!r.cpu.length)break}
const out=opt.out??`out/probe-state/${id}.json`;writeJson(out,{id,info,samples,errors,refErrors:await page.evaluate(()=>ref.errors)});console.log(out);
await br.close();s.close();
