import {diffArrays} from 'diff';
import {EditorView} from '@codemirror/view';
import {$, $$, esc, fmtNum, debounce, toast, copyText, saveOut, pickFiles, makeEditor, seg, wireZoom, clampFs, applyLineMarks, MOD} from './core.js';
import {makeKey, splitItems, SPLITTERS} from './lists.js';

const SAMPLE_A = ['TRK-100231', 'TRK-100232', 'TRK-100233', 'TRK-100234', 'TRK-100235', 'TRK-100236', 'TRK-100233', 'TRK-100240'].join('\n');
const SAMPLE_B = ['TRK-100231', 'TRK-100232', 'TRK-100234', 'TRK-100236', 'TRK-100237', 'TRK-100238', 'trk-100240 ', 'TRK-100241', 'TRK-100242'].join('\n');

export const compareTool = {
  id: 'cmp', name: 'Compare', title: 'Compare lists & text', color: '#ff5d8f', glyph: 'A≠B',
  desc: 'Paste two lists (or two versions of code). See what is only on the left, only on the right, in both, and what repeats.',
  feats: ['Only in A / only in B', 'Duplicates', 'Line diff', 'Copy results'],
  create(el, st, ctx) {
    const s = {mode: st.mode || 'list', a: st.a ?? SAMPLE_A, b: st.b ?? SAMPLE_B, trim: st.trim ?? true, icase: !!st.icase, ignoreEmpty: st.ignoreEmpty ?? true, split: st.split || 'lines', tab: st.tab || 'onlyB', fs: st.fs || 13, wrap: !!st.wrap};
    el.innerHTML = `
<div class="toolbar">
  <div class="seg" data-g="mode"><button data-v="list" title="Compare as sets of values (order does not matter)">List compare</button><button data-v="text" title="Line-by-line diff (order matters)">Text diff</button></div>
  <span class="sep"></span>
  <label class="chk"><input type="checkbox" data-o="trim"> Ignore spaces at ends</label>
  <label class="chk"><input type="checkbox" data-o="icase"> Ignore case</label>
  <label class="chk" data-lm><input type="checkbox" data-o="ignoreEmpty"> Skip empty</label>
  <span class="seg-l" data-lm>Split by</span><select class="sel" data-lm data-o="split">${Object.entries(SPLITTERS).map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`).join('')}</select>
  <span class="grow"></span>
  <button class="btn" data-a="swap" title="Swap A and B">A ⇄ B</button>
  <button class="btn icon" data-a="wrap" title="Wrap long lines"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 4h12M2 8h9.5a2.5 2.5 0 0 1 0 5H8m0 0 2-2m-2 2 2 2M2 12h3"/></svg></button>
  <div class="zoom"><button data-a="zout">−</button><span></span><button data-a="zin">+</button></div>
</div>
<div class="cmp-sum"></div>
<div class="panes3">
  <div class="pane"><div class="pane-h"><span class="lbl">A · left</span><span class="cnt" data-c="a"></span><span class="grow"></span><button class="mini" data-a="openA">Open</button><button class="mini" data-a="clearA">Clear</button></div><div class="cm-host" data-h="a"></div></div>
  <div class="vr"></div>
  <div class="pane"><div class="pane-h"><span class="lbl">B · right</span><span class="cnt" data-c="b"></span><span class="grow"></span><button class="mini" data-a="openB">Open</button><button class="mini" data-a="clearB">Clear</button></div><div class="cm-host" data-h="b"></div></div>
  <div class="vr"></div>
  <div class="pane"><div class="pane-h"><span class="lbl" data-rt>Result</span><span class="grow"></span><button class="mini" data-a="copy" title="Copy values, one per line">Copy</button><button class="mini" data-a="copyq" title="Copy as 'value', list (SQL IN)">Copy 'x',</button><button class="mini" data-a="save">Save</button></div><div class="cm-host" data-h="r"></div></div>
</div>
<div class="status"><span data-s="state"></span><span class="grow"></span><span>Click a result line to jump to it · red = only in A, green = only in B, orange edge = repeated</span></div>`;
    el.style.setProperty('--fs', s.fs + 'px');
    const sumEl = $('.cmp-sum', el), rtEl = $('[data-rt]', el), stEl = $('[data-s=state]', el);
    const persist = () => ctx.changed();
    let result = {values: [], refs: [], marks: []};
    const zoom = d => { s.fs = clampFs(s.fs + d); el.style.setProperty('--fs', s.fs + 'px'); showZ(); [A, B, R].forEach(x => x.measure()); persist(); };
    const A = makeEditor($('[data-h=a]', el), {doc: s.a, wrap: s.wrap, onZoom: zoom, onChange: () => { s.a = A.text; persist(); recompute(); }});
    const B = makeEditor($('[data-h=b]', el), {doc: s.b, wrap: s.wrap, onZoom: zoom, onChange: () => { s.b = B.text; persist(); recompute(); }});
    const R = makeEditor($('[data-h=r]', el), {doc: '', readOnly: true, wrap: s.wrap, onZoom: zoom});
    const showZ = wireZoom(el, () => s.fs, v => { s.fs = clampFs(v); el.style.setProperty('--fs', s.fs + 'px'); [A, B, R].forEach(x => x.measure()); persist(); });

    function groups(text) {
      const key = makeKey(s), items = splitItems(text, s.split), map = new Map(); let n = 0;
      for (let i = 0; i < items.length; i++) {
        const k = key(items[i]); if (!k && s.ignoreEmpty) continue; n++;
        const g = map.get(k); if (g) { g.count++; g.lines.push(i + 1); } else map.set(k, {key: k, text: s.trim ? items[i].trim() : items[i], count: 1, lines: [i + 1]});
      }
      return {map, n, items};
    }

    function computeList() {
      const ga = groups(s.a), gb = groups(s.b);
      const onlyA = [], onlyB = [], both = [], dups = [];
      for (const g of ga.map.values()) (gb.map.has(g.key) ? both : onlyA).push(g);
      for (const g of gb.map.values()) if (!ga.map.has(g.key)) onlyB.push(g);
      for (const g of ga.map.values()) if (g.count > 1) dups.push({...g, side: 'A'});
      for (const g of gb.map.values()) if (g.count > 1) dups.push({...g, side: 'B'});
      // line marks (only meaningful when items are lines)
      if (s.split === 'lines') {
        const mk = (text, mine, other, cls) => { const key = makeKey(s), out = []; text.split(/\r?\n/).forEach((l, i) => { const k = key(l); if (!k && s.ignoreEmpty) return; if (!other.has(k)) out.push([i + 1, cls]); else if (mine.get(k)?.count > 1) out.push([i + 1, 'cmp-dup']); }); return out; };
        applyLineMarks(A.view, mk(s.a, ga.map, gb.map, 'cmp-del'));
        applyLineMarks(B.view, mk(s.b, gb.map, ga.map, 'cmp-add'));
      } else { applyLineMarks(A.view, []); applyLineMarks(B.view, []); }
      const extraA = [...ga.map.values()].reduce((x, g) => x + g.count - 1, 0), extraB = [...gb.map.values()].reduce((x, g) => x + g.count - 1, 0);
      sumEl.innerHTML = `
        <button class="sideinfo" tabindex="-1"><b>${fmtNum(ga.n)}</b><span>A: ${fmtNum(ga.map.size)} unique</span></button>
        <button class="a ${s.tab === 'onlyA' ? 'on' : ''}" data-tab="onlyA"><b>${fmtNum(onlyA.length)}</b><span>only in A</span></button>
        <button class="b ${s.tab === 'onlyB' ? 'on' : ''}" data-tab="onlyB"><b>${fmtNum(onlyB.length)}</b><span>only in B</span></button>
        <button class="${s.tab === 'both' ? 'on' : ''}" data-tab="both"><b>${fmtNum(both.length)}</b><span>in both</span></button>
        <button class="d ${s.tab === 'dups' ? 'on' : ''}" data-tab="dups"><b>${fmtNum(dups.length)}</b><span>repeated (A ${fmtNum(extraA)} · B ${fmtNum(extraB)} extra)</span></button>
        <button class="sideinfo" tabindex="-1"><b>${fmtNum(gb.n)}</b><span>B: ${fmtNum(gb.map.size)} unique</span></button>`;
      $('[data-c=a]', el).textContent = `${fmtNum(ga.n)} items`; $('[data-c=b]', el).textContent = `${fmtNum(gb.n)} items`;
      const pick = {onlyA: [onlyA, 'Only in A', 'a'], onlyB: [onlyB, 'Only in B', 'b'], both: [both, 'In both', 'a'], dups: [dups, 'Repeated values', null]}[s.tab] || [onlyB, 'Only in B', 'b'];
      const [list, title, side] = pick;
      rtEl.textContent = `${title} · ${fmtNum(list.length)}`;
      const values = list.map(g => g.text), refs = list.map(g => ({side: g.side ? g.side.toLowerCase() : side, line: g.lines[g.side ? 1 : 0] ?? g.lines[0]}));
      const shown = s.tab === 'dups' ? list.map(g => `${g.side} ×${g.count}   ${g.text}`) : values;
      R.setText(shown.join('\n'));
      if (s.tab === 'dups') applyLineMarks(R.view, []);
      result = {values, refs};
      stEl.innerHTML = onlyA.length || onlyB.length ? `<span class="warn"><span class="dot"></span>${fmtNum(onlyA.length + onlyB.length)} differences</span>` : `<span class="ok"><span class="dot"></span>Same values on both sides</span>`;
    }

    function computeText() {
      const key = makeKey(s), la = s.a.split(/\r?\n/), lb = s.b.split(/\r?\n/);
      const parts = diffArrays(la, lb, {comparator: (x, y) => key(x) === key(y), timeout: 5000});
      if (!parts) { R.setText(''); stEl.innerHTML = '<span class="err">Too many differences to diff line-by-line — try List compare</span>'; return; }
      const rows = [], rmarks = [], ma = [], mb = []; let ia = 0, ib = 0, del = 0, add = 0, same = 0;
      const push = (text, cls, side, line) => { rows.push({text, side, line}); if (cls) rmarks.push([rows.length, cls]); };
      parts.forEach((p, pi) => {
        const n = p.count ?? p.value.length;
        if (p.removed) { for (let k = 0; k < n; k++) { ma.push([ia + 1, 'cmp-del']); push('- ' + la[ia], 'cmp-del', 'a', ia + 1); ia++; } del += n; }
        else if (p.added) { for (let k = 0; k < n; k++) { mb.push([ib + 1, 'cmp-add']); push('+ ' + lb[ib], 'cmp-add', 'b', ib + 1); ib++; } add += n; }
        else {
          same += n; const C = 3, first = pi === 0, last = pi === parts.length - 1;
          const head = first ? 0 : Math.min(C, n), tail = last ? 0 : Math.min(C, n - head);
          for (let k = 0; k < head; k++) push('  ' + la[ia + k], 'cmp-ctx', 'a', ia + k + 1);
          const skip = n - head - tail;
          if (skip > 0) push(`@@ ${fmtNum(skip)} unchanged line${skip > 1 ? 's' : ''} @@`, 'cmp-hunk', 'a', ia + head + 1);
          for (let k = n - tail; k < n; k++) push('  ' + la[ia + k], 'cmp-ctx', 'a', ia + k + 1);
          ia += n; ib += n;
        }
      });
      applyLineMarks(A.view, ma); applyLineMarks(B.view, mb);
      const total = del + add;
      R.setText(total ? rows.map(r => r.text).join('\n') : '');
      if (total) applyLineMarks(R.view, rmarks);
      result = {values: rows.filter(r => /^[-+] /.test(r.text)).map(r => r.text), refs: rows.map(r => ({side: r.side, line: r.line}))};
      sumEl.innerHTML = `<button class="sideinfo" tabindex="-1"><b>${fmtNum(la.length)}</b><span>lines in A</span></button>
        <button class="a sideinfo" tabindex="-1"><b>−${fmtNum(del)}</b><span>removed (only in A)</span></button>
        <button class="b sideinfo" tabindex="-1"><b>+${fmtNum(add)}</b><span>added (only in B)</span></button>
        <button class="sideinfo" tabindex="-1"><b>${fmtNum(same)}</b><span>unchanged</span></button>
        <button class="sideinfo" tabindex="-1"><b>${fmtNum(lb.length)}</b><span>lines in B</span></button>`;
      rtEl.textContent = 'Line diff';
      $('[data-c=a]', el).textContent = `${fmtNum(la.length)} lines`; $('[data-c=b]', el).textContent = `${fmtNum(lb.length)} lines`;
      stEl.innerHTML = total ? `<span class="warn"><span class="dot"></span>${fmtNum(total)} changed lines</span>` : `<span class="ok"><span class="dot"></span>No differences</span>`;
    }
    const compute = () => { const t0 = performance.now(); try { s.mode === 'text' ? computeText() : computeList(); } catch (e) { stEl.innerHTML = `<span class="err">${esc(e.message)}</span>`; } const ms = performance.now() - t0; if (ms > 60) stEl.insertAdjacentText('beforeend', `  ·  ${ms.toFixed(0)} ms`); };
    const recompute = debounce(compute, 250);

    // click a result line → jump to it in A or B
    R.view.contentDOM.addEventListener('mouseup', e => {
      const pos = R.view.posAtCoords({x: e.clientX, y: e.clientY}); if (pos == null) return;
      const ref = result.refs[R.view.state.doc.lineAt(pos).number - 1]; if (!ref?.line) return;
      const T = ref.side === 'b' ? B : A; const doc = T.view.state.doc;
      if (s.mode === 'list' && s.split !== 'lines') return;
      if (ref.line > doc.lines) return;
      const ln = doc.line(ref.line);
      T.view.dispatch({selection: {anchor: ln.from, head: ln.to}, effects: EditorView.scrollIntoView(ln.from, {y: 'center'})});
    });
    const quote = v => v.map((x, i) => `'${x.replace(/^[-+] /, '').replace(/'/g, "''")}'${i < v.length - 1 ? ',' : ''}`).join('\n');
    const actions = {
      swap: () => { const a = s.a, b = s.b; A.setText(b); B.setText(a); },
      wrap: () => { s.wrap = !s.wrap; [A, B, R].forEach(x => x.setWrap(s.wrap)); $('[data-a=wrap]', el).classList.toggle('on', s.wrap); persist(); },
      clearA: () => { A.setText(''); A.focus(); }, clearB: () => { B.setText(''); B.focus(); },
      openA: async () => { const [f] = await pickFiles(); if (f) A.setText(await f.text()); },
      openB: async () => { const [f] = await pickFiles(); if (f) B.setText(await f.text()); },
      copy: () => result.values.length ? copyText(result.values.join('\n'), `Copied ${fmtNum(result.values.length)} lines`) : toast('Nothing to copy'),
      copyq: () => result.values.length ? copyText(quote(result.values), `Copied ${fmtNum(result.values.length)} quoted values`) : toast('Nothing to copy'),
      save: () => saveOut((s.mode === 'text' ? 'diff' : s.tab) + '.txt', s.mode === 'text' ? R.text : result.values.join('\n')),
    };
    el.addEventListener('click', e => {
      const t = e.target.closest('[data-tab]'); if (t) { s.tab = t.dataset.tab; persist(); compute(); return; }
      const b = e.target.closest('[data-a]'); if (b && actions[b.dataset.a]) actions[b.dataset.a]();
    });
    const setLm = () => $$('[data-lm]', el).forEach(x => x.hidden = s.mode !== 'list');
    seg(el, 'mode', s.mode, v => { s.mode = v; setLm(); persist(); compute(); });
    for (const k of ['trim', 'icase', 'ignoreEmpty']) { const c = $(`[data-o=${k}]`, el); c.checked = s[k]; c.onchange = () => { s[k] = c.checked; persist(); compute(); }; }
    const sp = $('[data-o=split]', el); sp.value = s.split; sp.onchange = () => { s.split = sp.value; persist(); compute(); };
    $('[data-a=wrap]', el).classList.toggle('on', s.wrap);
    setLm(); compute();
    return {
      serialize: () => ({mode: s.mode, a: s.a.length < 15e6 ? s.a : '', b: s.b.length < 15e6 ? s.b : '', trim: s.trim, icase: s.icase, ignoreEmpty: s.ignoreEmpty, split: s.split, tab: s.tab, fs: s.fs, wrap: s.wrap}),
      onShow: () => [A, B, R].forEach(x => x.measure()), focus: () => A.focus(),
      zoom: d => d === 0 ? (s.fs = 13, zoom(0)) : zoom(d),
      save: () => actions.save(), open: () => actions.openA(),
      commands: () => [['Show only in A', () => { s.tab = 'onlyA'; compute(); }], ['Show only in B', () => { s.tab = 'onlyB'; compute(); }], ['Show values in both', () => { s.tab = 'both'; compute(); }], ['Show repeated values', () => { s.tab = 'dups'; compute(); }], ['Swap A and B', actions.swap], ['Copy result', actions.copy]],
    };
  },
};
