import {$, $$, esc, debounce, toast, copyText, saveOut, makeEditor, wireZoom, clampFs, confirmBox, fileDialog, cap, hasFs, MOD} from './core.js';
import {notes, createNote, updateNote, deleteNote, connectFile, disconnectFile, flushNotes, saveNow, exportBytes, importBytes, chooseFolder, reconnectFolder, keepBrowserOnly, folderSupported, browserOnlyChosen} from './notesdb.js';
import {modal, pickFiles} from './core.js';
import {renderMd, docCss} from './md.js';

const fmtWhen = t => { const d = new Date(t), now = new Date(); const sameDay = d.toDateString() === now.toDateString(); return sameDay ? d.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : d.toLocaleDateString([], {day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric'}); };
const snippet = b => b.replace(/[#>*_`\[\]()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);

export const notesTool = {
  id: 'notes', name: 'Notes', title: 'Notes', color: '#ffb02e', glyph: 'N',
  desc: 'Quick notes with Markdown, search, pins and tags. Your own SQLite database — private to you, with .db export/import.',
  feats: ['SQLite file', 'Search', 'Pin & tags', 'Markdown preview'],
  create(el, st, ctx) {
    const s = {sel: st.sel || null, q: '', preview: !!st.preview, fs: st.fs || 14};
    el.innerHTML = `
<div class="nbanner" data-banner hidden></div>
<div class="notes">
  <aside class="nside">
    <div class="nside-h"><input class="inp" data-q placeholder="Search notes…" aria-label="Search notes"><button class="btn primary icon" data-a="new" title="New note (Alt+N)">+</button></div>
    <div class="nlist" data-list></div>
  </aside>
  <section class="nmain">
    <div class="nempty" data-empty><b>No note selected</b><span>Create one with + or pick one on the left.</span><button class="btn primary" data-a="new">New note</button></div>
    <div class="nedit" data-edit hidden>
      <input class="ntitle" data-title placeholder="Title" aria-label="Title">
      <div class="nmeta">
        <input class="ntags" data-tags placeholder="tags, comma separated" aria-label="Tags">
        <span class="grow"></span>
        <span class="nwhen" data-when></span>
        <button class="btn icon" data-a="pin" title="Pin to top"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 2h4l-.5 4 2.5 2.5H4L6.5 6zM8 8.5V14"/></svg></button>
        <div class="seg" data-g="view"><button data-v="edit">Write</button><button data-v="preview">Preview</button></div>
        <details class="dd"><summary class="btn">More</summary><div class="dd-menu" style="left:auto;right:0">
          <button data-a="copy">Copy text</button><button data-a="export">Export as .md</button><button data-a="dup">Duplicate note</button><hr><button data-a="del" style="color:var(--err)">Delete note</button>
        </div></details>
        <div class="zoom"><button data-a="zout">−</button><span></span><button data-a="zin">+</button></div>
      </div>
      <div class="nbody"><div class="cm-host"></div><div class="md-prev" hidden><div class="paper"><style data-docstyle></style><article class="doc"></article></div></div></div>
    </div>
  </section>
</div>
<div class="status"><span data-s="store"></span><span class="grow"></span><span data-s="count"></span><button class="pill" data-a="exportdb" title="Download all notes as a SQLite .db file (backup)">Export .db</button><button class="pill" data-a="importdb" title="Load notes from a .db backup">Import…</button><button class="pill" data-a="db" title="Choose where the SQLite file lives">Database…</button></div>`;
    el.style.setProperty('--fs', s.fs + 'px');
    const listEl = $('[data-list]', el), qEl = $('[data-q]', el), editEl = $('[data-edit]', el), emptyEl = $('[data-empty]', el);
    const titleEl = $('[data-title]', el), tagsEl = $('[data-tags]', el), whenEl = $('[data-when]', el), prevEl = $('.md-prev', el), host = $('.cm-host', el);
    $('[data-docstyle]', el).textContent = docCss('clean');
    let loading = false;
    const cur = () => notes.list.find(n => n.id === s.sel);
    const zoom = d => { s.fs = clampFs(s.fs + d); el.style.setProperty('--fs', s.fs + 'px'); showZ(); ed.measure(); ctx.changed(); };
    const ed = makeEditor(host, {doc: '', lang: 'Markdown', wrap: true, onZoom: zoom,
      onChange: () => { if (!loading && s.sel) updateNote(s.sel, {body: ed.text}); },
      keys: [{key: 'Alt-n', run: () => (newNote(), true)}, {key: 'Mod-s', run: () => (flushNotes(), toast('Saved'), true), preventDefault: true}]});
    const showZ = wireZoom(el, () => s.fs, v => { s.fs = clampFs(v); el.style.setProperty('--fs', s.fs + 'px'); ed.measure(); ctx.changed(); });

    function sorted() {
      const q = s.q.toLowerCase().trim();
      return notes.list.filter(n => !q || (n.title + '\n' + n.body + '\n' + n.tags).toLowerCase().includes(q))
        .sort((a, b) => (b.pinned - a.pinned) || b.updated - a.updated);
    }
    function renderList() {
      const L = sorted();
      listEl.innerHTML = L.map(n => `<button class="nitem ${n.id === s.sel ? 'on' : ''}" data-id="${n.id}">
        <span class="nt">${n.pinned ? '<i class="npin">●</i>' : ''}${esc(n.title || 'Untitled')}</span>
        <span class="ns">${esc(snippet(n.body)) || '<i>Empty</i>'}</span>
        <span class="nd">${esc(fmtWhen(n.updated))}${n.tags ? ' · ' + esc(n.tags) : ''}</span></button>`).join('')
        || `<div class="nnone">${s.q ? 'Nothing matches “' + esc(s.q) + '”' : 'No notes yet'}</div>`;
    }
    function renderStatus() {
      const st = $('[data-s=store]', el);
      const where = notes.mode === 'file' ? `SQLite · ${notes.path}` : notes.mode === 'folder' ? `SQLite · ${notes.path} — on your disk, private to you` : window.claude ? 'Saved in this app’s browser storage' : 'Only in this browser’s storage';
      const bn = $('[data-banner]', el);
      if (!window.claude && notes.folder === 'prompt') { bn.hidden = false; bn.className = 'nbanner warn'; bn.innerHTML = `<span>Baba needs your permission to open your notes folder <b>${esc((notes.path || '').split('/')[0])}</b>. Changes are kept in the browser until then.</span><button class="btn primary" data-a="reconnect">Open notes folder</button>`; }
      else if (!window.claude && notes.folder === 'none' && folderSupported()) { bn.hidden = false; bn.className = 'nbanner'; bn.innerHTML = `<span>Your notes are only in this browser’s storage, which can be cleared. Choose a folder and Baba keeps <b>baba.db</b> there.</span><button class="btn primary" data-a="pickfolder">Choose folder…</button>`; }
      else if (!window.claude && notes.folder === 'unsupported') { bn.hidden = false; bn.className = 'nbanner'; bn.innerHTML = `<span>This browser can’t save to a folder. Use Chrome or Edge, or back up with <b>Export .db</b>.</span>`; }
      else bn.hidden = true;
      const state = notes.status === 'dirty' ? 'saving…' : notes.status === 'error' ? '' : notes.savedAt ? 'saved ' + notes.savedAt.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'}) : '';
      st.innerHTML = `<span class="${notes.status === 'error' ? 'err' : notes.mode === 'file' ? 'ok' : ''}"><span class="dot"></span>${esc(where)}</span>${state ? ' · ' + esc(state) : ''}${notes.error ? ` · <span class="warn">${esc(notes.error)}</span>` : ''}${notes.mode !== 'file' && cap.desktop?.fs ? ' · <button class="link" data-a="connect">save to a SQLite file on disk</button>' : ''}`;
      $('[data-a=db]', el).textContent = notes.mode === 'folder' ? 'Change folder…' : 'Database…';
      $('[data-s=count]', el).textContent = `${notes.list.length} note${notes.list.length === 1 ? '' : 's'}`;
      $('[data-a=db]', el).hidden = !hasFs() && !folderSupported();
    }
    function openNote(id) {
      s.sel = id; const n = cur(); ctx.changed();
      editEl.hidden = !n; emptyEl.hidden = !!n;
      if (n) {
        loading = true;
        titleEl.value = n.title; tagsEl.value = n.tags; ed.view.setState(ed.newState(n.body, 'Markdown', true, false)); ed.setWrap(true);
        loading = false;
        whenEl.textContent = 'edited ' + fmtWhen(n.updated);
        $('[data-a=pin]', el).classList.toggle('on', n.pinned);
        if (s.preview) renderPreview();
      }
      renderList();
    }
    function renderPreview() { const n = cur(); if (n) $('article.doc', el).innerHTML = (n.title ? `<h1>${esc(n.title)}</h1>` : '') + renderMd(n.body); }
    function setView(v) { s.preview = v === 'preview'; host.hidden = s.preview; prevEl.hidden = !s.preview; if (s.preview) renderPreview(); else { ed.measure(); ed.focus(); } ctx.changed(); }
    function newNote() { if (s.q) { s.q = ''; qEl.value = ''; } const n = createNote(); openNote(n.id); if (s.preview) { setSeg('edit'); setView('edit'); } titleEl.focus(); }

    const actions = {
      new: newNote,
      pin: () => { const n = cur(); if (n) { updateNote(n.id, {pinned: !n.pinned}); $('[data-a=pin]', el).classList.toggle('on', !n.pinned); } },
      copy: () => { const n = cur(); if (n) copyText((n.title ? n.title + '\n\n' : '') + n.body); },
      export: () => { const n = cur(); if (n) saveOut((n.title || 'note').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 80) + '.md', (n.title ? '# ' + n.title + '\n\n' : '') + n.body); },
      dup: () => { const n = cur(); if (n) { const c = createNote({title: n.title + ' (copy)', body: n.body, tags: n.tags}); openNote(c.id); } },
      del: async () => { const n = cur(); if (!n) return; if (!(await confirmBox('Delete this note?', `“${n.title || 'Untitled'}” will be removed from the notes database.`, 'Delete'))) return; const L = sorted(); const i = L.indexOf(n); deleteNote(n.id); const next = sorted()[Math.min(i, notes.list.length - 1)]; openNote(next?.id || null); toast('Note deleted'); },
      exportdb: async () => {
        flushNotes(); const {bytes, ext} = await exportBytes();
        const d = new Date(), stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        saveOut(`baba-notes-${stamp}.${ext}`, bytes);
      },
      importdb: async () => {
        const [f] = await pickFiles({accept: '.db,.sqlite,.sqlite3,.json,.txt'}); if (!f) return;
        const how = await modal({title: 'Import notes', html: `<div>Import <b>${esc(f.name)}</b>. Merge keeps your current notes and adds or updates from the file (the newer edit wins). Replace removes your current notes first.</div>`,
          actions: [{label: 'Cancel', value: null}, {label: 'Replace all', value: 'replace'}, {label: 'Merge', primary: true, value: 'merge'}]});
        if (!how) return;
        try { const n = await importBytes(new Uint8Array(await f.arrayBuffer()), how); toast(`Imported ${n} note${n === 1 ? '' : 's'}`); openNote(sorted()[0]?.id || null); }
        catch (e) { toast('Import failed: ' + e.message, 'err'); }
      },
      connect: async () => { try { const p = await connectFile(); toast('Notes saved to ' + p); } catch (e) { toast(e.message, 'err'); } },
      pickfolder: async () => { try { const n = await chooseFolder(); toast('Notes are saved in ' + n + '/baba.db'); openNote(s.sel || sorted()[0]?.id || null); } catch (e) { if (e?.name !== 'AbortError') toast(e.message, 'err'); } },
      reconnect: async () => { try { const n = await reconnectFolder(); toast('Opened ' + n + '/baba.db'); openNote(s.sel || sorted()[0]?.id || null); } catch (e) { if (e?.name !== 'AbortError') toast(e.message, 'err'); } },
      db: async () => {
        if (!window.claude && folderSupported()) return actions.pickfolder();
        const p = await fileDialog({mode: 'save', name: 'baba.db', start: notes.path ? notes.path.replace(/[\\/][^\\/]*$/, '') : undefined});
        if (!p) return; try { await connectFile(p); toast('Notes database: ' + p); } catch (e) { toast(e.message, 'err'); }
      },
    };
    el.addEventListener('click', e => {
      const it = e.target.closest('.nitem'); if (it) { openNote(it.dataset.id); return; }
      const b = e.target.closest('[data-a]'); if (b && actions[b.dataset.a]) actions[b.dataset.a]();
    });
    qEl.oninput = () => { s.q = qEl.value; renderList(); };
    qEl.onkeydown = e => { if (e.key === 'Enter') { const f = sorted()[0]; if (f) { openNote(f.id); ed.focus(); } } if (e.key === 'Escape') { qEl.value = ''; s.q = ''; renderList(); } };
    titleEl.oninput = () => s.sel && updateNote(s.sel, {title: titleEl.value});
    titleEl.onkeydown = e => { if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); ed.focus(); } };
    tagsEl.oninput = () => s.sel && updateNote(s.sel, {tags: tagsEl.value});
    const setSeg = (() => { const g = $('.seg[data-g=view]', el); const set = v => $$('button', g).forEach(b => b.classList.toggle('on', b.dataset.v === v)); g.onclick = e => { const b = e.target.closest('button'); if (b) { set(b.dataset.v); setView(b.dataset.v); } }; set(s.preview ? 'preview' : 'edit'); return set; })();

    const onStore = debounce(() => { renderList(); renderStatus(); const n = cur(); if (n) whenEl.textContent = 'edited ' + fmtWhen(n.updated); else if (s.sel) openNote(null); }, 150);
    notes.listeners.add(onStore);
    renderStatus();
    notes.ready.then(() => { if (!cur()) s.sel = sorted()[0]?.id || null; openNote(s.sel); setView(s.preview ? 'preview' : 'edit'); renderStatus(); });

    return {
      serialize: () => ({sel: s.sel, preview: s.preview, fs: s.fs}),
      onShow: () => { ed.measure(); renderStatus(); }, focus: () => (cur() ? (s.preview ? null : ed.focus()) : qEl.focus()),
      zoom: d => d === 0 ? (s.fs = 14, zoom(0)) : zoom(d),
      save: () => { flushNotes(); toast(notes.mode === 'file' ? 'Saved to ' + notes.path : 'Saved'); }, open: () => qEl.focus(),
      dispose: () => notes.listeners.delete(onStore),
      commands: () => [['New note', newNote, 'Alt+N'], ['Search notes', () => qEl.focus()], ['Export note as .md', actions.export], ['Delete note', actions.del],
        ['Export notes database (.db)', actions.exportdb], ['Import notes database…', actions.importdb],
        ...(hasFs() ? [['Choose notes database file…', actions.db], ['Save notes to SQLite file on disk', actions.connect]] : []),
        ...notes.list.slice().sort((a, b) => b.updated - a.updated).slice(0, 30).map(n => ['Open note: ' + (n.title || 'Untitled'), () => openNote(n.id)])],
    };
  },
};
