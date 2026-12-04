// Notes storage: notes live in memory, persisted as a real SQLite file (sql.js).
// Desktop app with disk access → ~/Baba/baba.db (changeable) ; otherwise IndexedDB in this browser.
import initSqlJs from 'sql.js/dist/sql-wasm.js';
import {cap, hasFs, joinPath, dirName, debounce, uid} from './core.js';

const LS_PATH = 'baba.notesPath';
let SQL = null, sqlFailed = false;
export const notes = {list: [], ready: null, mode: 'browser', path: '', status: '', savedAt: null, error: '', listeners: new Set(),
  folder: 'none', prefs: {tools: [], cmds: []}}; // web: 'none' (not chosen) | 'prompt' (chosen, needs a click to re-allow) | 'granted' | 'unsupported'
const DBNAME = 'baba.db', LS_BROWSER_ONLY = 'baba.browserOnly';
let dirHandle = null;
export const folderSupported = () => !window.claude && typeof window.showDirectoryPicker === 'function';
export const browserOnlyChosen = () => { try { return localStorage.getItem(LS_BROWSER_ONLY) === '1'; } catch { return false; } };
const emit = () => notes.listeners.forEach(f => { try { f(); } catch {} });

// ---- tiny idb
const idb = {
  db: null,
  open() { return this.db || (this.db = new Promise(res => { try { const r = indexedDB.open('baba-notes', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch { res(null); } })); },
  async get(k) { const db = await this.open(); if (!db) return null; return new Promise(res => { try { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res(null); } catch { res(null); } }); },
  async set(k, v) { const db = await this.open(); if (!db) return; return new Promise(res => { try { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = tx.onerror = () => res(); } catch { res(); } }); },
};

function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.append(s); });
}
async function getSql() {
  if (SQL || sqlFailed) return SQL;
  try {
    if (!window.__BABA_SQL_WASM) await loadScript('sqlwasm.js');
    const b64 = window.__BABA_SQL_WASM; const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    SQL = await initSqlJs({wasmBinary: u});
  } catch (e) { console.warn('SQLite unavailable, using JSON', e); sqlFailed = true; notes.error = 'SQLite engine could not start here (' + e.message + '); notes are saved as JSON instead.'; }
  return SQL;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS notes_updated ON notes(updated DESC);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);`;

async function toBytes(list) {
  const S = await getSql();
  if (!S) return new TextEncoder().encode(JSON.stringify({format: 'baba-notes', version: 1, notes: list, prefs: notes.prefs}, null, 1));
  const db = new S.Database();
  db.exec(SCHEMA);
  db.exec('BEGIN');
  const st = db.prepare('INSERT INTO notes (id,title,body,tags,pinned,created,updated) VALUES (?,?,?,?,?,?,?)');
  for (const n of list) st.run([n.id, n.title, n.body, n.tags, n.pinned ? 1 : 0, n.created, n.updated]);
  st.free();
  db.run('INSERT OR REPLACE INTO meta VALUES (?,?)', ['app', 'Baba']);
  db.run('INSERT OR REPLACE INTO meta VALUES (?,?)', ['schema', '1']);
  db.run('INSERT OR REPLACE INTO meta VALUES (?,?)', ['prefs', JSON.stringify(notes.prefs)]);
  db.exec('COMMIT');
  const out = db.export(); db.close(); return out;
}
async function fromBytes(bytes) {
  if (!bytes || !bytes.length) return [];
  const head = new TextDecoder().decode(bytes.subarray(0, 16));
  if (head.startsWith('SQLite format 3')) {
    const S = await getSql(); if (!S) throw new Error('This notes file is SQLite but the SQLite engine is unavailable');
    const db = new S.Database(bytes);
    const res = db.exec('SELECT id,title,body,tags,pinned,created,updated FROM notes');
    let prefs = null; try { const m = db.exec("SELECT v FROM meta WHERE k='prefs'"); if (m[0]?.values?.[0]) prefs = JSON.parse(m[0].values[0][0]); } catch {}
    db.close();
    const list = (res[0]?.values || []).map(([id, title, body, tags, pinned, created, updated]) => ({id, title, body, tags, pinned: !!pinned, created, updated}));
    list.prefs = prefs; return list;
  }
  const j = JSON.parse(new TextDecoder().decode(bytes)); const list = Array.isArray(j) ? j : j.notes || []; list.prefs = j.prefs || null; return list;
}
// pins (tools + commands) live in the same database, in meta('prefs')
function mergePrefs(a, b) {
  if (!b) return a; const key = c => c.tool + '\u0000' + c.label;
  const cmds = [...a.cmds]; for (const c of b.cmds || []) if (!cmds.some(x => key(x) === key(c))) cmds.push(c);
  return {tools: [...new Set([...a.tools, ...(b.tools || [])])], cmds};
}
export function setPrefs(p) { notes.prefs = {tools: p.tools || [], cmds: p.cmds || []}; notes.status = 'dirty'; emit(); saveSoon(); }
function merge(a, b) {
  const m = new Map(); for (const n of [...a, ...b]) { const o = m.get(n.id); if (!o || (n.updated || 0) > (o.updated || 0)) m.set(n.id, n); }
  return [...m.values()];
}

export async function defaultPath() {
  const home = await cap.desktop.os.homedir();
  return joinPath(joinPath(home, 'Baba'), 'baba.db');
}

/** Connect to the SQLite file on disk (asks for disk access the first time — call from a click). */
export async function connectFile(path) {
  await cap.ready; if (!hasFs()) throw new Error('Disk access exists only in the installed desktop app');
  const fs = cap.desktop.fs;
  path = path || localStorage.getItem(LS_PATH) || await defaultPath();
  await fs.mkdir(dirName(path), {recursive: true});
  let fromDisk = [];
  if (await fs.exists(path)) { const b64 = await fs.readFile(path, 'base64'); const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); fromDisk = await fromBytes(u); notes.prefs = mergePrefs(notes.prefs, fromDisk.prefs); }
  notes.list = merge(fromDisk, notes.list);
  notes.mode = 'file'; notes.path = path; try { localStorage.setItem(LS_PATH, path); } catch {}
  await saveNow();
  emit();
  return path;
}
export async function disconnectFile() { notes.mode = 'browser'; notes.path = ''; try { localStorage.removeItem(LS_PATH); } catch {} emit(); }

let saving = Promise.resolve();
export async function saveNow() {
  const snapshot = notes.list.slice();
  saving = saving.then(async () => {
    try {
      const bytes = await toBytes(snapshot);
      await idb.set('db', bytes);
      if (notes.mode === 'file' && hasFs()) await cap.desktop.fs.writeFile(notes.path, bytes);
      if (notes.mode === 'folder' && dirHandle) {
        try { await writeFolder(bytes); }
        catch (e) { notes.mode = 'browser'; notes.folder = 'prompt'; throw new Error('could not write to the notes folder (' + e.message + '). Click “Open notes folder” to reconnect'); }
      }
      notes.savedAt = new Date(); notes.status = 'saved'; notes.error = sqlFailed ? notes.error : '';
    } catch (e) { notes.status = 'error'; notes.error = 'Save failed: ' + e.message; }
    emit();
  });
  return saving;
}
const saveSoon = debounce(saveNow, 900);

// ---- web: the notes database lives in a folder the user picked (File System Access API)
async function readFolder() {
  const fh = await dirHandle.getFileHandle(DBNAME).catch(() => null); if (!fh) return [];
  const f = await fh.getFile(); return fromBytes(new Uint8Array(await f.arrayBuffer()));
}
async function writeFolder(bytes) {
  const fh = await dirHandle.getFileHandle(DBNAME, {create: true});
  const w = await fh.createWritable(); await w.write(bytes); await w.close();
}
async function attachFolder() {
  const disk = await readFolder();
  notes.prefs = mergePrefs(notes.prefs, disk.prefs);
  notes.list = merge(disk, notes.list);
  notes.mode = 'folder'; notes.folder = 'granted'; notes.path = dirHandle.name + '/' + DBNAME; notes.error = '';
  await saveNow(); emit();
}
/** pick (or change) the folder; must run from a click */
export async function chooseFolder() {
  const h = await window.showDirectoryPicker({id: 'baba-notes', mode: 'readwrite', startIn: 'documents'});
  dirHandle = h; await idb.set('dir', h);
  try { localStorage.removeItem(LS_BROWSER_ONLY); } catch {}
  await attachFolder();
  return h.name;
}
/** re-allow access to the folder chosen before (browsers ask again after a restart unless "Allow on every visit") */
export async function reconnectFolder() {
  if (!dirHandle) return chooseFolder();
  const p = await dirHandle.requestPermission({mode: 'readwrite'});
  if (p !== 'granted') throw new Error('Access to the notes folder was not allowed');
  await attachFolder(); return dirHandle.name;
}
export function keepBrowserOnly() { try { localStorage.setItem(LS_BROWSER_ONLY, '1'); } catch {} emit(); }

notes.ready = (async () => {
  if (!window.claude) persistStorage();
  try { const bytes = await idb.get('db'); if (bytes) { const l = await fromBytes(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); notes.list = l; notes.prefs = mergePrefs(notes.prefs, l.prefs); } } catch (e) { notes.error = e.message; }
  await cap.ready;
  if (!window.claude) {
    if (!folderSupported()) notes.folder = 'unsupported';
    else {
      dirHandle = await idb.get('dir');
      if (dirHandle) {
        notes.path = dirHandle.name + '/' + DBNAME;
        try { if (await dirHandle.queryPermission({mode: 'readwrite'}) === 'granted') await attachFolder(); else notes.folder = 'prompt'; }
        catch (e) { notes.folder = 'prompt'; notes.error = e.message; }
      }
    }
    emit(); return;
  }
  // auto-reconnect to the disk file when disk access is already granted
  try {
    if (hasFs() && await cap.desktop.permissions.state('full-access') === 'granted') await connectFile(localStorage.getItem(LS_PATH) || undefined);
  } catch (e) { notes.error = 'Could not open the notes file: ' + e.message; }
  emit();
})();

export function createNote(init = {}) {
  const now = Date.now();
  const n = {id: uid() + uid(), title: init.title ?? '', body: init.body ?? '', tags: init.tags ?? '', pinned: false, created: now, updated: now};
  notes.list.push(n); notes.status = 'dirty'; emit(); saveSoon(); return n;
}
export function updateNote(id, patch) {
  const n = notes.list.find(x => x.id === id); if (!n) return;
  Object.assign(n, patch, {updated: Date.now()}); notes.status = 'dirty'; emit(); saveSoon();
}
export function deleteNote(id) { notes.list = notes.list.filter(x => x.id !== id); notes.status = 'dirty'; emit(); saveSoon(); }
export const flushNotes = () => saveSoon.flush();

/** whole notes database as a standard SQLite file (or JSON if SQLite is unavailable) */
export async function exportBytes() { await notes.ready; return {bytes: await toBytes(notes.list.slice()), ext: SQL ? 'db' : 'json'}; }
/** import a .db (SQLite) or .json file; mode 'merge' (newer edit wins) or 'replace' */
export async function importBytes(bytes, mode = 'merge') {
  const incoming = await fromBytes(bytes);
  notes.prefs = mergePrefs(notes.prefs, incoming.prefs);
  const valid = incoming.filter(n => n && n.id && typeof n.body === 'string');
  notes.list = mode === 'replace' ? valid : merge(notes.list, valid);
  notes.status = 'dirty'; emit(); await saveNow();
  return valid.length;
}
// ask the browser to keep this site's storage (not evicted under disk pressure)
export async function persistStorage() { try { if (navigator.storage?.persisted && !(await navigator.storage.persisted())) return await navigator.storage.persist(); return true; } catch { return false; } }
addEventListener('pagehide', () => { if (notes.status === 'dirty') saveSoon.flush(); });
