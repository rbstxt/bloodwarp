// Plain-Node oracle tests for dist/rt.wasm. The oracles here are direct
// transcriptions of the pinned TurboWarp cast/list/math/pen/motion code.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';

const WASM = new URL('../../dist/rt.wasm', import.meta.url);
const bytes = fs.readFileSync(WASM);
const TAG_BOOL = 0xfff9000000000000n;
const TAG_STR = 0xfffa000000000000n;
const LOW32 = 0xffffffffn;
const CTRL = 1024, IO = 2048, CMD = 2560;
const C_STR_SPACE = 12, C_ALLOCATED = 96;

let seed = 0x12345678;
function rnd() {
  seed ^= seed >>> 12; seed ^= seed << 25; seed ^= seed >>> 27;
  seed >>>= 0;
  return seed / 4294967296;
}
function ri(n) { return Math.floor(rnd() * n); }
function choice(a) { return a[ri(a.length)]; }

function f64bits(x) {
  const b = new ArrayBuffer(8);
  new Float64Array(b)[0] = x;
  return new DataView(b).getBigUint64(0, true);
}
function bitsf64(x) {
  const b = new ArrayBuffer(8);
  new DataView(b).setBigUint64(0, BigInt.asUintN(64, x), true);
  return new Float64Array(b)[0];
}
function f32(x) { return Math.fround(x); }
function sameNum(a, b) {
  return Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));
}
function closeish(a, b, eps = 2e-9) {
  return sameNum(a, b) || Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
}

class RT {
  constructor() {
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
    this.e = instance.exports;
    this.e.rt_init();
    this.views();
  }
  // Memory grows whenever the runtime needs it, so views are looked up each time.
  views() {
    if (this.mem === this.e.memory.buffer) return this.v;
    const m = this.mem = this.e.memory.buffer;
    return this.v = { u8: new Uint8Array(m), u16: new Uint16Array(m), u32: new Uint32Array(m), i32: new Int32Array(m), f32v: new Float32Array(m), f64v: new Float64Array(m), u64: new BigUint64Array(m) };
  }
  get u8() { return this.views().u8; }
  get u16() { return this.views().u16; }
  get u32() { return this.views().u32; }
  get i32() { return this.views().i32; }
  get f32v() { return this.views().f32v; }
  get f64v() { return this.views().f64v; }
  get u64() { return this.views().u64; }
  enc(v) {
    if (typeof v === 'number') return f64bits(v);
    if (typeof v === 'boolean') return TAG_BOOL | (v ? 1n : 0n);
    return this.str(v);
  }
  str(s) {
    const v = BigInt.asUintN(64, this.e.rt_str(s.length));
    const p = Number(v & LOW32);
    for (let i = 0; i < s.length; i++) this.u16[(p + 16) / 2 + i] = s.charCodeAt(i);
    return v;
  }
  dec(v) {
    v = BigInt.asUintN(64, v);
    if (v < TAG_BOOL) return bitsf64(v);
    if (v < TAG_STR) return (v & 1n) !== 0n;
    return this.readstr(v);
  }
  readstr(v) {
    const p = Number(BigInt.asUintN(64, v) & LOW32);
    const len = this.u32[p / 4];
    const at = (this.u32[p / 4 + 1] & 0x100) ? this.u32[p / 4 + 4] : p + 16;
    let out = '';
    for (let i = 0; i < len; i++) out += String.fromCharCode(this.u16[at / 2 + i]);
    return out;
  }
  ptr(v) { return Number(BigInt.asUintN(64, v) & LOW32); }
  target() {
    const t = this.e.rt_alloc(256);
    this.f64v[(t + 24) / 8] = 100;
    this.u32[(t + 100) / 4] = 1;
    this.f64v[(t + 128) / 8] = 1;
    this.f64v[(t + 136) / 8] = 66.66;
    this.f64v[(t + 144) / 8] = 100;
    this.f64v[(t + 152) / 8] = 100;
    this.f64v[(t + 160) / 8] = 0;
    this.e.rt_pen_param(t, 0, 66.66);
    return t;
  }
  metrics(costumes) {
    const p = this.e.rt_metrics(costumes.length);
    for (let i = 0; i < costumes.length; i++) {
      const c = costumes[i];
      this.f64v[p / 8 + i * 4 + 0] = c[0];
      this.f64v[p / 8 + i * 4 + 1] = c[1];
      this.f64v[p / 8 + i * 4 + 2] = c[2];
      this.f64v[p / 8 + i * 4 + 3] = c[3];
    }
    return p;
  }
  cmdViews() {
    return {
      lines: this.u32[CMD / 4], lineCount: this.u32[(CMD + 4) / 4], lineCap: this.u32[(CMD + 8) / 4],
      stamps: this.u32[(CMD + 12) / 4], stampCount: this.u32[(CMD + 16) / 4], stampCap: this.u32[(CMD + 20) / 4],
      runs: this.u32[(CMD + 24) / 4], runCount: this.u32[(CMD + 28) / 4], runCap: this.u32[(CMD + 32) / 4],
      cleared: this.u32[(CMD + 36) / 4]
    };
  }
}

// TurboWarp cast/jsexecute oracles.
function isNotActuallyZero(val) {
  if (typeof val !== 'string') return false;
  for (let i = 0; i < val.length; i++) {
    const code = val.charCodeAt(i);
    if ((code >= 48 && code <= 57) || code === 9) return false;
  }
  return true;
}
function plusForCompare(v) {
  let n = +v;
  if (n === 0 && isNotActuallyZero(v)) n = NaN;
  return n;
}
function oracleEq(a, b) {
  if ((typeof a === 'number' && typeof b === 'number' && a === a && b === b) || a === b) return a === b;
  const n1 = +a;
  if (n1 !== n1 || (n1 === 0 && isNotActuallyZero(a))) return ('' + a).toLowerCase() === ('' + b).toLowerCase();
  const n2 = +b;
  if (n2 !== n2 || (n2 === 0 && isNotActuallyZero(b))) return ('' + a).toLowerCase() === ('' + b).toLowerCase();
  return n1 === n2;
}
function oracleLt(a, b) {
  let n1 = +a, n2 = +b;
  if (n1 === 0 && isNotActuallyZero(a)) n1 = NaN;
  else if (n2 === 0 && isNotActuallyZero(b)) n2 = NaN;
  if (n1 !== n1 || n2 !== n2) return ('' + a).toLowerCase() < ('' + b).toLowerCase();
  return n1 < n2;
}
function oracleGt(a, b) {
  let n1 = +a, n2 = +b;
  if (n1 === 0 && isNotActuallyZero(a)) n1 = NaN;
  else if (n2 === 0 && isNotActuallyZero(b)) n2 = NaN;
  if (n1 !== n1 || n2 !== n2) return ('' + a).toLowerCase() > ('' + b).toLowerCase();
  return n1 > n2;
}
function oracleToNumber(v) {
  if (typeof v === 'number') return Number.isNaN(v) ? 0 : v;
  const n = Number(v);
  return Number.isNaN(n) ? 0 : n;
}
function oracleToBoolean(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return !(v === '' || v === '0' || v.toLowerCase() === 'false');
  return Boolean(v);
}
function oracleListFind(list, item) {
  const itemNumber = +item;
  const itemString = ('' + item).toLowerCase();
  if (itemNumber !== itemNumber || (itemNumber === 0 && isNotActuallyZero(item))) {
    for (let i = 0; i < list.length; i++) {
      const value = list[i];
      if (value === item || ('' + value).toLowerCase() === itemString) return i;
    }
    return -1;
  }
  for (let i = 0; i < list.length; i++) {
    const value = list[i];
    const n = +value;
    if (n !== n || (n === 0 && isNotActuallyZero(value))) {
      if (('' + value).toLowerCase() === itemString) return i;
    } else if (n === itemNumber) return i;
  }
  return -1;
}
function oracleListContents(list) {
  for (const x of list) if ((x + '').length !== 1) return list.join(' ');
  return list.join('');
}
function oracleListIndex(index, length) {
  if (index === 'last') return length - 1;
  index = (+index || 0) | 0;
  return index < 1 || index > length ? -1 : index - 1;
}
function oracleMod(n, modulus) {
  let result = n % modulus;
  if (result / modulus < 0) result += modulus;
  return result;
}
function oracleTan(angle) {
  angle %= 360;
  if (angle === -270 || angle === 90) return Infinity;
  if (angle === -90 || angle === 270) return -Infinity;
  return Math.round(Math.tan((Math.PI * angle) / 180) * 1e10) / 1e10;
}
function wrapClamp(x, lo, hi) {
  const range = hi - lo + 1;
  return x - Math.floor((x - lo) / range) * range;
}
function oracleIsInt(v) {
  if (typeof v === 'number') return Number.isNaN(v) || v === Math.floor(v);
  if (typeof v === 'boolean') return true;
  if (typeof v === 'string') return !v.includes('.');
  return false;
}
function oracleRandom(r, a, b) {
  const na = oracleToNumber(a), nb = oracleToNumber(b);
  const low = na <= nb ? na : nb, high = na <= nb ? nb : na;
  if (low === high) return low;
  if (oracleIsInt(a) && oracleIsInt(b)) return low + Math.floor(r * ((high + 1) - low));
  return r * (high - low) + low;
}

// Color oracles.
function hexToRgb(hex) {
  if (hex.startsWith('#')) hex = hex.substring(1);
  const parsed = parseInt(hex, 16);
  if (Number.isNaN(parsed)) return null;
  if (hex.length === 6) return {r: (parsed >> 16) & 255, g: (parsed >> 8) & 255, b: parsed & 255};
  if (hex.length === 3) {
    const r = (parsed >> 8) & 15, g = (parsed >> 4) & 15, b = parsed & 15;
    return {r: (r << 4) | r, g: (g << 4) | g, b: (b << 4) | b};
  }
  return null;
}
function hsvToRgb(hsv) {
  let h = hsv.h;
  if (h < 0 || h >= 360) {
    h %= 360;
    if (h < 0) h += 360;
  }
  const s = Math.max(0, Math.min(hsv.s, 1));
  const v = Math.max(0, Math.min(hsv.v, 1));
  const i = Math.floor(h / 60), f = h / 60 - i;
  const p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  let r, g, b;
  if (i === 1) [r, g, b] = [q, v, p];
  else if (i === 2) [r, g, b] = [p, v, t];
  else if (i === 3) [r, g, b] = [p, q, v];
  else if (i === 4) [r, g, b] = [t, p, v];
  else if (i === 5) [r, g, b] = [v, p, q];
  else [r, g, b] = [v, t, p];
  return {r: Math.floor(r * 255), g: Math.floor(g * 255), b: Math.floor(b * 255)};
}
function rgbToHsv(rgb) {
  const r = rgb.r / 255, g = rgb.g / 255, b = rgb.b / 255;
  const x = Math.min(Math.min(r, g), b), v = Math.max(Math.max(r, g), b);
  let h = 0, s = 0;
  if (x !== v) {
    const f = r === x ? g - b : g === x ? b - r : r - g;
    const i = r === x ? 3 : g === x ? 5 : 1;
    h = (i - f / (v - x)) * 60;
    if (h === 360) h = 0;
    s = (v - x) / v;
  }
  return {h, s, v};
}
function penColorModel(color) {
  let r, g, b, transparency;
  if (typeof color === 'string' && color.charCodeAt(0) === 35) {
    const rgb = hexToRgb(color) || {r: 0, g: 0, b: 0};
    ({r, g, b} = rgb);
    transparency = 0;
  } else {
    const decimal = oracleToNumber(color);
    const a = (decimal >> 24) & 255;
    r = (decimal >> 16) & 255; g = (decimal >> 8) & 255; b = decimal & 255;
    transparency = 100 * (1 - ((a > 0 ? a : 255) / 255));
  }
  const hsv = rgbToHsv({r, g, b});
  const state = {
    color: hsv.h / 360 * 100,
    saturation: hsv.s * 100,
    brightness: hsv.v * 100,
    transparency
  };
  return penRgbaModel(state);
}
function penRgbaModel(st) {
  const rgb = hsvToRgb({h: st.color * 360 / 100, s: st.saturation / 100, v: st.brightness / 100});
  const a = 1 - st.transparency / 100;
  return {st, rgba: [rgb.r / 255 * a, rgb.g / 255 * a, rgb.b / 255 * a, a]};
}

// AABB and fencing oracle transcribed from Drawable._calculateTransform,
// Rectangle.initFromModelMatrix, and RenderWebGL.getFencedPositionOfDrawable.
function aabbFor(t) {
  const style = t.rotationStyle;
  let dir = t.direction;
  let sx = t.size, sy = t.size;
  if (style === 2 || style === 1) dir = 90;
  if (style === 1) sx = (t.direction < 0 ? -1 : 1) * t.size;
  const rotation = (270 - dir) * Math.PI / 180;
  const c = Math.cos(rotation), s = Math.sin(rotation);
  const scale0 = t.width * sx / 100, scale1 = t.height * sy / 100;
  const adj0 = (t.cx - t.width / 2) * sx / 100;
  const adj1 = ((t.cy - t.height / 2) * sy / 100) * -1;
  const m0 = scale0 * c, m1 = scale0 * s, m4 = scale1 * -s, m5 = scale1 * c;
  const tx = c * adj0 + -s * adj1 + t.x;
  const ty = s * adj0 + c * adj1 + t.y;
  const hx = Math.abs(0.5 * m0) + Math.abs(0.5 * m4);
  const hy = Math.abs(0.5 * m1) + Math.abs(0.5 * m5);
  return {left: tx - hx, right: tx + hx, top: ty + hy, bottom: ty - hy, width: hx * 2, height: hy * 2};
}
function fenceOracle(t, xin, yin, stageW = 480, stageH = 360) {
  let x = xin, y = yin;
  const dx = x - t.x, dy = y - t.y;
  const aabb = aabbFor(t);
  const inset = Math.floor(Math.min(aabb.width, aabb.height) / 2);
  const sx = stageW / 2 - Math.min(15, inset);
  if (aabb.right + dx < -sx) x = Math.ceil(t.x - (sx + aabb.right));
  else if (aabb.left + dx > sx) x = Math.floor(t.x + (sx - aabb.left));
  const sy = stageH / 2 - Math.min(15, inset);
  if (aabb.top + dy < -sy) y = Math.ceil(t.y - (sy + aabb.top));
  else if (aabb.bottom + dy > sy) y = Math.floor(t.y + (sy - aabb.bottom));
  return [x, y];
}
function bounceOracle(t) {
  const bounds = aabbFor(t), stageWidth = 480, stageHeight = 360;
  const distLeft = Math.max(0, stageWidth / 2 + bounds.left);
  const distTop = Math.max(0, stageHeight / 2 - bounds.top);
  const distRight = Math.max(0, stageWidth / 2 - bounds.right);
  const distBottom = Math.max(0, stageHeight / 2 + bounds.bottom);
  let edge = '', minDist = Infinity;
  if (distLeft < minDist) [minDist, edge] = [distLeft, 'left'];
  if (distTop < minDist) [minDist, edge] = [distTop, 'top'];
  if (distRight < minDist) [minDist, edge] = [distRight, 'right'];
  if (distBottom < minDist) [minDist, edge] = [distBottom, 'bottom'];
  if (minDist > 0) return {direction: t.direction, x: t.x, y: t.y};
  const radians = (90 - t.direction) * Math.PI / 180;
  let dx = Math.cos(radians), dy = -Math.sin(radians);
  if (edge === 'left') dx = Math.max(0.2, Math.abs(dx));
  else if (edge === 'top') dy = Math.max(0.2, Math.abs(dy));
  else if (edge === 'right') dx = 0 - Math.max(0.2, Math.abs(dx));
  else if (edge === 'bottom') dy = 0 - Math.max(0.2, Math.abs(dy));
  const direction = wrapClamp(Math.atan2(dy, dx) * 180 / Math.PI + 90, -179, 180);
  const nt = {...t, direction};
  const [x, y] = fenceOracle(nt, nt.x, nt.y);
  return {direction, x, y};
}

function randString() {
  const alphabet = [
    '', '0', ' ', '\t', 'abc', 'APPLE', 'false', 'FALSE', 'Infinity', 'NaN',
    '1', '-1', '+1', '.5', '1.', '1e2', '1e-7', '0x10', '0b11', '0o17',
    'é', 'Ä', 'ä', 'Ω', 'ω', 'Я', 'я', 'Ａ', 'ａ', '中', '🙂', 'SS', 'ß'
  ];
  if (rnd() < 0.45) return choice(alphabet);
  const n = ri(12);
  const chars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ \t\n.eE+-xobInfinityNaNéÄΩЯＡ';
  let s = '';
  for (let i = 0; i < n; i++) s += chars[ri(chars.length)];
  return s;
}
function randNumber() {
  const fixed = [0, -0, 1, -1, 0.5, -0.5, 1.5, -1.5, 42, 1e-7, 1e-6, 1e20, 1e21, 5e-324, 9007199254740991, NaN, Infinity, -Infinity];
  if (rnd() < 0.4) return choice(fixed);
  switch (ri(5)) {
    case 0: return (rnd() - 0.5) * 200;
    case 1: return Math.round((rnd() - 0.5) * 100000);
    case 2: return (rnd() - 0.5) * Math.pow(10, ri(40) - 20);
    case 3: return rnd() < 0.5 ? 1 / Math.pow(10, ri(320)) : -1 / Math.pow(10, ri(320));
    default: return Number(randString());
  }
}
function randValue() {
  const r = rnd();
  if (r < 0.48) return randNumber();
  if (r < 0.58) return rnd() < 0.5;
  return randString();
}

const failures = [];
const failureKinds = new Map();
let failureCount = 0;
let checks = 0;
function check(ok, label, detail) {
  checks++;
  if (!ok) {
    failureCount++;
    failureKinds.set(label, (failureKinds.get(label) || 0) + 1);
    if (failures.length < 100) failures.push(`${label}: ${detail}`);
  }
}
function section(name, fn) {
  const start = performance.now();
  fn();
  console.log(`${name}: ok (${((performance.now() - start) / 1000).toFixed(2)}s)`);
}

const sharedRT = new RT();

section('casts and comparisons', () => {
  const rt = sharedRT;
  const targetedStrings = [
    '', ' ', '\t', '\n', '0', '-0', '+0', '00', '01', '1', '-1', '+1', '.5', '0.5', '1.', '.', '+', '-',
    '1e2', '1e+2', '1e-2', '1e', '1e+', '1e-', 'e1', '0x10', '0Xff', '0b101', '0B10', '0o17', '0O17',
    '+0x10', '-0x10', '0x', '0b', '0o', 'Infinity', '+Infinity', '-Infinity', 'infinity', 'NaN',
    ' 1 ', '\u20031\u2003', '1e309', '-1e309', '1e-400', '-1e-400', '9007199254740993.5',
    'false', 'FALSE', 'False', 'true', 'apple', 'APPLE', 'Ä', 'ä', 'Α', 'α', 'Я', 'я', 'Ａ', 'ａ', 'ß', 'SS', '🙂'
  ];
  const targetedNumbers = [0, -0, 1, -1, 0.5, -0.5, 1.5, -1.5, 2.5, -2.5, 42, 1e15, 1e16, 1e20, 1e21, 1e-5, 1e-6, 1e-7, 1.5e-7, 5e-324, 1.7976931348623157e308, NaN, Infinity, -Infinity];
  const vals = [];
  for (const x of targetedNumbers) vals.push(x);
  for (const s of targetedStrings) vals.push(s);
  vals.push(true, false);

  for (const v of vals) {
    const ev = rt.enc(v);
    const gotN = rt.e.rt_num(ev);
    check(sameNum(gotN, oracleToNumber(v)), 'rt_num targeted', `${String(v)} got ${gotN} want ${oracleToNumber(v)}`);
    const gotNN = rt.e.rt_num_nan(ev);
    check(sameNum(gotNN, Number(v)), 'rt_num_nan targeted', `${JSON.stringify(v)} got ${gotNN} want ${Number(v)}`);
    check(rt.e.rt_bool(ev) === (oracleToBoolean(v) ? 1 : 0), 'rt_bool targeted', JSON.stringify(v));
    check(rt.readstr(rt.e.rt_string(ev)) === String(v), 'rt_string targeted', `${JSON.stringify(v)} got ${rt.readstr(rt.e.rt_string(ev))} want ${String(v)}`);
  }

  const cases = 62000;
  for (let i = 0; i < cases; i++) {
    const v = randValue();
    const ev = rt.enc(v);
    const kind = i % 4;
    if (kind === 0) {
      const got = rt.e.rt_num_nan(ev), want = Number(v);
      check(sameNum(got, want), 'rt_num_nan random', `${JSON.stringify(v)} got ${got} want ${want}`);
    } else if (kind === 1) {
      const got = rt.e.rt_num(ev), want = oracleToNumber(v);
      check(sameNum(got, want), 'rt_num random', `${JSON.stringify(v)} got ${got} want ${want}`);
    } else if (kind === 2) {
      check(rt.e.rt_bool(ev) === (oracleToBoolean(v) ? 1 : 0), 'rt_bool random', JSON.stringify(v));
    } else {
      const got = rt.readstr(rt.e.rt_string(ev)), want = String(v);
      check(got === want, 'rt_string random', `${JSON.stringify(v)} got ${got} want ${want}`);
    }
  }

  const pairs = 50000;
  for (let i = 0; i < pairs; i++) {
    const a = randValue(), b = randValue();
    const ea = rt.enc(a), eb = rt.enc(b);
    const eq = rt.e.rt_eq(ea, eb), lt = rt.e.rt_lt(ea, eb), gt = rt.e.rt_gt(ea, eb);
    check(eq === (oracleEq(a, b) ? 1 : 0), 'rt_eq random', `${JSON.stringify(a)} / ${JSON.stringify(b)} got ${eq} want ${oracleEq(a, b)}`);
    check(lt === (oracleLt(a, b) ? 1 : 0), 'rt_lt random', `${JSON.stringify(a)} / ${JSON.stringify(b)} got ${lt} want ${oracleLt(a, b)}`);
    check(gt === (oracleGt(a, b) ? 1 : 0), 'rt_gt random', `${JSON.stringify(a)} / ${JSON.stringify(b)} got ${gt} want ${oracleGt(a, b)}`);
  }
  console.log(`  ${cases + pairs} randomized cast/compare cases`);
});

section('text operators', () => {
  const rt = sharedRT;
  for (let i = 0; i < 8000; i++) {
    const a = randValue(), b = randValue();
    const ea = rt.enc(a), eb = rt.enc(b);
    check(rt.readstr(rt.e.rt_join(ea, eb)) === String(a) + String(b), 'join', `${JSON.stringify(a)} ${JSON.stringify(b)}`);
    check(rt.e.rt_length(ea) === String(a).length, 'length', JSON.stringify(a));
    check(rt.e.rt_contains(ea, eb) === (String(a).toLowerCase().includes(String(b).toLowerCase()) ? 1 : 0), 'contains', `${JSON.stringify(a)} ${JSON.stringify(b)}`);
    const idxs = [NaN, -1, 0, 0.5, 1, 1.5, 2, String(a).length, Infinity];
    const idx = choice(idxs);
    const expect = (() => {
      const x = idx - 1, s = String(a);
      if (x < 0 || x >= s.length) return '';
      return s.charAt(x);
    })();
    check(rt.readstr(rt.e.rt_letter(idx, ea)) === expect, 'letter', `${JSON.stringify(a)} idx ${idx} got ${rt.readstr(rt.e.rt_letter(idx, ea))} want ${expect}`);
  }
});

section('math operators', () => {
  const rt = sharedRT;
  const vals = [0, -0, 1, -1, 30, 45, 90, 180, 270, 360, -90, -270, 0.5, -0.5, 1e10, NaN, Infinity, -Infinity];
  for (let i = 0; i < 15000; i++) vals.push((rnd() - 0.5) * Math.pow(10, ri(10) - 3));
  for (const x of vals) {
    const m = choice([0, -0, 1, -1, 3, -3, 10, NaN, Infinity]);
    check(sameNum(rt.e.rt_mod(x, m), oracleMod(x, m)), 'mod', `${x},${m} got ${rt.e.rt_mod(x, m)} want ${oracleMod(x, m)}`);
    check(sameNum(rt.e.rt_round(x), Math.round(x)), 'round', `${x} got ${rt.e.rt_round(x)} want ${Math.round(x)}`);
    check(sameNum(rt.e.rt_sin(x), Math.round(Math.sin(Math.PI * x / 180) * 1e10) / 1e10), 'sin', `${x} got ${rt.e.rt_sin(x)}`);
    check(sameNum(rt.e.rt_cos(x), Math.round(Math.cos(Math.PI * x / 180) * 1e10) / 1e10), 'cos', `${x} got ${rt.e.rt_cos(x)}`);
    check(sameNum(rt.e.rt_tan(x), oracleTan(x)), 'tan', `${x} got ${rt.e.rt_tan(x)} want ${oracleTan(x)}`);
  }
  for (let i = 0; i < 5000; i++) {
    const a = randValue(), b = randValue(), r = rnd();
    const got = rt.e.rt_random(r, rt.enc(a), rt.enc(b));
    const want = oracleRandom(r, a, b);
    check(sameNum(got, want), 'random', `${r},${JSON.stringify(a)},${JSON.stringify(b)} got ${got} want ${want}`);
  }
});

function newList(rt) {
  const l = rt.e.rt_alloc(16);
  rt.u32[(l + 12) / 4] = 1;
  return l;
}
function listValues(rt, l) {
  const len = rt.u32[(l + 4) / 4], data = rt.u32[l / 4], out = [];
  for (let i = 0; i < len; i++) out.push(rt.dec(rt.u64[(data / 8) + i]));
  return out;
}

// Long lists used as queues: deletes and inserts near both ends, growth, copies, and freed memory.
section('list ends', () => {
  const rt = sharedRT, l = newList(rt), model = [];
  let next = 0;
  for (let step = 0; step < 60000; step++) {
    const grow = (step >> 12) % 3 !== 2, op = ri(10);
    const near = () => { const k = 1 + ri(4); return ri(2) ? k : model.length + 1 - k; };
    if (op < (grow ? 6 : 3)) { rt.e.rt_list_push(l, rt.enc(next)); model.push(next++); }
    else if (op < 9) { const i = near(); rt.e.rt_list_delete(l, rt.enc(i)); if (i >= 1 && i <= model.length) model.splice(i - 1, 1); }
    else { const i = near(); rt.e.rt_list_insert(l, rt.enc(i), rt.enc('s' + next)); if (i >= 1 && i <= model.length + 1) model.splice(i - 1, 0, 's' + next); next++; }
    if (step % 251 === 0) {
      if (step % 5 === 0) rt.e.rt_gc_maybe();
      const dst = newList(rt); rt.e.rt_list_copy(dst, l);
      check(JSON.stringify(listValues(rt, l)) === JSON.stringify(model), 'list ends', `step ${step}`);
      check(JSON.stringify(listValues(rt, dst)) === JSON.stringify(model), 'list ends copy', `step ${step}`);
      rt.e.rt_list_drop(dst);
    }
  }
  const pages = rt.e.memory.buffer.byteLength;
  for (let k = 0; k < 300; k++) { const d = newList(rt); for (let i = 0; i < 40000; i++) rt.e.rt_list_push(d, rt.enc(i)); rt.e.rt_list_delete(d, rt.enc(1)); rt.e.rt_list_drop(d); }
  check(rt.e.memory.buffer.byteLength - pages < 8e6, 'dropped lists give memory back', `${pages} to ${rt.e.memory.buffer.byteLength}`);
});

section('lists', () => {
  const rt = sharedRT;
  const l = newList(rt);
  const model = [];
  const idxPool = [-2147483649, -2, -1, 0, 0.5, 1, 1.5, 2, 3, 10, 4294967297, NaN, Infinity, '0', '1', '2', 'last', 'all', 'zzz', '', true, false];
  for (let step = 0; step < 5000; step++) {
    const op = ri(8);
    const idx = choice(idxPool);
    const val = randValue();
    if (op === 0 || model.length === 0) {
      rt.e.rt_list_push(l, rt.enc(val));
      model.push(val);
    } else if (op === 1) {
      rt.e.rt_list_insert(l, rt.enc(idx), rt.enc(val));
      const ii = oracleListIndex(idx, model.length + 1);
      if (ii !== -1) model.splice(ii, 0, val);
    } else if (op === 2) {
      rt.e.rt_list_replace(l, rt.enc(idx), rt.enc(val));
      const ii = oracleListIndex(idx, model.length);
      if (ii !== -1) model[ii] = val;
    } else if (op === 3) {
      rt.e.rt_list_delete(l, rt.enc(idx));
      if (idx === 'all') model.length = 0;
      else {
        const ii = oracleListIndex(idx, model.length);
        if (ii !== -1) model.splice(ii, 1);
      }
    } else if (op === 4) {
      const got = rt.dec(rt.e.rt_list_get(l, rt.enc(idx)));
      const ii = typeof idx === 'number' && idx >= 1 ? model[(idx | 0) - 1] : (oracleListIndex(idx, model.length) === -1 ? undefined : model[oracleListIndex(idx, model.length)]);
      const want = ii === undefined ? '' : ii;
      check(Object.is(got, want) || got === want, 'list get', `${step} idx ${JSON.stringify(idx)} got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
    } else if (op === 5) {
      const got = rt.e.rt_list_find(l, rt.enc(val));
      const want = oracleListFind(model, val) + 1;
      check(got === want, 'list find', `${step} ${JSON.stringify(val)} got ${got} want ${want}; model ${JSON.stringify(model)}`);
      check(rt.e.rt_list_has(l, rt.enc(val)) === (want !== 0 ? 1 : 0), 'list has', `${step}`);
    } else if (op === 6) {
      const got = rt.readstr(rt.e.rt_list_string(l));
      const want = oracleListContents(model);
      check(got === want, 'list string', `${step} got ${JSON.stringify(got)} want ${JSON.stringify(want)} model ${JSON.stringify(model)}`);
    } else {
      const dst = newList(rt);
      rt.e.rt_list_copy(dst, l);
      check(JSON.stringify(listValues(rt, dst)) === JSON.stringify(model), 'list copy', `step ${step}`);
    }
    if (step % 17 === 0) {
      const got = listValues(rt, l);
      check(JSON.stringify(got) === JSON.stringify(model), 'list model', `step ${step} got ${JSON.stringify(got)} want ${JSON.stringify(model)}`);
    }
  }

  // Deterministic ALLNUM edge cases, especially +/-0 numeric equality.
  const zl = newList(rt);
  rt.e.rt_list_push(zl, rt.enc(-0));
  rt.e.rt_list_push(zl, rt.enc(1));
  check(rt.e.rt_list_find(zl, rt.enc(0)) === 1, 'ALLNUM +/-0 find', `got ${rt.e.rt_list_find(zl, rt.enc(0))}`);
  rt.e.rt_list_clear(zl);
  rt.e.rt_list_push(zl, rt.enc(2.5));
  rt.e.rt_list_push(zl, rt.enc(-0));
  check(rt.e.rt_list_find(zl, rt.enc(0)) === 2, 'ALLNUM +/-0 find second', `got ${rt.e.rt_list_find(zl, rt.enc(0))}`);
});

section('targets motion costumes', () => {
  const rt = sharedRT;
  rt.metrics([[100, 80, 50, 40], [30, 20, 15, 10], [10, 200, 5, 100]]);
  rt.f64v[(IO + 32) / 8] = 480;
  rt.f64v[(IO + 40) / 8] = 360;
  rt.u32[(IO + 48) / 4] = 1;
  const T = rt.target();
  rt.u32[(T + 188) / 4] = 0;
  rt.u32[(T + 192) / 4] = 3;

  function readTarget() {
    return {
      x: rt.f64v[T / 8], y: rt.f64v[(T + 8) / 8], direction: rt.f64v[(T + 16) / 8], size: rt.f64v[(T + 24) / 8],
      rotationStyle: rt.u32[(T + 108) / 4], width: 100, height: 80, cx: 50, cy: 40
    };
  }
  function setRaw(x, y, dir = 90, size = 100, style = 0) {
    rt.f64v[T / 8] = x; rt.f64v[(T + 8) / 8] = y; rt.f64v[(T + 16) / 8] = dir; rt.f64v[(T + 24) / 8] = size; rt.u32[(T + 108) / 4] = style;
    rt.u32[(T + 200) / 4] = 0;
  }

  for (const d of [-720, -541, -540, -539, -181, -180, -179, -90, 0, 90, 179, 180, 181, 359, 360, 540, 541, 720, NaN, Infinity]) {
    setRaw(0, 0, 90);
    const before = 90;
    rt.e.rt_dir(T, d);
    const want = Number.isFinite(d) ? wrapClamp(d, -179, 180) : before;
    check(closeish(rt.f64v[(T + 16) / 8], want, 1e-12), 'direction wrap', `${d} got ${rt.f64v[(T + 16) / 8]} want ${want}`);
  }

  for (let i = 0; i < 1000; i++) {
    const x0 = (rnd() - 0.5) * 700, y0 = (rnd() - 0.5) * 500;
    const dir = (rnd() - 0.5) * 500, size = 20 + rnd() * 200, style = ri(3);
    setRaw(x0, y0, dir, size, style);
    const tx = (rnd() - 0.5) * 800, ty = (rnd() - 0.5) * 600;
    const model = readTarget();
    const [wx, wy] = fenceOracle(model, tx, ty);
    rt.e.rt_goto(T, tx, ty);
    check(closeish(rt.f64v[T / 8], wx) && closeish(rt.f64v[(T + 8) / 8], wy), 'fenced goto', `case ${i} ${x0},${y0}->${tx},${ty} dir ${dir} size ${size} style ${style} got ${rt.f64v[T / 8]},${rt.f64v[(T + 8) / 8]} want ${wx},${wy}`);

    setRaw(x0, y0, dir, size, style);
    const steps = (rnd() - 0.5) * 500;
    const radians = (90 - dir) * Math.PI / 180;
    const mx = x0 + steps * Math.cos(radians), my = y0 + steps * Math.sin(radians);
    const [fx, fy] = fenceOracle(model, mx, my);
    rt.e.rt_move(T, steps, Math.cos(radians), Math.sin(radians));
    check(closeish(rt.f64v[T / 8], fx) && closeish(rt.f64v[(T + 8) / 8], fy), 'move', `case ${i} got ${rt.f64v[T / 8]},${rt.f64v[(T + 8) / 8]} want ${fx},${fy}`);
  }

  for (let i = 0; i < 250; i++) {
    const x0 = (rnd() - 0.5) * 700, y0 = (rnd() - 0.5) * 500;
    const dir = (rnd() - 0.5) * 500, size = 20 + rnd() * 200, style = ri(3);
    setRaw(x0, y0, dir, size, style);
    // Prime the cache exactly as the runtime does before rt_bounce.
    rt.e.rt_goto(T, x0, y0);
    const model = readTarget();
    const want = bounceOracle(model);
    rt.e.rt_bounce(T);
    check(closeish(rt.f64v[(T + 16) / 8], want.direction) && closeish(rt.f64v[T / 8], want.x) && closeish(rt.f64v[(T + 8) / 8], want.y), 'bounce', `case ${i} got dxy ${rt.f64v[(T + 16) / 8]},${rt.f64v[T / 8]},${rt.f64v[(T + 8) / 8]} want ${want.direction},${want.x},${want.y}`);
  }

  // Costume lookup: exact names first, then special strings, then numeric conversion.
  const names = [rt.enc('shirt'), rt.enc('2'), rt.enc('costume3')];
  const namebuf = rt.e.rt_alloc(24);
  for (let i = 0; i < 3; i++) rt.u64[namebuf / 8 + i] = BigInt.asUintN(64, names[i]);
  rt.e.rt_costume_names(0, 3, namebuf);
  const costumeCases = [[1, 0], [2.9, 0], [0, 2], [-1, 1], ['shirt', 0], ['2', 1], ['costume3', 2], ['next costume', 1], ['previous costume', 2], ['3', 2], [' ', 2], ['zzz', 2]];
  for (const [input, unused] of costumeCases) {
    rt.u32[(T + 96) / 4] = 0;
    rt.e.rt_costume(T, rt.enc(input));
    const got = rt.u32[(T + 96) / 4];
    let want;
    if (typeof input === 'number') want = ((Math.round(input - 1) % 3) + 3) % 3;
    else if (input === 'shirt') want = 0;
    else if (input === '2') want = 1;
    else if (input === 'costume3') want = 2;
    else if (input === 'next costume') want = 1;
    else if (input === 'previous costume') want = 2;
    else if (Number.isFinite(Number(input)) && input.trim().length !== 0) want = ((Math.round(Number(input) - 1) % 3) + 3) % 3;
    else want = 0;
    check(got === want, 'costume', `${JSON.stringify(input)} got ${got} want ${want}`);
  }
});

section('pen', () => {
  const rt = sharedRT;
  rt.metrics([[100, 80, 50, 40]]);
  const T = rt.target();
  const colors = ['#ff0000', '#00ff80', '#123456', '#abc', '#ABCDEF', '#', '#zzz', '#fffffg', '#12x', '# ff00ff', 0, 1, 0xff0000, 0x123456, -1, 0x7fffffff, 0x80000000, 4294967295, NaN, Infinity, '123456', true];
  for (const c of colors) {
    rt.e.rt_pen_color(T, rt.enc(c));
    const want = penColorModel(c);
    // The HSV fields are brought up to date only when a parameter block needs them.
    const drawn = () => { rt.e.rt_pen_down(T); rt.e.rt_pen_up(T); rt.e.rt_cmd_reset(); };
    drawn();
    const rgba = [0, 1, 2, 3].map(i => rt.f32v[(T + 168) / 4 + i]);
    rt.e.rt_pen_param_change(T, 3, 0);
    drawn();
    check(rgba.every((x, i) => x === rt.f32v[(T + 168) / 4 + i]), 'pen colour same from RGB and HSV', JSON.stringify(c));
    const gotState = {
      color: rt.f64v[(T + 136) / 8], saturation: rt.f64v[(T + 144) / 8], brightness: rt.f64v[(T + 152) / 8], transparency: rt.f64v[(T + 160) / 8]
    };
    check(closeish(gotState.color, want.st.color, 1e-11) && closeish(gotState.saturation, want.st.saturation, 1e-11) && closeish(gotState.brightness, want.st.brightness, 1e-11) && closeish(gotState.transparency, want.st.transparency, 1e-11), 'pen color state', `${JSON.stringify(c)} got ${JSON.stringify(gotState)} want ${JSON.stringify(want.st)}`);
    const gotRgba = [0, 1, 2, 3].map(i => rt.f32v[(T + 168) / 4 + i]);
    for (let i = 0; i < 4; i++) check(Math.abs(gotRgba[i] - f32(want.rgba[i])) < 1e-7, 'pen color rgba', `${JSON.stringify(c)} channel ${i} got ${gotRgba[i]} want ${f32(want.rgba[i])}`);
  }

  for (let i = 0; i < 1000; i++) {
    // Start from a deterministic color state.
    rt.e.rt_pen_param(T, 0, 66.66); rt.e.rt_pen_param(T, 1, 100); rt.e.rt_pen_param(T, 2, 100); rt.e.rt_pen_param(T, 3, 0);
    const st = {color: 66.66, saturation: 100, brightness: 100, transparency: 0};
    for (let step = 0; step < 4; step++) {
      const p = ri(4), v = (rnd() - 0.5) * 300, change = rnd() < 0.5;
      if (change) rt.e.rt_pen_param_change(T, p, v); else rt.e.rt_pen_param(T, p, v);
      const old = p === 0 ? st.color : p === 1 ? st.saturation : p === 2 ? st.brightness : st.transparency;
      const nv = v + (change ? old : 0);
      const val = p === 0 ? wrapClamp(nv, 0, 100) : Math.max(0, Math.min(100, nv));
      if (p === 0) st.color = val; else if (p === 1) st.saturation = val; else if (p === 2) st.brightness = val; else st.transparency = val;
    }
    const want = penRgbaModel(st);
    // The drawing colour is worked out by the next line drawn.
    rt.e.rt_pen_down(T); rt.e.rt_pen_up(T); rt.e.rt_cmd_reset();
    const gotState = [rt.f64v[(T + 136) / 8], rt.f64v[(T + 144) / 8], rt.f64v[(T + 152) / 8], rt.f64v[(T + 160) / 8]];
    const wantState = [st.color, st.saturation, st.brightness, st.transparency];
    for (let j = 0; j < 4; j++) check(closeish(gotState[j], wantState[j], 1e-11), 'pen param state', `case ${i}.${j} got ${gotState[j]} want ${wantState[j]}`);
    const gotRgba = [0, 1, 2, 3].map(j => rt.f32v[(T + 168) / 4 + j]);
    for (let j = 0; j < 4; j++) check(Math.abs(gotRgba[j] - f32(want.rgba[j])) < 1e-7, 'pen param rgba', `case ${i}.${j} got ${gotRgba[j]} want ${f32(want.rgba[j])}`);
  }

  // Lines emitted by pen down/motion have PenSkin's width 1/3 half-pixel offset,
  // premultiplied colors, negated y components, length, and coalesced runs.
  rt.e.rt_cmd_reset();
  rt.f64v[T / 8] = 10; rt.f64v[(T + 8) / 8] = 20;
  rt.e.rt_pen_param(T, 0, 0); rt.e.rt_pen_param(T, 3, 0); rt.e.rt_pen_size(T, 1);
  rt.e.rt_pen_down(T);
  rt.e.rt_goto(T, 20, 30);
  rt.e.rt_pen_up(T);
  const cv = rt.cmdViews();
  check(cv.lineCount === 2 && cv.runCount === 1 && cv.cleared === 0, 'pen command counts', JSON.stringify(cv));
  if (cv.lineCount >= 2) {
    const q = cv.lines;
    const vals = Array.from({length: 10}, (_, i) => rt.f32v[q / 4 + i]);
    // red, diameter 1, zero-length point at (10.5,20.5)
    check(Math.abs(vals[0] - 1) < 1e-6 && Math.abs(vals[4] - 1) < 1e-6 && Math.abs(vals[5]) < 1e-6 && Math.abs(vals[6] - 10.5) < 1e-6 && Math.abs(vals[7] + 20.5) < 1e-6, 'pen point fields', vals.join(','));
    const q2 = cv.lines + 40;
    const v2 = Array.from({length: 10}, (_, i) => rt.f32v[q2 / 4 + i]);
    check(Math.abs(v2[5] - Math.sqrt(200)) < 1e-5 && Math.abs(v2[6] - 10.5) < 1e-6 && Math.abs(v2[7] + 20.5) < 1e-6 && Math.abs(v2[8] - 10) < 1e-6 && Math.abs(v2[9] + 10) < 1e-6, 'pen line fields', v2.join(','));
  }
  rt.e.rt_pen_clear();
  check(rt.cmdViews().cleared === 1 && rt.cmdViews().lineCount === 0 && rt.cmdViews().runCount === 0, 'pen clear', JSON.stringify(rt.cmdViews()));
});

section('allocator and GC', () => {
  const rt = sharedRT;
  // rt_alloc alignment/zeroing and rt_free reuse.
  const a = rt.e.rt_alloc(33);
  check((a & 15) === 0, 'alloc alignment', String(a));
  let zero = true;
  for (let i = 0; i < 33; i++) if (rt.u8[a + i] !== 0) zero = false;
  check(zero, 'alloc zeroed', '');
  rt.u8[a] = 99;
  rt.e.rt_free(a);
  const b = rt.e.rt_alloc(33);
  check(b === a, 'free reuse', `${a}/${b}`);

  const root = rt.e.rt_alloc(8);
  const keep = rt.enc('survivor-Ā🙂-0123456789');
  rt.u64[root / 8] = BigInt.asUintN(64, keep);
  rt.e.rt_root_add(root, 8);

  const lr = rt.e.rt_alloc(16);
  rt.u32[(lr + 12) / 4] = 1;
  const lstr = rt.enc('list-survivor');
  rt.e.rt_list_push(lr, lstr);
  rt.e.rt_list_root(lr);

  // Number text against JavaScript's own.
  for (let i = 0; i < 200000; i++) {
    const k = i % 6, x = (k === 0 ? ri(1e6) / 1000 : k === 1 ? ri(1e9) / 1e6 : k === 2 ? ri(4e9) * 1000 + ri(1000) : k === 3 ? rnd() * 10 ** (ri(30) - 12) : k === 4 ? ri(1000) / 10 ** ri(9) : ri(1e6)) * (ri(2) ? 1 : -1);
    const got = rt.readstr(rt.e.rt_string(f64bits(x)));
    if (got !== String(x)) check(false, 'number text', `${got} ${x}`);
    if (rt.readstr(rt.e.rt_letter(1, f64bits(x))) !== String(x)[0]) check(false, 'first letter of number', String(x));
    if (rt.e.rt_num(rt.enc(String(x))) !== x) check(false, 'number from text', String(x));
  }
  // Strings grown by appending share a buffer; every older version keeps its own text.
  const steps = [];
  let grown = rt.enc('begin:');
  let want = 'begin:';
  for (let i = 0; i < 400; i++) {
    const piece = i % 7 === 0 ? 'Ā' + i : String.fromCharCode(97 + i % 26);
    grown = rt.e.rt_join(grown, rt.enc(piece));
    want += piece;
    steps.push([grown, want]);
  }
  check(steps.every(([v, w]) => rt.readstr(v) === w), 'append keeps older versions', '');
  const [mid, midText] = steps[200];
  const fork1 = rt.e.rt_join(mid, rt.enc('one')), fork2 = rt.e.rt_join(mid, rt.enc('two')), twice = rt.e.rt_join(grown, grown);
  check(rt.readstr(fork1) === midText + 'one' && rt.readstr(fork2) === midText + 'two', 'append forks', '');
  check(rt.readstr(twice) === want + want && rt.readstr(grown) === want, 'append to itself', '');
  check(rt.readstr(rt.e.rt_letter(207, grown)) === want[206] && rt.e.rt_length(grown) === want.length, 'letter/length of grown text', '');
  const digits = [...'12345678901234567890123456789012345678901234567890'].reduce((v, d) => rt.e.rt_join(v, rt.enc(d)), rt.enc('0.'));
  check(rt.e.rt_num(digits) === 0.12345678901234567890 && rt.readstr(rt.e.rt_join(digits, rt.enc('x'))).endsWith('0x'), 'number of grown text', '');
  rt.e.rt_list_push(lr, grown);
  rt.e.rt_list_push(lr, mid);

  // Collections with real pressure, several times, including a string larger than a chunk.
  const big = 'y'.repeat(3000000);
  rt.e.rt_list_push(lr, rt.enc(big));
  let flips = 0, space = rt.u32[(CTRL + C_STR_SPACE) / 4], peak = 0;
  for (let round = 0; round < 24; round++) {
    for (let i = 0; i < 60000; i++) rt.e.rt_str(80);
    rt.e.rt_gc_maybe();
    const now = rt.u32[(CTRL + C_STR_SPACE) / 4];
    if (now !== space) flips++;
    space = now;
    if (round === 14) peak = rt.mem.byteLength;
    const items = [1, 2, 3, 4].map(i => rt.readstr(rt.e.rt_list_get(lr, f64bits(i))));
    check(items[0] === 'list-survivor' && items[1] === want && items[2] === midText && items[3] === big, 'GC list content survives', `round ${round}`);
    check(rt.readstr(rt.u64[root / 8]) === 'survivor-Ā🙂-0123456789', 'GC root content survives', `round ${round}`);
  }
  check(flips >= 4, 'GC ran', String(flips));
  check(rt.mem.byteLength === peak, 'GC reuses memory', `${peak}/${rt.mem.byteLength}`);
  // Far more garbage than any fixed-size heap within one frame.
  const first = rt.enc('first of the frame');
  for (let i = 0; i < 1500000; i++) rt.e.rt_str(100);
  check(rt.readstr(first) === 'first of the frame' && rt.readstr(rt.enc('last')) === 'last', '300 MB of strings in one frame', '');
  rt.e.rt_gc_maybe();
  rt.e.rt_root_remove(root);
  rt.e.rt_list_unroot(lr);
});

section('allocation scale', () => {
  const rt = sharedRT;
  const l = newList(rt);
  const n = 250000;
  for (let i = 0; i < n; i++) rt.e.rt_list_push(l, f64bits(i));
  check(rt.u32[(l + 4) / 4] === n, 'large list length', String(rt.u32[(l + 4) / 4]));
  check(rt.e.rt_list_find(l, f64bits(n - 1)) === n, 'large list find', '');
  // Exercise a 4.5m capacity allocation without filling every element.
  rt.e.rt_list_grow(l, 4500000);
  check(rt.u32[(l + 8) / 4] >= 4500000, '4.5m list capacity', String(rt.u32[(l + 8) / 4]));
});

section('hot-path timings', () => {
  const rt = sharedRT;
  const n = 100000;
  function bench(name, fn) {
    fn(1000);
    const start = performance.now();
    fn(n);
    const ns = (performance.now() - start) * 1e6 / n;
    console.log(`  ${name}: ${ns.toFixed(1)} ns/call`);
  }
  const one = f64bits(1), two = f64bits(2);
  const sNum = rt.enc('123');
  const sTxt = rt.enc('abcdef');
  const l = newList(rt);
  for (let i = 0; i < 10000; i++) rt.e.rt_list_push(l, f64bits(i));
  bench('rt_num(number)', count => { let x = 0; for (let i = 0; i < count; i++) x += rt.e.rt_num(one); return x; });
  bench('rt_num(numeric string)', count => { let x = 0; for (let i = 0; i < count; i++) x += rt.e.rt_num(sNum); return x; });
  bench('rt_eq(num,num)', count => { let x = 0; for (let i = 0; i < count; i++) x += rt.e.rt_eq(one, two); return x; });
  bench('rt_lt(num,num)', count => { let x = 0; for (let i = 0; i < count; i++) x += rt.e.rt_lt(one, two); return x; });
  bench('rt_list_push', count => { const q = newList(rt); for (let i = 0; i < count; i++) rt.e.rt_list_push(q, one); return 0; });
  bench('rt_list_get', count => { let x = 0n; for (let i = 0; i < count; i++) x ^= rt.e.rt_list_get(l, one); return x; });
  bench('rt_list_find hit end (10k)', count => { let x = 0; for (let i = 0; i < count; i++) x += rt.e.rt_list_find(l, f64bits(9999)); return x; });
  bench('rt_string(number)', count => { let x = 0; for (let i = 0; i < count; i++) x += rt.e.rt_length(rt.e.rt_string(one)); return x; });
  const T = rt.target();
  bench('rt_goto unfenced-ish', count => { for (let i = 0; i < count; i++) rt.e.rt_goto(T, i % 100, i % 50); return 0; });
  bench('rt_pen_param', count => { for (let i = 0; i < count; i++) rt.e.rt_pen_param(T, 0, i % 100); return 0; });
});

console.log(`\n${checks} checks`);
if (failureCount) {
  console.error(`FAILURES (${failureCount} total, ${failures.length} shown):`);
  console.error([...failureKinds.entries()].map(([k,v])=>`${k}:${v}`).join(" "));
  for (const f of failures) console.error('  ' + f);
  process.exit(1);
}
console.log('PASS');
