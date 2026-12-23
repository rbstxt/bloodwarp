// Compares what the sprites of two engines hold, apart from what no project can tell.
const untag = v => typeof v === 'string' ? v.replace(/^num:/, '') : v;
// The order of the variables of a sprite says nothing about the project.
const byName = states => states?.map?.(t => ({ ...t, ...Object.fromEntries(['vars', 'lists'].filter(k => t[k]).map(k => [k, [...t[k]].sort((x, y) => x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : String(x[1]) < String(y[1]) ? -1 : 1)])) })) ?? states;
// A block may name a variable its sprite does not have. TurboWarp makes it when the script first
// runs, Bloodwarp before the start, so a 0 or an empty list only one side has is no difference.
function shared(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return [a, b];
  const only = (xs, ys) => xs.map((t, i) => { const r = { ...t }; for (const k of ['vars', 'lists']) if (t[k] && ys[i]?.[k]) { const names = new Set(ys[i][k].map(v => v[0])); r[k] = t[k].filter(v => names.has(v[0]) || !(v[1] === 0 || (k === 'lists' && !(v[1]?.length ?? v[1])))); } return r; });
  return [only(a, b), only(b, a)];
}
function valEq(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));
  // Bloodwarp stores "12" as 12 when the text is exactly how the number prints; Scratch code cannot tell.
  if (typeof a !== typeof b && ['number', 'string'].includes(typeof a) && ['number', 'string'].includes(typeof b)) return String(a) === String(b);
  if (typeof a === 'string' && typeof b === 'string') return untag(a) === untag(b);
  return JSON.stringify(a) === JSON.stringify(b);
}
function firstDiff(a, b, path = '$') {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return { path: path + '.length', a: a.length, b: b.length };
    for (let i = 0; i < Math.max(a.length, b.length); i++) { const r = firstDiff(a[i], b[i], `${path}[${i}]`); if (r) return r; }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])]) { const r = firstDiff(a[k], b[k], path + '.' + k); if (r) return r; }
    return null;
  }
  return valEq(a, b) ? null : { path, a, b };
}
export const stateDiff = (a, b) => firstDiff(...shared(byName(a), byName(b)));
