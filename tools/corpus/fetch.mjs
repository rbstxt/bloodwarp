// 対象作品を corpus/<id>/ に取得する（project.json + assets/）。corpus/ は他人の作品なのでgit管理外。
// usage: node tools/corpus/fetch.mjs [id...]
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
const root = new URL('../../corpus/', import.meta.url).pathname;
const groups = JSON.parse(readFileSync(new URL('./projects.json', import.meta.url)));
const ids = process.argv.slice(2).length ? process.argv.slice(2) : Object.values(groups).flat();
const get = async (url, tries = 4) => { for (let k = 0; ; k++) { try { const r = await fetch(url); if (r.ok) return r; if (r.status < 500 && r.status !== 429) throw Object.assign(new Error(`${r.status} ${url}`), { fatal: true }); } catch (e) { if (e.fatal || k >= tries) throw e; } if (k >= tries) throw new Error('retries ' + url); await new Promise(f => setTimeout(f, 500 << k)); } };
function unzip (b) { // 中央ディレクトリを読む最小のzip展開
  let e = b.length - 22; while (b.readUInt32LE(e) !== 0x06054b50) e--; const out = {}; let p = b.readUInt32LE(e + 16);
  for (let i = b.readUInt16LE(e + 10); i > 0; i--) { const m = b.readUInt16LE(p + 10), cs = b.readUInt32LE(p + 20), n = b.readUInt16LE(p + 28), x = b.readUInt16LE(p + 30), c = b.readUInt16LE(p + 32), o = b.readUInt32LE(p + 42), name = b.toString('utf8', p + 46, p + 46 + n), s = o + 30 + b.readUInt16LE(o + 26) + b.readUInt16LE(o + 28), d = b.subarray(s, s + cs); out[name] = m ? inflateRawSync(d) : d; p += 46 + n + x + c; } return out;
}
async function pool (items, n, f) { const it = items[Symbol.iterator](); await Promise.all(Array.from({ length: n }, async () => { for (const x of it) await f(x); })); }
for (const id of ids) {
  const dir = root + id + '/'; mkdirSync(dir + 'assets', { recursive: true });
  try {
    if (!existsSync(dir + 'project.json')) {
      const meta = await (await get('https://api.scratch.mit.edu/projects/' + id)).json();
      let b = Buffer.from(await (await get(`https://projects.scratch.mit.edu/${id}?token=${meta.project_token}`)).arrayBuffer());
      if (b[0] === 0x50 && b[1] === 0x4b) { const z = unzip(b); for (const [k, v] of Object.entries(z)) if (/^[0-9a-f]{32}\.\w+$/.test(k)) writeFileSync(dir + 'assets/' + k, v); b = z['project.json']; }
      writeFileSync(dir + 'meta.json', JSON.stringify({ id, title: meta.title, author: meta.author?.username, instructions: meta.instructions, description: meta.description }, null, 1)); writeFileSync(dir + 'project.json', b);
    }
    const j = JSON.parse(readFileSync(dir + 'project.json')); const as = [...new Set(j.targets.flatMap(t => [...t.costumes, ...t.sounds]).map(a => a.md5ext ?? `${a.assetId}.${a.dataFormat}`))]; let miss = 0;
    await pool(as.filter(a => !existsSync(dir + 'assets/' + a)), 16, async a => { try { writeFileSync(dir + 'assets/' + a, Buffer.from(await (await get(`https://assets.scratch.mit.edu/internalapi/asset/${a}/get/`)).arrayBuffer())); } catch { miss++; } });
    console.log(id, 'ok', as.length, 'assets', miss, 'missing');
  } catch (e) { console.log(id, 'FAILED', e.message); }
}
