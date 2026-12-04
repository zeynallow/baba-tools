// Shared list helpers: normalisation, duplicate analysis, splitting
export function makeKey({trim = true, icase = false} = {}) {
  return x => { if (trim) x = x.trim(); if (icase) x = x.toLocaleLowerCase(); return x; };
}
export const SPLITTERS = {
  lines: {name: 'Lines', re: /\r?\n/},
  comma: {name: 'Comma / ;', re: /[,;]/},
  space: {name: 'Whitespace', re: /\s+/},
  any: {name: 'Any (lines , ; space)', re: /[\s,;]+/},
};
export function splitItems(text, how = 'lines') {
  if (!text) return [];
  return text.split((SPLITTERS[how] || SPLITTERS.lines).re);
}
/**
 * Duplicate analysis.
 * Returns {total, counted, unique, groups:[{text,key,count,lines:[1-based]}], extra}
 * groups only contains values seen more than once, sorted by count desc then first position.
 */
export function analyzeDups(lines, opts = {}) {
  const key = makeKey(opts), map = new Map();
  let counted = 0;
  for (let i = 0; i < lines.length; i++) {
    const k = key(lines[i]);
    if (opts.ignoreEmpty !== false && !k) continue;
    counted++;
    const g = map.get(k);
    if (g) { g.count++; g.lines.push(i + 1); } else map.set(k, {text: opts.trim === false ? lines[i] : lines[i].trim(), key: k, count: 1, lines: [i + 1]});
  }
  const groups = [...map.values()].filter(g => g.count > 1).sort((a, b) => b.count - a.count || a.lines[0] - b.lines[0]);
  return {total: lines.length, counted, unique: map.size, groups, extra: groups.reduce((a, g) => a + g.count - 1, 0)};
}
/** keep the first occurrence of each value; empty lines are kept unless removeEmpty */
export function dedupe(lines, opts = {}) {
  const key = makeKey(opts), seen = new Set(), out = [];
  for (const l of lines) {
    const k = key(l);
    if (!k && opts.ignoreEmpty !== false) { if (!opts.removeEmpty) out.push(l); continue; }
    if (seen.has(k)) continue; seen.add(k); out.push(l);
  }
  return out;
}
