// ランダムなプロジェクトを本物のTurboWarpと自作コンパイラで走らせ、出力リストを突き合わせる
// usage: node fuzz.mjs [seed] [件数] [大きさ] [num]   num: 数値の代入とifが続く形を多く作る(batch.blood用)
import fs from 'fs'; import { createRequire } from 'module'; import { mock, fill } from './mockrt.mjs';
const root = new URL('../../../', import.meta.url).pathname, req = createRequire(import.meta.url);
const quiet = console.warn; console.warn = console.info = () => {}; const VM = req(root + 'tools/ref/dist/vm.cjs');
const bwc = new WebAssembly.Module(fs.readFileSync(root + 'dist/bwc.wasm'));
let s = +(process.argv[2] ?? 1), rnd = () => (s = s * 48271 % 2147483647) / 2147483647, ri = n => Math.floor(rnd() * n), pick = a => a[ri(a.length)];
const lits = ['0', '1', '-1', '2', '3', '10', '0.5', '-2.5', '1.5', '100', '1e3', '1.0', '007', '-0', '', ' ', 'abc', 'ABC', 'true', 'false', 'Infinity', '-Infinity', 'NaN', '0x10', '1e400', ' 5 ', '9007199254740993', '0.1', '0.30000000000000004', '1e-7', '1e21', '123456789012345678', 'last', 'apple', '4294967297', '\t', 'é', 'É', '😀x', '5', '0.000001', '1e-6', '.5', '5.', '+3', '-', '1_0'];
const numeric = process.argv[5] === 'num';
export function gen(n) {
  let id = 0; const blocks = {}; const V = ['a', 'b', 'c', 'n'], Ls = ['L', 'M'], params = ['p', 'q'];
  const lit = () => [1, [10, pick(lits)]], B = (o, inputs = {}, fields = {}, x = {}) => { const k = 'b' + id++; blocks[k] = { opcode: o, next: null, parent: null, inputs, fields, shadow: false, topLevel: false, ...x }; return k; };
  const numop = ['operator_add', 'operator_subtract', 'operator_multiply', 'operator_divide', 'operator_mod'], fn = ['abs', 'floor', 'ceiling', 'sqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'ln', 'log', 'e ^', '10 ^'];
  const E = (d, pr) => { const k = numeric && rnd() < .93 ? (d <= 0 ? pick([1, 1, 1, 2]) : pick([1, 1, 2, 3, 3, 4, 9])) : d <= 0 ? ri(3) : ri(16); let b;
    if (k === 0) return lit(); if (k === 1) b = pr && rnd() < .6 ? B('argument_reporter_string_number', {}, { VALUE: [pick(params), null] }) : B('data_variable', {}, { VARIABLE: [pick(V), '']}); else if (k === 2) return [1, [4, String(ri(8))]];
    else if (k < 8) b = B(pick(numop), { NUM1: E(d - 1, pr), NUM2: E(d - 1, pr) }); else if (k === 8) b = B('operator_mathop', { NUM: E(d - 1, pr) }, { OPERATOR: [pick(fn), null] }); else if (k === 9) b = B('operator_round', { NUM: E(d - 1, pr) });
    else if (k < 12) b = B('data_itemoflist', { INDEX: E(d - 1, pr) }, { LIST: [pick([...Ls, 'K']), ''] }); else if (k === 12) b = B('operator_join', { STRING1: E(d - 1, pr), STRING2: E(d - 1, pr) }); else if (k === 13) b = B('operator_letter_of', { LETTER: E(d - 1, pr), STRING: E(d - 1, pr) });
    else if (k === 14) b = pick([() => B('operator_length', { STRING: E(d - 1, pr) }), () => B('data_itemnumoflist', { ITEM: E(d - 1, pr) }, { LIST: [pick(Ls), ''] }), () => B('data_lengthoflist', {}, { LIST: [pick(Ls), ''] })])(); else return C(d - 1, pr);
    return [3, b, [10, '']]; };
  const C = (d, pr) => { const k = numeric && rnd() < .95 ? pick([0, 1, 2, 5, 6, 6]) : d <= 0 ? ri(3) : ri(8); let b; if (k < 5) b = B(pick(['operator_lt', 'operator_gt', 'operator_equals', 'operator_equals']), { OPERAND1: E(d - 1, pr), OPERAND2: E(d - 1, pr) }); else if (k === 5) b = B('operator_not', { OPERAND: C(d - 1, pr) }); else if (k === 6) b = B(pick(['operator_and', 'operator_or']), { OPERAND1: C(d - 1, pr), OPERAND2: C(d - 1, pr) }); else b = pick([() => B('operator_contains', { STRING1: E(d - 1, pr), STRING2: E(d - 1, pr) }), () => B('data_listcontainsitem', { ITEM: E(d - 1, pr) }, { LIST: [pick(Ls), ''] })])(); return [2, b]; };
  const seq = a => { a.forEach((k, i) => { while (blocks[k].next) k = blocks[k].next; blocks[k].next = a[i + 1] ?? null; }); return a[0]; };
  const at = () => [1, [7, String(1 + ri(5))]], word = () => rnd() < .4 ? lit() : E(2);
  // 決まった番号に書いては読む、構造体のようなリストの使い方
  const R = pr => { const L = pick(['L', 'M', 'K', 'K']), get = () => [3, B('data_itemoflist', { INDEX: at() }, { LIST: [L, ''] }), [10, '']], put = x => L === 'K' ? B('data_replaceitemoflist', { INDEX: rnd() < .8 ? at() : E(1, pr), ITEM: x }, { LIST: [L, ''] }) : pick([() => B('data_replaceitemoflist', { INDEX: at(), ITEM: x }, { LIST: [L, ''] }), () => B('data_addtolist', { ITEM: x }, { LIST: [L, ''] })])(); const two = () => [3, B(pick(numop), { NUM1: rnd() < .7 ? get() : E(1, pr), NUM2: get() }), [10, '']];
    return seq([...(L !== 'K' && rnd() < .4 ? [B('data_deletealloflist', {}, { LIST: [L, ''] })] : []), ...Array.from({ length: 2 + ri(5) }, () => pick([() => put(word()), () => put(get()), () => put(two()), () => B('data_addtolist', { ITEM: pick([get, two])() }, { LIST: ['out', ''] }), () => B('data_setvariableto', { VALUE: pick([get, two])() }, { VARIABLE: [pick(V), ''] }), () => B('data_addtolist', { ITEM: [2, B(pick(['operator_equals', 'operator_lt']), { OPERAND1: pick([get, two])(), OPERAND2: pick([lit, get])() })] }, { LIST: ['out', ''] })])())]); };
  const S = (d, pr) => { if (rnd() < .12) return R(pr); const k = numeric && rnd() < .8 ? pick(d > 0 ? [4, 5, 5, 10, 11, 11, 12] : [4, 4, 5]) : ri(d > 0 ? 14 : 10); const o = x => B('data_addtolist', { ITEM: x }, { LIST: ['out', ''] });
    if (k < 4) return o(E(3, pr)); if (k === 4) return B('data_setvariableto', { VALUE: E(3, pr) }, { VARIABLE: [pick(V), ''] }); if (k === 5) return B('data_changevariableby', { VALUE: E(2, pr) }, { VARIABLE: [pick(V), ''] });
    if (k === 6) return B('data_replaceitemoflist', { INDEX: E(1, pr), ITEM: E(2, pr) }, { LIST: [pick(Ls), ''] }); if (k === 7) return pick([() => B('data_addtolist', { ITEM: E(2, pr) }, { LIST: [pick(Ls), ''] }), () => B('data_insertatlist', { INDEX: E(1, pr), ITEM: E(1, pr) }, { LIST: [pick(Ls), ''] }), () => B('data_deleteoflist', { INDEX: rnd() < .3 ? [1, [10, 'last']] : E(1, pr) }, { LIST: [pick(Ls), ''] })])();
    if (k === 8) return o(C(3, pr)); if (k === 9) return pr ? o(E(2, pr)) : B('procedures_call', { A: E(2), Q: C(1) }, {}, { mutation: { tagName: 'mutation', children: [], proccode: pick(['f %s %b', 'g %s %b']), argumentids: '["A","Q"]', warp: 'false' } });
    const sub = () => [2, seq(Array.from({ length: 1 + ri(3) }, () => S(d - 1, pr)))];
    if (k === 10) return B('control_if', { CONDITION: C(2, pr), SUBSTACK: sub() }); if (k === 11) return B('control_if_else', { CONDITION: C(2, pr), SUBSTACK: sub(), SUBSTACK2: sub() });
    if (k === 12) return B('control_repeat', { TIMES: [1, [6, pick(['0', '1', '2', '3', '2.5', '1.4', '-1'])]], SUBSTACK: sub() }); return B('control_for_each', { VALUE: [1, [6, String(ri(4))]], SUBSTACK: sub() }, { VARIABLE: ['n', ''] }); };
  const top = B('event_whenflagclicked', {}, {}, { topLevel: true }); seq([top, ...Array.from({ length: n }, () => S(2, false))]);
  for (const [code, warp] of [['f %s %b', 'true'], ['g %s %b', 'false']]) { const p = B('procedures_prototype', {}, {}, { shadow: true, mutation: { tagName: 'mutation', children: [], proccode: code, argumentids: '["A","Q"]', argumentnames: '["p","q"]', argumentdefaults: '["","false"]', warp } }); const df = B('procedures_definition', { custom_block: [1, p] }, {}, { topLevel: true }); seq([df, ...Array.from({ length: 4 }, () => S(1, true))]); }
  for (const b of Object.values(blocks)) for (const f of ['VARIABLE', 'LIST']) if (b.fields[f]) b.fields[f][1] = 'id_' + b.fields[f][0];
  const vals = k => Array.from({ length: k }, () => rnd() < .5 ? ri(20) - 5 : pick(lits));
  const project = { targets: [{ isStage: true, name: 'Stage', variables: Object.fromEntries(V.map(v => ['id_' + v, [v, pick([0, 1.5, 'x', '7', ''])]])), lists: { id_L: ['L', vals(6)], id_M: ['M', Array.from({ length: 5 }, () => ri(100) / 4)], id_K: ['K', rnd() < .5 ? vals(ri(5)) : Array.from({ length: ri(6) }, () => ri(100) / 4)], id_out: ['out', []] }, broadcasts: {}, blocks, comments: {}, currentCostume: 0, costumes: [{ name: 'c', assetId: 'cd21514d0531fdffb22204e0ec5ed84a', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', dataFormat: 'svg', rotationCenterX: 0, rotationCenterY: 0 }], sounds: [], volume: 100, layerOrder: 0, tempo: 60 }], monitors: [], extensions: [], meta: { semver: '3.0.0', vm: '0.2.0', agent: '' } };
  // 半分は、変数とリストの一部を自分で持つ、クローンできるスプライトの上で動かす(番地がローカル経由になる)
  if (rnd() < .5) {
    const st = project.targets[0], sp = { ...st, isStage: false, name: 'S', variables: {}, lists: {}, broadcasts: {}, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around', layerOrder: 1 };
    for (const v of ['id_b', 'id_c']) { sp.variables[v] = st.variables[v]; delete st.variables[v]; } sp.lists.id_M = st.lists.id_M; delete st.lists.id_M;
    sp.blocks = { ...blocks, zk: { opcode: 'event_whenkeypressed', next: 'zc', parent: null, inputs: {}, fields: { KEY_OPTION: ['z', null] }, shadow: false, topLevel: true }, zc: { opcode: 'control_create_clone_of', next: null, parent: 'zk', inputs: { CLONE_OPTION: [1, 'zm'] }, fields: {}, shadow: false, topLevel: false }, zm: { opcode: 'control_create_clone_of_menu', next: null, parent: 'zc', inputs: {}, fields: { CLONE_OPTION: ['_myself_', null] }, shadow: true, topLevel: false } };
    st.blocks = {}; project.targets.push(sp);
  }
  return project;
}
export async function tw(p, frames = 40) {
  const vm = new VM(); vm.runtime.currentStepTime = 1000 / 30; let err; vm.on('COMPILE_ERROR', (t, e) => { err = e; }); await vm.loadProject(JSON.stringify(p)); vm.greenFlag(); for (let i = 0; i < frames; i++) vm.runtime._step(); if (err) throw err;
  return Object.fromEntries(vm.runtime.targets.flatMap(t => Object.values(t.variables)).filter(v => v.type !== 'broadcast_msg').map(v => [v.name, v.value]));
}
export function bw(p) {
  const e = new WebAssembly.Instance(bwc, {}).exports; e.__wasm_call_ctors?.(); const src = Buffer.from(JSON.stringify(p)), q = e.bwc_alloc(src.length) >>> 0; new Uint8Array(e.memory.buffer).set(src, q);
  const c = e.bwc_parse(q, src.length) >>> 0, m = mock(), base = m.alloc(e.bwc_size(c)); e.bwc_emit(c, base); const r = new Uint32Array(e.memory.buffer, c, 8), b = i => new Uint8Array(e.memory.buffer, r[i], r[i + 1]).slice();
  new Uint8Array(m.memory.buffer).set(b(2), base); const info = JSON.parse(new TextDecoder().decode(b(4))), mod = new WebAssembly.Module(b(0)), I = new WebAssembly.Instance(mod, fill(mod, m)).exports;
  const th = info.scripts.filter(x => x.hat === 'flag').map(x => ({ x, f: x.frame ? m.alloc(x.frame) : 0 })); for (let k = 0; k < 5000 && th.length; k++) if (!I.run(th[0].x.func, info.targets[th[0].x.target].ptr, th[0].f)) th.shift();
  const D = new DataView(m.memory.buffer), o = {}; for (const v of info.targets.flatMap(t => t.variables)) o[v.name] = m.dec(D.getBigInt64(v.addr, true)); for (const v of info.targets.flatMap(t => t.lists)) o[v.name] = m.L(v.addr); return o;
}
// 正準な数字だけの文字列と数値は区別しない
const norm = v => Array.isArray(v) ? v.map(norm) : typeof v === 'string' && String(Number(v)) === v && v !== 'NaN' ? Number(v) : v;
const same = (a, b) => Object.is(a, b) || (a === 0 && b === 0);
const show = (B, id) => { const b = B[id]; if (!b) return '?'; const a = Object.entries(b.inputs).map(([k, v]) => k + '=' + (typeof v[1] === 'string' ? '(' + (/SUBSTACK/.test(k) ? list(B, v[1]) : show(B, v[1])) + ')' : JSON.stringify(v[1]?.[1]))); return b.opcode.replace(/^(operator|data|control|argument_reporter)_/, '') + '[' + Object.values(b.fields).map(f => f[0]).concat(b.mutation?.proccode ?? []).join() + ']' + ' ' + a.join(' '); };
const list = (B, id) => { const r = []; while (id) { r.push(show(B, id)); id = B[id].next; } return r.join(' ; '); };
export function dump (p) { const B = p.targets.at(-1).blocks; return Object.entries(B).filter(([, b]) => b.topLevel).map(([k, b]) => (b.opcode === 'procedures_definition' ? B[b.inputs.custom_block[1]].mutation.proccode + ': ' : 'flag: ') + list(B, b.next)).join('\n  '); }
const differ = async p => { let a, b; a = await tw(p); try { b = bw(p); } catch (x) { return String(x); } for (const n of Object.keys(a)) if (JSON.stringify(norm(a[n])) !== JSON.stringify(norm(b[n]))) return n + ' TW ' + JSON.stringify(a[n]) + ' BW ' + JSON.stringify(b[n]); };
export async function shrink (p) { for (let again = true; again;) { again = false; const B = p.targets.at(-1).blocks; for (const k of Object.keys(B)) { const b = B[k]; if (!b?.next || b.shadow) continue; const q = structuredClone(p), Q = q.targets.at(-1).blocks; Q[k].next = Q[b.next].next; if (await differ(q)) { p = q; again = true; break; } }
  if (!again) for (const k of Object.keys(p.targets.at(-1).blocks)) { const b = p.targets.at(-1).blocks[k]; for (const i of Object.keys(b.inputs)) if (typeof b.inputs[i][1] === 'string' && i !== 'custom_block' && !/SUBSTACK/.test(i)) { for (const lit of [[1, [10, '1']], [1, [10, '']], [1, [10, 'x']]]) { const q = structuredClone(p); q.targets.at(-1).blocks[k].inputs[i] = lit; if (await differ(q)) { p = q; again = true; break; } } if (again) break; } if (again) break; } }
  return p; }
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const N = +(process.argv[3] ?? 200), size = +(process.argv[4] ?? 30); let bad = 0, items = 0, zero = 0;
  for (let k = 0; k < N; k++) { const at = s, p = gen(size); let a, b; try { a = await tw(p); } catch (x) { bad++; if (bad < 4) console.log('TW FAILED', at, String(x.stack ?? x).slice(0, 300)); continue; } try { b = bw(p); } catch (x) { bad++; if (bad < 6) { console.log('CRASH seed', at, String(x).slice(0, 200)); fs.writeFileSync(root + `out/fuzz-${at}.json`, JSON.stringify(p)); } continue; }
    let diff; for (const n of Object.keys(a)) { const x = norm(a[n]), y = norm(b[n]); if (Array.isArray(x)) { items += x.length; if (x.length !== y.length) diff ??= `${n} length ${x.length} ${y.length}`; x.forEach((q, i) => { if (!same(q, y[i])) diff ??= `${n}[${i}] TW ${JSON.stringify(q)} ${q} / BW ${JSON.stringify(y[i])} ${y[i]}`; else if (!Object.is(q, y[i])) zero++; }); } else if (!same(x, y)) diff ??= `${n} TW ${x} / BW ${y}`; }
    if (diff) { bad++; if (bad < 8) { console.log('DIFF seed', at, diff); if (bad < 5) { const m = await shrink(p); console.log('  ' + dump(m) + '\n  L=' + JSON.stringify(m.targets[0].lists.id_L[1]) + ' sprite ' + (m.targets.length > 1) + ' M=' + JSON.stringify(m.targets.at(-1).lists.id_M[1]) + ' vars ' + JSON.stringify(Object.values(m.targets[0].variables)) + '\n  ' + await differ(m)); } fs.writeFileSync(root + `out/fuzz-${at}.json`, JSON.stringify(p)); } } }
  console.log(`${N} projects, ${items} values, ${bad} bad, signed-zero-only ${zero}`); process.exit(bad || !items ? 1 : 0);
}
