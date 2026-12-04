import {$, $$, esc, debounce, uid, toast, modal, isModalOpen, confirmBox, cap, MOD} from './core.js';
import {jsonTool} from './json.js';
import {mdTool} from './md.js';
import {b64Tool} from './b64.js';
import {editorTool} from './editor.js';
import {compareTool} from './compare.js';
import {notesTool} from './notes.js';
import {LOGO256} from './logo.js';
import {notes as notesStore, folderSupported, browserOnlyChosen, chooseFolder, keepBrowserOnly, setPrefs} from './notesdb.js';
import {excelTool} from './excel.js';

// ---------- tool registry (add new tools here)
const TOOLS = [jsonTool, editorTool, excelTool, notesTool, mdTool, b64Tool, compareTool];
const toolById = id => TOOLS.find(t => t.id === id);

// ---------- tiny IndexedDB store
const store = {
  db: null,
  open() {
    return this.db || (this.db = new Promise(res => {
      try { const r = indexedDB.open('usta', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }
      catch { res(null); }
    }));
  },
  async get(k) { const db = await this.open(); if (!db) return null; return new Promise(res => { try { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res(null); } catch { res(null); } }); },
  async set(k, v) { const db = await this.open(); if (!db) return false; return new Promise(res => { try { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(true); tx.onerror = () => res(false); } catch { res(false); } }); },
};

// ---------- workspace
const ws = {tabs: [], active: 'home', ui: 'dark'};
const views = $('#views'), tabsEl = $('#tabs');
let restoring = false;

const persistSoon = debounce(() => {
  if (restoring) return;
  const snap = {v: 1, ui: ws.ui, active: ws.tabs.findIndex(t => t.id === ws.active), tabs: ws.tabs.map(t => { let state = {}; try { state = t.inst.serialize?.() || {}; } catch {} return {tool: t.tool, title: t.title, custom: t.custom, state}; })};
  store.set('ws', snap);
}, 1200);
addEventListener('pagehide', () => persistSoon.flush());
document.addEventListener('visibilitychange', () => { if (document.hidden) persistSoon.flush(); });

function nextTitle(def) {
  const n = ws.tabs.filter(t => t.tool === def.id).length;
  return n ? `${def.name} ${n + 1}` : def.name;
}
function openTool(id, state = {}, opts = {}) {
  const def = toolById(id); if (!def) return null;
  const el = document.createElement('section'); el.className = 'view'; views.append(el);
  const tab = {id: uid(), tool: id, title: opts.title || nextTitle(def), custom: !!opts.custom, el};
  const ctx = {
    changed: persistSoon,
    setTitle: (t, auto) => { if (tab.custom && auto) return; if (!auto) tab.custom = true; tab.title = t; renderTabs(); persistSoon(); },
  };
  try { tab.inst = def.create(el, state, ctx); }
  catch (e) { console.error(e); el.innerHTML = `<div style="padding:30px;color:var(--err)">This tool failed to start: ${esc(e.message)}</div>`; tab.inst = {}; }
  ws.tabs.push(tab);
  if (!opts.background) activate(tab.id);
  persistSoon();
  return tab;
}
function activate(id) {
  if (!id) return;
  ws.active = id;
  $('#home').classList.toggle('on', id === 'home');
  for (const t of ws.tabs) t.el.classList.toggle('on', t.id === id);
  renderTabs();
  const t = ws.tabs.find(x => x.id === id);
  if (t) { requestAnimationFrame(() => { t.inst.onShow?.(); t.inst.focus?.(); }); }
  else renderHome();
  persistSoon();
}
async function closeTab(id) {
  const i = ws.tabs.findIndex(t => t.id === id); if (i < 0) return;
  const t = ws.tabs[i];
  if (t.inst.isDirty?.() && !(await confirmBox('Close ' + t.title + '?', 'It has unsaved files. Their text stays nowhere after closing.', 'Close anyway'))) return;
  t.inst.dispose?.(); t.el.remove(); ws.tabs.splice(i, 1);
  if (ws.active === id) activate(ws.tabs[i]?.id || ws.tabs[i - 1]?.id || 'home'); else renderTabs();
  persistSoon();
}
const active = () => ws.tabs.find(t => t.id === ws.active);

const HOME_ICON = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="2" width="5" height="5" rx="1.2"/><rect x="9" y="2" width="5" height="5" rx="1.2"/><rect x="2" y="9" width="5" height="5" rx="1.2"/><rect x="9" y="9" width="5" height="5" rx="1.2"/></svg>`;
function renderTabs() {
  tabsEl.innerHTML = `<div class="tab home ${ws.active === 'home' ? 'on' : ''}" data-id="home" title="All tools (Alt+0)">${HOME_ICON}</div>` +
    ws.tabs.map((t, i) => { const d = toolById(t.tool); return `<div class="tab ${t.id === ws.active ? 'on' : ''}" data-id="${t.id}" draggable="true" title="${esc(t.title)}${i < 9 ? ' (Alt+' + (i + 1) + ')' : ''}"><span class="ti" style="background:${d.color}">${esc(d.glyph)}</span><span class="tt">${esc(t.title)}</span><button class="tx" data-close="${t.id}" title="Close (Alt+W)">×</button></div>`; }).join('');
  tabsEl.querySelector('.tab.on')?.scrollIntoView({block: 'nearest', inline: 'nearest'});
}
tabsEl.addEventListener('click', e => {
  const c = e.target.closest('[data-close]'); if (c) { e.stopPropagation(); closeTab(c.dataset.close); return; }
  const t = e.target.closest('.tab'); if (t) activate(t.dataset.id);
});
tabsEl.addEventListener('auxclick', e => { const t = e.target.closest('.tab'); if (t && e.button === 1 && t.dataset.id !== 'home') closeTab(t.dataset.id); });
tabsEl.addEventListener('dblclick', e => {
  const tEl = e.target.closest('.tab'); if (!tEl || tEl.dataset.id === 'home') return;
  const tab = ws.tabs.find(t => t.id === tEl.dataset.id); const span = $('.tt', tEl);
  const inp = document.createElement('input'); inp.value = tab.title; span.replaceWith(inp); inp.focus(); inp.select();
  const done = ok => { if (ok && inp.value.trim()) { tab.title = inp.value.trim(); tab.custom = true; persistSoon(); } renderTabs(); };
  inp.onkeydown = ev => { if (ev.key === 'Enter') done(true); if (ev.key === 'Escape') done(false); ev.stopPropagation(); };
  inp.onblur = () => done(true);
});
let dragTab = null;
tabsEl.addEventListener('dragstart', e => { dragTab = e.target.closest('.tab')?.dataset.id; });
tabsEl.addEventListener('dragover', e => { const t = e.target.closest('.tab'); if (dragTab && t && t.dataset.id !== 'home') { e.preventDefault(); $$('.tab', tabsEl).forEach(x => x.classList.toggle('drag-over', x === t)); } });
tabsEl.addEventListener('drop', e => {
  const t = e.target.closest('.tab'); $$('.tab', tabsEl).forEach(x => x.classList.remove('drag-over'));
  if (!dragTab || !t || t.dataset.id === 'home') return; e.preventDefault();
  const a = ws.tabs.findIndex(x => x.id === dragTab), b = ws.tabs.findIndex(x => x.id === t.dataset.id);
  const [m] = ws.tabs.splice(a, 1); ws.tabs.splice(b, 0, m); dragTab = null; renderTabs(); persistSoon();
});

// ---------- pins (saved in the user's own baba.db)
const pins = () => notesStore.prefs;
const isPinnedTool = id => pins().tools.includes(id);
const isPinnedCmd = (tool, label) => pins().cmds.some(c => c.tool === tool && c.label === label);
function togglePinTool(id) { const p = pins(); setPrefs({...p, tools: isPinnedTool(id) ? p.tools.filter(x => x !== id) : [...p.tools, id]}); toast(isPinnedTool(id) ? 'Pinned to the top' : 'Unpinned'); }
function togglePinCmd(tool, label) { const p = pins(); setPrefs({...p, cmds: isPinnedCmd(tool, label) ? p.cmds.filter(c => !(c.tool === tool && c.label === label)) : [...p.cmds, {tool, label}]}); toast(isPinnedCmd(tool, label) ? 'Action pinned' : 'Unpinned'); }
function runPinnedCmd(c) {
  const t = (active()?.tool === c.tool && active()) || ws.tabs.find(x => x.tool === c.tool) || openTool(c.tool);
  if (!t) return; activate(t.id);
  setTimeout(() => { const cmd = t.inst.commands?.().find(x => x[0] === c.label); if (cmd) cmd[1](); else toast('“' + c.label + '” is not available right now'); }, 80);
}
notesStore.listeners.add(debounce(() => { if (ws.active === 'home') renderHome(); }, 120));
const PIN_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 2h4l-.5 4 2.5 2.5H4L6.5 6zM8 8.5V14"/></svg>';

// ---------- home (tool rack)
const home = document.createElement('section'); home.className = 'view home'; home.id = 'home'; views.append(home);
function renderHome() {
  const counts = id => ws.tabs.filter(t => t.tool === id).length;
  home.innerHTML = `<div class="home-in">
    <h1>Your bench. <b>Every tool</b> one click away.</h1>
    <p class="sub">Open as many tools as you like — each one gets its own tab up top, keeps its content, and is still there when you come back.</p>
    ${pins().cmds.length ? `<h2 class="first">Pinned actions</h2><div class="open-list pinned">${pins().cmds.map((c, i) => { const d = toolById(c.tool); return d ? `<button data-pcmd="${i}" title="${esc(d.title)}"><span class="ti" style="background:${d.color};width:20px;height:20px;border-radius:5px;display:grid;place-items:center;font:700 9px var(--mono);color:#fff">${esc(d.glyph)}</span>${esc(c.label)}<span class="unpin" data-unpcmd="${i}" title="Unpin">×</span></button>` : ''; }).join('')}</div><h2>Tools</h2>` : ''}
    <div class="rack">${[...TOOLS].sort((a, b) => isPinnedTool(b.id) - isPinnedTool(a.id) || (isPinnedTool(a.id) ? pins().tools.indexOf(a.id) - pins().tools.indexOf(b.id) : 0)).map(t => `<button class="card ${isPinnedTool(t.id) ? 'pinned' : ''}" data-new="${t.id}" style="--c:${t.color}">
      <span class="pin ${isPinnedTool(t.id) ? 'on' : ''}" data-pin="${t.id}" role="button" title="${isPinnedTool(t.id) ? 'Unpin' : 'Pin to the top'}">${PIN_SVG}</span>
      ${counts(t.id) ? `<span class="open-n">${counts(t.id)} open</span>` : ''}
      <span class="ic">${esc(t.glyph)}</span><h3>${esc(t.title)}</h3><p>${esc(t.desc)}</p>
      <span class="feat">${t.feats.map(f => `<span>${esc(f)}</span>`).join('')}</span></button>`).join('')}</div>
    ${ws.tabs.length ? `<h2>Open now</h2><div class="open-list">${ws.tabs.map(t => { const d = toolById(t.tool); return `<button data-go="${t.id}"><span class="ti" style="background:${d.color};width:20px;height:20px;border-radius:5px;display:grid;place-items:center;font:700 9px var(--mono);color:#fff">${esc(d.glyph)}</span>${esc(t.title)}</button>`; }).join('')}</div>` : ''}
    <h2>Keyboard</h2>
    <div class="keys">
      <div>Command palette <kbd>${MOD} K</kbd></div><div>Switch tab <kbd>Alt 1…9</kbd></div><div>All tools (home) <kbd>Alt 0</kbd></div><div>Close tab <kbd>Alt W</kbd></div>
      <div>Font size <kbd>${MOD} + / −</kbd></div><div>Save / open <kbd>${MOD} S / O</kbd></div><div>Format JSON <kbd>${MOD} Enter</kbd></div><div>Column select <kbd>Alt drag</kbd></div>
      <div>Add cursor <kbd>${MOD} click</kbd></div><div>Next match <kbd>${MOD} D</kbd></div><div>Find / replace <kbd>${MOD} F</kbd></div><div>Go to line <kbd>${MOD} G</kbd></div>
    </div>
    <div class="install" id="installBox"><span>Run Baba in its own window, with saving straight to your disk and real PDF printing.</span><span class="grow"></span><button class="btn primary" id="installBtn">Install as app</button></div>
  </div>`;
  updateInstall();
}
home.addEventListener('click', e => {
  const pin = e.target.closest('[data-pin]'); if (pin) { e.stopPropagation(); togglePinTool(pin.dataset.pin); renderHome(); return; }
  const up = e.target.closest('[data-unpcmd]'); if (up) { e.stopPropagation(); const c = pins().cmds[+up.dataset.unpcmd]; togglePinCmd(c.tool, c.label); renderHome(); return; }
  const pc = e.target.closest('[data-pcmd]'); if (pc) { runPinnedCmd(pins().cmds[+pc.dataset.pcmd]); return; }
  const n = e.target.closest('[data-new]'); if (n) { openTool(n.dataset.new); return; }
  const g = e.target.closest('[data-go]'); if (g) activate(g.dataset.go);
  if (e.target.closest('#installBtn')) doInstall();
});

// ---------- command palette
function paletteItems() {
  const items = [];
  for (const c of pins().cmds) { const d = toolById(c.tool); if (d) items.push({label: c.label, glyph: d.glyph, color: d.color, hint: d.name, run: () => runPinnedCmd(c), pin: {tool: c.tool, label: c.label}, pinned: true}); }
  for (const t of TOOLS) items.push({label: 'New ' + t.title, glyph: t.glyph, color: t.color, run: () => openTool(t.id), pinTool: t.id, pinned: isPinnedTool(t.id)});
  ws.tabs.forEach((t, i) => { const d = toolById(t.tool); items.push({label: 'Go to tab: ' + t.title, glyph: d.glyph, color: d.color, hint: i < 9 ? 'Alt+' + (i + 1) : '', run: () => activate(t.id)}); });
  const a = active();
  if (a?.inst.commands) { const d = toolById(a.tool); for (const [label, run, hint] of a.inst.commands()) if (!isPinnedCmd(a.tool, label)) items.push({label, run, hint, glyph: d.glyph, color: d.color, pin: {tool: a.tool, label}}); }
  items.sort((x, y) => (y.pinned ? 1 : 0) - (x.pinned ? 1 : 0));
  items.push({label: 'Home — all tools', run: () => activate('home'), hint: 'Alt+0'});
  items.push({label: 'Toggle light / dark', run: toggleTheme});
  if (pwaPrompt) items.push({label: 'Install Baba as an app', run: doInstall});
  if (a) items.push({label: 'Close this tab', run: () => closeTab(a.id), hint: 'Alt+W'});
  return items;
}
function score(label, q) {
  if (!q) return 1; const L = label.toLowerCase(); q = q.toLowerCase();
  const idx = L.indexOf(q); if (idx >= 0) return 100 - idx;
  let i = 0, sc = 0; for (const ch of q) { const j = L.indexOf(ch, i); if (j < 0) return 0; sc += j === i ? 2 : 1; i = j + 1; } return sc;
}
function openPalette() {
  if (isModalOpen()) return;
  const ov = $('#overlay'); const all = paletteItems(); let list = all, sel = 0;
  ov.innerHTML = `<div class="palette"><input placeholder="Type a command or tool…" aria-label="Command"><ul></ul></div>`;
  ov.classList.add('on');
  const inp = $('input', ov), ul = $('ul', ov);
  const canPin = it => it.pin || it.pinTool;
  const draw = () => { ul.innerHTML = list.map((it, i) => `<li class="${i === sel ? 'on' : ''}" data-i="${i}">${it.glyph ? `<span class="ti" style="background:${it.color}">${esc(it.glyph)}</span>` : '<span class="ti">›</span>'}${esc(it.label)}${it.hint ? `<small>${esc(it.hint)}</small>` : ''}${canPin(it) ? `<span class="pp ${it.pinned ? 'on' : ''}" data-pp="${i}" title="${it.pinned ? 'Unpin' : 'Pin to the top'} (Alt+P)">${PIN_SVG}</span>` : ''}</li>`).join('') || '<li>No match</li>'; ul.querySelector('.on')?.scrollIntoView({block: 'nearest'}); };
  const togglePin = i => { const it = list[i]; if (!it) return; if (it.pinTool) togglePinTool(it.pinTool); else togglePinCmd(it.pin.tool, it.pin.label); it.pinned = !it.pinned; draw(); if (ws.active === 'home') renderHome(); };
  const close = () => { ov.classList.remove('on'); ov.innerHTML = ''; ov.onmousedown = null; };
  const runIt = i => { const it = list[i]; close(); if (it) setTimeout(() => it.run(), 0); };
  inp.oninput = () => { const q = inp.value.trim(); list = all.map(it => [it, score(it.label, q)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).map(x => x[0]); sel = 0; draw(); };
  inp.onkeydown = e => {
    if (e.key === 'ArrowDown') { sel = Math.min(list.length - 1, sel + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { runIt(sel); e.preventDefault(); }
    else if (e.altKey && e.code === 'KeyP') { togglePin(sel); e.preventDefault(); }
    else if (e.key === 'Escape') { close(); active()?.inst.focus?.(); e.preventDefault(); }
    e.stopPropagation();
  };
  ul.onclick = e => { const pp = e.target.closest('[data-pp]'); if (pp) { e.stopPropagation(); togglePin(+pp.dataset.pp); inp.focus(); return; } const li = e.target.closest('li[data-i]'); if (li) runIt(+li.dataset.i); };
  ov.onmousedown = e => { if (e.target === ov) close(); };
  draw(); inp.focus();
}

// ---------- theme
function applyTheme() { if (ws.ui === 'light') document.documentElement.dataset.ui = 'light'; else delete document.documentElement.dataset.ui; }
function toggleTheme() { ws.ui = ws.ui === 'light' ? 'dark' : 'light'; applyTheme(); persistSoon(); }

// ---------- global keys
addEventListener('keydown', e => {
  if (isModalOpen() || $('#overlay').classList.contains('on')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && !e.altKey && (e.key === 'k' || e.key === 'K' || e.key === 'p')) { e.preventDefault(); e.stopPropagation(); openPalette(); return; }
  if (e.altKey && !mod && !e.shiftKey) {
    if (/^Digit\d$/.test(e.code)) { e.preventDefault(); e.stopPropagation(); const n = +e.code.slice(5); activate(n === 0 ? 'home' : ws.tabs[n - 1]?.id); return; }
    if (e.code === 'KeyW') { e.preventDefault(); e.stopPropagation(); if (active()) closeTab(ws.active); return; }
    if (e.code === 'KeyT') { e.preventDefault(); e.stopPropagation(); activate('home'); return; }
  }
  const a = active();
  if (mod && !e.altKey && a) {
    if (e.key === '=' || e.key === '+') { e.preventDefault(); e.stopPropagation(); a.inst.zoom?.(1); return; }
    if (e.key === '-' || e.key === '_') { e.preventDefault(); e.stopPropagation(); a.inst.zoom?.(-1); return; }
    if (e.key === '0') { e.preventDefault(); e.stopPropagation(); a.inst.zoom?.(0); return; }
    if ((e.key === 's' || e.key === 'S') && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); a.inst.save?.(); return; }
    if ((e.key === 'o' || e.key === 'O')) { e.preventDefault(); e.stopPropagation(); a.inst.open?.(); return; }
  }
  if (mod && (e.key === 's' || e.key === 'o') && !a) e.preventDefault();
}, true);
$('#brand').onclick = () => activate('home');
$('#newTab').onclick = () => activate('home');
$('#palBtn').onclick = openPalette;
$('#themeBtn').onclick = toggleTheme;

// ---------- desktop app integration
// ---------- PWA (plain web deploy): install prompt + service worker updates
let pwaPrompt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); pwaPrompt = e; updateInstall(); });
addEventListener('appinstalled', () => { pwaPrompt = null; updateInstall(); toast('Baba installed'); });
function updateBar() {
  if ($('#updbar')) return;
  const b = document.createElement('div'); b.id = 'updbar';
  b.innerHTML = '<span>A new version of Baba is ready.</span><button class="btn primary">Reload</button><button class="btn" data-x>Later</button>';
  b.querySelector('.primary').onclick = () => { persistSoon.flush(); setTimeout(() => location.reload(), 150); };
  b.querySelector('[data-x]').onclick = () => b.remove();
  document.body.append(b);
}
if (!window.claude && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  addEventListener('load', async () => {
    try {
      const hadController = !!navigator.serviceWorker.controller;
      const reg = await navigator.serviceWorker.register('sw.js', {scope: './'});
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) updateBar(); });
      setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    } catch (e) { console.warn('SW', e); }
  });
}

async function updateInstall() {
  await cap.ready;
  const box = $('#installBox'); if (!box) return;
  if (pwaPrompt) { box.classList.add('show'); $('span', box).textContent = 'Install Baba as an app: its own window and icon, works offline, updates itself.'; $('#installBtn').textContent = 'Install Baba'; $('#installBtn').dataset.state = 'pwa'; return; }
  if (!window.claude) { box.classList.remove('show'); return; }
  const d = cap.desktop; let state = 'unavailable';
  if (d && !d.fs && d.install) { try { state = await d.install.state(); } catch {} }
  box.classList.toggle('show', state === 'available' || (state === 'installed' && !!d.install.open));
  $('#installBtn').textContent = state === 'installed' ? 'Open the app' : 'Install as app';
  $('#installBtn').dataset.state = state;
}
async function doInstall() {
  if (pwaPrompt) { const p = pwaPrompt; pwaPrompt = null; p.prompt(); await p.userChoice.catch(() => {}); updateInstall(); return; }
  const d = cap.desktop; if (!d?.install) return;
  try { const st = $('#installBtn').dataset.state; const r = st === 'installed' ? await d.install.open() : await d.install.request(); if (r === 'installed') toast('Installing…'); updateInstall(); }
  catch (e) { toast(e.message, 'err'); }
}
function drawIcon() {
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 256, 256); grd.addColorStop(0, '#ff8a6a'); grd.addColorStop(1, '#e8532f');
  g.fillStyle = '#14171d'; g.beginPath(); g.roundRect(0, 0, 256, 256, 56); g.fill();
  g.fillStyle = grd; g.beginPath(); g.roundRect(20, 20, 216, 216, 46); g.fill();
  g.fillStyle = '#1b0c07';
  g.beginPath(); g.moveTo(56, 88); g.lineTo(200, 88); g.lineTo(200, 114); g.quadraticCurveTo(168, 120, 160, 146); g.lineTo(100, 146); g.quadraticCurveTo(94, 118, 56, 112); g.closePath(); g.fill();
  g.beginPath(); g.roundRect(90, 150, 76, 22, 6); g.fill();
  g.beginPath(); g.roundRect(70, 176, 116, 26, 8); g.fill();
  return c.toDataURL('image/png');
}
async function initDesktop() {
  await cap.ready; const d = cap.desktop;
  if (!d?.window) return;
  try { d.app?.dock?.setIcon(LOGO256).catch(() => {}); } catch {}
  // always open maximised (fill the screen's work area)
  const fill = () => d.window.place({anchor: 'top_left', margin: 0, width: screen.availWidth, height: screen.availHeight}).catch(() => {});
  fill(); setTimeout(fill, 400);
  addEventListener('focus', function once() { removeEventListener('focus', once); fill(); });
  try {
    if (cap.platform === 'darwin' || /Mac/.test(navigator.platform)) {
      const want = {titleBarStyle: 'hiddenInset', dragHeight: 44, trafficLightPosition: {x: 14, y: 15}, minWidth: 720, minHeight: 480, width: 1360, height: 860};
      const cur = await d.window.getOptions().catch(() => null);
      if (cur?.applied?.titleBarStyle === 'hiddenInset') document.body.classList.add('mac-inset');
      else if (cur) { const r = await d.window.setOptions(want); if (r.applied === 'now') document.body.classList.add('mac-inset'); }
      d.Menu?.setApplicationMenu([
        {label: 'File', submenu: TOOLS.map(t => ({label: 'New ' + t.title, click: () => openTool(t.id)}))},
        {role: 'editMenu'},
        {label: 'View', submenu: [{label: 'Command palette', accelerator: 'CmdOrCtrl+K', click: openPalette}, {label: 'All tools', click: () => activate('home')}, {label: 'Toggle light / dark', click: toggleTheme}]},
      ]).catch(() => {});
    }
  } catch (e) { console.warn(e); }
}

// ---------- web: on first launch ask where the notes database (baba.db) lives
async function firstRunFolder() {
  if (window.claude || !folderSupported()) return;
  await notesStore.ready;
  if (notesStore.folder !== 'none' || browserOnlyChosen()) return;
  const r = await modal({title: 'Where should Baba keep your notes?',
    html: `<div>Choose a folder on your computer. Baba creates <b>baba.db</b> (a normal SQLite file) there, saves every change to it and reads it each time it starts. It never leaves your computer.</div>
      <div style="color:var(--muted)">Tip: pick a folder you back up (Documents, OneDrive…). Your browser may ask once more after a restart — choose “Allow on every visit”.</div>`,
    actions: [{label: 'Later', value: 'later'}, {label: 'Keep in browser only', value: 'browser'}, {label: 'Choose folder…', primary: true, value: 'pick'}]});
  if (r === 'browser') keepBrowserOnly();
  if (r === 'pick') { try { const n = await chooseFolder(); toast('Notes are saved in ' + n + '/baba.db'); } catch (e) { if (e?.name !== 'AbortError') toast(e.message, 'err'); } }
}

// ---------- boot
(async () => {
  const snap = await store.get('ws');
  restoring = true;
  if (snap?.ui) ws.ui = snap.ui;
  applyTheme();
  $('#boot').remove(); $('#app').hidden = false;
  renderHome();
  if (snap?.tabs?.length) {
    for (const t of snap.tabs) if (toolById(t.tool)) openTool(t.tool, t.state || {}, {title: t.title, custom: t.custom, background: true});
    const a = ws.tabs[snap.active];
    activate(a ? a.id : 'home');
  } else activate('home');
  restoring = false;
  renderTabs();
  initDesktop();
  firstRunFolder();
})();
