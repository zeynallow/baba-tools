import {EditorSelection} from '@codemirror/state';
import {EditorView} from '@codemirror/view';
import {openSearchPanel, gotoLine} from '@codemirror/search';
import {$, $$, esc, fmtBytes, fmtNum, debounce, uid, toast, copyText, saveOut, pickFiles, makeEditor, wireZoom, clampFs, modal, confirmBox, fileDialog, cap, hasFs, baseName, LANGS, langForName, MOD, isMac} from './core.js';
import {fixMojibake, cleanInvisible, decodeEscapesInValue} from './unicode.js';
import {analyzeDups, dedupe} from './lists.js';
import {applyLineMarks} from './core.js';

const ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1251', 'windows-1252', 'windows-1254', 'iso-8859-9', 'koi8-r'];
function decodeBytes(buf, forced) {
  const b = new Uint8Array(buf);
  if (forced) return {text: new TextDecoder(forced).decode(b), enc: forced};
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return {text: new TextDecoder('utf-8').decode(b.subarray(3)), enc: 'utf-8', bom: true};
  if (b[0] === 0xFF && b[1] === 0xFE) return {text: new TextDecoder('utf-16le').decode(b.subarray(2)), enc: 'utf-16le'};
  if (b[0] === 0xFE && b[1] === 0xFF) return {text: new TextDecoder('utf-16be').decode(b.subarray(2)), enc: 'utf-16be'};
  try { return {text: new TextDecoder('utf-8', {fatal: true}).decode(b), enc: 'utf-8'}; }
  catch { return {text: new TextDecoder('windows-1252').decode(b), enc: 'windows-1252', guessed: true}; }
}

const WELCOME = `Baba editor — quick tour (this tab is a scratch file; close it any time)

Column / box selection   Alt + drag with the mouse  (Option + drag on Mac)
Add a cursor              ${MOD} + click,  or ${isMac ? 'Cmd' : 'Ctrl'} + Alt + ↑ / ↓
Jump all cursors          End → every cursor to its own line end, Home → line start
Next match                ${MOD} + D      all matches  ${MOD} + Shift + L
Find / replace            ${MOD} + F      go to line  ${MOD} + G
Bulk edit lines           toolbar → Lines  (sort, unique, trim…)  ·  Wrap lines  (add ' and ', to every line)

Try it: Alt+drag down these 4 lines from the start, press End, then type ',  — or use "Wrap lines".
apple
banana
cherry
dragon fruit
`;

export const editorTool = {
  id: 'editor', name: 'Editor', title: 'Text Editor', color: '#2fbf8f', glyph: 'Tx',
  desc: 'Fast multi-tab editor in the spirit of EmEditor/Sublime: column selection, multi-cursor, bulk line tools, big files.',
  feats: ['Alt+drag column select', 'Multi-cursor', 'Big files', 'Bulk line tools', 'Save to disk'],
  create(el, st, ctx) {
    const s = {wrap: !!st.wrap, ws: !!st.ws, fs: st.fs || 13, active: st.active || null};
    let files = (st.files || []).map(f => ({...f, id: f.id || uid()}));
    if (!files.length) files = [{id: uid(), name: 'welcome.txt', text: WELCOME, lang: 'Plain text', dirty: false}];
    let untitled = files.filter(f => /^untitled/.test(f.name)).length;
    el.innerHTML = `
<div class="toolbar">
  <button class="btn" data-a="new" title="New file (Alt+N)">New</button>
  <button class="btn" data-a="open" title="Open files (${MOD}+O)">Open</button>
  <button class="btn" data-a="openpath" data-fs title="Open from a folder on disk, keeps the path so Save writes back">Open from disk</button>
  <button class="btn primary" data-a="save" title="Save (${MOD}+S)">Save</button>
  <button class="btn" data-a="saveas" title="Save as… (${MOD}+Shift+S)">Save as</button>
  <span class="sep"></span>
  <details class="dd"><summary class="btn">Lines</summary><div class="dd-menu">
    <button data-l="sort">Sort A → Z</button><button data-l="sortd">Sort Z → A</button><button data-l="sortn">Sort numerically</button>
    <button data-a="dups">Find & remove duplicates…</button><button data-l="rev">Reverse order</button><button data-l="shuffle">Shuffle</button><hr>
    <button data-l="trim">Trim whitespace</button><button data-l="empty">Remove empty lines</button><button data-l="num">Number lines</button><hr>
    <button data-l="upper">UPPERCASE</button><button data-l="lower">lowercase</button><button data-l="title">Title Case</button><hr>
    <button data-l="moji">Fix broken encoding <small>Ã¶ → ö</small></button><button data-l="unesc">Decode \\uXXXX</button><button data-l="invis">Remove invisible chars</button>
  </div></details>
  <button class="btn" data-a="dups" title="Show duplicate lines, then remove them">Duplicates…</button>
  <button class="btn" data-a="wraplines" title="Add a prefix / suffix to every line (e.g. 'value',)">Wrap lines…</button>
  <button class="btn" data-a="join" title="Join lines with a separator">Join…</button>
  <button class="btn" data-a="split" title="Split by a separator into lines">Split…</button>
  <span class="sep"></span>
  <button class="btn icon" data-a="find" title="Find / replace (${MOD}+F)"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/></svg></button>
  <button class="btn" data-a="goto" title="Go to line (${MOD}+G)">Ln…</button>
  <span class="grow"></span>
  <button class="btn icon" data-t="ws" title="Show whitespace">·</button>
  <button class="btn icon" data-t="wrap" title="Word wrap (Alt+Z)"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4h12M2 8h9.5a2.5 2.5 0 0 1 0 5H8m0 0 2-2m-2 2 2 2M2 12h3"/></svg></button>
  <div class="zoom" title="Font size (${MOD}+= / ${MOD}+-)"><button data-a="zout">−</button><span></span><button data-a="zin">+</button></div>
</div>
<div class="ftabs"></div>
<div class="pane" style="flex:1;position:relative"><div class="cm-host"></div><div class="dropzone">Drop files to open</div></div>
<div class="status"><span data-s="pos"></span><span data-s="sel"></span><span class="grow"></span><span data-s="size"></span>
  <button class="pill" data-a="eol" title="Line endings used when saving"></button>
  <select class="pill" data-o="enc" title="Reopen with encoding (files opened in this session)">${ENCODINGS.map(e => `<option>${e}</option>`).join('')}</select>
  <select class="pill" data-o="lang" title="Syntax">${LANGS.map(l => `<option>${esc(l.name)}</option>`).join('')}</select></div>`;
    el.style.setProperty('--fs', s.fs + 'px');
    const tabsEl = $('.ftabs', el), host = $('.cm-host', el), paneEl = host.parentElement;
    const stPos = $('[data-s=pos]', el), stSel = $('[data-s=sel]', el), stSize = $('[data-s=size]', el), eolBtn = $('[data-a=eol]', el), encSel = $('[data-o=enc]', el), langSel = $('[data-o=lang]', el);
    const persist = () => ctx.changed();
    const bytesCache = new Map(); // id -> ArrayBuffer for re-decoding
    let cur = null;

    const zoom = d => { s.fs = clampFs(s.fs + d); el.style.setProperty('--fs', s.fs + 'px'); showZ(); ed.measure(); persist(); };
    const updateStatus = debounce(() => {
      if (!cur) return;
      const st = ed.view.state, sel = st.selection, m = sel.main, line = st.doc.lineAt(m.head);
      stPos.textContent = `Ln ${fmtNum(line.number)}, Col ${m.head - line.from + 1}`;
      const selChars = sel.ranges.reduce((a, r) => a + (r.to - r.from), 0);
      stSel.textContent = (sel.ranges.length > 1 ? `${sel.ranges.length} cursors` : '') + (selChars ? `${sel.ranges.length > 1 ? ' · ' : ''}${fmtNum(selChars)} selected` : '');
      stSize.textContent = `${fmtNum(st.doc.lines)} lines · ${fmtBytes(st.doc.length)}`;
    }, 60);
    const ed = makeEditor(host, {doc: '', wrap: s.wrap, whitespace: s.ws, onZoom: zoom,
      onChange: () => { if (cur && !cur.dirty) { cur.dirty = true; renderTabs(); } if (cur) { cur._changed = true; persist(); } updateStatus(); },
      onSelection: updateStatus,
      keys: [
        {key: 'Mod-s', run: () => (save(cur), true), preventDefault: true}, {key: 'Mod-Shift-s', run: () => (save(cur, true), true), preventDefault: true},
        {key: 'Mod-o', run: () => (openFiles(), true), preventDefault: true}, {key: 'Alt-n', run: () => (newFile(), true)}, {key: 'Alt-z', run: () => (toggle('wrap'), true)},
        {key: 'Mod-Alt-Shift-w', run: () => (closeFile(cur), true)}, {key: 'Escape', run: v => { if (v.state.selection.ranges.length > 1) { v.dispatch({selection: EditorSelection.single(v.state.selection.main.head)}); return true; } return false; }},
      ]});
    const showZ = wireZoom(el, () => s.fs, v => { s.fs = clampFs(v); el.style.setProperty('--fs', s.fs + 'px'); ed.measure(); persist(); });

    // ---- files
    const stash = () => { if (cur) { cur.state = ed.view.state; } };
    function textOf(f) { return f.state ? f.state.doc.toString() : f.text ?? ''; }
    function activate(f) {
      if (!f) return;
      stash(); cur = f; s.active = f.id;
      if (!f.state) f.state = ed.newState(f.text ?? '', f.lang, s.wrap, s.ws), delete f.text;
      ed.view.setState(f.state);
      // re-apply global toggles to this state
      ed.setWrap(s.wrap); ed.setWhitespace(s.ws);
      langSel.value = f.lang || 'Plain text'; encSel.value = f.enc || 'utf-8'; encSel.disabled = !bytesCache.has(f.id);
      eolBtn.textContent = f.eol === '\r\n' ? 'CRLF' : 'LF';
      renderTabs(); updateStatus(); ed.focus(); persist();
      if (f.state.doc.length > 4e6) toast('Large file: syntax colouring is off for speed');
    }
    function renderTabs() {
      tabsEl.innerHTML = files.map(f => `<div class="ftab ${f === cur ? 'on' : ''} ${f.dirty ? 'dirty' : ''}" data-id="${f.id}" title="${esc(f.path || f.name)}" draggable="true"><span class="fn">${esc(f.name)}</span><button class="fx" data-x="${f.id}" title="Close">×</button></div>`).join('') + `<button class="ftab-add" data-a="new" title="New file (Alt+N)">+</button>`;
      cur && tabsEl.querySelector('.ftab.on')?.scrollIntoView({block: 'nearest', inline: 'nearest'});
      ctx.setTitle?.(cur ? 'Editor · ' + cur.name : 'Editor', true);
    }
    function addFile({name, text, path, eol, enc, buf, handle}) {
      const f = {id: uid(), name, path, handle, lang: langForName(name).name, eol: eol || (text.includes('\r\n') ? '\r\n' : '\n'), enc: enc || 'utf-8', dirty: false, text};
      // replace a pristine welcome/untitled file
      if (files.length === 1 && !files[0].dirty && !files[0].path && (files[0].name === 'welcome.txt' || (/^untitled/.test(files[0].name) && !textOf(files[0])))) files = [];
      if (buf && buf.byteLength < 60 * 1048576) bytesCache.set(f.id, buf);
      files.push(f); activate(f); return f;
    }
    function newFile() { untitled++; addFile({name: `untitled-${untitled}.txt`, text: ''}); }
    async function readFile(file, handle) {
      if (file.size > 300 * 1048576) { toast(`${file.name} is ${fmtBytes(file.size)} — too big for the browser editor`, 'err'); return; }
      const buf = await file.arrayBuffer(); const d = decodeBytes(buf);
      addFile({name: file.name, text: d.text, enc: d.enc, buf, handle});
      if (d.guessed) toast(`${file.name}: not valid UTF-8, opened as windows-1252 — change encoding in the status bar`);
    }
    async function openFiles() {
      if (window.showOpenFilePicker && !window.claude) { // web: keep a handle so Save writes back to the same file
        try { const hs = await window.showOpenFilePicker({multiple: true}); for (const h of hs) await readFile(await h.getFile(), h); return; }
        catch (e) { if (e?.name === 'AbortError') return; }
      }
      const fs = await pickFiles({multiple: true}); for (const f of fs) await readFile(f);
    }
    async function openPath() {
      const p = await fileDialog({mode: 'open'}); if (!p) return;
      const ex = files.find(f => f.path === p); if (ex) return activate(ex);
      try {
        const st = await cap.desktop.fs.stat(p); if (st.size > 300 * 1048576) { toast('File is too big: ' + fmtBytes(st.size), 'err'); return; }
        const b64 = await cap.desktop.fs.readFile(p, 'base64');
        const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        const d = decodeBytes(u.buffer); addFile({name: baseName(p), path: p, text: d.text, enc: d.enc, buf: u.buffer});
      } catch (e) { toast('Could not open: ' + e.message, 'err'); }
    }
    async function save(f, as = false) {
      if (!f) return;
      if (f === cur) stash();
      const text = f.state ? f.state.doc.sliceString(0, f.state.doc.length, f.eol || '\n') : (f.text || '');
      await cap.ready;
      if (f.handle && !as) {
        try {
          if (f.handle.queryPermission && await f.handle.queryPermission({mode: 'readwrite'}) !== 'granted') await f.handle.requestPermission({mode: 'readwrite'});
          const w = await f.handle.createWritable(); await w.write(text); await w.close();
          f.dirty = false; renderTabs(); persist(); toast('Saved ' + f.name); return;
        } catch (e) { if (e?.name === 'AbortError') return; toast('Could not save: ' + e.message, 'err'); return; }
      }
      if (!hasFs() && !window.claude && window.showSaveFilePicker) {
        try {
          const h = await window.showSaveFilePicker({suggestedName: f.name}); const w = await h.createWritable(); await w.write(text); await w.close();
          f.handle = h; f.name = h.name; f.dirty = false; f.lang = langForName(f.name).name; if (f === cur) { ed.setLang(f.lang); langSel.value = f.lang; } renderTabs(); persist(); toast('Saved ' + f.name); return;
        } catch (e) { if (e?.name === 'AbortError') return; }
      }
      if (hasFs() && (f.path && !as)) {
        try { await cap.desktop.fs.writeFile(f.path, text, 'utf8'); f.dirty = false; renderTabs(); persist(); toast('Saved ' + f.path); } catch (e) { toast('Could not save: ' + e.message, 'err'); }
        return;
      }
      if (hasFs()) {
        const p = await fileDialog({mode: 'save', name: f.name}); if (!p) return;
        try { await cap.desktop.fs.writeFile(p, text, 'utf8'); f.path = p; f.name = baseName(p); f.dirty = false; f.lang = langForName(f.name).name; if (f === cur) { ed.setLang(f.lang); langSel.value = f.lang; } renderTabs(); persist(); toast('Saved ' + p); }
        catch (e) { toast('Could not save: ' + e.message, 'err'); }
        return;
      }
      let name = f.name;
      if (as) { const n = await modal({title: 'Save as', html: `<label class="field"><span>File name</span><input class="inp" value="${esc(name)}"></label>`, actions: [{label: 'Cancel', value: null}, {label: 'Save', primary: true, value: c => $('input', c.box).value}]}); if (!n) return; name = n; }
      if (await saveOut(name, text)) { f.dirty = false; if (name !== f.name) { f.name = name; } renderTabs(); persist(); }
    }
    async function closeFile(f) {
      if (!f) return;
      if (f.dirty && textOf(f).length) {
        const r = await modal({title: `Save changes to ${f.name}?`, html: '<div>Your changes will be lost if you don’t save them.</div>', actions: [{label: 'Cancel', value: null}, {label: 'Don’t save', value: 'discard'}, {label: 'Save', primary: true, value: 'save'}]});
        if (!r) return; if (r === 'save') { await save(f); if (f.dirty) return; }
      }
      const i = files.indexOf(f); files.splice(i, 1); bytesCache.delete(f.id);
      if (!files.length) { cur = null; newFile(); return; }
      if (f === cur) { cur = null; activate(files[Math.min(i, files.length - 1)]); } else renderTabs();
      persist();
    }

    // ---- line tools
    function targetBlocks(v) {
      const st = v.state, sel = st.selection;
      if (sel.ranges.every(r => r.empty)) return [{from: 0, to: st.doc.length}];
      const blocks = [];
      for (const r of [...sel.ranges].sort((a, b) => a.from - b.from)) {
        const from = st.doc.lineAt(r.from).from, to = st.doc.lineAt(r.to).to;
        const last = blocks[blocks.length - 1];
        if (last && from <= last.to + 1) last.to = Math.max(last.to, to); else blocks.push({from, to});
      }
      return blocks;
    }
    function lineOp(fn, label) {
      const v = ed.view, blocks = targetBlocks(v);
      const changes = blocks.map(b => ({from: b.from, to: b.to, insert: fn(v.state.sliceDoc(b.from, b.to).split('\n')).join('\n')}));
      v.dispatch({changes, userEvent: 'input'}); v.focus(); if (label) toast(label);
    }
    const coll = new Intl.Collator(undefined, {numeric: false, sensitivity: 'base'});
    const LOPS = {
      sort: l => l.sort(coll.compare), sortd: l => l.sort(coll.compare).reverse(), sortn: l => l.sort((a, b) => (parseFloat(a) || 0) - (parseFloat(b) || 0) || coll.compare(a, b)),
      uniq: l => { const n0 = l.length; const r = [...new Set(l)]; toast(`Removed ${n0 - r.length} duplicate line(s)`); return r; },
      rev: l => l.reverse(), shuffle: l => { for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; } return l; },
      trim: l => l.map(x => x.trim()), empty: l => l.filter(x => x.trim()), num: l => { const w = String(l.length).length; return l.map((x, i) => String(i + 1).padStart(w, ' ') + '. ' + x); },
      upper: l => l.map(x => x.toLocaleUpperCase()), lower: l => l.map(x => x.toLocaleLowerCase()),
      title: l => l.map(x => x.toLocaleLowerCase().replace(/(^|[\s\-_(])(\p{L})/gu, (m, a, b) => a + b.toLocaleUpperCase())),
      moji: l => l.map(fixMojibake), unesc: l => l.map(decodeEscapesInValue), invis: l => l.map(cleanInvisible),
    };
    async function wrapLines() {
      const last = JSON.parse(localStorage.getItem('usta.wrap') || '{"pre":"\'","suf":"\',","skip":true,"lastNo":true}');
      const sampleLines = (() => { const v = ed.view, b = targetBlocks(v)[0]; return v.state.sliceDoc(b.from, Math.min(b.to, b.from + 2000)).split('\n').slice(0, 5); })();
      const r = await modal({title: 'Wrap every line', html: `
        <div class="row"><label class="field"><span>Prefix</span><input class="inp" data-p value="${esc(last.pre)}"></label><label class="field"><span>Suffix</span><input class="inp" data-s value="${esc(last.suf)}"></label></div>
        <div class="row"><button class="btn" data-pre="'|',">'x',</button><button class="btn" data-pre='"|",'>"x",</button><button class="btn" data-pre="(|),">(x),</button><button class="btn" data-pre="<li>|</li>">&lt;li&gt;</button><button class="btn" data-pre="|;">x;</button></div>
        <label class="chk"><input type="checkbox" data-k ${last.skip ? 'checked' : ''}> Skip empty lines</label>
        <label class="chk"><input type="checkbox" data-l ${last.lastNo ? 'checked' : ''}> No trailing comma/semicolon on the last line</label>
        <label class="chk"><input type="checkbox" data-t checked> Trim each line first</label>
        <div class="field"><span>Preview (selected lines, or the whole file)</span><div class="preview-box" data-v></div></div>`,
        actions: [{label: 'Cancel', value: null}, {label: 'Apply', primary: true, value: c => c.get()}],
        onMount(c) {
          const P = $('[data-p]', c.box), S = $('[data-s]', c.box), K = $('[data-k]', c.box), L = $('[data-l]', c.box), T = $('[data-t]', c.box), V = $('[data-v]', c.box);
          c.get = () => ({pre: P.value, suf: S.value, skip: K.checked, lastNo: L.checked, trim: T.checked});
          const upd = () => { V.textContent = apply(sampleLines, c.get()).join('\n') + (sampleLines.length >= 5 ? '\n…' : ''); };
          c.box.addEventListener('input', upd); c.box.addEventListener('change', upd);
          c.box.addEventListener('click', e => { const b = e.target.closest('[data-pre]'); if (b) { const [a, z] = b.dataset.pre.split('|'); P.value = a; S.value = z; upd(); } });
          upd();
        }});
      if (!r) return;
      localStorage.setItem('usta.wrap', JSON.stringify(r));
      lineOp(l => apply(l, r));
      function apply(lines, o) { lines = o.trim ? lines.map(x => x.trim()) : lines.slice(); if (o.skip) lines = lines.filter(x => x.length); const tail = o.suf.replace(/[,;]\s*$/, ''); return lines.map((x, i) => o.pre + x + (o.lastNo && i === lines.length - 1 ? tail : o.suf)); }
    }
    async function joinLines() {
      const sepv = await modal({title: 'Join lines', html: `<label class="field"><span>Separator — leave empty to join directly (\\n and \\t allowed)</span><input class="inp" value="" placeholder="nothing"></label>`, actions: [{label: 'Cancel', value: null}, {label: 'Join', primary: true, value: c => $('input', c.box).value}]});
      if (sepv == null) return; const sp = sepv.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
      lineOp(l => [l.filter(x => x.trim().length).join(sp)]);
    }
    async function splitLines() {
      const sepv = await modal({title: 'Split into lines', html: `<label class="field"><span>Split on (text; \\t allowed)</span><input class="inp" value=","></label><label class="chk"><input type="checkbox" checked data-tr> Trim pieces</label>`, actions: [{label: 'Cancel', value: null}, {label: 'Split', primary: true, value: c => ({sp: $('input.inp', c.box).value, tr: $('[data-tr]', c.box).checked})}]});
      if (!sepv || !sepv.sp) return; const sp = sepv.sp.replace(/\\t/g, '\t');
      lineOp(l => l.flatMap(x => x.split(sp).map(p => sepv.tr ? p.trim() : p)));
    }
    async function duplicates() {
      const v = ed.view, blocks = targetBlocks(v);
      const scoped = !(blocks.length === 1 && blocks[0].from === 0 && blocks[0].to === v.state.doc.length);
      // line numbers inside the doc for each analysed line
      const lines = [], lineNos = [];
      for (const b of blocks) { const first = v.state.doc.lineAt(b.from).number; v.state.sliceDoc(b.from, b.to).split('\n').forEach((l, i) => { lines.push(l); lineNos.push(first + i); }); }
      const o = JSON.parse(localStorage.getItem('usta.dups') || '{"trim":true,"icase":false,"ignoreEmpty":true}');
      let res;
      const r = await modal({title: 'Duplicate lines' + (scoped ? ' — in selection' : ''), wide: true, html: `
        <div class="row"><label class="chk"><input type="checkbox" data-o="trim" ${o.trim ? 'checked' : ''}> Ignore leading/trailing spaces</label>
        <label class="chk"><input type="checkbox" data-o="icase" ${o.icase ? 'checked' : ''}> Ignore case</label>
        <label class="chk"><input type="checkbox" data-o="ignoreEmpty" ${o.ignoreEmpty ? 'checked' : ''}> Skip empty lines</label></div>
        <div class="dup-sum" data-sum></div>
        <div class="dup-list" data-list></div>`,
        actions: [{label: 'Close', value: null}, {label: 'Copy duplicates', value: 'copy'}, {label: 'Highlight in editor', value: 'mark'}, {label: 'Remove duplicates', primary: true, value: 'remove'}],
        onMount(c) {
          const sum = $('[data-sum]', c.box), list = $('[data-list]', c.box);
          const run = () => {
            res = analyzeDups(lines, o);
            sum.innerHTML = `<div><b>${fmtNum(res.counted)}</b><span>lines checked</span></div><div><b>${fmtNum(res.unique)}</b><span>unique values</span></div><div class="${res.groups.length ? 'warn' : 'ok'}"><b>${fmtNum(res.groups.length)}</b><span>values repeat</span></div><div class="${res.extra ? 'warn' : 'ok'}"><b>${fmtNum(res.extra)}</b><span>extra copies to remove</span></div>`;
            list.innerHTML = res.groups.length ? `<table><thead><tr><th>×</th><th>Value</th><th>Lines</th></tr></thead><tbody>${res.groups.slice(0, 1000).map((g, i) => `<tr data-i="${i}"><td class="n">${g.count}</td><td class="v">${esc(g.text.length > 200 ? g.text.slice(0, 200) + '…' : g.text) || '<i>(empty)</i>'}</td><td class="ln">${g.lines.slice(0, 8).map(n => lineNos[n - 1]).join(', ')}${g.lines.length > 8 ? ' …' : ''}</td></tr>`).join('')}</tbody></table>${res.groups.length > 1000 ? `<div class="more">+ ${fmtNum(res.groups.length - 1000)} more</div>` : ''}`
              : '<div class="none">No duplicates found</div>';
            c.primary.disabled = !res.extra;
          };
          c.box.addEventListener('change', e => { const k = e.target.dataset.o; if (k) { o[k] = e.target.checked; localStorage.setItem('usta.dups', JSON.stringify(o)); run(); } });
          list.addEventListener('click', e => { const tr = e.target.closest('tr[data-i]'); if (!tr) return; const g = res.groups[+tr.dataset.i]; c.done(null); const ln = v.state.doc.line(lineNos[g.lines[1] - 1] || lineNos[g.lines[0] - 1]); v.dispatch({selection: {anchor: ln.from, head: ln.to}, effects: EditorView.scrollIntoView(ln.from, {y: 'center'})}); markDups(); v.focus(); });
          run();
        }});
      function markDups() { const marks = []; for (const g of res.groups) { marks.push([lineNos[g.lines[0] - 1], 'dup-first']); for (const n of g.lines.slice(1)) marks.push([lineNos[n - 1], 'dup-line']); } marks.sort((a, b) => a[0] - b[0]); applyLineMarks(v, marks); }
      if (r === 'copy') copyText(res.groups.map(g => g.text).join('\n'), `Copied ${res.groups.length} duplicated values`);
      else if (r === 'mark') { markDups(); toast('Orange = repeated copy, outline = first occurrence. Any edit clears it.'); }
      else if (r === 'remove') { lineOp(l => dedupe(l, o)); toast(`Removed ${fmtNum(res.extra)} duplicate line(s)`); }
    }
    function toggle(k) { s[k] = !s[k]; $(`[data-t=${k}]`, el).classList.toggle('on', s[k]); if (k === 'wrap') ed.setWrap(s.wrap); else ed.setWhitespace(s.ws); persist(); }

    // ---- events
    const actions = {
      new: newFile, open: openFiles, openpath: openPath, save: () => save(cur), saveas: () => save(cur, true),
      wraplines: wrapLines, dups: duplicates, join: joinLines, split: splitLines,
      find: () => { openSearchPanel(ed.view); }, goto: () => { gotoLine(ed.view); },
      eol: () => { if (!cur) return; cur.eol = cur.eol === '\r\n' ? '\n' : '\r\n'; cur.dirty = true; eolBtn.textContent = cur.eol === '\r\n' ? 'CRLF' : 'LF'; renderTabs(); persist(); },
    };
    el.addEventListener('click', e => {
      const x = e.target.closest('[data-x]'); if (x) { e.stopPropagation(); closeFile(files.find(f => f.id === x.dataset.x)); return; }
      const t = e.target.closest('.ftab'); if (t) { activate(files.find(f => f.id === t.dataset.id)); return; }
      const b = e.target.closest('[data-a]'); if (b && actions[b.dataset.a]) { actions[b.dataset.a](); return; }
      const l = e.target.closest('[data-l]'); if (l) { lineOp(LOPS[l.dataset.l]); return; }
      const tg = e.target.closest('[data-t]'); if (tg) toggle(tg.dataset.t);
    });
    tabsEl.addEventListener('auxclick', e => { const t = e.target.closest('.ftab'); if (t && e.button === 1) closeFile(files.find(f => f.id === t.dataset.id)); });
    tabsEl.addEventListener('dblclick', async e => {
      const t = e.target.closest('.ftab'); if (!t) { if (e.target === tabsEl) newFile(); return; }
      const f = files.find(x => x.id === t.dataset.id); const n = await modal({title: 'Rename tab', html: `<label class="field"><span>Name (the extension picks the syntax)</span><input class="inp" value="${esc(f.name)}"></label>`, actions: [{label: 'Cancel', value: null}, {label: 'Rename', primary: true, value: c => $('input', c.box).value}]});
      if (n) { f.name = n; f.lang = langForName(n).name; if (f === cur) { ed.setLang(f.lang); langSel.value = f.lang; } renderTabs(); persist(); }
    });
    // reorder tabs by drag
    let dragId = null;
    tabsEl.addEventListener('dragstart', e => { const t = e.target.closest('.ftab'); dragId = t?.dataset.id; });
    tabsEl.addEventListener('dragover', e => { if (dragId) e.preventDefault(); });
    tabsEl.addEventListener('drop', e => { const t = e.target.closest('.ftab'); if (!dragId || !t) return; e.preventDefault(); const a = files.findIndex(f => f.id === dragId), b = files.findIndex(f => f.id === t.dataset.id); const [m] = files.splice(a, 1); files.splice(b, 0, m); dragId = null; renderTabs(); persist(); });
    // drop files to open
    paneEl.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); paneEl.classList.add('dropping'); } });
    paneEl.addEventListener('dragleave', e => { if (!paneEl.contains(e.relatedTarget)) paneEl.classList.remove('dropping'); });
    paneEl.addEventListener('drop', async e => { paneEl.classList.remove('dropping'); const fl = [...(e.dataTransfer?.files || [])]; if (!fl.length) return; e.preventDefault(); e.stopPropagation(); for (const f of fl) await readFile(f); }, true);
    langSel.onchange = () => { if (!cur) return; cur.lang = langSel.value; ed.setLang(cur.lang); persist(); };
    encSel.onchange = () => {
      if (!cur || !bytesCache.has(cur.id)) return;
      const d = decodeBytes(bytesCache.get(cur.id), encSel.value); cur.enc = encSel.value;
      ed.view.dispatch({changes: {from: 0, to: ed.view.state.doc.length, insert: d.text}}); toast('Reopened as ' + encSel.value + ' (saves as UTF-8)');
    };
    $('[data-a=openpath]', el).hidden = true;
    cap.ready.then(() => { $('[data-a=openpath]', el).hidden = !hasFs(); });
    $('[data-t=wrap]', el).classList.toggle('on', s.wrap); $('[data-t=ws]', el).classList.toggle('on', s.ws);

    activate(files.find(f => f.id === s.active) || files[0]);
    return {
      serialize: () => { stash(); return {wrap: s.wrap, ws: s.ws, fs: s.fs, active: cur?.id, files: files.map(f => { const len = f.state ? f.state.doc.length : (f.text || '').length; return {id: f.id, name: f.name, path: f.path, handle: f.handle, lang: f.lang, eol: f.eol, enc: f.enc, dirty: f.dirty && len < 25e6, text: len < 25e6 ? textOf(f) : ''}; })}; },
      onShow: () => { ed.measure(); }, focus: () => ed.focus(),
      zoom: d => d === 0 ? (s.fs = 13, zoom(0)) : zoom(d),
      save: () => save(cur), open: () => openFiles(),
      isDirty: () => files.some(f => f.dirty && textOf(f).length),
      commands: () => [
        ['New file', newFile, 'Alt+N'], ['Open files', openFiles, MOD + '+O'], ['Save file', () => save(cur), MOD + '+S'], ['Save as…', () => save(cur, true)],
        ['Wrap lines with prefix/suffix', wrapLines], ['Join lines', joinLines], ['Split into lines', splitLines], ['Sort lines', () => lineOp(LOPS.sort)], ['Find & remove duplicate lines', duplicates],
        ['Remove empty lines', () => lineOp(LOPS.empty)], ['Trim lines', () => lineOp(LOPS.trim)], ['Toggle word wrap', () => toggle('wrap'), 'Alt+Z'], ['Toggle whitespace', () => toggle('ws')],
        ['Go to line', () => gotoLine(ed.view), MOD + '+G'], ['Find / replace', () => openSearchPanel(ed.view), MOD + '+F'],
        ...(hasFs() ? [['Open from disk…', openPath]] : []),
        ...files.map(f => ['Switch to file: ' + f.name, () => activate(f)]),
      ],
    };
  },
};
