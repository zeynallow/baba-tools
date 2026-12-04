// Core: utils, UI primitives (toast, modal, prompt, dropdowns), capabilities, CodeMirror factory
import {EditorState, Compartment, StateEffect, StateField, EditorSelection, RangeSetBuilder} from '@codemirror/state';
import {EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor,
  rectangularSelection, crosshairCursor, highlightSpecialChars, Decoration, highlightWhitespace} from '@codemirror/view';
import {defaultKeymap, history, historyKeymap, indentWithTab} from '@codemirror/commands';
import {foldGutter, foldKeymap, syntaxHighlighting, HighlightStyle, bracketMatching, indentOnInput, StreamLanguage} from '@codemirror/language';
import {search, searchKeymap, highlightSelectionMatches, gotoLine, selectSelectionMatches} from '@codemirror/search';
import {closeBrackets, closeBracketsKeymap} from '@codemirror/autocomplete';
import {tags as t} from '@lezer/highlight';
import {json} from '@codemirror/lang-json';
import {javascript} from '@codemirror/lang-javascript';
import {html} from '@codemirror/lang-html';
import {css} from '@codemirror/lang-css';
import {markdown} from '@codemirror/lang-markdown';
import {python} from '@codemirror/lang-python';
import {sql} from '@codemirror/lang-sql';
import {xml} from '@codemirror/lang-xml';
import {yaml} from '@codemirror/lang-yaml';
import {php} from '@codemirror/lang-php';
import {java} from '@codemirror/lang-java';
import {cpp} from '@codemirror/lang-cpp';
import {rust} from '@codemirror/lang-rust';
import {go} from '@codemirror/lang-go';
import {shell} from '@codemirror/legacy-modes/mode/shell';
import {toml} from '@codemirror/legacy-modes/mode/toml';
import {dockerFile} from '@codemirror/legacy-modes/mode/dockerfile';
import {powerShell} from '@codemirror/legacy-modes/mode/powershell';
import {properties} from '@codemirror/legacy-modes/mode/properties';

// ---------- utils
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
export const fmtBytes = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB';
export const fmtNum = n => n.toLocaleString('en-US');
export const debounce = (f, ms) => { let tm; const d = (...a) => { clearTimeout(tm); tm = setTimeout(() => f(...a), ms); }; d.flush = (...a) => { clearTimeout(tm); f(...a); }; return d; };
export const uid = () => Math.random().toString(36).slice(2, 10);
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const MOD = isMac ? '⌘' : 'Ctrl';
export const utf8len = s => new TextEncoder().encode(s).length;
export function byteSize(s) { return s.length > 2e6 ? s.length : utf8len(s); }

export function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind; el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 4200 : 2200);
}

export async function copyText(text, label) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    if (!ok) { toast('Copy was blocked by this view', 'err'); return false; }
  }
  toast(label || ('Copied ' + fmtBytes(byteSize(text))));
  return true;
}

// ---------- capabilities (desktop app + downloads)
export const cap = {desktop: null, downloads: null, ready: null, platform: ''};
cap.ready = (async () => {
  if (!window.claude?.use) return;
  const [dl, dt] = await Promise.all([
    window.claude.use('downloads').catch(() => null),
    window.claude.use('desktop').catch(() => null),
  ]);
  cap.downloads = dl; cap.desktop = dt;
  try { if (dt?.os) cap.platform = await dt.os.platform(); } catch {}
})();
export const hasFs = () => !!cap.desktop?.fs;
export const sep = () => cap.platform === 'win32' ? '\\' : '/';
export const joinPath = (dir, name) => dir.replace(/[\\/]+$/, '') + sep() + name;
export const baseName = p => p.split(/[\\/]/).pop();
export const dirName = p => { const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); return i > 0 ? p.slice(0, i) : p.slice(0, i + 1) || '/'; };

// Save generated content to the viewer's disk. Prefers the downloads capability, then the desktop fs.
export async function saveOut(filename, data) {
  await cap.ready;
  if (cap.downloads) {
    try { await cap.downloads.save({filename, data}); toast('Saved ' + filename); return true; }
    catch (e) {
      if (e?.code === 'rejected_extension' && !/\.txt$/i.test(filename)) { toast('This file type can only be saved as .txt here'); return saveOut(filename + '.txt', data); }
      if (e?.code === 'declined') return false;
      if (!hasFs()) { toast('Save failed: ' + (e?.message || e?.code || e), 'err'); return false; }
    }
  }
  if (hasFs()) {
    const p = await fileDialog({mode: 'save', name: filename});
    if (!p) return false;
    try { await cap.desktop.fs.writeFile(p, data, typeof data === 'string' ? 'utf8' : undefined); toast('Saved ' + p); return true; }
    catch (e) { toast('Could not write: ' + e.message, 'err'); return false; }
  }
  // plain web (PWA / GitHub Pages): native Save dialog where supported, else a normal download
  if (window.showSaveFilePicker && !window.claude) {
    try { const h = await window.showSaveFilePicker({suggestedName: filename}); const w = await h.createWritable(); await w.write(data); await w.close(); toast('Saved ' + h.name); return true; }
    catch (e) { if (e?.name === 'AbortError') return false; }
  }
  try {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
    const a = document.createElement('a'); a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000); toast('Downloaded ' + filename); return true;
  } catch { toast('Saving files is not available in this view', 'err'); return false; }
}
export const isWeb = () => !window.claude;

export function pickFiles({multiple = false, accept = ''} = {}) {
  return new Promise(res => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = multiple; if (accept) inp.accept = accept;
    inp.onchange = () => res([...inp.files]); inp.addEventListener('cancel', () => res([]));
    inp.click();
  });
}

// ---------- modal
let modalOpen = null;
export function modal({title, html: body = '', actions = [{label: 'Close', value: null}], wide = false, onMount}) {
  return new Promise(resolve => {
    const ov = $('#overlay');
    ov.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true"><h3>${esc(title)}</h3><div class="mb">${body}</div><div class="mf"></div></div>`;
    const box = ov.firstChild, mf = $('.mf', box);
    const done = v => { ov.classList.remove('on'); ov.innerHTML = ''; document.removeEventListener('keydown', onKey, true); modalOpen = null; resolve(v); };
    const ctx = {box, done};
    actions.forEach(a => {
      const b = document.createElement('button'); b.className = 'btn' + (a.primary ? ' primary' : ''); b.textContent = a.label;
      b.onclick = () => done(typeof a.value === 'function' ? a.value(ctx) : a.value); mf.append(b);
      if (a.primary) ctx.primary = b;
    });
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
      else if (e.key === 'Enter' && ctx.primary && !(e.target.tagName === 'TEXTAREA') && !e.target.closest('.fb-list')) { e.preventDefault(); e.stopPropagation(); ctx.primary.click(); }
    };
    document.addEventListener('keydown', onKey, true);
    ov.onmousedown = e => { if (e.target === ov) done(null); };
    ov.classList.add('on'); modalOpen = ctx;
    onMount?.(ctx);
    const f = $('input,select,textarea', box); (f || ctx.primary)?.focus(); f?.select?.();
  });
}
export const isModalOpen = () => !!modalOpen;
export async function promptText(title, value = '', label = '') {
  return modal({title, html: `<label class="field">${label ? `<span>${esc(label)}</span>` : ''}<input class="inp" value="${esc(value)}"></label>`,
    actions: [{label: 'Cancel', value: null}, {label: 'OK', primary: true, value: c => $('input', c.box).value}]});
}
export async function confirmBox(title, text, ok = 'OK') {
  return modal({title, html: `<div>${esc(text)}</div>`, actions: [{label: 'Cancel', value: false}, {label: ok, primary: true, value: true}]});
}

// File browser on the person's disk (desktop app only)
export async function fileDialog({mode = 'open', name = '', start} = {}) {
  await cap.ready;
  const fs = cap.desktop?.fs; if (!fs) return null;
  let dir = start || localStorage.getItem('usta.lastDir') || '';
  try { if (!dir) dir = await cap.desktop.os.homedir(); }
  catch (e) { toast('Disk access was not granted: ' + e.message, 'err'); return null; }
  let showHidden = false;
  return modal({
    title: mode === 'save' ? 'Save to disk' : 'Open from disk', wide: true,
    html: `<div class="row"><button class="btn icon" data-up title="Up">↑</button><input class="inp" data-dir style="flex:1"><label class="chk"><input type="checkbox" data-hid> hidden</label></div>
      <input class="inp" data-filter placeholder="Filter…">
      <div class="fb-list" data-list></div>
      ${mode === 'save' ? `<label class="field"><span>File name</span><input class="inp" data-name value="${esc(name)}"></label>` : ''}`,
    actions: [{label: 'Cancel', value: null}, {label: mode === 'save' ? 'Save' : 'Open', primary: true, value: c => c.result()}],
    onMount(c) {
      const list = $('[data-list]', c.box), dinp = $('[data-dir]', c.box), filt = $('[data-filter]', c.box), ninp = $('[data-name]', c.box);
      let entries = [], picked = null;
      const render = () => {
        const q = filt.value.toLowerCase();
        list.innerHTML = entries.filter(e => (showHidden || !e.name.startsWith('.')) && e.name.toLowerCase().includes(q))
          .map((e, i) => `<button class="${e.isDirectory ? 'dir' : ''}" data-i="${entries.indexOf(e)}"><i>${e.isDirectory ? '▸' : '·'}</i>${esc(e.name)}</button>`).join('') || '<div style="padding:12px;color:var(--muted)">Empty</div>';
      };
      const load = async d => {
        try {
          const ents = await fs.readdir(d);
          ents.sort((a, b) => (b.isDirectory - a.isDirectory) || a.name.localeCompare(b.name));
          entries = ents; dir = d; dinp.value = d; picked = null; filt.value = ''; render();
          localStorage.setItem('usta.lastDir', d);
        } catch (e) { toast(e.message, 'err'); }
      };
      list.onclick = e => {
        const b = e.target.closest('button'); if (!b) return; const en = entries[+b.dataset.i];
        if (en.isDirectory) load(joinPath(dir, en.name));
        else { picked = joinPath(dir, en.name); $$('button', list).forEach(x => x.classList.toggle('on', x === b)); if (ninp) ninp.value = en.name; }
      };
      list.ondblclick = e => { const b = e.target.closest('button'); if (b && !entries[+b.dataset.i].isDirectory) c.primary.click(); };
      $('[data-up]', c.box).onclick = () => load(dirName(dir));
      $('[data-hid]', c.box).onchange = e => { showHidden = e.target.checked; render(); };
      filt.oninput = render;
      dinp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); load(dinp.value); } };
      c.result = () => mode === 'save' ? (ninp.value ? joinPath(dir, ninp.value) : null) : picked;
      load(dir);
      if (ninp) setTimeout(() => ninp.focus(), 30);
    },
  });
}

// dropdowns: close others on open, close on outside click / action
document.addEventListener('click', e => {
  const inside = e.target.closest('details.dd');
  $$('details.dd[open]').forEach(d => { if (d !== inside || e.target.closest('.dd-menu button')) d.open = false; });
});

// split handle
export function makeSplit(panes, handle, onChange) {
  handle.addEventListener('pointerdown', e => {
    e.preventDefault(); handle.setPointerCapture(e.pointerId); handle.classList.add('drag');
    const r = panes.getBoundingClientRect(); const vertical = getComputedStyle(handle).cursor === 'row-resize';
    const move = ev => {
      let p = vertical ? (ev.clientY - r.top) / r.height : (ev.clientX - r.left) / r.width;
      p = Math.min(.85, Math.max(.15, p)); panes.style.setProperty('--split', (p * 100).toFixed(1) + '%');
      if (vertical) panes.style.gridTemplateRows = `minmax(0,${(p * 100).toFixed(1)}%) 6px minmax(0,1fr)`;
    };
    const up = () => { handle.classList.remove('drag'); handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); onChange?.(panes.style.getPropertyValue('--split')); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
  });
  handle.ondblclick = () => { panes.style.setProperty('--split', '50%'); onChange?.('50%'); };
}

// segmented control helper
export function seg(root, group, value, onPick) {
  const el = $(`.seg[data-g="${group}"]`, root);
  const set = v => $$('button', el).forEach(b => b.classList.toggle('on', b.dataset.v === String(v)));
  el.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; set(b.dataset.v); onPick(b.dataset.v); });
  set(value); return set;
}

// ---------- CodeMirror
export const hlStyle = HighlightStyle.define([
  {tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], color: 'var(--hl-kw)'},
  {tag: [t.string, t.special(t.string), t.regexp, t.character], color: 'var(--hl-str)'},
  {tag: [t.number, t.integer, t.float], color: 'var(--hl-num)'},
  {tag: [t.bool, t.null, t.atom, t.self], color: 'var(--hl-atom)'},
  {tag: [t.propertyName, t.attributeName, t.labelName], color: 'var(--hl-prop)'},
  {tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--hl-com)', fontStyle: 'italic'},
  {tag: [t.typeName, t.className, t.namespace, t.standard(t.name)], color: 'var(--hl-type)'},
  {tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: 'var(--hl-fn)'},
  {tag: [t.tagName, t.angleBracket], color: 'var(--hl-kw)'},
  {tag: [t.heading, t.heading1, t.heading2, t.heading3], color: 'var(--hl-head)', fontWeight: '700'},
  {tag: t.emphasis, fontStyle: 'italic'}, {tag: t.strong, fontWeight: '700'}, {tag: t.strikethrough, textDecoration: 'line-through'},
  {tag: [t.link, t.url], color: 'var(--hl-link)'},
  {tag: t.monospace, color: 'var(--hl-str)'}, {tag: t.quote, color: 'var(--muted)', fontStyle: 'italic'},
  {tag: [t.operator, t.derefOperator], color: 'var(--hl-op)'},
  {tag: [t.meta, t.processingInstruction, t.contentSeparator], color: 'var(--hl-com)'},
  {tag: t.invalid, color: 'var(--err)'},
]);

export const cmTheme = EditorView.theme({
  '&': {height: '100%', fontSize: 'var(--fs)', backgroundColor: 'var(--ed-bg)', color: 'var(--ink)'},
  '.cm-scroller': {fontFamily: 'var(--mono)', lineHeight: '1.6', overflow: 'auto'},
  '.cm-content': {caretColor: 'var(--accent)', padding: '6px 0'},
  '.cm-gutters': {backgroundColor: 'var(--ed-bg)', color: 'var(--muted2)', border: 'none', paddingRight: '4px'},
  '.cm-lineNumbers .cm-gutterElement': {padding: '0 8px 0 12px', minWidth: '44px'},
  '.cm-activeLine': {backgroundColor: 'var(--line-hl)'},
  '.cm-activeLineGutter': {backgroundColor: 'var(--line-hl)', color: 'var(--ink2)'},
  '.cm-cursor, .cm-dropCursor': {borderLeft: '2px solid var(--accent)'},
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {backgroundColor: 'var(--sel) !important'},
  '.cm-selectionMatch': {backgroundColor: 'var(--selmatch)'},
  '.cm-searchMatch': {backgroundColor: 'rgba(255,198,92,.22)', outline: '1px solid rgba(255,198,92,.5)'},
  '.cm-searchMatch.cm-searchMatch-selected': {backgroundColor: 'rgba(79,141,255,.5)'},
  '&.cm-focused .cm-matchingBracket': {backgroundColor: 'rgba(124,199,255,.2)', outline: '1px solid rgba(124,199,255,.45)'},
  '.cm-foldPlaceholder': {backgroundColor: 'var(--panel3)', border: '1px solid var(--line2)', color: 'var(--muted)', padding: '0 6px', borderRadius: '4px', margin: '0 3px'},
  '.cm-foldGutter .cm-gutterElement': {color: 'var(--muted2)', cursor: 'pointer', padding: '0 4px'},
  '.cm-foldGutter .cm-gutterElement:hover': {color: 'var(--accent)'},
  '.cm-tooltip': {backgroundColor: 'var(--panel2)', border: '1px solid var(--line2)', color: 'var(--ink)'},
  '.cm-specialChar': {color: 'var(--err)'},
  '.cm-highlightSpace': {backgroundImage: 'radial-gradient(circle at 50% 55%, var(--muted2) 11%, transparent 5%)'},
  '.cm-highlightTab': {backgroundImage: 'none', position: 'relative'},
}, {dark: true});

const foldMarker = open => { const s = document.createElement('span'); s.textContent = open ? '▾' : '▸'; return s; };

export const LANGS = [
  {name: 'Plain text', ext: ['txt', 'log', 'text', 'out', 'csv', 'tsv'], load: null},
  {name: 'JSON', ext: ['json', 'jsonc', 'geojson', 'json5', 'jsonl', 'ndjson', 'har', 'webmanifest'], load: () => json()},
  {name: 'JavaScript', ext: ['js', 'mjs', 'cjs', 'jsx'], load: () => javascript({jsx: true})},
  {name: 'TypeScript', ext: ['ts', 'tsx', 'mts', 'cts'], load: () => javascript({typescript: true, jsx: true})},
  {name: 'HTML', ext: ['html', 'htm', 'vue', 'svelte', 'xhtml'], load: () => html()},
  {name: 'CSS', ext: ['css', 'scss', 'less'], load: () => css()},
  {name: 'Markdown', ext: ['md', 'markdown', 'mdx'], load: () => markdown()},
  {name: 'Python', ext: ['py', 'pyw'], load: () => python()},
  {name: 'SQL', ext: ['sql'], load: () => sql()},
  {name: 'XML', ext: ['xml', 'svg', 'xsd', 'xsl', 'plist', 'csproj', 'config', 'wsdl'], load: () => xml()},
  {name: 'YAML', ext: ['yml', 'yaml'], load: () => yaml()},
  {name: 'PHP', ext: ['php', 'phtml'], load: () => php()},
  {name: 'Java / Kotlin', ext: ['java', 'kt', 'kts', 'gradle', 'scala'], load: () => java()},
  {name: 'C / C++ / C#', ext: ['c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'm', 'swift'], load: () => cpp()},
  {name: 'Rust', ext: ['rs'], load: () => rust()},
  {name: 'Go', ext: ['go'], load: () => go()},
  {name: 'Shell', ext: ['sh', 'bash', 'zsh', 'env', 'bashrc', 'zshrc'], load: () => StreamLanguage.define(shell)},
  {name: 'PowerShell', ext: ['ps1', 'psm1'], load: () => StreamLanguage.define(powerShell)},
  {name: 'TOML', ext: ['toml'], load: () => StreamLanguage.define(toml)},
  {name: 'INI / Properties', ext: ['ini', 'conf', 'cfg', 'properties', 'editorconfig', 'gitconfig'], load: () => StreamLanguage.define(properties)},
  {name: 'Dockerfile', ext: ['dockerfile'], load: () => StreamLanguage.define(dockerFile)},
];
export function langForName(name) {
  const lower = name.toLowerCase();
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return LANGS.find(l => l.name === 'Dockerfile');
  const ext = lower.includes('.') ? lower.split('.').pop() : lower;
  return LANGS.find(l => l.ext.includes(ext)) || LANGS[0];
}
export function langExt(name) { const l = LANGS.find(x => x.name === name); try { return l?.load ? l.load() : []; } catch { return []; } }

// Error-line decoration (used by JSON input)
export const setErrLine = StateEffect.define();
export const errField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setErrLine)) {
      if (e.value == null) deco = Decoration.none;
      else {
        const line = tr.state.doc.lineAt(Math.min(e.value, tr.state.doc.length));
        const ranges = [Decoration.line({class: 'cm-err-line'}).range(line.from)];
        deco = Decoration.set(ranges);
      }
    }
    if (tr.docChanged && deco.size) deco = Decoration.none;
    return deco;
  },
  provide: f => EditorView.decorations.from(f),
});

// Line highlight marks (compare tool, duplicate finder). Cleared on the next edit.
export const setLineMarks = StateEffect.define();
export const lineMarksField = StateField.define({
  create: () => Decoration.none,
  update(d, tr) { for (const e of tr.effects) if (e.is(setLineMarks)) return e.value; return tr.docChanged ? Decoration.none : d; },
  provide: f => EditorView.decorations.from(f),
});
const lineDecoCache = {};
/** marks: array of [lineNumber, className], ascending by line */
export function applyLineMarks(view, marks) {
  const doc = view.state.doc, b = new RangeSetBuilder();
  let last = 0;
  for (const [n, cls] of marks) { if (n <= last || n > doc.lines) continue; last = n; const from = doc.line(n).from; b.add(from, from, lineDecoCache[cls] || (lineDecoCache[cls] = Decoration.line({class: cls}))); }
  view.dispatch({effects: setLineMarks.of(b.finish())});
}

// With several cursors (column selection), Left/Right stay on each cursor's own line
// instead of wrapping to the previous/next line — EmEditor/Sublime behaviour.
function clampedMove(dir, extend, byWord) {
  return view => {
    const st = view.state; if (st.selection.ranges.length < 2) return false;
    const ranges = st.selection.ranges.map(r => {
      if (!extend && !r.empty && !byWord) return EditorSelection.cursor(dir < 0 ? r.from : r.to);
      const line = st.doc.lineAt(r.head);
      const start = EditorSelection.cursor(r.head);
      const moved = byWord ? view.moveByGroup(start, dir > 0) : view.moveByChar(start, dir > 0);
      const pos = Math.max(line.from, Math.min(line.to, moved.head));
      return extend ? EditorSelection.range(r.anchor, pos) : EditorSelection.cursor(pos);
    });
    view.dispatch({selection: EditorSelection.create(ranges, st.selection.mainIndex), scrollIntoView: true, userEvent: 'select'});
    return true;
  };
}
export const clampedArrowKeys = [
  {key: 'ArrowLeft', run: clampedMove(-1, false, false), shift: clampedMove(-1, true, false)},
  {key: 'ArrowRight', run: clampedMove(1, false, false), shift: clampedMove(1, true, false)},
  {key: 'Ctrl-ArrowLeft', mac: 'Alt-ArrowLeft', run: clampedMove(-1, false, true), shift: clampedMove(-1, true, true)},
  {key: 'Ctrl-ArrowRight', mac: 'Alt-ArrowRight', run: clampedMove(1, false, true), shift: clampedMove(1, true, true)},
];

/**
 * Create a CodeMirror view.
 * opts: doc, lang (name), readOnly, wrap, onChange(view, update), onSelection(view), keys (extra keymap), whitespace, big
 */
export function makeEditor(parent, opts = {}) {
  const c = {lang: new Compartment(), wrap: new Compartment(), ro: new Compartment(), ws: new Compartment(), extra: new Compartment()};
  const big = (opts.doc || '').length > 4e6;
  const extensions = () => [
    lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history({minDepth: 300}),
    foldGutter({markerDOM: foldMarker}), drawSelection(), dropCursor(),
    EditorState.allowMultipleSelections.of(true), indentOnInput(), bracketMatching(), closeBrackets(),
    rectangularSelection(), crosshairCursor(), highlightActiveLine(),
    syntaxHighlighting(hlStyle, {fallback: true}),
    search({top: true}), errField, lineMarksField,
    c.extra.of(big ? [] : highlightSelectionMatches({minSelectionLength: 2, maxMatches: 400})),
    keymap.of([
      ...(opts.keys || []),
      ...clampedArrowKeys,
      {key: 'Mod-g', run: gotoLine},
      {key: 'Mod-Shift-l', run: selectSelectionMatches, preventDefault: true},
      ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab,
    ]),
    cmTheme,
    c.lang.of(big ? [] : langExt(opts.lang || 'Plain text')),
    c.wrap.of(opts.wrap ? EditorView.lineWrapping : []),
    c.ro.of(EditorState.readOnly.of(!!opts.readOnly)),
    c.ws.of(opts.whitespace ? highlightWhitespace() : []),
    EditorView.updateListener.of(u => {
      if (u.docChanged) opts.onChange?.(view, u);
      if (u.selectionSet || u.docChanged) opts.onSelection?.(view, u);
      if (u.focusChanged && u.view.hasFocus) opts.onFocus?.(view);
    }),
    EditorView.domEventHandlers({
      wheel(e) { if ((e.ctrlKey || e.metaKey) && opts.onZoom) { e.preventDefault(); opts.onZoom(e.deltaY < 0 ? 1 : -1); return true; } },
    }),
    ...(opts.extensions || []),
  ];
  const mkState = (doc, langName) => EditorState.create({doc: doc || '', extensions: extensions()});
  const view = new EditorView({state: mkState(opts.doc, opts.lang), parent});
  const api = {
    view, c,
    get text() { return view.state.doc.toString(); },
    setText(text) { view.dispatch({changes: {from: 0, to: view.state.doc.length, insert: text}, selection: {anchor: 0}, scrollIntoView: true}); },
    setLang(name) { const big = view.state.doc.length > 4e6; view.dispatch({effects: c.lang.reconfigure(big ? [] : langExt(name))}); },
    setWrap(on) { view.dispatch({effects: c.wrap.reconfigure(on ? EditorView.lineWrapping : [])}); },
    setReadOnly(on) { view.dispatch({effects: c.ro.reconfigure(EditorState.readOnly.of(on))}); },
    setWhitespace(on) { view.dispatch({effects: c.ws.reconfigure(on ? highlightWhitespace() : [])}); },
    newState(doc, langName, wrap, ws) {
      const big = (doc || '').length > 4e6;
      const st = EditorState.create({doc: doc || '', extensions: extensions()});
      // apply current toggles to new state
      return st.update({effects: [c.lang.reconfigure(big ? [] : langExt(langName || 'Plain text')), c.wrap.reconfigure(wrap ? EditorView.lineWrapping : []), c.ws.reconfigure(ws ? highlightWhitespace() : []),
        c.extra.reconfigure(big ? [] : highlightSelectionMatches({minSelectionLength: 2, maxMatches: 400}))]}).state;
    },
    focus() { view.focus(); },
    measure() { view.requestMeasure(); },
  };
  return api;
}

// zoom widget wiring: element .zoom with buttons data-a=zout/zin and span
export function wireZoom(root, get, set) {
  const z = $('.zoom', root); if (!z) return () => {};
  const show = () => { $('span', z).textContent = get() + 'px'; };
  z.addEventListener('click', e => {
    const b = e.target.closest('button'); if (b) { set(get() + (b.dataset.a === 'zin' ? 1 : -1)); show(); }
    else if (e.target.tagName === 'SPAN') { set(13); show(); }
  });
  show(); return show;
}
export const clampFs = v => Math.max(9, Math.min(32, v));
