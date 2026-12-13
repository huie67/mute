// Серверная часть игр в Mute: команды /game, /geo, /chess в чате, приглашения участникам голосового канала
// и мини-хранилище вместо Firebase (то, что ждёт mute-backend.js: game:whoami, game:mapsKey, game:rtdb:*).
//
//   rooms/*            — комнаты игры, живут в памяти сервера
//   users/<uid>/*      — профиль игрока (монеты, скины), хранится в Postgres

let pool = null;

// ---------------- Хранилище ----------------
const tree = {};                 // Realtime-DB: корень дерева
const loadedUsers = new Map();   // uid -> Promise (профиль уже подгружен из БД)
const rtdbListeners = new Set(); // { socket, id, parts }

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
        } catch (e) { console.error('[game] не удалось сохранить профиль игрока:', e.message); }
    }, 800));
}

function ensureUser(uid) {
    if (!pool) return Promise.resolve();
    if (!loadedUsers.has(uid)) {
        loadedUsers.set(uid, (async () => {
            try {
                const r = await pool.query(`SELECT value FROM game_store WHERE kind = 'user' AND key = $1`, [uid]);
                if (r.rows[0] && getAt(['users', uid]) === null) setAt(['users', uid], r.rows[0].value);
            } catch (e) { console.error('[game] не удалось загрузить профиль игрока:', e.message); }
        })());
    }
    return loadedUsers.get(uid);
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

    // Игры, которые можно запустить. Команды чата -> игра.
    const GAMES = { geo: 'GeoGame', chess: 'Шахматы' };
    const COMMANDS = [
        { re: /^\/(game|games|игра|игры)(\s|$)/i, picker: true },
        { re: /^\/(geo|гео)(\s|$)/i, game: 'geo' },
        { re: /^\/(chess|шахматы)(\s|$)/i, game: 'chess' },
    ];

    // Запуск игры для хоста: приглашения получают все, кто сейчас в его голосовом канале
    function startSession(game) {
        const me = username();
        if (!me) { socket.emit('chat notice', 'Сначала войдите в Mute.'); return false; }
        if (!GAMES[game]) { socket.emit('chat notice', 'Неизвестная игра.'); return false; }
        const voiceRoom = ctx.getVoiceRoom();
        const members = voiceRoom && ctx.rooms[voiceRoom] ? ctx.rooms[voiceRoom] : null;
        // Предыдущую игру этого хоста закрываем
        for (const s of [...sessions.values()]) if (s.hostSocketId === socket.id) cancelSession(io, s, 'Хост запустил новую игру');

        const seen = new Set([me.toLowerCase()]);
        const invitees = [];
        for (const [sid, u] of Object.entries(members || {})) {
            if (!u || !u.username || sid === socket.id) continue;
            const key = u.username.toLowerCase();
            if (seen.has(key) || !io.sockets.sockets.has(sid)) continue;
            seen.add(key);
            invitees.push({ username: u.username, socketId: sid });
        }
        const id = 'g' + Date.now().toString(36) + (++sessionCounter);
        sessions.set(id, { id, game, host: me, hostSocketId: socket.id, voiceRoom: voiceRoom || null, code: null, invitees });
        setTimeout(() => sessions.delete(id), 3 * 60 * 60 * 1000).unref?.();
        socket.emit('game:launch', { sessionId: id, invited: invitees.length, game });
        if (!members) socket.emit('chat notice', 'Вы не в голосовом канале — игра откроется без приглашений, друзей можно позвать по юзернейму внутри игры.');
        else if (!invitees.length) socket.emit('chat notice', 'В голосовом канале кроме вас никого нет — игра откроется, но приглашать некого.');
        return true;
    }

    // Команды в чате: /game (экран выбора), /geo, /chess. Возвращает true, если текст был командой
    // (тогда как сообщение он не отправляется).
    function handleChatCommand(text) {
        const t = String(text || '').trim();
        const cmd = COMMANDS.find((c) => c.re.test(t));
        if (!cmd) return false;
        if (!username()) { socket.emit('chat notice', 'Сначала войдите в Mute.'); return true; }
        if (cmd.picker) socket.emit('game:picker');
        else startSession(cmd.game);
        return true;
    }

    // Игра выбрана на экране /game
    socket.on('game:start', ({ game } = {}) => { if (username()) startSession(String(game || '')); });

    // Хост создал комнату в игре — рассылаем приглашения
    socket.on('game:room', ({ sessionId, code } = {}) => {
        const s = sessions.get(sessionId);
        if (!s || s.hostSocketId !== socket.id || !/^\d{4}$/.test(String(code))) return;
        s.code = String(code);
        const d = socket.data || {};
        for (const inv of s.invitees) {
            const sock = io.sockets.sockets.get(inv.socketId);
            if (sock) sock.emit('game:invite', { sessionId: s.id, game: s.game || 'geo', code: s.code, from: d.displayName || d.username, fromUsername: d.username, avatar: d.avatar || '' });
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

            // Хост приглашает игрока по юзернейму (приглашение приходит любому, кто в сети)
            if (type === 'game:inviteUser') {
                const s = [...sessions.values()].find((x) => x.hostSocketId === socket.id);
                if (!s) return reply({ error: 'Нет активной игры' });
                const name = String(payload.username || '').trim().replace(/^@/, '');
                if (!name) return reply({ error: 'Введите юзернейм' });
                if (name.toLowerCase() === String(username()).toLowerCase()) return reply({ error: 'Это вы' });
                if (!s.code) return reply({ error: 'Комната ещё создаётся, попробуйте через секунду' });
                const targets = [];
                for (const [sid, sk] of io.sockets.sockets) {
                    const u = sk.data && sk.data.username;
                    if (u && u.toLowerCase() === name.toLowerCase()) targets.push({ sid, sk, u });
                }
                if (!targets.length) return reply({ error: 'Пользователь не в сети' });
                const d = socket.data || {};
                for (const tg of targets) {
                    if (!s.invitees.some((i) => i.socketId === tg.sid)) s.invitees.push({ username: tg.u, socketId: tg.sid });
                    tg.sk.emit('game:invite', { sessionId: s.id, game: s.game || 'geo', code: s.code, from: d.displayName || d.username, fromUsername: d.username, avatar: d.avatar || '' });
                }
                return reply({ ok: true, username: targets[0].u });
            }
            // Хост вышел, но игра продолжается: игрок, которому передан хост, становится хостом приглашений
            if (type === 'game:becomeHost') {
                const code = String(payload.code || '');
                if (!/^\d{4}$/.test(code)) return reply({ error: 'bad_code' });
                const hostUid = getAt(['rooms', code, 'host', 'uid']);
                if (!hostUid || hostUid !== uid()) return reply({ error: 'not_host' });
                for (const s of [...sessions.values()]) if (s.code === code) cancelSession(io, s, '');
                const id = 'g' + Date.now().toString(36) + (++sessionCounter);
                sessions.set(id, { id, game: String(payload.game || 'geo'), host: username(), hostSocketId: socket.id, voiceRoom: null, code, invitees: [] });
                setTimeout(() => sessions.delete(id), 3 * 60 * 60 * 1000).unref?.();
                return reply({ ok: true });
            }
            // Ключ Google Maps хранится только на сервере и выдаётся вошедшему пользователю
            if (type === 'game:mapsKey') return reply({ key: process.env.GOOGLE_MAPS_KEY || '' });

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

            reply({ error: 'unknown_request' });
        } catch (e) {
            console.error('[game] ошибка запроса:', e);
            reply({ error: 'server_error' });
        }
    });

    socket.on('disconnect', () => {
        for (const l of [...rtdbListeners]) if (l.socket === socket) rtdbListeners.delete(l);
        for (const s of [...sessions.values()]) if (s.hostSocketId === socket.id) cancelSession(io, s, 'Хост отключился');

        // Игрок пропал (закрыл вкладку, обрыв связи): через паузу убираем его из комнат,
        // чтобы раунд не ждал его вечно. Если он успел переподключиться — не трогаем.
        const name = username();
        if (!name) return;
        const myUid = uid();
        const timer = setTimeout(() => {
            for (const [, sk] of io.sockets.sockets) {
                const u = sk.data && sk.data.username;
                if (u && u.toLowerCase() === name.toLowerCase()) return;
            }
            const rooms = getAt(['rooms']) || {};
            for (const [code, room] of Object.entries(rooms)) {
                if (!room || typeof room !== 'object') continue;
                for (const role of Object.keys(room)) {
                    const p = room[role];
                    if (!p || typeof p !== 'object' || p.uid !== myUid) continue;
                    if (role === 'host') {
                        // Хост пропал: если в комнате остались игроки — хост передаётся следующему, игра продолжается
                        const heir = Object.keys(room).find((r) => r !== 'host' && room[r] && typeof room[r] === 'object' && room[r].name);
                        if (heir) {
                            const heirData = room[heir];
                            setAt(['rooms', code, 'host'], heirData);
                            setAt(['rooms', code, heir], null);
                            notifyRtdb([['rooms', code]]);
                        } else { setAt(['rooms', code], null); notifyRtdb([['rooms', code]]); }
                        break;
                    }
                    else { setAt(['rooms', code, role], null); notifyRtdb([['rooms', code, role]]); }
                }
            }
        }, 15000);
        if (timer.unref) timer.unref();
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
}

module.exports = { init, attachSocket };
