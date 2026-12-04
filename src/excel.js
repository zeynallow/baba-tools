// Excel: open / create / edit .xlsx .xls .ods .csv. Column filters, sorting, copy in many formats.
// The SheetJS workbook (dense mode) is the source of truth; rows/raw are display/value caches for the grid.
import {$, $$, esc, fmtNum, debounce, toast, copyText, saveOut, pickFiles, modal, confirmBox, MOD} from './core.js';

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
const ROW_H = 26, HEAD_H = 28, PAD_ROWS = 60, MIN_COLS = 26, EXTRA_COLS = 4;
const p2 = n => String(n).padStart(2, '0');
const isoLocal = d => { const t = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; return d.getHours() || d.getMinutes() || d.getSeconds() ? `${t} ${p2(d.getHours())}:${p2(d.getMinutes())}${d.getSeconds() ? ':' + p2(d.getSeconds()) : ''}` : t; };
const BOOK_TYPES = {xlsx: 'xlsx', xlsm: 'xlsx', xls: 'biff8', ods: 'ods', csv: 'csv', tsv: 'txt', txt: 'txt'};
const extOf = n => (n.split('.').pop() || '').toLowerCase();

function cellVal(cell) { if (!cell || cell.t === 'z') return ''; if (cell.v === undefined && cell.f) return '=' + cell.f; return cell.v ?? ''; }
function cellText(cell) {
  if (!cell || cell.t === 'z') return ''; if (cell.v === undefined && cell.f) return '=' + cell.f;
  if (cell.w != null) return cell.w; if (cell.t === 'd' && cell.v instanceof Date) return isoLocal(cell.v);
  try { return window.XLSX.utils.format_cell(cell); } catch { return String(cell.v ?? ''); }
}
/** text typed by the user → a SheetJS cell (keeps leading zeros / long ids as text) */
function parseInput(str, old) {
  if (str === '' || str == null) return undefined;
  if (str.startsWith('=') && str.length > 1) return {t: 'n', f: str.slice(1)};
  if (str.startsWith("'")) return {t: 's', v: str.slice(1), w: str.slice(1)};
  const t = str.trim();
  if (/^-?(0|[1-9]\d{0,14})([.,]\d+)?$/.test(t)) { const v = parseFloat(t.replace(',', '.')); const c = {t: 'n', v}; if (old?.t === 'n' && old.z) { c.z = old.z; try { c.w = window.XLSX.SSF.format(old.z, v); } catch {} } return c; }
  if (/^-?\d+([.,]\d+)?%$/.test(t)) { const v = parseFloat(t.replace(',', '.')) / 100; return {t: 'n', v, z: '0%', w: t}; }
  if (/^(true|false)$/i.test(t)) return {t: 'b', v: /^true$/i.test(t), w: t.toUpperCase()};
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t);
  if (m) { const d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)); if (!isNaN(d)) return {t: 'd', v: d, z: m[4] ? 'yyyy-mm-dd hh:mm' : 'yyyy-mm-dd', w: isoLocal(d)}; }
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(t);
  if (m) { const d = new Date(+m[3], +m[2] - 1, +m[1]); if (!isNaN(d) && +m[2] <= 12) return {t: 'd', v: d, z: 'dd.mm.yyyy', w: t}; }
  return {t: 's', v: str, w: str};
}
function parseTSV(text) {
  const out = []; let row = [], cur = '', q = false;
  text = text.replace(/\r\n?/g, '\n'); if (text.endsWith('\n')) text = text.slice(0, -1);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"' && cur === '') q = true;
    else if (ch === '\t') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); out.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  row.push(cur); out.push(row); return out;
}
const clone = c => c ? {...c, v: c.v instanceof Date ? new Date(c.v) : c.v} : undefined;

export const excelTool = {
  id: 'xls', name: 'Excel', title: 'Excel', color: '#21a366', glyph: 'XL',
  desc: 'Open, create and edit spreadsheets (.xlsx, .xls, .ods, .csv). Filter every column, sort, and copy columns as text, TSV, JSON or a quoted list.',
  feats: ['Open & edit', 'New workbook', 'Column filters', 'Copy as SQL list'],
  create(el, st, ctx) {
    const s = {name: st.name || '', bytes: st.bytes || null, sheet: st.sheet || '', header: st.header ?? true, fs: st.fs || 13, handle: st.handle || null, dirty: !!st.dirty};
    el.innerHTML = `
<div class="toolbar">
  <button class="btn" data-a="new" title="New workbook">New</button>
  <button class="btn" data-a="open" title="Open a file (${MOD}+O)">Open…</button>
  <button class="btn primary" data-a="save" title="Save (${MOD}+S)">Save</button>
  <details class="dd"><summary class="btn">Save as</summary><div class="dd-menu">
    <button data-a="saveasxlsx">Excel workbook (.xlsx)</button><button data-a="saveascsv">CSV — this sheet (.csv)</button><button data-a="saveasods">OpenDocument (.ods)</button>
  </div></details>
  <span class="sep"></span>
  <button class="btn icon" data-a="undo" title="Undo (${MOD}+Z)">↶</button><button class="btn icon" data-a="redo" title="Redo (${MOD}+Y)">↷</button>
  <details class="dd"><summary class="btn">Rows & columns</summary><div class="dd-menu">
    <button data-a="rowAbove">Insert row above</button><button data-a="rowBelow">Insert row below</button><button data-a="delRows">Delete selected rows</button><hr>
    <button data-a="colLeft">Insert column left</button><button data-a="colRight">Insert column right</button><button data-a="delCols">Delete selected columns</button>
  </div></details>
  <span class="sep"></span>
  <label class="chk" title="Use the first row as column names (and for filters)"><input type="checkbox" data-o="header"> Header row</label>
  <input class="inp xsearch" data-q placeholder="Search all columns…" aria-label="Search all columns">
  <button class="btn" data-a="clearf" title="Clear all filters and sorting">Clear filters</button>
  <details class="dd"><summary class="btn">Copy</summary><div class="dd-menu">
    <button data-c="tsv">Copy selection <small>${MOD}+C · pastes into Excel</small></button>
    <button data-c="lines">Copy values, one per line</button>
    <button data-c="quoted">Copy as 'value', list <small>SQL IN</small></button>
    <button data-c="unique">Copy unique values</button><hr>
    <button data-c="csv">Copy as CSV</button><button data-c="json">Copy as JSON</button><button data-c="md">Copy as Markdown table</button>
  </div></details>
  <span class="grow"></span>
  <div class="zoom"><button data-a="zout">−</button><span></span><button data-a="zin">+</button></div>
</div>
<div class="xbar"><span class="xref" data-ref></span><span class="xfx">fx</span><input class="xval" data-val aria-label="Cell value — type to edit" spellcheck="false"><button class="mini" data-a="copycell">Copy</button></div>
<div class="xwrap"><div class="xview" data-view></div><div class="xscroll" data-scroll tabindex="0"><div class="xsizer" data-sizer></div></div>
  <input class="xedit" data-edit hidden spellcheck="false">
  <div class="xfp" data-fp hidden></div>
  <div class="xempty" data-empty><b>Open a spreadsheet or start a new one</b><span>.xlsx · .xls · .ods · .csv — or drop a file here</span><div class="row"><button class="btn primary" data-a="new">New workbook</button><button class="btn" data-a="open">Open file…</button></div></div>
  <div class="dropzone">Drop the file to open it</div></div>
<div class="xsheets" data-sheets></div>
<div class="status"><span data-s="info"></span><span class="grow"></span><span data-s="calc"></span></div>`;
    const view = $('[data-view]', el), scroll = $('[data-scroll]', el), sizer = $('[data-sizer]', el), wrap = $('.xwrap', el), fp = $('[data-fp]', el);
    const sheetsEl = $('[data-sheets]', el), refEl = $('[data-ref]', el), valEl = $('[data-val]', el), qEl = $('[data-q]', el), edEl = $('[data-edit]', el);
    let wb = null, ws = null, rows = [], raw = [], ncol = 0, head = [], dataStart = 0, vis = [], widths = [], xs = [0], totalW = 0, ROWHEAD = 56, viewCols = 0, viewRows = 0;
    let sel = [], active = {r: 0, c: 0}, anchor = {r: 0, c: 0}, sortState = null, filters = {}, undoStack = [], redoStack = [], editing = null, editVer = 0;
    const persist = () => ctx.changed();
    const setFs = () => { el.style.setProperty('--xfs', s.fs + 'px'); $('.zoom span', el).textContent = s.fs + 'px'; };
    const filtered = () => !!(qEl.value.trim() || Object.keys(filters).length || sortState);
    const markDirty = () => { editVer++; if (!s.dirty) { s.dirty = true; title(); } persist(); };
    const title = () => ctx.setTitle?.((s.name || 'Book1.xlsx') + (s.dirty ? ' •' : ''), true);

    // ---------- workbook / sheet
    async function loadBytes(bytes, name, handle = null) {
      $('[data-empty]', el).innerHTML = '<b>Reading…</b>';
      const X = await loadXlsx(); await new Promise(r => setTimeout(r, 20));
      try { wb = X.read(bytes, {type: 'array', cellDates: true, dense: true, cellNF: true}); }
      catch (e) { toast('Could not read this file: ' + e.message, 'err'); $('[data-empty]', el).innerHTML = '<b>Could not read this file</b><div class="row"><button class="btn primary" data-a="new">New workbook</button><button class="btn" data-a="open">Open another…</button></div>'; return; }
      s.name = name; s.handle = handle; s.bytes = bytes.byteLength < 25 * 1048576 ? bytes : null; undoStack = []; redoStack = [];
      if (!wb.SheetNames.includes(s.sheet)) s.sheet = wb.SheetNames[0];
      openSheet(s.sheet); title(); persist();
    }
    async function newBook() {
      if (s.dirty && wb && !(await confirmBox('Discard changes?', `${s.name || 'This workbook'} has unsaved changes.`, 'Discard'))) return;
      const X = await loadXlsx();
      wb = X.utils.book_new(); const sh = X.utils.aoa_to_sheet([[]], {dense: true}); sh['!data'] = sh['!data'] || []; X.utils.book_append_sheet(wb, sh, 'Sheet1');
      s.name = 'Book1.xlsx'; s.handle = null; s.bytes = null; s.dirty = false; s.header = false; $('[data-o=header]', el).checked = false; undoStack = []; redoStack = [];
      openSheet('Sheet1'); title(); persist(); scroll.focus();
    }
    function renderSheets() {
      sheetsEl.innerHTML = wb.SheetNames.map(n => `<button data-sheet="${esc(n)}" class="${n === s.sheet ? 'on' : ''}" title="Double-click to rename or delete">${esc(n)}</button>`).join('') + '<button class="xadd" data-a="addSheet" title="Add sheet">+</button>';
    }
    function openSheet(name) {
      const X = window.XLSX; s.sheet = name; ws = wb.Sheets[name];
      if (!ws['!data']) { // convert a sparse sheet to dense
        const d = []; for (const k of Object.keys(ws)) { if (k[0] === '!') continue; const a = X.utils.decode_cell(k); (d[a.r] ||= [])[a.c] = ws[k]; delete ws[k]; } ws['!data'] = d;
      }
      if (ws['!ref']) { const rg = X.utils.decode_range(ws['!ref']); rg.s = {r: 0, c: 0}; ws['!ref'] = X.utils.encode_range(rg); }
      renderSheets(); $('[data-empty]', el).hidden = true; sortState = null; filters = {}; qEl.value = '';
      buildCaches(); setupHeader(); measure(); rebuild(); selectCell(0, 0); persist();
    }
    function buildCaches() {
      const X = window.XLSX, data = ws['!data'] || [];
      const rg = ws['!ref'] ? X.utils.decode_range(ws['!ref']) : {e: {r: -1, c: -1}};
      const nr = rg.e.r + 1; ncol = rg.e.c + 1; rows = new Array(nr); raw = new Array(nr);
      for (let r = 0; r < nr; r++) { const dr = data[r] || [], R = new Array(ncol), V = new Array(ncol); for (let c = 0; c < ncol; c++) { const cell = dr[c]; V[c] = cellVal(cell); R[c] = cellText(cell); } rows[r] = R; raw[r] = V; }
    }
    function updateRef() {
      const X = window.XLSX, data = ws['!data']; let mr = -1, mc = -1;
      for (let r = 0; r < data.length; r++) { const dr = data[r]; if (!dr) continue; for (let c = dr.length - 1; c >= 0; c--) if (dr[c] && (dr[c].v !== undefined || dr[c].f)) { mr = r; if (c > mc) mc = c; break; } }
      if (mr < 0) delete ws['!ref']; else ws['!ref'] = X.utils.encode_range({s: {r: 0, c: 0}, e: {r: mr, c: mc}});
    }
    function setupHeader() { dataStart = s.header && rows.length ? 1 : 0; head = Array.from({length: Math.max(ncol, viewCols)}, (_, c) => s.header && rows[0] ? String(rows[0][c] ?? '').trim() : ''); }
    function measure() {
      const cv = document.createElement('canvas').getContext('2d'); cv.font = `${s.fs}px Inter, system-ui, sans-serif`;
      viewCols = Math.max(ncol + EXTRA_COLS, MIN_COLS);
      widths = Array.from({length: viewCols}, (_, c) => {
        if (c >= ncol) return 96;
        let w = cv.measureText(head[c] || colName(c)).width + (head[c] ? 66 : 46);
        for (let r = dataStart; r < Math.min(rows.length, dataStart + 300); r++) { const v = rows[r][c]; if (v !== '' && v != null) w = Math.max(w, cv.measureText(String(v).slice(0, 80)).width + 20); }
        return Math.round(Math.min(380, Math.max(72, w)));
      });
      ROWHEAD = Math.max(48, Math.round(cv.measureText(String(rows.length + PAD_ROWS)).width + 24));
      layoutCols(); setupHeader();
    }
    function layoutCols() { xs = [0]; for (const w of widths) xs.push(xs[xs.length - 1] + w); totalW = xs[xs.length - 1]; }
    function passes(r, skipC = -1) {
      const q = qEl.value.trim().toLowerCase();
      if (q && !rows[r].some(v => String(v).toLowerCase().includes(q))) return false;
      for (const k in filters) {
        const c = +k; if (c === skipC) continue; const f = filters[k], t = String(rows[r][c] ?? '');
        if (f.q && !t.toLowerCase().includes(f.q)) return false;
        if (f.vals && !f.vals.has(t)) return false;
      }
      return true;
    }
    function rebuild() {
      vis = []; for (let r = dataStart; r < rows.length; r++) if (passes(r)) vis.push(r);
      if (sortState) {
        const {c, dir} = sortState, coll = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
        const blank = v => v === '' || v == null;
        vis.sort((a, b) => {
          const x = raw[a]?.[c], y = raw[b]?.[c];
          if (blank(x) !== blank(y)) return blank(x) ? 1 : -1;
          const nx = typeof x === 'number' || x instanceof Date, ny = typeof y === 'number' || y instanceof Date;
          const d = nx && ny ? (+x) - (+y) : nx ? -1 : ny ? 1 : coll.compare(String(rows[a][c] ?? ''), String(rows[b][c] ?? ''));
          return dir * d || a - b;
        });
      }
      viewRows = vis.length + (filtered() ? 0 : PAD_ROWS);
      sizer.style.width = (ROWHEAD + totalW + 40) + 'px';
      sizer.style.height = (HEAD_H + viewRows * ROW_H + 40) + 'px';
      info(); render();
    }
    // view row index → sheet row (rows past the data are empty rows to type into)
    const rowAt = i => i < vis.length ? vis[i] : Math.max(rows.length, dataStart) + (i - vis.length);
    function info() {
      if (!wb) { $('[data-s=info]', el).textContent = ''; return; }
      const total = Math.max(0, rows.length - dataStart), nf = Object.keys(filters).length;
      $('[data-s=info]', el).textContent = `${s.name || 'Book1.xlsx'}${s.dirty ? ' (unsaved)' : ''} · ${s.sheet} · ${fmtNum(total)} rows × ${ncol} columns`
        + (vis.length !== total ? ` · ${fmtNum(vis.length)} shown` : '') + (nf ? ` · ${nf} column filter${nf > 1 ? 's' : ''}` : '') + (sortState ? ` · sorted by ${head[sortState.c] || colName(sortState.c)} ${sortState.dir > 0 ? '↑' : '↓'}` : '');
      $('[data-a=clearf]', el).classList.toggle('on', filtered());
    }

    // ---------- render (only what is on screen)
    let raf = 0;
    const render = () => { if (!raf) raf = requestAnimationFrame(draw); };
    function colAt(x) { let lo = 0, hi = viewCols; while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m + 1] <= x) lo = m + 1; else hi = m; } return Math.min(lo, viewCols - 1); }
    const inSel = (r, c) => sel.some(q => r >= q.r0 && r <= q.r1 && c >= q.c0 && c <= q.c1);
    const colSel = c => sel.some(q => c >= q.c0 && c <= q.c1 && q.r0 === 0 && q.r1 >= viewRows - 1);
    const rowSel = r => sel.some(q => r >= q.r0 && r <= q.r1 && q.c0 === 0 && q.c1 >= viewCols - 1);
    const FUNNEL = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M2 3h12l-4.6 5.4V13l-2.8 1V8.4z"/></svg>';
    function draw() {
      raf = 0; if (!wb) { view.innerHTML = ''; return; }
      const W = scroll.clientWidth, H = scroll.clientHeight, sx = scroll.scrollLeft, sy = scroll.scrollTop;
      const r0 = Math.max(0, Math.floor(sy / ROW_H)), r1 = Math.min(viewRows - 1, Math.ceil((sy + H - HEAD_H) / ROW_H));
      const c0 = colAt(sx), c1 = colAt(sx + W - ROWHEAD);
      let h = '';
      for (let i = r0; i <= r1; i++) {
        const r = rowAt(i), top = HEAD_H + i * ROW_H - sy, row = rows[r], rv = raw[r];
        for (let c = c0; c <= c1; c++) {
          const v = row ? row[c] ?? '' : '', x = rv?.[c], num = typeof x === 'number' || x instanceof Date, fx = typeof x === 'string' && x.startsWith('=') && row?.[c] === x;
          const cls = 'xc' + (num ? ' n' : '') + (fx ? ' f' : '') + (inSel(i, c) ? ' s' : '') + (i === active.r && c === active.c ? ' a' : '');
          h += `<div class="${cls}" style="left:${ROWHEAD + xs[c] - sx}px;top:${top}px;width:${widths[c]}px">${esc(String(v).slice(0, 400))}</div>`;
        }
        h += `<div class="xr${rowSel(i) ? ' s' : ''}${i >= vis.length ? ' pad' : ''}" style="top:${top}px;width:${ROWHEAD}px">${r + 1}</div>`;
      }
      for (let c = c0; c <= c1; c++) {
        const lbl = head[c] ? `<b>${esc(head[c])}</b><i>${colName(c)}</i>` : `<b>${colName(c)}</b>`;
        const fon = filters[c] || sortState?.c === c;
        h += `<div class="xh${colSel(c) ? ' s' : ''}" style="left:${ROWHEAD + xs[c] - sx}px;width:${widths[c]}px" title="${esc(head[c] || colName(c))}">${lbl}${c < ncol ? `<span class="xf${fon ? ' on' : ''}">${sortState?.c === c ? (sortState.dir > 0 ? '↑' : '↓') : ''}${FUNNEL}</span>` : ''}</div>`;
      }
      h += `<div class="xcorner" style="width:${ROWHEAD}px" title="Select all"></div>`;
      view.innerHTML = h;
      if (editing) placeEditor();
    }

    // ---------- selection
    const clampR = r => Math.max(0, Math.min(viewRows - 1, r)), clampC = c => Math.max(0, Math.min(viewCols - 1, c));
    const rect = (a, b) => ({r0: Math.min(a.r, b.r), r1: Math.max(a.r, b.r), c0: Math.min(a.c, b.c), c1: Math.max(a.c, b.c)});
    function selectCell(r, c, extend = false, add = false) {
      if (!wb) return;
      r = clampR(r); c = clampC(c);
      if (extend) sel[sel.length - 1] = rect(anchor, {r, c});
      else { anchor = {r, c}; const q = rect(anchor, anchor); sel = add ? [...sel, q] : [q]; }
      active = {r, c}; ensureVisible(r, c); showCell(); render(); calcSoon();
    }
    function selectCols(c, extend, add) {
      c = clampC(c); const all = {r0: 0, r1: viewRows - 1};
      if (extend) { const a = anchor.c; sel[sel.length - 1] = {...all, c0: Math.min(a, c), c1: Math.max(a, c)}; }
      else { anchor = {r: 0, c}; const q = {...all, c0: c, c1: c}; sel = add ? [...sel, q] : [q]; }
      active = {r: active.r, c}; showCell(); render(); calcSoon();
    }
    function selectRows(r, extend, add) {
      r = clampR(r); const all = {c0: 0, c1: viewCols - 1};
      if (extend) { const a = anchor.r; sel[sel.length - 1] = {...all, r0: Math.min(a, r), r1: Math.max(a, r)}; }
      else { anchor = {r, c: 0}; const q = {...all, r0: r, r1: r}; sel = add ? [...sel, q] : [q]; }
      active = {r, c: active.c}; showCell(); render(); calcSoon();
    }
    const selectAll = () => { sel = [{r0: 0, r1: viewRows - 1, c0: 0, c1: viewCols - 1}]; render(); calcSoon(); };
    function ensureVisible(i, c) {
      const H = scroll.clientHeight - HEAD_H, W = scroll.clientWidth - ROWHEAD;
      const top = i * ROW_H; if (top < scroll.scrollTop) scroll.scrollTop = top; else if (top + ROW_H > scroll.scrollTop + H) scroll.scrollTop = top + ROW_H - H;
      const l = xs[c], r = xs[c + 1]; if (l < scroll.scrollLeft) scroll.scrollLeft = l; else if (r > scroll.scrollLeft + W) scroll.scrollLeft = r - W;
    }
    function showCell() {
      if (!wb) { refEl.textContent = ''; valEl.value = ''; return; }
      const r = rowAt(active.r); refEl.textContent = colName(active.c) + (r + 1);
      if (document.activeElement !== valEl) valEl.value = editText(r, active.c);
    }
    function editText(r, c) { const cell = ws['!data']?.[r]?.[c]; if (!cell) return ''; if (cell.f) return '=' + cell.f; if (cell.t === 'd' && cell.v instanceof Date) return isoLocal(cell.v); if (cell.t === 'n') return String(cell.v); return String(cell.v ?? ''); }
    // clip selection rects to the used area, so whole-column copies don't drag empty rows along
    function usedRows(q) { let r1 = Math.min(q.r1, vis.length - 1); if (!filtered()) r1 = Math.max(r1, Math.min(q.r1, rows.length - dataStart - 1)); return {r0: q.r0, r1}; }
    function grid(useRaw = false) {
      if (!sel.length) return {};
      const src = useRaw ? raw : rows;
      const sameRows = sel.every(q => q.r0 === sel[0].r0 && q.r1 === sel[0].r1);
      const pick = q => { const {r0, r1} = usedRows(q); const c1 = Math.min(q.c1, Math.max(ncol - 1, q.c0)); return {r0, r1, cols: Array.from({length: c1 - q.c0 + 1}, (_, k) => q.c0 + k)}; };
      let r0, r1, cols;
      if (sameRows) { ({r0, r1} = pick(sel[0])); cols = [...new Set(sel.flatMap(q => pick(q).cols))].sort((a, b) => a - b); }
      else ({r0, r1, cols} = pick(sel[sel.length - 1]));
      const out = []; for (let i = r0; i <= r1; i++) { const r = rowAt(i); out.push(cols.map(c => src[r]?.[c] ?? '')); }
      return {cols, data: out, whole: sel.every(q => q.r0 === 0 && q.r1 >= viewRows - 1)};
    }
    const calcSoon = debounce(() => {
      const g = grid(true); if (!g.data) { $('[data-s=calc]', el).textContent = ''; return; }
      let cells = 0, cnt = 0, nums = 0, sum = 0, min = Infinity, max = -Infinity;
      for (const row of g.data) for (const v of row) { cells++; if (v !== '' && v != null) cnt++; if (typeof v === 'number') { nums++; sum += v; if (v < min) min = v; if (v > max) max = v; } }
      const f = n => Number.isInteger(n) ? fmtNum(n) : n.toLocaleString('en-US', {maximumFractionDigits: 4});
      $('[data-s=calc]', el).textContent = cells <= 1 ? '' : `Count ${fmtNum(cnt)}` + (nums ? ` · Sum ${f(sum)} · Average ${f(sum / nums)} · Min ${f(min)} · Max ${f(max)}` : '') + ` · ${fmtNum(g.data.length)} × ${g.cols.length}`;
    }, 80);

    // ---------- editing
    function ensureSize(r, c) {
      const data = ws['!data'] || (ws['!data'] = []);
      while (data.length <= r) data.push([]); if (!data[r]) data[r] = [];
      while (rows.length <= r) { rows.push(new Array(ncol).fill('')); raw.push(new Array(ncol).fill('')); }
      if (c >= ncol) { const add = c + 1 - ncol; for (let i = 0; i < rows.length; i++) { rows[i].push(...new Array(add).fill('')); raw[i].push(...new Array(add).fill('')); } ncol = c + 1; }
    }
    function putCell(r, c, cell) { ensureSize(r, c); ws['!data'][r][c] = cell; raw[r][c] = cellVal(cell); rows[r][c] = cellText(cell); }
    /** changes: [{r, c, cell}] in sheet coordinates; one undo step */
    function applyCells(changes) {
      if (!changes.length) return;
      const step = {kind: 'cells', sheet: s.sheet, list: changes.map(ch => ({r: ch.r, c: ch.c, before: clone(ws['!data']?.[ch.r]?.[ch.c]), after: clone(ch.cell)}))};
      const oldRows = rows.length, oldCols = ncol;
      for (const ch of changes) putCell(ch.r, ch.c, ch.cell);
      undoStack.push(step); redoStack = []; if (undoStack.length > 300) undoStack.shift();
      afterEdit(oldRows, oldCols, s.header && changes.some(ch => ch.r === 0));
    }
    function afterEdit(oldRows, oldCols, headChanged) {
      updateRef(); markDirty();
      if (headChanged) setupHeader();
      if (ncol !== oldCols) measure();
      if (rows.length !== oldRows || filtered() || ncol !== oldCols || headChanged) rebuild(); else { info(); render(); }
      showCell(); calcSoon();
    }
    function snapshot() { return {data: (ws['!data'] || []).map(r => r ? r.map(clone) : r), ref: ws['!ref']}; }
    function structural(fn) {
      const before = snapshot(); fn(); updateRef(); const after = snapshot();
      undoStack.push({kind: 'snap', sheet: s.sheet, before, after}); redoStack = [];
      buildCaches(); measure(); markDirty(); rebuild(); showCell();
    }
    function restoreSnap(snp) { ws['!data'] = snp.data.map(r => r ? r.map(clone) : r); if (snp.ref) ws['!ref'] = snp.ref; else delete ws['!ref']; buildCaches(); measure(); rebuild(); }
    function undoRedo(from, to, dirn) {
      const step = from.pop(); if (!step) { toast(dirn === 'undo' ? 'Nothing to undo' : 'Nothing to redo'); return; }
      if (step.sheet !== s.sheet && wb.Sheets[step.sheet]) openSheet(step.sheet);
      if (step.kind === 'cells') { const old = rows.length, oc = ncol; for (const ch of step.list) putCell(ch.r, ch.c, clone(dirn === 'undo' ? ch.before : ch.after)); afterEdit(old, oc, s.header && step.list.some(ch => ch.r === 0)); }
      else { restoreSnap(dirn === 'undo' ? step.before : step.after); markDirty(); }
      to.push(step); showCell();
    }
    function startEdit(initial, mode = 'edit', target) {
      if (!wb) return;
      const r = target ? target.r : rowAt(active.r), c = target ? target.c : active.c;
      editing = {r, c, mode, header: !!target};
      edEl.value = initial ?? editText(r, c); edEl.hidden = false; placeEditor();
      edEl.focus(); edEl.setSelectionRange(edEl.value.length, edEl.value.length);
    }
    function placeEditor() {
      if (!editing) return;
      const c = editing.c, i = editing.header ? -1 : active.r;
      const left = ROWHEAD + xs[c] - scroll.scrollLeft, top = editing.header ? 0 : HEAD_H + i * ROW_H - scroll.scrollTop;
      Object.assign(edEl.style, {left: left + 'px', top: top + 'px', minWidth: Math.max(widths[c], 80) + 'px', height: (editing.header ? HEAD_H : ROW_H) + 'px'});
    }
    function commitEdit(move) {
      if (!editing) return;
      const {r, c} = editing, text = edEl.value; editing = null; edEl.hidden = true;
      if (text !== editText(r, c)) applyCells([{r, c, cell: parseInput(text, ws['!data']?.[r]?.[c])}]);
      scroll.focus();
      if (move) selectCell(active.r + move[0], active.c + move[1]); else render();
    }
    const cancelEdit = () => { editing = null; edEl.hidden = true; scroll.focus(); render(); };
    edEl.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); commitEdit(editing?.header ? null : [e.shiftKey ? -1 : 1, 0]); }
      else if (e.key === 'Tab') { e.preventDefault(); commitEdit([0, e.shiftKey ? -1 : 1]); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
      else if (editing?.mode === 'enter' && e.key.startsWith('Arrow')) { e.preventDefault(); commitEdit({ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1]}[e.key]); }
    });
    edEl.addEventListener('blur', () => { if (editing) commitEdit(null); });
    // the formula bar edits the active cell too
    valEl.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && wb) { e.preventDefault(); const r = rowAt(active.r), c = active.c; if (valEl.value !== editText(r, c)) applyCells([{r, c, cell: parseInput(valEl.value, ws['!data']?.[r]?.[c])}]); scroll.focus(); selectCell(active.r + 1, active.c); }
      if (e.key === 'Escape') { e.preventDefault(); valEl.blur(); showCell(); scroll.focus(); }
    });
    function selectedCells() {
      const out = [];
      for (const q of sel) { const {r0, r1} = usedRows(q); for (let i = r0; i <= r1; i++) { const r = rowAt(i); for (let c = q.c0; c <= Math.min(q.c1, ncol - 1); c++) out.push({r, c}); } }
      return out;
    }
    function clearSelection() {
      const ch = selectedCells().filter(({r, c}) => ws['!data']?.[r]?.[c]).map(({r, c}) => ({r, c, cell: undefined}));
      if (ch.length) applyCells(ch);
    }
    function pasteText(text) {
      if (!wb || !text) return;
      const m = parseTSV(text), c0 = active.c, changes = [];
      if (m.length === 1 && m[0].length === 1 && selectedCells().length > 1) { for (const {r, c} of selectedCells()) changes.push({r, c, cell: parseInput(m[0][0], ws['!data']?.[r]?.[c])}); }
      else m.forEach((row, i) => row.forEach((v, j) => { const r = rowAt(active.r + i), c = c0 + j; changes.push({r, c, cell: parseInput(v, ws['!data']?.[r]?.[c])}); }));
      applyCells(changes);
      sel = [{r0: active.r, r1: Math.min(viewRows - 1, active.r + m.length - 1), c0, c1: c0 + Math.max(...m.map(r => r.length)) - 1}]; render();
      toast(`Pasted ${fmtNum(changes.length)} cell${changes.length > 1 ? 's' : ''}`);
    }
    document.addEventListener('paste', e => {
      if (!el.classList.contains('on') || document.activeElement !== scroll) return;
      e.preventDefault(); pasteText(e.clipboardData?.getData('text/plain') || '');
    });
    // rows & columns
    const selRows = () => { const set = new Set(); for (const q of sel) { const {r0, r1} = usedRows(q); for (let i = r0; i <= Math.max(r0, r1); i++) set.add(rowAt(i)); } return [...set].sort((a, b) => b - a); };
    const selCols = () => { const set = new Set(); for (const q of sel) for (let c = q.c0; c <= Math.min(q.c1, Math.max(ncol - 1, q.c0)); c++) set.add(c); return [...set].sort((a, b) => b - a); };
    const R = {
      rowAbove: () => structural(() => { (ws['!data'] ||= []).splice(rowAt(active.r), 0, []); }),
      rowBelow: () => structural(() => { (ws['!data'] ||= []).splice(rowAt(active.r) + 1, 0, []); }),
      delRows: () => { const rs = selRows(); structural(() => { for (const r of rs) ws['!data'].splice(r, 1); }); toast(`Deleted ${rs.length} row${rs.length > 1 ? 's' : ''}`); },
      colLeft: () => structural(() => { for (const row of ws['!data'] || []) if (row && row.length > active.c) row.splice(active.c, 0, undefined); }),
      colRight: () => structural(() => { for (const row of ws['!data'] || []) if (row && row.length > active.c + 1) row.splice(active.c + 1, 0, undefined); }),
      delCols: () => { const cs = selCols(); filters = {}; sortState = null; structural(() => { for (const row of ws['!data'] || []) if (row) for (const c of cs) if (row.length > c) row.splice(c, 1); }); toast(`Deleted ${cs.length} column${cs.length > 1 ? 's' : ''}`); },
    };

    // ---------- column filter popup
    function closeFilter() { fp.hidden = true; fp.innerHTML = ''; }
    function openFilter(c) {
      const counts = new Map();
      for (let r = dataStart; r < rows.length; r++) { if (!passes(r, c)) continue; const t = String(rows[r][c] ?? ''); counts.set(t, (counts.get(t) || 0) + 1); }
      const coll = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
      const vals = [...counts.keys()].sort((a, b) => a === '' ? 1 : b === '' ? -1 : coll.compare(a, b));
      const cur = filters[c], chosen = new Set(cur?.vals ? vals.filter(v => cur.vals.has(v)) : vals);
      const LIMIT = 3000;
      fp.innerHTML = `<div class="xfp-h"><b>${esc(head[c] || 'Column ' + colName(c))}</b><span class="grow"></span><button class="mini" data-fs="1">Sort A→Z</button><button class="mini" data-fs="-1">Sort Z→A</button></div>
        <input class="inp" data-ft placeholder="Text contains…" value="${esc(cur?.q || '')}">
        <input class="inp" data-fl placeholder="Search the values below…">
        <label class="chk xall"><input type="checkbox" data-fa> (Select all) <small>${fmtNum(vals.length)} values</small></label>
        <div class="xfp-list" data-flist></div>
        <div class="xfp-f"><button class="btn" data-fx>Clear filter</button><span class="grow"></span><button class="btn" data-fc>Cancel</button><button class="btn primary" data-fo>OK</button></div>`;
      const list = $('[data-flist]', fp), fa = $('[data-fa]', fp), fl = $('[data-fl]', fp);
      const shownVals = () => { const q = fl.value.toLowerCase(); return vals.filter(v => !q || v.toLowerCase().includes(q)); };
      const drawList = () => {
        const shown = shownVals();
        list.innerHTML = shown.slice(0, LIMIT).map(v => `<label class="chk"><input type="checkbox" data-v="${esc(v)}" ${chosen.has(v) ? 'checked' : ''}><span>${v === '' ? '<i>(Blanks)</i>' : esc(v.length > 120 ? v.slice(0, 120) + '…' : v)}</span><small>${fmtNum(counts.get(v))}</small></label>`).join('') + (shown.length > LIMIT ? `<div class="more">+ ${fmtNum(shown.length - LIMIT)} more — narrow with search</div>` : '') + (!shown.length ? '<div class="more">No values</div>' : '');
        fa.checked = shown.length > 0 && shown.every(v => chosen.has(v)); fa.indeterminate = !fa.checked && shown.some(v => chosen.has(v));
      };
      list.onchange = e => { const v = e.target.dataset.v; if (v == null) return; e.target.checked ? chosen.add(v) : chosen.delete(v); drawList(); };
      fa.onchange = () => { for (const v of shownVals()) fa.checked ? chosen.add(v) : chosen.delete(v); drawList(); };
      fl.oninput = drawList;
      const done = () => { closeFilter(); rebuild(); selectCell(0, c); scroll.focus(); };
      fp.onclick = e => {
        const so = e.target.closest('[data-fs]'); if (so) { sortState = {c, dir: +so.dataset.fs}; return done(); }
        if (e.target.closest('[data-fc]')) { closeFilter(); scroll.focus(); return; }
        if (e.target.closest('[data-fx]')) { delete filters[c]; return done(); }
        if (e.target.closest('[data-fo]')) {
          const q = $('[data-ft]', fp).value.trim().toLowerCase(), all = vals.every(v => chosen.has(v));
          if (!q && all) delete filters[c]; else filters[c] = {q, vals: all ? null : new Set(chosen)};
          done();
        }
      };
      fp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape') { closeFilter(); scroll.focus(); } if (e.key === 'Enter') $('[data-fo]', fp).click(); };
      const left = Math.min(ROWHEAD + xs[c] - scroll.scrollLeft, wrap.clientWidth - 310);
      Object.assign(fp.style, {left: Math.max(4, left) + 'px', top: HEAD_H + 2 + 'px'});
      fp.hidden = false; drawList(); $('[data-ft]', fp).focus();
    }
    document.addEventListener('pointerdown', e => { if (!fp.hidden && !fp.contains(e.target)) closeFilter(); }, true);

    // ---------- copy / save
    const txt = v => v instanceof Date ? isoLocal(v) : String(v ?? '');
    const tsvCell = v => { const t = txt(v); return /[\t\n"]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const csvCell = v => { const t = txt(v); return /[",\n\r;]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const flatValues = g => g.data.flat().map(txt);
    const withHead = g => s.header && g.whole;
    const keysOf = g => g.cols.map(c => head[c] || colName(c));
    const COPY = {
      tsv: g => (withHead(g) ? [keysOf(g), ...g.data] : g.data).map(r => r.map(tsvCell).join('\t')).join('\n'),
      lines: g => flatValues(g).join('\n'),
      quoted: g => { const v = flatValues(g).filter(x => x.trim() !== ''); return v.map((x, i) => `'${x.replace(/'/g, "''")}'${i < v.length - 1 ? ',' : ''}`).join('\n'); },
      unique: g => [...new Set(flatValues(g).filter(x => x.trim() !== ''))].join('\n'),
      csv: g => (withHead(g) ? [keysOf(g), ...g.data] : g.data).map(r => r.map(csvCell).join(',')).join('\n'),
      json: g => { const keys = keysOf(g), rw = grid(true).data; return JSON.stringify(rw.map(r => Object.fromEntries(keys.map((k, i) => [k, r[i] instanceof Date ? isoLocal(r[i]) : r[i]]))), null, 2); },
      md: g => { const keys = keysOf(g), m = x => txt(x).replace(/\|/g, '\\|').replace(/\n/g, ' '); return ['| ' + keys.map(m).join(' | ') + ' |', '|' + keys.map(() => '---').join('|') + '|', ...g.data.map(r => '| ' + r.map(m).join(' | ') + ' |')].join('\n'); },
    };
    function doCopy(kind) {
      const g = grid(); if (!g.data?.length) { toast('Select cells or a column first'); return false; }
      const out = COPY[kind](g); const n = kind === 'unique' ? out.split('\n').filter(Boolean).length : g.data.length * g.cols.length;
      copyText(out, `Copied ${fmtNum(n)} ${kind === 'unique' ? 'unique values' : n === 1 ? 'cell' : 'cells'}`); return true;
    }
    function bookBytes(type) {
      const X = window.XLSX;
      if (type === 'csv') return '﻿' + X.utils.sheet_to_csv(ws, {FS: ',', RS: '\r\n', dateNF: 'yyyy-mm-dd'});
      if (type === 'txt') return X.utils.sheet_to_csv(ws, {FS: '\t', RS: '\r\n'});
      return X.write(wb, {type: 'array', bookType: type, cellDates: true, compression: true});
    }
    const MIME = {xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ods: 'application/vnd.oasis.opendocument.spreadsheet', csv: 'text/csv', biff8: 'application/vnd.ms-excel', txt: 'text/plain'};
    async function save(asExt) {
      if (!wb) return;
      if (editing) commitEdit(null);
      let name = s.name || 'Book1.xlsx';
      if (asExt) name = name.replace(/\.[^.]+$/, '') + '.' + asExt;
      const type = BOOK_TYPES[extOf(name)] || 'xlsx';
      if ((type === 'csv' || type === 'txt') && wb.SheetNames.length > 1) toast('CSV keeps only this sheet — Save as .xlsx keeps every sheet');
      let data; try { data = bookBytes(type); } catch (e) { toast('Could not save: ' + e.message, 'err'); return; }
      const done = n => { s.dirty = false; title(); info(); persist(); toast('Saved ' + n); };
      if (s.handle && !asExt) {
        try {
          if (s.handle.queryPermission && await s.handle.queryPermission({mode: 'readwrite'}) !== 'granted') await s.handle.requestPermission({mode: 'readwrite'});
          const w = await s.handle.createWritable(); await w.write(data); await w.close(); return done(s.handle.name);
        } catch (e) { if (e?.name === 'AbortError') return; toast('Could not write the file: ' + e.message, 'err'); }
      }
      if (!window.claude && window.showSaveFilePicker) {
        try {
          const ex = extOf(name); const h = await window.showSaveFilePicker({suggestedName: name, types: [{description: ex.toUpperCase() + ' file', accept: {[MIME[type] || 'application/octet-stream']: ['.' + ex]}}]});
          const w = await h.createWritable(); await w.write(data); await w.close();
          s.handle = h; s.name = h.name; return done(h.name);
        } catch (e) { if (e?.name === 'AbortError') return; }
      }
      if (await saveOut(name, data)) { s.name = name; done(name); }
    }

    // ---------- pointer / keyboard
    let drag = null, resize = null;
    function hit(e) {
      const b = scroll.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
      const inHead = y < HEAD_H, inRows = x < ROWHEAD, cx = x - ROWHEAD + scroll.scrollLeft;
      const c = cx >= 0 && cx < totalW ? colAt(cx) : (cx < 0 ? -1 : viewCols - 1);
      const i = inHead ? -1 : Math.floor((y - HEAD_H + scroll.scrollTop) / ROW_H);
      const edge = inHead && c >= 0 && Math.abs(cx - xs[c + 1]) < 5 ? c : inHead && c > 0 && Math.abs(cx - xs[c]) < 5 ? c - 1 : -1;
      const funnel = inHead && !inRows && c >= 0 && c < ncol && edge < 0 && cx > xs[c + 1] - 26;
      return {x, y, inHead, inRows, c, i, edge, funnel};
    }
    scroll.addEventListener('scroll', () => { render(); if (!fp.hidden) closeFilter(); }, {passive: true});
    scroll.addEventListener('pointermove', e => {
      if (resize) { widths[resize.c] = Math.max(40, resize.w + e.clientX - resize.x); layoutCols(); sizer.style.width = (ROWHEAD + totalW + 40) + 'px'; render(); return; }
      const h = hit(e); scroll.style.cursor = h.edge >= 0 ? 'col-resize' : h.funnel ? 'pointer' : h.inHead && !h.inRows ? 's-resize' : h.inRows && !h.inHead ? 'e-resize' : 'cell';
      if (!drag) return;
      if (drag === 'cells' && h.i >= 0 && h.c >= 0) selectCell(h.i, h.c, true);
      if (drag === 'cols' && h.c >= 0) selectCols(h.c, true);
      if (drag === 'rows' && h.i >= 0) selectRows(h.i, true);
    });
    scroll.addEventListener('pointerdown', e => {
      if (!wb || e.button !== 0) return;
      const h = hit(e); if (h.x > scroll.clientWidth || h.y > scroll.clientHeight) return; // scrollbars
      if (editing) commitEdit(null);
      scroll.focus(); scroll.setPointerCapture(e.pointerId);
      const add = e.ctrlKey || e.metaKey, ext = e.shiftKey;
      if (h.edge >= 0) { resize = {c: h.edge, x: e.clientX, w: widths[h.edge]}; return; }
      if (h.funnel) { openFilter(h.c); return; }
      if (h.inHead && h.inRows) { selectAll(); return; }
      if (h.inHead) { selectCols(h.c, ext, add); drag = 'cols'; return; }
      if (h.inRows) { if (h.i < viewRows) { selectRows(h.i, ext, add); drag = 'rows'; } return; }
      if (h.i < viewRows && h.c >= 0) { selectCell(h.i, h.c, ext, add); drag = 'cells'; }
    });
    scroll.addEventListener('pointerup', () => { drag = null; resize = null; });
    scroll.addEventListener('dblclick', e => {
      const h = hit(e);
      if (h.edge >= 0) { widths[h.edge] = Math.min(600, Math.round(widths[h.edge] * 1.6)); layoutCols(); rebuild(); return; }
      if (h.inHead && !h.inRows && s.header && h.c >= 0 && !h.funnel) { startEdit(null, 'edit', {r: 0, c: h.c}); return; }
      if (!h.inHead && !h.inRows && h.i >= 0) startEdit(null, 'edit');
    });
    scroll.addEventListener('keydown', e => {
      if (!wb) return;
      const mod = e.ctrlKey || e.metaKey, page = Math.max(1, Math.floor((scroll.clientHeight - HEAD_H) / ROW_H) - 1);
      const mv = {ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1], PageDown: [page, 0], PageUp: [-page, 0]}[e.key];
      if (mv) {
        e.preventDefault(); let {r, c} = active;
        if (mod && e.key.startsWith('Arrow')) { if (mv[0]) r = mv[0] > 0 ? Math.max(0, vis.length - 1) : 0; if (mv[1]) c = mv[1] > 0 ? Math.max(0, ncol - 1) : 0; }
        else { r += mv[0]; c += mv[1]; }
        return selectCell(r, c, e.shiftKey);
      }
      if (e.key === 'Enter') { e.preventDefault(); return selectCell(active.r + (e.shiftKey ? -1 : 1), active.c); }
      if (e.key === 'Tab') { e.preventDefault(); return selectCell(active.r, active.c + (e.shiftKey ? -1 : 1)); }
      if (e.key === 'F2') { e.preventDefault(); return startEdit(null, 'edit'); }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); return clearSelection(); }
      if (e.key === 'Home') { e.preventDefault(); return selectCell(mod ? 0 : active.r, 0, e.shiftKey); }
      if (e.key === 'End') { e.preventDefault(); return selectCell(mod ? Math.max(0, vis.length - 1) : active.r, Math.max(0, ncol - 1), e.shiftKey); }
      if (mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'a') { e.preventDefault(); return selectAll(); }
        if (k === 'c') { e.preventDefault(); return doCopy(e.shiftKey ? 'lines' : 'tsv'); }
        if (k === 'x') { e.preventDefault(); if (doCopy('tsv')) clearSelection(); return; }
        if (k === 'z') { e.preventDefault(); return e.shiftKey ? undoRedo(redoStack, undoStack, 'redo') : undoRedo(undoStack, redoStack, 'undo'); }
        if (k === 'y') { e.preventDefault(); return undoRedo(redoStack, undoStack, 'redo'); }
        if (k === 'f') { e.preventDefault(); qEl.focus(); return; }
        if (e.key === ' ') { e.preventDefault(); return selectCols(active.c); }
        return;
      }
      if (e.key === ' ' && e.shiftKey) { e.preventDefault(); return selectRows(active.r); }
      if (e.key.length === 1 && !e.altKey) { e.preventDefault(); startEdit(e.key, 'enter'); }
    });
    new ResizeObserver(render).observe(scroll);

    async function openFile(f, handle = null) {
      if (!f) return;
      if (s.dirty && wb && !(await confirmBox('Discard changes?', `${s.name} has unsaved changes.`, 'Discard'))) return;
      if (f.size > 200 * 1048576) { toast('File is over 200 MB', 'err'); return; }
      s.sheet = ''; s.dirty = false; await loadBytes(new Uint8Array(await f.arrayBuffer()), f.name, handle);
    }
    async function openDialog() {
      if (window.showOpenFilePicker && !window.claude) {
        try { const [h] = await window.showOpenFilePicker({types: [{description: 'Spreadsheets', accept: {'application/vnd.ms-excel': ['.xlsx', '.xlsm', '.xls', '.ods', '.csv', '.tsv', '.txt']}}]}); return openFile(await h.getFile(), h); }
        catch (e) { if (e?.name === 'AbortError') return; }
      }
      const [f] = await pickFiles({accept: '.xlsx,.xlsm,.xlsb,.xls,.ods,.csv,.tsv,.txt'}); openFile(f);
    }
    async function sheetOp(kind, name) {
      if (!wb) return; const X = window.XLSX;
      if (kind === 'add') { let i = wb.SheetNames.length + 1; while (wb.SheetNames.includes('Sheet' + i)) i++; const sh = X.utils.aoa_to_sheet([[]], {dense: true}); sh['!data'] = sh['!data'] || []; X.utils.book_append_sheet(wb, sh, 'Sheet' + i); markDirty(); openSheet('Sheet' + i); return; }
      const nn = await modal({title: `Sheet “${name}”`, html: `<label class="field"><span>Name</span><input class="inp" value="${esc(name)}" maxlength="31"></label>`,
        actions: [{label: 'Delete sheet', value: '\u0000del'}, {label: 'Cancel', value: null}, {label: 'Rename', primary: true, value: c => $('input', c.box).value.trim()}]});
      if (nn === '\u0000del') {
        if (wb.SheetNames.length < 2) { toast('A workbook needs at least one sheet'); return; }
        if (!(await confirmBox('Delete sheet?', `“${name}” and everything on it will be removed.`, 'Delete'))) return;
        const i = wb.SheetNames.indexOf(name); wb.SheetNames.splice(i, 1); delete wb.Sheets[name]; markDirty(); undoStack = undoStack.filter(u => u.sheet !== name); openSheet(wb.SheetNames[Math.max(0, i - 1)]); return;
      }
      if (!nn || nn === name) return;
      if (/[\\/?*[\]:]/.test(nn) || wb.SheetNames.includes(nn)) { toast('That sheet name is not allowed or already used', 'err'); return; }
      const i = wb.SheetNames.indexOf(name); wb.SheetNames[i] = nn; wb.Sheets[nn] = wb.Sheets[name]; delete wb.Sheets[name];
      for (const u of undoStack) if (u.sheet === name) u.sheet = nn;
      if (s.sheet === name) s.sheet = nn; markDirty(); renderSheets(); info();
    }
    const actions = {
      new: newBook, open: openDialog, save: () => save(), saveasxlsx: () => save('xlsx'), saveascsv: () => save('csv'), saveasods: () => save('ods'),
      undo: () => wb && undoRedo(undoStack, redoStack, 'undo'), redo: () => wb && undoRedo(redoStack, undoStack, 'redo'),
      clearf: () => { qEl.value = ''; filters = {}; sortState = null; if (wb) { rebuild(); selectCell(0, active.c); } },
      copycell: () => copyText(valEl.value, 'Cell copied'),
      addSheet: () => sheetOp('add'),
      zin: () => { s.fs = Math.min(20, s.fs + 1); setFs(); if (wb) { measure(); rebuild(); } persist(); },
      zout: () => { s.fs = Math.max(10, s.fs - 1); setFs(); if (wb) { measure(); rebuild(); } persist(); },
      ...Object.fromEntries(Object.entries(R).map(([k, f]) => [k, () => wb && f()])),
    };
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-a]'); if (b && actions[b.dataset.a]) { actions[b.dataset.a](); return; }
      const c = e.target.closest('[data-c]'); if (c) { doCopy(c.dataset.c); return; }
      const sh = e.target.closest('[data-sheet]'); if (sh && sh.dataset.sheet !== s.sheet) { if (editing) commitEdit(null); openSheet(sh.dataset.sheet); scroll.focus(); }
    });
    sheetsEl.addEventListener('dblclick', e => { const sh = e.target.closest('[data-sheet]'); if (sh) sheetOp('edit', sh.dataset.sheet); });
    qEl.addEventListener('input', debounce(() => { if (wb) { rebuild(); selectCell(0, active.c); } }, 150));
    qEl.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); scroll.focus(); } if (e.key === 'Escape') { qEl.value = ''; if (wb) rebuild(); scroll.focus(); } });
    const hb = $('[data-o=header]', el); hb.checked = s.header;
    hb.onchange = () => { s.header = hb.checked; persist(); if (wb) { filters = {}; sortState = null; setupHeader(); measure(); rebuild(); selectCell(0, 0); } };
    wrap.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); wrap.classList.add('dropping'); } });
    wrap.addEventListener('dragleave', e => { if (!wrap.contains(e.relatedTarget)) wrap.classList.remove('dropping'); });
    wrap.addEventListener('drop', e => { wrap.classList.remove('dropping'); const f = e.dataTransfer?.files?.[0]; if (f) { e.preventDefault(); openFile(f); } });
    setFs();
    if (s.bytes) {
      const wasDirty = s.dirty;
      loadBytes(s.bytes instanceof Uint8Array ? s.bytes : new Uint8Array(s.bytes), s.name, s.handle).then(() => { if (wasDirty) { s.dirty = true; title(); info(); } }).catch(e => toast(e.message, 'err'));
    }

    let snapVer = -1, snapBytes = null;
    return {
      serialize: () => {
        if (wb && s.dirty && snapVer !== editVer) { // keep unsaved edits across restarts (small/medium workbooks)
          try { if (rows.length * Math.max(1, ncol) < 2e6) { snapBytes = window.XLSX.write(wb, {type: 'array', bookType: 'xlsx', cellDates: true}); snapVer = editVer; } } catch {}
        }
        const bytes = s.dirty && snapBytes ? snapBytes : s.bytes;
        return {name: s.name, bytes, sheet: s.sheet, header: s.header, fs: s.fs, handle: s.handle, dirty: s.dirty && !!snapBytes};
      },
      onShow: render, focus: () => (wb ? scroll.focus() : null),
      zoom: d => d > 0 ? actions.zin() : d < 0 ? actions.zout() : (s.fs = 13, setFs(), wb && (measure(), rebuild())),
      open: openDialog, save: () => save(),
      isDirty: () => s.dirty,
      commands: () => [['New workbook', newBook], ['Open spreadsheet', openDialog, MOD + '+O'], ['Save', () => save(), MOD + '+S'], ['Save as .xlsx', () => save('xlsx')], ['Save as .csv', () => save('csv')],
        ['Copy selection', () => doCopy('tsv'), MOD + '+C'], ['Copy values, one per line', () => doCopy('lines')], ["Copy as 'value', list", () => doCopy('quoted')], ['Copy unique values', () => doCopy('unique')], ['Copy as JSON', () => doCopy('json')],
        ['Filter active column', () => wb && active.c < ncol && openFilter(active.c)], ['Clear all filters', actions.clearf], ['Insert row above', actions.rowAbove], ['Delete selected rows', actions.delRows], ['Insert column left', actions.colLeft], ['Delete selected columns', actions.delCols],
        ['Undo', actions.undo, MOD + '+Z'], ['Redo', actions.redo, MOD + '+Y'], ['Add sheet', actions.addSheet],
        ...(wb ? wb.SheetNames.map(n => ['Sheet: ' + n, () => openSheet(n)]) : [])],
    };
  },
};
