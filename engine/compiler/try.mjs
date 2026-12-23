// コンパイラ単体の確認: 全作品を変換し、wasmの検証と所要時間・未対応ブロックを出す
import fs from 'fs';
const root = new URL('../../', import.meta.url).pathname;
const mod = new WebAssembly.Module(fs.readFileSync(root + 'dist/bwc.wasm'));
const ids = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(root + 'corpus').filter(d => /^\d+$/.test(d));
for (const id of ids) {
  const e = new WebAssembly.Instance(mod, {}).exports; e.__wasm_call_ctors?.();
  const src = fs.readFileSync(`${root}corpus/${id}/project.json`);
  try {
    const t0 = performance.now(); const p = e.bwc_alloc(src.length) >>> 0; new Uint8Array(e.memory.buffer).set(src, p);
    const c = e.bwc_parse(p, src.length) >>> 0; const t1 = performance.now(); e.bwc_emit(c, 1 << 20); const t2 = performance.now();
    const r = new Uint32Array(e.memory.buffer, c, 14), b = i => new Uint8Array(e.memory.buffer, r[i], r[i + 1]).slice();
    const w = b(0), info = JSON.parse(new TextDecoder().decode(b(4)));
    fs.mkdirSync(root + 'out/wasm', { recursive: true }); fs.writeFileSync(`${root}out/wasm/${id}.wasm`, w);
    let ok = 'ok'; try { new WebAssembly.Module(w); } catch (x) { ok = x.message; }
    console.log(id, `parse ${(t1 - t0).toFixed(0)}ms emit ${(t2 - t1).toFixed(1)}ms wasm ${(w.length / 1024).toFixed(0)}KB image ${(r[3] / 1e6).toFixed(1)}MB scripts ${info.scripts.length} unsup [${info.unsupported}] ${ok}`);
  } catch (x) { console.log(id, 'FAIL', x.message, new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.__blood_last_trap_ptr?.() >>> 0 || 0, 200)).split('\0')[0]); }
}
