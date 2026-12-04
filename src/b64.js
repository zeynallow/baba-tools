import * as pdfjsLib from 'pdfjs-dist/build/pdf.js';
import {$, esc, fmtBytes, fmtNum, debounce, toast, copyText, saveOut, pickFiles, makeEditor, makeSplit, seg, wireZoom, clampFs, MOD} from './core.js';

const te = new TextEncoder();
try { pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.min.js'; } catch {}

// ---- PDF viewer (pdf.js, lazy page rendering)
function pdfViewer(root) {
  root.innerHTML = `<div class="pdfv-bar"><span class="pg" data-pg></span><span class="sep"></span>
    <button class="btn icon" data-z="-1" title="Zoom out">−</button><span class="pg" data-zv></span><button class="btn icon" data-z="1" title="Zoom in">+</button>
    <button class="btn" data-z="fit">Fit width</button><span class="grow"></span>
    <button class="btn" data-pa="copyb64">Copy Base64</button><button class="btn primary" data-pa="save">Save .pdf</button></div>
    <div class="pdfv-pages"><div class="pdfv-msg">Paste Base64 of a PDF on the left, or open a PDF file.</div></div>`;
  const pages = root.querySelector('.pdfv-pages'), pgEl = root.querySelector('[data-pg]'), zvEl = root.querySelector('[data-zv]');
  let doc = null, sizes = [], scale = 0, io = null, token = 0, fit = true;
  const api = {bytes: null, onAction: null};
  const dpr = () => Math.min(3, window.devicePixelRatio || 1);
  async function renderPage(i, box) {
    const my = token; const page = await doc.getPage(i); if (my !== token) return;
    const vp = page.getViewport({scale: scale * dpr()});
    const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    await page.render({canvasContext: c.getContext('2d'), viewport: vp}).promise; if (my !== token) return;
    box.querySelector('canvas')?.remove(); box.prepend(c);
  }
  function layout() {
    token++; io?.disconnect(); pages.innerHTML = '';
    if (fit && sizes.length) scale = Math.max(.2, (pages.clientWidth - 40) / sizes[0].w);
    zvEl.textContent = Math.round(scale * 100) + '%';
    io = new IntersectionObserver(ents => { for (const e of ents) if (e.isIntersecting && !e.target.dataset.done) { e.target.dataset.done = 1; renderPage(+e.target.dataset.i, e.target).catch(() => {}); } }, {root: pages, rootMargin: '600px 0px'});
    sizes.forEach((sz, k) => { const b = document.createElement('div'); b.className = 'pdfv-page'; b.dataset.i = k + 1; b.style.width = Math.round(sz.w * scale) + 'px'; b.style.height = Math.round(sz.h * scale) + 'px'; b.innerHTML = `<span class="pn">${k + 1} / ${sizes.length}</span>`; pages.append(b); io.observe(b); });
  }
  root.addEventListener('click', e => {
    const z = e.target.closest('[data-z]'); if (z && doc) { if (z.dataset.z === 'fit') fit = true; else { fit = false; scale = Math.min(5, Math.max(.2, scale * (z.dataset.z === '1' ? 1.2 : 1 / 1.2))); } layout(); }
    const a = e.target.closest('[data-pa]'); if (a) api.onAction?.(a.dataset.pa);
  });
  pages.addEventListener('scroll', () => { if (!sizes.length) return; const kids = pages.children; let cur = 1; for (const k of kids) { if (k.offsetTop + k.offsetHeight / 2 > pages.scrollTop) { cur = +k.dataset.i; break; } } pgEl.textContent = `Page ${cur} of ${sizes.length}`; }, {passive: true});
  new ResizeObserver(() => { if (fit && doc && pages.clientWidth) layout(); }).observe(pages);
  api.load = async bytes => {
    api.bytes = bytes; token++;
    pages.innerHTML = '<div class="pdfv-msg">Opening PDF…</div>';
    try {
      doc?.destroy?.();
      doc = await pdfjsLib.getDocument({data: bytes.slice(), isEvalSupported: false}).promise;
      sizes = [];
      for (let i = 1; i <= doc.numPages; i++) { const p = await doc.getPage(i); const v = p.getViewport({scale: 1}); sizes.push({w: v.width, h: v.height}); }
      fit = true; pgEl.textContent = `Page 1 of ${doc.numPages}`; layout();
      return {pages: doc.numPages};
    } catch (e) {
      doc = null; sizes = [];
      pages.innerHTML = `<div class="pdfv-msg">${esc(/password/i.test(e.message) ? 'This PDF is password-protected.' : 'Could not open this PDF: ' + e.message)}</div>`;
      throw e;
    }
  };
  api.clear = msg => { token++; doc = null; sizes = []; api.bytes = null; pgEl.textContent = ''; zvEl.textContent = ''; pages.innerHTML = `<div class="pdfv-msg">${esc(msg || 'Paste Base64 of a PDF on the left, or open a PDF file.')}</div>`; };
  return api;
}
function bytesToB64(bytes) {
  let bin = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}
function b64ToBytes(s) {
  let t = s.replace(/^data:[^,]*,/, '').replace(/[\s\r\n]+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (/[^A-Za-z0-9+/=]/.test(t)) { const bad = t.match(/[^A-Za-z0-9+/=]/)[0]; throw new Error(`Invalid Base64 character "${bad}"`); }
  t = t.replace(/=+$/, ''); while (t.length % 4) t += '=';
  const bin = atob(t); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const toUrlSafe = s => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const wrap76 = s => s.replace(/(.{76})/g, '$1\n').trim();
function sniff(b) {
  const h = [...b.subarray(0, 12)].map(x => x.toString(16).padStart(2, '0')).join('');
  const asc = String.fromCharCode(...b.subarray(0, 12));
  if (h.startsWith('89504e47')) return {mime: 'image/png', ext: 'png'};
  if (h.startsWith('ffd8ff')) return {mime: 'image/jpeg', ext: 'jpg'};
  if (asc.startsWith('GIF8')) return {mime: 'image/gif', ext: 'gif'};
  if (asc.startsWith('RIFF') && asc.slice(8, 12) === 'WEBP') return {mime: 'image/webp', ext: 'webp'};
  if (asc.startsWith('%PDF')) return {mime: 'application/pdf', ext: 'pdf'};
  if (h.startsWith('504b0304')) return {mime: 'application/zip', ext: 'zip'};
  if (h.startsWith('1f8b')) return {mime: 'application/gzip', ext: 'gz'};
  if (h.startsWith('0061736d')) return {mime: 'application/wasm', ext: 'wasm'};
  if (/^\s*<svg|^\s*<\?xml/.test(new TextDecoder().decode(b.subarray(0, 100)))) return {mime: 'image/svg+xml', ext: 'svg'};
  return {mime: 'application/octet-stream', ext: 'bin'};
}
function hexdump(b, max = 4096) {
  const lines = [];
  for (let i = 0; i < Math.min(b.length, max); i += 16) {
    const row = b.subarray(i, i + 16);
    lines.push(i.toString(16).padStart(8, '0') + '  ' + [...row].map(x => x.toString(16).padStart(2, '0')).join(' ').padEnd(48) + '  ' + [...row].map(x => x >= 32 && x < 127 ? String.fromCharCode(x) : '.').join(''));
  }
  if (b.length > max) lines.push(`… ${fmtNum(b.length - max)} more bytes`);
  return lines.join('\n');
}
const tdFatal = new TextDecoder('utf-8', {fatal: true});
function b64urlJson(part) { const b = b64ToBytes(part); return JSON.parse(new TextDecoder().decode(b)); }

export const b64Tool = {
  id: 'b64', name: 'Base64', title: 'Base64 · PDF · URL · JWT', color: '#a66bff', glyph: '64',
  desc: 'Encode and decode Base64 (text or files), view Base64 as a PDF, URL encoding, hex and JWT tokens.',
  feats: ['UTF-8 safe', 'Base64 → PDF viewer', 'Files & images', 'JWT decode'],
  create(el, st, ctx) {
    const s = {kind: st.kind || 'b64', dir: st.dir || 'enc', urlsafe: !!st.urlsafe, wrap: !!st.wrap, datauri: !!st.datauri, input: st.input ?? 'Salam, dünya! Şəhər — ə ö ü ğ ı ç ş', fs: st.fs || 13, split: st.split || '50%'};
    el.innerHTML = `
<div class="toolbar">
  <div class="seg" data-g="kind"><button data-v="b64">Base64</button><button data-v="url">URL</button><button data-v="hex">Hex</button><button data-v="jwt">JWT</button><button data-v="pdf" title="Base64 ⇄ PDF with a viewer">PDF</button></div>
  <div class="seg" data-g="dir"><button data-v="enc">Encode</button><button data-v="dec">Decode</button></div>
  <button class="btn icon" data-a="swap" title="Swap: output becomes input and direction flips">⇄</button>
  <span class="sep"></span>
  <label class="chk" data-k="b64"><input type="checkbox" data-o="urlsafe"> URL-safe</label>
  <label class="chk" data-k="b64"><input type="checkbox" data-o="wrap"> Wrap 76</label>
  <label class="chk" data-k="b64"><input type="checkbox" data-o="datauri"> Data URI (files)</label>
  <span class="grow"></span>
  <button class="btn" data-a="file" title="Encode a file to Base64">Encode a file…</button>
  <button class="btn" data-a="pdffile" data-k="pdf" title="Open a PDF: view it and get its Base64">Open PDF…</button>
  <div class="zoom"><button data-a="zout">−</button><span></span><button data-a="zin">+</button></div>
</div>
<div class="panes" style="--split:${s.split}">
  <div class="pane"><div class="pane-h"><span class="lbl" data-s="inl">Input</span><span class="grow"></span><button class="mini" data-a="clear">Clear</button></div><div class="cm-host" data-h="in"></div></div>
  <div class="split"></div>
  <div class="pane"><div class="pane-h"><span class="lbl" data-s="outl">Output</span><span class="grow"></span><button class="mini" data-a="copy">Copy</button><button class="mini" data-a="dl">Save</button></div>
    <div class="cm-host" data-h="out"></div><div class="bin" hidden></div><div class="jwt" hidden></div><div class="pdfv" hidden></div></div>
</div>
<div class="status"><span data-s="state"></span><span class="grow"></span><span data-s="info"></span></div>`;
    el.style.setProperty('--fs', s.fs + 'px');
    const pdfEl = $('.pdfv', el), pdf = pdfViewer(pdfEl);
    const panes = $('.panes', el), binEl = $('.bin', el), jwtEl = $('.jwt', el), outHost = $('[data-h=out]', el), stS = $('[data-s=state]', el), stI = $('[data-s=info]', el);
    const persist = () => ctx.changed();
    let fileBytes = null, fileName = '', outBytes = null, outMime = null;
    const zoom = d => { s.fs = clampFs(s.fs + d); el.style.setProperty('--fs', s.fs + 'px'); showZ(); inp.measure(); out.measure(); persist(); };
    const inp = makeEditor($('[data-h=in]', el), {doc: s.input, wrap: true, onZoom: zoom, onChange: () => { s.input = inp.text; fileBytes = null; if (!inp.text.startsWith('[file]') && inp.text !== pdfFileB64) { pdfFileB64 = null; pdfFileName = ''; } persist(); conv(); }});
    const out = makeEditor(outHost, {doc: '', wrap: true, readOnly: true, onZoom: zoom});
    const showZ = wireZoom(el, () => s.fs, v => { s.fs = clampFs(v); el.style.setProperty('--fs', s.fs + 'px'); inp.measure(); out.measure(); persist(); });
    makeSplit(panes, $('.split', el), v => { s.split = v; persist(); });

    const show = which => { outHost.hidden = which !== 'text'; binEl.hidden = which !== 'bin'; jwtEl.hidden = which !== 'jwt'; pdfEl.hidden = which !== 'pdf'; $('.pane:last-child .pane-h', el).hidden = which === 'pdf'; if (which === 'text') out.measure(); };
    const ok = (msg, info = '') => { stS.className = 'ok'; stS.innerHTML = '<span class="dot"></span>' + esc(msg); stI.textContent = info; };
    const bad = msg => { stS.className = 'err'; stS.innerHTML = '<span class="dot"></span>' + esc(msg); stI.textContent = ''; };
    const setOut = text => { show('text'); outBytes = null; out.setText(text); };

    function conv() {
      const src = inp.text; outBytes = null;
      $$k();
      if (s.kind === 'jwt') return jwt(src);
      if (s.kind === 'pdf') return pdfFromInput(src);
      if (!src && !fileBytes) { setOut(''); stS.className = ''; stS.textContent = s.dir === 'enc' ? 'Type or paste text, or encode a file' : 'Paste encoded text'; stI.textContent = ''; return; }
      try {
        if (s.kind === 'b64') {
          if (s.dir === 'enc') {
            const bytes = fileBytes || te.encode(src);
            let r = bytesToB64(bytes); if (s.urlsafe) r = toUrlSafe(r); if (s.wrap) r = wrap76(r);
            if (fileBytes && s.datauri) r = `data:${sniff(fileBytes).mime};base64,` + r;
            setOut(r); ok(fileBytes ? `Encoded file ${fileName}` : 'Encoded (UTF-8)', `${fmtBytes(bytes.length)} → ${fmtBytes(r.length)}`);
          } else {
            const bytes = b64ToBytes(src);
            let text = null; try { text = tdFatal.decode(bytes); } catch {}
            const ctrl = text && /[\x00-\x08\x0e-\x1f]/.test(text.slice(0, 4000));
            if (text !== null && !ctrl) { setOut(text); ok('Decoded as UTF-8 text', `${fmtBytes(src.length)} → ${fmtBytes(bytes.length)}`); }
            else binary(bytes);
          }
        } else if (s.kind === 'url') {
          if (s.dir === 'enc') { const r = encodeURIComponent(src); setOut(r); ok('URL-encoded', `${fmtNum(src.length)} → ${fmtNum(r.length)} chars`); }
          else { const r = decodeURIComponent(src.replace(/\+/g, ' ')); setOut(r); ok('URL-decoded'); if (/^[^?]*\?|&/.test(r) && r.includes('=')) queryTable(r); }
        } else if (s.kind === 'hex') {
          if (s.dir === 'enc') { const b = fileBytes || te.encode(src); const r = [...b].map(x => x.toString(16).padStart(2, '0')).join(' '); setOut(r); ok('Hex', fmtBytes(b.length)); }
          else {
            const clean = src.replace(/0x/gi, '').replace(/[^0-9a-f]/gi, '');
            if (clean.length % 2) throw new Error('Odd number of hex digits');
            const b = new Uint8Array(clean.length / 2); for (let i = 0; i < b.length; i++) b[i] = parseInt(clean.substr(i * 2, 2), 16);
            let text = null; try { text = tdFatal.decode(b); } catch {}
            if (text !== null) { setOut(text); ok('Decoded hex as UTF-8', fmtBytes(b.length)); } else binary(b);
          }
        }
      } catch (e) { bad(e.message || String(e)); }
    }
    let lastPdfSrc = null;
    async function pdfFromInput(src) {
      show('pdf');
      const t = src.trim();
      if (pdfFileB64 && t.startsWith('[file]')) return;
      if (!t) { lastPdfSrc = null; pdf.clear(); stS.className = ''; stS.textContent = 'Paste Base64 (or a data:application/pdf URI), or open a PDF file'; stI.textContent = ''; return; }
      if (t === lastPdfSrc) return; lastPdfSrc = t;
      let bytes; try { bytes = b64ToBytes(t); } catch (e) { pdf.clear('Not valid Base64'); bad(e.message); return; }
      if (sniff(bytes).ext !== 'pdf') { pdf.clear('This Base64 is not a PDF (detected ' + sniff(bytes).mime + ').'); bad('Not a PDF — detected ' + sniff(bytes).mime); return; }
      try { const r = await pdf.load(bytes); ok(`PDF · ${r.pages} page${r.pages > 1 ? 's' : ''}`, fmtBytes(bytes.length)); } catch (e) { bad(e.message); }
    }
    let pdfFileB64 = null;
    pdf.onAction = a => {
      if (!pdf.bytes) { toast('No PDF loaded'); return; }
      if (a === 'save') saveOut((pdfFileName || 'document').replace(/\.pdf$/i, '') + '.pdf', pdf.bytes);
      if (a === 'copyb64') copyText(pdfFileB64 || bytesToB64(pdf.bytes), 'Base64 copied');
    };
    let pdfFileName = '';
    async function openPdfFile(f) {
      const b = new Uint8Array(await f.arrayBuffer());
      s.kind = 'pdf'; setKind('pdf'); pdfFileName = f.name; pdfFileB64 = bytesToB64(b);
      const ins = pdfFileB64.length < 3e6 ? pdfFileB64 : `[file] ${f.name} — ${fmtBytes(f.size)} (Base64 is ${fmtBytes(pdfFileB64.length)}; use Copy Base64)`;
      lastPdfSrc = ins.trim();
      inp.view.dispatch({changes: {from: 0, to: inp.view.state.doc.length, insert: ins}});
      $$k(); show('pdf');
      try { const r = await pdf.load(b); ok(`PDF · ${f.name} · ${r.pages} page${r.pages > 1 ? 's' : ''}`, `${fmtBytes(b.length)} → Base64 ${fmtBytes(pdfFileB64.length)}`); } catch (e) { bad(e.message); }
    }
    function queryTable(r) {
      const q = r.includes('?') ? r.slice(r.indexOf('?') + 1) : r;
      const rows = q.split('&').map(p => { const i = p.indexOf('='); return i < 0 ? [p, ''] : [p.slice(0, i), p.slice(i + 1)]; });
      out.setText(r + '\n\n— query parameters —\n' + rows.map(([k, v]) => k + ' = ' + v).join('\n'));
    }
    function binary(bytes) {
      const t = sniff(bytes); outBytes = bytes; outMime = t;
      show('bin');
      const isImg = t.mime.startsWith('image/');
      const url = isImg ? URL.createObjectURL(new Blob([bytes], {type: t.mime})) : '';
      binEl.innerHTML = `<div class="meta"><span>Binary data</span><span>Type <b>${esc(t.mime)}</b></span><span>Size <b>${fmtBytes(bytes.length)}</b></span></div>
        <div class="row"><button class="btn primary" data-a="dl">Save as .${t.ext}</button><button class="btn" data-a="copyhex">Copy hex</button>${t.ext === 'pdf' ? '<button class="btn" data-a="viewpdf">View PDF</button>' : ''}</div>
        ${isImg ? `<img alt="Decoded image preview" src="${url}">` : ''}<pre>${esc(hexdump(bytes))}</pre>`;
      ok('Decoded binary — ' + t.mime, fmtBytes(bytes.length));
    }
    function jwt(src) {
      const tok = src.trim().replace(/^Bearer\s+/i, '');
      if (!tok) { show('jwt'); jwtEl.innerHTML = '<div style="color:var(--muted);padding:8px">Paste a JWT (header.payload.signature)</div>'; stS.className = ''; stS.textContent = 'Paste a token'; return; }
      try {
        const parts = tok.split('.'); if (parts.length < 2) throw new Error('A JWT has 3 parts separated by dots');
        const head = b64urlJson(parts[0]), pay = b64urlJson(parts[1]);
        const now = Date.now() / 1000;
        const claims = ['iat', 'nbf', 'exp'].filter(k => typeof pay[k] === 'number').map(k => `<span>${k}</span><span>${new Date(pay[k] * 1000).toLocaleString()}${k === 'exp' ? (pay.exp < now ? ' — <b style="color:var(--err)">expired</b>' : ` — valid for ${Math.round((pay.exp - now) / 60)} min`) : ''}</span>`).join('');
        show('jwt');
        jwtEl.innerHTML = `<section><h4>Header <span>alg ${esc(head.alg || '?')}</span></h4><pre>${esc(JSON.stringify(head, null, 2))}</pre></section>
          <section><h4>Payload</h4>${claims ? `<div class="claims">${claims}</div>` : ''}<pre>${esc(JSON.stringify(pay, null, 2))}</pre></section>
          <section><h4>Signature <span>not verified — decoding only</span></h4><pre>${esc(parts[2] || '(none)')}</pre></section>`;
        ok('JWT decoded', `${Object.keys(pay).length} claims`);
      } catch (e) { show('jwt'); jwtEl.innerHTML = ''; bad('Not a valid JWT: ' + e.message); }
    }
    function $$k() {
      el.querySelectorAll('[data-k=b64]').forEach(x => x.hidden = s.kind !== 'b64');
      el.querySelectorAll('[data-k=pdf]').forEach(x => x.hidden = s.kind !== 'pdf');
      $('[data-a=file]', el).hidden = s.kind === 'pdf' || s.kind === 'jwt';
      $('.seg[data-g=dir]', el).style.display = s.kind === 'jwt' || s.kind === 'pdf' ? 'none' : '';
      $('[data-s=inl]', el).textContent = s.kind === 'pdf' ? 'Base64 of a PDF' : s.kind === 'jwt' ? 'Token' : s.dir === 'enc' ? 'Plain text' : 'Encoded';
      $('[data-s=outl]', el).textContent = s.kind === 'jwt' ? 'Decoded' : s.dir === 'enc' ? 'Encoded' : 'Decoded';
    }
    const actions = {
      viewpdf: () => { s.kind = 'pdf'; setKind('pdf'); persist(); conv(); },
      pdffile: async () => { const [f] = await pickFiles({accept: '.pdf,application/pdf'}); if (f) openPdfFile(f); },
      swap: () => { if (s.kind === 'jwt' || outBytes) return; const o = out.text; s.dir = s.dir === 'enc' ? 'dec' : 'enc'; setDir(s.dir); inp.setText(o); },
      clear: () => { fileBytes = null; inp.setText(''); inp.focus(); },
      copy: () => { if (s.kind === 'jwt') copyText(jwtEl.innerText); else copyText(out.text); },
      copyhex: () => outBytes && copyText([...outBytes].map(x => x.toString(16).padStart(2, '0')).join(''), 'Hex copied'),
      dl: () => { if (outBytes) saveOut('decoded.' + outMime.ext, outBytes); else saveOut(s.dir === 'enc' ? 'encoded.txt' : 'decoded.txt', out.text); },
      file: async () => {
        const [f] = await pickFiles(); if (!f) return;
        if (f.size > 150 * 1048576) { toast('File is over 150 MB', 'err'); return; }
        const b = new Uint8Array(await f.arrayBuffer());
        s.kind = 'b64'; setKind('b64'); s.dir = 'enc'; setDir('enc');
        inp.view.dispatch({changes: {from: 0, to: inp.view.state.doc.length, insert: `[file] ${f.name} — ${fmtBytes(f.size)}\n(type here to switch back to text)`}});
        fileBytes = b; fileName = f.name; conv();
      },
    };
    el.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b && actions[b.dataset.a]) actions[b.dataset.a](); });
    const setKind = seg(el, 'kind', s.kind, v => { s.kind = v; persist(); conv(); });
    const setDir = seg(el, 'dir', s.dir, v => { s.dir = v; persist(); conv(); });
    for (const k of ['urlsafe', 'wrap', 'datauri']) { const c = $(`[data-o=${k}]`, el); c.checked = s[k]; c.onchange = () => { s[k] = c.checked; persist(); conv(); }; }
    // drag a file in
    el.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    el.addEventListener('drop', async e => { const f = e.dataTransfer?.files?.[0]; if (!f) return; e.preventDefault(); if (s.kind === 'pdf' || /\.pdf$/i.test(f.name)) { openPdfFile(f); return; } const b = new Uint8Array(await f.arrayBuffer()); s.kind = 'b64'; setKind('b64'); s.dir = 'enc'; setDir('enc'); inp.view.dispatch({changes: {from: 0, to: inp.view.state.doc.length, insert: `[file] ${f.name} — ${fmtBytes(f.size)}`}}); fileBytes = b; fileName = f.name; conv(); });
    conv();
    return {
      serialize: () => ({kind: s.kind, dir: s.dir, urlsafe: s.urlsafe, wrap: s.wrap, datauri: s.datauri, input: fileBytes ? '' : s.input.slice(0, 5e6), fs: s.fs, split: s.split}),
      onShow: () => { inp.measure(); out.measure(); }, focus: () => inp.focus(),
      zoom: d => d === 0 ? (s.fs = 13, zoom(0)) : zoom(d),
      save: () => actions.dl(), open: () => actions.file(),
      commands: () => [['Base64 encode', () => { setKind('b64'); s.kind = 'b64'; setDir('enc'); s.dir = 'enc'; conv(); }], ['Base64 decode', () => { setKind('b64'); s.kind = 'b64'; setDir('dec'); s.dir = 'dec'; conv(); }], ['Decode JWT', () => { setKind('jwt'); s.kind = 'jwt'; conv(); }], ['Base64 → PDF viewer', () => { setKind('pdf'); s.kind = 'pdf'; conv(); }], ['Open PDF file → Base64', actions.pdffile], ['Encode a file to Base64', actions.file]],
    };
  },
};
