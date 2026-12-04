// Excel viewer: open .xlsx/.xls/.ods/.csv, select cells / columns / rows, copy in many formats.
import {$, $$, esc, fmtBytes, fmtNum, debounce, toast, copyText, saveOut, pickFiles, MOD} from './core.js';

let xlsxReady = null;
function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return xlsxReady || (xlsxReady = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'xlsx.js';
    s.onload = () => window.XLSX ? res(window.XLSX) : rej(new Error('Excel reader did not start'));
    s.onerror = () => { xlsxReady = null; rej(new Error('Could not load the Excel reader')); };
    document.head.append(s);
  }));
}
const colName = n => { let s = ''; n++; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const ROW_H = 26, HEAD_H = 28;
const p2 = n => String(n).padStart(2, '0');
const isoLocal = d => { const t = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; return d.getHours() || d.getMinutes() || d.getSeconds() ? `${t} ${p2(d.getHours())}:${p2(d.getMinutes())}${d.getSeconds() ? ':' + p2(d.getSeconds()) : ''}` : t; };

export const excelTool = {
  id: 'xls', name: 'Excel', title: 'Excel Viewer', color: '#21a366', glyph: 'XL',
  desc: 'Open Excel, ODS or CSV files. Select columns or ranges and copy them as text, TSV, CSV, JSON or a quoted list.',
  feats: ['.xlsx .xls .csv', 'Column copy', 'Filter & sort', 'Sum / avg'],
  create(el, st, ctx) {
    const s = {name: st.name || '', bytes: st.bytes || null, sheet: st.sheet || '', header: st.header ?? true, fs: st.fs || 13};
    el.innerHTML = `
<div class="toolbar">
  <button class="btn primary" data-a="open" title="Open a file (${MOD}+O)">Open file…</button>
  <label class="chk" title="Use the first row as column names"><input type="checkbox" data-o="header"> First row is header</label>
  <span class="sep"></span>
  <input class="inp xsearch" data-q placeholder="Filter rows…" aria-label="Filter rows">
  <button class="btn icon" data-a="sortAsc" title="Sort by the active column A→Z">↑</button>
  <button class="btn icon" data-a="sortDesc" title="Sort by the active column Z→A">↓</button>
  <button class="btn" data-a="reset" title="Clear filter and sort">Reset</button>
  <span class="sep"></span>
  <details class="dd"><summary class="btn">Copy</summary><div class="dd-menu">
    <button data-c="tsv">Copy selection <small>${MOD}+C · pastes into Excel</small></button>
    <button data-c="lines">Copy values, one per line</button>
    <button data-c="quoted">Copy as 'value', list <small>SQL IN</small></button>
    <button data-c="unique">Copy unique values</button><hr>
    <button data-c="csv">Copy as CSV</button><button data-c="json">Copy as JSON</button><button data-c="md">Copy as Markdown table</button>
  </div></details>
  <details class="dd"><summary class="btn">Export</summary><div class="dd-menu">
    <button data-a="expcsv">Sheet → CSV file</button><button data-a="expjson">Sheet → JSON file</button><button data-a="expxlsx">Filtered rows → .xlsx</button>
  </div></details>
  <span class="grow"></span>
  <div class="zoom"><button data-a="zout">−</button><span></span><button data-a="zin">+</button></div>
</div>
<div class="xbar"><span class="xref" data-ref></span><input class="xval" data-val readonly aria-label="Cell value"><button class="mini" data-a="copycell">Copy</button></div>
<div class="xwrap"><div class="xview" data-view></div><div class="xscroll" data-scroll tabindex="0"><div class="xsizer" data-sizer></div></div>
  <div class="xempty" data-empty><b>Open an Excel, ODS or CSV file</b><span>or drop it here</span><button class="btn primary" data-a="open">Open file…</button></div>
  <div class="dropzone">Drop the file to open it</div></div>
<div class="xsheets" data-sheets></div>
<div class="status"><span data-s="info"></span><span class="grow"></span><span data-s="calc"></span></div>`;
    const view = $('[data-view]', el), scroll = $('[data-scroll]', el), sizer = $('[data-sizer]', el), wrap = $('.xwrap', el);
    const sheetsEl = $('[data-sheets]', el), refEl = $('[data-ref]', el), valEl = $('[data-val]', el), qEl = $('[data-q]', el);
    let wb = null, rows = [], raw = [], ncol = 0, head = [], dataStart = 0, vis = [], widths = [], xs = [0], totalW = 0, ROWHEAD = 56;
    let sel = [], active = {r: 0, c: 0}, anchor = {r: 0, c: 0}, sortState = null;
    const persist = () => ctx.changed();
    const setFs = () => { el.style.setProperty('--xfs', s.fs + 'px'); $('.zoom span', el).textContent = s.fs + 'px'; };

    // ---------- data
    async function loadBytes(bytes, name) {
      $('[data-empty]', el).innerHTML = '<b>Reading…</b>';
      const X = await loadXlsx();
      await new Promise(r => setTimeout(r, 20));
      try { wb = X.read(bytes, {type: 'array', cellDates: true, dense: true}); }
      catch (e) { toast('Could not read this file: ' + e.message, 'err'); $('[data-empty]', el).innerHTML = '<b>Could not read this file</b><button class="btn primary" data-a="open">Open another…</button>'; return; }
      s.name = name; s.bytes = bytes.byteLength < 25 * 1048576 ? bytes : null; ctx.setTitle?.(name);
      if (!wb.SheetNames.includes(s.sheet)) s.sheet = wb.SheetNames[0];
      sheetsEl.innerHTML = wb.SheetNames.map(n => `<button data-sheet="${esc(n)}">${esc(n)}</button>`).join('');
      openSheet(s.sheet); persist();
    }
    function openSheet(name) {
      const X = window.XLSX; s.sheet = name; const ws = wb.Sheets[name];
      $$('[data-sheet]', sheetsEl).forEach(b => b.classList.toggle('on', b.dataset.sheet === name));
      rows = X.utils.sheet_to_json(ws, {header: 1, raw: false, defval: '', blankrows: true});
      raw = X.utils.sheet_to_json(ws, {header: 1, raw: true, defval: '', blankrows: true});
      ncol = rows.reduce((m, r) => Math.max(m, r.length), 0);
      $('[data-empty]', el).hidden = true; sortState = null; qEl.value = '';
      setupHeader(); measure(); rebuild(); selectCell(0, 0); persist();
    }
    function setupHeader() {
      dataStart = s.header && rows.length ? 1 : 0;
      head = Array.from({length: ncol}, (_, c) => s.header && rows[0] ? String(rows[0][c] ?? '').trim() : '');
    }
    function measure() {
      const cv = document.createElement('canvas').getContext('2d'); cv.font = `${s.fs}px Inter, system-ui, sans-serif`;
      widths = Array.from({length: ncol}, (_, c) => {
        let w = cv.measureText(head[c] || colName(c)).width + 34;
        for (let r = dataStart; r < Math.min(rows.length, dataStart + 300); r++) { const v = rows[r][c]; if (v !== '' && v != null) w = Math.max(w, cv.measureText(String(v).slice(0, 80)).width + 20); }
        return Math.round(Math.min(380, Math.max(64, w)));
      });
      ROWHEAD = Math.max(48, Math.round(cv.measureText(String(rows.length)).width + 24));
      layoutCols();
    }
    function layoutCols() { xs = [0]; for (const w of widths) xs.push(xs[xs.length - 1] + w); totalW = xs[xs.length - 1]; }
    function rebuild() {
      const q = qEl.value.trim().toLowerCase();
      vis = [];
      for (let r = dataStart; r < rows.length; r++) {
        if (!q || rows[r].some(v => String(v).toLowerCase().includes(q))) vis.push(r);
      }
      if (sortState) {
        const {c, dir} = sortState, coll = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
        vis.sort((a, b) => {
          const x = raw[a]?.[c], y = raw[b]?.[c];
          const nx = typeof x === 'number', ny = typeof y === 'number';
          let d = nx && ny ? x - y : nx ? -1 : ny ? 1 : coll.compare(String(rows[a][c] ?? ''), String(rows[b][c] ?? ''));
          if ((x === '' || x == null) !== (y === '' || y == null)) d = (x === '' || x == null) ? 1 : -1; // blanks last
          return dir * d || a - b;
        });
      }
      sizer.style.width = (ROWHEAD + totalW + 40) + 'px';
      sizer.style.height = (HEAD_H + vis.length * ROW_H + 40) + 'px';
      info(); render();
    }
    function info() {
      if (!wb) { $('[data-s=info]', el).textContent = ''; return; }
      const total = rows.length - dataStart;
      $('[data-s=info]', el).textContent = `${s.name} · ${s.sheet} · ${fmtNum(total)} rows × ${ncol} columns` + (vis.length !== total ? ` · ${fmtNum(vis.length)} shown` : '') + (sortState ? ` · sorted by ${head[sortState.c] || colName(sortState.c)} ${sortState.dir > 0 ? '↑' : '↓'}` : '');
    }

    // ---------- render (only what is on screen)
    let raf = 0;
    const render = () => { if (!raf) raf = requestAnimationFrame(draw); };
    function colAt(x) { let lo = 0, hi = ncol; while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m + 1] <= x) lo = m + 1; else hi = m; } return Math.min(lo, ncol - 1); }
    const inSel = (r, c) => sel.some(q => r >= q.r0 && r <= q.r1 && c >= q.c0 && c <= q.c1);
    const colSel = c => sel.some(q => c >= q.c0 && c <= q.c1);
    const rowSel = r => sel.some(q => r >= q.r0 && r <= q.r1);
    function draw() {
      raf = 0; if (!wb) { view.innerHTML = ''; return; }
      const W = scroll.clientWidth, H = scroll.clientHeight, sx = scroll.scrollLeft, sy = scroll.scrollTop;
      const r0 = Math.max(0, Math.floor(sy / ROW_H)), r1 = Math.min(vis.length - 1, Math.ceil((sy + H - HEAD_H) / ROW_H));
      const c0 = ncol ? colAt(sx) : 0, c1 = ncol ? colAt(sx + W - ROWHEAD) : -1;
      let h = '';
      for (let i = r0; i <= r1; i++) {
        const r = vis[i], top = HEAD_H + i * ROW_H - sy, row = rows[r];
        for (let c = c0; c <= c1; c++) {
          const v = row[c] ?? '', num = typeof raw[r]?.[c] === 'number';
          const cls = 'xc' + (num ? ' n' : '') + (inSel(i, c) ? ' s' : '') + (i === active.r && c === active.c ? ' a' : '');
          h += `<div class="${cls}" style="left:${ROWHEAD + xs[c] - sx}px;top:${top}px;width:${widths[c]}px">${esc(String(v).slice(0, 400))}</div>`;
        }
        h += `<div class="xr${rowSel(i) ? ' s' : ''}" style="top:${top}px;width:${ROWHEAD}px">${r + 1}</div>`;
      }
      for (let c = c0; c <= c1; c++) {
        const lbl = head[c] ? `<b>${esc(head[c])}</b><i>${colName(c)}</i>` : `<b>${colName(c)}</b>`;
        h += `<div class="xh${colSel(c) ? ' s' : ''}${sortState?.c === c ? ' so' : ''}" style="left:${ROWHEAD + xs[c] - sx}px;width:${widths[c]}px" title="${esc(head[c] || colName(c))}">${lbl}</div>`;
      }
      h += `<div class="xcorner" style="width:${ROWHEAD}px" title="Select all"></div>`;
      view.innerHTML = h;
    }

    // ---------- selection
    const clampR = r => Math.max(0, Math.min(vis.length - 1, r)), clampC = c => Math.max(0, Math.min(ncol - 1, c));
    const rect = (a, b) => ({r0: Math.min(a.r, b.r), r1: Math.max(a.r, b.r), c0: Math.min(a.c, b.c), c1: Math.max(a.c, b.c)});
    function selectCell(r, c, extend = false, add = false) {
      if (!vis.length || !ncol) { sel = []; showCell(); render(); return; }
      r = clampR(r); c = clampC(c);
      if (extend) { sel[sel.length - 1] = rect(anchor, {r, c}); }
      else { anchor = {r, c}; const q = rect(anchor, anchor); sel = add ? [...sel, q] : [q]; }
      active = {r, c}; ensureVisible(r, c); showCell(); render(); calcSoon();
    }
    function selectCols(c, extend, add) {
      c = clampC(c); const all = {r0: 0, r1: vis.length - 1};
      if (extend) { const a = anchor.c; sel[sel.length - 1] = {...all, c0: Math.min(a, c), c1: Math.max(a, c)}; }
      else { anchor = {r: 0, c}; const q = {...all, c0: c, c1: c}; sel = add ? [...sel, q] : [q]; }
      active = {r: active.r, c}; showCell(); render(); calcSoon();
    }
    function selectRows(r, extend, add) {
      r = clampR(r); const all = {c0: 0, c1: ncol - 1};
      if (extend) { const a = anchor.r; sel[sel.length - 1] = {...all, r0: Math.min(a, r), r1: Math.max(a, r)}; }
      else { anchor = {r, c: 0}; const q = {...all, r0: r, r1: r}; sel = add ? [...sel, q] : [q]; }
      active = {r, c: active.c}; showCell(); render(); calcSoon();
    }
    const selectAll = () => { sel = [{r0: 0, r1: vis.length - 1, c0: 0, c1: ncol - 1}]; render(); calcSoon(); };
    function ensureVisible(i, c) {
      const H = scroll.clientHeight - HEAD_H, W = scroll.clientWidth - ROWHEAD;
      const top = i * ROW_H; if (top < scroll.scrollTop) scroll.scrollTop = top; else if (top + ROW_H > scroll.scrollTop + H) scroll.scrollTop = top + ROW_H - H;
      const l = xs[c], r = xs[c + 1]; if (l < scroll.scrollLeft) scroll.scrollLeft = l; else if (r > scroll.scrollLeft + W) scroll.scrollLeft = r - W;
    }
    function showCell() {
      if (!wb || !vis.length) { refEl.textContent = ''; valEl.value = ''; return; }
      const r = vis[active.r];
      refEl.textContent = colName(active.c) + (r + 1);
      const v = raw[r]?.[active.c]; valEl.value = v instanceof Date ? isoLocal(v) : String(v ?? '');
    }
    // the selected block(s) as a 2D array of display strings (or raw values)
    function grid(useRaw = false) {
      if (!sel.length) return [];
      const src = useRaw ? raw : rows;
      const sameRows = sel.every(q => q.r0 === sel[0].r0 && q.r1 === sel[0].r1);
      if (sameRows) {
        const cols = [...new Set(sel.flatMap(q => Array.from({length: q.c1 - q.c0 + 1}, (_, k) => q.c0 + k)))].sort((a, b) => a - b);
        const out = []; for (let i = sel[0].r0; i <= sel[0].r1; i++) out.push(cols.map(c => src[vis[i]]?.[c] ?? ''));
        return {cols, data: out};
      }
      const q = sel[sel.length - 1], cols = Array.from({length: q.c1 - q.c0 + 1}, (_, k) => q.c0 + k);
      const out = []; for (let i = q.r0; i <= q.r1; i++) out.push(cols.map(c => src[vis[i]]?.[c] ?? ''));
      return {cols, data: out};
    }
    const calcSoon = debounce(() => {
      const g = grid(true); if (!g.data) { $('[data-s=calc]', el).textContent = ''; return; }
      let cells = 0, cnt = 0, nums = 0, sum = 0, min = Infinity, max = -Infinity;
      for (const row of g.data) for (const v of row) { cells++; if (v !== '' && v != null) cnt++; if (typeof v === 'number') { nums++; sum += v; if (v < min) min = v; if (v > max) max = v; } }
      const f = n => Number.isInteger(n) ? fmtNum(n) : n.toLocaleString('en-US', {maximumFractionDigits: 4});
      $('[data-s=calc]', el).textContent = cells <= 1 ? '' : `Count ${fmtNum(cnt)}` + (nums ? ` · Sum ${f(sum)} · Average ${f(sum / nums)} · Min ${f(min)} · Max ${f(max)}` : '') + ` · ${fmtNum(g.data.length)} × ${g.cols.length}`;
    }, 80);

    // ---------- copy / export
    const withHeader = g => s.header && g.data.length === vis.length; // whole columns → include the header names
    const cellTxt = v => String(v ?? '');
    const tsvCell = v => { const t = cellTxt(v); return /[\t\n"]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const csvCell = v => { const t = cellTxt(v); return /[",\n\r;]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const flatValues = g => g.data.flat().map(cellTxt);
    const COPY = {
      tsv: g => (withHeader(g) ? [g.cols.map(c => head[c] || colName(c)), ...g.data] : g.data).map(r => r.map(tsvCell).join('\t')).join('\n'),
      lines: g => flatValues(g).join('\n'),
      quoted: g => { const v = flatValues(g).filter(x => x.trim() !== ''); return v.map((x, i) => `'${x.replace(/'/g, "''")}'${i < v.length - 1 ? ',' : ''}`).join('\n'); },
      unique: g => [...new Set(flatValues(g).filter(x => x.trim() !== ''))].join('\n'),
      csv: g => (withHeader(g) ? [g.cols.map(c => head[c] || colName(c)), ...g.data] : g.data).map(r => r.map(csvCell).join(',')).join('\n'),
      json: g => { const keys = g.cols.map(c => head[c] || colName(c)); const rw = grid(true).data; return JSON.stringify(rw.map(r => Object.fromEntries(keys.map((k, i) => [k, r[i] instanceof Date ? isoLocal(r[i]) : r[i]]))), null, 2); },
      md: g => { const keys = g.cols.map(c => head[c] || colName(c)); const m = x => cellTxt(x).replace(/\|/g, '\\|').replace(/\n/g, ' '); return ['| ' + keys.map(m).join(' | ') + ' |', '|' + keys.map(() => '---').join('|') + '|', ...g.data.map(r => '| ' + r.map(m).join(' | ') + ' |')].join('\n'); },
    };
    function doCopy(kind) {
      const g = grid(); if (!g.data?.length) { toast('Select cells or a column first'); return; }
      const txt = COPY[kind](g);
      const n = kind === 'unique' ? txt.split('\n').filter(Boolean).length : g.data.length * g.cols.length;
      copyText(txt, `Copied ${fmtNum(n)} ${kind === 'unique' ? 'unique values' : n === 1 ? 'cell' : 'cells'}`);
    }
    function sheetArray() { return [...(s.header ? [rows[0] || []] : []), ...vis.map(r => rows[r])]; }
    const base = () => (s.name.replace(/\.[^.]+$/, '') || 'sheet') + (wb && wb.SheetNames.length > 1 ? '-' + s.sheet : '');

    // ---------- events
    let drag = null, resize = null;
    function hit(e) {
      const b = scroll.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
      const inHead = y < HEAD_H, inRows = x < ROWHEAD;
      const cx = x - ROWHEAD + scroll.scrollLeft, c = cx >= 0 && cx < totalW ? colAt(cx) : (cx < 0 ? -1 : ncol - 1);
      const i = inHead ? -1 : Math.floor((y - HEAD_H + scroll.scrollTop) / ROW_H);
      const edge = inHead && c >= 0 && Math.abs(cx - xs[c + 1]) < 5 ? c : inHead && c > 0 && Math.abs(cx - xs[c]) < 5 ? c - 1 : -1;
      return {x, y, inHead, inRows, c, i, edge, cx};
    }
    scroll.addEventListener('scroll', render, {passive: true});
    scroll.addEventListener('pointermove', e => {
      if (resize) { widths[resize.c] = Math.max(40, resize.w + e.clientX - resize.x); layoutCols(); sizer.style.width = (ROWHEAD + totalW + 40) + 'px'; render(); return; }
      const h = hit(e); scroll.style.cursor = h.edge >= 0 ? 'col-resize' : h.inHead && !h.inRows ? 's-resize' : h.inRows && !h.inHead ? 'e-resize' : 'cell';
      if (!drag) return;
      if (drag === 'cells' && h.i >= 0 && h.c >= 0) selectCell(h.i, h.c, true);
      if (drag === 'cols' && h.c >= 0) selectCols(h.c, true);
      if (drag === 'rows' && h.i >= 0) selectRows(h.i, true);
    });
    scroll.addEventListener('pointerdown', e => {
      if (!wb || e.button !== 0) return;
      const h = hit(e); if (h.x > scroll.clientWidth || h.y > scroll.clientHeight) return; // scrollbar
      scroll.focus(); scroll.setPointerCapture(e.pointerId);
      const add = e.ctrlKey || e.metaKey, ext = e.shiftKey;
      if (h.edge >= 0) { resize = {c: h.edge, x: e.clientX, w: widths[h.edge]}; return; }
      if (h.inHead && h.inRows) { selectAll(); return; }
      if (h.inHead) { selectCols(h.c, ext, add); drag = 'cols'; return; }
      if (h.inRows) { if (h.i < vis.length) { selectRows(h.i, ext, add); drag = 'rows'; } return; }
      if (h.i < vis.length && h.c >= 0) { selectCell(h.i, h.c, ext, add); drag = 'cells'; }
    });
    scroll.addEventListener('pointerup', () => { drag = null; if (resize) { resize = null; } });
    scroll.addEventListener('dblclick', e => { const h = hit(e); if (h.edge >= 0) { widths[h.edge] = Math.min(600, widths[h.edge] * 1.6); layoutCols(); rebuild(); } else { valEl.focus(); valEl.select(); } });
    scroll.addEventListener('keydown', e => {
      if (!wb) return;
      const mod = e.ctrlKey || e.metaKey, page = Math.max(1, Math.floor((scroll.clientHeight - HEAD_H) / ROW_H) - 1);
      const mv = {ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1], PageDown: [page, 0], PageUp: [-page, 0]}[e.key];
      if (mv) {
        e.preventDefault();
        let {r, c} = active;
        if (mod && e.key.startsWith('Arrow')) { if (mv[0]) r = mv[0] > 0 ? vis.length - 1 : 0; if (mv[1]) c = mv[1] > 0 ? ncol - 1 : 0; }
        else { r += mv[0]; c += mv[1]; }
        selectCell(r, c, e.shiftKey); return;
      }
      if (e.key === 'Home') { e.preventDefault(); selectCell(mod ? 0 : active.r, 0, e.shiftKey); return; }
      if (e.key === 'End') { e.preventDefault(); selectCell(mod ? vis.length - 1 : active.r, ncol - 1, e.shiftKey); return; }
      if (mod && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); selectAll(); return; }
      if (mod && (e.key === 'c' || e.key === 'C')) { e.preventDefault(); doCopy(e.shiftKey ? 'lines' : 'tsv'); return; }
      if (e.key === ' ' && mod) { e.preventDefault(); selectCols(active.c); return; }
      if (e.key === ' ' && e.shiftKey) { e.preventDefault(); selectRows(active.r); return; }
    });
    new ResizeObserver(render).observe(scroll);

    async function openFile(f) {
      if (!f) return;
      if (f.size > 200 * 1048576) { toast('File is over 200 MB', 'err'); return; }
      s.sheet = ''; await loadBytes(new Uint8Array(await f.arrayBuffer()), f.name);
    }
    const actions = {
      open: async () => { const [f] = await pickFiles({accept: '.xlsx,.xlsm,.xlsb,.xls,.ods,.csv,.tsv,.txt'}); openFile(f); },
      sortAsc: () => { if (!wb) return; sortState = {c: active.c, dir: 1}; rebuild(); selectCell(0, active.c); },
      sortDesc: () => { if (!wb) return; sortState = {c: active.c, dir: -1}; rebuild(); selectCell(0, active.c); },
      reset: () => { qEl.value = ''; sortState = null; if (wb) { rebuild(); selectCell(0, 0); } },
      copycell: () => copyText(valEl.value, 'Cell copied'),
      expcsv: () => wb && saveOut(base() + '.csv', '﻿' + sheetArray().map(r => Array.from({length: ncol}, (_, c) => csvCell(r[c])).join(',')).join('\r\n')),
      expjson: () => { if (!wb) return; const keys = Array.from({length: ncol}, (_, c) => head[c] || colName(c)); saveOut(base() + '.json', JSON.stringify(vis.map(r => Object.fromEntries(keys.map((k, c) => [k, raw[r]?.[c] instanceof Date ? isoLocal(raw[r][c]) : raw[r]?.[c] ?? '']))), null, 2)); },
      expxlsx: () => { if (!wb) return; const X = window.XLSX; const out = X.utils.book_new(); X.utils.book_append_sheet(out, X.utils.aoa_to_sheet([...(s.header ? [raw[0] || []] : []), ...vis.map(r => raw[r])]), s.sheet.slice(0, 31)); saveOut(base() + '-filtered.xlsx', X.write(out, {type: 'array', bookType: 'xlsx'})); },
      zin: () => { s.fs = Math.min(20, s.fs + 1); setFs(); if (wb) { measure(); rebuild(); } persist(); },
      zout: () => { s.fs = Math.max(10, s.fs - 1); setFs(); if (wb) { measure(); rebuild(); } persist(); },
    };
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-a]'); if (b && actions[b.dataset.a]) { actions[b.dataset.a](); return; }
      const c = e.target.closest('[data-c]'); if (c) { doCopy(c.dataset.c); return; }
      const sh = e.target.closest('[data-sheet]'); if (sh) { openSheet(sh.dataset.sheet); scroll.focus(); }
    });
    qEl.addEventListener('input', debounce(() => { if (wb) { rebuild(); selectCell(0, active.c); } }, 150));
    qEl.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); scroll.focus(); } if (e.key === 'Escape') { qEl.value = ''; actions.reset(); } });
    const hb = $('[data-o=header]', el); hb.checked = s.header;
    hb.onchange = () => { s.header = hb.checked; persist(); if (wb) { setupHeader(); measure(); sortState = null; rebuild(); selectCell(0, 0); } };
    wrap.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); wrap.classList.add('dropping'); } });
    wrap.addEventListener('dragleave', e => { if (!wrap.contains(e.relatedTarget)) wrap.classList.remove('dropping'); });
    wrap.addEventListener('drop', e => { wrap.classList.remove('dropping'); const f = e.dataTransfer?.files?.[0]; if (f) { e.preventDefault(); openFile(f); } });
    setFs();
    if (s.bytes) loadBytes(s.bytes instanceof Uint8Array ? s.bytes : new Uint8Array(s.bytes), s.name).catch(e => toast(e.message, 'err'));

    return {
      serialize: () => ({name: s.name, bytes: s.bytes, sheet: s.sheet, header: s.header, fs: s.fs}),
      onShow: render, focus: () => (wb ? scroll.focus() : null),
      zoom: d => d > 0 ? actions.zin() : d < 0 ? actions.zout() : (s.fs = 13, setFs(), wb && (measure(), rebuild())),
      open: actions.open, save: actions.expcsv,
      commands: () => [['Open Excel / CSV file', actions.open, MOD + '+O'], ['Copy selection', () => doCopy('tsv'), MOD + '+C'], ['Copy values, one per line', () => doCopy('lines')],
        ["Copy as 'value', list", () => doCopy('quoted')], ['Copy unique values', () => doCopy('unique')], ['Copy as JSON', () => doCopy('json')], ['Export sheet as CSV', actions.expcsv],
        ['Sort A→Z by active column', actions.sortAsc], ['Sort Z→A by active column', actions.sortDesc], ['Filter rows', () => qEl.focus()],
        ...(wb ? wb.SheetNames.map(n => ['Sheet: ' + n, () => openSheet(n)]) : [])],
    };
  },
};
