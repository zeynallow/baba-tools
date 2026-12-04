import {marked} from 'marked';
import DOMPurify from 'dompurify';
import {highlightCode, classHighlighter} from '@lezer/highlight';
import {EditorSelection} from '@codemirror/state';
import {javascriptLanguage, typescriptLanguage, jsxLanguage, tsxLanguage} from '@codemirror/lang-javascript';
import {jsonLanguage} from '@codemirror/lang-json';
import {cssLanguage} from '@codemirror/lang-css';
import {htmlLanguage} from '@codemirror/lang-html';
import {pythonLanguage} from '@codemirror/lang-python';
import {StandardSQL, PostgreSQL, MySQL} from '@codemirror/lang-sql';
import {xmlLanguage} from '@codemirror/lang-xml';
import {yamlLanguage} from '@codemirror/lang-yaml';
import {javaLanguage} from '@codemirror/lang-java';
import {cppLanguage} from '@codemirror/lang-cpp';
import {rustLanguage} from '@codemirror/lang-rust';
import {goLanguage} from '@codemirror/lang-go';
import {phpLanguage} from '@codemirror/lang-php';
import {StreamLanguage} from '@codemirror/language';
import {shell} from '@codemirror/legacy-modes/mode/shell';
import {$, $$, esc, debounce, toast, copyText, saveOut, pickFiles, makeEditor, makeSplit, seg, wireZoom, clampFs, cap, MOD, fmtNum} from './core.js';

const shellLang = StreamLanguage.define(shell);
const PARSERS = {
  js: javascriptLanguage, javascript: javascriptLanguage, mjs: javascriptLanguage, jsx: jsxLanguage, ts: typescriptLanguage, typescript: typescriptLanguage, tsx: tsxLanguage,
  json: jsonLanguage, jsonc: jsonLanguage, css: cssLanguage, scss: cssLanguage, html: htmlLanguage, vue: htmlLanguage, py: pythonLanguage, python: pythonLanguage,
  sql: StandardSQL.language, postgres: PostgreSQL.language, postgresql: PostgreSQL.language, mysql: MySQL.language, xml: xmlLanguage, svg: xmlLanguage,
  yaml: yamlLanguage, yml: yamlLanguage, java: javaLanguage, kotlin: javaLanguage, c: cppLanguage, cpp: cppLanguage, 'c++': cppLanguage, cs: cppLanguage, csharp: cppLanguage,
  rust: rustLanguage, rs: rustLanguage, go: goLanguage, golang: goLanguage, php: phpLanguage, sh: shellLang, bash: shellLang, shell: shellLang, zsh: shellLang, console: shellLang,
};
function hl(code, lang) {
  const L = PARSERS[(lang || '').toLowerCase()];
  if (!L || code.length > 200000) return esc(code);
  let out = '';
  try {
    const tree = L.parser.parse(code);
    highlightCode(code, tree, classHighlighter, (text, cls) => { out += cls ? `<span class="${cls}">${esc(text)}</span>` : esc(text); }, () => { out += '\n'; });
    return out;
  } catch { return esc(code); }
}
marked.use({gfm: true, breaks: false, renderer: {
  code(tok) {
    const lang = (tok.lang || '').split(/\s/)[0];
    return `<pre class="code" data-lang="${esc(lang)}"><code>${hl(tok.text, lang)}</code></pre>`;
  },
}});
const slug = s => s.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

export function renderMd(src) {
  const raw = marked.parse(src);
  const clean = DOMPurify.sanitize(raw, {ADD_ATTR: ['data-lang', 'target'], ADD_TAGS: ['input']});
  const tpl = document.createElement('template'); tpl.innerHTML = clean;
  const seen = {};
  tpl.content.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => { let id = slug(h.textContent) || 'section'; if (seen[id]) id += '-' + seen[id]++; else seen[id] = 1; h.id = id; });
  tpl.content.querySelectorAll('a[href^="http"]').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
  tpl.content.querySelectorAll('table').forEach(tb => { const w = document.createElement('div'); w.className = 'tbl'; tb.replaceWith(w); w.append(tb); });
  return tpl.innerHTML;
}

// Document styles — shared by preview, HTML export and PDF print
const BASE = `
.doc{font-size:15.5px;line-height:1.68;color:#1d2027;word-wrap:break-word;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.doc>*:first-child{margin-top:0}
.doc h1,.doc h2,.doc h3,.doc h4{line-height:1.22;margin:1.7em 0 .55em;letter-spacing:-.012em;break-after:avoid}
.doc h1{font-size:2.05em;margin-top:0} .doc h2{font-size:1.5em} .doc h3{font-size:1.2em} .doc h4{font-size:1.02em}
.doc p,.doc ul,.doc ol,.doc blockquote,.doc pre,.doc .tbl{margin:0 0 1.05em}
.doc ul,.doc ol{padding-left:1.5em} .doc li{margin:.25em 0} .doc li>p{margin:.3em 0}
.doc li input[type=checkbox]{margin:0 .5em 0 -1.3em;vertical-align:-1px}
.doc a{color:#c8411f;text-decoration:underline;text-underline-offset:2px}
.doc strong{font-weight:650}
.doc hr{border:0;border-top:1px solid #e3e5ea;margin:2em 0}
.doc img{max-width:100%;border-radius:4px}
.doc blockquote{border-left:3px solid #e8532f;padding:.2em 0 .2em 1.1em;color:#4b5160;background:#fbf7f5}
.doc code{font-family:'JetBrains Mono',ui-monospace,Menlo,Consolas,monospace;font-size:.86em;background:#f2f3f6;border:1px solid #e6e8ed;border-radius:4px;padding:.08em .35em}
.doc pre.code{background:#f6f7f9;border:1px solid #e3e5ea;border-radius:8px;padding:14px 16px;overflow:auto;font-size:13px;line-height:1.55;break-inside:avoid;position:relative}
.doc pre.code code{background:none;border:0;padding:0;font-size:inherit;white-space:pre}
.doc pre.code[data-lang]:not([data-lang=""])::before{content:attr(data-lang);position:absolute;top:6px;right:10px;font:600 10px 'Inter',sans-serif;color:#9aa1ae;text-transform:uppercase;letter-spacing:.06em}
.doc .tbl{overflow-x:auto}
.doc table{border-collapse:collapse;width:100%;font-size:.93em;break-inside:avoid}
.doc th,.doc td{border:1px solid #e1e4ea;padding:7px 11px;text-align:left;vertical-align:top}
.doc th{background:#f4f5f8;font-weight:600}
.doc tr:nth-child(even) td{background:#fafbfc}
.doc .tok-keyword,.doc .tok-operatorKeyword{color:#c2410c}.doc .tok-string,.doc .tok-string2{color:#2f7d1c}.doc .tok-number{color:#a15c00}.doc .tok-bool,.doc .tok-atom,.doc .tok-null{color:#7c3aed}
.doc .tok-propertyName{color:#0b62b5}.doc .tok-comment{color:#8c94a3;font-style:italic}.doc .tok-typeName,.doc .tok-className{color:#0f766e}.doc .tok-variableName.tok-definition{color:#9a5b00}.doc .tok-meta{color:#8c94a3}.doc .tok-tagName{color:#c2410c}.doc .tok-attributeName{color:#0b62b5}
@media print{.doc pre.code{white-space:pre-wrap}.doc pre.code code{white-space:pre-wrap;word-break:break-all}.doc a{color:inherit}}`;
export const DOC_STYLES = {
  clean: {name: 'Clean', css: `.doc{font-family:'Inter',system-ui,-apple-system,'Segoe UI',sans-serif}.doc h1,.doc h2{font-weight:700}.doc h2{padding-bottom:.3em;border-bottom:1px solid #eceef2}.doc h3,.doc h4{font-weight:650}`},
  serif: {name: 'Serif', css: `.doc{font-family:'Source Serif 4',Georgia,'Times New Roman',serif;font-size:16.5px;line-height:1.7}.doc h1,.doc h2,.doc h3,.doc h4{font-family:'Inter',system-ui,sans-serif;font-weight:700}.doc h1{font-size:2.1em}.doc table,.doc th{font-family:'Inter',system-ui,sans-serif;font-size:.86em}`},
  tech: {name: 'Technical', css: `.doc{font-family:'Inter',system-ui,sans-serif;font-size:14.5px}.doc h1{font-size:1.8em;padding-bottom:.4em;border-bottom:2px solid #1d2027}.doc h2{font-size:1.32em;padding:.15em 0 .15em .6em;border-left:4px solid #e8532f}.doc h3{font-size:1.1em;color:#3b4150}.doc pre.code{background:#13161c;border-color:#13161c;color:#e7e9ef}.doc pre.code .tok-keyword{color:#ff8f73}.doc pre.code .tok-string{color:#9fdc8a}.doc pre.code .tok-number{color:#f7c46c}.doc pre.code .tok-propertyName{color:#7cc7ff}.doc pre.code .tok-comment{color:#6b7385}.doc pre.code .tok-bool,.doc pre.code .tok-atom{color:#c8a2ff}.doc pre.code .tok-typeName{color:#5fd7c8}`},
};
export const docCss = style => BASE + (DOC_STYLES[style] || DOC_STYLES.clean).css;
const FONT_LINK = `<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=JetBrains+Mono:wght@400;600&family=Source+Serif+4:ital,wght@0,400;0,600;0,700;1,400&display=swap" rel="stylesheet">`;
function standaloneHtml(title, body, style) {
  return `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${FONT_LINK}
<style>html{background:#eef0f3}body{margin:0;padding:40px 16px}main{max-width:820px;margin:0 auto;background:#fff;padding:56px 64px;border-radius:6px;box-shadow:0 1px 2px rgba(0,0,0,.08),0 12px 40px -18px rgba(0,0,0,.25)}@media(max-width:700px){body{padding:0}main{padding:28px 20px;border-radius:0}}@media print{html,body{background:#fff;padding:0}main{box-shadow:none;padding:0;max-width:none}@page{margin:16mm}}${docCss(style)}</style></head>
<body><main><article class="doc">${body}</article></main></body></html>`;
}

const SAMPLE = `# Release notes — Baba 1.0

A short sample so you can see the document style. Replace it with your own Markdown.

## Highlights

- **JSON formatter** with collapse levels and unicode repair
- **Markdown** preview with *PDF* and *HTML* export
- Multi-cursor **text editor** with column selection

> Tip: pick a document style in the toolbar — Clean, Serif or Technical.

## Example code

\`\`\`js
const total = items.reduce((sum, it) => sum + it.price, 0);
console.log(\`Total: \${total.toFixed(2)}\`);
\`\`\`

## Table

| Tool      | Shortcut       | Notes                 |
|-----------|----------------|-----------------------|
| JSON      | ${MOD}+Enter     | formats instantly     |
| Editor    | Alt+drag       | column selection      |

- [x] Write the doc
- [ ] Export to PDF
`;

export const mdTool = {
  id: 'md', name: 'Markdown', title: 'Markdown → PDF / HTML', color: '#4f8cff', glyph: 'M↓',
  desc: 'Write or open Markdown, see it as a clean document, export to PDF or standalone HTML.',
  feats: ['Live preview', 'PDF export', 'HTML export', '3 doc styles'],
  create(el, st, ctx) {
    const s = {text: st.text ?? SAMPLE, mode: st.mode || 'split', style: st.style || 'clean', fs: st.fs || 14, split: st.split || '50%', pz: st.pz || 1, name: st.name || 'document.md'};
    el.innerHTML = `
<div class="toolbar">
  <div class="seg" data-g="mode"><button data-v="edit">Edit</button><button data-v="split">Split</button><button data-v="preview">Preview</button></div>
  <span class="sep"></span>
  <button class="btn icon" data-f="b" title="Bold (${MOD}+B)"><b>B</b></button>
  <button class="btn icon" data-f="i" title="Italic (${MOD}+I)"><i>I</i></button>
  <button class="btn icon" data-f="h" title="Heading">H</button>
  <button class="btn icon" data-f="code" title="Inline code" style="font-family:var(--mono)">\`</button>
  <button class="btn icon" data-f="link" title="Link (${MOD}+L)"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1"/></svg></button>
  <button class="btn" data-f="table" title="Insert table">Table</button>
  <button class="btn" data-f="ul" title="Bullet list">• List</button>
  <button class="btn" data-f="fence" title="Code block">{ } Code</button>
  <span class="grow"></span>
  <span class="seg-l">Style</span><select class="sel" data-o="style">${Object.entries(DOC_STYLES).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('')}</select>
  <button class="btn" data-a="open">Open</button>
  <button class="btn" data-a="savemd">Save .md</button>
  <details class="dd"><summary class="btn primary">Export</summary><div class="dd-menu" style="left:auto;right:0">
    <button data-a="pdf">PDF <small>print → Save as PDF</small></button>
    <button data-a="html">HTML file <small>standalone, styled</small></button>
    <button data-a="copyhtml">Copy HTML <small>body only</small></button>
    <button data-a="copyrich">Copy as rich text <small>paste into mail/Docs</small></button>
  </div></details>
  <div class="zoom" title="Editor font size"><button data-a="zout">−</button><span></span><button data-a="zin">+</button></div>
</div>
<div class="panes" style="--split:${s.split}">
  <div class="pane"><div class="pane-h"><span class="lbl" data-s="name"></span></div><div class="cm-host"></div></div>
  <div class="split"></div>
  <div class="pane"><div class="pane-h"><span class="lbl">Preview</span><span class="grow"></span><button class="mini" data-a="pzout">−</button><span data-s="pz" style="font:11px var(--mono)"></span><button class="mini" data-a="pzin">+</button></div>
    <div class="md-prev"><div class="paper"><style data-docstyle></style><article class="doc"></article></div></div></div>
</div>
<div class="status"><span data-s="words"></span><span class="grow"></span><span data-s="info"></span></div>`;
    el.style.setProperty('--fs', s.fs + 'px');
    const panes = $('.panes', el), art = $('article.doc', el), prev = $('.md-prev', el), styleEl = $('[data-docstyle]', el);
    const persist = () => ctx.changed();
    const zoom = d => { s.fs = clampFs(s.fs + d); el.style.setProperty('--fs', s.fs + 'px'); showZ(); ed.measure(); persist(); };
    const wrapSel = (before, after = before) => {
      const v = ed.view; v.dispatch(v.state.changeByRange(r => {
        const txt = v.state.sliceDoc(r.from, r.to);
        if (txt.startsWith(before) && txt.endsWith(after) && txt.length >= before.length + after.length) return {changes: {from: r.from, to: r.to, insert: txt.slice(before.length, txt.length - after.length)}, range: EditorSelection.range(r.from, r.to - before.length - after.length)};
        return {changes: [{from: r.from, insert: before}, {from: r.to, insert: after}], range: EditorSelection.range(r.from + before.length, r.to + before.length)};
      })); v.focus(); return true;
    };
    const linePrefix = pre => { const v = ed.view; const lines = new Set(); for (const r of v.state.selection.ranges) for (let l = v.state.doc.lineAt(r.from).number; l <= v.state.doc.lineAt(r.to).number; l++) lines.add(l);
      v.dispatch({changes: [...lines].map(n => ({from: v.state.doc.line(n).from, insert: pre}))}); v.focus(); };
    const insert = text => { const v = ed.view; v.dispatch(v.state.replaceSelection(text)); v.focus(); };
    const fmt = {
      b: () => wrapSel('**'), i: () => wrapSel('*'), code: () => wrapSel('`'), h: () => linePrefix('## '), ul: () => linePrefix('- '),
      link: () => { const v = ed.view, r = v.state.selection.main, t = v.state.sliceDoc(r.from, r.to) || 'text'; v.dispatch({changes: {from: r.from, to: r.to, insert: `[${t}](https://)`}, selection: {anchor: r.from + t.length + 3, head: r.from + t.length + 11}}); v.focus(); },
      table: () => insert('\n| Column | Column | Column |\n|--------|--------|--------|\n| Cell   | Cell   | Cell   |\n'),
      fence: () => wrapSel('\n```\n', '\n```\n'),
    };
    const ed = makeEditor($('.cm-host', el), {doc: s.text, lang: 'Markdown', wrap: true, onZoom: zoom,
      onChange: () => { s.text = ed.text; persist(); renderSoon(); },
      keys: [{key: 'Mod-b', run: fmt.b}, {key: 'Mod-i', run: fmt.i}, {key: 'Mod-l', run: () => (fmt.link(), true)}]});
    const showZ = wireZoom(el, () => s.fs, v => { s.fs = clampFs(v); el.style.setProperty('--fs', s.fs + 'px'); ed.measure(); persist(); });
    makeSplit(panes, $('.split', el), v => { s.split = v; persist(); });

    const render = () => {
      const t0 = performance.now();
      art.innerHTML = renderMd(s.text);
      const words = (s.text.match(/[\p{L}\p{N}’'-]+/gu) || []).length;
      $('[data-s=words]', el).textContent = `${fmtNum(words)} words · ${fmtNum(s.text.length)} chars · ~${Math.max(1, Math.round(words / 220))} min read · ${art.querySelectorAll('h1,h2,h3').length} headings`;
      $('[data-s=info]', el).textContent = `rendered in ${(performance.now() - t0).toFixed(0)} ms`;
    };
    const renderSoon = debounce(render, s.text.length > 200000 ? 400 : 120);
    const applyStyle = () => { styleEl.textContent = docCss(s.style); };
    const setMode = m => { s.mode = m; panes.classList.toggle('only-left', m === 'edit'); panes.classList.toggle('only-right', m === 'preview'); ed.measure(); persist(); };
    const showPz = () => { $('.paper', el).style.setProperty('--pz', s.pz); $('[data-s=pz]', el).textContent = Math.round(s.pz * 100) + '%'; };
    const docTitle = () => (art.querySelector('h1')?.textContent || s.name.replace(/\.md$/i, '') || 'document').trim();
    const fileBase = () => docTitle().replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 80) || 'document';

    // scroll sync editor → preview (proportional)
    ed.view.scrollDOM.addEventListener('scroll', () => { if (s.mode !== 'split') return; const sd = ed.view.scrollDOM; const p = sd.scrollTop / Math.max(1, sd.scrollHeight - sd.clientHeight); prev.scrollTop = p * (prev.scrollHeight - prev.clientHeight); }, {passive: true});

    async function exportPdf() {
      await cap.ready;
      const pr = $('#print-root');
      pr.innerHTML = `<style>${docCss(s.style)}</style><article class="doc">${art.innerHTML}</article>`;
      const prevTitle = document.title; document.title = fileBase();
      const cleanup = () => { pr.innerHTML = ''; document.title = prevTitle; };
      if (cap.desktop?.window?.print) {
        try { await cap.desktop.window.print(); cleanup(); return; } catch (e) { cleanup(); toast('Print failed: ' + e.message, 'err'); return; }
      }
      // Browser/iframe: window.print may be refused in the artifact viewer
      let printed = false;
      try { window.addEventListener('afterprint', () => { printed = true; }, {once: true}); window.print(); } catch {}
      setTimeout(cleanup, 1500);
      setTimeout(() => { if (!printed) toast('PDF print works in the installed desktop app. Here: export HTML, open it and print → Save as PDF.'); }, 600);
    }
    const actions = {
      open: async () => { const [f] = await pickFiles({accept: '.md,.markdown,.txt,.mdx'}); if (f) { s.name = f.name; ed.setText(await f.text()); $('[data-s=name]', el).textContent = s.name; ctx.setTitle?.(f.name); } },
      savemd: () => saveOut(s.name.endsWith('.md') ? s.name : fileBase() + '.md', s.text),
      pdf: exportPdf,
      html: () => saveOut(fileBase() + '.html', standaloneHtml(docTitle(), art.innerHTML, s.style)),
      copyhtml: () => copyText(art.innerHTML, 'HTML copied'),
      copyrich: async () => {
        try { const htmlDoc = `<div style="font-family:Inter,Arial,sans-serif">${art.innerHTML}</div>`; await navigator.clipboard.write([new ClipboardItem({'text/html': new Blob([htmlDoc], {type: 'text/html'}), 'text/plain': new Blob([s.text], {type: 'text/plain'})})]); toast('Rich text copied'); }
        catch { toast('Rich copy is blocked here — use Copy HTML', 'err'); }
      },
      pzin: () => { s.pz = Math.min(2, +(s.pz + .1).toFixed(2)); showPz(); persist(); }, pzout: () => { s.pz = Math.max(.5, +(s.pz - .1).toFixed(2)); showPz(); persist(); },
    };
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-a]'); if (b && actions[b.dataset.a]) actions[b.dataset.a]();
      const f = e.target.closest('[data-f]'); if (f) fmt[f.dataset.f]();
    });
    const setModeSeg = seg(el, 'mode', s.mode, setMode); setMode(s.mode);
    const ss = $('[data-o=style]', el); ss.value = s.style; ss.onchange = () => { s.style = ss.value; applyStyle(); persist(); };
    $('[data-s=name]', el).textContent = s.name;
    applyStyle(); showPz(); render();
    return {
      serialize: () => ({text: s.text, mode: s.mode, style: s.style, fs: s.fs, split: s.split, pz: s.pz, name: s.name}),
      onShow: () => ed.measure(), focus: () => ed.focus(),
      zoom: d => d === 0 ? (s.fs = 14, zoom(0)) : zoom(d),
      save: () => actions.savemd(), open: () => actions.open(),
      commands: () => [['Export PDF', exportPdf], ['Export HTML file', actions.html], ['Copy HTML', actions.copyhtml], ['Preview only', () => { setModeSeg('preview'); setMode('preview'); }], ['Split view', () => { setModeSeg('split'); setMode('split'); }]],
    };
  },
};
