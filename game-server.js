// Серверная часть игр в Mute: команда /geo в чате, приглашения участникам голосового канала
// и мини-хранилище вместо Firebase (то, что ждёт mute-backend.js: game:whoami, game:rtdb:*, game:fs:*).
//
//   rooms/*            — комнаты игры, живут в памяти сервера
//   users/<uid>/*      — профиль игрока (монеты, скины), хранится в Postgres
//   Firestore-доки     — таблица лидеров, хранится в Postgres

let pool = null;

// ---------------- Хранилище ----------------
const tree = {};                 // Realtime-DB: корень дерева
const loadedUsers = new Map();   // uid -> Promise (профиль уже подгружен из БД)
const fsDocs = new Map();        // 'col/id' -> data
const rtdbListeners = new Set(); // { socket, id, parts }
const fsListeners = new Set();   // { socket, id, col, docId, filters }

const parts = (p) => String(p || '').split('/').filter(Boolean);
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

function getAt(ps) {
    let cur = tree;
    for (const k of ps) {
        if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, k)) cur = cur[k];
        else return null;
    }
    return cur === undefined ? null : cur;
}

function setAt(ps, value) {
    if (!ps.length) return;
    if (value === null || value === undefined) {
        const stack = [tree];
        let cur = tree;
        for (let i = 0; i < ps.length - 1; i++) {
            if (!cur || typeof cur !== 'object' || !(ps[i] in cur)) return;
            cur = cur[ps[i]];
            stack.push(cur);
        }
        if (cur && typeof cur === 'object') delete cur[ps[ps.length - 1]];
        // подчищаем опустевшие родительские узлы
        for (let i = ps.length - 2; i >= 0; i--) {
            const node = stack[i + 1];
            if (node && typeof node === 'object' && !Array.isArray(node) && Object.keys(node).length === 0) delete stack[i][ps[i]];
            else break;
        }
        return;
    }
    let cur = tree;
    for (let i = 0; i < ps.length - 1; i++) {
        if (!cur[ps[i]] || typeof cur[ps[i]] !== 'object') cur[ps[i]] = {};
        cur = cur[ps[i]];
    }
    cur[ps[ps.length - 1]] = clone(value);
}

const related = (a, b) => {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
    return true;
};

function notifyRtdb(changed) {
    for (const l of rtdbListeners) {
        if (changed.some((c) => related(c, l.parts))) {
            try { l.socket.emit('game:rtdb:value', { id: l.id, value: clone(getAt(l.parts)) }); } catch (e) { /* сокет мог закрыться */ }
        }
    }
}

// ---- Постоянное хранение профилей (users/<uid>) ----
const pendingUserSave = new Map();
function saveUserSoon(uid) {
    if (!pool) return;
    clearTimeout(pendingUserSave.get(uid));
    pendingUserSave.set(uid, setTimeout(async () => {
        pendingUserSave.delete(uid);
        try {
            const data = getAt(['users', uid]);
            if (data === null) await pool.query(`DELETE FROM game_store WHERE kind = 'user' AND key = $1`, [uid]);
            else await pool.query(
                `INSERT INTO game_store (kind, key, value) VALUES ('user', $1, $2)
                 ON CONFLICT (kind, key) DO UPDATE SET value = EXCLUDED.value`, [uid, JSON.stringify(data)]);
        } catch (e) { console.error('❌ [game] не удалось сохранить профиль игрока:', e.message); }
    }, 800));
}

function ensureUser(uid) {
    if (!pool) return Promise.resolve();
    if (!loadedUsers.has(uid)) {
        loadedUsers.set(uid, (async () => {
            try {
                const r = await pool.query(`SELECT value FROM game_store WHERE kind = 'user' AND key = $1`, [uid]);
                if (r.rows[0] && getAt(['users', uid]) === null) setAt(['users', uid], r.rows[0].value);
            } catch (e) { console.error('❌ [game] не удалось загрузить профиль игрока:', e.message); }
        })());
    }
    return loadedUsers.get(uid);
}

function saveFsDoc(col, id, data) {
    if (!pool) return;
    pool.query(
        `INSERT INTO game_store (kind, key, value) VALUES ('fs', $1, $2)
         ON CONFLICT (kind, key) DO UPDATE SET value = EXCLUDED.value`, [`${col}/${id}`, JSON.stringify(data)]
    ).catch((e) => console.error('❌ [game] не удалось сохранить документ:', e.message));
}

// ---- Firestore-подобные запросы ----
function matchFilters(data, filters) {
    return (filters || []).every(({ field, op, value }) => {
        const v = data ? data[field] : undefined;
        switch (op) {
            case '==': return v === value;
            case '!=': return v !== value;
            case '<': return v < value;
            case '<=': return v <= value;
            case '>': return v > value;
            case '>=': return v >= value;
            default: return true;
        }
    });
}
function queryCol(col, filters) {
    const out = [];
    for (const [k, data] of fsDocs) {
        if (!k.startsWith(col + '/')) continue;
        if (matchFilters(data, filters)) out.push({ id: k.slice(col.length + 1), data: clone(data) });
    }
    return out;
}
function notifyFs(col, id) {
    for (const l of fsListeners) {
        if (l.col !== col) continue;
        if (l.docId && l.docId !== id) continue;
        const docs = l.docId
            ? (fsDocs.has(`${col}/${id}`) ? [{ id, data: clone(fsDocs.get(`${col}/${id}`)) }] : [])
            : queryCol(col, l.filters);
        try { l.socket.emit('game:fs:snapshot', { id: l.id, docs }); } catch (e) { /* ignore */ }
    }
}

// ---------------- Приглашения ----------------
const sessions = new Map(); // sessionId -> { id, host, hostSocketId, voiceRoom, code, invitees: [{username, socketId}] }
let sessionCounter = 0;

function cancelSession(io, s, reason) {
    if (!s) return;
    sessions.delete(s.id);
    for (const inv of s.invitees) {
        const sock = io.sockets.sockets.get(inv.socketId);
        if (sock) sock.emit('game:invite:cancel', { sessionId: s.id, reason: reason || '' });
    }
}

// ---------------- Подключение сокета ----------------
function attachSocket(io, socket, ctx) {
    const username = () => (socket.data && socket.data.username) || null;
    const uid = () => 'mute_' + String(username() || '').toLowerCase().replace(/[^a-z0-9а-яё_-]/gi, '_');

    function pathAllowed(ps) {
        if (ps[0] === 'rooms') return true;
        if (ps[0] === 'users') return ps[1] === uid();
        return false;
    }

    // Команда /geo в чате. Возвращает true, если текст был командой (тогда как сообщение он не отправляется).
    function handleChatCommand(text) {
        if (!/^\/(geo|гео)(\s|$)/i.test(String(text || '').trim())) return false;
        const me = username();
        if (!me) { socket.emit('chat notice', 'Сначала войдите в Mute.'); return true; }
        const voiceRoom = ctx.getVoiceRoom();
        const members = voiceRoom && ctx.rooms[voiceRoom] ? ctx.rooms[voiceRoom] : null;
        if (!members) {
            socket.emit('chat notice', 'Чтобы запустить игру, зайдите в голосовой канал: приглашение получат все, кто в нём.');
            return true;
        }
        // Предыдущую игру этого хоста закрываем
        for (const s of [...sessions.values()]) if (s.hostSocketId === socket.id) cancelSession(io, s, 'Хост запустил новую игру');

        const seen = new Set([me.toLowerCase()]);
        const invitees = [];
        for (const [sid, u] of Object.entries(members)) {
            if (!u || !u.username || sid === socket.id) continue;
            const key = u.username.toLowerCase();
            if (seen.has(key) || !io.sockets.sockets.has(sid)) continue;
            seen.add(key);
            invitees.push({ username: u.username, socketId: sid });
        }
        const id = 'g' + Date.now().toString(36) + (++sessionCounter);
        sessions.set(id, { id, host: me, hostSocketId: socket.id, voiceRoom, code: null, invitees });
        setTimeout(() => sessions.delete(id), 3 * 60 * 60 * 1000).unref?.();
        socket.emit('game:launch', { sessionId: id, invited: invitees.length });
        if (!invitees.length) socket.emit('chat notice', 'В голосовом канале кроме вас никого нет — игра откроется, но приглашать некого.');
        return true;
    }

    // Хост создал комнату в игре — рассылаем приглашения
    socket.on('game:room', ({ sessionId, code } = {}) => {
        const s = sessions.get(sessionId);
        if (!s || s.hostSocketId !== socket.id || !/^\d{4}$/.test(String(code))) return;
        s.code = String(code);
        const d = socket.data || {};
        for (const inv of s.invitees) {
            const sock = io.sockets.sockets.get(inv.socketId);
            if (sock) sock.emit('game:invite', { sessionId: s.id, code: s.code, from: d.displayName || d.username, fromUsername: d.username, avatar: d.avatar || '' });
        }
    });

    socket.on('game:invite:respond', ({ sessionId, accepted } = {}) => {
        const s = sessions.get(sessionId);
        if (!s) return;
        const host = io.sockets.sockets.get(s.hostSocketId);
        if (host) host.emit('game:invite:result', { username: username(), accepted: !!accepted });
    });

    socket.on('game:closed', ({ sessionId } = {}) => {
        const s = sessions.get(sessionId);
        if (s && s.hostSocketId === socket.id) cancelSession(io, s, 'Хост закрыл игру');
    });

    // ---- Запросы игры (мост window.muteGameBridge.request) ----
    socket.on('game:req', async (msg, ack) => {
        const reply = (obj) => { if (typeof ack === 'function') ack(obj); };
        try {
            if (!socket.data || !username()) return reply({ error: 'not_registered' });
            const { type, payload = {} } = msg || {};

            if (type === 'game:whoami') return reply({ uid: uid(), username: username() });

            if (type.startsWith('game:rtdb:')) {
                const op = type.slice('game:rtdb:'.length);
                if (op === 'unlisten') {
                    for (const l of [...rtdbListeners]) if (l.socket === socket && l.id === payload.id) rtdbListeners.delete(l);
                    return reply({});
                }
                const ps = parts(payload.path);
                if (op === 'update' && ps.length === 0) {
                    // update(ref(db), { 'rooms/1234/host/score': 5 }) — ключи абсолютные
                    for (const k of Object.keys(payload.updates || {})) if (!pathAllowed(parts(k))) return reply({ error: 'forbidden' });
                } else if (!pathAllowed(ps)) return reply({ error: 'forbidden' });

                if (ps[0] === 'users') await ensureUser(ps[1]);
                if (op === 'get') return reply({ value: clone(getAt(ps)) });
                if (op === 'listen') {
                    rtdbListeners.add({ socket, id: payload.id, parts: ps });
                    return reply({ value: clone(getAt(ps)) });
                }
                const changed = [];
                if (op === 'set') { setAt(ps, payload.value); changed.push(ps); }
                else if (op === 'remove') { setAt(ps, null); changed.push(ps); }
                else if (op === 'update') {
                    for (const [k, v] of Object.entries(payload.updates || {})) {
                        const full = [...ps, ...parts(k)];
                        setAt(full, v);
                        changed.push(full);
                    }
                } else return reply({ error: 'bad_op' });
                const touchedUsers = new Set(changed.filter((c) => c[0] === 'users').map((c) => c[1]));
                touchedUsers.forEach(saveUserSoon);
                reply({});
                notifyRtdb(changed);
                return;
            }

            if (type.startsWith('game:fs:')) {
                const op = type.slice('game:fs:'.length);
                const col = String(payload.col || '');
                if (op === 'unlisten') {
                    for (const l of [...fsListeners]) if (l.socket === socket && l.id === payload.id) fsListeners.delete(l);
                    return reply({});
                }
                if (op === 'get') {
                    const key = `${col}/${payload.id}`;
                    return reply(fsDocs.has(key) ? { exists: true, data: clone(fsDocs.get(key)) } : { exists: false });
                }
                if (op === 'set') {
                    const key = `${col}/${payload.id}`;
                    const data = payload.merge ? Object.assign({}, fsDocs.get(key) || {}, clone(payload.data)) : clone(payload.data);
                    // Чужие записи в таблице лидеров не принимаем
                    if (col === 'leaderboard' && data && data.userId && data.userId !== uid()) return reply({ error: 'forbidden' });
                    fsDocs.set(key, data);
                    saveFsDoc(col, payload.id, data);
                    reply({});
                    notifyFs(col, String(payload.id));
                    return;
                }
                if (op === 'query') return reply({ docs: queryCol(col, payload.filters) });
                if (op === 'listen') {
                    fsListeners.add({ socket, id: payload.id, col, docId: payload.docId ? String(payload.docId) : null, filters: payload.filters || [] });
                    const docs = payload.docId
                        ? (fsDocs.has(`${col}/${payload.docId}`) ? [{ id: String(payload.docId), data: clone(fsDocs.get(`${col}/${payload.docId}`)) }] : [])
                        : queryCol(col, payload.filters);
                    return reply({ docs });
                }
            }
            reply({ error: 'unknown_request' });
        } catch (e) {
            console.error('❌ [game] ошибка запроса:', e);
            reply({ error: 'server_error' });
        }
    });

    socket.on('disconnect', () => {
        for (const l of [...rtdbListeners]) if (l.socket === socket) rtdbListeners.delete(l);
        for (const l of [...fsListeners]) if (l.socket === socket) fsListeners.delete(l);
        for (const s of [...sessions.values()]) if (s.hostSocketId === socket.id) cancelSession(io, s, 'Хост отключился');
    });

    return { handleChatCommand };
}

async function init(dbPool) {
    pool = dbPool;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS game_store (
            kind TEXT NOT NULL,
            key TEXT NOT NULL,
            value JSONB NOT NULL,
            PRIMARY KEY (kind, key)
        );
    `);
    const r = await pool.query(`SELECT key, value FROM game_store WHERE kind = 'fs'`);
    r.rows.forEach((row) => fsDocs.set(row.key, row.value));
}

module.exports = { init, attachSocket };
