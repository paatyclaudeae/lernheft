(() => {
'use strict';
// ===== Environment: stand-alone app. Everything stays on this device. =====
const APP = { ai: false, local: true };
const LIBS = { pdf: './pdf.min.js', pdfWorker: './pdf.worker.min.js', jspdf: './jspdf.umd.min.js' };

// pictures and PDFs live in their own local database
const Files = {
  dbp: null, urls: new Map(),
  open() {
    return this.dbp || (this.dbp = new Promise((res, rej) => {
      const r = indexedDB.open('lernheft-dateien', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('files');
      r.onsuccess = () => res(r.result); r.onerror = () => { this.dbp = null; rej(r.error); };
    }));
  },
  async tx(mode, fn) {
    const d = await this.open();
    return new Promise((res, rej) => { const t = d.transaction('files', mode), r = fn(t.objectStore('files')); t.oncomplete = () => res(r && r.result); t.onerror = t.onabort = () => rej(t.error || new Error('Speicher voll')); });
  },
  id: u => u.replace('/_blob/', ''),
  async get(u) { const v = await this.tx('readonly', s => s.get(this.id(u))); if (!v) throw new Error('Datei fehlt'); return v.blob; },
  async put(blob, id = uid('d')) { await this.tx('readwrite', s => s.put({ blob, at: Date.now() }, id)); return id; },
  async src(u) {
    if (!u.startsWith('/_blob/')) return u;
    if (!this.urls.has(u)) this.urls.set(u, this.get(u).then(b => URL.createObjectURL(b)));
    try { return await this.urls.get(u); } catch (e) { this.urls.delete(u); throw e; }
  },
  async bytes(u) { return new Uint8Array(await (await this.get(u)).arrayBuffer()); },
  used(docs) { const ids = new Set(); for (const d of docs) { if (!d) continue; if (d.pdf) ids.add(typeof d.pdf === 'string' ? d.pdf : d.pdf.a); for (const i of d.imgs || []) if (i.a) ids.add(i.a); } return ids; },
  // backup with all files; built in parts so that many PDFs do not end up in one huge text
  async exportBlob(out) {
    const parts = [JSON.stringify(out).slice(0, -1), ',"files":{']; let first = true;
    for (const id of this.used(Object.values(out.docs))) {
      let b; try { b = await this.get(id); } catch { continue; }
      const url = await new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = () => rej(f.error); f.readAsDataURL(b); });
      parts.push((first ? '' : ',') + JSON.stringify(id) + ':', new Blob([JSON.stringify(url)])); first = false;
    }
    parts.push('}}'); return new Blob(parts, { type: 'application/json' });
  },
  async importAll(files) {
    for (const [id, url] of Object.entries(files)) {
      if (!/^[\w-]+$/.test(id) || !/^data:/.test(url)) continue;
      await this.put(await (await fetch(url)).blob(), id); this.urls.delete('/_blob/' + id);
    }
  },
  // throw away files that no page uses any more (a day later, so undo still works)
  async tidy() {
    const docs = (await IDB.prefix('docs', 'notebooks/')).map(r => r[1]); if (!docs.length) return;
    const used = this.used(docs), keys = await this.tx('readonly', s => s.getAllKeys());
    for (const k of keys || []) { if (used.has(k)) continue; const v = await this.tx('readonly', s => s.get(k)); if (v && Date.now() - v.at > 864e5) await this.tx('readwrite', s => s.delete(k)); }
  },
};
const claude = {
  use: async n => n === 'assets' ? { upload: async b => ({ id: await Files.put(b) }) } :
    n === 'downloads' ? {
      save: async ({ filename, data }) => {
        const blob = data instanceof Blob ? data : new Blob([data]), a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      },
    } : null,
};

// ===== Utilities =====
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = (p = '') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad2 = n => String(n).padStart(2, '0');
const dayKey = (d = new Date()) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const parseDay = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDay = k => parseDay(k).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtAgo = t => {
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'gerade eben';
  if (s < 3600) return 'vor ' + Math.round(s / 60) + ' Min.';
  if (s < 86400) return 'vor ' + Math.round(s / 3600) + ' Std.';
  if (s < 86400 * 7) { const d = Math.max(1, Math.round(s / 86400)); return d === 1 ? 'vor 1 Tag' : 'vor ' + d + ' Tagen'; }
  return new Date(t).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
};
// deep equality that does not care about key order (the database may return keys in another order)
function same(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a == b;
  if (typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter(k => a[k] !== undefined), kb = Object.keys(b).filter(k => b[k] !== undefined);
  return ka.length === kb.length && ka.every(k => same(a[k], b[k]));
}
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const LS = {
  get(k, d) { try { const v = localStorage.getItem('lh.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('lh.' + k, JSON.stringify(v)); } catch { } }
};
const ICON = {
  pen: '<path d="M4 20l4-1L19 8a2.1 2.1 0 0 0-3-3L5 16Z"/><path d="M14 7l3 3"/>',
  hl: '<path d="m9 11-5 5v4h4l5-5"/><path d="m9 11 6-6 4 4-6 6Z"/><path d="M14 20h6"/>',
  eraser: '<path d="M7 20h13"/><path d="m4.5 15.5 9-9a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L12 18H7Z"/><path d="m9 11 5 5"/>',
  lasso: '<path d="M7 18c-2-1-4-3-4-6 0-4.4 4-8 9-8s9 3.6 9 8-4 7-9 7c-1.2 0-2.4-.2-3.4-.5"/><circle cx="7" cy="18.5" r="2"/><path d="M6 21c.5-1 1-1.6 1-2.5"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  hand: '<path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12m0-7.5a1.5 1.5 0 0 1 3 0V12m0-5.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-.5a6 6 0 0 1-4.9-2.6L3 14.5a1.5 1.5 0 0 1 2.4-1.8L8 15"/>',
  shape: '<circle cx="8" cy="8" r="4"/><rect x="12" y="12" width="8" height="8" rx="1.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  ai: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  move: '<path d="M12 3v18M3 12h18M7 7l-4 5 4 5M17 7l4 5-4 5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  page: '<path d="M6 3h9l4 4v14H6Z"/><path d="M15 3v4h4"/>',
  down: '<path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  up: '<path d="m6 15 6-6 6 6"/>', dn: '<path d="m6 9 6 6 6-6"/>',
  palette: '<path d="M12 21a9 9 0 1 1 9-9c0 2.5-2 3-3.5 3H15a2 2 0 0 0-1.4 3.4A1.6 1.6 0 0 1 12 21Z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10.5" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  book: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3Z"/><path d="M5 17a3 3 0 0 1 3-3h11"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  desk: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  scale: '<path d="M4 20 20 4M14 4h6v6"/>',
};
const ic = (n, sz) => `<svg class="i" viewBox="0 0 24 24"${sz ? ` style="width:${sz}px;height:${sz}px"` : ''}>${ICON[n] || ''}</svg>`;

let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms);
}

// ---- Modal & popover helpers (alert/confirm/prompt are blocked in artifacts) ----
let modalResolve = null, modalLock = false;
function openModal(html, { wide = false, onOpen, lock = false } = {}) {
  closePop(); modalLock = lock;
  $('#modalWrap').classList.remove('out');
  const m = $('#modal'); delete m.dataset.pid; m.className = wide ? 'wide' : ''; m.innerHTML = html;
  $('#modalWrap').hidden = false;
  onOpen && onOpen(m);
  const f = m.querySelector('[autofocus]'); f && setTimeout(() => f.focus(), 30);
  return m;
}
function closeModal(v) {
  $('#modalWrap').hidden = true; $('#modal').innerHTML = '';
  const r = modalResolve; modalResolve = null; r && r(v);
}
function askText(title, value = '', { label = 'Name', ok = 'Speichern', allowEmpty = false } = {}) {
  return new Promise(res => {
    modalResolve = res;
    const m = openModal(`<h2>${esc(title)}</h2><label class="field"><span>${esc(label)}</span><input id="mIn" value="${esc(value)}" autofocus></label><div class="mfoot"><button class="btn" data-x>Abbrechen</button><button class="btn pri" data-ok>${esc(ok)}</button></div>`);
    const go = () => closeModal(allowEmpty ? $('#mIn').value.trim() : ($('#mIn').value.trim() || null));
    m.querySelector('[data-ok]').onclick = go;
    m.querySelector('[data-x]').onclick = () => closeModal(null);
    $('#mIn').onkeydown = e => { if (e.key === 'Enter') go(); };
  });
}
function askConfirm(title, text, ok = 'Löschen') {
  return new Promise(res => {
    modalResolve = res;
    const m = openModal(`<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="mfoot"><button class="btn" data-x>Abbrechen</button><button class="btn pri" data-ok style="background:var(--red);color:#fff">${esc(ok)}</button></div>`);
    m.querySelector('[data-ok]').onclick = () => closeModal(true);
    m.querySelector('[data-x]').onclick = () => closeModal(false);
  });
}
$('#modalWrap').addEventListener('pointerdown', e => { if (e.target.id === 'modalWrap' && !modalLock) closeModal(null); });
// A progress window that cannot be dismissed by accident. Long jobs may go on in the background.
function progress(title, text, { background = false, extra = '' } = {}) {
  const id = uid('p');
  const m = openModal(`<h2>${esc(title)}</h2><p class="hint" data-t>${esc(text)}</p>${extra}<div class="bar2"><b></b></div>${background ? '<div class="mfoot"><button class="btn" data-bg>Im Hintergrund weiter</button></div>' : ''}`, { lock: true });
  m.dataset.pid = id;
  const here = () => $('#modal').dataset.pid === id;
  const bg = m.querySelector('[data-bg]'); if (bg) bg.onclick = () => { delete m.dataset.pid; closeModal(); toast('Läuft im Hintergrund weiter – du bekommst Bescheid'); };
  return {
    here, set(k, t) { if (!here()) return; if (k != null) m.querySelector('.bar2 b').style.width = Math.round(k * 100) + '%'; if (t) m.querySelector('[data-t]').textContent = t; },
    close() { if (here()) { delete m.dataset.pid; closeModal(); } },
  };
}

function openPop(anchor, html, setup) {
  const r = anchor.getBoundingClientRect();
  const p = $('#pop'); delete p.dataset.opts; p.innerHTML = html; p.hidden = false;
  const pw = p.offsetWidth, ph = p.offsetHeight;
  let x = r.left + r.width / 2 - pw / 2, y = r.bottom + 8;
  if (y + ph > innerHeight - 8) y = Math.max(8, r.top - ph - 8);
  p.scrollTop = 0;
  p.style.left = clamp(x, 8, Math.max(8, innerWidth - pw - 8)) + 'px'; p.style.top = y + 'px';
  setup && setup(p);
  return p;
}
function closePop() { const p = $('#pop'); delete p.dataset.opts; if (!p.hidden) { p.hidden = true; p.innerHTML = ''; } }
document.addEventListener('pointerdown', e => {
  const p = $('#pop');
  if (!p.hidden && !p.contains(e.target) && !e.target.closest('[data-keep-pop]')) closePop();
}, true);
function menu(anchor, items) {
  openPop(anchor, items.map((it, i) => it.h ? `<div class="ph">${esc(it.h)}</div>` :
    `<button class="mi${it.red ? ' red' : ''}" data-i="${i}">${it.icon ? ic(it.icon) : ''}${esc(it.label)}</button>`).join(''), p => {
      p.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { closePop(); items[+b.dataset.i].run(); });
    });
}

// Minimal, safe Markdown → HTML (escapes first, then adds a few tags).
function md(src) {
  const lines = esc(src).split('\n');
  let out = '', list = null;
  const inline = s => linkLaws(s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>').replace(/`([^`]+)`/g, '<code>$1</code>'));
  const close = () => { if (list) { out += `</${list}>`; list = null; } };
  for (const l of lines) {
    let m;
    if (m = l.match(/^\s*#{1,4}\s+(.*)/)) { close(); out += `<h4>${inline(m[1])}</h4>`; }
    else if (m = l.match(/^\s*[-•*]\s+(.*)/)) { if (list !== 'ul') { close(); out += '<ul>'; list = 'ul'; } out += `<li>${inline(m[1])}</li>`; }
    else if (m = l.match(/^\s*\d+[.)]\s+(.*)/)) { if (list !== 'ol') { close(); out += '<ol>'; list = 'ol'; } out += `<li>${inline(m[1])}</li>`; }
    else if (!l.trim()) { close(); }
    else { close(); out += `<p>${inline(l)}</p>`; }
  }
  close();
  return out;
}

// ===== Storage: offline-first cache (IndexedDB) + outbox, synced to the artifact database =====
const IDB = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res) => {
    try {
      const r = indexedDB.open('lernheft', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('docs'); d.createObjectStore('outbox'); };
      r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); res(r.result); }; r.onerror = () => res(null);
    } catch { res(null); }
  }));
  const tx = async (store, mode, fn) => {
    const d = await open(); if (!d) return undefined;
    return new Promise(res => {
      try {
        const t = d.transaction(store, mode); const s = t.objectStore(store);
        const r = fn(s); if (mode === 'readwrite' && t.commit) t.commit(); t.oncomplete = () => res(r && 'result' in r ? r.result : undefined); t.onerror = t.onabort = () => { if (mode === 'readwrite') Store.localFail(t.error); res(undefined); };
      } catch (e) { if (mode === 'readwrite') Store.localFail(e); res(undefined); }
    });
  };
  return {
    get: (st, k) => tx(st, 'readonly', s => s.get(k)),
    put: (st, k, v) => tx(st, 'readwrite', s => s.put(v, k)),
    del: (st, k) => tx(st, 'readwrite', s => s.delete(k)),
    async prefix(st, p) {
      const d = await open(); if (!d) return [];
      return new Promise(res => {
        const out = [];
        try {
          const t = d.transaction(st, 'readonly');
          const c = t.objectStore(st).openCursor(IDBKeyRange.bound(p, p + '￿'));
          c.onsuccess = () => { const cur = c.result; if (cur) { out.push([cur.key, cur.value]); cur.continue(); } };
          t.oncomplete = () => res(out); t.onerror = t.onabort = () => res(out);
        } catch { res(out); }
      });
    },
  };
})();

const Store = {
  db: null, mode: 'connecting', // connecting | online | local
  cache: new Map(),       // path -> data (null = deleted)
  pending: new Map(),     // path -> {body, at}
  inflight: new Set(),
  acked: new Map(),       // path -> time of the last confirmed own write
  justSaved(p) { const t = this.acked.get(p); return t && Date.now() - t < 5000; },
  listeners: new Map(),   // collectionPath or docPath -> Set(cb)
  errors: 0, statusCbs: new Set(), lastErr: '',

  async init() {
    // restore outbox (unsynced writes from earlier visits)
    for (const [k, v] of await IDB.prefix('outbox', '')) { this.pending.set(k, v); this.cache.set(k, v.body); }
    // the database can take a while on a slow connection: work locally meanwhile, connect as soon as it answers
    const use = APP.local ? Promise.resolve(null) : Promise.resolve().then(() => claude.use('db')).catch(() => null);
    const got = use.then(db => { if (db) this.connect(db); return db; });
    const quick = await Promise.race([got, sleep(12000).then(() => 'late')]);
    if (quick === 'late' || !quick) { if (!this.db) { this.mode = 'local'; this.emitStatus(); } }
    addEventListener('online', () => this.flush());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.flush(); });
  },
  waiting: new Set(),     // subscriptions that wait for the database
  connect(db) {
    this.db = db; this.mode = 'online'; this.emitStatus();
    const w = [...this.waiting]; this.waiting.clear(); w.forEach(f => f());
    this.flush();
  },
  whenDb(f) { if (this.db) f(); else if (!APP.local) this.waiting.add(f); },
  localFail(e) {
    if (this._lf && Date.now() - this._lf < 30000) return; this._lf = Date.now();
    console.warn('local storage', e);
    toast(APP.local ? 'Speichern fehlgeschlagen: Der Speicher auf diesem Gerät ist voll. Bitte Platz schaffen und eine Sicherung machen.' : 'Der Zwischenspeicher auf diesem Gerät ist voll. Lass die App online, bis alles synchronisiert ist.', 7000);
  },
  onStatus(cb) { this.statusCbs.add(cb); cb(this.status()); },
  status() {
    if (APP.local) return { k: 'ok', t: 'Auf diesem Gerät gespeichert' };
    if (this.mode === 'connecting') return { k: 'busy', t: 'Verbinde…' };
    if (this.mode === 'local') return { k: 'off', t: 'Nur auf diesem Gerät' };
    if (this.errors) return { k: 'off', t: 'Offline · ' + this.pending.size + ' warten' };
    let ref = 0; for (const v of this.pending.values()) if (v.refused) ref++;
    if (ref && ref === this.pending.size) return { k: 'off', t: ref + ' Seite(n) nur auf diesem Gerät' };
    if (this.pending.size) return { k: 'busy', t: 'Speichert…' };
    return { k: 'ok', t: 'Synchronisiert' };
  },
  emitStatus() { const s = this.status(); this.statusCbs.forEach(cb => cb(s)); },

  segs: p => p.split('/').length,
  parent(p) { return p.split('/').slice(0, -1).join('/'); },

  notify(path) {
    const col = this.parent(path);
    (this.listeners.get(path) || []).forEach(cb => cb());
    (this.listeners.get(col) || []).forEach(cb => cb());
  },

  // ---- writes ----
  set(path, body) {
    body = JSON.parse(JSON.stringify(body));
    this.cache.set(path, body); this.unsafe.set(path, body);
    IDB.put('docs', path, body).then(k => {
      if (k === undefined || this.unsafe.get(path) !== body) return;
      this.unsafe.delete(path); if (!this.unsafe.size && this.rescueOn) { this.rescueOn = false; try { localStorage.removeItem('lh.rescue'); } catch { } }
    });
    if (!APP.local) { const item = { body, at: Date.now() }; this.pending.set(path, item); IDB.put('outbox', path, item); }
    this.notify(path); this.emitStatus(); this.flush();
  },
  // Emergency copy for the case that the app is killed in the same moment: written at once, applied on the next start
  unsafe: new Map(), rescueOn: false,
  rescue() { if (this.unsafe.size) { this.rescueOn = true; LS.set('rescue', [...this.unsafe]); } },
  applyRescue() { const r = LS.get('rescue', null); if (!Array.isArray(r)) return; this.rescueOn = true; for (const [p, b] of r) if (b) this.set(p, b); },
  del(path) {
    this.unsafe.delete(path);
    this.cache.set(path, null); IDB.del('docs', path);
    if (!APP.local) { const item = { body: null, at: Date.now() }; this.pending.set(path, item); IDB.put('outbox', path, item); }
    this.notify(path); this.emitStatus(); this.flush();
  },
  get(path) { const v = this.cache.get(path); return v == null ? null : v; },
  isPending(path) { return this.pending.has(path); },

  flushT: null, backoff: 1500,
  flush() {
    if (!this.db) return;
    for (const [path, item] of this.pending) {
      if (this.inflight.size >= 6) break;               // a few at a time; the rest follows when these are done
      if (item.refused || this.inflight.has(path)) continue;
      this.inflight.add(path);
      let op;
      try { const ref = this.db.doc(path); op = item.body == null ? ref.delete() : ref.set(item.body); }
      catch (e) { op = Promise.reject({ code: 'invalid_argument', message: String(e) }); }
      op.then(() => {
        this.inflight.delete(path);
        const cur = this.pending.get(path);
        this.acked.set(path, Date.now());
        if (cur === item) { this.pending.delete(path); IDB.del('outbox', path); }
        this.errors = 0; this.backoff = 1500; this.emitStatus();
        if (this.pending.size) this.flush();
      }, e => {
        this.inflight.delete(path);
        if (this.pending.get(path) === item) { this.pending.delete(path); this.pending.set(path, item); } // let others go first
        const code = e && e.code;
        if (code === 'invalid_argument') {
          // never resend a body the store refuses, but keep it safe on this device and tell the person
          if (this.pending.get(path) === item) { if (item.body == null) { this.pending.delete(path); IDB.del('outbox', path); } else { item.refused = true; IDB.put('outbox', path, item); } }
          if (item.body != null) toast('Eine Seite konnte nicht synchronisiert werden (zu groß). Sie bleibt auf diesem Gerät gespeichert.', 6000);
          console.warn('refused', path, e);
        } else if (code === 'quota_exceeded') {
          this.errors++; toast('Speicher voll: ' + (e.message || ''), 5000);
        } else if (code === 'revoked' || code === 'not_granted') {
          this.mode = 'local'; this.db = null; // stays in the outbox and is sent on the next start
        } else {
          this.errors++;
          clearTimeout(this.flushT);
          this.flushT = setTimeout(() => this.flush(), this.backoff);
          this.backoff = Math.min(this.backoff * 2, 30000);
        }
        this.emitStatus();
      });
    }
    this.emitStatus();
  },

  // ---- reads: instant from local cache, then live from the database ----
  async loadPrefix(col) {
    const rows = await IDB.prefix('docs', col + '/');
    const n = this.segs(col) + 1;
    for (const [k, v] of rows) if (this.segs(k) === n && !this.cache.has(k)) this.cache.set(k, v);
  },
  listCol(col) {
    const n = this.segs(col) + 1, out = [];
    for (const [k, v] of this.cache) if (v && k.startsWith(col + '/') && this.segs(k) === n) out.push({ id: k.slice(col.length + 1), path: k, data: v });
    return out;
  },
  // Watch a collection. cb(list, {fresh}) is called with local data first, then on every change.
  watchCol(col, cb) {
    let fresh = false, dead = false;
    const fire = () => !dead && cb(this.listCol(col), { fresh });
    const set = this.listeners.get(col) || new Set(); set.add(fire); this.listeners.set(col, set);
    this.loadPrefix(col).then(fire);
    let unsub = null;
    const sub = () => {
      if (!this.db || dead) return;
      try {
        let last = null, late = 0;
        const take = snap => {
          last = snap; let defer = false;
          const seen = new Set();
          for (const d of snap.docs) {
            const p = col + '/' + d.id; seen.add(p);
            if (this.pending.has(p)) continue;
            const data = d.data();
            if (!same(this.cache.get(p), data)) {
              // an answer that was on its way while we saved: do not let it undo what was just written
              const old = this.cache.get(p), ts = d => (d && (d.updated || d.at)) || 0;
              if (this.justSaved(p) && ts(data) <= ts(old)) { defer = true; continue; }
              const c = clone(data); this.cache.set(p, c); IDB.put('docs', p, c); }
          }
          if (!snap.metadata.fromCache) {
            fresh = true;
            const n = this.segs(col) + 1;
            for (const k of [...this.cache.keys()]) if (k.startsWith(col + '/') && this.segs(k) === n && !seen.has(k) && !this.pending.has(k)) { if (this.cache.get(k) && this.justSaved(k)) { defer = true; continue; } this.cache.delete(k); IDB.del('docs', k); }
          }
          clearTimeout(late); if (defer) late = setTimeout(() => !dead && take(last), 5200);
          fire();
        };
        unsub = this.db.collection(col).onSnapshot(take, err => { console.warn('watch error', col, err); if (err && !['revoked', 'not_granted', 'invalid_argument'].includes(err.code)) setTimeout(sub, 6000); });
      } catch (e) { console.warn(e); }
    };
    this.whenDb(sub);
    return () => { dead = true; set.delete(fire); this.waiting.delete(sub); unsub && unsub(); };
  },
  watchDoc(path, cb) {
    let dead = false;
    const fire = () => !dead && cb(this.get(path));
    const set = this.listeners.get(path) || new Set(); set.add(fire); this.listeners.set(path, set);
    (this.cache.has(path) ? Promise.resolve() : IDB.get('docs', path).then(v => { if (v !== undefined && !this.cache.has(path)) this.cache.set(path, v); })).then(fire);
    let unsub = null;
    const sub = () => {
      if (!this.db || dead) return;
      try {
        unsub = this.db.doc(path).onSnapshot(s => {
          if (this.pending.has(path)) return;
          const data = s.exists ? clone(s.data()) : null;
          if (!s.exists && s.metadata.fromCache) return;
          if (!same(this.cache.get(path) ?? null, data)) {
            this.cache.set(path, data); data ? IDB.put('docs', path, data) : IDB.del('docs', path);
          }
          fire();
        }, err => { console.warn('doc watch', path, err); if (err && !['revoked', 'not_granted', 'invalid_argument'].includes(err.code)) setTimeout(sub, 6000); });
      } catch (e) { console.warn(e); }
    };
    this.whenDb(sub);
    return () => { dead = true; set.delete(fire); this.waiting.delete(sub); unsub && unsub(); };
  },
  // one-off read of a collection (used for search and day review)
  async readCol(col) {
    await this.loadPrefix(col);
    if (this.db) {
      try {
        const snap = await Promise.race([this.db.collection(col).get(), sleep(10000).then(() => null)]);
        if (snap) for (const d of snap.docs) {
          const p = col + '/' + d.id;
          if (!this.pending.has(p)) { const data = clone(d.data()); this.cache.set(p, data); IDB.put('docs', p, data); }
        }
      } catch (e) { console.warn(e); }
    }
    return this.listCol(col);
  },
  async readDoc(path) {
    if (!this.cache.has(path)) { const v = await IDB.get('docs', path); if (v !== undefined) this.cache.set(path, v); }
    if (this.db && !this.pending.has(path)) {
      try {
        const s = await Promise.race([this.db.doc(path).get(), sleep(10000).then(() => null)]);
        if (s && !this.pending.has(path)) { const d = s.exists ? clone(s.data()) : null; if (s.exists || !s.metadata.fromCache) { this.cache.set(path, d); d ? IDB.put('docs', path, d) : IDB.del('docs', path); } }
      } catch (e) { console.warn(e); }
    }
    return this.get(path);
  },
};

// ===== Paper templates (vector SVG, crisp at every zoom) =====
// Page units: A4 width = 1000 units = 210 mm  →  1 mm = 4.7619 units
const MM = 1000 / 210;
const PAPER_COLORS = {
  white: { bg: '#ffffff', line: '#cfd7dd', strong: '#a9b6bf', name: 'Weiß' },
  warm: { bg: '#fcfaf4', line: '#ddd6c6', strong: '#c2b8a2', name: 'Papier' },
  mint: { bg: '#f3fbf6', line: '#c6e4d2', strong: '#94c8a8', name: 'Mint' },
  dark: { bg: '#1d2124', line: '#353c41', strong: '#4c565c', name: 'Dunkel' },
};
// The selectable templates; the four grid variants are the "Karo"-proposals.
const PAPERS = [
  { t: 'grid', mm: 4, name: 'Karo fein', sub: '4 mm – viel Platz' },
  { t: 'grid', mm: 5, name: 'Karo Standard', sub: '5 mm – wie im Collegeblock' },
  { t: 'grid', mm: 7, name: 'Karo groß', sub: '7 mm – für große Schrift' },
  { t: 'smart', mm: 5, name: 'Karo Smart', sub: '5 mm + 1-cm-Raster, ideal für Tabellen' },
  { t: 'dots', mm: 5, name: 'Punktraster', sub: '5 mm Punkte, ruhig' },
  { t: 'lined', mm: 8, name: 'Liniert', sub: '8 mm mit Rand' },
  { t: 'cornell', mm: 8, name: 'Cornell', sub: 'Stichworte · Notizen · Fazit' },
  { t: 'vocab', mm: 9, name: 'Vokabeln', sub: 'Wort · Übersetzung · Beispiel' },
  { t: 'blank', mm: 5, name: 'Blanko', sub: 'Ohne Linien' },
];
const paperKey = p => `${p.t}|${p.mm || 5}|${p.c || 'white'}|${p.w || 1000}|${p.h || 1414}`;
const paperCache = new Map();
function paperSVG(p, W = 1000, H = 1414) {
  const C = PAPER_COLORS[p.c] || PAPER_COLORS.white;
  const step = (p.mm || 5) * MM;
  const L = C.line, S = C.strong;
  let body = '';
  const sw = 0.9;
  const gridLines = (x0, y0, x1, y1, st, col, w) => {
    let d = '';
    for (let x = x0; x <= x1 + 0.01; x += st) d += `M${x.toFixed(2)} ${y0}V${y1}`;
    for (let y = y0; y <= y1 + 0.01; y += st) d += `M${x0} ${y.toFixed(2)}H${x1}`;
    return `<path d="${d}" stroke="${col}" stroke-width="${w}" fill="none"/>`;
  };
  // Grid area: full page with a small margin, aligned so lines end on the page edge evenly
  const gx0 = ((W % step) / 2), gy0 = ((H % step) / 2);
  switch (p.t) {
    case 'grid': body = gridLines(gx0, gy0, W - gx0, H - gy0, step, L, sw); break;
    case 'smart': body = gridLines(gx0, gy0, W - gx0, H - gy0, step, L, 0.7) + gridLines(gx0, gy0, W - gx0, H - gy0, step * 2, S, 1.2); break;
    case 'dots': {
      let d = '';
      for (let x = gx0; x <= W; x += step) for (let y = gy0; y <= H; y += step) d += `M${x.toFixed(1)} ${y.toFixed(1)}h0`;
      body = `<path d="${d}" stroke="${S}" stroke-width="2.4" stroke-linecap="round"/>`; break;
    }
    case 'lined': {
      let d = ''; for (let y = 130; y < H - 40; y += step) d += `M0 ${y.toFixed(1)}H${W}`;
      body = `<path d="${d}" stroke="${L}" stroke-width="1.1"/><path d="M118 0V${H}" stroke="#f0a2a2" stroke-width="1.3"/>`; break;
    }
    case 'cornell': {
      let d = ''; for (let y = 160; y < H - 300; y += step) d += `M300 ${y.toFixed(1)}H${W}`;
      body = `<path d="${d}" stroke="${L}" stroke-width="1"/><path d="M0 120H${W}M290 120V${H - 280}M0 ${H - 280}H${W}" stroke="${S}" stroke-width="2"/>` +
        `<text x="24" y="150" font-family="Inter,sans-serif" font-size="17" fill="${S}">Stichworte</text><text x="314" y="150" font-family="Inter,sans-serif" font-size="17" fill="${S}">Notizen</text><text x="24" y="${H - 248}" font-family="Inter,sans-serif" font-size="17" fill="${S}">Zusammenfassung</text>`;
      break;
    }
    case 'vocab': {
      const cols = [0, 320, 640], top = 110; let d = '';
      for (let y = top; y < H - 40; y += step) d += `M0 ${y.toFixed(1)}H${W}`;
      body = `<path d="${d}" stroke="${L}" stroke-width="1"/><path d="M320 ${top - 50}V${H - 40}M640 ${top - 50}V${H - 40}M0 ${top}H${W}" stroke="${S}" stroke-width="1.8"/>` +
        ['Wort', 'Übersetzung', 'Beispielsatz'].map((h, i) => `<text x="${cols[i] + 14}" y="${top - 14}" font-family="Inter,sans-serif" font-size="17" font-weight="600" fill="${S}">${h}</text>`).join('');
      break;
    }
    default: body = '';
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><rect width="${W}" height="${H}" fill="${C.bg}"/>${body}</svg>`;
}
function paperURL(p, W = 1000, H = 1414) {
  const k = paperKey({ ...p, w: W, h: H });
  if (!paperCache.has(k)) paperCache.set(k, "url('data:image/svg+xml;charset=utf-8," + encodeURIComponent(paperSVG(p, W, H)).replace(/'/g, '%27') + "')");
  return paperCache.get(k);
}
const paperImgCache = new Map();
function paperImage(p, W, H) {
  const k = paperKey({ ...p, w: W, h: H });
  if (paperImgCache.has(k)) return paperImgCache.get(k);
  const pr = new Promise(res => {
    const img = new Image();
    img.onload = () => res(img); img.onerror = () => res(null);
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(paperSVG(p, W, H));
  });
  paperImgCache.set(k, pr); return pr;
}
// small previews get stronger lines, otherwise the grid is invisible at that size
const previewURL = p => "url('data:image/svg+xml;charset=utf-8," + encodeURIComponent(paperSVG(p).replace(/stroke-width="([\d.]+)"/g, (m, w) => `stroke-width="${(w * 4).toFixed(1)}"`).replace(/font-size="(\d+)"/g, (m, w) => `font-size="${w * 2.4}"`)).replace(/'/g, '%27') + "')";
function paperPicker(cur, onPick, color) {
  return `<div class="papers">${PAPERS.map((p, i) => `<button class="paperOpt${cur.t === p.t && (cur.mm || 5) === p.mm ? ' on' : ''}" data-p="${i}"><span class="pv" style="background-image:${previewURL({ ...p, c: color || cur.c })}"></span><b>${esc(p.name)}</b><small>${esc(p.sub)}</small></button>`).join('')}</div>`;
}

// ===== Ink: compact codec, stroke geometry, rendering =====
// A stroke: {id, t:'pen'|'hl', c:'#rrggbb', w:number, pts:[x,y,p, x,y,p, ...]} in page units, p in 0..1
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64I = Object.fromEntries([...B64].map((c, i) => [c, i]));
function encInts(arr) {
  let s = '';
  for (let v of arr) {
    v = v < 0 ? (-v * 2 - 1) : v * 2; // zigzag
    do { let b = v & 31; v = Math.floor(v / 32); if (v > 0) b |= 32; s += B64[b]; } while (v > 0);
  }
  return s;
}
function decInts(s) {
  const out = []; let v = 0, sh = 1;
  for (let i = 0; i < s.length; i++) {
    const b = B64I[s[i]]; v += (b & 31) * sh;
    if (b & 32) sh *= 32; else { out.push(v % 2 ? -(v + 1) / 2 : v / 2); v = 0; sh = 1; }
  }
  return out;
}
function encodeStroke(s) {
  const q = []; let px = 0, py = 0, pp = 0;
  for (let i = 0; i < s.pts.length; i += 3) {
    const x = Math.round(s.pts[i] * 10), y = Math.round(s.pts[i + 1] * 10), p = Math.round(s.pts[i + 2] * 63);
    q.push(x - px, y - py, p - pp); px = x; py = y; pp = p;
  }
  return `${s.id}|${s.t}|${s.c.replace('#', '')}|${+s.w.toFixed(2)}|${encInts(q)}`;
}
function decodeStroke(str) {
  try {
    const [id, t, c, w, d] = str.split('|');
    const q = decInts(d), pts = []; let x = 0, y = 0, p = 0;
    for (let i = 0; i + 2 < q.length; i += 3) { x += q[i]; y += q[i + 1]; p += q[i + 2]; pts.push(x / 10, y / 10, p / 63); }
    return finalizeStroke({ id, t, c: '#' + c, w: +w, pts });
  } catch { return null; }
}
function finalizeStroke(s) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (let i = 0; i < s.pts.length; i += 3) { const x = s.pts[i], y = s.pts[i + 1]; if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y; }
  const r = s.w;
  s.bb = [a - r, b - r, c + r, d + r]; s._path = null; s._caps = null; s._enc = null;
  return s;
}
const encLen = s => (s._enc || (s._enc = encodeStroke(s))).length;

// Width at a point: pen uses pressure; highlighter constant
const radiusAt = (s, p) => s.t === 'hl' ? s.w / 2 : s.w * (0.28 + 0.72 * p) / 2;

// Build a filled outline Path2D for a stroke (variable width, round caps)
function strokePath(s) {
  if (s._path) return s._path;
  const P = s.pts, n = P.length / 3, path = new Path2D();
  if (n === 0) return path;
  if (s.t === 'hl') {
    path.moveTo(P[0], P[1]);
    if (n === 1) path.lineTo(P[0] + 0.1, P[1]);
    for (let i = 1; i < n - 1; i++) { const mx = (P[i * 3] + P[i * 3 + 3]) / 2, my = (P[i * 3 + 1] + P[i * 3 + 4]) / 2; path.quadraticCurveTo(P[i * 3], P[i * 3 + 1], mx, my); }
    if (n > 1) path.lineTo(P[(n - 1) * 3], P[(n - 1) * 3 + 1]);
    s._path = path; return path;
  }
  if (n === 1) { path.arc(P[0], P[1], radiusAt(s, P[2]), 0, Math.PI * 2); s._path = path; return path; }
  const L = [], R = [];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let dx = P[b * 3] - P[a * 3], dy = P[b * 3 + 1] - P[a * 3 + 1];
    const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
    const r = radiusAt(s, P[i * 3 + 2]);
    L.push(P[i * 3] - dy * r, P[i * 3 + 1] + dx * r); R.push(P[i * 3] + dy * r, P[i * 3 + 1] - dx * r);
  }
  const curve = (A) => {
    for (let i = 2; i < A.length - 2; i += 2) path.quadraticCurveTo(A[i], A[i + 1], (A[i] + A[i + 2]) / 2, (A[i + 1] + A[i + 3]) / 2);
    path.lineTo(A[A.length - 2], A[A.length - 1]);
  };
  path.moveTo(L[0], L[1]); curve(L);
  const ex = P[(n - 1) * 3], ey = P[(n - 1) * 3 + 1];
  const rl = [...R].reverse(); const RR = []; for (let i = 0; i < rl.length; i += 2) RR.push(rl[i + 1], rl[i]);
  path.lineTo(RR[0], RR[1]); curve(RR);
  path.closePath();
  // round caps + joints (circles) make sharp turns and pressure changes clean
  const caps = new Path2D();
  const capR0 = radiusAt(s, P[2]), capR1 = radiusAt(s, P[(n - 1) * 3 + 2]);
  caps.moveTo(P[0] + capR0, P[1]); caps.arc(P[0], P[1], capR0, 0, Math.PI * 2);
  caps.moveTo(ex + capR1, ey); caps.arc(ex, ey, capR1, 0, Math.PI * 2);
  for (let i = 1; i < n - 1; i++) {
    const ax = P[i * 3] - P[i * 3 - 3], ay = P[i * 3 + 1] - P[i * 3 - 2], bx = P[i * 3 + 3] - P[i * 3], by = P[i * 3 + 4] - P[i * 3 + 1];
    const cos = (ax * bx + ay * by) / ((Math.hypot(ax, ay) * Math.hypot(bx, by)) || 1);
    if (cos < 0.4) { const r = radiusAt(s, P[i * 3 + 2]); caps.moveTo(P[i * 3] + r, P[i * 3 + 1]); caps.arc(P[i * 3], P[i * 3 + 1], r, 0, Math.PI * 2); }
  }
  s._caps = caps; s._path = path; return path;
}
let hlTmp = null;
// cw/ch: canvas size in pixels, r: pixels per page unit, ox/oy: page point at the canvas origin
function drawStrokes(ctx, strokes, cw, ch, r, ox = 0, oy = 0) {
  // highlighter first (multiplied underneath), then ink
  const hls = strokes.filter(s => s.t === 'hl');
  if (hls.length) {
    if (!hlTmp) hlTmp = document.createElement('canvas');
    if (hlTmp.width < cw || hlTmp.height < ch) { hlTmp.width = cw; hlTmp.height = ch; }
    const t = hlTmp.getContext('2d');
    t.setTransform(1, 0, 0, 1, 0, 0); t.clearRect(0, 0, cw, ch); t.setTransform(r, 0, 0, r, -ox * r, -oy * r);
    t.lineCap = 'round'; t.lineJoin = 'round';
    for (const s of hls) { t.strokeStyle = s.c; t.lineWidth = s.w; t.stroke(strokePath(s)); }
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 0.42; ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(hlTmp, 0, 0, cw, ch, 0, 0, cw, ch); ctx.restore();
  }
  for (const s of strokes) if (s.t !== 'hl') fillPen(ctx, s);
}
function drawOneStroke(ctx, s, r) {
  if (s.t === 'hl') {
    ctx.save(); ctx.globalAlpha = 0.42; ctx.globalCompositeOperation = 'multiply';
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = s.c; ctx.lineWidth = s.w; ctx.stroke(strokePath(s)); ctx.restore();
  } else fillPen(ctx, s);
}
function fillPen(ctx, s) { ctx.fillStyle = s.c; ctx.fill(strokePath(s)); if (s._caps) ctx.fill(s._caps); }
function wrapText(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const w of para.split(/(\s+)/)) {
      const t = line + w;
      if (ctx.measureText(t).width > maxW && line.trim()) { out.push(line.trimEnd()); line = w.trimStart(); }
      else line = t;
    }
    out.push(line);
  }
  return out;
}
function drawTexts(ctx, texts, skipId) {
  for (const t of texts || []) {
    if (t.id === skipId) continue;
    ctx.fillStyle = t.c || '#111418';
    ctx.font = `${t.b ? 600 : 400} ${t.s || 22}px Inter, system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    const lh = (t.s || 22) * 1.3;
    wrapText(ctx, t.t, t.w || 400).forEach((l, i) => ctx.fillText(l, t.x, t.y + i * lh));
  }
}
function textBox(t) {
  const c = textBox.c || (textBox.c = document.createElement('canvas').getContext('2d'));
  c.font = `${t.b ? 600 : 400} ${t.s || 22}px Inter, system-ui, sans-serif`;
  const lines = wrapText(c, t.t, t.w || 400);
  return [t.x, t.y, t.x + (t.w || 400), t.y + lines.length * (t.s || 22) * 1.3];
}

// ---- geometry helpers ----
function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0; t = clamp(t, 0, 1);
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function strokeHit(s, x, y, rad) {
  const b = s.bb; if (x < b[0] - rad || x > b[2] + rad || y < b[1] - rad || y > b[3] + rad) return false;
  const P = s.pts, lim = rad + (s.t === 'hl' ? s.w / 2 : s.w / 2);
  if (P.length === 3) return Math.hypot(P[0] - x, P[1] - y) <= lim;
  for (let i = 0; i + 5 < P.length; i += 3) if (distToSeg(x, y, P[i], P[i + 1], P[i + 3], P[i + 4]) <= lim) return true;
  return false;
}
function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// Split a stroke where it is touched by the precise eraser; returns new pieces (or null if untouched)
function splitStroke(s, x, y, rad) {
  if (!strokeHit(s, x, y, rad)) return null;
  // straight lines have only a few points: add some near the eraser, so it cuts exactly where it touches
  const src = s.pts, P = [], gap = Math.max(0.8, rad * 0.4);
  for (let i = 0; i < src.length; i += 3) {
    if (i) {
      const ax = src[i - 3], ay = src[i - 2], ap = src[i - 1], d = Math.hypot(src[i] - ax, src[i + 1] - ay);
      if (d > gap && distToSeg(x, y, ax, ay, src[i], src[i + 1]) <= rad * 2 + s.w) { const n = Math.min(400, Math.ceil(d / gap)); for (let k = 1; k < n; k++) P.push(ax + (src[i] - ax) * k / n, ay + (src[i + 1] - ay) * k / n, ap + (src[i + 2] - ap) * k / n); }
    }
    P.push(src[i], src[i + 1], src[i + 2]);
  }
  const pieces = []; let cur = [], cut = false;
  for (let i = 0; i < P.length; i += 3) {
    if (Math.hypot(P[i] - x, P[i + 1] - y) <= rad + s.w * 0.3) { cut = true; if (cur.length >= 6) pieces.push(cur); cur = []; }
    else cur.push(P[i], P[i + 1], P[i + 2]);
  }
  if (!cut) return null;
  if (cur.length >= 6) pieces.push(cur);
  return pieces.map(pts => finalizeStroke({ id: uid('s'), t: s.t, c: s.c, w: s.w, pts }));
}

// ---- shape assist: hold at the end of a stroke to straighten it ----
function snapAngle(x0, y0, x1, y1) {
  // pull nearly horizontal / vertical lines exactly straight (tables!)
  const ang = Math.atan2(y1 - y0, x1 - x0) * 180 / Math.PI, a = Math.abs(ang);
  if (a < 7 || a > 173) return [x1, y0];
  if (Math.abs(a - 90) < 7) return [x0, y1];
  return [x1, y1];
}
function linePts(ax, ay, bx, by, p) { const o = []; for (let i = 0; i <= 8; i++) o.push(ax + (bx - ax) * i / 8, ay + (by - ay) * i / 8, p); return o; }
function recognizeShape(s, opts = {}) {
  const P = s.pts, n = P.length / 3; if (n < 4) return null;
  const x0 = P[0], y0 = P[1], x1 = P[(n - 1) * 3], y1 = P[(n - 1) * 3 + 1];
  let len = 0; for (let i = 3; i < P.length; i += 3) len += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2]);
  if (len < 18) return null;
  const chord = Math.hypot(x1 - x0, y1 - y0);
  let maxDev = 0, pSum = 0; for (let i = 0; i < P.length; i += 3) { maxDev = Math.max(maxDev, distToSeg(P[i], P[i + 1], x0, y0, x1, y1)); pSum += P[i + 2]; }
  const p = clamp(pSum / n, 0.35, 0.8);
  const mk = pts => finalizeStroke({ id: s.id, t: s.t, c: s.c, w: s.w, pts });
  const line = (ax, ay, bx, by, steps = 2) => { const o = []; for (let i = 0; i <= steps; i++) o.push(ax + (bx - ax) * i / steps, ay + (by - ay) * i / steps, p); return o; };
  // a shaky but basically straight stroke → straight line
  if (maxDev < Math.max(12, chord * 0.14) && chord > len * 0.7) {
    const [bx, by] = snapAngle(x0, y0, x1, y1);
    const r = mk(linePts(x0, y0, bx, by, p)); r.line = { x0, y0, p }; return r;
  }
  if (!opts.shapes) return null;
  if (chord < len * 0.18) { // closed shape
    const b = finalizeStroke({ pts: P.slice(), w: 0 }).bb, w = b[2] - b[0], h = b[3] - b[1];
    if (w < 10 || h < 10) return null;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    // compare fit: rectangle points are far from the ellipse near corners
    let ell = 0, rect = 0;
    for (let i = 0; i < P.length; i += 3) {
      const dx = (P[i] - cx) / (w / 2), dy = (P[i + 1] - cy) / (h / 2);
      ell += Math.abs(Math.hypot(dx, dy) - 1);
      rect += Math.min(Math.abs(Math.abs(dx) - 1), Math.abs(Math.abs(dy) - 1));
    }
    if (ell < rect * 0.9) {
      const o = []; for (let i = 0; i <= 64; i++) { const a = i / 64 * Math.PI * 2; o.push(cx + Math.cos(a) * w / 2, cy + Math.sin(a) * h / 2, p); }
      return mk(o);
    }
    return mk([...line(b[0], b[1], b[2], b[1], 6), ...line(b[2], b[1], b[2], b[3], 6).slice(3), ...line(b[2], b[3], b[0], b[3], 6).slice(3), ...line(b[0], b[3], b[0], b[1], 6).slice(3)]);
  }
  return null;
}

// ===== Data model =====
// app/folders        {list:[{id,name,color}]}
// notebooks/<nb>     {title, folder, color, paper, pages:[pgId], created, updated, pdf?}
// notebooks/<nb>/pages/<pg>          {w,h,paper,pdf?:{a,u,p},texts:[],ocr,ocrAt,updated,created}
// notebooks/<nb>/pages/<pg>/ink/<c>  {s:[encodedStroke], at}
// activity/<YYYY-MM-DD>  {items:[{nb,pg,t}]}
// journal/<YYYY-MM-DD>   {title, summary, terms, laws, questions, open, pages, at}
// laws/<id>              {law, par, note, at}
const COVERS = ['#b8f5d0', '#bfe3ff', '#ffd9c2', '#e3d7ff', '#fff1a8', '#ffd3dc', '#d6e8cf', '#dfe3e6', '#ffc9a3', '#c8f0ff'];
const D = {
  folders: [], notebooks: new Map(), ready: false, fresh: false, cbs: new Set(),
  onChange(cb) { this.cbs.add(cb); },
  emit() { this.cbs.forEach(cb => cb()); },
  start() {
    Store.watchDoc('app/folders', v => { this.folders = (v && v.list) || []; this.emit(); });
    Store.watchCol('notebooks', (list, meta) => {
      this.notebooks = new Map(list.map(r => [r.id, { id: r.id, ...r.data }]));
      this.ready = true; if (meta.fresh) this.fresh = true; this.emit();
    });
  },
  // make sure the module list is really known before it is written back (a new device starts empty)
  async syncFolders() { const v = await Store.readDoc('app/folders'); if (v && v.list) this.folders = v.list; },
  saveFolders() { Store.set('app/folders', { list: this.folders }); },
  addFolder(name, color) { const f = { id: uid('f'), name, color: color || COVERS[this.folders.length % COVERS.length] }; this.folders = [...this.folders, f]; this.saveFolders(); return f; },
  nb(id) { return this.notebooks.get(id); },
  saveNb(nb) {
    const { id, ...body } = nb; body.updated = Date.now();
    this.notebooks.set(id, { ...nb, updated: body.updated });
    Store.set('notebooks/' + id, body);
  },
  createNotebook({ title, folder, color, paper, pages = 1, w = 1000, h = 1414 }) {
    const id = uid('nb'), now = Date.now();
    const pgIds = [];
    for (let i = 0; i < pages; i++) {
      const pg = uid('pg'); pgIds.push(pg);
      Store.set(`notebooks/${id}/pages/${pg}`, { w, h, paper, texts: [], created: now, updated: now });
    }
    const nb = { id, title, folder: folder || null, color: color || COVERS[0], paper, pages: pgIds, created: now, updated: now };
    this.saveNb(nb); return nb;
  },
  deleteNotebook(id) {
    const nb = this.nb(id); if (!nb) return;
    for (const pg of nb.pages || []) {
      const base = `notebooks/${id}/pages/${pg}`;
      Store.readCol(base + '/ink').then(list => list.forEach(r => Store.del(r.path)));
      Store.del(base);
    }
    this.notebooks.delete(id); Store.del('notebooks/' + id);
    if (Store.get('overviews/' + id)) Store.del('overviews/' + id); else Store.readDoc('overviews/' + id).then(v => v && Store.del('overviews/' + id));
    this.emit();
  },
  // record that a page was edited today (for the day review)
  touchDay: dayKey(), touched: new Set(LS.get('touched.' + dayKey(), [])),
  touch(nb, pg) {
    const k = dayKey(), key = nb + '/' + pg;
    if (k !== this.touchDay) { this.touchDay = k; this.touched = new Set(LS.get('touched.' + k, [])); } // app stayed open past midnight
    if (this.touched.has(key)) return;
    this.touched.add(key); LS.set('touched.' + k, [...this.touched]);
    const path = 'activity/' + k;
    Store.readDoc(path).then(v => {
      const items = (v && v.items) || [];
      if (!items.some(i => i.nb === nb && i.pg === pg)) Store.set(path, { items: [...items, { nb, pg, t: Date.now() }] });
    });
  },
};

// ===== A loaded page (strokes split into chunks of ≤ ~80 KB) =====
const CHUNK_MAX = 80000;
// every device writes new strokes into its own chunks, so two devices can never overwrite each other's writing
const DEVID = LS.get('devid', null) || (() => { const v = Math.random().toString(36).slice(2, 7); LS.set('devid', v); return v; })();
class Page {
  constructor(nbId, id, meta) {
    this.nb = nbId; this.id = id; this.meta = meta || { w: 1000, h: 1414, paper: { t: 'grid', mm: 5, c: 'white' }, texts: [] };
    this.strokes = []; this.chunkAt = {}; this.dirty = new Set(); this.saveT = null; this.unsub = null;
    this.loaded = false; this.onUpdate = null;
    this.ghost = !meta; // true until the real page data has arrived: nothing may be written before that
  }
  get base() { return `notebooks/${this.nb}/pages/${this.id}`; }
  get w() { return this.meta.w || 1000; } get h() { return this.meta.h || 1414; }
  load() {
    if (this.unsub) return;
    this.unsub = Store.watchCol(this.base + '/ink', (list) => {
      let changed = false;
      const local = new Map(); // keep local strokes of chunks that are dirty or pending
      for (const s of this.strokes) if (this.dirty.has(s.ch) || Store.isPending(this.base + '/ink/' + s.ch)) { (local.get(s.ch) || local.set(s.ch, []).get(s.ch)).push(s); }
      const next = [];
      const seenCh = new Set();
      for (const r of list.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))) {
        seenCh.add(r.id);
        if (local.has(r.id)) { next.push(...local.get(r.id)); local.delete(r.id); continue; }
        if (this.chunkAt[r.id] === r.data.at && this.loaded) { next.push(...this.strokes.filter(s => s.ch === r.id)); continue; }
        this.chunkAt[r.id] = r.data.at; changed = true;
        for (const e of r.data.s || []) { const s = decodeStroke(e); if (s) { s.ch = r.id; s._enc = e; next.push(s); } }
      }
      for (const arr of local.values()) next.push(...arr);
      for (const ch of Object.keys(this.chunkAt)) if (!seenCh.has(ch) && !next.some(s => s.ch === ch)) delete this.chunkAt[ch]; // gone for now: load it afresh if it returns
      if (this.strokes.length !== next.length) changed = true;
      this.strokes = next; this.loaded = true;
      if (changed || !this._first) { this._first = true; this.onUpdate && this.onUpdate(this); }
    });
  }
  unload() { this.flushNow(); this.unsub && this.unsub(); this.unsub = null; }
  chunkFor() {
    const sizes = {};
    for (const s of this.strokes) sizes[s.ch] = (sizes[s.ch] || 0) + encLen(s);
    if (this.ownCh && (sizes[this.ownCh] || 0) < CHUNK_MAX) return this.ownCh;
    if (this.loaded) {
      const mine = Object.keys(sizes).filter(c => c.endsWith('-' + DEVID)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
      if (mine && sizes[mine] < CHUNK_MAX) return this.ownCh = mine;
    }
    // a name nobody has used before, even if older parts of this page are still loading
    return this.ownCh = 'c' + Math.max(Date.now(), (Page.lastCh || 0) + 1).toString() + '-' + DEVID;
  }
  addStrokes(list) {
    let ch = null, room = 0;
    for (const s of list) {
      if (!s.ch) {
        const n = encLen(s);
        if (!ch || room < n) { ch = this.chunkFor(); Page.lastCh = Math.max(Page.lastCh || 0, parseInt(ch.slice(1)) || 0); room = CHUNK_MAX - this.strokes.reduce((a, q) => a + (q.ch === ch ? encLen(q) : 0), 0); if (room <= 0) room = n; }
        s.ch = ch; room -= n;
      }
      this.strokes.push(s); this.dirty.add(s.ch);
    }
    this.changed();
  }
  removeStrokes(ids) { const set = new Set(ids); this.strokes = this.strokes.filter(s => { if (set.has(s.id)) { this.dirty.add(s.ch); return false; } return true; }); this.changed(); }
  touchStrokes(list) { for (const s of list) { s._path = null; s._caps = null; s._enc = null; finalizeStroke(s); this.dirty.add(s.ch); } this.changed(); }
  changed() {
    D.touch(this.nb, this.id);
    clearTimeout(this.saveT); this.saveT = setTimeout(() => this.flushNow(), APP.local ? 300 : 700);
    Ed.markSaving && Ed.markSaving();
  }
  flushNow() {
    clearTimeout(this.saveT);
    if (!this.dirty.size || this.dead) return;
    for (const ch of this.dirty) {
      const arr = this.strokes.filter(s => s.ch === ch).map(s => s._enc || (s._enc = encodeStroke(s)));
      const at = Date.now(); this.chunkAt[ch] = at;
      if (arr.length) Store.set(`${this.base}/ink/${ch}`, { s: arr, at });
      else Store.del(`${this.base}/ink/${ch}`);
    }
    this.dirty.clear();
    this.meta.updated = Date.now();
    this.saveMeta(true);
  }
  saveMeta(quiet) {
    if (this.ghost || this.dead) return; // never overwrite a page whose data is not known yet, or bring back a deleted one
    this.meta.updated = Date.now(); const m = { ...this.meta };
    Store.set(this.base, m);
    if (!quiet) D.touch(this.nb, this.id);
  }
}

// ===== Editor =====
const DEF_CFG = {
  pen: { c: '#111418', w: 2.2, colors: ['#111418', '#1f5fd1', '#d33a3a', '#188a55'], widths: [1.4, 2.2, 3.6] },
  hl: { c: '#ffe14d', w: 18, colors: ['#ffe14d', '#7ff0b0', '#ff9ccf', '#8fd3ff'], widths: [10, 18, 28] },
  eraser: { mode: 'stroke', size: 14, hlOnly: false },
  text: { c: '#111418', s: 22 },
  shape: true, pressure: true,
};
const DEV = Object.assign({ input: 'auto', hand: 'right', palm: 34, smooth: 0.35, penSeen: false, holdMs: 1000, shapesAll: false }, LS.get('device', {}));
const saveDev = () => LS.set('device', DEV);
const MAXPX = 8e6;
const dpr = () => Math.min(window.devicePixelRatio || 1, 3);

const Ed = {
  open: false, nb: null, pages: [], byId: new Map(), z: 1, sx: 0, sy: 0, s: 1, base: 1, W: 0, H: 0,
  tool: LS.get('tool', 'pen'), cfg: Object.assign(JSON.parse(JSON.stringify(DEF_CFG)), LS.get('cfg', {})),
  undoS: [], redoS: [], sel: null, clip: null, act: null, ptrs: new Map(), nav: null,
  unsubs: [], renderQ: new Set(), rafQ: 0, textEd: null,

  vp: $('#vp'), layer: $('#layer'), live: $('#live'),

  // ---------- open / close ----------
  async openNb(id) {
    const nb = D.nb(id); if (!nb) return;
    const turn = this.openTurn = Symbol();
    await Store.loadPrefix(`notebooks/${id}/pages`);
    if (this.openTurn !== turn) return; // something else was opened meanwhile
    this.close(true);
    this.nb = D.nb(id) || nb; this.open = true; this.undoS = []; this.redoS = []; this.sel = null;
    LS.set('lastNb', id);
    $('#lib').hidden = true; $('#ed').hidden = false;
    $('#edTitle').textContent = nb.title;
    if (!APP.local) location.hash = 'nb-' + id.replace(/[^a-zA-Z0-9-]/g, '');
    this.z = 1; this.sx = 0; this.sy = 0;
    this.buildPages();
    const view = LS.get('view.' + id, null);
    this.measure(); this.sizeLive(); this.layout();
    if (view) { this.z = view.z || 1; this.layout(); this.sx = view.sx || 0; this.sy = view.sy || 0; this.clampScroll(); this.applyT(); }
    this.unsubs.push(Store.watchCol(`notebooks/${id}/pages`, (list, { fresh }) => {
      let relayout = false;
      if (fresh || APP.local) { const known = new Set(list.map(r => r.id)); for (const p of this.pages) if (p.ghost && !known.has(p.id)) p.ghost = false; }
      for (const r of list) {
        const p = this.byId.get(r.id); if (!p) continue;
        const old = p.meta, was = p.ghost; p.ghost = false;
        if (!was && (same(old, r.data) || Store.isPending(p.base))) continue;
        if (this.sel && this.sel.drag && this.sel.p === p) continue; // do not swap data under a running drag
        p.meta = clone(r.data);
        if (old.w !== p.meta.w || old.h !== p.meta.h) relayout = true;
        this.stylePage(p);
        if (was || !same(old.texts, p.meta.texts) || !same(old.pdf, p.meta.pdf) || !same(old.imgs, p.meta.imgs)) { p.rk = null; this.queueRender(p); if (this.sel && this.sel.p === p) this.refreshSel(); }
      }
      if (relayout) this.layout();
      if (fresh && !APP.local && !this.rescued) { this.rescued = true; setTimeout(() => this.rescuePages(id), 5000); }
    }));
    this.renderTools(); this.updateUndo();
  },
  // Pages that exist with content but fell out of the page list (two devices added pages while offline) come back at the end
  async rescuePages(id) {
    if (!this.open || this.nb.id !== id) return;
    const nb = D.nb(id); if (!nb || Store.isPending('notebooks/' + id)) return;
    const have = new Set(nb.pages || []), found = [];
    for (const r of Store.listCol(`notebooks/${id}/pages`)) {
      if (have.has(r.id) || (r.data.created || Date.now()) > Date.now() - 120000) continue;
      const full = (r.data.texts || []).length || (r.data.imgs || []).length || (await Store.readCol(r.path + '/ink')).some(k => (k.data.s || []).length);
      if (full) found.push(r);
    }
    if (!found.length || !this.open || this.nb.id !== id) return;
    const cur = D.nb(id), pages = [...cur.pages, ...found.sort((a, b) => a.data.created - b.data.created).map(r => r.id).filter(x => !cur.pages.includes(x))];
    this.nb = { ...cur, pages }; D.saveNb(this.nb); this.buildPages(); this.layout();
    toast(found.length === 1 ? 'Eine Seite von einem anderen Gerät wurde wieder angehängt' : found.length + ' Seiten von einem anderen Gerät wurden wieder angehängt', 5000);
  },
  close(silent) {
    if (this.act) this.cancelAct();
    this.stopInertia(); this.nav = null; this.wz = null; clearTimeout(this.wzT); clearTimeout(this.zT); this.zFin = null; this.layer.style.transition = ''; this.ptrs.clear();
    if (!this.open) return;
    this.commitText(); this.clearSel();
    for (const p of this.pages) p.unload();
    this.unsubs.forEach(u => u()); this.unsubs = [];
    if (this.nb) LS.set('view.' + this.nb.id, { z: this.z, sx: this.sx, sy: this.sy });
    this.layer.innerHTML = ''; this.pages = []; this.byId.clear(); this.open = false; this.rescued = false;
    if (!silent) { $('#ed').hidden = true; $('#lib').hidden = false; history.replaceState(null, '', location.pathname + location.search); Lib.render(); }
  },
  buildPages() {
    const nb = this.nb, keep = new Map(this.byId);
    this.pages = (nb.pages || []).map(pg => {
      let p = keep.get(pg);
      if (!p) {
        const meta = Store.get(`notebooks/${nb.id}/pages/${pg}`);
        p = new Page(nb.id, pg, meta && clone(meta));
        if (!meta) p.meta = { w: 1000, h: 1414, paper: nb.paper || { t: 'grid', mm: 5, c: 'white' }, texts: [] };
        p.onUpdate = () => { p.rk = null; this.queueRender(p); if (this.sel && this.sel.p === p) this.refreshSel(); };
      }
      keep.delete(pg);
      return p;
    });
    for (const p of keep.values()) { p.unload(); p.el && p.el.remove(); p.meta_el && p.meta_el.remove(); }
    this.byId = new Map(this.pages.map(p => [p.id, p]));
    for (const p of this.pages) if (!p.el) this.makeEl(p);
    if (!this.addBtn) { this.addBtn = document.createElement('button'); this.addBtn.className = 'addPage'; this.addBtn.innerHTML = ic('plus') + 'Neue Seite'; this.addBtn.onclick = () => this.addPage(this.pages.length); }
    this.layer.appendChild(this.addBtn);
  },
  makeEl(p) {
    const el = document.createElement('div'); el.className = 'page';
    const bg = document.createElement('div'); bg.className = 'bgp';
    const ink = document.createElement('canvas'); ink.className = 'ink';
    el.appendChild(bg); el.appendChild(ink); p.el = el; p.bgEl = bg; p.cv = ink;
    const m = document.createElement('div'); m.className = 'pmeta';
    m.innerHTML = `<span class="pn"></span><button data-pm>${ic('edit', 14)} Seite</button>`;
    m.querySelector('[data-pm]').onclick = e => this.pageMenu(p, e.currentTarget);
    p.meta_el = m;
    this.layer.appendChild(el); this.layer.appendChild(m);
    this.stylePage(p);
  },
  stylePage(p) {
    if (!p.el) return;
    if (p.meta.pdf) { p.bgEl.style.backgroundImage = 'none'; p.bgEl.style.backgroundColor = '#fff'; }
    else { p.bgEl.style.backgroundImage = paperURL(p.meta.paper || { t: 'blank' }, p.w, p.h); }
    this.renderMarks(p);
  },

  // ---------- layout & viewport ----------
  measure() { const r = this.vp.getBoundingClientRect(); this.W = r.width; this.H = r.height; this.base = Math.min(this.W - 28, 940) / 1000; },
  layout(anchor) {
    if (!this.open) return;
    const s = this.s = this.base * this.z;
    let y = Math.max(76, 70), maxW = 0;
    for (const p of this.pages) maxW = Math.max(maxW, p.w * s);
    this.cw = Math.max(this.W, maxW + 40);
    this.pages.forEach((p, i) => {
      const w = p.w * s, h = p.h * s; p.x = Math.round((this.cw - w) / 2); p.y = Math.round(y); p.cw = w; p.ch = h;
      Object.assign(p.el.style, { left: p.x + 'px', top: p.y + 'px', width: w + 'px', height: h + 'px' });
      Object.assign(p.meta_el.style, { left: p.x + 'px', top: (p.y + h + 6) + 'px' });
      p.meta_el.querySelector('.pn').textContent = 'Seite ' + (i + 1);
      y += h + 44;
    });
    const bw = Math.min(this.cw - 40, 1000 * s);
    Object.assign(this.addBtn.style, { left: (this.cw - bw) / 2 + 'px', top: y + 'px', width: bw + 'px' });
    this.ch = y + 64 + 120;
    this.clampScroll(); this.applyT();
    for (const p of this.pages) if (p.rs !== s) { p.rk = null; }
    this.updateVisible();
    this.refreshSel();
    $('#zoomInd').textContent = Math.round(this.z * 100) + ' %';
  },
  clampScroll() {
    this.sx = clamp(this.sx, 0, Math.max(0, this.cw - this.W));
    this.sy = clamp(this.sy, 0, Math.max(0, this.ch - this.H * 0.5));
  },
  applyT(T) {
    this.layer.style.transform = T || `translate3d(${-this.sx}px,${-this.sy}px,0)`;
  },
  scrollBy(dx, dy) { this.sx += dx; this.sy += dy; this.clampScroll(); this.applyT(); this.updateVisible(); this.positionSelBar(); },
  pageAtClient(cx, cy, pad = 0) {
    const r = this.vp.getBoundingClientRect();
    const x = cx - r.left + this.sx, y = cy - r.top + this.sy;
    for (const p of this.pages) if (x >= p.x - pad && x <= p.x + p.cw + pad && y >= p.y - pad && y <= p.y + p.ch + pad) return p;
    return null;
  },
  toPage(p, cx, cy) { const r = this.vp.getBoundingClientRect(); return [(cx - r.left + this.sx - p.x) / this.s, (cy - r.top + this.sy - p.y) / this.s]; },
  updateVisible() {
    const top = this.sy - this.H * 0.6, bot = this.sy + this.H * 1.6, keepTop = this.sy - this.H * 1.5, keepBot = this.sy + this.H * 2.5;
    let cur = 0, best = Infinity;
    this.pages.forEach((p, i) => {
      const vis = p.y + p.ch > top && p.y < bot;
      const near = p.y + p.ch > keepTop && p.y < keepBot;
      const mid = Math.abs(p.y + p.ch / 2 - (this.sy + this.H / 2)); if (mid < best) { best = mid; cur = i; }
      if (vis) { p.load(); if (p.rk !== this.s) this.queueRender(p); }
      else if (!near) { if (p.dt) { p.dt.cv.remove(); p.dt = null; } if (p.imCv) { p.imCv.width = 0; p.imCv.height = 0; } if (p.cv.width) { p.cv.width = 0; p.cv.height = 0; p.rk = null; } if (p.pdfCv) { p.pdfCv.width = 0; p.pdfCv.height = 0; p.pdfK = null; } if (p.unsub && !p.dirty.size) p.unload(); }
    });
    this.cur = cur;
    clearTimeout(this.dtT);
    this.dtT = setTimeout(() => { for (const p of this.pages) if (p.cv.width && p.y + p.ch > this.sy && p.y < this.sy + this.H && (p.dt || (p.r && p.r < this.s * dpr() * 0.97))) this.renderPage(p); }, 160);
    $('#pgInd').textContent = (cur + 1) + ' / ' + this.pages.length;
    clearTimeout(this.viewT); this.viewT = setTimeout(() => this.nb && LS.set('view.' + this.nb.id, { z: this.z, sx: this.sx, sy: this.sy }), 600);
  },
  queueRender(p) { this.renderQ.add(p); if (!this.rafQ) this.rafQ = requestAnimationFrame(() => { this.rafQ = 0; const q = [...this.renderQ]; this.renderQ.clear(); q.forEach(p => this.renderPage(p)); }); },
  pageRes(p) { return Math.min(this.s * dpr(), Math.sqrt(MAXPX / (p.w * p.h))); },
  renderPage(p, fast) {
    if (!this.open || !p.el) return;
    const r = this.pageRes(p), cw = Math.round(p.w * r), ch = Math.round(p.h * r);
    const cv = p.cv;
    if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cw, ch);
    ctx.setTransform(r, 0, 0, r, 0, 0);
    drawStrokes(ctx, p.strokes, cw, ch, r);
    drawTexts(ctx, p.meta.texts, this.textEd && this.textEd.p === p ? this.textEd.t.id : null);
    p.rk = this.s; p.rs = this.s; p.r = r;
    // pictures on their own layer under the ink
    const imgs = p.meta.imgs || [];
    if (imgs.length) {
      if (!p.imCv) { p.imCv = document.createElement('canvas'); p.imCv.className = 'im'; p.el.insertBefore(p.imCv, p.cv); }
      if (p.imCv.width !== cw || p.imCv.height !== ch) { p.imCv.width = cw; p.imCv.height = ch; }
      const ic2 = p.imCv.getContext('2d'); ic2.setTransform(1, 0, 0, 1, 0, 0); ic2.clearRect(0, 0, cw, ch); ic2.setTransform(r, 0, 0, r, 0, 0);
      drawImgs(ic2, imgs, () => this.queueRender(p));
    } else if (p.imCv) { p.imCv.width = 0; p.imCv.height = 0; }
    if (p.meta.pdf) this.renderPdfBg(p, r);
    if (fast) { if (p.dt) { p.dt.cv.remove(); p.dt = null; } } else this.renderDetail(p);
  },
  // When zoomed in further than the page canvas can hold, draw the visible part again at full sharpness
  renderDetail(p) {
    const want = this.s * dpr();
    const drop = () => { if (p.dt) { p.dt.cv.remove(); p.dt = null; } };
    if (!p.r || p.r >= want * 0.97 || this.nav || this.wz) return drop();
    const s = this.s;
    const x0 = clamp((this.sx - p.x) / s, 0, p.w), y0 = clamp((this.sy - p.y) / s, 0, p.h);
    const x1 = clamp((this.sx + this.W - p.x) / s, 0, p.w), y1 = clamp((this.sy + this.H - p.y) / s, 0, p.h);
    if (x1 - x0 < 2 || y1 - y0 < 2) return drop();
    if (!p.dt) { const c = document.createElement('canvas'); c.className = 'dt'; p.el.insertBefore(c, p.cv.nextSibling); p.dt = { cv: c }; }
    const c = p.dt.cv, cw = Math.ceil((x1 - x0) * want), ch = Math.ceil((y1 - y0) * want);
    if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    Object.assign(c.style, { left: x0 * s + 'px', top: y0 * s + 'px', width: (cw / want) * s + 'px', height: (ch / want) * s + 'px' });
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cw, ch);
    ctx.setTransform(want, 0, 0, want, -x0 * want, -y0 * want);
    const vis = p.strokes.filter(st => st.bb[2] >= x0 && st.bb[0] <= x1 && st.bb[3] >= y0 && st.bb[1] <= y1);
    drawStrokes(ctx, vis, cw, ch, want, x0, y0);
    drawTexts(ctx, p.meta.texts, this.textEd && this.textEd.p === p ? this.textEd.t.id : null);
    Object.assign(p.dt, { x0, y0, x1, y1, r: want });
    // cut the same window out of the soft base layer so nothing shows twice
    const b = p.cv.getContext('2d'); b.save(); b.setTransform(p.r, 0, 0, p.r, 0, 0); b.clearRect(x0, y0, x1 - x0, y1 - y0); b.restore();
  },
  async renderPdfBg(p, r) {
    const key = PDF.url(p.meta.pdf) + '|' + p.meta.pdf.p + '|' + Math.round(p.w * r);
    if (p.pdfK === key) return;
    if (!p.pdfCv) { p.pdfCv = document.createElement('canvas'); p.pdfCv.className = 'pdf'; p.el.insertBefore(p.pdfCv, p.cv); }
    p.pdfK = key;
    const src = await PDF.pageCanvas(PDF.url(p.meta.pdf), p.meta.pdf.p, Math.round(p.w * r));
    if (p.pdfK !== key) return;
    if (!src) { p.pdfK = null; clearTimeout(p.pdfT); p.pdfT = setTimeout(() => { if (this.open && p.cv.width) this.queueRender(p); }, 5000); return; } // e.g. offline: try again
    p.pdfCv.width = src.width; p.pdfCv.height = src.height; p.pdfCv.getContext('2d').drawImage(src, 0, 0);
  },

  // ---------- tools UI ----------
  renderTools() {
    const t = this.tool, c = this.cfg;
    const tb = (k, label) => `<button class="ib${t === k ? ' on' : ''}" data-tool="${k}" aria-label="${label}" title="${label}">${ic(k)}</button>`;
    let h = tb('pen', 'Stift (P)') + tb('hl', 'Marker (H)') + tb('eraser', 'Radierer (E)') + tb('lasso', 'Lasso (L)') + tb('text', 'Text (T)') + tb('hand', 'Hand: Blättern (Leertaste)');
    const groups = this.optGroups();
    const keepCols = this.barCompact === 'w' && t !== 'eraser';
    if (groups.length && this.barCompact) {
      if (keepCols) h += '<span class="sep"></span>' + groups[0].html;
      h += `<span class="sep"></span><button class="ib optBtn" data-opts data-keep-pop aria-label="${keepCols ? 'Stärke und mehr' : 'Farbe und Stärke'}" title="${keepCols ? 'Stärke und mehr' : 'Farbe und Stärke'}">${keepCols ? this.optIcon(true) : this.optIcon()}</button>`;
    } else if (groups.length) h += groups.map(g => '<span class="sep"></span>' + g.html).join('');
    const el = $('#tools'); el.innerHTML = h;
    el.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => { const k = b.dataset.tool; if (k === this.tool && (k === 'pen' || k === 'hl')) this.toolOpts(b); else this.setTool(k); });
    this.bindOpts(el);
    const ob = el.querySelector('[data-opts]');
    if (ob) ob.onclick = () => { const p = $('#pop'); if (!p.hidden && p.dataset.opts) closePop(); else this.openOpts(ob); };
    if (!this._barBusy) this.syncOptPop();
    this.vp.classList.toggle('pan', t === 'hand');
  },
  syncOptPop() {
    const p = $('#pop');
    if (!p.hidden && p.dataset.opts) { if (p.dataset.opts === this.tool && this.barCompact && this.optGroups().length) this.fillOpts(p); else closePop(); }
  },
  optGroups() {
    const t = this.tool, c = this.cfg, cur = c[t], g = [];
    if (t === 'pen' || t === 'hl') {
      g.push({ h: 'Farbe (zweimal tippen zum Ändern)', html: cur.colors.map((col, i) => `<button class="sw${cur.c === col ? ' on' : ''}" data-col="${i}" style="background:${col}" aria-label="Farbe ${i + 1}" data-keep-pop></button>`).join('') });
      g.push({ h: 'Stärke', html: cur.widths.map((w, i) => { const d = t === 'hl' ? 6 + i * 4 : 4 + i * 3; return `<button class="wd${Math.abs(cur.w - w) < 0.01 ? ' on' : ''}" data-w="${i}" aria-label="Stärke ${i + 1}"><i style="width:${d}px;height:${d}px;background:${t === 'hl' ? cur.c : 'currentColor'}"></i></button>`; }).join('') });
      g.push({ h: 'Gerade Linien', html: `<button class="ib${c.shape ? ' on' : ''}" data-shape aria-label="Gerade Linien" title="Gerade Linien: am Ende Stift ruhig halten">${ic('ruler')}</button>` });
    } else if (t === 'eraser') {
      g.push({ h: 'Radierer', html: `<div class="seg" style="background:none;padding:0"><button class="${c.eraser.mode === 'stroke' ? 'on' : ''}" data-em="stroke">Ganzer Strich</button><button class="${c.eraser.mode === 'precise' ? 'on' : ''}" data-em="precise">Präzise</button><button class="${c.eraser.hlOnly ? 'on' : ''}" data-hlonly>Nur Marker</button></div>` });
    } else if (t === 'text') {
      g.push({ h: 'Farbe', html: ['#111418', '#1f5fd1', '#d33a3a', '#188a55'].map(col => `<button class="sw${c.text.c === col ? ' on' : ''}" data-tc="${col}" style="background:${col}" aria-label="Textfarbe"></button>`).join('') });
      g.push({ h: 'Größe', html: [16, 22, 30].map(sz => `<button class="wd${c.text.s === sz ? ' on' : ''}" data-ts="${sz}" style="font-weight:700;font-size:${10 + sz / 3}px" aria-label="Schriftgröße">A</button>`).join('') +
        `<button class="wd${c.text.b ? ' on' : ''}" data-tb style="font-weight:800;font-size:16px" title="Fett (⌘B)" aria-label="Fett">B</button>` });
    }
    return g;
  },
  optIcon(widthOnly) {
    const t = this.tool, c = this.cfg;
    if (widthOnly) { const d = t === 'text' ? 14 : t === 'hl' ? 18 : 10 + Math.min(8, c.pen.w * 1.2); return t === 'text' ? `<span style="font:800 17px Inter,sans-serif">A</span>` : `<span class="optW" style="--d:${d}px;--dc:${t === 'hl' ? c.hl.c : 'currentColor'}"></span>`; }
    if (t === 'eraser') return `<svg class="i" viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>`;
    const col = t === 'text' ? c.text.c : c[t].c;
    return `<span class="optDot" style="--dc:${col}"></span>`;
  },
  openOpts(anchor) {
    openPop(anchor, '<div class="optWrap"></div>', p => { p.dataset.opts = this.tool; this.fillOpts(p); });
  },
  fillOpts(p) {
    const w = p.querySelector('.optWrap'); if (!w) return;
    let gs = this.optGroups(); if (this.barCompact === 'w' && this.tool !== 'eraser') gs = gs.slice(1);
    w.innerHTML = gs.map(g => `<div class="ph">${esc(g.h)}</div><div class="orow">${g.html}</div>`).join('');
    this.bindOpts(w);
  },
  bindOpts(el) {
    const t = this.tool, c = this.cfg, cur = c[t];
    el.querySelectorAll('[data-col]').forEach(b => b.onclick = () => { const i = +b.dataset.col; if (cur.c === cur.colors[i]) this.colorPick(b, i); else { cur.c = cur.colors[i]; this.saveCfg(); this.applySelColor(cur.c); } });
    el.querySelectorAll('[data-w]').forEach(b => b.onclick = () => { cur.w = cur.widths[+b.dataset.w]; this.saveCfg(); });
    const sh = el.querySelector('[data-shape]'); if (sh) sh.onclick = () => { c.shape = !c.shape; this.saveCfg(); toast(c.shape ? 'Gerade Linien an: Strich ziehen und am Ende den Stift kurz ruhig halten' : 'Gerade Linien aus'); };
    el.querySelectorAll('[data-em]').forEach(b => b.onclick = () => { c.eraser.mode = b.dataset.em; this.saveCfg(); });
    const ho = el.querySelector('[data-hlonly]'); if (ho) ho.onclick = () => { c.eraser.hlOnly = !c.eraser.hlOnly; this.saveCfg(); };
    el.querySelectorAll('[data-tc]').forEach(b => b.onclick = () => { c.text.c = b.dataset.tc; this.saveCfg(); this.styleEditing(); });
    el.querySelectorAll('[data-ts]').forEach(b => b.onclick = () => { c.text.s = +b.dataset.ts; this.saveCfg(); this.styleEditing(); });
    const tbb = el.querySelector('[data-tb]'); if (tbb) tbb.onclick = () => { c.text.b = !c.text.b; this.saveCfg(); this.styleEditing(); };
  },
  saveCfg() { LS.set('cfg', this.cfg); this.renderTools(); },
  setTool(k) { this.commitText(); if (k !== 'lasso') this.clearSel(); this.tool = k; LS.set('tool', k); this.renderTools(); },
  toolOpts(anchor) {
    const t = this.tool, cur = this.cfg[t];
    openPop(anchor, `<div class="ph">${t === 'pen' ? 'Stift' : 'Marker'}: Stärke</div>
      <div style="padding:4px 12px 10px"><input type="range" id="wR" min="${t === 'hl' ? 4 : 0.6}" max="${t === 'hl' ? 48 : 10}" step="0.2" value="${cur.w}"></div>
      ${t === 'pen' ? `<button class="mi" id="prB">${ic(this.cfg.pressure ? 'check' : 'pen')} Druckempfindlich ${this.cfg.pressure ? 'an' : 'aus'}</button>` : ''}
      <div class="ph">Tipp: Farbe zweimal antippen zum Ändern</div>`, p => {
      p.querySelector('#wR').oninput = e => { cur.w = +e.target.value; const i = cur.widths.findIndex(w => Math.abs(w - cur.w) < 0.3); LS.set('cfg', this.cfg); };
      p.querySelector('#wR').onchange = () => this.renderTools();
      const pr = p.querySelector('#prB'); if (pr) pr.onclick = () => { this.cfg.pressure = !this.cfg.pressure; this.saveCfg(); closePop(); };
    });
  },
  colorPick(anchor, i) {
    const t = this.tool, cur = this.cfg[t];
    const pal = t === 'hl' ? ['#ffe14d', '#ffc14d', '#7ff0b0', '#b8f5d0', '#ff9ccf', '#ff8a8a', '#8fd3ff', '#c9b6ff', '#d8dde0'] :
      ['#111418', '#4a5258', '#1f5fd1', '#0b8fb3', '#d33a3a', '#e5732b', '#188a55', '#7a3ad3', '#c2185b', '#8d6e63', '#ffffff', '#f4c20d'];
    openPop(anchor, `<div class="ph">Farbe wählen</div><div class="colors" style="padding:4px 8px 8px">${pal.map(c => `<button data-c="${c}" style="background:${c}" class="${c === cur.c ? 'on' : ''}"></button>`).join('')}</div>
      <label class="mi" style="cursor:pointer">${ic('palette')} Eigene Farbe <input type="color" id="cc" value="${cur.c}" style="margin-left:auto;width:44px;height:32px;padding:0;border:0;background:none"></label>`, p => {
      const set = c => { cur.colors[i] = c; cur.c = c; this.saveCfg(); };
      p.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { set(b.dataset.c); closePop(); });
      p.querySelector('#cc').onchange = e => { set(e.target.value); closePop(); };
    });
  },

  // ---------- input ----------
  effMode() { if (DEV.input === 'pen' || this.penNow) return 'pen'; return DEV.input === 'auto' && DEV.penSeen ? 'pen' : 'touch'; },
  isBig(e) { const w = Math.max(e.width || 0, e.height || 0); return w > DEV.palm; },
  down(e) {
    if (!this.open) return;
    if (e.target.closest('.sel, .tbox, .pmeta, .addPage, #selBar, .mkc')) return;
    const now = performance.now();
    const pt = { id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: now, moved: 0, role: null, big: this.isBig(e) };
    this.ptrs.set(e.pointerId, pt);
    try { this.vp.setPointerCapture(e.pointerId); } catch { }
    if (pt.type === 'pen') {
      this.penNow = true;
      if (!DEV.penSeen) { DEV.penSeen = true; saveDev(); }
      // a pen always wins: drop any touch action that a resting palm may have started
      if (this.act && this.act.pt.type === 'touch') this.cancelAct();
      for (const o of this.ptrs.values()) if (o.type === 'touch') o.role = 'palm';
      if (this.nav) this.endNav();
      if (this.tool === 'hand') { pt.role = 'nav'; this.startNav(); return; }
      pt.role = 'draw'; this.startAct(pt, e); return;
    }
    if (pt.type === 'mouse') {
      if (e.button === 1 || this.space || this.tool === 'hand') { pt.role = 'nav'; this.startNav(); return; }
      if (e.button !== 0) return;
      const lc = this.lastClick;
      if (lc && now - lc.t < 380 && Math.hypot(e.clientX - lc.x, e.clientY - lc.y) < 8 && this.tool !== 'text') {
        this.lastClick = null; this.ptrs.delete(e.pointerId);
        const top = this.undoS[this.undoS.length - 1];
        if (lc.dot && top === lc.dot) { this.undoS.pop(); top.p.removeStrokes(top.add.map(s => s.id)); this.renderPage(top.p); this.updateUndo(); }
        const p = this.pageAtClient(e.clientX, e.clientY);
        if (p) { const [x, y] = this.toPage(p, e.clientX, e.clientY); this.textAt(p, x, y); }
        return;
      }
      this.lastClick = { t: now, x: e.clientX, y: e.clientY };
      pt.role = 'draw'; this.startAct(pt, e); return;
    }
    // touch
    if (this.effMode() === 'pen' || this.tool === 'hand') {
      if (this.act && this.act.pt.type === 'pen') { pt.role = 'palm'; return; }
      pt.role = 'nav'; this.startNav(); return;
    }
    if (pt.big) { pt.role = 'palm'; return; }
    const others = [...this.ptrs.values()].filter(o => o !== pt && o.type === 'touch' && o.role !== 'palm');
    const drawer = others.find(o => o.role === 'draw');
    if (drawer && this.act) {
      const young = now - drawer.t0 < 240 && drawer.moved < 16;
      const r = DEV.hand === 'right';
      const upSide = r ? (pt.x < drawer.x - 8 && pt.y < drawer.y + 40) : (pt.x > drawer.x + 8 && pt.y < drawer.y + 40);
      if (upSide && drawer.moved < 40) { this.cancelAct(); drawer.role = 'palm'; pt.role = 'draw'; this.startAct(pt, e); return; }
      if (young) { this.cancelAct(); drawer.role = 'nav'; pt.role = 'nav'; this.startNav(); return; }
      pt.role = 'palm'; return;
    }
    if (others.some(o => o.role === 'nav')) { pt.role = 'nav'; this.startNav(); return; }
    pt.role = 'draw'; this.startAct(pt, e);
  },
  move(e) {
    const pt = this.ptrs.get(e.pointerId);
    if (!pt) { if (e.pointerType === 'mouse' || e.pointerType === 'pen') this.hover(e); return; }
    pt.moved = Math.max(pt.moved, Math.hypot(e.clientX - pt.x0, e.clientY - pt.y0));
    pt.x = e.clientX; pt.y = e.clientY;
    if (pt.role === 'nav') { this.moveNav(); return; }
    if (pt.role === 'draw' && this.act && this.act.pt === pt) this.moveAct(e);
  },
  up(e) {
    const pt = this.ptrs.get(e.pointerId); if (!pt) return;
    this.ptrs.delete(e.pointerId);
    if (pt.role === 'nav') { this.endNav(e.type === 'pointercancel'); if ([...this.ptrs.values()].some(o => o.role === 'nav')) this.startNav(); return; }
    if (pt.role === 'draw' && this.act && this.act.pt === pt) { if (e.type === 'pointercancel') this.cancelAct(); else this.endAct(e); }
  },
  hover(e) {
    if (this.tool !== 'eraser') return;
    const p = this.pageAtClient(e.clientX, e.clientY); this.drawLive(p ? { eraser: [e.clientX, e.clientY] } : null);
  },

  // ---------- navigation: pan, pinch, inertia ----------
  // a tap-zoom animation still running? jump to its end before anything else happens
  settleZoom() { if (this.zFin) { const f = this.zFin; this.zFin = null; clearTimeout(this.zT); f(); } if (this.wz) { clearTimeout(this.wzT); const w = this.wz; this.wz = null; this.commitZoom(w.z0 * w.k, w.f, w.sx0, w.sy0, w.f); } },
  startNav() {
    this.stopInertia(); this.settleZoom();
    const ps = [...this.ptrs.values()].filter(o => o.role === 'nav');
    if (!ps.length) return;
    const c = this.centroid(ps);
    this.nav = { c0: c, d0: ps.length > 1 ? this.spread(ps) : 0, n: ps.length, sx0: this.sx, sy0: this.sy, z0: this.z, k: 1, hist: [[performance.now(), c[0], c[1]]] };
  },
  centroid(ps) { return [ps.reduce((a, p) => a + p.x, 0) / ps.length, ps.reduce((a, p) => a + p.y, 0) / ps.length]; },
  spread(ps) { return Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) || 1; },
  moveNav() {
    const n = this.nav; if (!n) return;
    const ps = [...this.ptrs.values()].filter(o => o.role === 'nav');
    if (ps.length !== n.n) { this.endNav(true); this.startNav(); return; }
    const c = this.centroid(ps);
    n.hist.push([performance.now(), c[0], c[1]]); if (n.hist.length > 6) n.hist.shift();
    if (ps.length > 1) {
      n.k = clamp(n.z0 * this.spread(ps) / n.d0, 0.4, 6) / n.z0;
      const r = this.vp.getBoundingClientRect();
      const fx = n.c0[0] - r.left, fy = n.c0[1] - r.top, cx = c[0] - r.left, cy = c[1] - r.top;
      n.T = [cx - n.k * (fx + n.sx0), cy - n.k * (fy + n.sy0)]; n.cEnd = [cx, cy]; n.f = [fx, fy];
      this.applyT(`translate3d(${n.T[0]}px,${n.T[1]}px,0) scale(${n.k})`);
      this.live.getContext('2d').clearRect(0, 0, this.live.width, this.live.height);
      $('#zoomInd').textContent = Math.round(n.z0 * n.k * 100) + ' %';
      if (this.selBarEl) this.selBarEl.hidden = true;
    } else {
      this.sx = n.sx0 - (c[0] - n.c0[0]); this.sy = n.sy0 - (c[1] - n.c0[1]);
      this.clampScroll(); this.applyT(); this.updateVisible(); this.positionSelBar();
    }
  },
  endNav(cancel) {
    const n = this.nav; if (!n) return; this.nav = null;
    if (n.n > 1 && n.cEnd) { this.commitZoom(n.z0 * n.k, n.f, n.sx0, n.sy0, n.cEnd); return; }
    if (n.n === 1 && !cancel && n.hist.length > 2) {
      const a = n.hist[0], b = n.hist[n.hist.length - 1], dt = b[0] - a[0];
      if (dt > 0 && dt < 160) { const vx = (b[1] - a[1]) / dt, vy = (b[2] - a[2]) / dt; if (Math.hypot(vx, vy) > 0.3) this.inertia(-vx, -vy); }
    }
  },
  inertia(vx, vy) {
    let last = performance.now();
    const step = t => {
      const dt = Math.min(32, t - last); last = t;
      vx *= Math.pow(0.995, dt); vy *= Math.pow(0.995, dt);
      this.scrollBy(vx * dt, vy * dt);
      if (Math.hypot(vx, vy) > 0.02) this.inertiaRaf = requestAnimationFrame(step); else this.inertiaRaf = 0;
    };
    this.inertiaRaf = requestAnimationFrame(step);
  },
  stopInertia() { if (this.inertiaRaf) cancelAnimationFrame(this.inertiaRaf); this.inertiaRaf = 0; },
  // keep the content point that was under focal f (layer coords at old layout) under screen point cEnd
  commitZoom(z, f, sx0, sy0, cEnd) {
    if (!this.pages.length) return;
    z = clamp(z, 0.4, 6);
    const qx = f[0] + sx0, qy = f[1] + sy0;
    let anchor = null;
    for (const p of this.pages) if (qy >= p.y - 22 && qy <= p.y + p.ch + 22) { anchor = { p, ux: (qx - p.x) / this.s, uy: (qy - p.y) / this.s }; break; }
    if (!anchor) { const p = this.pages.reduce((b, p) => Math.abs(p.y - qy) < Math.abs(b.y - qy) ? p : b, this.pages[0]); anchor = { p, ux: (qx - p.x) / this.s, uy: (qy - p.y) / this.s }; }
    this.z = Math.abs(z - 1) < 0.04 ? 1 : z;
    this.layout();
    this.sx = anchor.p.x + anchor.ux * this.s - cEnd[0]; this.sy = anchor.p.y + anchor.uy * this.s - cEnd[1];
    this.clampScroll(); this.applyT(); this.updateVisible(); this.refreshSel();
  },
  wheel(e) {
    if (!this.open) return;
    e.preventDefault();
    const r = this.vp.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      const f = [e.clientX - r.left, e.clientY - r.top];
      if (!this.wz) this.wz = { z0: this.z, k: 1, sx0: this.sx, sy0: this.sy, f };
      const w = this.wz;
      w.k = clamp(w.z0 * w.k * Math.exp(-e.deltaY * 0.01), 0.4, 6) / w.z0;
      const T = [f[0] - w.k * (w.f[0] + w.sx0) + (f[0] - w.f[0]) * 0, f[1] - w.k * (w.f[1] + w.sy0)];
      this.applyT(`translate3d(${w.f[0] - w.k * (w.f[0] + w.sx0)}px,${w.f[1] - w.k * (w.f[1] + w.sy0)}px,0) scale(${w.k})`);
      $('#zoomInd').textContent = Math.round(w.z0 * w.k * 100) + ' %';
      clearTimeout(this.wzT); this.wzT = setTimeout(() => { const w = this.wz; this.wz = null; this.commitZoom(w.z0 * w.k, w.f, w.sx0, w.sy0, w.f); }, 160);
      return;
    }
    if (this.wz) return;
    const k = e.deltaMode === 1 ? 32 : 1;
    this.scrollBy((e.shiftKey ? e.deltaY : e.deltaX) * k, (e.shiftKey ? 0 : e.deltaY) * k);
  },
  zoomTo(z) { const f = [this.W / 2, this.H / 2]; this.commitZoom(z, f, this.sx, this.sy, f); },

  // ---------- actions: draw, erase, lasso, text ----------
  startAct(pt, e) {
    this.stopInertia(); this.settleZoom();
    const tool = this.tool;
    if (tool === 'text') { this.act = { pt, tool, p: this.pageAtClient(e.clientX, e.clientY) }; return; }
    let p = this.pageAtClient(e.clientX, e.clientY, tool === 'eraser' ? 20 : 0);
    if (!p) { this.act = { pt, tool: 'none' }; return; }
    if (this.sel && (tool !== 'lasso' || this.sel.p !== p)) this.clearSel();
    this.commitText();
    if (tool === 'pen' || tool === 'hl') {
      const c = this.cfg[tool];
      const s = { id: uid('s'), t: tool, c: c.c, w: c.w, pts: [] };
      this.act = { pt, tool, p, s, lt: performance.now(), lp: 0.55, pen: pt.type === 'pen' };
      this.addPts(e);
      this.checkHold(e);
    } else if (tool === 'eraser') {
      this.act = { pt, tool, p, rem: [], add: [], touched: new Set() };
      this.eraseAt(e);
    } else if (tool === 'lasso') {
      if (this.sel) this.clearSel();
      const [x, y] = this.toPage(p, e.clientX, e.clientY);
      this.act = { pt, tool, p, poly: [x, y] };
    } else this.act = { pt, tool: 'none' };
    this.drawLive();
  },
  moveAct(e) {
    const a = this.act; if (!a) return;
    if (a.tool === 'pen' || a.tool === 'hl') {
      if (a.shaped) {
        if (a.s.line) { const [x, y] = this.toPage(a.p, e.clientX, e.clientY); const L = a.s.line; const [bx, by] = snapAngle(L.x0, L.y0, x, y); a.s.pts = linePts(L.x0, L.y0, bx, by, L.p); this.drawLiveSoon(); }
        return;
      }
      this.addPts(e); this.checkHold(e); this.drawLiveSoon();
    }
    else if (a.tool === 'eraser') { this.eraseAt(e); }
    else if (a.tool === 'lasso') {
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of (evs.length ? evs : [e])) { const [x, y] = this.toPage(a.p, ev.clientX, ev.clientY); a.poly.push(x, y); }
      this.drawLiveSoon();
    }
  },
  addPts(e, a = this.act) {
    const P = a.s.pts;
    let evs = e.getCoalescedEvents ? e.getCoalescedEvents() : []; if (!evs.length) evs = [e];
    let added = false;
    for (const ev of evs) {
      let [x, y] = this.toPage(a.p, ev.clientX, ev.clientY);
      const n = P.length;
      const now = ev.timeStamp || performance.now();
      let p;
      if (a.pen && this.cfg.pressure && ev.pressure > 0) p = clamp(ev.pressure * 1.25, 0.08, 1);
      else {
        const d = n ? Math.hypot(x - P[n - 3], y - P[n - 2]) : 0, dt = Math.max(1, now - a.lt);
        const target = clamp(1.05 - (d / dt) * 0.55, 0.42, 1);
        p = a.lp = n ? a.lp * 0.75 + target * 0.25 : 0.6;
      }
      a.lt = now;
      if (n) {
        const lx = P[n - 3], ly = P[n - 2], sm = DEV.smooth * (a.pen ? 0.75 : 1);
        x = lx + (x - lx) * (1 - sm); y = ly + (y - ly) * (1 - sm);
        if (Math.hypot(x - lx, y - ly) < 0.35 / Math.max(this.z, 0.5)) { P[n - 1] = Math.max(P[n - 1], p); continue; }
        if (Math.hypot(x - lx, y - ly) > 1.5) added = true;
      }
      P.push(x, y, p);
    }
    return added;
  },
  // pen held still (a little trembling is fine) → after the hold time the stroke becomes a straight line
  checkHold(e) {
    const a = this.act; if (!a || !this.cfg.shape || a.shaped) return;
    const h = a.hold;
    if (!h || Math.hypot(e.clientX - h.x, e.clientY - h.y) > 9) {
      a.hold = { x: e.clientX, y: e.clientY };
      clearTimeout(this.shapeT);
      this.shapeT = setTimeout(() => {
        const a2 = this.act; if (!a2 || a2 !== a || !a2.s || a2.shaped) return;
        const r = recognizeShape(a2.s, { shapes: DEV.shapesAll });
        if (!r) return;
        a2.s.pts = r.pts; a2.s.line = r.line || null; a2.shaped = true;
        this.snapFlash(); this.drawLive();
      }, DEV.holdMs || 1000);
    }
  },
  snapFlash() { const c = this.live; c.classList.remove('snap'); void c.offsetWidth; c.classList.add('snap'); },
  endAct(e) {
    const a = this.act; this.act = null; clearTimeout(this.shapeT);
    if (!a) return;
    if (a.tool === 'pen' || a.tool === 'hl') {
      if (!a.shaped) this.addPts(e, a);
      // ignore accidental tiny touch-dots from a resting finger
      // (a very short tap alone is kept: that is the dot on an i or an ü)
      if (a.pt.type === 'touch' && a.s.pts.length <= 6 && performance.now() - a.pt.t0 < (this.ptrs.size ? 60 : 12)) { this.drawLive(); return; }
      delete a.s.line;
      const s = finalizeStroke(a.s);
      a.p.addStrokes([s]);
      this.pushUndo({ p: a.p, rem: [], add: [s] });
      if (a.pt.type === 'mouse' && this.lastClick && a.pt.moved < 4) this.lastClick.dot = this.undoS[this.undoS.length - 1];
      const dt = a.p.dt;
      if (dt && s.bb[0] >= dt.x0 && s.bb[2] <= dt.x1 && s.bb[1] >= dt.y0 && s.bb[3] <= dt.y1) { const ctx = dt.cv.getContext('2d'); ctx.setTransform(dt.r, 0, 0, dt.r, -dt.x0 * dt.r, -dt.y0 * dt.r); drawOneStroke(ctx, s, dt.r); }
      else if (!dt && a.p.rk === this.s && a.p.r) { const ctx = a.p.cv.getContext('2d'); ctx.setTransform(a.p.r, 0, 0, a.p.r, 0, 0); drawOneStroke(ctx, s, a.p.r); }
      else this.queueRender(a.p);
    } else if (a.tool === 'eraser') {
      if (a.rem.length || a.add.length) this.pushUndo({ p: a.p, rem: a.rem, add: a.add });
    } else if (a.tool === 'lasso') {
      if (a.pt.moved < 8) this.select(a.p, null, this.toPage(a.p, e.clientX, e.clientY));
      else this.select(a.p, a.poly);
    } else if (a.tool === 'text') {
      if (a.pt.moved < 10 && a.p) { const [x, y] = this.toPage(a.p, e.clientX, e.clientY); this.textAt(a.p, x, y); }
    }
    this.drawLive();
  },
  cancelAct() { const a = this.act; this.act = null; clearTimeout(this.shapeT); if (a && a.tool === 'eraser' && (a.rem.length || a.add.length)) this.pushUndo({ p: a.p, rem: a.rem, add: a.add }); this.drawLive(); },
  eraseAt(e) {
    const a = this.act, p = a.p;
    let evs = e.getCoalescedEvents ? e.getCoalescedEvents() : []; if (!evs.length) evs = [e];
    const rad = this.cfg.eraser.size / this.s;
    let changed = false;
    for (const ev of evs) {
      const [x, y] = this.toPage(p, ev.clientX, ev.clientY);
      const cand = p.strokes.filter(s => (!this.cfg.eraser.hlOnly || s.t === 'hl'));
      if (this.cfg.eraser.mode === 'stroke') {
        const hit = cand.filter(s => strokeHit(s, x, y, rad));
        if (hit.length) { this.trackErase(a, hit, []); p.removeStrokes(hit.map(s => s.id)); changed = true; }
      } else {
        for (const s of cand) {
          const pieces = splitStroke(s, x, y, rad); if (!pieces) continue;
          pieces.forEach(q => q.ch = s.ch);
          this.trackErase(a, [s], pieces);
          const i = p.strokes.indexOf(s); p.strokes.splice(i, 1, ...pieces); p.dirty.add(s.ch); changed = true;
        }
        if (changed) p.changed();
      }
    }
    if (changed) this.queueRender(p);
    this.drawLive({ eraser: [e.clientX, e.clientY] });
  },
  trackErase(a, removed, added) {
    for (const s of removed) { const i = a.add.indexOf(s); if (i >= 0) a.add.splice(i, 1); else a.rem.push(s); }
    a.add.push(...added);
  },
  // live overlay (current stroke, lasso, eraser ring)
  drawLiveSoon() { if (!this.liveRaf) this.liveRaf = requestAnimationFrame(() => { this.liveRaf = 0; this.drawLive(); }); },
  sizeLive() { const d = dpr(); this.live.width = Math.round(this.W * d); this.live.height = Math.round(this.H * d); this.live.style.width = this.W + 'px'; this.live.style.height = this.H + 'px'; },
  drawLive(extra) {
    const cv = this.live, ctx = cv.getContext('2d'), d = dpr();
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
    const a = this.act;
    cv.style.mixBlendMode = a && a.tool === 'hl' && !$('#ed').classList.contains('night') ? 'multiply' : 'normal';
    if (a && a.p && (a.tool === 'pen' || a.tool === 'hl') && a.s.pts.length) {
      const s = this.s; ctx.setTransform(d * s, 0, 0, d * s, d * (a.p.x - this.sx), d * (a.p.y - this.sy));
      const st = { ...a.s }; finalizeStroke(st);
      if (st.t === 'hl') { ctx.globalAlpha = 0.42; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = st.c; ctx.lineWidth = st.w; ctx.stroke(strokePath(st)); ctx.globalAlpha = 1; }
      else fillPen(ctx, st);
    }
    if (a && a.tool === 'lasso' && a.poly.length > 2) {
      const s = this.s; ctx.setTransform(d * s, 0, 0, d * s, d * (a.p.x - this.sx), d * (a.p.y - this.sy));
      ctx.beginPath(); ctx.moveTo(a.poly[0], a.poly[1]); for (let i = 2; i < a.poly.length; i += 2) ctx.lineTo(a.poly[i], a.poly[i + 1]);
      ctx.closePath(); ctx.fillStyle = 'rgba(47,158,99,.08)'; ctx.fill();
      ctx.setLineDash([6 / s, 5 / s]); ctx.lineWidth = 1.6 / s; ctx.strokeStyle = '#2f9e63'; ctx.stroke(); ctx.setLineDash([]);
    }
    if (extra && extra.eraser) {
      const r = this.vp.getBoundingClientRect();
      ctx.setTransform(d, 0, 0, d, 0, 0); ctx.beginPath(); ctx.arc(extra.eraser[0] - r.left, extra.eraser[1] - r.top, this.cfg.eraser.size, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(15,17,18,.5)'; ctx.lineWidth = 1.2; ctx.stroke(); ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.fill();
    }
  },

  // ---------- undo / redo ----------
  pushUndo(op) { op.rem = op.rem.map(cloneStroke); op.add = op.add.map(cloneStroke); this.undoS.push(op); if (this.undoS.length > 200) this.undoS.shift(); this.redoS = []; this.updateUndo(); },
  applyOp(op, undo) {
    const p = this.byId.get(op.p.id) || op.p, rem = undo ? op.add : op.rem, add = undo ? op.rem : op.add;
    if (rem.length) p.removeStrokes(rem.map(s => s.id));
    if (add.length) p.addStrokes(add.map(cloneStroke));
    if (op.tB !== undefined) { patchM(p, undo ? op.tA : op.tB, undo ? op.tB : op.tA); p.saveMeta(); this.renderMarks(p); }
    p.rk = null; this.queueRender(p); this.clearSel();
  },
  undo() { this.commitText(); const op = this.undoS.pop(); if (!op) return; this.applyOp(op, true); this.redoS.push(op); this.updateUndo(); },
  redo() { const op = this.redoS.pop(); if (!op) return; this.applyOp(op, false); this.undoS.push(op); this.updateUndo(); },
  updateUndo() { $('#undo').disabled = !this.undoS.length; $('#redo').disabled = !this.redoS.length; $('#undo').style.opacity = this.undoS.length ? 1 : .35; $('#redo').style.opacity = this.redoS.length ? 1 : .35; },

  // ---------- selection (lasso) ----------
  select(p, poly, tap) {
    const ids = new Set(), tids = new Set(), iids = new Set();
    if (tap) {
      const [x, y] = tap;
      const t = (p.meta.texts || []).find(t => { const b = textBox(t); return x >= b[0] - 4 && x <= b[2] + 4 && y >= b[1] - 4 && y <= b[3] + 4; });
      const im = [...(p.meta.imgs || [])].reverse().find(i => x >= i.x && x <= i.x + i.w && y >= i.y && y <= i.y + i.h);
      if (t) tids.add(t.id); else if (im) iids.add(im.id); else return;
    } else {
      if (poly.length < 6) return;
      for (const s of p.strokes) {
        let inn = 0, tot = 0;
        for (let i = 0; i < s.pts.length; i += 3 * Math.max(1, Math.floor(s.pts.length / 60))) { tot++; if (pointInPoly(s.pts[i], s.pts[i + 1], poly)) inn++; }
        if (tot && inn / tot >= 0.6) ids.add(s.id);
      }
      for (const t of p.meta.texts || []) { const b = textBox(t); if (pointInPoly((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, poly)) tids.add(t.id); }
      for (const i of p.meta.imgs || []) if (pointInPoly(i.x + i.w / 2, i.y + i.h / 2, poly)) iids.add(i.id);
    }
    if (!ids.size && !tids.size && !iids.size) return;
    this.sel = { p, ids, tids, iids }; this.refreshSel();
  },
  selBB() {
    const { p, ids, tids, iids } = this.sel; let b = [Infinity, Infinity, -Infinity, -Infinity];
    const add = q => { b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[2]), Math.max(b[3], q[3])]; };
    for (const s of p.strokes) if (ids.has(s.id)) add(s.bb);
    for (const t of p.meta.texts || []) if (tids.has(t.id)) add(textBox(t));
    for (const i of p.meta.imgs || []) if (iids.has(i.id)) add([i.x, i.y, i.x + i.w, i.y + i.h]);
    return b;
  },
  refreshSel() {
    if (!this.sel) return;
    const sel = this.sel, p = sel.p;
    sel.ids = new Set([...sel.ids].filter(id => p.strokes.some(s => s.id === id)));
    sel.tids = new Set([...sel.tids].filter(id => (p.meta.texts || []).some(t => t.id === id)));
    sel.iids = new Set([...(sel.iids || [])].filter(id => (p.meta.imgs || []).some(i => i.id === id)));
    if (!sel.ids.size && !sel.tids.size && !sel.iids.size) { this.clearSel(); return; }
    const b = this.selBB(), s = this.s, pad = 8;
    if (!sel.el) {
      sel.el = document.createElement('div'); sel.el.className = 'sel'; sel.el.innerHTML = '<span class="hnd"></span>';
      sel.el.addEventListener('pointerdown', ev => this.selDrag(ev));
    }
    if (sel.el.parentNode !== p.el) p.el.appendChild(sel.el);
    Object.assign(sel.el.style, { left: (b[0] * s - pad) + 'px', top: (b[1] * s - pad) + 'px', width: ((b[2] - b[0]) * s + pad * 2) + 'px', height: ((b[3] - b[1]) * s + pad * 2) + 'px' });
    if (!this.selBarEl) {
      const bar = document.createElement('div'); bar.id = 'selBar'; $('#ed').appendChild(bar); this.selBarEl = bar;
    }
    const bar = this.selBarEl; bar.hidden = false;
    const onlyImg = sel.iids.size && !sel.ids.size && !sel.tids.size;
    const key = (onlyImg ? 'i' : 'm') + (this.sel.sig || '');
    if (bar.dataset.k !== key) {
      bar.dataset.k = key;
      bar.innerHTML = onlyImg
        ? `<button data-a="star">${ic('star', 18)}Wichtig</button><button data-a="dup">${ic('copy', 18)}</button><button data-a="del" style="color:var(--red)">${ic('trash', 18)}</button>`
        : `<button data-a="color">${ic('palette', 18)}Farbe</button><button data-a="star">${ic('star', 18)}Wichtig</button><button data-a="dup">${ic('copy', 18)}</button><button data-a="copy">Kopieren</button><button data-a="del" style="color:var(--red)">${ic('trash', 18)}</button>`;
      bar.querySelectorAll('[data-a]').forEach(btn => btn.onclick = () => this.selAction(btn.dataset.a, btn));
    }
    this.positionSelBar();
  },
  positionSelBar() {
    if (!this.sel || !this.selBarEl) return;
    const b = this.selBB(), p = this.sel.p, s = this.s;
    const x = p.x - this.sx + ((b[0] + b[2]) / 2) * s, yTop = p.y - this.sy + b[1] * s - 64, yBot = p.y - this.sy + b[3] * s + 16;
    const bw = this.selBarEl.offsetWidth;
    this.selBarEl.style.left = clamp(x - bw / 2, 8, this.W - bw - 8) + 'px';
    this.selBarEl.style.top = clamp(yTop >= 70 ? yTop : yBot, 70, this.H - 60) + 'px';
    this.selBarEl.hidden = false;
  },
  clearSel() { if (!this.sel) return; this.sel.el && this.sel.el.remove(); this.sel = null; if (this.selBarEl) { this.selBarEl.hidden = true; this.selBarEl.dataset.k = ''; } },
  selStrokes() { return this.sel.p.strokes.filter(s => this.sel.ids.has(s.id)); },
  selDrag(ev) {
    ev.stopPropagation(); ev.preventDefault();
    const sel = this.sel; if (!sel || sel.drag) return;
    if (ev.pointerType === 'touch' && this.isBig(ev)) return; // resting palm
    sel.drag = true;
    const p = sel.p, scale = ev.target.classList.contains('hnd');
    const before = this.selStrokes().map(cloneStroke), tB = snapM(p);
    const b0 = this.selBB(), sx = ev.clientX, sy = ev.clientY;
    const el = sel.el; el.setPointerCapture(ev.pointerId);
    const orig = new Map(this.selStrokes().map(s => [s.id, s.pts.slice()]));
    const origT = new Map((p.meta.texts || []).filter(t => sel.tids.has(t.id)).map(t => [t.id, { ...t }]));
    const origI = new Map((p.meta.imgs || []).filter(i => sel.iids.has(i.id)).map(i => [i.id, { ...i }]));
    let raf = 0, moved = false;
    const w0 = new Map(before.map(q => [q.id, q.w]));
    const mv = e => {
      if (e.pointerId !== ev.pointerId || this.sel !== sel) return;
      if (!moved && Math.hypot(e.clientX - sx, e.clientY - sy) < 3) return;
      moved = true;
      const dx = (e.clientX - sx) / this.s, dy = (e.clientY - sy) / this.s;
      const k = scale ? Math.max(0.15, ((b0[2] - b0[0]) + dx) / (b0[2] - b0[0])) : 1;
      for (const s of this.selStrokes()) {
        const o = orig.get(s.id); const P = s.pts;
        for (let i = 0; i < o.length; i += 3) { P[i] = scale ? b0[0] + (o[i] - b0[0]) * k : o[i] + dx; P[i + 1] = scale ? b0[1] + (o[i + 1] - b0[1]) * k : o[i + 1] + dy; }
        if (scale) s.w = w0.get(s.id) * k;
        finalizeStroke(s);
      }
      for (const t of p.meta.texts || []) if (origT.has(t.id)) {
        const o = origT.get(t.id);
        if (scale) { t.x = b0[0] + (o.x - b0[0]) * k; t.y = b0[1] + (o.y - b0[1]) * k; t.s = o.s * k; t.w = o.w * k; } else { t.x = o.x + dx; t.y = o.y + dy; }
      }
      for (const im of p.meta.imgs || []) if (origI.has(im.id)) {
        const o = origI.get(im.id);
        if (scale) { im.x = b0[0] + (o.x - b0[0]) * k; im.y = b0[1] + (o.y - b0[1]) * k; im.w = o.w * k; im.h = o.h * k; } else { im.x = o.x + dx; im.y = o.y + dy; }
      }
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (this.sel !== sel) return; this.renderPage(p, true); this.refreshSel(); });
    };
    const upH = e => {
      if (e.pointerId !== ev.pointerId) return;
      sel.drag = false;
      el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', upH); el.removeEventListener('pointercancel', upH);
      if (!moved || this.sel !== sel) return;
      const after = this.selStrokes();
      if (after.length) p.touchStrokes(after);
      if (sel.tids.size || sel.iids.size) p.saveMeta();
      this.pushUndo({ p, rem: before, add: after, tB, tA: snapM(p) });
      this.renderPage(p); this.refreshSel();
    };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', upH); el.addEventListener('pointercancel', upH);
  },
  applySelColor(c) {
    if (!this.sel) return;
    const p = this.sel.p, before = this.selStrokes().map(cloneStroke), tB = snapM(p);
    const list = this.selStrokes(); list.forEach(s => s.c = c);
    for (const t of p.meta.texts || []) if (this.sel.tids.has(t.id)) t.c = c;
    if (list.length) p.touchStrokes(list); if (this.sel.tids.size) p.saveMeta();
    this.pushUndo({ p, rem: before, add: list, tB, tA: snapM(p) });
    this.renderPage(p);
  },
  clipSel() {
    const { p, tids, iids } = this.sel;
    return { strokes: this.selStrokes().map(cloneStroke), texts: (p.meta.texts || []).filter(t => tids.has(t.id)).map(t => ({ ...t })), imgs: (p.meta.imgs || []).filter(i => iids.has(i.id)).map(i => ({ ...i })) };
  },
  selAction(a, btn) {
    const sel = this.sel; if (!sel) return; const p = sel.p;
    if (a === 'color') {
      const pal = ['#111418', '#1f5fd1', '#d33a3a', '#188a55', '#e5732b', '#7a3ad3', '#ffe14d', '#7ff0b0'];
      openPop(btn, `<div class="colors" style="padding:6px">${pal.map(c => `<button data-c="${c}" style="background:${c}"></button>`).join('')}</div>`, pp => pp.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { this.applySelColor(b.dataset.c); closePop(); }));
    } else if (a === 'del') {
      const tB = snapM(p);
      const rem = this.selStrokes();
      if (sel.ids.size) p.removeStrokes([...sel.ids]);
      if (sel.tids.size || sel.iids.size) { p.meta.texts = (p.meta.texts || []).filter(t => !sel.tids.has(t.id)); p.meta.imgs = (p.meta.imgs || []).filter(i => !sel.iids.has(i.id)); p.saveMeta(); }
      this.pushUndo({ p, rem, add: [], tB, tA: snapM(p) });
      this.clearSel(); this.renderPage(p);
    } else if (a === 'copy') {
      this.clip = this.clipSel();
      // mark the system clipboard, so ⌘V later knows which copy was the last one
      try { navigator.clipboard.writeText(CLIP_TAG).catch(() => { }); } catch { }
      toast('Kopiert – über „Seite“ → Einfügen oder ⌘V einsetzen');
    } else if (a === 'dup') {
      this.clip = this.clipSel();
      this.paste(p, 24);
    } else if (a === 'star') {
      Media.addMark(p, this.selBB());
    }
  },
  paste(p, off = 24) {
    if (!this.clip) { toast('Nichts kopiert'); return; }
    p = p || this.pages[this.cur];
    const strokes = this.clip.strokes.map(s => { const n = cloneStroke(s); n.id = uid('s'); n.ch = null; for (let i = 0; i < n.pts.length; i += 3) { n.pts[i] += off; n.pts[i + 1] += off; } return finalizeStroke(n); });
    const tB = snapM(p);
    const texts = this.clip.texts.map(t => ({ ...t, id: uid('t'), x: t.x + off, y: t.y + off }));
    const imgs = (this.clip.imgs || []).map(i => ({ ...i, id: uid('i'), x: i.x + off, y: i.y + off }));
    if (strokes.length) p.addStrokes(strokes);
    if (texts.length || imgs.length) { p.meta.texts = [...(p.meta.texts || []), ...texts]; p.meta.imgs = [...(p.meta.imgs || []), ...imgs]; p.saveMeta(); }
    this.pushUndo({ p, rem: [], add: strokes, tB, tA: snapM(p) });
    this.renderPage(p);
    if (this.tool !== 'lasso') { this.tool = 'lasso'; LS.set('tool', 'lasso'); this.renderTools(); }
    this.sel = { p, ids: new Set(strokes.map(s => s.id)), tids: new Set(texts.map(t => t.id)), iids: new Set(imgs.map(i => i.id)) }; this.refreshSel();
  },

  // ---------- text ----------
  textAt(p, x, y) {
    if (p.ghost) { toast('Die Seite wird noch geladen'); return; }
    const hit = (p.meta.texts || []).find(t => { const b = textBox(t); return x >= b[0] - 6 && x <= b[2] + 6 && y >= b[1] - 6 && y <= b[3] + 6; });
    const t = hit || { id: uid('t'), x, y: y - (this.cfg.text.s * 0.65), w: Math.max(160, Math.min(560, p.w - x - 30)), s: this.cfg.text.s, c: this.cfg.text.c, b: !!this.cfg.text.b, t: '' };
    this.editText(p, t, !hit);
  },
  editText(p, t, isNew) {
    this.commitText();
    const ta = document.createElement('textarea'); ta.className = 'tbox';
    const s = this.s;
    Object.assign(ta.style, { left: t.x * s + 'px', top: t.y * s + 'px', width: Math.max(120, t.w * s) + 'px', fontSize: t.s * s + 'px', color: t.c, fontWeight: t.b ? 600 : 400 });
    ta.value = t.t;
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
    ta.oninput = fit; ta.addEventListener('keydown', e => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); ta.blur(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); t.b = !t.b; ta.style.fontWeight = t.b ? 600 : 400; }
      e.stopPropagation();
    });
    ta.addEventListener('blur', () => setTimeout(() => this.commitText(), 0));
    p.el.appendChild(ta);
    this.textEd = { p, t, ta, isNew, tB: snapM(p) };
    this.renderPage(p);
    setTimeout(() => { ta.focus(); fit(); }, 20);
  },
  // apply the text toolbar (colour, size, bold) to the box being typed in
  styleEditing() {
    const te = this.textEd; if (!te) return;
    const c = this.cfg.text; Object.assign(te.t, { c: c.c, s: c.s, b: !!c.b });
    Object.assign(te.ta.style, { color: c.c, fontSize: c.s * this.s + 'px', fontWeight: c.b ? 600 : 400 });
    setTimeout(() => te.ta && te.ta.focus(), 0);
  },
  commitText() {
    const te = this.textEd; if (!te) return; this.textEd = null;
    const { p, t, ta, isNew, tB } = te; const v = ta.value.replace(/\s+$/, ''); ta.remove();
    let texts = (p.meta.texts || []).slice(); const at = texts.findIndex(x => x.id === t.id);
    if (at >= 0) { if (v) texts[at] = { ...t, t: v }; else texts.splice(at, 1); } else if (v) texts.push({ ...t, t: v });
    if (window.scrollY || window.scrollX) scrollTo(0, 0); // the on-screen keyboard can leave the page shifted
    const changed = JSON.stringify(texts) !== JSON.stringify(tB.texts) && !(isNew && !v);
    p.meta.texts = texts;
    if (changed) { p.saveMeta(); this.pushUndo({ p, rem: [], add: [], tB, tA: snapM(p) }); }
    this.renderPage(p);
  },
  addTextToPage(text, p) {
    p = p || this.pages[this.cur]; if (!p) return;
    const tB = snapM(p);
    const y = (this.sy + this.H / 2 - p.y) / this.s;
    if (p.ghost) { toast('Die Seite wird noch geladen'); return; }
    const t = { id: uid('t'), x: 70, y: 0, w: p.w - 140, s: 18, c: '#1f5fd1', t: text };
    const th = textBox(t)[3]; t.y = Math.max(20, Math.min(clamp(y, 40, p.h - 60), p.h - th - 30));
    p.meta.texts = [...tB.texts, t]; p.saveMeta();
    this.pushUndo({ p, rem: [], add: [], tB, tA: snapM(p) });
    this.renderPage(p); toast('Auf der Seite eingefügt – mit dem Lasso verschiebbar');
  },

  // ---------- pages ----------
  addPage(i, paper) {
    const nb = D.nb(this.nb.id) || this.nb;
    const ref = this.pages[Math.min(i, this.pages.length - 1)] || this.pages[this.pages.length - 1];
    const pp = paper || (ref && !ref.meta.pdf ? ref.meta.paper : nb.paper) || { t: 'grid', mm: 5, c: 'white' };
    const w = ref && !ref.meta.pdf ? ref.w : 1000, h = ref && !ref.meta.pdf ? ref.h : 1414;
    const id = uid('pg'); const now = Date.now();
    Store.set(`notebooks/${nb.id}/pages/${id}`, { w, h, paper: pp, texts: [], created: now, updated: now });
    const pages = [...(nb.pages || [])]; pages.splice(i, 0, id);
    this.nb = { ...nb, pages }; D.saveNb(this.nb);
    this.buildPages(); this.layout();
    const p = this.byId.get(id); if (p && i >= this.pages.length - 1) { this.sy = p.y - 80; this.clampScroll(); this.applyT(); this.updateVisible(); }
    return p;
  },
  pageMenu(p, anchor) {
    const i = this.pages.indexOf(p);
    menu(anchor, [
      { icon: 'page', label: 'Vorlage ändern', run: () => this.templateDialog([p]) },
      { icon: 'plus', label: 'Seite davor einfügen', run: () => this.addPage(i) },
      { icon: 'plus', label: 'Seite danach einfügen', run: () => this.addPage(i + 1) },
      ...(this.clip ? [{ icon: 'copy', label: 'Einfügen', run: () => this.paste(p, 0) }] : []),
      { icon: 'up', label: 'Nach oben', run: () => this.movePage(i, -1) },
      { icon: 'dn', label: 'Nach unten', run: () => this.movePage(i, 1) },
      { icon: 'star', label: 'Seite als wichtig merken', run: () => Media.addMark(p, [0, 0, p.w, p.h], true) },
      { icon: 'trash', label: 'Seite löschen', red: true, run: () => this.deletePage(p) },
    ]);
  },
  movePage(i, d) {
    const j = i + d; if (j < 0 || j >= this.pages.length) return;
    const pages = [...this.nb.pages]; [pages[i], pages[j]] = [pages[j], pages[i]];
    this.nb = { ...this.nb, pages }; D.saveNb(this.nb); this.buildPages(); this.layout();
  },
  async deletePage(p) {
    if (this.pages.length <= 1) { toast('Die letzte Seite kann nicht gelöscht werden'); return; }
    if (!await askConfirm('Seite löschen?', 'Die Seite und alles darauf werden gelöscht. Das kann nicht rückgängig gemacht werden.')) return;
    this.commitText(); this.clearSel();
    this.undoS = this.undoS.filter(o => o.p.id !== p.id); this.redoS = this.redoS.filter(o => o.p.id !== p.id); this.updateUndo();
    const pages = this.nb.pages.filter(x => x !== p.id); this.nb = { ...this.nb, pages }; D.saveNb(this.nb);
    p.dirty.clear(); p.dead = true; p.unload(); p.strokes = [];
    Store.readCol(p.base + '/ink').then(list => list.forEach(r => Store.del(r.path))); Store.del(p.base);
    this.buildPages(); this.layout();
  },
  templateDialog(pages, all) {
    const p0 = pages[0]; let cur = { ...(p0.meta.paper || { t: 'grid', mm: 5, c: 'white' }) }; let orient = p0.w > p0.h ? 'q' : 'h';
    const m = openModal(`<h2>Vorlage</h2><div id="pp"></div>
      <div class="row2" style="margin-top:14px"><label class="field"><span>Kästchengröße: <b id="mmv">${cur.mm || 5}</b> mm</span><input type="range" id="mm" min="3" max="10" step="0.5" value="${cur.mm || 5}" style="padding:0;background:none;border:0;accent-color:var(--mintd)"></label>
      <div class="field"><span>Papierfarbe</span><div class="colors" id="pc">${Object.entries(PAPER_COLORS).map(([k, v]) => `<button data-c="${k}" title="${v.name}" style="background:${v.bg}" class="${cur.c === k ? 'on' : ''}"></button>`).join('')}</div></div></div>
      <div class="field"><span>Format</span><div class="seg" id="or"><button data-o="h" class="${orient === 'h' ? 'on' : ''}">A4 hoch</button><button data-o="q" class="${orient === 'q' ? 'on' : ''}">A4 quer</button></div></div>
      <label style="display:flex;gap:10px;align-items:center;margin-top:6px"><input type="checkbox" id="allP" ${all ? 'checked' : ''} style="width:22px;height:22px"> Für alle Seiten dieses Notizbuchs übernehmen</label>
      <p class="hint">PDF-Seiten behalten ihren Hintergrund.</p>
      <div class="mfoot"><button class="btn" data-x>Abbrechen</button><button class="btn pri" data-ok>Übernehmen</button></div>`, { wide: true });
    const draw = () => { $('#pp').innerHTML = paperPicker(cur, null, cur.c); $$('#pp [data-p]').forEach(b => b.onclick = () => { const P = PAPERS[+b.dataset.p]; cur = { ...cur, t: P.t, mm: P.mm }; $('#mm').value = cur.mm; $('#mmv').textContent = cur.mm; draw(); }); };
    draw();
    $('#mm').oninput = e => { cur.mm = +e.target.value; $('#mmv').textContent = cur.mm; draw(); };
    $$('#pc [data-c]').forEach(b => b.onclick = () => { cur.c = b.dataset.c; $$('#pc button').forEach(x => x.classList.toggle('on', x === b)); draw(); });
    $$('#or [data-o]').forEach(b => b.onclick = () => { orient = b.dataset.o; $$('#or button').forEach(x => x.classList.toggle('on', x === b)); });
    m.querySelector('[data-x]').onclick = () => closeModal();
    m.querySelector('[data-ok]').onclick = () => {
      const list = $('#allP').checked ? this.pages : pages;
      for (const p of list) {
        if (p.meta.pdf) continue;
        p.meta.paper = { ...cur };
        if (orient === 'q') { p.meta.w = 1414; p.meta.h = 1000; } else { p.meta.w = 1000; p.meta.h = 1414; }
        p.saveMeta(); this.stylePage(p); p.rk = null;
      }
      if ($('#allP').checked) { this.nb = { ...this.nb, paper: { ...cur } }; D.saveNb(this.nb); }
      LS.set('lastPaper', cur);
      closeModal(); this.layout();
    };
  },
  moreMenu(anchor) {
    const hid = id => { const b = $(id); return b && getComputedStyle(b).display === 'none'; };
    const extra = [];
    if (hid('#calcBtn')) extra.push({ icon: 'calc', label: 'Rechner', run: () => Calc.open() });
    if (hid('#imgBtn')) extra.push({ icon: 'camera', label: 'Kamera und Bilder …', run: () => $('#imgBtn').click() });
    if (hid('#edTop [data-theme-btn]')) extra.push({ icon: Media.isDark() ? 'sun' : 'moon', label: 'Hell / Dunkel umschalten', run: () => Media.toggleTheme() });
    menu(anchor, [...extra,
      { icon: 'scan', label: 'Dokument scannen', run: () => Scan.open('scan') },
      { icon: 'image', label: 'Bild einfügen', run: () => Media.pick() },
      { icon: 'page', label: 'Vorlage für alle Seiten', run: () => this.templateDialog(this.pages, true) },
      { icon: 'edit', label: 'Notizbuch umbenennen', run: async () => { const t = await askText('Notizbuch umbenennen', this.nb.title); if (t) { this.nb = { ...this.nb, title: t }; D.saveNb(this.nb); $('#edTitle').textContent = t; } } },
      { icon: 'down', label: 'PDF-Seiten anhängen', run: () => PDF.pick(this.nb.id) },
      { icon: 'down', label: 'Als PDF exportieren', run: () => Export.notebookPdf(this.nb.id) },
      { icon: 'desk', label: 'Einstellungen', run: () => Settings.open() },
    ]);
  },
  markSaving() { },
  renderMarks(p) { Media.renderMarks(p); },
};
const CLIP_TAG = 'Lernheft-Auswahl';
function snapM(p) { return JSON.parse(JSON.stringify({ texts: p.meta.texts || [], imgs: p.meta.imgs || [], marks: p.meta.marks || [] })); }
// undo/redo touches only what the step changed: things added meanwhile (also on another device) stay
function patchM(p, from, to) {
  for (const k of ['texts', 'imgs', 'marks']) {
    const F = new Map((from[k] || []).map(x => [x.id, x])), T = new Map((to[k] || []).map(x => [x.id, x]));
    let list = (p.meta[k] || []).filter(x => !(F.has(x.id) && !T.has(x.id)));
    for (const [id, x] of T) {
      if (F.has(id) && same(F.get(id), x)) continue;
      const i = list.findIndex(y => y.id === id); if (i >= 0) list[i] = clone(x); else list.push(clone(x));
    }
    p.meta[k] = list;
  }
}
function cloneStroke(s) { const n = { id: s.id, t: s.t, c: s.c, w: s.w, pts: s.pts.slice(), ch: s.ch }; return finalizeStroke(n); }

// ---- wire editor events ----
{
  const vp = Ed.vp;
  vp.addEventListener('pointerdown', e => Ed.down(e));
  vp.addEventListener('pointermove', e => Ed.move(e));
  vp.addEventListener('pointerup', e => Ed.up(e));
  vp.addEventListener('pointercancel', e => Ed.up(e));
  vp.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch' && !Ed.act) Ed.drawLive(); });
  vp.addEventListener('wheel', e => Ed.wheel(e), { passive: false });
  vp.addEventListener('contextmenu', e => e.preventDefault());
  // Safari pinch gesture events would zoom the whole page – block them
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => e.preventDefault()));
  vp.addEventListener('touchstart', e => { if (!e.target.closest('button, textarea, .sel')) e.preventDefault(); }, { passive: false });
  $('#back').onclick = () => Ed.close();
  $('#undo').onclick = () => Ed.undo();
  $('#redo').onclick = () => Ed.redo();
  $('#moreBtn').onclick = e => Ed.moreMenu(e.currentTarget);
  $('#zoomInd').onclick = () => Ed.zoomTo(1);
  $('#pgInd').onclick = e => Ed.pageJump(e.currentTarget);
  const onResize = () => { if (!Ed.open) return; const f = [Ed.W / 2, Ed.H / 2]; const sx = Ed.sx, sy = Ed.sy; const oldBase = Ed.base; Ed.measure(); Ed.sizeLive(); if (Math.abs(oldBase - Ed.base) > 0.001) { Ed.commitZoom(Ed.z, f, sx, sy, [Ed.W / 2, Ed.H / 2]); } else Ed.layout(); };
  addEventListener('resize', () => { clearTimeout(Ed.rsT); Ed.rsT = setTimeout(onResize, 120); });
  document.addEventListener('keydown', e => {
    if (!Ed.open || e.target.closest('input,textarea,select')) return;
    if (!$('#modalWrap').hidden || !$('#ov').hidden || !$('#scan').hidden) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? Ed.redo() : Ed.undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); Ed.redo(); return; }
    if (mod && e.key.toLowerCase() === 'c' && Ed.sel) { e.preventDefault(); Ed.selAction('copy'); return; }
    // ⌘V: let the browser deliver the clipboard (pictures!); if it does not, use what was copied inside the app
    if (mod && e.key.toLowerCase() === 'v') { clearTimeout(Ed.pasteT); Ed.pasteT = setTimeout(() => Ed.paste(null, 24), 120); return; }
    if ((e.key === 'Backspace' || e.key === 'Delete') && Ed.sel) { e.preventDefault(); Ed.selAction('del'); return; }
    if (e.key === ' ' && !Ed.space) { Ed.space = true; Ed.vp.classList.add('pan'); e.preventDefault(); return; }
    if (mod) return;
    const k = { p: 'pen', h: 'hl', e: 'eraser', l: 'lasso', t: 'text' }[e.key.toLowerCase()];
    if (k) Ed.setTool(k);
    if (e.key === 'Escape') Ed.clearSel();
  });
  document.addEventListener('keyup', e => { if (e.key === ' ') { Ed.space = false; Ed.vp.classList.toggle('pan', Ed.tool === 'hand'); } });
  addEventListener('blur', () => { if (Ed.space) { Ed.space = false; Ed.vp.classList.toggle('pan', Ed.tool === 'hand'); } });
  if (document.fonts) document.fonts.ready.then(() => { if (Ed.open) Ed.pages.forEach(p => { p.rk = null; }), Ed.updateVisible(); });
}

// ===== PDF import / rendering, page images, export =====
const loadScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
const PDF = {
  lib: null, docs: new Map(), cache: new Map(),
  async load() {
    if (this.lib) return this.lib;
    if (!APP.local) await loadScript(LIBS.pdfWorker);
    await loadScript(LIBS.pdf);
    this.lib = window.pdfjsLib; if (APP.local) this.lib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker; return this.lib;
  },
  url: pdf => pdf.u || ('/_blob/' + pdf.a),
  async doc(url, data) {
    if (this.docs.has(url)) return this.docs.get(url);
    const pr = (async () => {
      const lib = await this.load();
      if (!data) data = await Files.bytes(url);
      return lib.getDocument({ data, isEvalSupported: false }).promise;
    })();
    this.docs.set(url, pr); pr.catch(() => this.docs.delete(url));
    return pr;
  },
  async pageCanvas(url, pno, widthPx) {
    const key = url + '|' + pno + '|' + widthPx;
    if (this.cache.has(key)) return this.cache.get(key);
    const pr = (async () => {
      try {
        const doc = await this.doc(url), page = await doc.getPage(pno);
        const v1 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: widthPx / v1.width });
        const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        return c;
      } catch (e) { console.warn(e); return null; }
    })();
    this.cache.set(key, pr);
    pr.then(c => { if (!c && this.cache.get(key) === pr) this.cache.delete(key); }); // failed (offline): may be tried again
    while (this.cache.size > 5) this.cache.delete(this.cache.keys().next().value); // full-size pages are big, tablets run out of memory
    return pr;
  },
  pick(appendTo) { this.appendTo = appendTo || null; $('#pdfFile').value = ''; $('#pdfFile').click(); },
  async importFile(file) {
    const assets = await claude.use('assets').catch(() => null);
    if (!assets) { toast('PDF-Import ist hier nicht verfügbar (Uploads nicht freigegeben).', 4000); return; }
    if (file.size > 32 * 1024 * 1024 && !APP.local) { toast('Die PDF ist zu groß (höchstens 32 MB)', 5000); return; }
    const pg = progress('PDF importieren', `„${file.name}“ wird ${APP.local ? 'gespeichert' : 'hochgeladen'}…`);
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      pg.set(.2);
      const up = await assets.upload(file);
      pg.set(.6, 'Seiten werden vorbereitet…');
      const url = '/_blob/' + up.id;
      const doc = await this.doc(url, data.slice());
      const n = doc.numPages, now = Date.now();
      const sizes = [];
      for (let i = 1; i <= n; i++) { const v = (await doc.getPage(i)).getViewport({ scale: 1 }); sizes.push(1000 * v.height / v.width); pg.set(.6 + .35 * i / n); }
      let nb;
      if (this.appendTo) nb = D.nb(this.appendTo);
      else nb = D.createNotebook({ title: file.name.replace(/\.pdf$/i, ''), folder: D.folders.some(f => f.id === Lib.folder) ? Lib.folder : null, color: COVERS[(D.notebooks.size + 1) % COVERS.length], paper: { t: 'blank', c: 'white' }, pages: 0 });
      const ids = [];
      for (let i = 1; i <= n; i++) {
        const id = uid('pg'); ids.push(id);
        Store.set(`notebooks/${nb.id}/pages/${id}`, { w: 1000, h: Math.round(sizes[i - 1]), paper: { t: 'blank', c: 'white' }, pdf: { a: up.id, p: i }, texts: [], created: now, updated: now });
      }
      const cur = D.nb(nb.id) || nb;
      D.saveNb({ ...cur, pages: [...(cur.pages || []), ...ids], pdf: up.id });
      pg.close();
      toast(n === 1 ? '1 Seite importiert' : n + ' Seiten importiert');
      if (Ed.open && Ed.nb.id === nb.id) { Ed.nb = D.nb(nb.id); Ed.buildPages(); Ed.layout(); }
      else Ed.openNb(nb.id);
    } catch (e) {
      console.warn(e); pg.close();
      toast(e && e.name === 'PasswordException' ? 'Diese PDF ist mit einem Passwort geschützt und kann nicht importiert werden.' : 'PDF konnte nicht importiert werden: ' + ((e && (e.message || e.code)) || 'keine Verbindung'), 5000);
    }
  },
};
$('#pdfFile').onchange = e => { const f = e.target.files[0]; if (f) PDF.importFile(f); };

// Load a page (meta + strokes) without opening it in the editor
async function loadPageData(nbId, pgId) {
  const live = Ed.open && Ed.byId.get(pgId);
  if (live && live.loaded) return { meta: live.meta, strokes: live.strokes };
  const base = `notebooks/${nbId}/pages/${pgId}`;
  const meta = (await Store.readDoc(base)) || { w: 1000, h: 1414, paper: { t: 'blank' }, texts: [] };
  const rows = await Store.readCol(base + '/ink');
  const strokes = [];
  for (const r of rows.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))) for (const e of r.data.s || []) { const s = decodeStroke(e); if (s) strokes.push(s); }
  return { meta, strokes };
}
// Render a page to a canvas (for export and previews). crop = [x0,y0,x1,y1] in page units
async function pageImage({ meta, strokes }, widthPx = 1100, crop = null) {
  const W = meta.w || 1000, H = meta.h || 1414;
  const [x0, y0, x1, y1] = crop || [0, 0, W, H];
  const r = widthPx / (x1 - x0);
  const c = document.createElement('canvas'); c.width = Math.round((x1 - x0) * r); c.height = Math.round((y1 - y0) * r);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.setTransform(r, 0, 0, r, -x0 * r, -y0 * r);
  if (meta.pdf) { const src = await PDF.pageCanvas(PDF.url(meta.pdf), meta.pdf.p, Math.min(2800, Math.round(W * r))); if (src) ctx.drawImage(src, 0, 0, W, H); }
  else { const img = await paperImage(meta.paper || { t: 'blank' }, W, H); if (img) ctx.drawImage(img, 0, 0, W, H); }
  if ((meta.imgs || []).length) { await Promise.all(meta.imgs.map(i => loadImg(imgSrc(i)))); drawImgs(ctx, meta.imgs); }
  // ink on its own layer (highlighter multiplies only with ink), cropped to the same window
  const tmp = document.createElement('canvas'); tmp.width = c.width; tmp.height = c.height;
  const t = tmp.getContext('2d'); t.setTransform(r, 0, 0, r, -x0 * r, -y0 * r);
  const vis = strokes.filter(s => s.bb[2] >= x0 && s.bb[0] <= x1 && s.bb[3] >= y0 && s.bb[1] <= y1);
  drawStrokes(t, vis, tmp.width, tmp.height, r, x0, y0); drawTexts(t, meta.texts);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(tmp, 0, 0);
  return c;
}
const toBlob = (c, type = 'image/jpeg', q = 0.86) => new Promise(res => c.toBlob(res, type, q));

const Export = {
  async notebookPdf(nbId) {
    const dl = await claude.use('downloads').catch(() => null);
    if (!dl) { toast('Export ist in dieser Ansicht nicht verfügbar'); return; }
    const nb = D.nb(nbId); if (!nb) return;
    if (Ed.open) { Ed.commitText(); Ed.pages.forEach(p => p.flushNow()); }
    const pg = progress('PDF exportieren', 'Seiten werden vorbereitet…');
    try {
      if (!window.jspdf) await loadScript(LIBS.jspdf);
      const { jsPDF } = window.jspdf; let doc = null;
      for (let i = 0; i < nb.pages.length; i++) {
        const data = await loadPageData(nbId, nb.pages[i]);
        const W = data.meta.w || 1000, H = data.meta.h || 1414, mmW = 210, mmH = 210 * H / W;
        const c = await pageImage(data, 1600);
        const url = c.toDataURL('image/jpeg', 0.88);
        if (!doc) doc = new jsPDF({ unit: 'mm', format: [mmW, mmH], orientation: W > H ? 'l' : 'p' });
        else doc.addPage([mmW, mmH], W > H ? 'l' : 'p');
        doc.addImage(url, 'JPEG', 0, 0, mmW, mmH);
        pg.set((i + 1) / nb.pages.length, `Seite ${i + 1} von ${nb.pages.length}`);
      }
      const blob = doc.output('blob');
      pg.close();
      await dl.save({ filename: ((nb.title || '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'Notizbuch') + '.pdf', data: blob });
    } catch (e) { pg.close(); if (!e || e.code !== 'declined') toast('Export fehlgeschlagen: ' + ((e && (e.message || e.code)) || 'keine Verbindung'), 4000); }
  },
  async backup() {
    const dl = await claude.use('downloads').catch(() => null);
    if (!dl) { toast('Sicherung ist in dieser Ansicht nicht verfügbar'); return; }
    toast('Sicherung wird erstellt…', 8000);
    if (Ed.open) { Ed.commitText(); Ed.pages.forEach(p => p.flushNow()); }
    const out = { app: 'Lernheft', version: 2, at: Date.now(), docs: {} };
    const put = (p, d) => { if (d) out.docs[p] = d; };
    put('app/folders', await Store.readDoc('app/folders'));
    for (const nb of D.notebooks.values()) {
      const { id, ...b } = nb; put('notebooks/' + id, b);
      for (const r of await Store.readCol(`notebooks/${id}/pages`)) {
        put(r.path, r.data);
        for (const k of await Store.readCol(r.path + '/ink')) put(k.path, k.data);
      }
    }
    try {
      await dl.save({ filename: 'Lernheft-Sicherung-' + dayKey() + '.json', data: await Files.exportBlob(out) });
      LS.set('lastBackup', Date.now()); toast('Sicherung gespeichert'); if (!Ed.open) Lib.render();
    } catch (e) { console.warn(e); if (!e || e.code !== 'declined') toast('Sicherung fehlgeschlagen', 4000); }
  },
  async restore(file) {
    try {
      const j = JSON.parse(await file.text());
      if (j.app !== 'Lernheft' || !j.docs) throw new Error('Keine Lernheft-Sicherung');
      const n = Object.keys(j.docs).length;
      if (!await askConfirm('Sicherung einspielen?', `${n} Einträge werden wiederhergestellt. Notizbücher, die es schon gibt, bekommen den Stand aus der Sicherung.`, 'Einspielen')) return;
      if (Ed.open) { Ed.close(); await sleep(350); }
      toast('Sicherung wird eingespielt…', 60000);
      if (Files.importAll) await Files.importAll(j.files || {});
      const ok = /^(app\/folders|notebooks\/[^/]+(\/pages\/[^/]+(\/ink\/[^/]+)?)?|x)$/;
      // strokes written after the backup would mix with the old ones: a restored page is exactly the page from the backup
      for (const p of Object.keys(j.docs)) if (/^notebooks\/[^/]+\/pages\/[^/]+$/.test(p)) for (const r of await Store.readCol(p + '/ink')) if (!j.docs[r.path]) Store.del(r.path);
      // keep modules that were added since
      const fo = j.docs['app/folders'], cur = await Store.readDoc('app/folders');
      if (fo && cur && cur.list) fo.list = [...(fo.list || []), ...cur.list.filter(f => !(fo.list || []).some(x => x.id === f.id))];
      for (const [p, d] of Object.entries(j.docs)) if (ok.test(p) && d && typeof d === 'object') Store.set(p, d);
      toast('Sicherung eingespielt'); Lib.show('all');
    } catch (e) { toast('Sicherung ungültig: ' + e.message, 4000); }
  },
};

// ===== Search in notes, side panel =====
const linkLaws = h => h;

// ===== Search in notes, side panels =====
async function searchNotes(q) {
  const words = q.toLowerCase().split(/\s+/).filter(w => w.length > 1); if (!words.length) return [];
  const out = [];
  for (const nb of D.notebooks.values()) {
    const rows = await Store.readCol(`notebooks/${nb.id}/pages`);
    const byId = new Map(rows.map(r => [r.id, r.data]));
    (nb.pages || []).forEach((id, i) => {
      const m = byId.get(id); if (!m) return;
      const txt = ((m.ocr || '') + '\n' + (m.texts || []).map(t => t.t).join('\n'));
      const low = txt.toLowerCase(); const score = words.reduce((a, w) => a + (low.includes(w) ? 1 : 0), 0);
      if (!score) return;
      const at = Math.max(0, low.indexOf(words.find(w => low.includes(w))) - 60);
      out.push({ nb, id, i, score, snip: txt.slice(at, at + 220).replace(/\s+/g, ' ') });
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

function setDrawer(on) {
  const was = document.body.classList.contains('dopen');
  on = on || $('#calc').classList.contains('open');
  document.body.classList.toggle('dopen', on);
  if (was !== on) setTimeout(() => dispatchEvent(new Event('resize')), 280);
}

// ===== Library =====
const Lib = {
  folder: LS.get('libFolder', 'all'), day: null, q: '',
  show(view, day) {
    this.folder = view; this.day = day || null; LS.set('libFolder', view); $('#q').value = '';
    $('#side').classList.remove('open'); $('#scrim').hidden = true;
    if (Ed.open) Ed.close(true), $('#ed').hidden = true, $('#lib').hidden = false;
    this.render();
  },
  renderSide() {
    const counts = {}; for (const nb of D.notebooks.values()) counts[nb.folder || ''] = (counts[nb.folder || ''] || 0) + 1;
    $('#cntAll').textContent = D.notebooks.size || '';
    $('#folderList').innerHTML = D.folders.map(f => `<button class="nav${this.folder === f.id ? ' on' : ''}" data-f="${esc(f.id)}"><span class="dot" style="background:${esc(f.color)}"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.name)}</span><span class="n">${counts[f.id] || ''}</span></button>`).join('') +
      (D.folders.length ? '' : `<p class="hint" style="padding:0 12px">Lege für jedes Fach einen Ordner an.</p>`);
    $$('#side .nav[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === this.folder));
    $$('#folderList [data-f]').forEach(b => {
      let held = false;
      b.onclick = () => { if (held) { held = false; return; } this.show(b.dataset.f); };
      b.oncontextmenu = e => { e.preventDefault(); this.folderMenu(b.dataset.f, b); };
      let lt; b.onpointerdown = () => { held = false; lt = setTimeout(() => { held = true; this.folderMenu(b.dataset.f, b); }, 550); }; b.onpointerup = b.onpointerleave = b.onpointercancel = () => clearTimeout(lt);
    });
  },
  render() {
    if (!$('#lib').hidden || !Ed.open) this.renderSide();
    const body = $('#libBody'), f = this.folder, q = $('#q').value.trim();
    const folder = D.folders.find(x => x.id === f);
    $('#libTitle').textContent = q ? 'Suche' : f === 'all' ? 'Alle Notizbücher' : f === 'recent' ? 'Zuletzt bearbeitet' : f === 'marks' ? 'Wichtig' : folder ? folder.name : 'Notizbücher';
    if (q) { this.renderSearch(q); return; }
    if (f === 'marks') { Media.renderMarksView(body); return; }
    let list = [...D.notebooks.values()];
    if (folder) list = list.filter(n => n.folder === f);
    list.sort((a, b) => f === 'recent' ? (b.updated || 0) - (a.updated || 0) : (a.title || '').localeCompare(b.title || '', 'de'));
    if (f === 'recent') list = list.slice(0, 12);
    let h = '';
    if (f === 'all' && D.ready) {
      const lb = LS.get('lastBackup', 0), days = Math.floor((Date.now() - lb) / 864e5);
      const backup = !lb ? 'Deine Notizen liegen nur auf diesem Gerät. Speichere ab und zu eine Sicherung, am besten in Google Drive.' : days < 1 ? 'Heute gesichert. Alles gut.' : `Zuletzt gesichert vor ${days} ${days === 1 ? 'Tag' : 'Tagen'}.${days > 13 ? ' Zeit für eine neue Sicherung!' : ''}`;
      const last = [...D.notebooks.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0))[0];
      h += `<div class="hero"><div class="hcard m"><span class="hint" style="margin:0;color:#0f1112;opacity:.7">${esc(fmtDay(dayKey()))}</span><h2>${last ? 'Weiter mit „' + esc(last.title) + '“' : 'Willkommen im Lernheft'}</h2><p>${last ? 'Zuletzt bearbeitet ' + esc(fmtAgo(last.updated)) + '.' : 'Leg ein Notizbuch an oder importiere ein Arbeitsblatt als PDF.'}</p><div style="display:flex;gap:8px;flex-wrap:wrap">${last ? `<button class="btn pri" data-open="${esc(last.id)}">Öffnen</button>` : `<button class="btn pri" data-new>Notizbuch anlegen</button>`}</div></div>
        <div class="hcard"><h2>Sicherung</h2><p>${backup}</p><div><button class="btn" data-bk>${ic('down', 18)} Sicherung speichern</button></div></div></div>`;
    }
    if (!D.ready) h += `<p class="hint">Lade Notizbücher…</p>`;
    else if (!list.length) h += `<div class="empty"><p>${folder ? 'In diesem Fach gibt es noch keine Notizbücher.' : 'Noch keine Notizbücher.'}</p><button class="btn pri" data-new>${ic('plus', 18)} Notizbuch anlegen</button></div>`;
    else {
      if (f === 'all') {
        // group by module
        const groups = [...D.folders.map(fd => ({ fd, items: list.filter(n => n.folder === fd.id) })), { fd: null, items: list.filter(n => !n.folder || !D.folders.some(x => x.id === n.folder)) }].filter(g => g.items.length);
        h += groups.map(g => `<div class="secT">${g.fd ? `<span class="dot" style="background:${esc(g.fd.color)}"></span>${esc(g.fd.name)}` : 'Ohne Fach'}</div><div class="grid" style="margin-bottom:30px">${g.items.map(n => this.card(n)).join('')}</div>`).join('');
      } else h += `<div class="grid">${list.map(n => this.card(n)).join('')}</div>`;
    }
    body.innerHTML = h;
    this.wire(body);
  },
  card(n) {
    const pg = (n.pages || []).length;
    return `<div class="nb"><button class="cover${n.pdf ? ' pdf' : ''}" data-open="${esc(n.id)}" style="background:${esc(n.color || COVERS[0])};background-image:linear-gradient(90deg,rgba(0,0,0,.06) 0 14px,transparent 14px)" aria-label="${esc(n.title)} öffnen"><span class="lbl">${esc(n.title)}</span><span class="pg">${pg} ${pg === 1 ? 'Seite' : 'Seiten'}</span></button>
      <button class="more" data-nbm="${esc(n.id)}" aria-label="Optionen">${ic('edit', 18)}</button>
      <div class="t">${esc(n.title)}</div><div class="m">${esc(fmtAgo(n.updated))}</div></div>`;
  },
  wire(root) {
    root.querySelectorAll('[data-open]').forEach(b => b.onclick = () => Ed.openNb(b.dataset.open));
    root.querySelectorAll('[data-bk]').forEach(b => b.onclick = () => Export.backup());
    root.querySelectorAll('[data-new]').forEach(b => b.onclick = () => this.newDialog());
    root.querySelectorAll('[data-nbm]').forEach(b => b.onclick = e => { e.stopPropagation(); this.nbMenu(b.dataset.nbm, b); });
  },
  async renderSearch(q) {
    const body = $('#libBody'), ql = q.toLowerCase();
    const titles = [...D.notebooks.values()].filter(n => (n.title || '').toLowerCase().includes(ql));
    body.innerHTML = (titles.length ? `<div class="secT">Notizbücher</div><div class="grid" style="margin-bottom:24px">${titles.map(n => this.card(n)).join('')}</div>` : '') + `<div class="secT">In deinen Notizen</div><p class="hint" id="srch">Suche…</p>`;
    this.wire(body);
    const token = this.sTok = Symbol();
    const hits = await searchNotes(q);
    if (this.sTok !== token) return;
    const ws = q.split(/\s+/).filter(w => w.length > 1).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const hl = s => ws.length ? s.split(new RegExp('(' + ws.join('|') + ')', 'gi')).map((x, i) => i % 2 ? `<mark>${esc(x)}</mark>` : esc(x)).join('') : esc(s);
    $('#srch').outerHTML = hits.length ? hits.slice(0, 30).map(h => `<button class="hit" data-hit="${esc(h.nb.id)}" data-i="${h.i}"><b>${esc(h.nb.title)} · Seite ${h.i + 1}</b><span>…${hl(h.snip)}…</span></button>`).join('') :
      `<p class="hint">Keine Treffer. Gesucht wird in den Titeln und in getipptem Text, nicht in der Handschrift.</p>`;
    body.querySelectorAll('[data-hit]').forEach(b => b.onclick = async () => { await Ed.openNb(b.dataset.hit); const p = Ed.pages[+b.dataset.i]; if (p) setTimeout(() => Ed.scrollToY(p.y - 76), 120); });
  },
  newDialog(preset = {}) {
    let paper = LS.get('lastPaper', { t: 'grid', mm: 5, c: 'white' });
    let color = COVERS[D.notebooks.size % COVERS.length];
    const fdef = preset.folder || (D.folders.some(f => f.id === this.folder) ? this.folder : '');
    const m = openModal(`<h2>Neues Notizbuch</h2>
      <label class="field"><span>Titel</span><input id="nbT" placeholder="z. B. Mathe – Funktionen" value="${esc(preset.title || '')}" autofocus></label>
      <div class="row2"><label class="field"><span>Fach</span><select id="nbF"><option value="">Ohne Fach</option>${D.folders.map(f => `<option value="${esc(f.id)}" ${f.id === fdef ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}<option value="__new">+ Neues Fach…</option></select></label>
      <div class="field"><span>Umschlag</span><div class="colors" id="nbC">${COVERS.map(c => `<button data-c="${c}" style="background:${c}" class="${c === color ? 'on' : ''}"></button>`).join('')}</div></div></div>
      <div class="field"><span>Papier</span><div id="nbP"></div></div>
      <div class="mfoot"><button class="btn" data-x>Abbrechen</button><button class="btn pri" data-ok>Anlegen</button></div>`, { wide: true });
    const drawP = () => { $('#nbP').innerHTML = paperPicker(paper, null, paper.c); $$('#nbP [data-p]').forEach(b => b.onclick = () => { const P = PAPERS[+b.dataset.p]; paper = { ...paper, t: P.t, mm: P.mm }; drawP(); }); };
    drawP();
    $$('#nbC [data-c]').forEach(b => b.onclick = () => { color = b.dataset.c; $$('#nbC button').forEach(x => x.classList.toggle('on', x === b)); });
    $('#nbF').onchange = async e => { if (e.target.value === '__new') { const title = $('#nbT').value; const n = await askText('Neues Fach', '', { label: 'Name des Fachs' }); if (n) { await D.syncFolders(); this.newDialog({ title, folder: D.addFolder(n).id }); } else this.newDialog({ title }); } };
    m.querySelector('[data-x]').onclick = () => closeModal();
    const go = () => {
      const title = $('#nbT').value.trim() || 'Notizen ' + new Date().toLocaleDateString('de-DE');
      const folder = $('#nbF').value === '__new' ? '' : $('#nbF').value;
      LS.set('lastPaper', paper);
      const nb = D.createNotebook({ title, folder: folder || null, color, paper });
      closeModal(); Ed.openNb(nb.id);
    };
    m.querySelector('[data-ok]').onclick = go;
    $('#nbT').onkeydown = e => { if (e.key === 'Enter') go(); };
  },
  nbMenu(id, anchor) {
    const nb = D.nb(id);
    menu(anchor, [
      { icon: 'edit', label: 'Umbenennen', run: async () => { const t = await askText('Umbenennen', nb.title); if (t) D.saveNb({ ...D.nb(id), title: t }); } },
      { icon: 'folder', label: 'In anderes Fach', run: () => this.moveDialog(id) },
      { icon: 'palette', label: 'Umschlagfarbe', run: () => { const m = openModal(`<h2>Umschlag</h2><div class="colors">${COVERS.map(c => `<button data-c="${c}" style="background:${c}"></button>`).join('')}</div>`); m.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { D.saveNb({ ...D.nb(id), color: b.dataset.c }); closeModal(); }); } },
      { icon: 'down', label: 'Als PDF exportieren', run: () => Export.notebookPdf(id) },
      { icon: 'trash', label: 'Löschen', red: true, run: async () => { if (await askConfirm('Notizbuch löschen?', `„${nb.title}“ mit allen ${(nb.pages || []).length} Seiten wird gelöscht. Das kann nicht rückgängig gemacht werden.`)) D.deleteNotebook(id); } },
    ]);
  },
  moveDialog(id) {
    const m = openModal(`<h2>Fach wählen</h2><div style="display:flex;flex-direction:column;gap:6px">${[{ id: '', name: 'Ohne Fach', color: '#dfe3e6' }, ...D.folders].map(f => `<button class="nav" data-m="${esc(f.id)}"><span class="dot" style="background:${esc(f.color)}"></span>${esc(f.name)}</button>`).join('')}</div>`);
    m.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { D.saveNb({ ...D.nb(id), folder: b.dataset.m || null }); closeModal(); });
  },
  folderMenu(fid, anchor) {
    const f = D.folders.find(x => x.id === fid); if (!f) return;
    menu(anchor, [
      { icon: 'plus', label: 'Notizbuch in diesem Fach', run: () => this.newDialog({ folder: fid }) },
      { icon: 'edit', label: 'Umbenennen', run: async () => { const n = await askText('Fach umbenennen', f.name); if (n) { D.folders = D.folders.map(x => x.id === fid ? { ...x, name: n } : x); D.saveFolders(); } } },
      { icon: 'palette', label: 'Farbe', run: () => { const m = openModal(`<h2>Farbe für „${esc(f.name)}“</h2><div class="colors">${COVERS.map(c => `<button data-c="${c}" style="background:${c}"></button>`).join('')}</div>`); m.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { D.folders = D.folders.map(x => x.id === fid ? { ...x, color: b.dataset.c } : x); D.saveFolders(); closeModal(); }); } },
      { icon: 'up', label: 'Nach oben', run: () => { const i = D.folders.indexOf(f); if (i > 0) { const a = [...D.folders];[a[i - 1], a[i]] = [a[i], a[i - 1]]; D.folders = a; D.saveFolders(); } } },
      { icon: 'trash', label: 'Fach löschen', red: true, run: async () => { if (await askConfirm('Fach löschen?', 'Die Notizbücher bleiben erhalten und landen unter „Ohne Fach“.')) { D.folders = D.folders.filter(x => x.id !== fid); D.saveFolders(); for (const nb of D.notebooks.values()) if (nb.folder === fid) D.saveNb({ ...nb, folder: null }); if (this.folder === fid) this.show('all'); } } },
    ]);
  },
};
{
  $$('#side .nav[data-view]').forEach(b => b.onclick = () => Lib.show(b.dataset.view));
  $$('#side .nav[data-act]').forEach(b => b.onclick = () => { $('#side').classList.remove('open'); $('#scrim').hidden = true; Settings.open(); });
  $('#addFolder').onclick = async () => { const n = await askText('Neues Fach', '', { label: 'Name des Fachs, z. B. „Mathe“' }); if (n) { await D.syncFolders(); const f = D.addFolder(n); Lib.show(f.id); } };
  $('#newNb').onclick = () => Lib.newDialog();
  $('#importPdf').onclick = () => PDF.pick(null);
  $('#menuBtn').onclick = () => { $('#side').classList.add('open'); $('#scrim').hidden = false; };
  $('#scrim').onclick = () => { $('#side').classList.remove('open'); $('#scrim').hidden = true; };
  let qt; $('#q').oninput = () => { clearTimeout(qt); qt = setTimeout(() => Lib.render(), 250); };
}

// ===== Pictures, "Wichtig" marks, theme =====
ICON.star = '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z"/>';
ICON.image = '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>';
ICON.camera = '<path d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L16 6h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><circle cx="12" cy="12.5" r="3.5"/>';
ICON.scan = '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M4 12h16"/>';
ICON.ruler = '<path d="M4 20 20 4"/><circle cx="4" cy="20" r="1.6"/><circle cx="20" cy="4" r="1.6"/>';
ICON.calc = '<rect x="5" y="3" width="14" height="18" rx="3"/><path d="M8.5 7h7M8.5 11.5h1M11.5 11.5h1M14.5 11.5h1M8.5 15h1M11.5 15h1M14.5 15h1M8.5 18h1M11.5 18h4"/>';
ICON.moon = '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z"/>';
ICON.sun = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>';

// ---- picture cache & drawing ----
const IMGC = new Map();
const imgSrc = i => i.d || ('/_blob/' + i.a);
function loadImg(src) {
  let c = IMGC.get(src);
  if (!c) {
    c = { ok: false, img: new Image() };
    c.pr = new Promise(res => { c.img.onload = () => { c.ok = true; res(c.img); }; c.img.onerror = () => { c.err = true; res(null); setTimeout(() => { if (IMGC.get(src) === c) IMGC.delete(src); }, 4000); }; }); // failed (offline): try again later
    Files.src(src).then(u => c.img.src = u, () => c.img.onerror());
    IMGC.set(src, c);
    while (IMGC.size > 30) IMGC.delete(IMGC.keys().next().value);
  }
  return c.pr;
}
function drawImgs(ctx, imgs, onLoaded) {
  for (const i of imgs || []) {
    const src = imgSrc(i), c = IMGC.get(src);
    if (c && c.ok) { ctx.drawImage(c.img, i.x, i.y, i.w, i.h); continue; }
    ctx.save(); ctx.fillStyle = 'rgba(120,130,135,.12)'; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(i.x, i.y, i.w, i.h, 8) : ctx.rect(i.x, i.y, i.w, i.h); ctx.fill(); ctx.restore();
    if (onLoaded && !(c && c.err)) loadImg(src).then(img => img ? onLoaded() : setTimeout(onLoaded, 5000));
  }
}
async function fileToBitmap(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode(); return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
}

const Media = {
  // ---------- pictures ----------
  pick() { $('#imgFile').value = ''; $('#imgFile').click(); },
  async insertAsPage(file, w, h) {
    if (!Ed.open) return;
    const p = Ed.addPage(Ed.cur + 1, { t: 'blank', mm: 5, c: 'white' }); if (!p) return;
    p.meta.w = 1000; p.meta.h = Math.round(clamp(1000 * h / w, 500, 2600)); p.saveMeta(); Ed.stylePage(p); Ed.layout();
    await this.insertImage(file, p, null, { fill: true });
    Ed.scrollToY && Ed.scrollToY(p.y - 76);
  },
  async insertImage(file, p, at, opts = {}) {
    if (!Ed.open) return;
    p = p || Ed.pages[Ed.cur]; if (!p) return;
    if (p.ghost) { toast('Die Seite wird noch geladen'); return; }
    toast('Bild wird eingefügt…', 6000);
    try {
      const img = await fileToBitmap(file);
      const iw = img.naturalWidth, ih = img.naturalHeight;
      const k = Math.min(1, 2000 / Math.max(iw, ih));
      const c = document.createElement('canvas'); c.width = Math.round(iw * k); c.height = Math.round(ih * k);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      const blob = await toBlob(c, 'image/jpeg', 0.88);
      const assets = await claude.use('assets').catch(() => null);
      let ref;
      if (assets) {
        const up = await assets.upload(new File([blob], 'bild.jpg', { type: 'image/jpeg' }));
        ref = { a: up.id }; IMGC.set('/_blob/' + up.id, { ok: true, img: c, pr: Promise.resolve(c) });
      } else {
        // without uploads: keep a small copy inside the page itself
        const k2 = Math.min(1, 900 / Math.max(c.width, c.height)); const s2 = document.createElement('canvas'); s2.width = Math.round(c.width * k2); s2.height = Math.round(c.height * k2);
        s2.getContext('2d').drawImage(c, 0, 0, s2.width, s2.height);
        ref = { d: s2.toDataURL('image/jpeg', 0.78) };
        if (ref.d.length > 170000) { toast('Bild zu groß für diese Ansicht'); return; }
      }
      let W = Math.min(p.w * 0.72, 640), H = W * c.height / c.width;
      if (H > p.h * 0.6) { H = p.h * 0.6; W = H * c.width / c.height; }
      p = Ed.byId.get(p.id) || p; // the notebook may have been closed and opened again during the upload
      if (opts.fill) { const f = Math.min(p.w / c.width, p.h / c.height); W = c.width * f; H = c.height * f; } // whole picture, never stretched (long receipts)
      const cy = at ? at[1] : ((Ed.sy + Ed.H / 2) - p.y) / Ed.s, cx = at ? at[0] : p.w / 2;
      const im = opts.fill ? { id: uid('i'), ...ref, x: (p.w - W) / 2, y: (p.h - H) / 2, w: W, h: H } : { id: uid('i'), ...ref, x: clamp(cx - W / 2, 10, p.w - W - 10), y: clamp(cy - H / 2, 20, p.h - H - 20), w: W, h: H };
      const tB = snapM(p);
      p.meta.imgs = [...(p.meta.imgs || []), im]; p.saveMeta();
      if (!Ed.open || Ed.byId.get(p.id) !== p) { toast('Bild eingefügt'); return; }
      Ed.pushUndo({ p, rem: [], add: [], tB, tA: snapM(p) });
      Ed.renderPage(p);
      if (opts.fill) { toast('Scan als neue Seite eingefügt'); return; }
      Ed.setTool('lasso');
      Ed.sel = { p, ids: new Set(), tids: new Set(), iids: new Set([im.id]) }; Ed.refreshSel();
      toast('Bild eingefügt – ziehen zum Verschieben, Ecke zum Skalieren');
    } catch (e) { console.warn(e); toast('Bild konnte nicht eingefügt werden', 4000); }
  },

  // ---------- "Wichtig" marks ----------
  async addMark(p, bb, whole) {
    if (p.ghost) { toast('Die Seite wird noch geladen'); return; }
    const note = await askText(whole ? 'Seite als wichtig merken' : 'Als wichtig merken', '', { label: 'Warum wichtig? (optional), z. B. „kommt in der Arbeit dran“', ok: 'Merken', allowEmpty: true });
    if (note === null) return;
    const tB = snapM(p);
    const m = { id: uid('m'), bb: bb.map(v => Math.round(v)), note, at: Date.now(), whole: !!whole };
    p.meta.marks = [...(p.meta.marks || []), m]; p.saveMeta();
    Ed.pushUndo({ p, rem: [], add: [], tB, tA: snapM(p) });
    Ed.clearSel(); this.newMark = m.id; this.renderMarks(p); this.newMark = null;
    toast('Gemerkt – alles Wichtige findest du in der Bibliothek unter „Wichtig“');
  },
  renderMarks(p) {
    if (!p.el) return;
    p.el.querySelectorAll('.mk,.mkc').forEach(e => e.remove());
    const s = Ed.s;
    for (const m of p.meta.marks || []) {
      const [x0, y0, x1, y1] = m.bb;
      const bar = document.createElement('div'); bar.className = 'mk';
      Object.assign(bar.style, { left: (m.whole ? 0 : x0 * s - 12) + 'px', top: y0 * s + 'px', height: (y1 - y0) * s + 'px' });
      const chip = document.createElement('button'); chip.className = 'mkc' + (m.id === this.newMark ? ' new' : '');
      chip.innerHTML = ic('star', 14) + (m.note ? `<span>${esc(m.note)}</span>` : '');
      Object.assign(chip.style, { left: (m.whole ? 8 : Math.max(4, x0 * s - 12)) + 'px', top: Math.max(4, y0 * s - 30) + 'px' });
      chip.onclick = e => { e.stopPropagation(); this.markMenu(p, m, chip); };
      p.el.appendChild(bar); p.el.appendChild(chip);
    }
  },
  markMenu(p, m, anchor) {
    menu(anchor, [
      { icon: 'edit', label: 'Notiz ändern', run: async () => { const n = await askText('Notiz', m.note || '', { allowEmpty: true }); if (n === null) return; const tB = snapM(p); p.meta.marks = (p.meta.marks || []).map(x => x.id === m.id ? { ...x, note: n } : x); p.saveMeta(); Ed.pushUndo({ p, rem: [], add: [], tB, tA: snapM(p) }); this.renderMarks(p); } },
      { icon: 'trash', label: 'Nicht mehr wichtig', red: true, run: () => { const tB = snapM(p); p.meta.marks = (p.meta.marks || []).filter(x => x.id !== m.id); p.saveMeta(); Ed.pushUndo({ p, rem: [], add: [], tB, tA: snapM(p) }); this.renderMarks(p); } },
    ]);
  },
  async allMarks() {
    const out = [];
    for (const nb of D.notebooks.values()) {
      const rows = await Store.readCol(`notebooks/${nb.id}/pages`);
      const byId = new Map(rows.map(r => [r.id, r.data]));
      (nb.pages || []).forEach((pg, i) => { const m = byId.get(pg); for (const mk of (m && m.marks) || []) out.push({ nb, pg, i, mk, up: m.updated || 0 }); });
    }
    return out.sort((a, b) => b.mk.at - a.mk.at);
  },
  thumbs: new Map(),
  async renderMarksView(body) {
    body.innerHTML = `<p class="hint">Lade Markierungen…</p>`;
    const list = await this.allMarks();
    if (Lib.folder !== 'marks') return;
    if (!list.length) {
      body.innerHTML = `<div class="hero"><div class="hcard m"><h2>Alles Wichtige an einem Ort</h2><p>Markiere im Heft mit dem Lasso eine Stelle (oder über „Seite“ eine ganze Seite) und tippe auf <b>Wichtig</b>. Hier sammelt sich dann alles, was für die Arbeit zählt – mit Vorschau, Notiz und Sprung an die Stelle.</p></div><div class="hcard"><h2>Vor der Klassenarbeit</h2><p>Geh diese Liste durch, dann hast du alles Wichtige auf einen Blick.</p></div></div>`;
      return;
    }
    body.innerHTML = `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:18px"><span class="hint" style="align-self:center">${list.length} ${list.length === 1 ? 'wichtige Stelle' : 'wichtige Stellen'}</span></div>
      <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(240px,1fr))">${list.map((x, k) => `<div class="hcard" style="padding:12px;gap:8px"><button class="mkThumb" data-go="${k}"><img alt="" data-th="${k}"></button><div style="display:flex;align-items:center;gap:8px"><span class="dot" style="background:${esc(x.nb.color)}"></span><b style="font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.nb.title)} · S. ${x.i + 1}</b></div>${x.mk.note ? `<p style="font-size:14px">${linkLaws(esc(x.mk.note))}</p>` : ''}</div>`).join('')}</div>`;
    body.querySelectorAll('[data-go]').forEach(b => b.onclick = async () => { const x = list[+b.dataset.go]; await Ed.openNb(x.nb.id); const p = Ed.byId.get(x.pg); if (p) setTimeout(() => Ed.scrollToY(p.y + x.mk.bb[1] * Ed.s - 120), 120); });
    for (const [k, x] of list.entries()) {
      const key = x.mk.id + x.mk.at + '|' + x.up, img = body.querySelector(`[data-th="${k}"]`);
      if (!img) return;
      if (!this.thumbs.has(key)) {
        try { const d = await loadPageData(x.nb.id, x.pg); const bb = x.mk.bb, pad = 16; this.thumbs.set(key, (await pageImage(d, 520, [Math.max(0, bb[0] - pad), Math.max(0, bb[1] - pad), Math.min(d.meta.w || 1000, bb[2] + pad), Math.min(d.meta.h || 1414, Math.min(bb[3], bb[1] + 700) + pad)])).toDataURL('image/jpeg', 0.8)); }
        catch { this.thumbs.set(key, ''); }
      }
      if (Lib.folder !== 'marks') return;
      img.src = this.thumbs.get(key) || '';
    }
  },
  // ---------- theme ----------
  theme: LS.get('theme', 'system'), night: LS.get('nightPages', true),
  isDark() {
    if (this.theme === 'dark') return true; if (this.theme === 'light') return false;
    const v = document.documentElement.getAttribute('data-theme');
    if (v === 'dark') return true; if (v === 'light') return false;
    return matchMedia('(prefers-color-scheme: dark)').matches;
  },
  applyTheme() {
    const h = document.documentElement;
    h.classList.toggle('th-dark', this.theme === 'dark'); h.classList.toggle('th-light', this.theme === 'light');
    const dark = this.isDark();
    $('#ed').classList.toggle('night', dark && this.night);
    $$('[data-theme-btn]').forEach(b => { b.innerHTML = ic(dark ? 'sun' : 'moon'); b.setAttribute('aria-label', dark ? 'Heller Modus' : 'Dunkelmodus'); });
  },
  setTheme(t) { this.theme = t; LS.set('theme', t); this.applyTheme(); },
  toggleTheme() { this.setTheme(this.isDark() ? 'light' : 'dark'); },
};
{
  $('#imgFile').onchange = e => { const f = e.target.files[0]; if (f) Media.insertImage(f); };
  $$('[data-theme-btn]').forEach(b => b.onclick = () => Media.toggleTheme());
  // paste a picture (Mac) and drop files on the page
  document.addEventListener('paste', e => {
    if (!Ed.open || (e.target.closest && e.target.closest('input,textarea')) || !$('#modalWrap').hidden || !$('#ov').hidden) return;
    clearTimeout(Ed.pasteT); e.preventDefault();
    const cd = e.clipboardData, f = [...(cd && cd.files || [])].find(f => f.type.startsWith('image/'));
    const txt = cd ? cd.getData('text/plain') : '';
    if (f) Media.insertImage(f);
    else if (txt === CLIP_TAG || (Ed.clip && !txt.trim())) Ed.paste(null, 24);
    else if (txt.trim()) Ed.addTextToPage(txt.trim().slice(0, 6000));
    else Ed.paste(null, 24);
  });
  Ed.vp.addEventListener('dragover', e => e.preventDefault());
  Ed.vp.addEventListener('drop', e => {
    e.preventDefault();
    const f = [...(e.dataTransfer && e.dataTransfer.files || [])]; if (!f.length) return;
    const p = Ed.pageAtClient(e.clientX, e.clientY);
    for (const file of f) {
      if (file.type.startsWith('image/')) Media.insertImage(file, p, p ? Ed.toPage(p, e.clientX, e.clientY) : null);
      else if (file.type === 'application/pdf') { PDF.appendTo = Ed.nb.id; PDF.importFile(file); }
    }
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => Media.applyTheme());
  new MutationObserver(() => Media.applyTheme()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  Media.applyTheme();
}

// ===== Motion: smooth, Apple-like transitions =====
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeSp = t => 1 - Math.pow(1 - t, 3.2); // fast start, soft landing (like iOS scroll-to)
const Anim = {
  // notebook cover grows into the open notebook
  zoomOpen(fromEl, color, open) {
    if (reduced() || !fromEl) { open(); return; }
    if (this.zooming) return; this.zooming = true; setTimeout(() => this.zooming = false, 700);
    const r = fromEl.getBoundingClientRect();
    const z = document.createElement('div'); z.className = 'zoomer';
    Object.assign(z.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', background: color });
    document.body.appendChild(z);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      z.style.transform = `translate(${-r.left}px,${-r.top}px) scale(${innerWidth / r.width},${innerHeight / r.height})`;
      z.style.borderRadius = '0px'; z.style.opacity = '0';
    }));
    setTimeout(() => { $('#ed').classList.add('opening'); open(); }, 230);
    setTimeout(() => { z.remove(); $('#ed').classList.remove('opening'); }, 760);
  },
  // sliding highlight behind the active tool
  movePill(bar) {
    const on = bar.querySelector('[data-tool].on'); if (!on) return;
    let pill = bar.querySelector('.tpill');
    const x = on.offsetLeft;
    if (!pill) {
      pill = document.createElement('span'); pill.className = 'tpill'; bar.prepend(pill);
      pill.style.transition = 'none'; pill.style.transform = `translateX(${this.pillX ?? x}px)`;
      void pill.offsetWidth; pill.style.transition = '';
    }
    Object.assign(pill.style, { width: on.offsetWidth + 'px', height: on.offsetHeight + 'px', top: on.offsetTop + 'px' });
    pill.style.transform = `translateX(${x}px)`; this.pillX = x;
  },
  enter(root) {
    if (reduced()) return;
    const els = [root, ...root.querySelectorAll('.grid')];
    els.forEach(e => { e.classList.remove('enter'); void e.offsetWidth; e.classList.add('enter'); });
    clearTimeout(this.enterT); this.enterT = setTimeout(() => els.forEach(e => e.classList.remove('enter')), 900);
  },
  themeSwap(fn) {
    if (document.startViewTransition && !reduced()) document.startViewTransition(fn); else fn();
  },
};
{
  // ---- tools: sliding pill ----
  const renderTools = Ed.renderTools.bind(Ed);
  Ed.renderTools = function () { renderTools(); Anim.movePill($('#tools')); };

  // ---- smooth scrolling to a page / spot ----
  Ed.scrollToY = function (y, ms = 480) {
    this.stopInertia();
    const y0 = this.sy, t0 = performance.now();
    const target = clamp(y, 0, Math.max(0, this.ch - this.H * 0.5));
    if (reduced() || Math.abs(target - y0) < 2) { this.sy = target; this.applyT(); this.updateVisible(); return; }
    const step = t => {
      const k = Math.min(1, (t - t0) / ms);
      this.sy = y0 + (target - y0) * easeSp(k); this.applyT(); this.updateVisible(); this.positionSelBar();
      if (k < 1) this.inertiaRaf = requestAnimationFrame(step); else this.inertiaRaf = 0;
    };
    this.inertiaRaf = requestAnimationFrame(step);
  };
  Ed.pageJump = function (anchor) {
    openPop(anchor, `<div class="ph">Zu Seite springen</div><div class="pgGrid">${this.pages.map((p, i) => `<button data-g="${i}" class="${i === this.cur ? 'on' : ''}">${i + 1}</button>`).join('')}</div>`, pp => {
      pp.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { closePop(); const p = this.pages[+b.dataset.g]; if (p) this.scrollToY(p.y - 76); });
      const on = pp.querySelector('.on'); if (on) on.scrollIntoView({ block: 'center' });
    });
  };

  // ---- animated zoom (tap on the zoom chip) ----
  Ed.zoomTo = function (z) {
    z = clamp(z, 0.4, 6);
    const f = [this.W / 2, this.H / 2], sx0 = this.sx, sy0 = this.sy, k = z / this.z;
    if (reduced() || Math.abs(k - 1) < 0.01) { this.commitZoom(z, f, sx0, sy0, f); return; }
    const L = this.layer;
    L.style.transition = 'transform .4s cubic-bezier(.32,.72,0,1)';
    this.applyT(`translate3d(${f[0] - k * (f[0] + sx0)}px,${f[1] - k * (f[1] + sy0)}px,0) scale(${k})`);
    if (this.selBarEl) this.selBarEl.hidden = true;
    clearTimeout(this.zT);
    this.zFin = () => { L.style.transition = ''; this.commitZoom(z, f, sx0, sy0, f); };
    this.zT = setTimeout(() => { const g = this.zFin; this.zFin = null; g && g(); }, 410);
  };

  // ---- new page fades in ----
  const addPage = Ed.addPage.bind(Ed);
  Ed.addPage = function (i, paper) {
    const p = addPage(i, paper);
    if (p && p.el && !reduced()) { p.el.classList.add('born'); setTimeout(() => p.el.classList.remove('born'), 600); if (i >= this.pages.length - 1) this.scrollToY(p.y - 80); }
    return p;
  };

  // ---- closing the notebook ----
  const close = Ed.close.bind(Ed);
  Ed.close = function (silent) {
    if (silent || !this.open || reduced()) return close(silent);
    const ed = $('#ed');
    close(true);
    $('#lib').hidden = false; history.replaceState(null, '', location.pathname + location.search);
    Lib.render(); Anim.enter($('#libBody'));
    ed.classList.add('closing');
    setTimeout(() => { ed.classList.remove('closing'); if (!Ed.open) ed.hidden = true; }, 300);
  };

  // ---- library: cover grows open, views fade in ----
  const wire = Lib.wire.bind(Lib);
  Lib.wire = function (root) {
    wire(root);
    root.querySelectorAll('.cover[data-open]').forEach(b => b.onclick = () => { const nb = D.nb(b.dataset.open); Anim.zoomOpen(b, nb ? nb.color : '#fff', () => Ed.openNb(b.dataset.open)); });
  };
  const show = Lib.show.bind(Lib);
  Lib.show = function (view, day) { show(view, day); Anim.enter($('#libBody')); };

  // ---- smooth theme change ----
  const setTheme = Media.setTheme.bind(Media);
  Media.setTheme = function (t) { Anim.themeSwap(() => setTheme(t)); };

  // keep the typing cursor in the text box while its toolbar is used
  $('#tools').addEventListener('mousedown', e => { if (Ed.textEd) e.preventDefault(); });

  // ---- modal fades out instead of vanishing ----
  const close0 = closeModal;
  closeModal = function (v) {
    const w = $('#modalWrap');
    if (w.hidden || reduced()) return close0(v);
    const r = modalResolve; modalResolve = null;
    w.classList.add('out');
    const html = $('#modal').innerHTML;
    setTimeout(() => { w.classList.remove('out'); if ($('#modal').innerHTML === html) { w.hidden = true; $('#modal').innerHTML = ''; } }, 170);
    r && r(v);
  };
}

// ===== Document scanner: camera → find the sheet → straighten → clean up → insert =====
const Scan = {
  src: null,      // canvas with the photo (max ~2600 px)
  quad: null,     // 4 corners [tl,tr,br,bl] in src pixels
  out: null,      // straightened canvas
  filter: LS.get('scanFilter', 'scan'),
  open(mode) { this.mode = mode; const i = $('#camFile'); i.value = ''; i.click(); },

  async start(file) {
    const ov = this.show(`<div class="scTop"><button class="scB" data-x>Abbrechen</button><b>Dokument wird erkannt…</b><span></span></div><div class="scStage"><div class="scSpin"></div></div>`);
    try {
      const img = await fileToBitmap(file);
      const k = Math.min(1, 2600 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      this.src = c; this.filter = LS.get('scanFilter', 'scan');
      if (this.mode === 'photo') { this.out = c; this.filter = 'orig'; return this.stepFilter(); }
      const found = detectQuad(c);
      this.quad = found.quad; this.found = found.ok;
      this.stepCorners();
    } catch (e) { console.warn(e); this.close(); toast('Foto konnte nicht geladen werden'); }
  },

  show(html) {
    let el = $('#scan');
    el.innerHTML = html; el.hidden = false;
    requestAnimationFrame(() => el.classList.add('open'));
    el.querySelectorAll('[data-x]').forEach(b => b.onclick = () => this.close());
    return el;
  },
  close() { const el = $('#scan'); el.classList.remove('open'); setTimeout(() => { if (!el.classList.contains('open')) { el.hidden = true; el.innerHTML = ''; } }, 380); this.src = this.out = null; },

  // ---- step 1: corners ----
  stepCorners() {
    const el = this.show(`<div class="scTop"><button class="scB" data-x>Abbrechen</button><b>${this.found ? 'Ecken prüfen' : 'Ecken setzen'}</b><button class="scB pri" data-next>Weiter</button></div>
      <div class="scStage" id="scStage"><div class="scWrap" id="scWrap"><canvas id="scImg"></canvas><svg id="scSvg"><path id="scShade" fill-rule="evenodd"/><polygon id="scPoly"/></svg>${[0, 1, 2, 3].map(i => `<span class="scH" data-h="${i}"></span>`).join('')}<div class="scLoupe" id="scLoupe"><canvas width="120" height="120"></canvas></div></div></div>
      <div class="scBot"><button class="scB" data-full>Ganzes Foto</button><button class="scB" data-auto>Automatisch</button><button class="scB" data-rot>Drehen</button></div>
      <p class="scHint">${this.found ? 'Das Blatt wurde erkannt. Ziehe an den Ecken, falls etwas nicht passt.' : 'Ziehe die vier Ecken auf die Ecken des Blatts.'}</p>`);
    const stage = $('#scStage'), wrap = $('#scWrap'), cv = $('#scImg');
    const fit = () => {
      if (!wrap.isConnected || !this.src) { removeEventListener('resize', fit); return; }
      const r = stage.getBoundingClientRect(), s = Math.min((r.width - 40) / this.src.width, (r.height - 40) / this.src.height);
      this.view = s;
      const w = Math.round(this.src.width * s), h = Math.round(this.src.height * s), d = Math.min(2, devicePixelRatio || 1);
      Object.assign(wrap.style, { width: w + 'px', height: h + 'px' });
      cv.width = w * d; cv.height = h * d; cv.style.width = w + 'px'; cv.style.height = h + 'px';
      cv.getContext('2d').drawImage(this.src, 0, 0, cv.width, cv.height);
      $('#scSvg').setAttribute('viewBox', `0 0 ${w} ${h}`);
      this.drawQuad();
    };
    fit(); addEventListener('resize', fit);
    wrap.querySelectorAll('[data-h]').forEach(h => h.addEventListener('pointerdown', e => this.dragCorner(e, +h.dataset.h)));
    el.querySelector('[data-next]').onclick = () => { this.out = warp(this.src, this.quad); this.stepFilter(); };
    el.querySelector('[data-full]').onclick = () => { const W = this.src.width, H = this.src.height; this.quad = [[0, 0], [W, 0], [W, H], [0, H]]; this.drawQuad(); };
    el.querySelector('[data-auto]').onclick = () => { const f = detectQuad(this.src); this.quad = f.quad; this.drawQuad(); if (!f.ok) toast('Kein Blatt sicher erkannt – bitte Ecken ziehen'); };
    el.querySelector('[data-rot]').onclick = () => { this.src = rotate90(this.src); this.quad = this.quad.map(([x, y]) => [this.src.width - y, x]); this.quad = [this.quad[3], this.quad[0], this.quad[1], this.quad[2]]; fit(); };
  },
  drawQuad() {
    const s = this.view, q = this.quad.map(([x, y]) => [x * s, y * s]);
    const w = this.src.width * s, h = this.src.height * s;
    $('#scPoly').setAttribute('points', q.map(p => p.join(',')).join(' '));
    $('#scShade').setAttribute('d', `M0 0H${w}V${h}H0Z M${q.map(p => p.join(' ')).join(' L')}Z`);
    $$('#scWrap [data-h]').forEach((h, i) => { h.style.transform = `translate(${q[i][0]}px,${q[i][1]}px)`; });
  },
  dragCorner(e, i) {
    e.preventDefault();
    const h = e.currentTarget; h.setPointerCapture(e.pointerId); h.classList.add('on');
    const wrap = $('#scWrap'), loupe = $('#scLoupe'), lc = loupe.querySelector('canvas').getContext('2d');
    loupe.classList.add('on');
    const mv = ev => {
      const r = wrap.getBoundingClientRect();
      const x = clamp((ev.clientX - r.left) / this.view, 0, this.src.width), y = clamp((ev.clientY - r.top) / this.view, 0, this.src.height);
      this.quad[i] = [x, y]; this.drawQuad();
      // magnifier above the finger
      const z = 3 / this.view * 0.5, sz = 120;
      lc.fillStyle = '#000'; lc.fillRect(0, 0, sz, sz);
      lc.drawImage(this.src, x - sz / 2 * (1 / (this.view * 2)), y - sz / 2 * (1 / (this.view * 2)), sz / (this.view * 2), sz / (this.view * 2), 0, 0, sz, sz);
      lc.strokeStyle = '#7fe3a8'; lc.lineWidth = 2; lc.beginPath(); lc.moveTo(sz / 2, sz / 2 - 14); lc.lineTo(sz / 2, sz / 2 + 14); lc.moveTo(sz / 2 - 14, sz / 2); lc.lineTo(sz / 2 + 14, sz / 2); lc.stroke();
      loupe.style.transform = `translate(${x * this.view - 60}px,${y * this.view - 160}px)`;
    };
    const up = () => { h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); h.classList.remove('on'); loupe.classList.remove('on'); };
    h.addEventListener('pointermove', mv); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
    mv(e);
  },

  // ---- step 2: look + insert ----
  stepFilter() {
    const el = this.show(`<div class="scTop">${this.mode === 'photo' ? '<button class="scB" data-x>Abbrechen</button>' : '<button class="scB" data-back>Zurück</button>'}<b>${this.mode === 'photo' ? 'Foto' : 'Scan'}</b><span></span></div>
      <div class="scStage"><canvas id="scOut" class="scOut"></canvas></div>
      <div class="scBot"><div class="seg scSeg" id="scSeg">${[['orig', 'Original'], ['scan', 'Scan'], ['gray', 'Graustufen'], ['bw', 'Schwarzweiß']].map(([k, l]) => `<button data-f="${k}" class="${this.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="scBot"><button class="scB" data-rot>Drehen</button><button class="scB" data-page>Als neue Seite</button><button class="scB pri" data-ins>Auf diese Seite</button></div>`);
    const show = () => {
      const pv = applyScanFilter(downscale(this.out, 1400), this.filter), c = $('#scOut');
      c.width = pv.width; c.height = pv.height; c.getContext('2d').drawImage(pv, 0, 0);
      const r = c.parentNode.getBoundingClientRect(), s = Math.min((r.width - 40) / pv.width, (r.height - 30) / pv.height);
      c.style.width = Math.round(pv.width * s) + 'px'; c.style.height = Math.round(pv.height * s) + 'px';
    };
    show();
    const again = () => { if (!$('#scOut') || !this.out) { removeEventListener('resize', again); return; } show(); };
    addEventListener('resize', again);
    el.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { this.filter = b.dataset.f; if (this.mode !== 'photo') LS.set('scanFilter', this.filter); el.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x === b)); show(); });
    const bk = el.querySelector('[data-back]'); if (bk) bk.onclick = () => this.stepCorners();
    el.querySelector('[data-rot]').onclick = () => { this.out = rotate90(this.out); show(); };
    const finish = async asPage => {
      if (!this.out || this.busy) return; this.busy = true;
      try {
      const full = applyScanFilter(downscale(this.out, 2200), this.filter);
      const blob = await toBlob(full, 'image/jpeg', 0.9);
      const file = new File([blob], 'scan.jpg', { type: 'image/jpeg' });
      this.close();
      if (asPage) await Media.insertAsPage(file, full.width, full.height);
      else await Media.insertImage(file);
      } finally { this.busy = false; }
    };
    el.querySelector('[data-ins]').onclick = () => finish(false);
    el.querySelector('[data-page]').onclick = () => finish(true);
  },
};

// ---- image helpers ----
function downscale(c, max) {
  const k = Math.min(1, max / Math.max(c.width, c.height)); if (k === 1) return c;
  const o = document.createElement('canvas'); o.width = Math.round(c.width * k); o.height = Math.round(c.height * k);
  const x = o.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, o.width, o.height); return o;
}
// smooth downscaling in halves: works the same in every browser
function shrink(c, w, h) {
  let cur = c;
  while (cur.width > w * 2 && cur.height > h * 2) {
    const o = document.createElement('canvas'); o.width = Math.max(w, cur.width >> 1); o.height = Math.max(h, cur.height >> 1);
    o.getContext('2d').drawImage(cur, 0, 0, o.width, o.height); cur = o;
  }
  return cur;
}
// small image of the page → only the paper's brightness: take the brightest neighbour (removes writing), then smooth
function paperOnly(ctx, w, h) {
  const im = ctx.getImageData(0, 0, w, h), d = im.data;
  const pass = (f, R) => {
    const src = d.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      let acc = 0, n = 0;
      for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R); yy++) for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) { const v = src[(yy * w + xx) * 4 + c]; if (f) { if (v > acc) acc = v; } else { acc += v; n++; } }
      d[(y * w + x) * 4 + c] = f ? acc : acc / n;
    }
  };
  pass(true, 1); pass(false, 2); pass(false, 2);
  ctx.putImageData(im, 0, 0);
}
function rotate90(c) {
  const o = document.createElement('canvas'); o.width = c.height; o.height = c.width;
  const x = o.getContext('2d'); x.translate(o.width, 0); x.rotate(Math.PI / 2); x.drawImage(c, 0, 0); return o;
}
// Find the sheet: threshold the photo (paper is usually brighter than the table), take the region under the centre, read its 4 extreme corners
function detectQuad(src) {
  const W0 = src.width, H0 = src.height, k = Math.min(1, 480 / Math.max(W0, H0));
  const w = Math.max(8, Math.round(W0 * k)), h = Math.max(8, Math.round(H0 * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(shrink(src, w, h), 0, 0, w, h); // (no canvas blur: Safari on the iPad does not have it)
  const d = x.getImageData(0, 0, w, h).data, n = w * h, g = new Uint8Array(n), sat = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2]; g[i] = (r * 299 + gg * 587 + b * 114) / 1000; sat[i] = Math.max(r, gg, b) - Math.min(r, gg, b); }
  const fallback = { ok: false, quad: [[W0 * .06, H0 * .06], [W0 * .94, H0 * .06], [W0 * .94, H0 * .94], [W0 * .06, H0 * .94]] };
  // paper = bright and fairly colourless: score combines both, then Otsu
  const sc = new Uint8Array(n); for (let i = 0; i < n; i++) sc[i] = clamp(g[i] - sat[i] * 0.6, 0, 255);
  const hist = new Array(256).fill(0); for (let i = 0; i < n; i++) hist[sc[i]]++;
  let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sB = 0, wB = 0, best = 0, th = 128;
  for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = t; } }
  const m = new Uint8Array(n); for (let i = 0; i < n; i++) m[i] = sc[i] > th ? 1 : 0;
  // close small gaps (text, lines) so the sheet is one region
  const dil = (a, v) => { const o = a.slice(); for (let yy = 1; yy < h - 1; yy++) for (let xx = 1; xx < w - 1; xx++) { const i = yy * w + xx; if (a[i] !== v && (a[i - 1] === v || a[i + 1] === v || a[i - w] === v || a[i + w] === v)) o[i] = v; } return o; };
  let mm = m; for (let r = 0; r < 2; r++) mm = dil(mm, 1); for (let r = 0; r < 2; r++) mm = dil(mm, 0);
  // region containing the centre (or the biggest bright region near it)
  const lab = new Int32Array(n).fill(-1); let bestL = -1, bestA = 0, bestScore = -1; const areas = [];
  for (let s = 0; s < n; s++) {
    if (!mm[s] || lab[s] >= 0) continue;
    const L = areas.length, st = [s]; lab[s] = L; let a = 0, cx = 0, cy = 0;
    while (st.length) { const i = st.pop(); a++; const xx = i % w, yy = (i / w) | 0; cx += xx; cy += yy; for (const j of [i - 1, i + 1, i - w, i + w]) { if (j < 0 || j >= n || lab[j] >= 0 || !mm[j]) continue; if ((j === i - 1 && xx === 0) || (j === i + 1 && xx === w - 1)) continue; lab[j] = L; st.push(j); } }
    areas.push(a);
    const dist = Math.hypot(cx / a / w - 0.5, cy / a / h - 0.5), score = a * (1.2 - dist);
    if (score > bestScore) { bestScore = score; bestL = L; bestA = a; }
  }
  if (bestL < 0 || bestA < n * 0.12 || bestA > n * 0.985) return fallback;
  let tl = [0, 0, Infinity], tr = [0, 0, -Infinity], br = [0, 0, -Infinity], bl = [0, 0, Infinity];
  for (let i = 0; i < n; i++) if (lab[i] === bestL) {
    const xx = i % w, yy = (i / w) | 0;
    if (xx + yy < tl[2]) tl = [xx, yy, xx + yy]; if (xx + yy > br[2]) br = [xx, yy, xx + yy];
    if (xx - yy > tr[2]) tr = [xx, yy, xx - yy]; if (xx - yy < bl[2]) bl = [xx, yy, xx - yy];
  }
  const q = [tl, tr, br, bl].map(([xx, yy]) => [clamp(xx + 0.5, 0, w) / k, clamp(yy + 0.5, 0, h) / k]);
  // sanity: a real quadrilateral with a reasonable area
  const area = Math.abs(q.reduce((a, p, i) => { const r2 = q[(i + 1) % 4]; return a + p[0] * r2[1] - r2[0] * p[1]; }, 0)) / 2;
  if (area < W0 * H0 * 0.1) return fallback;
  return { ok: true, quad: q };
}
// perspective warp of the quad [tl,tr,br,bl] to a straight rectangle
function warp(src, q) {
  const dst = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = Math.max(dst(q[0], q[1]), dst(q[3], q[2])), H = Math.max(dst(q[0], q[3]), dst(q[1], q[2]));
  const k = Math.min(1, 2400 / Math.max(W, H)); W = Math.max(10, Math.round(W * k)); H = Math.max(10, Math.round(H * k));
  const Hm = homography([[0, 0], [W, 0], [W, H], [0, H]], q);
  const sw = src.width, sh = src.height;
  const sd = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const o = document.createElement('canvas'); o.width = W; o.height = H;
  const ox = o.getContext('2d'), od = ox.createImageData(W, H), D = od.data;
  const [a, b, c, d2, e, f, g2, h2] = Hm;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const z = g2 * x + h2 * y + 1, u = (a * x + b * y + c) / z, v = (d2 * x + e * y + f) / z;
    const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0, i = (y * W + x) * 4;
    if (x0 < 0 || y0 < 0 || x0 >= sw - 1 || y0 >= sh - 1) { D[i] = D[i + 1] = D[i + 2] = 255; D[i + 3] = 255; continue; }
    const p = (y0 * sw + x0) * 4, p2 = p + sw * 4;
    for (let ch = 0; ch < 3; ch++) D[i + ch] = (sd[p + ch] * (1 - fx) + sd[p + 4 + ch] * fx) * (1 - fy) + (sd[p2 + ch] * (1 - fx) + sd[p2 + 4 + ch] * fx) * fy;
    D[i + 3] = 255;
  }
  ox.putImageData(od, 0, 0); return o;
}
// solve the 8 unknowns mapping points P (dst) to Q (src)
function homography(P, Q) {
  const A = [], B = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = P[i], [u, v] = Q[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); B.push(v);
  }
  for (let col = 0; col < 8; col++) {
    let piv = col; for (let r = col + 1; r < 8; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]]; [B[col], B[piv]] = [B[piv], B[col]];
    for (let r = 0; r < 8; r++) if (r !== col) { const f = A[r][col] / A[col][col]; for (let k = col; k < 8; k++) A[r][k] -= f * A[col][k]; B[r] -= f * B[col]; }
  }
  return B.map((b, i) => b / A[i][i]);
}
// Scan look: divide by the smooth background (removes shadows, makes paper white), then add contrast
function applyScanFilter(src, mode) {
  if (mode === 'orig') return src;
  const W = src.width, H = src.height;
  const o = document.createElement('canvas'); o.width = W; o.height = H;
  const x = o.getContext('2d', { willReadFrequently: true }); x.drawImage(src, 0, 0);
  const img = x.getImageData(0, 0, W, H), d = img.data;
  // background: small blurred copy (max-ish of paper) scaled back up
  const bw = Math.max(8, Math.round(W / 16)), bh = Math.max(8, Math.round(H / 16));
  const bc = document.createElement('canvas'); bc.width = bw; bc.height = bh;
  const bx = bc.getContext('2d', { willReadFrequently: true }); bx.drawImage(shrink(src, bw, bh), 0, 0, bw, bh);
  paperOnly(bx, bw, bh);
  const big = document.createElement('canvas'); big.width = W; big.height = H;
  const gx = big.getContext('2d', { willReadFrequently: true }); gx.imageSmoothingQuality = 'high'; gx.drawImage(bc, 0, 0, W, H);
  const bg = gx.getImageData(0, 0, W, H).data;
  for (let i = 0; i < d.length; i += 4) {
    const lb = Math.max(60, (bg[i] * 299 + bg[i + 1] * 587 + bg[i + 2] * 114) / 1000) * 0.94;
    let r = d[i] * 255 / lb, g = d[i + 1] * 255 / lb, b = d[i + 2] * 255 / lb;
    const curve = v => { v = clamp(v, 0, 255) / 255; v = v < 0.55 ? Math.pow(v / 0.55, 1.35) * 0.55 : v; return clamp(v * 255, 0, 255); };
    r = curve(r); g = curve(g); b = curve(b);
    if (mode === 'gray' || mode === 'bw') { let l = r * 0.299 + g * 0.587 + b * 0.114; if (mode === 'bw') l = l > 175 ? 255 : clamp((l - 40) * 1.6, 0, 255); r = g = b = l; }
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
  }
  x.putImageData(img, 0, 0); return o;
}

{
  $('#camFile').onchange = e => { const f = e.target.files[0]; if (f) Scan.start(f); };
  $('#imgBtn').onclick = e => {
    menu(e.currentTarget, [
      { icon: 'scan', label: 'Dokument scannen', run: () => Scan.open('scan') },
      { icon: 'camera', label: 'Foto aufnehmen', run: () => Scan.open('photo') },
      { icon: 'image', label: 'Aus Fotos wählen', run: () => Media.pick() },
    ]);
  };
}

// ===== Rechner: type a calculation, see every step, put the result on the page =====
// --- a small, safe calculator (no eval): numbers, + - * / ^ ( ), unary minus; records each step ---
function calcParse(src) {
  const s = String(src).replace(/[×x·∙]/g, '*').replace(/[÷:]/g, '/').replace(/−|–/g, '-').replace(/\s+/g, '');
  const toks = []; let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const m = s.slice(i).match(/^\d+(?:\.\d+)?|^\.\d+/);
    if (m) { toks.push({ t: 'n', v: parseFloat(m[0]) }); i += m[0].length; continue; }
    if ('+-*/^()%'.includes(ch)) { toks.push({ t: ch }); i++; continue; }
    throw new Error('Unbekanntes Zeichen „' + ch + '“');
  }
  let k = 0;
  const peek = () => toks[k], eat = t => { if (!toks[k] || toks[k].t !== t) throw new Error('Ausdruck unvollständig'); k++; };
  const prim = () => {
    const t = peek(); if (!t) throw new Error('Ausdruck unvollständig');
    if (t.t === 'n') { k++; return { n: t.v }; }
    if (t.t === '(') { k++; const e = expr(); eat(')'); return { par: e }; }
    if (t.t === '-') { k++; return { neg: pow() }; }
    if (t.t === '+') { k++; return pow(); }
    throw new Error('Ausdruck unvollständig');
  };
  const post = () => { let b = prim(); while (peek() && peek().t === '%') { k++; b = { pct: b }; } return b; };
  const pow = () => { const b = post(); if (peek() && peek().t === '^') { k++; return { op: '^', a: b, b: pow() }; } return b; };
  const term = () => { let a = pow(); while (peek() && (peek().t === '*' || peek().t === '/')) { const op = toks[k++].t; a = { op, a, b: pow() }; } return a; };
  const expr = () => { let a = term(); while (peek() && (peek().t === '+' || peek().t === '-')) { const op = toks[k++].t; const b = term(); a = b.pct ? { op, a, b: { op: '/', a: { op: '*', a, b: b.pct }, b: { n: 100 } } } : { op, a, b }; } return a; }; // 200 + 19 % = 238, like on a calculator
  const tree = expr(); if (k < toks.length) throw new Error('Ausdruck unvollständig');
  return tree;
}
const rnd = v => Math.abs(v) > 1e5 ? Math.round(v * 1e6) / 1e6 : Math.round(v * 1e10) / 1e10;
function calcEval(node, steps) {
  if ('n' in node) return node.n;
  if (node.par) return calcEval(node.par, steps);
  if (node.pct) { const v = calcEval(node.pct, steps), r = rnd(v / 100); steps && steps.push({ a: v, op: '/', b: 100, r }); return r; }
  if (node.neg) return -calcEval(node.neg, steps);
  const a = calcEval(node.a, steps), b = calcEval(node.b, steps);
  let r;
  switch (node.op) { case '+': r = a + b; break; case '-': r = a - b; break; case '*': r = a * b; break; case '/': if (b === 0) throw new Error('Division durch 0'); r = a / b; break; case '^': r = Math.pow(a, b); break; }
  if (!isFinite(r)) throw new Error('Das Ergebnis ist zu groß');
  r = rnd(r) + 0; steps && steps.push({ a, op: node.op, b, r }); return r;
}
// flat chain of + / - numbers? (→ show as a column like on paper)
function sumTerms(node, sign = 1, out = []) {
  if ('n' in node) { out.push(sign * node.n); return out; }
  if (node.neg && 'n' in node.neg) { out.push(-sign * node.neg.n); return out; }
  if (node.op === '+' || node.op === '-') { if (!sumTerms(node.a, sign, out)) return null; return sumTerms(node.b, node.op === '-' ? -sign : sign, out); }
  return null;
}
const decOf = v => { const s = String(v); return s.includes('.') ? s.split('.')[1].length : 0; };
const fmtN = (v, minD = 0) => new Intl.NumberFormat('de-DE', { minimumFractionDigits: minD, maximumFractionDigits: Math.max(minD, 6) }).format(v);
const decFor = c => (c.terms || c.steps.flatMap(s => [s.a, s.b]).concat([c.r])).some(v => !Number.isInteger(v)) ? 2 : 0;
const opSym = { '+': '+', '-': '−', '*': '×', '/': '÷', '^': '^' };
const exprToEdit = e => String(e).replace(/\*/g, '×').replace(/\//g, '÷').replace(/(\d)\.(\d)/g, '$1,$2');
// German input → calculator: 1.234.567,89 → 1234567.89, 0.5 and 1.5 stay decimals
const exprFromEdit = e => String(e).replace(/€|EUR/gi, '').replace(/=\s*$/, '').replace(/\d[\d.,]*/g, num => {
  const tail = num.match(/[.,]+$/); if (tail) num = num.slice(0, -tail[0].length);
  if (num.includes(',')) return num.replace(/\./g, '').replace(',', '.');
  return /^[1-9]\d{0,2}(\.\d{3})+$/.test(num) ? num.replace(/\./g, '') : num;
});

const Calc = {
  el: null, cards: [], prevTool: null,
  init() {
    this.el = $('#calc');
    this.el.querySelector('[data-close]').onclick = () => this.close();
    $('#calcBtn').onclick = () => this.el.classList.contains('open') ? this.close() : this.open();
    const inp = $('#calcIn');
    inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { const v = inp.value.trim(); if (v) { this.addManual(v); inp.value = ''; } } });
    const edClose = Ed.close.bind(Ed); Ed.close = function (s) { Calc.close(); return edClose(s); };
  },
  open() {
    if (!Ed.open) return;
    this.el.classList.add('open'); setDrawer(true); this.render();
  },
  close() {
    if (!this.el || !this.el.classList.contains('open')) return;
    this.on = false; this.el.classList.remove('open'); setDrawer(false); 
  },
  addManual(text) {
    const card = { id: uid('c'), state: 'done', groups: [{ title: '', expr: exprFromEdit(text) }], note: '' };
    this.cards.unshift(card); this.render();
  },
  compute(g) {
    try {
      const tree = calcParse(g.expr), steps = [], r = calcEval(tree, steps);
      const terms = sumTerms(tree);
      return { r, steps, terms: terms && terms.length >= 2 ? terms : null };
    } catch (e) { return { err: e.message || 'Kann ich nicht rechnen' }; }
  },
  groupHTML(card, g, gi) {
    const c = this.compute(g);
    if (c.err) return `<div class="cgrp">${g.title ? `<div class="ctit">${esc(g.title)}</div>` : ''}<input class="cexp" data-e="${card.id}:${gi}" value="${esc(exprToEdit(g.expr))}"><div class="cerr">${esc(c.err)}</div></div>`;
    const dec = decFor(c);
    let body = '';
    if (c.terms) {
      body = `<div class="ccol">${c.terms.map((v, i) => `<div><span>${i === 0 ? '' : v < 0 ? '−' : '+'}</span><b>${fmtN(Math.abs(v), dec)}</b></div>`).join('')}<div class="csum"><span>=</span><b>${fmtN(c.r, dec)}</b></div></div>`;
    } else {
      body = `<div class="csteps">${c.steps.map(s => `<div>${fmtN(s.a)} ${opSym[s.op]} ${fmtN(s.b)} = <b>${fmtN(s.r)}</b></div>`).join('')}</div>`;
    }
    const w = g.written != null && !isNaN(g.written) ? (Math.abs(g.written - c.r) < 0.005 ? `<div class="cok">✓ Dein Ergebnis ${fmtN(g.written)} stimmt</div>` : `<div class="cbad">Du hast ${fmtN(g.written)} geschrieben – richtig ist ${fmtN(c.r, dec)}</div>`) : '';
    return `<div class="cgrp">${g.title ? `<div class="ctit">${esc(g.title)}</div>` : ''}${body}<div class="cres"><span>Ergebnis</span><b data-copy="${esc(fmtN(c.r, dec))}">${fmtN(c.r, dec)}</b></div>${w}
      <label class="cedit">Rechnung prüfen/ändern<input class="cexp" data-e="${card.id}:${gi}" value="${esc(exprToEdit(g.expr))}" inputmode="text" autocomplete="off"></label></div>`;
  },
  render() {
    if (!this.el) return;
    const list = $('#calcList');
    const intro = `<div class="cintro"><span class="cpulse"></span><div><b>Tippe unten eine Rechnung ein</b><span>Du siehst jeden Rechenschritt und kannst das Ergebnis auf die Seite schreiben. Auch Klammern, Potenzen (2^10) und Prozent (200 + 19 %) gehen.</span></div></div>`;
    list.innerHTML = intro + this.cards.map(card => {
      let inner = '';
      if (card.state === 'err') inner = `<div class="cerr">${esc(card.note)}</div>`;
      else {
        inner = card.groups.map((g, gi) => this.groupHTML(card, g, gi)).join('');
        if (card.groups.length === 2) {
          const a = this.compute(card.groups[0]), b = this.compute(card.groups[1]);
          if (!a.err && !b.err) { const d = rnd(a.r - b.r); inner += d === 0 ? `<div class="cok big">✓ Beide Seiten sind gleich (${fmtN(a.r)})</div>` : `<div class="cbad big">Differenz: ${fmtN(Math.abs(d))} (${esc(card.groups[d > 0 ? 0 : 1].title || 'erste Spalte')} ist größer)</div>`; }
        }
        if (card.note) inner += `<div class="cnote">Unsicher: ${esc(card.note)}</div>`;
      }
      return `<div class="ccard" data-id="${card.id}">${card.thumb ? `<img class="cthumb" src="${card.thumb}" alt="Markierter Bereich">` : ''}${inner}
        <div class="cacts">${card.state === 'done' ? `<button data-ins="${card.id}">${ic('text', 16)} Auf Seite schreiben</button>` : ''}<button data-del="${card.id}" aria-label="Entfernen">${ic('trash', 16)}</button></div></div>`;
    }).join('');
    list.querySelectorAll('.cexp').forEach(inp => {
      inp.addEventListener('keydown', e => e.stopPropagation());
      inp.addEventListener('change', () => { const [id, gi] = inp.dataset.e.split(':'); const c = this.cards.find(x => x.id === id); if (c) { c.groups[+gi].expr = exprFromEdit(inp.value); c.groups[+gi].written = null; this.render(); } });
    });
    list.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Ergebnis kopiert'), () => { }));
    list.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { this.cards = this.cards.filter(c => c.id !== b.dataset.del); this.render(); });
    list.querySelectorAll('[data-ins]').forEach(b => b.onclick = () => { const c = this.cards.find(x => x.id === b.dataset.ins); if (c) this.insert(c); });
  },
  insert(card) {
    const own = card.p && Ed.byId.get(card.p.id), p = own || Ed.pages[Ed.cur]; if (!p || p.ghost) return;
    const res = card.groups.map(g => { const c = this.compute(g); return c.err ? null : (g.title ? g.title + ': ' : '') + '= ' + fmtN(c.r, decFor(c)); }).filter(Boolean).join('   ');
    if (!res) return;
    const bb = (own && card.bb) || [70, (Ed.sy + Ed.H / 2 - p.y) / Ed.s, 300, 0];
    const tB = snapM(p);
    const x = bb[2] + 14 <= p.w - 160 ? bb[2] + 14 : Math.max(20, bb[0]), y = bb[2] + 14 <= p.w - 160 ? Math.max(4, bb[3] - 30) : Math.min(p.h - 40, bb[3] + 6);
    p.meta.texts = [...(p.meta.texts || []), { id: uid('t'), x, y, w: 300, s: 22, c: '#1f5fd1', b: true, t: res }];
    p.saveMeta(); Ed.pushUndo({ p, rem: [], add: [], tB, tA: snapM(p) }); Ed.renderPage(p);
    toast('Ergebnis auf die Seite geschrieben');
  },
};

// ---- top bar that always fits: steps down instead of letting icons overlap ----
ICON.law = '<path d="M12 3v18M5 7h14M7 7l-3 7a3 3 0 0 0 6 0Zm10 0-3 7a3 3 0 0 0 6 0Z"/>';
const Bar = {
  // each level adds one way of saving space, in the order that costs the least
  LEVELS: [[], ['nt'], ['nt', 'r1'], ['nt', 'r1', 'sm'], ['nt', 'r1', 'sm', 'cw'], ['nt', 'r1', 'sm', 'co'], ['nt', 'r1', 'sm', 'co', 'r2'], ['nt', 'r1', 'sm', 'co', 'r2', 'xs']],
  level: -1, busy: false,
  apply(lv) {
    const top = $('#edTop'), cls = this.LEVELS[lv];
    ['nt', 'r1', 'sm', 'cw', 'co', 'r2', 'xs'].forEach(k => top.classList.toggle('b-' + k, cls.includes(k)));
    const co = cls.includes('co') ? true : cls.includes('cw') ? 'w' : false;
    if (Ed.barCompact !== co) { Ed.barCompact = co; this.render(); }
  },
  fits() {
    const top = $('#edTop'), cs = getComputedStyle(top);
    const avail = top.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const bars = [...top.children].filter(b => b.classList.contains('bar'));
    const gap = parseFloat(cs.columnGap) || 0;
    const need = bars.reduce((s, b) => s + b.scrollWidth, 0) + gap * (bars.length - 1);
    return need <= avail + 0.5;
  },
  fit() {
    if (this.busy || $('#ed').hidden) return;
    this.busy = true; Ed._barBusy = true;
    try {
      let lv = 0;
      for (; lv < this.LEVELS.length - 1; lv++) { this.apply(lv); if (this.fits()) break; }
      if (lv === this.LEVELS.length - 1) this.apply(lv);
      this.level = lv;
      Anim.movePill($('#tools'));
    } finally { this.busy = false; Ed._barBusy = false; }
    Ed.syncOptPop();
  },
  schedule() { cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(() => this.fit()); },
};
{
  const render = Ed.renderTools.bind(Ed);
  Bar.render = render;
  Ed.renderTools = function () { render(); if (!Bar.busy) Bar.fit(); };
  addEventListener('resize', () => Bar.schedule());
  if (window.ResizeObserver) new ResizeObserver(() => Bar.schedule()).observe($('#edTop'));
  $('#ed').addEventListener('transitionend', e => { if (e.target.id === 'ed') Bar.fit(); });
}

// ===== Settings =====
const Settings = {
  open() {
    const seg = (k, opts) => `<div class="seg" data-k="${k}">${opts.map(([v, l]) => `<button data-v="${v}" class="${DEV[k] === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const m = openModal(`<h2>Einstellungen</h2>
      <div class="field"><span>Eingabe auf diesem Gerät</span>${seg('input', [['auto', 'Automatisch'], ['pen', 'Aktiver Stift'], ['touch', 'Touch-Stift / Finger']])}
      <p class="hint">„Aktiver Stift“: für Stifte wie den S Pen, die das Tablet als Stift erkennt. Nur der Stift schreibt, Finger blättern und zoomen – die beste Handballen-Erkennung. „Touch-Stift“: für Stifte mit Gummi- oder Faserspitze; ein Finger schreibt, zwei Finger blättern, der Handballen wird über Kontaktgröße und Position erkannt.</p></div>
      <div class="field"><span>Darstellung</span><div class="seg" id="thSeg">${[['system', 'Wie System'], ['light', 'Hell'], ['dark', 'Dunkel']].map(([v, l]) => `<button data-t="${v}" class="${Media.theme === v ? 'on' : ''}">${l}</button>`).join('')}</div>
      <label style="display:flex;gap:10px;align-items:center;margin-top:8px"><input type="checkbox" id="nightP" ${Media.night ? 'checked' : ''} style="width:22px;height:22px"> Im Dunkelmodus auch die Seiten abdunkeln (weiße Seiten werden dunkel, Schrift hell)</label></div>
      <div class="field"><span>Schreibhand</span>${seg('hand', [['right', 'Rechts'], ['left', 'Links']])}</div>
      <div class="row2"><label class="field"><span>Handballen-Grenze: <b id="pv">${DEV.palm}</b> px Kontakt</span><input type="range" id="palm" min="18" max="60" step="1" value="${DEV.palm}" style="padding:0;background:none;border:0;accent-color:var(--mintd)"></label>
      <label class="field"><span>Linien glätten: <b id="sv">${Math.round(DEV.smooth * 100)}</b> %</span><input type="range" id="smooth" min="0" max="0.7" step="0.05" value="${DEV.smooth}" style="padding:0;background:none;border:0;accent-color:var(--mintd)"></label></div>
      <div class="row2"><label class="field"><span>Gerade Linien: Stift halten für <b id="hv">${(DEV.holdMs / 1000).toFixed(1).replace('.', ',')}</b> s</span><input type="range" id="holdR" min="400" max="3000" step="100" value="${DEV.holdMs}" style="padding:0;background:none;border:0;accent-color:var(--mintd)"></label>
      <label class="field" style="justify-content:center"><span>&nbsp;</span><span style="display:flex;gap:10px;align-items:center;color:var(--ink);font-weight:500;font-size:15px"><input type="checkbox" id="shpAll" ${DEV.shapesAll ? 'checked' : ''} style="width:22px;height:22px"> Auch Kreise und Rechtecke gerade ziehen</span></label></div>
      <div class="field"><span>Probierfläche</span><canvas id="testCv" style="width:100%;height:140px;border-radius:14px;background:var(--soft);touch-action:none"></canvas><p class="hint" id="testInfo">Schreib hier etwas – unten steht, was das Gerät meldet.</p></div>
      <div class="field"><span>Sicherung</span><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="bk">${ic('down', 18)} Sicherung herunterladen</button><label class="btn" style="cursor:pointer">Sicherung einspielen<input type="file" id="rs" accept="application/json,.json" hidden></label></div>
      <p class="hint">Alles wird automatisch und nur auf diesem Gerät gespeichert. Es gibt kein Konto und keine Cloud. Eine Sicherung enthält alle Hefte mit Bildern und PDFs. Wichtig: Wenn du in Chrome „Websitedaten löschen“ wählst oder die App deinstallierst, sind die Notizen weg – dann hilft nur die Sicherung.</p></div>
      <div class="mfoot"><button class="btn pri" data-x>Fertig</button></div>`, { wide: true });
    m.querySelectorAll('.seg[data-k]').forEach(s => s.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { DEV[s.dataset.k] = b.dataset.v; saveDev(); s.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); }));
    $('#palm').oninput = e => { DEV.palm = +e.target.value; $('#pv').textContent = DEV.palm; saveDev(); };
    $('#smooth').oninput = e => { DEV.smooth = +e.target.value; $('#sv').textContent = Math.round(DEV.smooth * 100); saveDev(); };
    $$('#thSeg [data-t]').forEach(b => b.onclick = () => { Media.setTheme(b.dataset.t); $$('#thSeg button').forEach(x => x.classList.toggle('on', x === b)); });
    $('#nightP').onchange = e => { Media.night = e.target.checked; LS.set('nightPages', Media.night); Media.applyTheme(); };
    $('#holdR').oninput = e => { DEV.holdMs = +e.target.value; $('#hv').textContent = (DEV.holdMs / 1000).toFixed(1).replace('.', ','); saveDev(); };
    $('#shpAll').onchange = e => { DEV.shapesAll = e.target.checked; saveDev(); };
    $('#bk').onclick = () => Export.backup();
    $('#rs').onchange = e => { const f = e.target.files[0]; if (f) { closeModal(); Export.restore(f); } };
    m.querySelector('[data-x]').onclick = () => closeModal();
    // test pad
    const cv = $('#testCv'), r = cv.getBoundingClientRect(), d = dpr(); cv.width = r.width * d; cv.height = r.height * d;
    const ctx = cv.getContext('2d'); ctx.scale(d, d); ctx.lineCap = 'round'; ctx.strokeStyle = getComputedStyle(document.body).color;
    let last = null;
    cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); last = [e.offsetX, e.offsetY]; info(e); };
    cv.onpointermove = e => { if (!last) return; ctx.lineWidth = 1 + (e.pressure || 0.5) * 3; ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(e.offsetX, e.offsetY); ctx.stroke(); last = [e.offsetX, e.offsetY]; info(e); };
    cv.onpointerup = cv.onpointercancel = () => last = null;
    const info = e => { $('#testInfo').textContent = `Gerät meldet: ${e.pointerType === 'pen' ? 'Aktiver Stift ✓' : e.pointerType === 'touch' ? 'Touch (Finger oder Touch-Stift)' : 'Maus/Trackpad'} · Druck ${(e.pressure || 0).toFixed(2)} · Kontakt ${Math.round(Math.max(e.width || 0, e.height || 0))} px`; };
  },
};

// ===== Boot =====
{
  const syncEls = [$('#sync'), $('#edSync')];
  Store.onStatus(s => {
    $('#sync').className = s.k === 'ok' ? '' : s.k; $('#sync span').textContent = s.t;
    const e = $('#edSync'); e.querySelector('span').textContent = s.k === 'ok' ? 'Gespeichert' : s.t;
    e.querySelector('i').style.background = s.k === 'ok' ? 'var(--mintd)' : s.k === 'busy' ? '#e0a400' : 'var(--red)';
  });
  D.onChange(() => {
    if (Ed.open && Ed.nb) {
      const nb = D.nb(Ed.nb.id);
      if (!nb) { if (D.fresh) { toast('Dieses Notizbuch wurde gelöscht'); Ed.close(); } return; }
      if (!Store.isPending('notebooks/' + nb.id) && (JSON.stringify(nb.pages) !== JSON.stringify(Ed.nb.pages) || nb.title !== Ed.nb.title)) {
        Ed.nb = nb; $('#edTitle').textContent = nb.title; Ed.buildPages(); Ed.layout();
      }
    }
    if (!Ed.open) Lib.render(); else Lib.renderSide();
  });
  // Never lose the last strokes: write everything out the moment the app goes to the background or is closed
  const saveAll = () => { if (Ed.open) { Ed.commitText(); Ed.pages.forEach(p => p.flushNow()); } Store.rescue(); Store.flush(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveAll(); });
  addEventListener('pagehide', saveAll);
  Store.applyRescue();
  D.start(); Calc.init();
  Lib.render();
  Store.init();
}
window.__lh = { Ed, D, Store, Lib };

// ===== Installed app: offline, back button, one window at a time =====
{
  let ask = null;
  const showInstall = () => { const b = $('#instSide'); if (b) b.hidden = !ask; };
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); ask = e; showInstall(); });
  addEventListener('appinstalled', () => { ask = null; showInstall(); toast('Lernheft ist installiert – du findest es auf dem Startbildschirm', 4000); });
  $('#instSide').onclick = async () => { if (!ask) return; const a = ask; ask = null; a.prompt(); await a.userChoice.catch(() => { }); showInstall(); };

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('./sw.js').then(r => {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') r.update().catch(() => { }); });
    }).catch(e => console.warn('offline', e));
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) toast('Neue Version geladen – ab dem nächsten Öffnen aktiv', 4000); });
  }
  // ask the browser to never clear the notes on its own (allowed quietly for installed apps)
  const persist = () => { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { }); };
  persist(); addEventListener('appinstalled', persist);

  // back gesture / back button: close the topmost thing instead of leaving the app
  const closeTop = () => {
    if (!$('#modalWrap').hidden) { if (!modalLock) closeModal(null); return true; }
    if (!$('#pop').hidden) { closePop(); return true; }
    if (!$('#scan').hidden) { Scan.close(); return true; }
    if ($('#calc').classList.contains('open')) { Calc.close(); return true; }
    if ($('#side').classList.contains('open')) { $('#side').classList.remove('open'); $('#scrim').hidden = true; return true; }
    if (Ed.open) { Ed.close(); return true; }
    if ($('#q').value || Lib.folder !== 'all') { Lib.show('all'); return true; }
    return false;
  };
  let armed = false;
  const arm = () => { if (!armed) { armed = true; history.pushState({ app: 1 }, ''); } };
  addEventListener('pointerup', arm, true);
  addEventListener('popstate', () => { armed = false; if (closeTop()) arm(); else toast('Nochmal zurück, um Lernheft zu verlassen'); });

  // two windows would overwrite each other: the newest one works, the others pause
  if (window.BroadcastChannel) {
    const ch = new BroadcastChannel('lernheft'), me = Math.random();
    ch.onmessage = e => {
      if (!e.data || e.data.from === me || e.data.t !== 'offen') return;
      if (Ed.open) { Ed.commitText(); Ed.pages.forEach(p => p.flushNow()); }
      openModal('<h2>In einem anderen Fenster offen</h2><p>Lernheft läuft gerade in einem anderen Fenster oder Tab. Hier ist pausiert, damit nichts überschrieben wird.</p><div class="mfoot"><button class="btn pri" data-here>Hier weitermachen</button></div>', { lock: true })
        .querySelector('[data-here]').onclick = () => location.reload();
    };
    ch.postMessage({ t: 'offen', from: me });
  }
  if (!window.indexedDB) toast('Dieser Browser kann nichts speichern. Bitte Chrome im normalen Modus verwenden (nicht privat).', 10000);
  setTimeout(() => Files.tidy().catch(() => { }), 15000);
}

})();
