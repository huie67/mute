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
    d.textContent = 'Игра запускается из Mute: зайдите в голосовой канал и напишите в чате команду /game — всем, кто в канале, придёт приглашение.';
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
// Время сервера: у всех игроков одно и то же, независимо от часов на их устройствах
let clockOffset = 0;
export function serverTime() { return Date.now() + clockOffset; }

const authObj = { currentUser: null };
let authReady = false;
const authCbs = new Set();

const authPromise = (async () => {
  // После обновления страницы Mute ещё несколько секунд регистрируется на сервере — не сдаёмся сразу
  let lastErr = null;
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const b = need();
      const t0 = Date.now();
      const me = await b.request('game:whoami', {});
      if (typeof me.now === 'number') clockOffset = me.now - (t0 + Date.now()) / 2;   // поправка на разницу часов с сервером
      const p = b.profile();
      authObj.currentUser = { uid: me.uid, username: me.username, displayName: p.displayName || me.username, photoURL: p.photoURL || '', email: null };
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      authObj.currentUser = null;
      if (!bridge) break;
      await new Promise((r) => setTimeout(r, 700));
    }
  }
  if (lastErr) console.error('[Mute] не удалось войти в игру:', lastErr);
  authReady = true;
  authCbs.forEach((cb) => { try { cb(authObj.currentUser); } catch (e) { console.error(e); } });
})();

export function initializeApp() { return {}; }
export function getAuth() { return authObj; }
export function onAuthStateChanged(auth, cb) {
  authCbs.add(cb);
  if (authReady) queueMicrotask(() => cb(authObj.currentUser));
  return () => authCbs.delete(cb);
}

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

// ---------------- Ключ Google Maps ----------------
// Ключ хранится на сервере Mute (переменная GOOGLE_MAPS_KEY) и выдаётся только вошедшему пользователю.
export async function getMapsKey() {
  const res = await need().request('game:mapsKey', {});
  return res.key || '';
}

// ---------------- Приглашение по юзернейму ----------------
export async function inviteUser(username) {
  return await need().request('game:inviteUser', { username });
}

// Хост вышел, а игра продолжилась: новый хост регистрирует себя как хоста приглашений
export async function becomeHostSession(code, game) {
  return await need().request('game:becomeHost', { code, game });
}
