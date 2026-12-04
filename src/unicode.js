// Unicode repair helpers shared by JSON + editor tools
const CP1252 = {0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E,
  0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F};
const MOJI_RE = /[\u0080-ÿŒœŠšŸŽžƒˆ˜–—‘-‚“-„†-•…‰‹›€™]{2,}/g;
const td = new TextDecoder('utf-8', {fatal: true});

function fixRun(run) {
  const n = run.length, bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const c = run.charCodeAt(i); bytes[i] = c < 256 ? c : CP1252[c]; }
  let out = '', i = 0;
  while (i < n) {
    const b0 = bytes[i];
    const len = b0 >= 0xC2 && b0 <= 0xDF ? 2 : b0 >= 0xE0 && b0 <= 0xEF ? 3 : b0 >= 0xF0 && b0 <= 0xF4 ? 4 : 0;
    if (len && i + len <= n) {
      let ok = true; for (let k = 1; k < len; k++) if ((bytes[i + k] & 0xC0) !== 0x80) { ok = false; break; }
      if (ok) { try { out += td.decode(bytes.subarray(i, i + len)); i += len; continue; } catch {} }
    }
    out += run[i]; i++;
  }
  return out;
}
/** "BakÄ± ÅŸÉ™hÉ™ri" → "Bakı şəhəri" (UTF-8 bytes that were read as Latin-1/Windows-1252) */
export function fixMojibake(s) {
  let prev, cur = s, n = 0;
  do { prev = cur; cur = cur.replace(MOJI_RE, fixRun); } while (cur !== prev && ++n < 3);
  return cur;
}
/** literal ç / \\u00e7 sequences inside string values → real characters */
export function decodeEscapesInValue(s) {
  return s.replace(/\\+u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\+x([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}
/** in raw text (not parsed): only decode escapes that cannot break JSON syntax */
export function decodeEscapesInText(s) {
  return s.replace(/\\+u([0-9a-fA-F]{4})/g, (m, h) => { const c = parseInt(h, 16); return c < 0x20 || c === 0x22 || c === 0x5C ? m : String.fromCharCode(c); });
}
const INVIS = /[​-‏‪-‮⁠-⁤⁦-⁩﻿­᠎]/g;
export function cleanInvisible(s) { return s.replace(INVIS, '').replace(/[   ]/g, ' '); }
export function escapeNonAscii(s) { return s.replace(/[^\x00-\x7f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); }
export const nfc = s => s.normalize('NFC');
export function countInvisible(s) { return (s.match(INVIS) || []).length; }
export function looksMojibake(s) { return /(?:Ã[\u0080-¿]|Ä[\u0080-¿]|Å[\u0080-¿]|É[™\u0080-¿]|Ð[\u0080-¿]|Ñ[\u0080-¿]|â€)/.test(s); }
export function hasEscapes(s) { return /\\u[0-9a-fA-F]{4}/.test(s); }

/** walk a parsed JSON value and map every string (keys too) */
export function mapStrings(v, f) {
  if (typeof v === 'string') return f(v);
  if (Array.isArray(v)) return v.map(x => mapStrings(x, f));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) Object.defineProperty(o, f(k), {value: mapStrings(v[k], f), enumerable: true, writable: true, configurable: true});
    return o;
  }
  return v;
}

/** Lenient JSON repair: comments, trailing commas, single quotes, unquoted keys, Python/JS literals */
export function repairJson(src) {
  let s = src.replace(/^﻿/, ''), out = '', i = 0;
  const n = s.length;
  const skipWs = j => { for (;;) { while (j < n && /\s/.test(s[j])) j++; if (s[j] === '/' && s[j + 1] === '/') { while (j < n && s[j] !== '\n') j++; continue; } if (s[j] === '/' && s[j + 1] === '*') { const e = s.indexOf('*/', j + 2); j = e < 0 ? n : e + 2; continue; } return j; } };
  const LIT = {True: 'true', False: 'false', None: 'null', undefined: 'null', NaN: 'null', Infinity: 'null', '-Infinity': 'null', true: 'true', false: 'false', null: 'null'};
  while (i < n) {
    const ch = s[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch; let j = i + 1, str = '';
      while (j < n && s[j] !== q) {
        if (s[j] === '\\') { const nx = s[j + 1]; if (nx === q && q !== '"') { str += q; j += 2; continue; } str += s[j] + (nx ?? ''); j += 2; continue; }
        if (s[j] === '"' && q !== '"') { str += '\\"'; j++; continue; }
        if (s[j] === '\n') { str += '\\n'; j++; continue; }
        if (s[j] === '\t') { str += '\\t'; j++; continue; }
        str += s[j]; j++;
      }
      out += '"' + str + '"'; i = j + 1; continue;
    }
    if (ch === '/' && (s[i + 1] === '/' || s[i + 1] === '*')) { i = skipWs(i); continue; }
    if (ch === ',') { const j = skipWs(i + 1); if (s[j] === '}' || s[j] === ']' || j >= n) { i = j; continue; } out += ','; i++; continue; }
    if (/[A-Za-z_$-]/.test(ch) && !(ch === '-' && /[0-9.]/.test(s[i + 1]))) {
      let j = i + 1; while (j < n && /[\w$.-]/.test(s[j])) j++;
      const word = s.slice(i, j); const k = skipWs(j);
      if (s[k] === ':') out += JSON.stringify(word);
      else out += LIT[word] ?? JSON.stringify(word);
      i = j; continue;
    }
    if (ch === '+' && /[0-9]/.test(s[i + 1])) { i++; continue; }
    out += ch; i++;
  }
  // missing commas between values on separate lines: `"a": 1\n "b": 2`
  out = out.replace(/(["\d\]}]|true|false|null)(\s*\n\s*)(?=["{\[])/g, (m, a, ws) => a + ',' + ws);
  return out;
}
