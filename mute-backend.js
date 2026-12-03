// Прослойка вместо Firebase для игры, запущенной внутри Mute.
// Экспортирует те же имена функций (ref, get, set, update, onValue, doc, setDoc, onAuthStateChanged …),
// поэтому код игры почти не менялся, а данные идут через сервер Mute.
// Связь с сервером — через window.parent.muteGameBridge (игра открывается в iframe того же origin).

const bridge = (() => {
  try { return window.parent && window.parent !== window ? window.parent.muteGameBridge || null : null; }
  catch (e) { return null; }
})();

if (!bridge) {
  // Открыли файл напрямую, а не из Mute — объясняем, что делать.
  const show = () => {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:#14161c;color:#e8eaf0;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px';
    d.textContent = 'Игра запускается из Mute: зайдите в голосовой канал и напишите в чате команду /geo — всем, кто в канале, придёт приглашение.';
    document.body.appendChild(d);
  };
  if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
}

function need() {
  if (!bridge) throw new Error('Игра запускается из Mute');
  return bridge;
}
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
let uidCounter = 0;
const nextId = () => 'l' + Date.now().toString(36) + (++uidCounter);

// ---------------- Вход ----------------
const authObj = { currentUser: null };
let authReady = false;
const authCbs = new Set();

const authPromise = (async () => {
  try {
    const b = need();
    const me = await b.request('game:whoami', {});
    const p = b.profile();
    authObj.currentUser = { uid: me.uid, displayName: p.displayName || me.username, photoURL: p.photoURL || '', email: null };
  } catch (e) {
    console.error('[Mute] не удалось войти в игру:', e);
    authObj.currentUser = null;
  }
  authReady = true;
  authCbs.forEach((cb) => { try { cb(authObj.currentUser); } catch (e) { console.error(e); } });
})();

export function initializeApp() { return {}; }
export function getAuth() { return authObj; }
export class GoogleAuthProvider {}
export async function signInWithPopup() {
  await authPromise;
  if (!authObj.currentUser) throw new Error('Не удалось войти через Mute');
  return { user: authObj.currentUser };
}
export function onAuthStateChanged(auth, cb) {
  authCbs.add(cb);
  if (authReady) queueMicrotask(() => cb(authObj.currentUser));
  return () => authCbs.delete(cb);
}
export function updateProfile(user, patch) { Object.assign(user, patch || {}); return Promise.resolve(); }

// ---------------- Realtime Database ----------------
export function getDatabase() { return { _rtdb: true }; }
export function ref(db, path = '') {
  return { _ref: true, path: String(path || '').replace(/^\/+|\/+$/g, '') };
}

function makeSnap(path, value) {
  const v = value === undefined ? null : value;
  return {
    key: path.split('/').filter(Boolean).pop() || null,
    val: () => clone(v),
    exists: () => v !== null,
    hasChild: (p) => !!(v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, p)),
    child: (p) => {
      let cur = v;
      for (const k of String(p).split('/').filter(Boolean)) {
        cur = cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, k) ? cur[k] : null;
      }
      return makeSnap(path + '/' + p, cur);
    },
    forEach: (cb) => {
      if (v && typeof v === 'object') {
        for (const [k, child] of Object.entries(v)) if (cb(makeSnap(path + '/' + k, child)) === true) return true;
      }
      return false;
    },
  };
}

export async function get(r) {
  const res = await need().request('game:rtdb:get', { path: r.path });
  return makeSnap(r.path, res.value);
}
export async function set(r, value) { await need().request('game:rtdb:set', { path: r.path, value: clone(value) }); }
export async function update(r, updates) { await need().request('game:rtdb:update', { path: r.path, updates: clone(updates) }); }
export async function remove(r) { await need().request('game:rtdb:remove', { path: r.path }); }

const rtdbHandlers = new Map();   // id -> callback(snapshot)
const refListeners = new WeakMap(); // ref-объект -> Set(id)
let rtdbWired = false;
function wireRtdb() {
  if (rtdbWired) return;
  rtdbWired = true;
  need().on('game:rtdb:value', ({ id, value }) => {
    const h = rtdbHandlers.get(id);
    if (h) h.cb(makeSnap(h.path, value));
  });
}
function unlistenRtdb(id) {
  if (!rtdbHandlers.has(id)) return;
  rtdbHandlers.delete(id);
  need().request('game:rtdb:unlisten', { id }).catch(() => {});
}
export function onValue(r, cb, errCb) {
  wireRtdb();
  const id = nextId();
  rtdbHandlers.set(id, { path: r.path, cb });
  let set = refListeners.get(r);
  if (!set) { set = new Set(); refListeners.set(r, set); }
  set.add(id);
  need().request('game:rtdb:listen', { id, path: r.path })
    .then((res) => { if (rtdbHandlers.has(id)) cb(makeSnap(r.path, res.value)); })
    .catch((e) => { rtdbHandlers.delete(id); if (errCb) errCb(e); else console.error(e); });
  return () => unlistenRtdb(id);
}
export function off(r) {
  const set = refListeners.get(r);
  if (!set) return;
  set.forEach(unlistenRtdb);
  refListeners.delete(r);
}

// ---------------- Firestore (только таблица лидеров) ----------------
export function getFirestore() { return { _fs: true }; }
export function collection(db, name) { return { _col: String(name) }; }
export function doc(db, col, id) { return { _doc: true, col: String(col), id: String(id) }; }
export function where(field, op, value) { return { field, op, value }; }
export function query(colRef, ...filters) { return { _col: colRef._col, filters }; }

function makeDocSnap(id, data) {
  const d = data === undefined ? null : data;
  return { id, exists: () => d !== null, data: () => (d === null ? undefined : clone(d)), get: (f) => (d ? d[f] : undefined) };
}
function makeQuerySnap(docs) {
  const arr = (docs || []).map((x) => makeDocSnap(x.id, x.data));
  return { docs: arr, size: arr.length, empty: arr.length === 0, forEach: (cb) => arr.forEach(cb) };
}

export async function getDoc(r) {
  const res = await need().request('game:fs:get', { col: r.col, id: r.id });
  return makeDocSnap(r.id, res.exists ? res.data : null);
}
export async function setDoc(r, data, options) {
  await need().request('game:fs:set', { col: r.col, id: r.id, data: clone(data), merge: !!(options && options.merge) });
}
export async function getDocs(q) {
  const res = await need().request('game:fs:query', { col: q._col, filters: q.filters || [] });
  return makeQuerySnap(res.docs);
}

const fsHandlers = new Map(); // id -> { isDoc, docId, cb }
let fsWired = false;
function emitFs(h, docs) {
  if (h.isDoc) {
    const first = (docs || [])[0];
    h.cb(makeDocSnap(h.docId, first ? first.data : null));
  } else {
    h.cb(makeQuerySnap(docs));
  }
}
export function onSnapshot(target, cb, errCb) {
  if (!fsWired) {
    fsWired = true;
    need().on('game:fs:snapshot', ({ id, docs }) => { const h = fsHandlers.get(id); if (h) emitFs(h, docs); });
  }
  const id = nextId();
  const isDoc = !!target._doc;
  const h = { isDoc, docId: isDoc ? target.id : null, cb };
  fsHandlers.set(id, h);
  need().request('game:fs:listen', {
    id, col: isDoc ? target.col : target._col, docId: isDoc ? target.id : null, filters: isDoc ? [] : (target.filters || []),
  }).then((res) => { if (fsHandlers.has(id)) emitFs(h, res.docs); })
    .catch((e) => { fsHandlers.delete(id); if (errCb) errCb(e); else console.error(e); });
  return () => {
    if (!fsHandlers.has(id)) return;
    fsHandlers.delete(id);
    need().request('game:fs:unlisten', { id }).catch(() => {});
  };
}
