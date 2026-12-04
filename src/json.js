import {syntaxTree, ensureSyntaxTree, foldEffect, unfoldAll, foldedRanges} from '@codemirror/language';
import {EditorSelection} from '@codemirror/state';
import {EditorView} from '@codemirror/view';
import {$, esc, fmtBytes, fmtNum, debounce, toast, copyText, saveOut, pickFiles, makeEditor, makeSplit, seg, wireZoom, clampFs, setErrLine, MOD, byteSize} from './core.js';
import {fixMojibake, decodeEscapesInValue, decodeEscapesInText, cleanInvisible, escapeNonAscii, nfc, mapStrings, repairJson, looksMojibake, hasEscapes, countInvisible} from './unicode.js';

// ---- worker: parse + stringify off the main thread so big payloads don't freeze the UI
const WORKER_SRC = `
function sortKeys(v){if(Array.isArray(v))return v.map(sortKeys);if(v&&typeof v==='object'){const o={};for(const k of Object.keys(v).sort((a,b)=>a.localeCompare(b)))Object.defineProperty(o,k,{value:sortKeys(v[k]),enumerable:true,writable:true,configurable:true});return o}return v}
function stats(v){let nodes=0,depth=0;const st=[[v,1]];while(st.length){const [x,d]=st.pop();nodes++;if(d>depth)depth=d;if(x&&typeof x==='object'){if(Array.isArray(x)){for(let i=0;i<x.length;i++)st.push([x[i],d+1])}else for(const k in x)st.push([x[k],d+1])}}return{nodes,depth,type:Array.isArray(v)?'array['+v.length+']':v===null?'null':typeof v==='object'?'object{'+Object.keys(v).length+'}':typeof v}}
onmessage=e=>{const {id,text,indent,sort,op}=e.data;const t0=performance.now();try{let v=JSON.parse(text.replace(/^\\uFEFF/,''));if(op==='unwrap'){if(typeof v!=='string')throw new Error('Input is not a JSON string literal');v=JSON.parse(v)}if(sort)v=sortKeys(v);let out;if(op==='minify')out=JSON.stringify(v);else if(op==='wrap')out=JSON.stringify(JSON.stringify(v));else out=JSON.stringify(v,null,indent==='tab'?'\\t':+indent);postMessage({id,ok:true,out,ms:performance.now()-t0,stats:stats(v),isString:typeof v==='string'})}catch(err){postMessage({id,ok:false,msg:String(err&&err.message||err),ms:performance.now()-t0})}}`;
let worker = null, reqId = 0; const pending = new Map();
function getWorker() {
  if (worker !== null) return worker;
  try {
    worker = new Worker(URL.createObjectURL(new Blob([WORKER_SRC], {type: 'text/javascript'})));
    worker.onmessage = e => { const r = pending.get(e.data.id); pending.delete(e.data.id); r?.(e.data); };
    worker.onerror = () => { worker = false; };
  } catch { worker = false; }
  return worker;
}
function inlineRun(msg) { // fallback when workers are unavailable
  let res;
  // eslint-disable-next-line no-new-func
  const handler = new Function('postMessage', WORKER_SRC.replace('onmessage=', 'return '))(r => { res = r; });
  handler({data: msg}); return res;
}
function runJson(msg) {
  const w = getWorker();
  if (!w) return Promise.resolve(inlineRun({...msg, id: 0}));
  return new Promise(res => { const id = ++reqId; pending.set(id, res); w.postMessage({...msg, id}); });
}

function errPos(msg, text) {
  let m = /line (\d+) column (\d+)/.exec(msg);
  if (m) { let line = +m[1], col = +m[2], pos = 0; for (let l = 1; l < line; l++) { pos = text.indexOf('\n', pos) + 1; if (!pos) break; } return {pos: pos + col - 1, line, col}; }
  m = /position (\d+)/.exec(msg);
  if (m) { const pos = +m[1]; const before = text.slice(0, pos); const line = before.split('\n').length; return {pos, line, col: pos - before.lastIndexOf('\n')}; }
  if (/end of (JSON|data) input/i.test(msg)) { const pos = text.length; const before = text; return {pos, line: before.split('\n').length, col: pos - before.lastIndexOf('\n')}; }
  return null;
}

// JSON path of the value under the cursor (from the lezer tree)
function pathAt(state, pos) {
  const tree = syntaxTree(state); let node = tree.resolveInner(pos, -1);
  if (node.name === '{' || node.name === '[' || node.name === ',' ) node = tree.resolveInner(pos, 1);
  const parts = []; let prev = null;
  for (let n = node; n; prev = n, n = n.parent) {
    if (n.name === 'Property') {
      const k = n.getChild('PropertyName'); if (k) { let key; try { key = JSON.parse(state.sliceDoc(k.from, k.to)); } catch { key = state.sliceDoc(k.from, k.to); } parts.unshift(/^[A-Za-z_$][\w$]*$/.test(key) ? '.' + key : '[' + JSON.stringify(key) + ']'); }
    } else if (n.name === 'Array' && prev) {
      let i = 0; for (let c = n.firstChild; c; c = c.nextSibling) { if (c.from >= prev.from && c.to <= prev.to) break; if (!['[', ']', ',', '⚠', 'LineComment', 'BlockComment'].includes(c.name)) i++; }
      if (prev.name !== '[' && prev.name !== ']') parts.unshift('[' + i + ']');
    }
  }
  return '$' + parts.join('');
}

function foldLevel(view, level) {
  const st = view.state; const tree = ensureSyntaxTree(st, st.doc.length, 8000) || syntaxTree(st);
  unfoldAll(view);
  const effects = [];
  const walk = (node, depth) => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.name === 'Object' || c.name === 'Array') {
        if (depth + 1 > level) { if (st.doc.lineAt(c.from).number !== st.doc.lineAt(c.to).number) effects.push(foldEffect.of({from: c.from + 1, to: c.to - 1})); }
        else walk(c, depth + 1);
      } else if (c.name === 'Property') walk(c, depth);
    }
  };
  walk(tree.topNode, 0);
  if (effects.length) view.dispatch({effects});
  return effects.length;
}

const SAMPLE = `{"city":"Bak\\u0131","note":"Åžəhər mÉ™rkÉ™zi â€” broken encoding","tags":["json","unicode","baba"],"stats":{"users":1284,"active":true,"ratio":0.734,"history":[{"day":"2026-12-01","value":42},{"day":"2026-12-02","value":57}]},"owner":null}`;

export const jsonTool = {
  id: 'json', name: 'JSON', title: 'JSON Formatter', color: '#f5a524', glyph: '{ }',
  desc: 'Paste on the left, get clean JSON on the right. Handles big payloads, repairs broken JSON and fixes unicode.',
  feats: ['Format / minify', 'Collapse levels', 'Unicode fix', 'Repair', 'JSON path'],
  create(el, st, ctx) {
    const s = {input: st.input ?? SAMPLE, indent: st.indent ?? '2', sort: !!st.sort, auto: st.auto ?? true, wrap: !!st.wrap, fs: st.fs || 13, split: st.split || '46%', escapeOut: false};
    el.innerHTML = `
<div class="toolbar">
  <button class="btn primary" data-a="format" title="Format (${MOD}+Enter)">Format</button>
  <span class="seg-l">Indent</span><div class="seg" data-g="indent"><button data-v="2">2</button><button data-v="4">4</button><button data-v="tab">Tab</button></div>
  <button class="btn" data-a="minify" title="Minify (${MOD}+Shift+M)">Minify</button>
  <button class="btn" data-t="sort" title="Sort object keys A→Z">Sort keys</button>
  <button class="btn" data-a="repair" title="Fix comments, trailing commas, single quotes, unquoted keys, True/None…">Repair</button>
  <details class="dd"><summary class="btn">Unicode</summary><div class="dd-menu">
    <button data-a="u-all">Fix everything <small>recommended</small></button><hr>
    <button data-a="u-decode">Decode \\uXXXX escapes <small>\\u0259 → ə</small></button>
    <button data-a="u-moji">Fix broken encoding <small>Ã¶ → ö</small></button>
    <button data-a="u-clean">Remove invisible characters <small>ZWSP, BOM</small></button>
    <button data-a="u-nfc">Normalize (NFC)</button><hr>
    <button data-a="u-escape">Escape non-ASCII → \\uXXXX</button>
  </div></details>
  <details class="dd"><summary class="btn">String</summary><div class="dd-menu">
    <button data-a="unwrap">Parse stringified JSON <small>"{\\"a\\":1}" → {…}</small></button>
    <button data-a="wrapstr">Convert JSON to a string literal</button>
  </div></details>
  <span class="sep"></span>
  <button class="btn" data-a="fold0" title="Collapse all">Collapse</button>
  <span class="seg-l">Level</span><div class="seg" data-g="level"><button data-v="1">1</button><button data-v="2">2</button><button data-v="3">3</button></div>
  <button class="btn" data-a="unfold" title="Expand all">Expand</button>
  <span class="grow"></span>
  <label class="chk" title="Format automatically while typing (inputs under 3 MB)"><input type="checkbox" data-o="auto"> Auto</label>
  <button class="btn icon" data-t="wrap" title="Wrap long lines"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4h12M2 8h9.5a2.5 2.5 0 0 1 0 5H8m0 0 2-2m-2 2 2 2M2 12h3"/></svg></button>
  <div class="zoom" title="Font size (${MOD}+= / ${MOD}+-)"><button data-a="zout">−</button><span></span><button data-a="zin">+</button></div>
</div>
<div class="panes" style="--split:${s.split}">
  <div class="pane"><div class="pane-h"><span class="lbl">Input</span><span class="grow"></span><button class="mini" data-a="open">Open file</button><button class="mini" data-a="sample">Sample</button><button class="mini" data-a="clear">Clear</button></div><div class="cm-host" data-h="in"></div></div>
  <div class="split"></div>
  <div class="pane"><div class="pane-h"><span class="lbl">Output</span><span class="path" title="JSON path at cursor — click to copy"></span><span class="grow"></span><button class="mini" data-a="copy">Copy</button><button class="mini" data-a="copymin">Copy minified</button><button class="mini" data-a="use" title="Move output to input">⇐ Use</button><button class="mini" data-a="save">Save</button></div><div class="cm-host" data-h="out"></div></div>
</div>
<div class="status"><span data-s="state"></span><span data-s="hint"></span><span class="grow"></span><span data-s="info"></span></div>`;
    el.style.setProperty('--fs', s.fs + 'px');
    const panes = $('.panes', el), stState = $('[data-s=state]', el), stInfo = $('[data-s=info]', el), stHint = $('[data-s=hint]', el), pathEl = $('.path', el);
    const persist = () => ctx.changed();
    let lastOk = false, lastStats = null, busy = 0;

    const zoom = d => { s.fs = clampFs(s.fs + d); el.style.setProperty('--fs', s.fs + 'px'); showZ(); inp.measure(); out.measure(); persist(); };
    const inp = makeEditor($('[data-h=in]', el), {doc: s.input, lang: 'JSON', wrap: s.wrap, onZoom: zoom,
      onChange: () => { s.input = inp.text; persist(); inp.view.dispatch({effects: setErrLine.of(null)}); if (s.auto && inp.view.state.doc.length < 3e6) autoFmt(); else autoFmt.cancel?.(); },
      keys: [{key: 'Mod-Enter', run: () => (run('format'), true)}, {key: 'Mod-Shift-m', run: () => (run('minify'), true)}]});
    const out = makeEditor($('[data-h=out]', el), {doc: '', lang: 'JSON', wrap: s.wrap, onZoom: zoom,
      onSelection: debounce(v => { if (lastOk && v.state.doc.length < 2e7) pathEl.textContent = pathAt(v.state, v.state.selection.main.head); }, 120),
      keys: [{key: 'Mod-Enter', run: () => (run('format'), true)}]});
    const showZ = wireZoom(el, () => s.fs, v => { s.fs = clampFs(v); el.style.setProperty('--fs', s.fs + 'px'); inp.measure(); out.measure(); persist(); });
    makeSplit(panes, $('.split', el), v => { s.split = v; persist(); });

    const setState = (cls, html) => { stState.className = cls; stState.innerHTML = html; };
    const info = (text, statsObj, ms) => {
      const parts = [fmtBytes(byteSize(text)), fmtNum(out.view.state.doc.lines) + ' lines'];
      if (statsObj) parts.unshift(statsObj.type, fmtNum(statsObj.nodes) + ' nodes', 'depth ' + statsObj.depth);
      if (ms != null) parts.push(ms.toFixed(0) + ' ms');
      stInfo.textContent = parts.join('  ·  ');
    };
    const hints = text => {
      const h = [];
      if (looksMojibake(text)) h.push('<button class="link" data-a="u-moji">broken encoding detected — fix</button>');
      if (/\\\\u[0-9a-fA-F]{4}/.test(text)) h.push('<button class="link" data-a="u-decode">\\u escapes — decode</button>');
      if (countInvisible(text)) h.push(`<button class="link" data-a="u-clean">${countInvisible(text)} invisible chars — remove</button>`);
      stHint.innerHTML = h.join(' &nbsp; ');
    };

    async function run(op = 'format', textOverride) {
      const text = textOverride ?? inp.text;
      if (!text.trim()) { out.setText(''); setState('', 'Paste JSON on the left'); stInfo.textContent = ''; stHint.innerHTML = ''; lastOk = false; return; }
      const my = ++busy; setState('', 'Working…');
      const r = await runJson({op, text, indent: s.indent, sort: s.sort});
      if (my !== busy) return;
      if (r.ok) {
        lastOk = true; lastStats = r.stats;
        out.setText(r.out);
        inp.view.dispatch({effects: setErrLine.of(null)});
        setState('ok', `<span class="dot"></span>Valid JSON${op === 'minify' ? ' · minified' : ''}${s.sort ? ' · keys sorted' : ''}`);
        info(r.out, r.stats, r.ms); hints(r.out);
        if (r.isString && /^\s*[\[{]/.test(r.out.slice(1, 40).replace(/\\"/g, '"'))) stHint.innerHTML = '<button class="link" data-a="unwrap">This is stringified JSON — parse it</button>';
        pathEl.textContent = '';
      } else {
        lastOk = false;
        const p = errPos(r.msg, text);
        if (p) inp.view.dispatch({effects: setErrLine.of(p.pos)});
        setState('err', `<span class="dot"></span>${esc(r.msg.replace(/^JSON\.parse: /, ''))}${p ? ` — <button class="link" data-go="${p.pos}">go to line ${p.line}:${p.col}</button>` : ''} &nbsp;<button class="link" data-a="repair">try Repair</button>`);
        stHint.innerHTML = ''; stInfo.textContent = fmtBytes(byteSize(text));
      }
    }
    const autoFmt = debounce(() => run('format'), 350);

    // unicode fixes — applied to output (or input if no output), value-aware when JSON is valid
    function unicodeFix(kind) {
      const src = out.text.trim() ? out.text : inp.text;
      const fns = {decode: [decodeEscapesInValue, decodeEscapesInText], moji: [fixMojibake, fixMojibake], clean: [cleanInvisible, cleanInvisible], nfc: [nfc, nfc]};
      const chain = kind === 'all' ? ['clean', 'decode', 'moji', 'nfc'] : [kind];
      if (kind === 'escape') { out.setText(escapeNonAscii(src)); toast('Non-ASCII escaped'); return; }
      let v, parsed = false;
      try { v = JSON.parse(src.replace(/^\uFEFF/, '')); parsed = true; } catch {}
      let changed = 0;
      if (parsed) {
        v = mapStrings(v, str => { let x = str; for (const k of chain) x = fns[k][0](x); if (x !== str) changed++; return x; });
        out.setText(JSON.stringify(v, null, s.indent === 'tab' ? '\t' : +s.indent));
        toast(changed ? `Fixed ${changed} string${changed > 1 ? 's' : ''}` : 'Nothing to fix');
      } else {
        let x = src; for (const k of chain) x = fns[k][1](x);
        out.setText(x); toast(x !== src ? 'Text fixed (JSON is not valid yet)' : 'Nothing to fix');
      }
      hints(out.text);
    }

    const actions = {
      format: () => run('format'), minify: () => run('minify'), unwrap: () => run('unwrap'), wrapstr: () => run('wrap'),
      repair: () => { const fixed = repairJson(inp.text); if (fixed === inp.text) { toast('Nothing to repair'); return; } inp.setText(fixed); run('format', fixed).then(() => toast(lastOk ? 'Repaired' : 'Partly repaired — see error')); },
      'u-all': () => unicodeFix('all'), 'u-decode': () => unicodeFix('decode'), 'u-moji': () => unicodeFix('moji'), 'u-clean': () => unicodeFix('clean'), 'u-nfc': () => unicodeFix('nfc'), 'u-escape': () => unicodeFix('escape'),
      fold0: () => { const n = foldLevel(out.view, 0); if (!n) toast('Nothing to collapse'); },
      unfold: () => unfoldAll(out.view),
      copy: () => copyText(out.text || inp.text),
      copymin: () => { try { copyText(JSON.stringify(JSON.parse(out.text || inp.text)), 'Copied minified'); } catch { toast('Not valid JSON', 'err'); } },
      use: () => { if (!out.text) return; inp.setText(out.text); toast('Output moved to input'); },
      save: () => saveOut('formatted.json', out.text || inp.text),
      open: async () => { const [f] = await pickFiles({accept: '.json,.txt,.jsonl,.log,application/json'}); if (f) { inp.setText(await f.text()); run('format'); ctx.setTitle?.(f.name); } },
      sample: () => { inp.setText(SAMPLE); run('format'); },
      clear: () => { inp.setText(''); out.setText(''); inp.focus(); },
    };
    el.addEventListener('click', e => {
      const go = e.target.closest('[data-go]');
      if (go) { const pos = Math.min(+go.dataset.go, inp.view.state.doc.length); inp.view.dispatch({selection: {anchor: pos}, effects: EditorView.scrollIntoView(pos, {y: 'center'})}); inp.focus(); return; }
      const b = e.target.closest('[data-a]'); if (b && actions[b.dataset.a]) actions[b.dataset.a]();
      const tg = e.target.closest('[data-t]');
      if (tg) { const k = tg.dataset.t; s[k] = !s[k]; tg.classList.toggle('on', s[k]); if (k === 'wrap') { inp.setWrap(s.wrap); out.setWrap(s.wrap); } else run('format'); persist(); }
    });
    pathEl.onclick = () => pathEl.textContent && copyText(pathEl.textContent, 'Path copied');
    seg(el, 'indent', s.indent, v => { s.indent = v; persist(); run('format'); });
    seg(el, 'level', '', v => { const n = foldLevel(out.view, +v); if (!n) toast('Nothing deeper than level ' + v); });
    const autoBox = $('[data-o=auto]', el); autoBox.checked = s.auto; autoBox.onchange = () => { s.auto = autoBox.checked; persist(); };
    $('[data-t=sort]', el).classList.toggle('on', s.sort); $('[data-t=wrap]', el).classList.toggle('on', s.wrap);
    // paste: always format immediately
    inp.view.dom.addEventListener('paste', () => setTimeout(() => run('format'), 0));
    run('format');

    return {
      serialize: () => ({input: s.input.length < 15e6 ? s.input : '', indent: s.indent, sort: s.sort, auto: s.auto, wrap: s.wrap, fs: s.fs, split: s.split}),
      onShow: () => { inp.measure(); out.measure(); },
      focus: () => inp.focus(),
      zoom: d => d === 0 ? (s.fs = 13, zoom(0)) : zoom(d),
      save: () => actions.save(), open: () => actions.open(),
      commands: () => [
        ['Format JSON', actions.format, MOD + '+Enter'], ['Minify JSON', actions.minify], ['Repair JSON', actions.repair], ['Fix all unicode issues', actions['u-all']],
        ['Decode \\u escapes', actions['u-decode']], ['Fix broken encoding (mojibake)', actions['u-moji']], ['Collapse all', actions.fold0], ['Expand all', actions.unfold],
        ['Copy output', actions.copy], ['Parse stringified JSON', actions.unwrap],
      ],
    };
  },
};
