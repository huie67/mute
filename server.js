require('dotenv').config({ quiet: true });

const express = require('express');
const http = require('http');
const multer = require('multer');
const { Pool } = require('pg');
const cloudinary = require('cloudinary').v2;
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const gameServer = require('./game-server'); // игры в Mute (/geo): приглашения и хранилище

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    // Более щадящие тайминги: на нестабильной сети или когда вкладка/приложение
    // уходит в фон, стандартные 20с/25с иногда рвут соединение раньше, чем нужно,
    // и человека "выкидывает" из звонка без причины.
    pingTimeout: 60000,
    pingInterval: 25000
});

// Клиентские файлы лежат в корне репозитория. html/js/css отдаём с no-cache (браузер каждый раз
// сверяет их с сервером), иначе после деплоя страница могла бы остаться на старой версии.
app.use(express.static(__dirname, {
    setHeaders: (res, filePath) => {
        if (/\.(html|js|css)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
        // Встроенные звуки: версия в адресе (?v=N в script.js), поэтому кэшируем на год и не перепроверяем.
        else if (/[\\/]sounds[\\/].+\.mp3$/i.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
}));

// Идентификатор версии клиента: хэш index.html + script.js, считается при старте сервера.
// Клиент периодически сверяет его и сам перезагружает страницу, когда после деплоя он изменился.
const fs = require('fs');
const path = require('path');
function computeClientBuildId() {
    try {
        const h = crypto.createHash('sha1');
        for (const f of ['index.html', 'script.js', 'styles.css', 'unify.css', 'tooltips.js', 'ui-notify.js', 'ui-pickers.js']) h.update(fs.readFileSync(path.join(__dirname, f)));
        return h.digest('hex').slice(0, 12);
    } catch (e) {
        return String(Date.now());
    }
}
const CLIENT_BUILD_ID = computeClientBuildId();
// Версия overlay.html считается отдельно: окно оверлея само перезагружается при её смене,
// а основное окно из-за правок оверлея перезагружаться не должно.
function computeOverlayBuildId() {
    try {
        return crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'overlay.html'))).digest('hex').slice(0, 12);
    } catch (e) {
        return String(Date.now());
    }
}
const OVERLAY_BUILD_ID = computeOverlayBuildId();
app.get('/api/app-version', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ build: CLIENT_BUILD_ID, overlay: OVERLAY_BUILD_ID });
});
app.use(express.json());

// ---------- TURN/STUN-серверы: Cloudflare Realtime TURN ----------
// TURN нужен тем, кто не может соединиться напрямую (строгий NAT, мобильная сеть и т.п.): через него
// идёт голос/видео. Используем Cloudflare Realtime TURN (бесплатно 1000 ГБ исходящего трафика в месяц).
// Как подключить:
//   1) dash.cloudflare.com → Realtime → TURN → Create TURN key (запишите Key ID и API Token);
//   2) в переменные окружения сервера добавьте TURN_KEY_ID и TURN_KEY_API_TOKEN.
// Долгоживущий ключ остаётся на сервере: клиенту отдаём только короткоживущие логин/пароль (TTL ниже).
let turnIceCache = { data: null, fetchedAt: 0 };
const TURN_CREDENTIAL_TTL_SEC = 24 * 60 * 60;       // сколько живёт выданный логин/пароль
const TURN_ICE_CACHE_MS = 30 * 60 * 1000;           // переиспользуем выданные креды, не дёргая Cloudflare на каждый вход в звонок

async function fetchTurnIceServers() {
    const keyId = (process.env.TURN_KEY_ID || '').trim();
    const token = (process.env.TURN_KEY_API_TOKEN || '').trim();
    if (!keyId || !token) return null; // TURN не настроен

    const now = Date.now();
    if (turnIceCache.data && (now - turnIceCache.fetchedAt) < TURN_ICE_CACHE_MS) return turnIceCache.data;

    const url = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: TURN_CREDENTIAL_TTL_SEC })
    });
    if (!res.ok) throw new Error(`Cloudflare TURN API ответил ${res.status}`);
    const payload = await res.json();
    let list = Array.isArray(payload && payload.iceServers) ? payload.iceServers : (payload && payload.iceServers ? [payload.iceServers] : []);
    // Порт 53 браузеры блокируют — такой адрес только вешает подключение на таймаут, убираем его.
    list = list.map((srv) => {
        const urls = (Array.isArray(srv.urls) ? srv.urls : [srv.urls]).filter((u) => !/:53(?:\?|$)/.test(String(u)));
        return { ...srv, urls };
    }).filter((srv) => srv.urls.length);
    turnIceCache = { data: list, fetchedAt: now };
    return list;
}

app.get('/api/ice-servers', async (req, res) => {
    const envState = {
        TURN_KEY_ID: !!(process.env.TURN_KEY_ID || '').trim(),
        TURN_KEY_API_TOKEN: !!(process.env.TURN_KEY_API_TOKEN || '').trim()
    };
    try {
        const iceServers = await fetchTurnIceServers();
        if (!iceServers) {
            console.warn('/api/ice-servers: TURN_KEY_ID / TURN_KEY_API_TOKEN не заданы', envState);
            return res.json({ configured: false, reason: 'env-missing', env: envState, iceServers: [] });
        }
        if (!iceServers.length) {
            console.error('Cloudflare TURN вернул пустой список серверов');
            return res.json({ configured: false, reason: 'turn-bad-response', env: envState, iceServers: [] });
        }
        res.json({ configured: true, iceServers });
    } catch (err) {
        console.error('Ошибка получения ICE-серверов от Cloudflare TURN:', err.message);
        res.json({ configured: false, reason: `turn-error: ${err.message}`, env: envState, iceServers: [] });
    }
});

// ---------- База данных: Postgres (Neon) — общий чат хранится тут, не на диске сервера ----------
if (!process.env.DATABASE_URL) {
    console.error('Не задан DATABASE_URL (строка подключения к Neon Postgres). Смотрите .env.example');
    process.exit(1);
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false } // Neon требует SSL-соединение
});

async function initDb() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS messages (
            id SERIAL PRIMARY KEY,
            username TEXT NOT NULL,
            avatar TEXT,
            text TEXT,
            image_url TEXT,
            created_at BIGINT NOT NULL
        );
    `);
    // Чат стал отдельным для каждой комнаты/сервера — старые общие сообщения (room = NULL)
    // просто перестают попадать в выборку конкретной комнаты, ничего удалять не нужно.
    await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS room TEXT;`);
    // Шёпот (wh@ник): JSON-массив ников, кому видно сообщение. NULL — обычное сообщение для всех.
    await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS whisper_to TEXT;`);
    await pool.query(`CREATE INDEX IF NOT EXISTS messages_room_idx ON messages (room, id);`);
    // Ответы на сообщения и вложенные файлы/архивы.
    await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to INTEGER;`);
    await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS file_url TEXT;`);
    await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS file_name TEXT;`);
    await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS file_size BIGINT;`);
    // Несколько вложений в одном сообщении: JSON-массив [{kind, url, name, size}].
    await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachments TEXT;`);
    // Рисунки поверх чата (кисть/маркер/неон/ластик): общие для комнаты, хранятся штрихами.
    await pool.query(`
        CREATE TABLE IF NOT EXISTS chat_drawings (
            id SERIAL PRIMARY KEY,
            room TEXT NOT NULL,
            username TEXT NOT NULL,
            stroke TEXT NOT NULL,
            created_at BIGINT NOT NULL
        );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS chat_drawings_room_idx ON chat_drawings (room, id);`);
    // Реакции (эмодзи) на сообщения: один человек — одна реакция каждого вида на сообщение.
    await pool.query(`
        CREATE TABLE IF NOT EXISTS chat_reactions (
            message_id INTEGER NOT NULL,
            emoji TEXT NOT NULL,
            username TEXT NOT NULL,
            created_at BIGINT NOT NULL
        );
    `);
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS chat_reactions_unique_idx
        ON chat_reactions (message_id, emoji, LOWER(username));
    `);

    // Аккаунты: вход по паролю.
    await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
            id SERIAL PRIMARY KEY,
            username TEXT NOT NULL,
            password_hash TEXT,
            email TEXT,
            avatar TEXT,
            created_at BIGINT NOT NULL
        );
    `);
    // Ник должен быть уникален без учёта регистра — проверяем и создаём индекс отдельно,
    // чтобы не ловить ошибку, если в старых данных уже есть регистронезависимые дубликаты.
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (LOWER(username));
    `);
    // Кастомизация: цвет темы и режим текста (чёрный/белый) — привязаны к аккаунту,
    // поэтому переживают перезаход и синхронизируются между устройствами.
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_color TEXT;`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_text_mode TEXT;`);
    // Цвет самого окна приложения (фон) — отдельно от акцентного цвета, тоже привязан к аккаунту.
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_bg_color TEXT;`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS saved_gifs TEXT;`);
    // Профиль: необязательный «ник» (отображаемое имя) и баннер (URL нарисованной картинки).
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name TEXT;`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS banner TEXT;`);

    // Пользовательские серверы/комнаты. Метаданные хранятся в Neon, поэтому
    // переживают перезапуск/деплой Render. owner_socket_id намеренно не хранится:
    // socket.id меняется после каждого подключения.
    await pool.query(`
        CREATE TABLE IF NOT EXISTS custom_rooms (
            code VARCHAR(6) PRIMARY KEY,
            name VARCHAR(40) NOT NULL,
            password_hash TEXT,
            created_at BIGINT NOT NULL
        );
    `);
    // avatar/owner_username добавлены позже — ADD COLUMN IF NOT EXISTS безопасен и на уже
    // существующей таблице (переживает деплои без ручных миграций).
    await pool.query(`ALTER TABLE custom_rooms ADD COLUMN IF NOT EXISTS avatar TEXT;`);
    await pool.query(`ALTER TABLE custom_rooms ADD COLUMN IF NOT EXISTS owner_username TEXT;`);
    // Модераторы сервера ("повышенные" участники) — могут выгонять и повышать
    // остальных, но не владельца и не друг друга. Хранится как массив ников.
    await pool.query(`ALTER TABLE custom_rooms ADD COLUMN IF NOT EXISTS admin_usernames TEXT[] DEFAULT '{}';`);

    // Постоянный список участников сервера — раньше "участники" вычислялись только
    // по тому, кто прямо сейчас сидит в голосовом канале/чате, поэтому список был
    // почти всегда пустым. Теперь каждый, кто хоть раз создал или вошёл на сервер,
    // остаётся в этой таблице навсегда (или пока его не выгонят) — список показывает
    // всех, кто "на сервере", а не только тех, кто онлайн прямо сейчас.
    await pool.query(`
        CREATE TABLE IF NOT EXISTS custom_room_members (
            id SERIAL PRIMARY KEY,
            code VARCHAR(6) NOT NULL REFERENCES custom_rooms(code) ON DELETE CASCADE,
            username TEXT NOT NULL,
            avatar TEXT,
            joined_at BIGINT NOT NULL
        );
    `);
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS custom_room_members_unique_idx
        ON custom_room_members (code, LOWER(username));
    `);
    // Чёрный список сервера: попавшие сюда не могут войти на сервер повторно (даже по коду и паролю).
    await pool.query(`
        CREATE TABLE IF NOT EXISTS custom_room_bans (
            id SERIAL PRIMARY KEY,
            code VARCHAR(6) NOT NULL REFERENCES custom_rooms(code) ON DELETE CASCADE,
            username TEXT NOT NULL,
            banned_by TEXT,
            banned_at BIGINT NOT NULL
        );
    `);
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS custom_room_bans_unique_idx
        ON custom_room_bans (code, LOWER(username));
    `);
    await gameServer.init(pool);
}

// ---------- Быстрая отправка: id резервируем заранее ----------
// Раньше сервер ждал INSERT в БД (а база удалённая — Neon) и только потом рассылал сообщение,
// отсюда задержка в каждом сообщении. Теперь пачку id берём из последовательности заранее,
// рассылаем сообщение сразу, а запись в БД идёт в фоне (см. 'chat message').
let messageIdPool = [];
let messageIdRefill = null;
let messageSeqName = null;

function refillMessageIds() {
    if (messageIdRefill) return messageIdRefill;
    messageIdRefill = (async () => {
        if (!messageSeqName) {
            const r = await pool.query(`SELECT pg_get_serial_sequence('messages', 'id') AS s`);
            messageSeqName = r.rows[0] && r.rows[0].s;
        }
        if (!messageSeqName) throw new Error('Не найдена последовательность messages.id');
        const r = await pool.query(`SELECT nextval($1::regclass) AS id FROM generate_series(1, 30)`, [messageSeqName]);
        const ids = r.rows.map(x => Number(x.id)).sort((x, y) => x - y);
        messageIdPool.push(...ids);
    })().finally(() => { messageIdRefill = null; });
    return messageIdRefill;
}

// Возвращает заранее зарезервированный id или null (тогда сообщение пишется по-старому).
async function takeMessageId() {
    if (messageIdPool.length <= 8) {
        const p = refillMessageIds().catch(err => console.error('Не удалось зарезервировать id сообщений:', err.message));
        if (!messageIdPool.length) await p;
    }
    return messageIdPool.length ? messageIdPool.shift() : null;
}

// id -> Promise записи в БД. Пока сообщение дописывается, реакции/удаление/ответы на него ждут.
const pendingMessageWrites = new Map();
function awaitPendingMessage(id) {
    return pendingMessageWrites.get(Number(id)) || Promise.resolve();
}

const MAX_ATTACHMENTS = 10;

// Вложения из клиента: только наши ссылки Cloudinary, не больше MAX_ATTACHMENTS штук.
function sanitizeAttachments(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const a of raw.slice(0, MAX_ATTACHMENTS)) {
        if (!a || !isTrustedUploadUrl(a.url)) continue;
        const kind = a.kind === 'image' ? 'image' : 'file';
        const size = Number(a.size);
        out.push({
            kind,
            url: a.url,
            name: sanitizeDisplayFileName(a.name || (kind === 'image' ? 'image' : 'file')),
            size: Number.isFinite(size) && size >= 0 ? Math.round(size) : null
        });
    }
    return out;
}

function parseAttachments(raw) {
    if (!raw) return null;
    try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr) && arr.length ? arr : null;
    } catch (e) { return null; }
}

async function insertMessage({ id = null, username, avatar, text, imageUrl, room, createdAt, whisperTo = null, replyTo = null, file = null, attachments = null }) {
    const result = await pool.query(
        `INSERT INTO messages (id, username, avatar, text, image_url, room, created_at, whisper_to, reply_to, file_url, file_name, file_size, attachments)
         VALUES (COALESCE($1::int, nextval(pg_get_serial_sequence('messages', 'id')::regclass)), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id`,
        [id, username, avatar, text, imageUrl, room, createdAt, whisperTo && whisperTo.length ? JSON.stringify(whisperTo) : null,
         replyTo, file ? file.url : null, file ? file.name : null, file ? file.size : null,
         attachments && attachments.length ? JSON.stringify(attachments) : null]
    );
    return result.rows[0].id;
}

// Удаление своего сообщения. Владение проверяем на сервере по нику (без учёта
// регистра) — id сообщения от клиента доверять для авторизации нельзя, но сам факт
// совпадения ника с автором строки в БД достаточен, т.к. ник уникален (users_username_lower_idx).
// RETURNING room нужен, чтобы разослать удаление именно в ту комнату, где было
// сообщение, не полагаясь на комнату, которую мог прислать клиент.
async function deleteOwnMessage(id, username) {
    const result = await pool.query(
        `DELETE FROM messages WHERE id = $1 AND LOWER(username) = LOWER($2) RETURNING room`,
        [id, username]
    );
    if (result.rows[0]) {
        // Реакции удалённого сообщения больше не нужны.
        pool.query(`DELETE FROM chat_reactions WHERE message_id = $1`, [id])
            .catch(err => console.error('Ошибка удаления реакций:', err));
    }
    return result.rows[0] || null;
}

function parseWhisperList(raw) {
    if (!raw) return null;
    try {
        const arr = JSON.parse(raw);
        return Array.isArray(arr) && arr.length ? arr : null;
    } catch (e) { return null; }
}

// Короткая выдержка цитируемого сообщения для блока «ответ на…».
function shortenForReply(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > 140 ? t.slice(0, 140) + '…' : t;
}

// Реакции последних сообщений комнаты одним запросом — его можно слать параллельно с самой
// историей (раньше сначала ждали сообщения, потом отдельным запросом реакции).
async function getReactionsByRoom(room, limit) {
    const out = {};
    try {
        const res = await pool.query(
            `SELECT message_id, emoji, username FROM chat_reactions
             WHERE message_id IN (SELECT id FROM messages WHERE room = $1 ORDER BY id DESC LIMIT $2)
             ORDER BY created_at ASC`,
            [room, limit]
        );
        for (const r of res.rows) {
            const bucket = out[r.message_id] || (out[r.message_id] = {});
            (bucket[r.emoji] || (bucket[r.emoji] = [])).push(r.username);
        }
    } catch (err) {
        console.error('Ошибка чтения реакций:', err);
    }
    return out;
}

// Реакции: { emoji: [ники...] } на каждое сообщение, в порядке появления.
async function getReactionsByMessageIds(ids) {
    const out = {};
    const list = (ids || []).filter(n => Number.isFinite(Number(n)));
    if (!list.length) return out;
    try {
        const res = await pool.query(
            `SELECT message_id, emoji, username FROM chat_reactions
             WHERE message_id = ANY($1::int[]) ORDER BY created_at ASC`,
            [list]
        );
        for (const r of res.rows) {
            const bucket = out[r.message_id] || (out[r.message_id] = {});
            (bucket[r.emoji] || (bucket[r.emoji] = [])).push(r.username);
        }
    } catch (err) {
        console.error('Ошибка чтения реакций:', err);
    }
    return out;
}

// Допускаем только эмодзи (а не произвольный текст) и ограничиваем длину.
const EMOJI_RE = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3)(?:[\p{Extended_Pictographic}\u200D\uFE0F\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}])*$/u;
const MAX_REACTION_KINDS_PER_MESSAGE = 20;
function normalizeEmoji(raw) {
    if (typeof raw !== 'string') return null;
    const e = raw.trim();
    if (!e || e.length > 24 || !EMOJI_RE.test(e)) return null;
    return e;
}

// Короткий серверный кэш последних сообщений.
// Он резко сокращает число одинаковых запросов к Neon при быстром переключении
// каналов/переподключении, но не держит историю бесконечно.
const recentMessagesCache = new Map();
// Все изменения (новое сообщение, реакция, удаление) сбрасывают кэш комнаты, поэтому держать его можно долго:
// повторное открытие канала не ходит в удалённую БД вообще.
const RECENT_MESSAGES_CACHE_MS = 60000;
const RECENT_MESSAGES_CACHE_LIMIT = 100;

function invalidateRecentMessagesCache(room) {
    if (!room) return;
    recentMessagesCache.delete(String(room));
}

// viewerName — кто запрашивает историю: чужие шёпоты (wh@) ему не отдаём.
// ---------- Рисунки поверх чата ----------
const DRAW_TOOLS = new Set(['pen', 'marker', 'neon', 'eraser']);
const DRAW_MAX_PER_ROOM = 3000;
const DRAW_MAX_POINTS = 2000;
function sanitizeStroke(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!DRAW_TOOLS.has(raw.tool)) return null;
    const color = typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color) ? raw.color : '#ffffff';
    const sizeNum = Number(raw.size);
    const size = Math.round(Math.min(48, Math.max(1, Number.isFinite(sizeNum) ? sizeNum : 8)) * 10) / 10;
    if (!Array.isArray(raw.pts) || !raw.pts.length) return null;
    const pts = [];
    for (const p of raw.pts.slice(0, DRAW_MAX_POINTS)) {
        if (!Array.isArray(p)) continue;
        const x = Number(p[0]), y = Number(p[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        pts.push([Math.round(Math.min(12, Math.max(-2, x)) * 10000) / 10000, Math.round(Math.min(200000, Math.max(-1000, y)) * 10) / 10]);
    }
    if (!pts.length) return null;
    const out = { tool: raw.tool, color, size, pts };
    const ay = Number(raw.ay);
    if (Number.isFinite(ay)) out.ay = Math.round(Math.min(200000, Math.max(-1000, ay)) * 10) / 10;
    return out;
}
async function getRoomDrawings(room) {
    const r = await pool.query(
        `SELECT id, username, stroke FROM chat_drawings WHERE room = $1 ORDER BY id DESC LIMIT $2`,
        [room, DRAW_MAX_PER_ROOM]
    );
    const out = [];
    for (const row of r.rows.reverse()) {
        try { out.push({ id: row.id, username: row.username, stroke: JSON.parse(row.stroke) }); } catch (e) { /* битая запись — пропускаем */ }
    }
    return out;
}

async function getRecentMessages(room, limit = 100, viewerName = '') {
    // Сообщения, которые ещё дописываются в БД, должны попасть в историю.
    if (pendingMessageWrites.size) await Promise.allSettled([...pendingMessageWrites.values()]);
    const cacheKey = String(room || '');
    const now = Date.now();
    const cached = recentMessagesCache.get(cacheKey);
    const requestedLimit = Math.min(Math.max(Number(limit) || 100, 1), RECENT_MESSAGES_CACHE_LIMIT);
    const viewer = String(viewerName || '').toLowerCase();

    // Кэш безопасен для обычных сообщений. Для шёпотов всё равно фильтруем уже
    // полученный набор по viewerName, поэтому один набор можно использовать повторно.
    if (cached && (now - cached.fetchedAt) < RECENT_MESSAGES_CACHE_MS && cached.limit >= requestedLimit) {
        return cached.messages
            .slice(-requestedLimit)
            .filter(row => {
                if (!row.whisper_to) return true;
                if (!viewer) return false;
                if (String(row.username || '').toLowerCase() === viewer) return true;
                return row.whisper_to.some(n => String(n).toLowerCase() === viewer);
            });
    }

    // LEFT JOIN подтягивает цитируемое сообщение для ответов. Шёпоты на ответы не
    // цитируются (см. 'chat message'), так что утечки текста шёпота здесь нет.
    const [result, reactionsById] = await Promise.all([pool.query(
        `SELECT m.*,
                r.username AS reply_username, r.text AS reply_text,
                r.image_url AS reply_image_url, r.file_name AS reply_file_name
         FROM messages m
         LEFT JOIN messages r ON r.id = m.reply_to AND r.room = m.room
         WHERE m.room = $1
         ORDER BY m.id DESC LIMIT $2`,
        [room, requestedLimit]
    ), getReactionsByRoom(room, requestedLimit)]);
    // pg возвращает колонки BIGINT (created_at) не числом, а строкой — так драйвер
    // защищается от потери точности у значений больше Number.MAX_SAFE_INTEGER.
    // На клиенте `new Date("1758214528000")` (строка) — это Invalid Date, а
    // `new Date(1758214528000)` (число) — нормальная дата.
    const messages = result.rows.reverse()
        .map(row => {
            const whisperTo = parseWhisperList(row.whisper_to);
            const {
                reply_username, reply_text, reply_image_url, reply_file_name, ...base
            } = row;
            return {
                ...base,
                whisper_to: whisperTo,
                attachments: parseAttachments(row.attachments),
                created_at: Number(row.created_at),
                file_size: row.file_size != null ? Number(row.file_size) : null,
                reply: row.reply_to ? {
                    id: row.reply_to,
                    deleted: !reply_username,
                    username: reply_username || null,
                    text: shortenForReply(reply_text),
                    has_image: !!reply_image_url,
                    file_name: reply_file_name || null
                } : null,
                reactions: reactionsById[row.id] || {}
            };
        });

    recentMessagesCache.set(cacheKey, { fetchedAt: now, limit: requestedLimit, messages });

    return messages.filter(row => {
        if (!row.whisper_to) return true;
        if (!viewer) return false;
        if (String(row.username || '').toLowerCase() === viewer) return true;
        return row.whisper_to.some(n => String(n).toLowerCase() === viewer);
    });
}

// ---------- Загрузка фото в чат: Cloudinary (не диск сервера — тот эфемерный на бесплатном хостинге) ----------
if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) {
    console.error('Не заданы переменные CLOUDINARY_*. Смотрите .env.example');
    process.exit(1);
}

// Значения из панели хостинга часто копируются с пробелом/переводом строки на конце или в
// кавычках — Cloudinary тогда считает подпись неверной («Invalid Signature», HTTP 401).
// Поэтому перед использованием чистим пробелы и обрамляющие кавычки.
function cleanEnvValue(v) {
    return String(v || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
}
cloudinary.config({
    cloud_name: cleanEnvValue(process.env.CLOUDINARY_CLOUD_NAME),
    api_key: cleanEnvValue(process.env.CLOUDINARY_API_KEY),
    api_secret: cleanEnvValue(process.env.CLOUDINARY_API_SECRET)
});

// Короткий текст причины ошибки Cloudinary для пользователя (без секретов): например
// «Invalid cloud_name …», «Invalid api_key …», «Resource type raw not allowed».
function cloudErrorText(e) {
    const msg = String((e && (e.message || (e.error && e.error.message))) || e || '').replace(/\s+/g, ' ').trim();
    const code = e && (e.http_code || (e.error && e.error.http_code));
    return (msg ? msg.slice(0, 200) : 'неизвестная ошибка') + (code ? ` (HTTP ${code})` : '');
}

const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

const upload = multer({
    storage: multer.memoryStorage(), // файл не пишем на диск — сразу в буфер и в Cloudinary
    limits: { fileSize: 8 * 1024 * 1024 }, // 8 МБ
    fileFilter: (req, file, cb) => {
        if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
            return cb(new Error('Недопустимый формат файла'));
        }
        cb(null, true);
    }
});

function uploadBufferToCloudinary(buffer) {
    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(
            { folder: 'voicechat', resource_type: 'image' },
            (err, result) => {
                if (err) return reject(err);
                resolve(result);
            }
        );
        uploadStream.end(buffer);
    });
}

// Диагностика загрузки файлов: открыть в браузере https://<сайт>/api/upload-status.
// Показывает, заданы ли переменные CLOUDINARY_* и отвечает ли Cloudinary на эти ключи.
// Сами ключи не раскрываются.
app.get('/api/upload-status', async (req, res) => {
    const cloud = String(process.env.CLOUDINARY_CLOUD_NAME || '');
    const out = {
        CLOUDINARY_CLOUD_NAME: cloud ? cloud.trim() : null,
        cloudNameHasSpaces: cloud !== cloud.trim(),
        CLOUDINARY_API_KEY_set: !!(process.env.CLOUDINARY_API_KEY || '').trim(),
        CLOUDINARY_API_SECRET_set: !!(process.env.CLOUDINARY_API_SECRET || '').trim(),
        // Длины (сами ключи не раскрываем): у Cloudinary api_key — 15 цифр, api_secret — 27 символов.
        apiKeyLength: cleanEnvValue(process.env.CLOUDINARY_API_KEY).length,
        apiSecretLength: cleanEnvValue(process.env.CLOUDINARY_API_SECRET).length,
        envHadExtraWhitespaceOrQuotes: ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']
            .some(k => process.env[k] && process.env[k] !== cleanEnvValue(process.env[k])),
        maxFileMb: Math.round(MAX_FILE_BYTES / 1024 / 1024)
    };
    try {
        await cloudinary.api.ping();
        out.cloudinary = 'ok';
    } catch (e) {
        out.cloudinary = 'error: ' + cloudErrorText(e);
    }

    // Пробная загрузка крошечной картинки: /api/upload-status?test=1. Идёт напрямую (не через SDK),
    // чтобы увидеть настоящий ответ Cloudinary — SDK при 403 пишет лишь «unexpected status code».
    if (req.query.test) {
        try {
            const timestamp = Math.floor(Date.now() / 1000);
            const params = { folder: 'voicechat', timestamp };
            const signature = cloudinary.utils.api_sign_request(params, cleanEnvValue(process.env.CLOUDINARY_API_SECRET));
            const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
            const form = new URLSearchParams({
                file: tinyPng,
                folder: 'voicechat',
                timestamp: String(timestamp),
                api_key: cleanEnvValue(process.env.CLOUDINARY_API_KEY),
                signature
            });
            const r = await fetch(`https://api.cloudinary.com/v1_1/${cleanEnvValue(process.env.CLOUDINARY_CLOUD_NAME)}/image/upload`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: form
            });
            const text = await r.text();
            out.testUpload = {
                status: r.status,
                contentType: r.headers.get('content-type'),
                server: r.headers.get('server'),
                body: text.replace(/\s+/g, ' ').slice(0, 400)
            };
        } catch (e) {
            out.testUpload = { error: String((e && e.message) || e) };
        }
    }
    res.json(out);
});

app.post('/upload', (req, res) => {
    upload.single('image')(req, res, async (err) => {
        if (err) return res.status(400).json({ error: err.message });
        if (!req.file) return res.status(400).json({ error: 'Файл не получен' });

        try {
            const result = await uploadBufferToCloudinary(req.file.buffer);
            res.json({ url: result.secure_url });
        } catch (uploadErr) {
            console.error('Ошибка загрузки в Cloudinary:', uploadErr);
            res.status(500).json({ error: `Не удалось загрузить изображение: ${cloudErrorText(uploadErr)}` });
        }
    });
});

// ---------- Файлы и архивы в чат ----------
// Любой тип файла (zip, rar, pdf, docx, txt, ...) кладём в Cloudinary как raw-ресурс.
// Лимит у бесплатного Cloudinary для raw-файлов — 10 МБ; можно поменять через MAX_FILE_MB.
const MAX_FILE_BYTES = Math.max(1, Number(process.env.MAX_FILE_MB) || 10) * 1024 * 1024;

const uploadFile = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_BYTES }
});

// Имя файла для показа: без путей и управляющих символов, не длиннее 120 символов.
function sanitizeDisplayFileName(name) {
    let n = String(name || '').replace(/[\u0000-\u001f\u007f\\/]/g, '_').trim();
    if (n.length > 120) {
        const dot = n.lastIndexOf('.');
        const ext = dot > 0 && n.length - dot <= 12 ? n.slice(dot) : '';
        n = n.slice(0, 120 - ext.length) + ext;
    }
    return n || 'file';
}

// Имя для public_id в Cloudinary: только латиница/цифры/._- (расширение сохраняем).
function cloudinaryFileId(displayName) {
    const safe = displayName.replace(/[^A-Za-z0-9._-]/g, '_').replace(/_{2,}/g, '_').slice(-80) || 'file';
    return `${crypto.randomBytes(6).toString('hex')}_${safe}`;
}

function uploadRawToCloudinary(buffer, publicId) {
    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
            { folder: 'voicechat/files', resource_type: 'raw', public_id: publicId, use_filename: false, unique_filename: false },
            (err, result) => (err ? reject(err) : resolve(result))
        );
        stream.end(buffer);
    });
}

app.post('/upload-file', (req, res) => {
    uploadFile.single('file')(req, res, async (err) => {
        if (err) {
            const tooBig = err.code === 'LIMIT_FILE_SIZE';
            return res.status(400).json({
                error: tooBig ? `Файл слишком большой (максимум ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} МБ)` : err.message
            });
        }
        if (!req.file) return res.status(400).json({ error: 'Файл не получен' });

        // Имя берём из отдельного поля формы: multer отдаёт originalname в latin1,
        // и кириллические имена иначе превращаются в «кракозябры».
        let rawName = req.body && typeof req.body.name === 'string' ? req.body.name : '';
        if (!rawName) {
            try { rawName = Buffer.from(req.file.originalname || '', 'latin1').toString('utf8'); } catch (e) { rawName = req.file.originalname || ''; }
        }
        const name = sanitizeDisplayFileName(rawName);

        try {
            const result = await uploadRawToCloudinary(req.file.buffer, cloudinaryFileId(name));
            res.json({ url: result.secure_url, name, size: req.file.size });
        } catch (uploadErr) {
            console.error('Ошибка загрузки файла в Cloudinary:', uploadErr);
            res.status(500).json({ error: `Не удалось загрузить файл: ${cloudErrorText(uploadErr)}` });
        }
    });
});

// Скачивание файла с «человеческим» именем. Cloudinary отдаёт raw-файл под служебным
// именем (с префиксом), а у некоторых типов (txt, pdf) браузер открывает его вместо
// скачивания. Поэтому качаем через сервер и ставим Content-Disposition с исходным именем.
// Проксируем только ссылки на наш Cloudinary (см. isTrustedUploadUrl) — это не открытый прокси.
app.get('/download', async (req, res) => {
    const url = req.query.url;
    if (!isTrustedUploadUrl(url)) return res.status(400).send('Bad url');
    const name = sanitizeDisplayFileName(typeof req.query.name === 'string' ? req.query.name : 'file');
    try {
        const upstream = await fetch(url);
        if (!upstream.ok) return res.status(upstream.status === 404 ? 404 : 502).send('Файл недоступен');
        const buf = Buffer.from(await upstream.arrayBuffer());
        if (buf.length > MAX_FILE_BYTES * 1.1) return res.status(413).send('Файл слишком большой');
        const asciiName = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Length', String(buf.length));
        res.end(buf);
    } catch (err) {
        console.error('Ошибка скачивания файла:', err);
        res.status(502).send('Не удалось скачать файл');
    }
});

// В сообщение можно положить только ссылку на НАШ Cloudinary: иначе клиент мог бы
// прислать любую строку (в том числе javascript:...) и она попала бы в разметку чата.
// Гифки из бесплатной библиотеки Klipy (замена закрытому Tenor API) лежат на их CDN — разрешаем только его.
function isKlipyUrl(u) {
    if (typeof u !== 'string' || u.length > 1000) return false;
    try {
        const p = new URL(u);
        return p.protocol === 'https:' && /^(?:[a-z0-9-]+\.)*klipy\.(?:com|co)$/i.test(p.hostname);
    } catch (e) { return false; }
}

function isTrustedUploadUrl(u) {
    if (typeof u !== 'string' || u.length > 1000) return false;
    if (isKlipyUrl(u)) return true;
    try {
        const p = new URL(u);
        return p.protocol === 'https:'
            && p.hostname === 'res.cloudinary.com'
            && p.pathname.toLowerCase().startsWith(`/${String(process.env.CLOUDINARY_CLOUD_NAME || '').trim().toLowerCase()}/`);
    } catch (e) { return false; }
}

// ---------- Поиск гифок: бесплатная библиотека Klipy ----------
// Tenor API закрыт 30.06.2026, Klipy — бесплатная замена с похожим API. Ключ берётся на partner.klipy.com
// и задаётся переменной окружения KLIPY_API_KEY. Ключ остаётся на сервере, клиент ходит сюда.
const gifCache = new Map();
const GIF_CACHE_TTL = 5 * 60 * 1000;
const gifHits = new Map();
function gifRateLimited(ip) {
    const now = Date.now();
    const arr = (gifHits.get(ip) || []).filter(t => now - t < 60000);
    arr.push(now);
    gifHits.set(ip, arr);
    if (gifHits.size > 5000) gifHits.clear();
    return arr.length > 40;
}
function pickKlipyFile(file, order) {
    for (const size of order) {
        const g = file && file[size] && file[size].gif;
        if (g && isKlipyUrl(g.url)) return { url: g.url, w: Number(g.width) || 0, h: Number(g.height) || 0 };
    }
    return null;
}
app.get('/api/gifs', async (req, res) => {
    const key = cleanEnvValue(process.env.KLIPY_API_KEY);
    if (!key) return res.json({ configured: false, items: [], hasNext: false });
    if (gifRateLimited(req.ip || 'x')) return res.status(429).json({ error: 'Слишком много запросов, подождите минуту' });
    const q = String(req.query.q || '').trim().slice(0, 80);
    const page = Math.min(50, Math.max(1, parseInt(req.query.page, 10) || 1));
    const cacheKey = `${q.toLowerCase()}|${page}`;
    const cached = gifCache.get(cacheKey);
    if (cached && Date.now() - cached.at < GIF_CACHE_TTL) return res.json(cached.data);
    try {
        const url = new URL(`https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/${q ? 'search' : 'trending'}`);
        if (q) url.searchParams.set('q', q);
        url.searchParams.set('page', String(page));
        url.searchParams.set('per_page', '24');
        const cust = String(req.query.u || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'anon';
        url.searchParams.set('customer_id', `mute-${cust}`);
        const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) {
            console.error('Klipy ответил', r.status);
            return res.status(502).json({ error: `Библиотека гифок ответила ${r.status}` });
        }
        const j = await r.json();
        const list = j && j.data && Array.isArray(j.data.data) ? j.data.data : [];
        const items = list
            .filter(g => g && g.file && g.type !== 'ad')
            .map(g => {
                const preview = pickKlipyFile(g.file, ['xs', 'sm', 'md', 'hd']);
                const full = pickKlipyFile(g.file, ['md', 'sm', 'hd', 'xs']);
                if (!preview || !full) return null;
                return { id: String(g.slug || g.id || full.url).slice(0, 120), title: String(g.title || 'GIF').slice(0, 80), preview: preview.url, url: full.url, w: full.w, h: full.h };
            })
            .filter(Boolean);
        const data = { configured: true, items, hasNext: !!(j && j.data && j.data.has_next) };
        if (gifCache.size > 300) gifCache.clear();
        gifCache.set(cacheKey, { at: Date.now(), data });
        res.json(data);
    } catch (err) {
        console.error('Поиск гифок:', err && err.message);
        res.status(502).json({ error: 'Не удалось получить гифки' });
    }
});

// ---------- Аккаунты: регистрация/вход по паролю ----------
// JWT нужен, чтобы после входа клиент мог доказать серверу, что он — действительно
// владелец ника (иначе пароль был бы бессмысленным: кто угодно мог бы представиться
// чужим зарегистрированным ником прямо в чате, без всякого пароля).
// Если JWT_SECRET не задан в окружении, раньше секрет генерировался случайно при КАЖДОМ запуске:
// после деплоя или «засыпания» хостинга все токены становились недействительны, и приложение
// продолжало считать вас вошедшим, хотя сервер вас уже не узнавал (пока не перезайдёшь).
// Теперь запасной секрет выводится из DATABASE_URL (он секретный и стабильный между запусками),
// поэтому вход переживает перезапуски. Для лучшей защиты всё равно задайте свой JWT_SECRET.
function deriveStableSecret() {
    const base = process.env.DATABASE_URL;
    if (!base) return crypto.randomBytes(32).toString('hex');
    return crypto.createHash('sha256').update('mute-jwt-secret:v1:' + base).digest('hex');
}
const JWT_SECRET = process.env.JWT_SECRET || deriveStableSecret();
if (!process.env.JWT_SECRET) {
    console.warn(' JWT_SECRET не задан — используется запасной секрет, выведенный из DATABASE_URL ' +
        '(вход переживает перезапуски). Для надёжности задайте свой JWT_SECRET в .env.');
}

const USERNAME_MIN = 2;
const USERNAME_MAX = 24;
const PASSWORD_MIN = 6;

function signToken(user) {
    return jwt.sign({ uid: user.id, username: user.username }, JWT_SECRET, { expiresIn: '30d' });
}

function verifyToken(token) {
    try {
        return jwt.verify(token, JWT_SECRET);
    } catch (e) {
        return null;
    }
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function validateThemeColor(color) {
    if (color === null || color === undefined) return null; // сброс к стандартному — допустим
    if (typeof color !== 'string' || !HEX_COLOR_RE.test(color)) return 'Некорректный цвет';
    return null;
}

function validateThemeTextMode(mode) {
    if (mode === null || mode === undefined) return null;
    if (mode !== 'light' && mode !== 'dark') return 'Некорректный режим текста';
    return null;
}

function themeFromUserRow(user) {
    return {
        accent: user.theme_color || null,
        textMode: user.theme_text_mode || null,
        bgColor: user.theme_bg_color || null
    };
}

// ---------- Профиль: ник (displayName), баннер, игровая активность ----------
const DISPLAY_NAME_MAX = 32;
const BANNER_URL_MAX = 600;
const ACTIVITY_NAME_MAX = 48;

function cleanDisplayName(v) {
    if (typeof v !== 'string') return null;
    const t = v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, DISPLAY_NAME_MAX);
    return t || null;
}

// Баннер показывается другим людям как <img>, поэтому принимаем только наши картинки
// (Cloudinary, куда уходит /upload) или путь на этом же сервере — чужие адреса стали бы «пикселем слежки».
function cleanBannerUrl(v) {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    if (!t || t.length > BANNER_URL_MAX) return null;
    if (/^https:\/\/res\.cloudinary\.com\//i.test(t)) return t;
    if (/^\/[^/\\]/.test(t)) return t;
    return null;
}

function cleanActivity(a) {
    if (!a || typeof a !== 'object') return null;
    const name = typeof a.name === 'string' ? a.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, ACTIVITY_NAME_MAX) : '';
    if (!name) return null;
    const since = Number(a.since);
    return { name, since: Number.isFinite(since) && since > 0 && since <= Date.now() + 60000 ? since : Date.now() };
}

function profileFromUserRow(user) {
    return { displayName: (user && user.display_name) || '', banner: (user && user.banner) || '' };
}

function validateUsername(username) {
    if (typeof username !== 'string') return 'Введите ник';
    const trimmed = username.trim();
    if (trimmed.length < USERNAME_MIN || trimmed.length > USERNAME_MAX) {
        return `Ник должен быть от ${USERNAME_MIN} до ${USERNAME_MAX} символов`;
    }
    return null;
}

function validatePassword(password) {
    if (typeof password !== 'string' || password.length < PASSWORD_MIN) {
        return `Пароль должен быть не короче ${PASSWORD_MIN} символов`;
    }
    return null;
}

async function findUserByUsername(username) {
    const result = await pool.query('SELECT * FROM users WHERE LOWER(username) = LOWER($1)', [username]);
    return result.rows[0] || null;
}

// Регистрация нового аккаунта с паролем.
app.post('/auth/register', async (req, res) => {
    const username = (req.body && req.body.username || '').trim();
    const password = (req.body && req.body.password) || '';
    const avatar = (req.body && req.body.avatar || '').trim() || null;

    const usernameError = validateUsername(username);
    if (usernameError) return res.status(400).json({ error: usernameError });

    const passwordError = validatePassword(password);
    if (passwordError) return res.status(400).json({ error: passwordError });

    try {
        const existing = await findUserByUsername(username);
        if (existing) {
            return res.status(409).json({ error: 'Такой ник уже занят' });
        }

        const passwordHash = await bcrypt.hash(password, 10);
        const finalAvatar = avatar || `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(username)}`;

        const result = await pool.query(
            `INSERT INTO users (username, password_hash, avatar, created_at)
             VALUES ($1, $2, $3, $4) RETURNING id, username, avatar, theme_color, theme_text_mode, theme_bg_color, display_name, banner`,
            [username, passwordHash, finalAvatar, Date.now()]
        );
        const user = result.rows[0];

        res.json({ token: signToken(user), username: user.username, avatar: user.avatar, ...profileFromUserRow(user), theme: themeFromUserRow(user) });
    } catch (err) {
        console.error('Ошибка регистрации:', err);
        res.status(500).json({ error: 'Не удалось зарегистрироваться' });
    }
});

// Вход в существующий аккаунт с паролем.
app.post('/auth/login', async (req, res) => {
    const username = (req.body && req.body.username || '').trim();
    const password = (req.body && req.body.password) || '';

    if (!username || !password) {
        return res.status(400).json({ error: 'Введите ник и пароль' });
    }

    try {
        const user = await findUserByUsername(username);
        // Не уточняем отдельно "нет такого ника" vs "неверный пароль" — чтобы не помогать
        // перебору существующих ников.
        if (!user || !user.password_hash) {
            return res.status(401).json({ error: 'Неверный ник или пароль' });
        }

        const match = await bcrypt.compare(password, user.password_hash);
        if (!match) {
            return res.status(401).json({ error: 'Неверный ник или пароль' });
        }

        res.json({ token: signToken(user), username: user.username, avatar: user.avatar, ...profileFromUserRow(user), theme: themeFromUserRow(user) });
    } catch (err) {
        console.error('Ошибка входа:', err);
        res.status(500).json({ error: 'Не удалось войти' });
    }
});

// Публичная карточка профиля: ник и баннер любого зарегистрированного пользователя.
app.get('/api/profile/:username', async (req, res) => {
    const username = String(req.params.username || '').trim().slice(0, USERNAME_MAX * 2);
    if (!username) return res.status(400).json({ error: 'Не указан ник' });
    try {
        const user = await findUserByUsername(username);
        if (!user) return res.status(404).json({ error: 'Профиль не найден' });
        res.set('Cache-Control', 'no-store');
        res.json({ username: user.username, avatar: user.avatar || '', ...profileFromUserRow(user) });
    } catch (err) {
        console.error('Ошибка чтения профиля:', err);
        res.status(500).json({ error: 'Не удалось получить профиль' });
    }
});

// Смена пароля: нужен действующий токен и текущий пароль. Попытки ограничены, чтобы пароль нельзя было подбирать.
const passwordChangeAttempts = new Map(); // uid -> { count, resetAt }
const PASSWORD_ATTEMPTS_MAX = 5;
const PASSWORD_ATTEMPTS_WINDOW_MS = 15 * 60 * 1000;
app.put('/auth/password', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const decoded = token && verifyToken(token);
    if (!decoded) return res.status(401).json({ error: 'Не авторизован' });

    const now = Date.now();
    let rec = passwordChangeAttempts.get(decoded.uid);
    if (!rec || rec.resetAt <= now) rec = { count: 0, resetAt: now + PASSWORD_ATTEMPTS_WINDOW_MS };
    if (rec.count >= PASSWORD_ATTEMPTS_MAX) {
        const mins = Math.max(1, Math.ceil((rec.resetAt - now) / 60000));
        return res.status(429).json({ error: `Слишком много попыток. Повторите через ${mins} мин.` });
    }

    const currentPassword = req.body && req.body.currentPassword;
    const newPassword = req.body && req.body.newPassword;
    if (typeof currentPassword !== 'string' || !currentPassword) return res.status(400).json({ error: 'Введите текущий пароль' });
    const passwordError = validatePassword(newPassword);
    if (passwordError) return res.status(400).json({ error: passwordError });
    if (newPassword === currentPassword) return res.status(400).json({ error: 'Новый пароль совпадает со старым' });

    try {
        const result = await pool.query('SELECT id, username, password_hash FROM users WHERE id = $1', [decoded.uid]);
        const user = result.rows[0];
        if (!user || !user.password_hash) return res.status(404).json({ error: 'Аккаунт не найден' });

        const ok = await bcrypt.compare(currentPassword, user.password_hash);
        if (!ok) {
            rec.count += 1;
            passwordChangeAttempts.set(decoded.uid, rec);
            return res.status(401).json({ error: 'Неверный текущий пароль' });
        }
        passwordChangeAttempts.delete(decoded.uid);

        const hash = await bcrypt.hash(newPassword, 10);
        await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, user.id]);
        res.json({ ok: true, token: signToken(user) });
    } catch (err) {
        console.error('Ошибка смены пароля:', err);
        res.status(500).json({ error: 'Не удалось сменить пароль' });
    }
});

// ---------- Добавление GIF по ссылке ----------
// Пользователь вставляет ссылку на GIF → СЕРВЕР скачивает файл и кладёт его в наш Cloudinary (как обычную
// загрузку), а в коллекцию попадает уже наша ссылка. Так другим участникам не уходит их IP на чужой сайт,
// ссылка не «протухает», а проверка «в сообщение — только наш Cloudinary» остаётся прежней.
// Так как сервер ходит по адресу, который прислал пользователь, включена защита от обращений во внутреннюю
// сеть (SSRF): только https и порт 443; адрес проверяется при КАЖДОМ соединении (включая переходы по
// редиректам) и не должен быть локальным/частным; размер до 8 МБ; файл обязан начинаться с сигнатуры GIF.
// Принимаются прямые ссылки на .gif, а также страницы (Tenor, Giphy и т. п.): тогда ищем GIF в мета-тегах.
const gifDns = require('dns');
const gifHttps = require('https');
const gifNet = require('net');
const GIF_IMPORT_MAX_BYTES = 8 * 1024 * 1024;
const GIF_IMPORT_HTML_MAX_BYTES = 768 * 1024;
const GIF_IMPORT_TIMEOUT_MS = 8000;      // простой соединения
const GIF_IMPORT_TOTAL_MS = 15000;       // общий предел на один запрос
const GIF_IMPORT_MAX_REDIRECTS = 4;
const GIF_IMPORT_RATE_PER_MIN = 10;

const gifBlockList = new gifNet.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
 ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
 ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]].forEach(([a, p]) => gifBlockList.addSubnet(a, p, 'ipv4'));
[['::', 96], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
 ['2001:db8::', 32]].forEach(([a, p]) => gifBlockList.addSubnet(a, p, 'ipv6'));
// ВАЖНО: подсеть ::ffff:0:0/96 сюда добавлять нельзя — Node сопоставляет с ней ВСЕ IPv4-адреса, и заблокировался бы весь интернет.

function isPrivateIp(ip) {
    let addr = String(ip);
    const fam = gifNet.isIP(addr);
    if (!fam) return true; // не похоже на IP — считаем небезопасным
    if (fam === 6) {
        // IPv4 внутри IPv6 (::ffff:127.0.0.1, ::ffff:7f00:1): приводим к каноничному виду и проверяем как обычный IPv4
        let canon;
        try { canon = new URL(`http://[${addr}]/`).hostname.replace(/^\[|\]$/g, ''); } catch (e) { return true; }
        const m = canon.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
        if (m) {
            const hi = parseInt(m[1], 16), lo = parseInt(m[2], 16);
            return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
        }
        addr = canon;
    }
    return gifBlockList.check(addr, fam === 4 ? 'ipv4' : 'ipv6');
}

// Адрес для скачивания: только https, порт 443, без логина/пароля, не localhost и не частный IP
function parseRemoteGifUrl(u) {
    if (typeof u !== 'string' || u.length > 1000) return null;
    let p;
    try { p = new URL(u.trim()); } catch (e) { return null; }
    if (p.protocol !== 'https:' || p.username || p.password) return null;
    if (p.port && p.port !== '443') return null;
    const host = p.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || /\.(localhost|local|internal|lan|home)$/.test(host)) return null;
    if (gifNet.isIP(host) && isPrivateIp(host)) return null;
    return p;
}

// Проверка адреса ПРИ СОЕДИНЕНИИ (защищает и от подмены DNS между проверкой и подключением)
function gifSafeLookup(hostname, options, callback) {
    gifDns.lookup(hostname, { all: true }, (err, addrs) => {
        if (err) return callback(err);
        if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
            return callback(Object.assign(new Error('blocked_address'), { code: 'blocked' }));
        }
        if (options && options.all) return callback(null, addrs);
        callback(null, addrs[0].address, addrs[0].family);
    });
}

function gifImportError(code) { return Object.assign(new Error(code), { code }); }

function gifRequest(p, opts) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(total); fn(v); } };
        const req = gifHttps.request({
            protocol: 'https:', hostname: p.hostname, port: p.port || 443, path: p.pathname + p.search, method: 'GET',
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MuteGifImport/1.0)', 'Accept': 'image/gif,image/*;q=0.8,text/html;q=0.5', 'Accept-Encoding': 'identity' },
            lookup: opts.lookup || gifSafeLookup,
            timeout: opts.timeoutMs || GIF_IMPORT_TIMEOUT_MS,
            rejectUnauthorized: opts.rejectUnauthorized !== false
        }, (res) => {
            const status = res.statusCode;
            if (status >= 300 && status < 400 && res.headers.location) { res.resume(); return done(resolve, { status, location: res.headers.location }); }
            if (status !== 200) { res.resume(); return done(resolve, { status }); }
            const isHtml = /text\/html|application\/xhtml/i.test(String(res.headers['content-type'] || ''));
            const limit = isHtml ? GIF_IMPORT_HTML_MAX_BYTES : (opts.maxBytes || GIF_IMPORT_MAX_BYTES);
            const declared = Number(res.headers['content-length']);
            if (declared && declared > limit) { res.destroy(); return done(reject, gifImportError('too_big')); }
            const chunks = [];
            let size = 0;
            res.on('data', (c) => {
                size += c.length;
                if (size > limit) { res.destroy(); return done(reject, gifImportError('too_big')); }
                chunks.push(c);
            });
            res.on('end', () => done(resolve, { status, isHtml, body: Buffer.concat(chunks) }));
            res.on('error', (e) => done(reject, e));
        });
        const total = setTimeout(() => { req.destroy(); done(reject, gifImportError('timeout')); }, opts.totalMs || GIF_IMPORT_TOTAL_MS);
        req.on('timeout', () => { req.destroy(); done(reject, gifImportError('timeout')); });
        req.on('error', (e) => done(reject, e.code === 'blocked' ? e : (e.message === 'blocked_address' ? gifImportError('blocked') : e)));
        req.end();
    });
}

// Скачивание с переходами по редиректам; адрес каждого перехода проверяется заново
async function gifFetchFollow(urlStr, opts) {
    let current = parseRemoteGifUrl(urlStr);
    if (!current) throw gifImportError('bad_url');
    for (let hop = 0; hop <= GIF_IMPORT_MAX_REDIRECTS; hop++) {
        const r = await gifRequest(current, opts);
        if (r.location) {
            let next;
            try { next = new URL(r.location, current); } catch (e) { throw gifImportError('bad_url'); }
            current = parseRemoteGifUrl(next.href);
            if (!current) throw gifImportError('blocked');
            continue;
        }
        if (r.status !== 200) throw gifImportError(`http_${r.status}`);
        return { ...r, finalUrl: current };
    }
    throw gifImportError('too_many_redirects');
}

function isGifBuffer(b) {
    return Buffer.isBuffer(b) && b.length > 10 && (b.toString('latin1', 0, 6) === 'GIF87a' || b.toString('latin1', 0, 6) === 'GIF89a');
}

// Кандидаты на ссылку GIF внутри HTML страницы (Tenor/Giphy/и т. п.): прямые .gif — в начале списка
function extractGifCandidates(html, baseUrl) {
    const found = [];
    const add = (raw) => {
        if (!raw) return;
        try {
            const u = new URL(raw.replace(/&amp;/g, '&'), baseUrl);
            if (u.protocol === 'https:' && !found.includes(u.href)) found.push(u.href);
        } catch (e) { /* пропускаем */ }
    };
    const attr = (tag, name) => { const m = tag.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i')); return m ? (m[2] !== undefined ? m[2] : m[3]) : null; };
    for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
        const key = String(attr(m[0], 'property') || attr(m[0], 'name') || attr(m[0], 'itemprop') || '').toLowerCase();
        if (['og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image', 'twitter:image:src', 'contenturl'].includes(key)) add(attr(m[0], 'content'));
    }
    for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
        if (/image_src/i.test(attr(m[0], 'rel') || '')) add(attr(m[0], 'href'));
    }
    const isGifPath = (h) => { try { return /\.gif$/i.test(new URL(h).pathname); } catch (e) { return false; } };
    return [...found.filter(isGifPath), ...found.filter((h) => !isGifPath(h))].slice(0, 6);
}

async function downloadGifBuffer(rawUrl, opts = {}) {
    const first = await gifFetchFollow(rawUrl, opts);
    if (isGifBuffer(first.body)) return first.body;
    if (first.isHtml) {
        for (const cand of extractGifCandidates(first.body.toString('utf8'), first.finalUrl.href).slice(0, 3)) {
            try {
                const r = await gifFetchFollow(cand, opts);
                if (isGifBuffer(r.body)) return r.body;
            } catch (e) { /* пробуем следующего кандидата */ }
        }
    }
    throw gifImportError('not_gif');
}

const gifImportRate = new Map();
function gifImportRateLimited(ip) {
    const now = Date.now();
    let r = gifImportRate.get(ip);
    if (!r || now > r.resetAt) { r = { count: 0, resetAt: now + 60 * 1000 }; gifImportRate.set(ip, r); }
    r.count++;
    if (gifImportRate.size > 5000) { for (const [k, v] of gifImportRate) if (now > v.resetAt) gifImportRate.delete(k); }
    return r.count > GIF_IMPORT_RATE_PER_MIN;
}
function gifImportErrorText(code) {
    if (code === 'too_big') return 'GIF больше 8 МБ — выберите файл поменьше';
    if (code === 'not_gif') return 'По ссылке не найден GIF. Нужна прямая ссылка на .gif (или страница Tenor/Giphy).';
    if (code === 'timeout') return 'Сайт слишком долго отвечает';
    if (code === 'blocked') return 'Эта ссылка недоступна';
    if (code === 'bad_url') return 'Нужна ссылка вида https://…';
    if (code === 'too_many_redirects') return 'Слишком много перенаправлений';
    if (/^http_\d+$/.test(code)) return `Сайт ответил ошибкой ${code.slice(5)}`;
    return 'Не удалось скачать GIF по этой ссылке';
}

app.post('/api/gif-from-url', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (gifImportRateLimited(fwd || req.ip || 'unknown')) return res.status(429).json({ error: 'Слишком много запросов — подождите минуту' });
    const p = parseRemoteGifUrl(req.body && req.body.url);
    if (!p) return res.status(400).json({ error: gifImportErrorText('bad_url') });
    try {
        const buffer = await downloadGifBuffer(p.href);
        const result = await uploadBufferToCloudinary(buffer);
        res.json({ url: result.secure_url });
    } catch (err) {
        const code = (err && err.code) || '';
        const known = ['too_big', 'not_gif', 'timeout', 'blocked', 'bad_url', 'too_many_redirects'].includes(code) || /^http_\d+$/.test(code);
        if (!known) console.error('Ошибка добавления GIF по ссылке:', err && err.message);
        res.status(known ? 422 : 502).json({ error: known ? gifImportErrorText(code) : `Не удалось сохранить GIF: ${typeof cloudErrorText === 'function' ? cloudErrorText(err) : 'ошибка загрузки'}` });
    }
});
// ---------- /Добавление GIF по ссылке ----------

// ---------- Мои GIF (коллекция в аккаунте) ----------
// Пользователь загружает свои GIF через обычный /upload (Cloudinary), а список ссылок хранится в аккаунте,
// чтобы коллекция была одинаковой на всех его устройствах. Принимаем только наши ссылки Cloudinary на .gif.
const MAX_SAVED_GIFS = 100;
function sanitizeSavedGifs(raw) {
    const out = [];
    const seen = new Set();
    if (!Array.isArray(raw)) return out;
    for (const g of raw.slice(0, MAX_SAVED_GIFS)) {
        if (!g || typeof g.url !== 'string' || seen.has(g.url)) continue;
        if (!isTrustedUploadUrl(g.url) || !/\.gif(\?|$)/i.test(g.url)) continue;
        seen.add(g.url);
        out.push({
            id: String(g.id || '').replace(/[^\w-]/g, '').slice(0, 40) || `g${Date.now().toString(36)}${out.length}`,
            url: g.url,
            name: String(g.name || 'GIF').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60) || 'GIF',
            at: Number(g.at) || Date.now()
        });
    }
    return out;
}
function parseSavedGifs(text) {
    try { return sanitizeSavedGifs(JSON.parse(text || '[]')); } catch (e) { return []; }
}

app.get('/auth/gifs', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const decoded = token && verifyToken(token);
    if (!decoded) return res.status(401).json({ error: 'Не авторизован' });
    try {
        const result = await pool.query('SELECT saved_gifs FROM users WHERE id = $1', [decoded.uid]);
        const user = result.rows[0];
        if (!user) return res.status(404).json({ error: 'Аккаунт не найден' });
        res.json({ gifs: parseSavedGifs(user.saved_gifs) });
    } catch (err) {
        console.error('Ошибка чтения GIF:', err);
        res.status(500).json({ error: 'Не удалось получить GIF' });
    }
});

app.put('/auth/gifs', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const decoded = token && verifyToken(token);
    if (!decoded) return res.status(401).json({ error: 'Не авторизован' });
    // Не-массив не принимаем: иначе кривой запрос молча стёр бы всю коллекцию
    if (!req.body || !Array.isArray(req.body.gifs)) return res.status(400).json({ error: 'Ожидается список GIF' });
    const gifs = sanitizeSavedGifs(req.body.gifs);
    try {
        const result = await pool.query('UPDATE users SET saved_gifs = $1 WHERE id = $2 RETURNING id', [JSON.stringify(gifs), decoded.uid]);
        if (!result.rows[0]) return res.status(404).json({ error: 'Аккаунт не найден' });
        res.json({ gifs });
    } catch (err) {
        console.error('Ошибка сохранения GIF:', err);
        res.status(500).json({ error: 'Не удалось сохранить GIF' });
    }
});
// ---------- /Мои GIF ----------

// Продление сессии: клиент присылает свой токен (даже если срок 30 дней уже вышел, но не больше
// 90 дней с выдачи), сервер проверяет подпись, убеждается, что аккаунт существует, и выдаёт новый токен.
// Так вход «скользящий»: пока приложением пользуются, перезаходить не нужно.
const TOKEN_REFRESH_GRACE_SEC = 90 * 24 * 60 * 60;
app.post('/auth/refresh', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    let decoded = null;
    try {
        decoded = token ? jwt.verify(token, JWT_SECRET, { ignoreExpiration: true }) : null;
    } catch (e) { decoded = null; }
    if (!decoded || !decoded.uid) return res.status(401).json({ error: 'Не авторизован' });
    const ageSec = Math.floor(Date.now() / 1000) - (decoded.iat || 0);
    if (ageSec > TOKEN_REFRESH_GRACE_SEC) return res.status(401).json({ error: 'Сессия истекла' });
    try {
        const result = await pool.query(
            'SELECT id, username, avatar, theme_color, theme_text_mode, theme_bg_color, display_name, banner FROM users WHERE id = $1',
            [decoded.uid]
        );
        const user = result.rows[0];
        if (!user) return res.status(401).json({ error: 'Аккаунт не найден' });
        res.json({ token: signToken(user), username: user.username, avatar: user.avatar, ...profileFromUserRow(user), theme: themeFromUserRow(user) });
    } catch (err) {
        console.error('Ошибка продления сессии:', err);
        res.status(500).json({ error: 'Не удалось продлить сессию' });
    }
});

// Обновление ника/аватарки для владельца аккаунта (вызывается из настроек профиля).
// Требует валидный токен — иначе изменить чужой аккаунт нельзя.
app.put('/auth/profile', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const decoded = token && verifyToken(token);

    if (!decoded) {
        return res.status(401).json({ error: 'Не авторизован' });
    }

    const username = (req.body && req.body.username || '').trim();
    const avatar = (req.body && req.body.avatar || '').trim() || null;
    // displayName/banner меняем только если клиент их прислал (старые клиенты не затирают чужие данные).
    const body = req.body || {};
    const hasDisplayName = Object.prototype.hasOwnProperty.call(body, 'displayName');
    const hasBanner = Object.prototype.hasOwnProperty.call(body, 'banner');
    const displayName = hasDisplayName ? cleanDisplayName(body.displayName) : null;
    const banner = hasBanner ? cleanBannerUrl(body.banner) : null;

    const usernameError = validateUsername(username);
    if (usernameError) return res.status(400).json({ error: usernameError });

    try {
        if (username.toLowerCase() !== decoded.username.toLowerCase()) {
            const existing = await findUserByUsername(username);
            if (existing && existing.id !== decoded.uid) {
                return res.status(409).json({ error: 'Такой ник уже занят' });
            }
        }

        const result = await pool.query(
            `UPDATE users SET username = $1, avatar = COALESCE($2, avatar),
                display_name = CASE WHEN $4::boolean THEN $5::text ELSE display_name END,
                banner = CASE WHEN $6::boolean THEN $7::text ELSE banner END
             WHERE id = $3 RETURNING id, username, avatar, theme_color, theme_text_mode, theme_bg_color, display_name, banner`,
            [username, avatar, decoded.uid, hasDisplayName, displayName, hasBanner, banner]
        );
        const user = result.rows[0];
        if (!user) return res.status(404).json({ error: 'Аккаунт не найден' });

        // Ник мог измениться — перевыпускаем токен с актуальным username.
        res.json({ token: signToken(user), username: user.username, avatar: user.avatar, ...profileFromUserRow(user), theme: themeFromUserRow(user) });
    } catch (err) {
        console.error('Ошибка обновления профиля:', err);
        res.status(500).json({ error: 'Не удалось сохранить профиль' });
    }
});

// Кастомизация темы: цвет приложения + режим текста (чёрный/белый), привязаны к аккаунту,
// чтобы синхронизироваться между устройствами при входе под одним и тем же логином.
app.get('/auth/theme', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const decoded = token && verifyToken(token);
    if (!decoded) return res.status(401).json({ error: 'Не авторизован' });

    try {
        const result = await pool.query('SELECT theme_color, theme_text_mode, theme_bg_color FROM users WHERE id = $1', [decoded.uid]);
        const user = result.rows[0];
        if (!user) return res.status(404).json({ error: 'Аккаунт не найден' });
        res.json({ theme: themeFromUserRow(user) });
    } catch (err) {
        console.error('Ошибка получения темы:', err);
        res.status(500).json({ error: 'Не удалось загрузить тему' });
    }
});

app.put('/auth/theme', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const decoded = token && verifyToken(token);
    if (!decoded) return res.status(401).json({ error: 'Не авторизован' });

    const accent = (req.body && 'accent' in req.body) ? req.body.accent : undefined;
    const textMode = (req.body && 'textMode' in req.body) ? req.body.textMode : undefined;
    const bgColor = (req.body && 'bgColor' in req.body) ? req.body.bgColor : undefined;

    const accentError = accent !== undefined ? validateThemeColor(accent) : null;
    if (accentError) return res.status(400).json({ error: accentError });
    const textModeError = textMode !== undefined ? validateThemeTextMode(textMode) : null;
    if (textModeError) return res.status(400).json({ error: textModeError });
    const bgColorError = bgColor !== undefined ? validateThemeColor(bgColor) : null;
    if (bgColorError) return res.status(400).json({ error: bgColorError });

    try {
        const result = await pool.query(
            `UPDATE users SET
                theme_color = CASE WHEN $1::boolean THEN $2 ELSE theme_color END,
                theme_text_mode = CASE WHEN $3::boolean THEN $4 ELSE theme_text_mode END,
                theme_bg_color = CASE WHEN $5::boolean THEN $6 ELSE theme_bg_color END
             WHERE id = $7 RETURNING theme_color, theme_text_mode, theme_bg_color`,
            [accent !== undefined, accent || null, textMode !== undefined, textMode || null, bgColor !== undefined, bgColor || null, decoded.uid]
        );
        const user = result.rows[0];
        if (!user) return res.status(404).json({ error: 'Аккаунт не найден' });
        res.json({ theme: themeFromUserRow(user) });
    } catch (err) {
        console.error('Ошибка сохранения темы:', err);
        res.status(500).json({ error: 'Не удалось сохранить тему' });
    }
});

const rooms = {}; // Голосовые комнаты: { internalRoomId: { socketId: {...} } }

// ---------- Один аккаунт — одно голосовое подключение ----------
// Если человек заходит в голосовой канал с нового устройства/вкладки, прежнее подключение
// этого же аккаунта (в этом или любом другом канале) закрывается — «побеждает последнее».
const voiceSessionReset = new Map();   // socketId -> функция, сбрасывающая состояние сокета
const replacedVoicePeers = new Map();  // peerId отключённого, но недоступного клиента -> срок действия метки

function ejectOtherVoiceSessions(username, keepSocketId, newPeerId) {
    const key = String(username || '').trim().toLowerCase();
    if (!key) return;
    for (const room of Object.keys(rooms)) {
        for (const sId of Object.keys(rooms[room] || {})) {
            const u = rooms[room][sId];
            if (sId === keepSocketId || !u || String(u.username || '').trim().toLowerCase() !== key) continue;

            delete rooms[room][sId];
            const reset = voiceSessionReset.get(sId);
            if (reset) reset();
            const oldSock = io.sockets.sockets.get(sId);
            if (oldSock) {
                oldSock.leave(room);
                oldSock.emit('voice session taken', { room });
            } else if (u.peerId) {
                // Старый клиент сейчас без связи и не узнает о замене — не даём ему
                // автоматически вернуться в звонок после переподключения.
                replacedVoicePeers.set(u.peerId, Date.now() + 10 * 60 * 1000);
            }
            if (u.peerId && u.peerId !== newPeerId) io.to(room).emit('user disconnected', u.peerId);
            if (Object.keys(rooms[room]).length === 0) delete rooms[room];
            broadcastRoomUsers(room);
        }
    }
}
// Пользовательские серверы/комнаты кэшируются в памяти для быстрых проверок,
// но источник истины — Neon Postgres. Поэтому они переживают рестарты Render.
const customRooms = {}; // { code: { code, name, passwordHash, createdAt } }

function generateRoomCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) code += alphabet[crypto.randomInt(0, alphabet.length)];
    return code;
}

async function loadCustomRooms() {
    const result = await pool.query(
        `SELECT code, name, password_hash, avatar, owner_username, admin_usernames, created_at FROM custom_rooms ORDER BY created_at ASC`
    );
    for (const row of result.rows) {
        customRooms[row.code] = {
            code: row.code,
            name: row.name,
            passwordHash: row.password_hash,
            avatar: row.avatar || '',
            ownerUsername: row.owner_username || null,
            adminUsernames: row.admin_usernames || [],
            createdAt: Number(row.created_at)
        };
    }
    console.log(`Загружено пользовательских серверов из Neon: ${result.rows.length}`);
}

// ---------- Роли участников сервера: владелец / модератор ("повышенный") / обычный ----------
function isRoomOwner(room, username) {
    return !!(room && room.ownerUsername && username &&
        room.ownerUsername.toLowerCase() === username.toLowerCase());
}
function isRoomAdmin(room, username) {
    if (!room || !username || !Array.isArray(room.adminUsernames)) return false;
    const lower = username.toLowerCase();
    return room.adminUsernames.some(u => String(u).toLowerCase() === lower);
}
// Может выгонять/повышать: владелец сервера или тот, кого он (или другой модератор) повысил.
function canModerateRoom(room, username) {
    return isRoomOwner(room, username) || isRoomAdmin(room, username);
}

// Записывает человека в постоянный список участников сервера (при создании и при
// каждом входе по коду) — если он там уже есть, просто обновляет сохранённый аватар.
async function addRoomMember(code, username, avatar) {
    if (!code || !username) return;
    try {
        await pool.query(
            `INSERT INTO custom_room_members (code, username, avatar, joined_at)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (code, LOWER(username))
             DO UPDATE SET avatar = COALESCE(EXCLUDED.avatar, custom_room_members.avatar)`,
            [code, username, avatar || null, Date.now()]
        );
    } catch (err) {
        console.error('Ошибка сохранения участника сервера:', err);
    }
}

async function removeRoomMember(code, username) {
    if (!code || !username) return;
    try {
        await pool.query(
            `DELETE FROM custom_room_members WHERE code = $1 AND LOWER(username) = LOWER($2)`,
            [code, username]
        );
    } catch (err) {
        console.error('Ошибка удаления участника сервера:', err);
    }
}

async function isRoomBanned(code, username) {
    if (!code || !username) return false;
    const r = await pool.query(
        `SELECT 1 FROM custom_room_bans WHERE code = $1 AND LOWER(username) = LOWER($2)`,
        [code, username]
    );
    return r.rowCount > 0;
}

async function getRoomBans(code) {
    const r = await pool.query(
        `SELECT username, banned_by, banned_at FROM custom_room_bans WHERE code = $1 ORDER BY banned_at DESC`,
        [code]
    );
    return r.rows.map(x => ({ username: x.username, bannedBy: x.banned_by || null, bannedAt: Number(x.banned_at) }));
}

// Публичные поля сервера для списка иконок — хеш пароля и владелец (username)
// в общую рассылку никогда не уходят.
function publicCustomRoom(room) {
    return {
        code: room.code,
        name: room.name,
        avatar: room.avatar || '',
        hasPassword: !!room.passwordHash
    };
}

// То же самое, но персонально под конкретный сокет — с флагом "это ваш сервер",
// который решает, что показывать в окне сервера (редактирование или просмотр кода).
function customRoomInfoFor(room, socket) {
    const viewerUsername = socket && socket.data && socket.data.username;
    const isOwner = isRoomOwner(room, viewerUsername);
    const isAdmin = isRoomAdmin(room, viewerUsername);
    return { ...publicCustomRoom(room), isOwner, isAdmin, canModerate: isOwner || isAdmin };
}

// Проверка ника из БД (findUserByUsername) ловит только совпадение с ЗАРЕГИСТРИРОВАННЫМ
// (защищённым паролем) аккаунтом. Она НЕ ловит случай, когда два гостя (без пароля)
// подключаются одновременно с одинаковым/дефолтным ником ("Гость" и т.п.) — тогда оба
// реально получают socket.data.username = 'Гость' без каких-либо изменений, и в списке
// комнаты они выглядят абсолютно одинаково — со стороны кажется, будто кто-то "забрал"
// чужой ник, хотя на самом деле сервер просто никогда не сверял ники между уже
// подключёнными сокетами. Эта функция проверяет живую занятость ника среди ВСЕХ сейчас
// подключённых сокетов (не только в одной комнате — чат общий на все комнаты).
function isUsernameActiveElsewhere(username, excludeSocketId) {
    const lower = username.toLowerCase();
    for (const [id, s] of io.sockets.sockets) {
        if (id === excludeSocketId) continue;
        if (s.data && typeof s.data.username === 'string' && s.data.username.toLowerCase() === lower) {
            return true;
        }
    }
    return false;
}

// Подбирает свободный (не занятый ни в БД зарегистрированным аккаунтом, ни живым
// сокетом прямо сейчас) вариант ника на основе requested, добавляя случайный суффикс.
async function resolveFreeGuestUsername(requested, excludeSocketId) {
    let candidate = requested;
    for (let attempt = 0; attempt < 5; attempt++) {
        const owner = await findUserByUsername(candidate);
        const takenByAccount = !!(owner && owner.password_hash);
        const takenLive = isUsernameActiveElsewhere(candidate, excludeSocketId);
        if (!takenByAccount && !takenLive) {
            return { username: candidate, changed: candidate !== requested };
        }
        const suffix = String(Math.floor(1000 + Math.random() * 9000));
        candidate = `${requested}_${suffix}`.slice(0, USERNAME_MAX);
    }
    return { username: candidate, changed: true };
}

// ---------- Участники пользовательских серверов ----------
// ВАЖНО: на клиенте у пользовательского сервера комната называется `custom:КОД`
// (и голосовой канал, и чат — `chat:custom:КОД`). Раньше сервер искал `chat:КОД`
// без префикса, поэтому никто никогда не считался «в сети», а обновления списка
// участников (в том числе повышение до модератора) не доходили ни до кого.
function voiceRoomForCode(code) { return `custom:${code}`; }
function chatRoomForCode(code) { return `chat:custom:${code}`; }
// Кому модератор «забрал» микрофон: код сервера → множество имён (в нижнем регистре).
// Хранится в памяти процесса: после перезапуска сервера все доступы возвращаются.
const micRevocations = {};
function isMicRevoked(code, username) {
    const set = code && micRevocations[code];
    return !!(set && username && set.has(String(username).toLowerCase()));
}

function customCodeFromRoom(room) {
    const r = String(room || '');
    return r.startsWith('custom:') ? r.slice('custom:'.length).trim().toUpperCase() : null;
}

// «В сети» — у человека сейчас есть хотя бы одно живое подключение к приложению
// (не обязательно с открытым именно этим сервером).
async function getServerMembers(code) {
    const custom = customRooms[code];
    const chatRoomName = chatRoomForCode(code);

    const onlineUsernames = new Set();
    const onlineAvatars = new Map();
    const onlineProfiles = new Map(); // ник/баннер/игра тех, кто сейчас онлайн (в т.ч. гостей)
    for (const [, sock] of io.sockets.sockets) {
        const uname = sock.data && sock.data.username;
        if (!uname) continue;
        const lower = uname.toLowerCase();
        onlineUsernames.add(lower);
        if (!onlineAvatars.has(lower)) onlineAvatars.set(lower, (sock.data && sock.data.avatar) || '');
        if (!onlineProfiles.has(lower)) {
            onlineProfiles.set(lower, {
                displayName: sock.data.displayName || '',
                banner: sock.data.banner || '',
                activity: sock.data.activity || null
            });
        }
    }

    let rows = [];
    try {
        const result = await pool.query(
            `SELECT username, avatar FROM custom_room_members WHERE code = $1 ORDER BY joined_at ASC`,
            [code]
        );
        rows = result.rows;
    } catch (err) {
        console.error('Ошибка чтения участников сервера:', err);
    }

    const known = new Map(rows.map(r => [r.username.toLowerCase(), { username: r.username, avatar: r.avatar || '' }]));

    // Подстраховка для серверов/участников, созданных до появления этой таблицы —
    // если человек сейчас сидит в чате этого сервера, но в БД его почему-то нет,
    // дописываем его туда (не блокируя ответ) и сразу показываем в списке.
    for (const [, sock] of io.sockets.sockets) {
        if (!sock.rooms || !sock.rooms.has(chatRoomName)) continue;
        const uname = sock.data && sock.data.username;
        if (!uname) continue;
        const lower = uname.toLowerCase();
        if (!known.has(lower)) {
            known.set(lower, { username: uname, avatar: (sock.data && sock.data.avatar) || '' });
            addRoomMember(code, uname, sock.data && sock.data.avatar);
        }
    }
    if (custom && custom.ownerUsername && !known.has(custom.ownerUsername.toLowerCase())) {
        known.set(custom.ownerUsername.toLowerCase(), { username: custom.ownerUsername, avatar: '' });
        addRoomMember(code, custom.ownerUsername, null);
    }

    // Ник и баннер офлайн-участников берём из аккаунтов одним запросом.
    const accountProfiles = new Map();
    try {
        const names = [...known.keys()];
        if (names.length) {
            const pr = await pool.query(
                'SELECT LOWER(username) AS lower, display_name, banner FROM users WHERE LOWER(username) = ANY($1::text[])',
                [names]
            );
            pr.rows.forEach(r => accountProfiles.set(r.lower, { displayName: r.display_name || '', banner: r.banner || '' }));
        }
    } catch (err) {
        console.error('Ошибка чтения профилей участников:', err);
    }

    return [...known.entries()]
        .map(([lower, m]) => ({
            username: m.username,
            displayName: (accountProfiles.get(lower) || onlineProfiles.get(lower) || {}).displayName || '',
            banner: (accountProfiles.get(lower) || onlineProfiles.get(lower) || {}).banner || '',
            activity: (onlineProfiles.get(lower) || {}).activity || null,
            avatar: onlineAvatars.get(lower) || m.avatar || '',
            isOwner: isRoomOwner(custom, m.username),
            isAdmin: isRoomAdmin(custom, m.username),
            online: onlineUsernames.has(lower)
        }))
        .sort((a, b) => {
            if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
            if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
            if (a.online !== b.online) return a.online ? -1 : 1;
            return a.username.localeCompare(b.username, 'ru');
        });
}

// Рассылает актуальный список участников всем, у кого сейчас открыт чат этого
// сервера — вызывается при входе/выходе, кике, смене ролей и смене статуса «в сети».
async function broadcastServerMembers(code) {
    if (!code || !customRooms[code]) return;
    io.to(chatRoomForCode(code)).emit('server members list', { code, members: await getServerMembers(code) });
}

// То же, но не чаще раза в ~250 мс на сервер и только если этот сервер кто-то сейчас
// смотрит — иначе лишние запросы в БД. Нужно для частых событий (вход/выход людей).
const memberBroadcastTimers = new Map();
function scheduleBroadcastServerMembers(code, delay = 250) {
    if (!code || !customRooms[code]) return;
    if (!io.sockets.adapter.rooms.has(chatRoomForCode(code))) return; // никто не смотрит
    if (memberBroadcastTimers.has(code)) return;
    memberBroadcastTimers.set(code, setTimeout(() => {
        memberBroadcastTimers.delete(code);
        broadcastServerMembers(code).catch(err => console.error('Ошибка рассылки участников:', err));
    }, delay));
}

// Человек зашёл в сеть / вышел / сменил ник — обновляем списки на тех серверах,
// где он состоит и которые сейчас кто-то смотрит.
async function notifyPresenceChange(username) {
    if (!username) return;
    const viewed = Object.keys(customRooms).filter(code => io.sockets.adapter.rooms.has(chatRoomForCode(code)));
    if (viewed.length === 0) return;
    try {
        const result = await pool.query(
            `SELECT code FROM custom_room_members WHERE code = ANY($1) AND LOWER(username) = LOWER($2)`,
            [viewed, username]
        );
        const codes = new Set(result.rows.map(r => r.code));
        // Владелец мог не попасть в таблицу участников — проверяем и по владельцу
        for (const code of viewed) {
            if (isRoomOwner(customRooms[code], username)) codes.add(code);
        }
        codes.forEach(code => scheduleBroadcastServerMembers(code));
    } catch (err) {
        console.error('Ошибка обновления статуса «в сети»:', err);
    }
}

// Всем открытым подключениям человека (на любом сервере) сообщаем, что его роль изменилась.
function notifyRoleChange(code, username, isAdmin) {
    const custom = customRooms[code];
    if (!custom || !username) return;
    const lower = username.toLowerCase();
    for (const [, sock] of io.sockets.sockets) {
        const uname = sock.data && sock.data.username;
        if (!uname || uname.toLowerCase() !== lower) continue;
        sock.emit('server role changed', { code, name: custom.name, isAdmin: !!isAdmin });
    }
}

// Рассылка нового сообщения тем участникам сервера, у кого сейчас открыт ДРУГОЙ чат
// (или вообще ничего не открыто). Раньше сообщение уходило только сокетам из комнаты
// `chat:<комната>`, а сокет состоит ровно в одной такой комнате — той, что открыта.
// Поэтому у остальных участников не появлялся кружок непрочитанных и не играл звук.
// Членство берём из БД (а не из кэша), чтобы исключённый человек сразу переставал
// получать сообщения. Шёпот уходит только его адресатам.
async function notifyMembersOutsideChat(room, outgoing, whisperTo) {
    const code = customCodeFromRoom(room);
    const custom = code && customRooms[code];
    if (!custom) return; // уведомления есть только у серверов с кодом

    let members = new Set();
    try {
        const result = await pool.query(
            `SELECT username FROM custom_room_members WHERE code = $1`,
            [code]
        );
        members = new Set(result.rows.map(r => String(r.username).toLowerCase()));
    } catch (err) {
        console.error('Ошибка чтения участников для уведомлений:', err);
    }

    const whisperSet = whisperTo ? new Set(whisperTo.map(n => n.toLowerCase())) : null;
    const chatRoomName = `chat:${room}`;

    for (const [, sock] of io.sockets.sockets) {
        const uname = sock.data && sock.data.username;
        if (!uname) continue;
        if (sock.rooms && sock.rooms.has(chatRoomName)) continue; // уже получил обычной рассылкой
        const lower = uname.toLowerCase();
        if (!members.has(lower) && !isRoomOwner(custom, uname)) continue;
        if (whisperSet && !whisperSet.has(lower)) continue;
        sock.emit('chat message', outgoing);
    }
}

// Начало созвона (пустой голосовой канал стал занят первым участником) — сообщаем об этом
// ВСЕМ участникам сервера, у кого сейчас открыт другой чат или вообще ничего не открыто.
// Раньше рингтон срабатывал только у тех, кто смотрел именно этот канал (комната
// `chat:<канал>`, см. broadcastRoomUsers), и пропадал, если человек сидел в другом чате.
// Членство берём из БД, как и в notifyMembersOutsideChat: исключённый звонков не слышит.
async function notifyCallStarted(room, starterSocketId) {
    const code = customCodeFromRoom(room);
    const custom = code && customRooms[code];
    if (!custom) return;

    let members = new Set();
    try {
        const result = await pool.query(
            `SELECT username FROM custom_room_members WHERE code = $1`,
            [code]
        );
        members = new Set(result.rows.map(r => String(r.username).toLowerCase()));
    } catch (err) {
        console.error('Ошибка чтения участников для уведомления о звонке:', err);
    }

    const starter = io.sockets.sockets.get(starterSocketId);
    const starterName = (starter && starter.data && starter.data.username) || '';
    const starterLower = starterName.toLowerCase();

    for (const [, sock] of io.sockets.sockets) {
        if (sock.id === starterSocketId) continue;
        if (sock.rooms && sock.rooms.has(room)) continue; // уже в этом звонке
        const uname = sock.data && sock.data.username;
        if (!uname) continue;
        const lower = uname.toLowerCase();
        if (starterLower && lower === starterLower) continue; // другая вкладка самого звонящего
        if (!members.has(lower) && !isRoomOwner(custom, uname)) continue;
        sock.emit('call started', { room, username: starterName });
    }
}

io.on('connection', (socket) => {
    let currentUserRoom = null;
    let currentUserData = null;
    let currentChatRoom = null; // какой сервер сейчас открыт в чате у этого сокета
    const game = gameServer.attachSocket(io, socket, { rooms, getVoiceRoom: () => currentUserRoom });

    // Чат теперь свой для каждого сервера — история грузится только когда клиент
    // говорит, какую комнату он открыл (см. 'select chat room' ниже).
    // Комната, выбранная ДО 'register user' (после F5 клиент открывает последний сервер сразу,
    // а регистрация идёт позже — после старта PeerJS). Раньше ник на сокете был ещё пуст, проверка
    // членства молча отклоняла запрос, и чат оставался пустым, пока не переключишься на другой сервер.
    // Теперь запоминаем комнату и входим в неё сразу после регистрации.
    let pendingChatRoomSelect = null;
    async function handleSelectChatRoom({ room } = {}) {
        const cleanRoom = String(room || '').trim().slice(0, 80);
        if (!cleanRoom) return;
        if (!socket.data || !socket.data.username) { pendingChatRoomSelect = cleanRoom; return; }
        // Историю начинаем грузить сразу, параллельно с проверкой членства ниже (раньше —
        // строго после неё, и задержки двух запросов к БД складывались). Отдаём её клиенту
        // только после того, как проверка пройдена.
        const historyPromise = getRecentMessages(cleanRoom, 100, socket.data.username);
        historyPromise.catch(() => {});

        // Пользовательские серверы (custom:КОД): проверяем, что человек ДЕЙСТВИТЕЛЬНО
        // всё ещё состоит в сервере, прежде чем впускать его в комнату чата.
        // Раньше этой проверки не было — сокет подключали к любой запрошенной комнате
        // без вопросов. Из-за этого кик не был окончательным: у исключённого клиент
        // локально помнил, какой чат был открыт (selectedRoom), и при следующем же
        // переподключении сокета (сон ноутбука, обрыв сети, сворачивание приложения —
        // см. restoreSubscriptions() на клиенте) клиент сам заново отправлял
        // 'select chat room' для того же сервера. Сокет тихо возвращался в комнату
        // чата БЕЗ повторного ввода пароля, а getServerMembers(), увидев его снова
        // в этой комнате, сама дописывала его обратно в постоянный список участников
        // (см. "подстраховку" там же). Со стороны это выглядело так, будто кик
        // не срабатывает по-настоящему: человек "всё равно остаётся, просто
        // не показывается".
        const kickCheckCode = customCodeFromRoom(cleanRoom);
        if (kickCheckCode) {
            const custom = customRooms[kickCheckCode];
            if (!custom) return; // сервера больше не существует — впускать некуда
            const username = socket.data && socket.data.username;
            if (!isRoomOwner(custom, username)) {
                // isMember остаётся null, пока запрос к БД реально не ответил — это
                // отдельное состояние от "точно не состоит". Раньше по умолчанию было
                // false, и если pool.query ниже падал с ошибкой (например, БД/сеть на
                // секунду отвалились ровно в момент рестарта/деплоя сервера — самый
                // частый случай), человек считался "не членом" и получал настоящий
                // "kicked from server", хотя на самом деле его членство просто не
                // удалось проверить. Кикать можно только когда база ЯВНО подтвердила
                // отсутствие в списке участников, а не когда сама проверка не удалась.
                let isMember = null;
                if (username) {
                    try {
                        const memberCheck = await pool.query(
                            `SELECT 1 FROM custom_room_members WHERE code = $1 AND LOWER(username) = LOWER($2)`,
                            [kickCheckCode, username]
                        );
                        isMember = memberCheck.rowCount > 0;
                    } catch (err) {
                        console.error('Ошибка проверки членства в сервере (не кикаем, просто не пускаем в этот раз):', err);
                        // Проверка не удалась технически — не кикаем и не пускаем в чат
                        // сейчас, но и не выносим вердикт "не член". Клиент попробует
                        // снова при следующем 'select chat room' (например, после
                        // очередного реконнекта или повторного открытия сервера).
                        return;
                    }
                }
                if (isMember === false) {
                    // Не состоит в сервере (исключён или никогда не входил по коду
                    // и паролю через 'join custom room') — не пускаем в чат и просим
                    // клиента убрать сервер из своего списка, а не пытаться
                    // переподключаться к нему заново.
                    return socket.emit('kicked from server', { code: kickCheckCode, name: custom.name });
                }
                if (isMember === null) return; // username отсутствовал на сокете — тоже просто не пускаем, без кика
            }
        }

        const previousChatRoom = currentChatRoom;
        if (currentChatRoom) socket.leave(`chat:${currentChatRoom}`);
        currentChatRoom = cleanRoom;
        socket.join(`chat:${cleanRoom}`);

        try {
            const history = await historyPromise;
            socket.emit('chat history', { room: cleanRoom, messages: history });
        } catch (err) {
            console.error('Ошибка чтения истории чата:', err);
        }
        try {
            socket.emit('draw history', { room: cleanRoom, strokes: await getRoomDrawings(cleanRoom) });
        } catch (err) {
            console.error('Ошибка чтения рисунков чата:', err);
        }

        // Список участников сервера зависит от того, кто реально сейчас его открыл —
        // оповещаем и новую комнату (кто-то зашёл), и предыдущую (кто-то вышел/переключился
        // на другой сервер), чтобы у всех, кто держит открытой вкладку "Участники",
        // список обновился сам, без повторного клика по вкладке.
        scheduleBroadcastServerMembers(customCodeFromRoom(cleanRoom));
        if (previousChatRoom && previousChatRoom !== cleanRoom) scheduleBroadcastServerMembers(customCodeFromRoom(previousChatRoom));
    }
    socket.on('select chat room', handleSelectChatRoom);

    // ---------- Пользовательские серверы ----------
    // В общий список сервера больше не отдаются — только по конкретным кодам,
    // которые клиент уже знает (создал сам или когда-то вошёл по коду).
    // Список серверов пользователя. Для вошедших в аккаунт он хранится на сервере
    // (таблица участников сервера), поэтому одинаковый в браузере и в приложении.
    // Для гостей (без аккаунта) нет способа узнать «это тот же человек», поэтому у них
    // список остаётся локальным — по кодам, которые присылает сам клиент.
    // Список серверов для конкретного сокета. Для аккаунта — только то, что записано на сервере
    // (иначе сервер, из которого вышли на одном устройстве, «возвращался» бы с другого из его
    // локального списка). Для гостей — по кодам, которые прислал сам клиент.
    async function buildMyRoomsList(sock, codes) {
        const username = sock.data && sock.data.username;
        const verified = !!(sock.data && sock.data.verified && username);
        const wanted = new Set();
        if (verified) {
            try {
                const result = await pool.query(
                    `SELECT code FROM custom_room_members WHERE LOWER(username) = LOWER($1)`,
                    [username]
                );
                result.rows.forEach(r => wanted.add(r.code));
            } catch (err) {
                console.error('Ошибка чтения списка серверов пользователя:', err);
            }
            for (const code of Object.keys(customRooms)) {
                if (isRoomOwner(customRooms[code], username)) wanted.add(code);
            }
        } else if (Array.isArray(codes)) {
            codes.map(c => String(c || '').trim().toUpperCase()).filter(Boolean).slice(0, 200).forEach(c => wanted.add(c));
        }
        return [...wanted]
            .map(code => customRooms[code])
            .filter(Boolean)
            .map(room => publicCustomRoom(room));
    }

    socket.on('get my custom rooms', async ({ codes } = {}) => {
        socket.emit('custom rooms list', await buildMyRoomsList(socket, codes));
    });

    // Сервер добавлен/покинут/создан на одном устройстве — остальные устройства этого же
    // аккаунта (браузер, приложение, другие вкладки) сразу получают обновлённый список.
    async function syncRoomsToAccount() {
        const username = socket.data && socket.data.username;
        if (!(socket.data && socket.data.verified && username)) return;
        const key = username.toLowerCase();
        for (const other of io.sockets.sockets.values()) {
            if (other.id === socket.id) continue;
            const d = other.data;
            if (d && d.verified && String(d.username || '').toLowerCase() === key) {
                other.emit('custom rooms list', await buildMyRoomsList(other));
            }
        }
    }

    // «Покинуть сервер» — убираем себя из участников, чтобы сервер не вернулся
    // в список на другом устройстве. Владелец покинуть свой сервер не может (только удалить).
    socket.on('leave custom room', async ({ code } = {}) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const custom = customRooms[cleanCode];
        const username = socket.data && socket.data.username;
        if (!custom || !username || isRoomOwner(custom, username)) return;
        await removeRoomMember(cleanCode, username);

        // Раньше человек только вычёркивался из списка участников в БД, а его голосовая
        // запись и подписка на чат оставались — остальные продолжали видеть его в звонке.
        // Выкидываем из голоса и чата этого сервера все его подключения (все устройства).
        const voiceRoom = voiceRoomForCode(cleanCode);
        const chatRoomName = chatRoomForCode(cleanCode);
        const lowerName = String(username).toLowerCase();
        for (const [, sock] of io.sockets.sockets) {
            const uname = sock.data && sock.data.username;
            if (!uname || String(uname).toLowerCase() !== lowerName) continue;
            if (sock.rooms && sock.rooms.has(chatRoomName)) sock.leave(chatRoomName);
        }
        if (rooms[voiceRoom]) {
            for (const sId of Object.keys(rooms[voiceRoom])) {
                const u = rooms[voiceRoom][sId];
                if (!u || String(u.username || '').toLowerCase() !== lowerName) continue;
                delete rooms[voiceRoom][sId];
                const reset = voiceSessionReset.get(sId);
                if (reset) reset();
                const s2 = io.sockets.sockets.get(sId);
                if (s2) s2.leave(voiceRoom);
                if (u.peerId) io.to(voiceRoom).emit('user disconnected', u.peerId);
            }
            if (Object.keys(rooms[voiceRoom]).length === 0) delete rooms[voiceRoom];
            broadcastRoomUsers(voiceRoom);
        }

        scheduleBroadcastServerMembers(cleanCode);
        syncRoomsToAccount().catch(() => {});
    });

    socket.on('create custom room', async ({ name, password, avatar }) => {
        const cleanName = String(name || '').trim().slice(0, 40);
        const cleanPassword = String(password || '');
        const cleanAvatar = String(avatar || '').trim().slice(0, 2000) || null;
        if (cleanName.length < 2) {
            return socket.emit('custom room error', 'Название сервера должно содержать минимум 2 символа.');
        }
        if (cleanPassword.length > 64) {
            return socket.emit('custom room error', 'Пароль слишком длинный.');
        }

        // Создателя запоминаем по нику из проверенной сессии (register user), чтобы потом
        // отличать владельца от остальных — именно от этого зависит, что покажет окно сервера.
        const ownerUsername = (socket.data && socket.data.username) || null;

        try {
            const passwordHash = cleanPassword ? await bcrypt.hash(cleanPassword, 10) : null;
            let room = null;

            // Код генерируется заново при конфликте. Уникальность дополнительно
            // гарантирует PRIMARY KEY в Neon, поэтому два одновременных создания
            // не смогут записать один и тот же код.
            for (let attempt = 0; attempt < 10; attempt++) {
                const code = generateRoomCode();
                try {
                    const result = await pool.query(
                        `INSERT INTO custom_rooms (code, name, password_hash, avatar, owner_username, created_at)
                         VALUES ($1, $2, $3, $4, $5, $6)
                         RETURNING code, name, password_hash, avatar, owner_username, admin_usernames, created_at`,
                        [code, cleanName, passwordHash, cleanAvatar, ownerUsername, Date.now()]
                    );
                    const row = result.rows[0];
                    room = {
                        code: row.code,
                        name: row.name,
                        passwordHash: row.password_hash,
                        avatar: row.avatar || '',
                        ownerUsername: row.owner_username || null,
                        adminUsernames: row.admin_usernames || [],
                        createdAt: Number(row.created_at)
                    };
                    break;
                } catch (dbErr) {
                    if (dbErr.code !== '23505') throw dbErr;
                }
            }

            if (!room) throw new Error('Не удалось подобрать уникальный код сервера');
            customRooms[room.code] = room;
            if (ownerUsername) {
                await addRoomMember(room.code, ownerUsername, socket.data && socket.data.avatar);
            }
            // Только создателю — остальные о новом сервере ничего не узнают, пока
            // сами не войдут по коду.
            socket.emit('custom room created', customRoomInfoFor(room, socket));
            syncRoomsToAccount().catch(() => {});
        } catch (err) {
            console.error('Ошибка создания пользовательского сервера:', err);
            socket.emit('custom room error', 'Не удалось создать сервер.');
        }
    });

    socket.on('join custom room', async ({ code, password }) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const cleanPassword = String(password || '');
        const custom = customRooms[cleanCode];
        if (!custom) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');

        try {
            const isOwner = !!(custom.ownerUsername && socket.data && socket.data.username &&
                custom.ownerUsername.toLowerCase() === socket.data.username.toLowerCase());
            // Владельцу пароль на вход в свой же сервер спрашивать незачем.
            // Чёрный список: сюда не пускаем ни по паролю, ни по коду.
            if (!isOwner && socket.data && socket.data.username && await isRoomBanned(cleanCode, socket.data.username)) {
                return socket.emit('custom room error', 'Вы в чёрном списке этого сервера — войти нельзя.');
            }
            if (custom.passwordHash && !isOwner) {
                const ok = await bcrypt.compare(cleanPassword, custom.passwordHash);
                if (!ok) return socket.emit('custom room error', 'Неверный пароль.');
            }
            if (socket.data && socket.data.username) {
                await addRoomMember(cleanCode, socket.data.username, socket.data.avatar);
                scheduleBroadcastServerMembers(cleanCode);
            }
            socket.emit('custom room joined', customRoomInfoFor(custom, socket));
            syncRoomsToAccount().catch(() => {});
        } catch (err) {
            console.error('Ошибка входа в пользовательский сервер:', err);
            socket.emit('custom room error', 'Не удалось войти на сервер.');
        }
    });

    // Окно сервера: отдаём владельцу редактируемые поля, остальным — только код/имя/аватар.
    socket.on('get custom room info', ({ code }) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const custom = customRooms[cleanCode];
        if (!custom) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');
        socket.emit('custom room info', customRoomInfoFor(custom, socket));
    });

    // Изменение сервера доступно только владельцу — сверяем это по нику из проверенной сессии.
    socket.on('update custom room', async ({ code, name, password, avatar, removePassword }) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const custom = customRooms[cleanCode];
        if (!custom) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');

        const viewerUsername = socket.data && socket.data.username;
        const isOwner = !!(custom.ownerUsername && viewerUsername &&
            custom.ownerUsername.toLowerCase() === viewerUsername.toLowerCase());
        if (!isOwner) return socket.emit('custom room error', 'Изменять может только создатель сервера.');

        const cleanName = String(name || '').trim().slice(0, 40);
        const cleanPassword = String(password || '');
        const cleanAvatar = String(avatar || '').trim().slice(0, 2000) || null;
        if (cleanName.length < 2) {
            return socket.emit('custom room error', 'Название сервера должно содержать минимум 2 символа.');
        }
        if (cleanPassword.length > 64) {
            return socket.emit('custom room error', 'Пароль слишком длинный.');
        }

        try {
            let newPasswordHash = custom.passwordHash;
            if (removePassword) {
                newPasswordHash = null;
            } else if (cleanPassword) {
                newPasswordHash = await bcrypt.hash(cleanPassword, 10);
            }

            const result = await pool.query(
                `UPDATE custom_rooms SET name = $1, avatar = $2, password_hash = $3
                 WHERE code = $4
                 RETURNING code, name, password_hash, avatar, owner_username, admin_usernames, created_at`,
                [cleanName, cleanAvatar, newPasswordHash, cleanCode]
            );
            const row = result.rows[0];
            if (!row) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');

            const updated = {
                code: row.code,
                name: row.name,
                passwordHash: row.password_hash,
                avatar: row.avatar || '',
                ownerUsername: row.owner_username || null,
                adminUsernames: row.admin_usernames || [],
                createdAt: Number(row.created_at)
            };
            customRooms[updated.code] = updated;

            io.emit('custom room updated', publicCustomRoom(updated));
            socket.emit('custom room info', customRoomInfoFor(updated, socket));
        } catch (err) {
            console.error('Ошибка обновления пользовательского сервера:', err);
            socket.emit('custom room error', 'Не удалось сохранить изменения.');
        }
    });

    // Удаление сервера — доступно только владельцу. Удаляем из Neon и из памяти,
    // затем оповещаем всех — у кого сервер был в списке, тот его у себя уберёт
    // (см. клиентский обработчик 'custom room deleted').
    socket.on('delete custom room', async ({ code }) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const custom = customRooms[cleanCode];
        if (!custom) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');

        const viewerUsername = socket.data && socket.data.username;
        const isOwner = !!(custom.ownerUsername && viewerUsername &&
            custom.ownerUsername.toLowerCase() === viewerUsername.toLowerCase());
        if (!isOwner) return socket.emit('custom room error', 'Удалить сервер может только его создатель.');

        try {
            await pool.query(`DELETE FROM custom_rooms WHERE code = $1`, [cleanCode]);
            delete customRooms[cleanCode];
            io.emit('custom room deleted', { code: cleanCode });
        } catch (err) {
            console.error('Ошибка удаления пользовательского сервера:', err);
            socket.emit('custom room error', 'Не удалось удалить сервер.');
        }
    });

    // ---------- Участники сервера: список ВСЕХ, кто когда-либо входил (не только тех,
    // кто сейчас в голосовом канале или в чате), кик, повышение/понижение ----------
    // Источник списка — таблица custom_room_members (постоянная, переживает рестарты).
    // "Онлайн" считается тот, у кого сейчас открыт чат этого сервера (комната
    // `chat:${code}`, см. 'select chat room') — это просто пометка в UI, на сам факт
    // присутствия в списке участников она не влияет.
    // Список участников теперь виден всем, кто открыл сервер (не только создателю и
    // модераторам) — кнопки "Выгнать"/"Повысить" всё равно показываются только тем,
    // у кого есть на это права (это уже проверяется отдельно в соответствующих
    // обработчиках ниже и скрывается в интерфейсе клиента).
    socket.on('get server members', async ({ code } = {}) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const custom = customRooms[cleanCode];
        if (!custom) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');
        socket.emit('server members list', { code: cleanCode, members: await getServerMembers(cleanCode) });
    });

    // Убирает человека с сервера: выгоняет из чата и голоса на всех его устройствах и стирает
    // из списка участников (общая часть «Выгнать» и «В чёрный список»).
    async function removeUserFromServer(cleanCode, custom, targetUsername) {
        const chatRoomName = chatRoomForCode(cleanCode);
        const voiceRoom = voiceRoomForCode(cleanCode);
        let kickedAny = false;
        for (const [, sock] of io.sockets.sockets) {
            const uname = sock.data && sock.data.username;
            if (!uname || uname.toLowerCase() !== targetUsername.toLowerCase()) continue;
            kickedAny = true;

            if (sock.rooms && sock.rooms.has(chatRoomName)) sock.leave(chatRoomName);

            // Если тот же человек сидит и в голосовом канале этого сервера — выкидываем и оттуда.
            if (rooms[voiceRoom] && rooms[voiceRoom][sock.id]) {
                const peerId = rooms[voiceRoom][sock.id].peerId;
                delete rooms[voiceRoom][sock.id];
                sock.leave(voiceRoom);
                if (peerId) io.to(voiceRoom).emit('user disconnected', peerId);
                if (Object.keys(rooms[voiceRoom]).length === 0) {
                    delete rooms[voiceRoom];
                }
                broadcastRoomUsers(voiceRoom);
            }

            sock.emit('kicked from server', { code: cleanCode, name: custom.name });
        }

        // Убираем из постоянного списка участников независимо от того, был ли человек
        // онлайн в момент кика — иначе он остался бы висеть в списке до следующего входа.
        await removeRoomMember(cleanCode, targetUsername);
        await broadcastServerMembers(cleanCode);
    }

    // Кик: доступен владельцу (может выгнать любого, кроме себя) и модераторам
    // (могут выгонять только обычных участников — не владельца и не других модераторов).
    // Кик убирает человека и из постоянного списка участников — при желании он
    // сможет зайти обратно по коду сервера, и тогда появится в списке заново.
    socket.on('kick server member', async ({ code, username } = {}) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const targetUsername = String(username || '').trim();
        const custom = customRooms[cleanCode];
        if (!custom) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');
        if (!targetUsername) return;

        const actorUsername = socket.data && socket.data.username;
        if (!canModerateRoom(custom, actorUsername)) {
            return socket.emit('custom room error', 'Исключать участников может только создатель или модератор сервера.');
        }
        if (actorUsername && targetUsername.toLowerCase() === actorUsername.toLowerCase()) {
            return socket.emit('custom room error', 'Нельзя исключить самого себя.');
        }
        if (isRoomOwner(custom, targetUsername)) {
            return socket.emit('custom room error', 'Нельзя исключить создателя сервера.');
        }
        if (isRoomAdmin(custom, targetUsername) && !isRoomOwner(custom, actorUsername)) {
            return socket.emit('custom room error', 'Только создатель сервера может исключить модератора.');
        }

        await removeUserFromServer(cleanCode, custom, targetUsername);
    });

    // Те же правила, что у «Выгнать»: владелец может любого, кроме себя; модератор — только обычных участников.
    function moderationError(custom, actorUsername, targetUsername, action) {
        if (!canModerateRoom(custom, actorUsername)) {
            return `${action} участников может только создатель или модератор сервера.`;
        }
        if (actorUsername && targetUsername.toLowerCase() === actorUsername.toLowerCase()) {
            return 'Нельзя сделать это с самим собой.';
        }
        if (isRoomOwner(custom, targetUsername)) return 'Нельзя сделать это с создателем сервера.';
        if (isRoomAdmin(custom, targetUsername) && !isRoomOwner(custom, actorUsername)) {
            return 'Только создатель сервера может сделать это с модератором.';
        }
        return null;
    }

    // Чёрный список: человека выгоняют, и вернуться на сервер он уже не сможет, пока его не уберут из списка.
    socket.on('ban server member', async ({ code, username } = {}) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const targetUsername = String(username || '').trim();
        const custom = customRooms[cleanCode];
        if (!custom) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');
        if (!targetUsername) return;
        const actorUsername = socket.data && socket.data.username;
        const err = moderationError(custom, actorUsername, targetUsername, 'Добавлять в чёрный список');
        if (err) return socket.emit('custom room error', err);
        try {
            await pool.query(
                `INSERT INTO custom_room_bans (code, username, banned_by, banned_at)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (code, LOWER(username)) DO NOTHING`,
                [cleanCode, targetUsername, actorUsername || null, Date.now()]
            );
            await removeUserFromServer(cleanCode, custom, targetUsername);
            socket.emit('server bans list', { code: cleanCode, bans: await getRoomBans(cleanCode) });
        } catch (e) {
            console.error('Ошибка добавления в чёрный список:', e);
            socket.emit('custom room error', 'Не удалось добавить в чёрный список.');
        }
    });

    socket.on('unban server member', async ({ code, username } = {}) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const targetUsername = String(username || '').trim();
        const custom = customRooms[cleanCode];
        if (!custom) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');
        if (!targetUsername) return;
        if (!canModerateRoom(custom, socket.data && socket.data.username)) {
            return socket.emit('custom room error', 'Убирать из чёрного списка может только создатель или модератор сервера.');
        }
        try {
            await pool.query(
                `DELETE FROM custom_room_bans WHERE code = $1 AND LOWER(username) = LOWER($2)`,
                [cleanCode, targetUsername]
            );
            socket.emit('server bans list', { code: cleanCode, bans: await getRoomBans(cleanCode) });
        } catch (e) {
            console.error('Ошибка снятия из чёрного списка:', e);
            socket.emit('custom room error', 'Не удалось убрать из чёрного списка.');
        }
    });

    socket.on('get server bans', async ({ code } = {}) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const custom = customRooms[cleanCode];
        if (!custom || !canModerateRoom(custom, socket.data && socket.data.username)) return;
        try {
            socket.emit('server bans list', { code: cleanCode, bans: await getRoomBans(cleanCode) });
        } catch (e) { console.error('Ошибка чтения чёрного списка:', e); }
    });

    // Повышение до модератора — доступно владельцу и уже назначенным модераторам.
    // Понижение (снятие прав) — только владельцу, иначе модераторы могли бы разжаловать друг друга.
    socket.on('set server admin', async ({ code, username, makeAdmin } = {}) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const targetUsername = String(username || '').trim();
        const custom = customRooms[cleanCode];
        if (!custom) return socket.emit('custom room error', 'Сервер с таким кодом не найден.');
        if (!targetUsername) return;

        const actorUsername = socket.data && socket.data.username;
        const wantMakeAdmin = !!makeAdmin;

        if (isRoomOwner(custom, targetUsername)) {
            return socket.emit('custom room error', 'Создатель сервера уже обладает всеми правами.');
        }
        if (wantMakeAdmin && !canModerateRoom(custom, actorUsername)) {
            return socket.emit('custom room error', 'Повышать участников может только создатель или модератор сервера.');
        }
        if (!wantMakeAdmin && !isRoomOwner(custom, actorUsername)) {
            return socket.emit('custom room error', 'Снять права модератора может только создатель сервера.');
        }

        const current = Array.isArray(custom.adminUsernames) ? custom.adminUsernames.slice() : [];
        const lower = targetUsername.toLowerCase();
        const next = wantMakeAdmin
            ? (current.some(u => u.toLowerCase() === lower) ? current : [...current, targetUsername])
            : current.filter(u => u.toLowerCase() !== lower);

        custom.adminUsernames = next; // обновляем кэш сразу, не дожидаясь ответа БД

        pool.query(`UPDATE custom_rooms SET admin_usernames = $1 WHERE code = $2`, [next, cleanCode])
            .catch(err => console.error('Ошибка сохранения списка модераторов сервера:', err));

        await broadcastServerMembers(cleanCode);
        // Сам человек узнаёт о новой роли сразу, где бы он ни находился
        notifyRoleChange(cleanCode, targetUsername, wantMakeAdmin);
    });

    // Ник закреплён за зарегистрированным аккаунтом (пароль) только когда
    // валидным JWT-токеном подтверждено, что это действительно его владелец. Без токена
    // взять чужой занятый ник нельзя — сервер сам подставит свободный вариант с суффиксом.
    // Помимо занятых аккаунтов, также проверяем, не сидит ли прямо сейчас под этим же
    // ником другой гость (см. isUsernameActiveElsewhere) — иначе два человека без
    // аккаунта могут одновременно оказаться под одинаковым именем.
    // Забрать / вернуть участнику доступ к микрофону в голосовом канале сервера.
    // Могут создатель и модераторы (те же правила, что у «Выгнать»). Пока доступ забран, человек
    // не может включить микрофон, а остальные клиенты не воспроизводят его звук.
    socket.on('set mic access', ({ username, allowed } = {}) => {
        const targetUsername = String(username || '').trim();
        if (!targetUsername) return;
        const room = currentUserRoom;
        const code = customCodeFromRoom(room);
        const custom = code && customRooms[code];
        if (!custom) return socket.emit('custom room error', 'Управлять микрофоном можно только в голосовом канале сервера.');
        const actorUsername = socket.data && socket.data.username;
        const err = moderationError(custom, actorUsername, targetUsername, 'Управлять микрофоном у');
        if (err) return socket.emit('custom room error', err);

        const lower = targetUsername.toLowerCase();
        if (!micRevocations[code]) micRevocations[code] = new Set();
        if (allowed) micRevocations[code].delete(lower); else micRevocations[code].add(lower);

        const inRoom = rooms[room] || {};
        for (const sId of Object.keys(inRoom)) {
            const u = inRoom[sId];
            if (!u || String(u.username || '').toLowerCase() !== lower) continue;
            u.micRevoked = !allowed;
            if (!allowed) u.micMuted = true;
            io.to(sId).emit('mic access changed', { allowed: !!allowed, by: actorUsername || '' });
            if (u.peerId) {
                socket.to(room).emit('mute state', { peerId: u.peerId, micMuted: !!u.micMuted, deafened: !!u.deafened });
            }
        }
        broadcastRoomUsers(room);
        broadcastRoomUsersToWatchers(room);
    });

    socket.on('register user', async (userData, ack) => {
        const requested = ((userData && userData.username) || '').trim() || 'Гость';
        let username = requested;
        const avatar = (userData && userData.avatar) || '';
        const token = userData && userData.token;
        let verifiedUid = null;
        let verified = false; // ник подтверждён токеном аккаунта — можно доверять для синхронизации между устройствами

        try {
            if (token) {
                const decoded = verifyToken(token);
                if (decoded && decoded.username) {
                    username = decoded.username; // сервер — источник истины по нику владельца аккаунта
                    verified = true;
                    verifiedUid = decoded.uid;
                }
            } else {
                const resolved = await resolveFreeGuestUsername(requested, socket.id);
                username = resolved.username;
                if (resolved.changed) {
                    socket.emit('username protected', { requested, assignedUsername: username });
                }
            }
        } catch (err) {
            console.error('Ошибка проверки ника при регистрации сокета:', err);
        }

        // Ник и баннер: для аккаунта берём из БД (источник истины), для гостей — из того, что прислал клиент.
        let displayName = cleanDisplayName(userData && userData.displayName) || '';
        let banner = cleanBannerUrl(userData && userData.banner) || '';
        if (verifiedUid) {
            try {
                const pr = await pool.query('SELECT display_name, banner FROM users WHERE id = $1', [verifiedUid]);
                if (pr.rows[0]) { displayName = pr.rows[0].display_name || ''; banner = pr.rows[0].banner || ''; }
            } catch (err) { console.error('Ошибка чтения профиля при регистрации сокета:', err); }
        }
        const activity = cleanActivity(userData && userData.activity);

        socket.data = { username, avatar, displayName, banner, activity, peerId: userData && userData.peerId, verified };

        // Чат, который клиент попросил открыть до регистрации — открываем сейчас.
        if (pendingChatRoomSelect) {
            const queuedRoom = pendingChatRoomSelect;
            pendingChatRoomSelect = null;
            handleSelectChatRoom({ room: queuedRoom }).catch(err => console.error('Ошибка отложенного входа в чат:', err));
        }

        // Клиент при переподключении ждёт подтверждения, прежде чем заново входить в канал —
        // иначе 'join room' может обработаться раньше, чем сокет получит ник, и человек
        // появится у остальных как «Участник».
        if (typeof ack === 'function') ack();

        // Человек появился в сети — обновляем списки участников на его серверах
        notifyPresenceChange(username);
    });

    socket.on('update profile', async ({ username, avatar, token, displayName, banner, activity } = {}) => {
        if (!socket.data) return;

        if (displayName !== undefined) socket.data.displayName = cleanDisplayName(displayName) || '';
        if (banner !== undefined) socket.data.banner = cleanBannerUrl(banner) || '';
        if (activity !== undefined) socket.data.activity = cleanActivity(activity);

        const previousName = socket.data.username;

        if (typeof avatar === 'string' && avatar.trim()) {
            socket.data.avatar = avatar.trim();
        }

        if (typeof username === 'string' && username.trim()) {
            const requested = username.trim();
            let finalUsername = requested;

            try {
                if (token) {
                    const decoded = verifyToken(token);
                    if (decoded && decoded.username) {
                        finalUsername = decoded.username;
                    }
                } else if (requested.toLowerCase() !== socket.data.username.toLowerCase()) {
                    const owner = await findUserByUsername(requested);
                    const takenLive = isUsernameActiveElsewhere(requested, socket.id);
                    if ((owner && owner.password_hash) || takenLive) {
                        socket.emit('username protected', { requested, assignedUsername: socket.data.username });
                        finalUsername = socket.data.username; // оставляем прежний ник, чужой не отдаём
                    }
                }
            } catch (err) {
                console.error('Ошибка проверки ника при обновлении профиля:', err);
            }

            socket.data.username = finalUsername;
        }

        if (currentUserRoom && rooms[currentUserRoom] && rooms[currentUserRoom][socket.id]) {
            rooms[currentUserRoom][socket.id].username = socket.data.username;
            rooms[currentUserRoom][socket.id].avatar = socket.data.avatar;
            rooms[currentUserRoom][socket.id].displayName = socket.data.displayName || '';
            rooms[currentUserRoom][socket.id].banner = socket.data.banner || '';
            rooms[currentUserRoom][socket.id].activity = socket.data.activity || null;
            broadcastRoomUsers(currentUserRoom);
        }

        // Новый ник/аватар должен сразу отразиться в списках участников серверов
        notifyPresenceChange(socket.data.username);
        if (previousName && previousName !== socket.data.username) notifyPresenceChange(previousName);
    });

    // Игровая активность («Играет в …»): меняется часто, поэтому отдельное лёгкое событие.
    socket.on('update activity', ({ activity } = {}) => {
        if (!socket.data) return;
        socket.data.activity = cleanActivity(activity);
        if (currentUserRoom && rooms[currentUserRoom] && rooms[currentUserRoom][socket.id]) {
            rooms[currentUserRoom][socket.id].activity = socket.data.activity;
            broadcastRoomUsers(currentUserRoom);
        }
        // Список участников серверов («Играет в …» под ником) обновляем и у тех, кто не в звонке
        notifyPresenceChange(socket.data.username);
    });

    // Кто-то заходит в голосовой канал. Мьют/дефен передаём сразу тем же событием
    // (а не отдельным 'mute state' сразу следом) — раньше это было гонкой: сервер
    // сначала создавал запись с micMuted/deafened=false и рассылал её всем, и только
    // через мгновение прилетало отдельное 'mute state' с реальным значением. Из-за
    // этого при повторном заходе в канал (особенно если 'mute state' почему-то не
    // доходил или обрабатывался с задержкой) у остальных участников значок мьюта
    // мог не появиться вовсе. Теперь состояние приходит атомарно, одним событием.
    socket.on('join room', ({ room, peerId, micMuted, deafened, auto }) => {
        // Автоматический возврат в звонок после обрыва связи не должен отбирать звонок
        // у устройства, которое зашло за это время (оно теперь «последнее»).
        if (auto && peerId && (replacedVoicePeers.get(peerId) || 0) > Date.now()) {
            replacedVoicePeers.delete(peerId);
            socket.emit('voice session taken', { room });
            return;
        }
        ejectOtherVoiceSessions(socket.data && socket.data.username, socket.id, peerId);
        voiceSessionReset.set(socket.id, () => { currentUserRoom = null; currentUserData = null; });
        currentUserRoom = room;
        socket.join(room);

        // Это начало нового созвона? Проверяем ДО добавления себя в комнату.
        const callWasEmpty = !rooms[room] ||
            !Object.entries(rooms[room]).some(([sid, u]) => u && u.peerId && io.sockets.sockets.has(sid));

        if (!rooms[room]) {
            rooms[room] = {};
        }

        rooms[room][socket.id] = {
            username: socket.data?.username || 'Участник',
            avatar: socket.data?.avatar || '',
            displayName: socket.data?.displayName || '',
            banner: socket.data?.banner || '',
            activity: socket.data?.activity || null,
            peerId: peerId,
            sharing: false,
            micMuted: !!micMuted,
            deafened: !!deafened,
            micRevoked: false
        };

        currentUserData = rooms[room][socket.id];
        // Реальный peerId голосового подключения: он может отличаться от того, с которым
        // клиент вошёл в аккаунт. Выход/обрыв/relay-события должны использовать именно его.
        if (peerId && socket.data) socket.data.peerId = peerId;
        // Если модератор забрал у человека микрофон, то при повторном заходе он остаётся без доступа.
        const joinedCode = customCodeFromRoom(room);
        if (isMicRevoked(joinedCode, currentUserData.username)) {
            currentUserData.micRevoked = true;
            currentUserData.micMuted = true;
        }
        socket.emit('mic access changed', { allowed: !currentUserData.micRevoked, initial: true });

        // Оповещаем всех в комнате о новом участнике
        broadcastRoomUsers(room);
        if (callWasEmpty && peerId) notifyCallStarted(room, socket.id);
        socket.to(room).emit('user connected', {
            username: currentUserData.username,
            avatar: currentUserData.avatar,
            displayName: currentUserData.displayName || '',
            banner: currentUserData.banner || '',
            activity: currentUserData.activity || null,
            peerId: peerId
        });
        // Новичку — пороги гейта тех, кто уже в комнате: по ним у него считается кружок «говорит» у собеседников
        const gates = {};
        for (const sid of Object.keys(rooms[room])) {
            const e = rooms[room][sid];
            if (sid !== socket.id && e && e.peerId && typeof e.gateTh === 'number') gates[e.peerId] = e.gateTh;
        }
        if (Object.keys(gates).length) socket.emit('gate infos', gates);
    });

    // Порог гейта участника (дБ) или null, если гейта нет/рация. Сервер только запоминает и пересылает остальным.
    socket.on('gate info', ({ th } = {}) => {
        if (!currentUserRoom || !rooms[currentUserRoom] || !rooms[currentUserRoom][socket.id]) return;
        const v = (typeof th === 'number' && isFinite(th)) ? Math.max(-100, Math.min(0, th)) : null;
        rooms[currentUserRoom][socket.id].gateTh = v;
        if (socket.data && socket.data.peerId) {
            socket.to(currentUserRoom).emit('gate info', { peerId: socket.data.peerId, th: v });
        }
    });

    socket.on('get room users', (room) => {
        const users = getRoomUsers(room);
        socket.emit('room users', users, room, roomCallMeta(room, users));
    });

    socket.on('leave voice', () => {
        leaveCurrentRoom(socket);
        for (const room of Object.keys(rooms)) {
            const entry = rooms[room] && rooms[room][socket.id];
            if (!entry) continue;
            delete rooms[room][socket.id];
            socket.leave(room);
            if (entry.peerId) io.to(room).emit('user disconnected', entry.peerId);
            if (Object.keys(rooms[room]).length === 0) delete rooms[room];
            broadcastRoomUsers(room);
        }
        currentUserRoom = null;
        currentUserData = null;
    });

    // ---------- Совместное прослушивание плейлиста (только ретрансляция адресату) ----------
    // Сам сервер ничего не хранит и не проверяет содержимое — только пересылает
    // сообщение конкретному собеседнику внутри той же голосовой комнаты (по peerId),
    // так же как это уже делается для 'video state' / 'mute state'. Реальные данные
    // трека и синхронизация идут напрямую между клиентами через PeerJS DataConnection.
    socket.on('listen invite', ({ toPeerId } = {}) => {
        if (currentUserRoom && socket.data && socket.data.peerId && toPeerId) {
            socket.to(currentUserRoom).emit('listen invite', {
                fromPeerId: socket.data.peerId,
                fromUsername: socket.data.username || 'Участник',
                toPeerId
            });
        }
    });

    socket.on('listen invite response', ({ toPeerId, accepted } = {}) => {
        if (currentUserRoom && socket.data && socket.data.peerId && toPeerId) {
            socket.to(currentUserRoom).emit('listen invite response', {
                fromPeerId: socket.data.peerId,
                fromUsername: socket.data.username || 'Участник',
                toPeerId,
                accepted: !!accepted
            });
        }
    });

    socket.on('listen session end', ({ toPeerId } = {}) => {
        if (currentUserRoom && socket.data && socket.data.peerId && toPeerId) {
            socket.to(currentUserRoom).emit('listen session end', {
                fromPeerId: socket.data.peerId,
                toPeerId
            });
        }
    });

    socket.on('video state', ({ sharing }) => {
        if (currentUserRoom && rooms[currentUserRoom] && rooms[currentUserRoom][socket.id]) {
            rooms[currentUserRoom][socket.id].sharing = !!sharing;
            broadcastRoomUsersToWatchers(currentUserRoom);
        }
        if (currentUserRoom && socket.data && socket.data.peerId) {
            socket.to(currentUserRoom).emit('video state', {
                peerId: socket.data.peerId,
                sharing: !!sharing
            });
        }
    });

    // Кто-то включил/выключил мьют или дефен — сохраняем его статус в комнате
    // и рассылаем остальным участникам, чтобы у них обновился значок.
    socket.on('mute state', ({ micMuted, deafened }) => {
        if (currentUserRoom && rooms[currentUserRoom] && rooms[currentUserRoom][socket.id]) {
            const entry = rooms[currentUserRoom][socket.id];
            // Пока доступ к микрофону забран, включить его нельзя — остаётся «выключен».
            if (entry.micRevoked && !micMuted) {
                micMuted = true;
                socket.emit('mic access changed', { allowed: false, initial: true });
            }
            entry.micMuted = !!micMuted;
            entry.deafened = !!deafened;
            broadcastRoomUsersToWatchers(currentUserRoom);
        }
        if (currentUserRoom && socket.data && socket.data.peerId) {
            socket.to(currentUserRoom).emit('mute state', {
                peerId: socket.data.peerId,
                micMuted: !!micMuted,
                deafened: !!deafened
            });
        }
    });

    socket.on('disconnect', () => {
        voiceSessionReset.delete(socket.id);
        // Разрыв связи (сон ноутбука, недолгий обрыв интернета, фоновая вкладка на
        // телефоне) раньше выкидывал из звонка МГНОВЕННО — леталась запись из
        // комнаты и всем остальным сразу летело 'user disconnected', обрывая им
        // соединение с этим человеком, хотя через секунду-две клиент сам успешно
        // переподключался и заново заходил в канал. Со стороны это выглядело как
        // случайный кик "просто так". Теперь при обрыве даём паузу на переподключение
        // и убираем из комнаты только если за это время оно так и не произошло.
        if (currentUserRoom && rooms[currentUserRoom] && rooms[currentUserRoom][socket.id]) {
            const room = currentUserRoom;
            const sockId = socket.id;
            const peerId = (rooms[room][sockId] && rooms[room][sockId].peerId) || (socket.data && socket.data.peerId);
            broadcastRoomUsers(room); // человек пропадает из списка сразу, а не через 8 секунд
            setTimeout(() => {
                if (!rooms[room] || !rooms[room][sockId]) return; // уже убрано или комнаты нет
                // Успел переподключиться и зайти заново (новый сокет, тот же peerId) —
                // просто чистим старую запись, без 'user disconnected' по свежему звонку.
                const reconnected = peerId && Object.entries(rooms[room])
                    .some(([id, u]) => id !== sockId && u && u.peerId === peerId);
                delete rooms[room][sockId];
                if (!reconnected && peerId) {
                    io.to(room).emit('user disconnected', peerId);
                }
                if (Object.keys(rooms[room]).length === 0) delete rooms[room];
                broadcastRoomUsers(room);
            }, 8000);
        } else {
            leaveCurrentRoom(socket);
        }
        // К моменту 'disconnect' сокет уже вышел из всех комнат (socket.io чистит их
        // сам перед этим событием), поэтому getServerMembers внутри уже не посчитает
        // отключившегося как онлайн — рассылаем обновление тем, кто остался.
        if (currentChatRoom) scheduleBroadcastServerMembers(customCodeFromRoom(currentChatRoom));
        // Статус «в сети» у остальных на всех серверах, где состоит этот человек
        const goneName = socket.data && socket.data.username;
        if (goneName) notifyPresenceChange(goneName);
    });

    socket.on('chat message', async (payload) => {
        if (!socket.data) return;
        if (!currentChatRoom) return; // не в чате ни одной комнаты — отправлять некуда

        const text = typeof payload === 'string' ? payload : (payload && payload.text) || '';
        const rawImageUrl = (payload && payload.imageUrl) || null;
        let imageUrl = isTrustedUploadUrl(rawImageUrl) ? rawImageUrl : null;

        // Вложенный файл/архив: { url, name, size }
        let file = null;
        const rawFile = payload && typeof payload === 'object' ? payload.file : null;
        if (rawFile && isTrustedUploadUrl(rawFile.url)) {
            const size = Number(rawFile.size);
            file = {
                url: rawFile.url,
                name: sanitizeDisplayFileName(rawFile.name),
                size: Number.isFinite(size) && size >= 0 ? Math.round(size) : null
            };
        }

        // Несколько фото/файлов в одном сообщении. Первое фото и первый файл дублируем в
        // старые поля (image_url / file_*) — по ним строится превью в ответах и работают старые клиенты.
        let attachments = sanitizeAttachments(payload && typeof payload === 'object' ? payload.attachments : null);
        if (!attachments.length) {
            if (imageUrl) attachments.push({ kind: 'image', url: imageUrl, name: 'image', size: null });
            if (file) attachments.push({ kind: 'file', url: file.url, name: file.name, size: file.size });
        } else {
            const firstImage = attachments.find(a => a.kind === 'image');
            const firstFile = attachments.find(a => a.kind !== 'image');
            imageUrl = firstImage ? firstImage.url : null;
            file = firstFile ? { url: firstFile.url, name: firstFile.name, size: firstFile.size } : null;
        }

        // cid — id, который клиент придумал для мгновенного показа своего сообщения; возвращаем его как есть.
        const rawCid = payload && typeof payload === 'object' ? payload.cid : null;
        const cid = typeof rawCid === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(rawCid) ? rawCid : null;

        if (!text.trim() && !attachments.length) {
            // Раньше сообщение с отклонёнными вложениями молча пропадало: файл загружался, а в чате ничего не появлялось.
            const sentSomething = (payload && typeof payload === 'object') && ((Array.isArray(payload.attachments) && payload.attachments.length) || payload.imageUrl || payload.file);
            if (sentSomething) {
                console.warn('Вложение отклонено: ссылка не прошла проверку isTrustedUploadUrl (проверьте CLOUDINARY_CLOUD_NAME).');
                socket.emit('chat notice', 'Вложение не отправлено: сервер не принял ссылку на файл. Проверьте настройку Cloudinary (/api/upload-status).');
            }
            return;
        }

        // Команда запуска игры (/geo) — это не сообщение: в чат она не попадает
        if (game.handleChatCommand(text)) return;

        const username = socket.data.username || 'Участник';
        const avatar = socket.data.avatar || '';
        const createdAt = Date.now();
        const room = currentChatRoom;
        const cleanText = text.trim().slice(0, 4000); // потолок длины сообщения (совпадает с maxlength поля ввода)

        // Шёпот: "wh@ник" — сообщение получают только отмеченные (через wh@ник или @ник) и автор.
        // Проверяем ДО сохранения: если адресатов найти не удалось, ничего не отправляем —
        // иначе личный текст ушёл бы всей комнате как обычное сообщение.
        let whisperTo = null;
        if (/(^|[^\wа-яА-ЯёЁ@])wh@/iu.test(cleanText)) {
            const code = customCodeFromRoom(room);
            let members = [];
            if (code && customRooms[code]) {
                try { members = await getServerMembers(code); } catch (e) { members = []; }
            }
            const names = [...new Set(members.map(m => m && m.username).filter(Boolean))]
                .sort((a, b) => b.length - a.length)
                .map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
            const targets = new Map();
            let hasWhisperTag = false;
            if (names.length) {
                const re = new RegExp(`(^|[^\\wа-яА-ЯёЁ@])(wh)?@(${names.join('|')})(?![\\wа-яА-ЯёЁ])`, 'giu');
                let m;
                while ((m = re.exec(cleanText))) {
                    if (m[2]) hasWhisperTag = true;
                    const real = members.find(x => x.username.toLowerCase() === m[3].toLowerCase());
                    if (real) targets.set(real.username.toLowerCase(), real.username);
                    if (m.index === re.lastIndex) re.lastIndex++;
                }
            }
            if (!hasWhisperTag || !targets.size) {
                socket.emit('chat notice', code
                    ? 'Шёпот не отправлен: после wh@ укажите ник участника этого сервера.'
                    : 'Шёпот (wh@) работает только на серверах с кодом.');
                return;
            }
            targets.set(username.toLowerCase(), username); // автор тоже видит свой шёпот
            whisperTo = [...targets.values()];
        }

        try {
            // Ответ на сообщение: оно должно быть из этой же комнаты и не быть шёпотом
            // (иначе цитата раскрыла бы личный текст всей комнате).
            let replyTo = null;
            let reply = null;
            const wantedReply = payload && typeof payload === 'object' ? Number(payload.replyTo) : NaN;
            if (Number.isFinite(wantedReply) && wantedReply > 0) {
                await awaitPendingMessage(wantedReply);
                const rr = await pool.query(
                    `SELECT id, username, text, image_url, file_name, whisper_to, room FROM messages WHERE id = $1`,
                    [wantedReply]
                );
                const orig = rr.rows[0];
                if (orig && orig.room === room && !orig.whisper_to) {
                    replyTo = orig.id;
                    reply = {
                        id: orig.id,
                        deleted: false,
                        username: orig.username,
                        text: shortenForReply(orig.text),
                        has_image: !!orig.image_url,
                        file_name: orig.file_name || null
                    };
                } else if (orig && orig.whisper_to) {
                    socket.emit('chat notice', 'На шёпот нельзя ответить цитатой — отправлено без ответа.');
                }
            }

            // id берём из заранее зарезервированных — тогда рассылаем сразу, не дожидаясь БД.
            let id = await takeMessageId();
            const record = { username, avatar, text: cleanText, imageUrl, room, createdAt, whisperTo, replyTo, file, attachments };
            if (id == null) {
                // Запасной путь (не удалось зарезервировать id): по-старому, с ожиданием записи.
                id = await insertMessage(record);
                record.persisted = true;
                invalidateRecentMessagesCache(room);
            }

            const outgoing = {
                id,
                username,
                avatar,
                text: cleanText,
                image_url: imageUrl,
                file_url: file ? file.url : null,
                file_name: file ? file.name : null,
                file_size: file ? file.size : null,
                attachments: attachments.length ? attachments : null,
                cid,
                reply_to: replyTo,
                reply,
                reactions: {},
                room,
                created_at: createdAt,
                whisper_to: whisperTo
            };

            if (!whisperTo) {
                // Рассылаем только тем, у кого сейчас открыт этот же сервер в чате.
                io.to(`chat:${room}`).emit('chat message', outgoing);
            } else {
                const allowed = new Set(whisperTo.map(n => n.toLowerCase()));
                const socketIds = io.sockets.adapter.rooms.get(`chat:${room}`) || new Set();
                for (const sid of socketIds) {
                    const sock = io.sockets.sockets.get(sid);
                    const uname = sock && sock.data && sock.data.username;
                    if (uname && allowed.has(uname.toLowerCase())) sock.emit('chat message', outgoing);
                }
            }

            // Запись в БД — уже после рассылки. Если не вышло, сообщение убираем у всех и говорим автору.
            if (!record.persisted) {
                const write = insertMessage({ ...record, id })
                    .then(() => { invalidateRecentMessagesCache(room); })
                    .catch(err => {
                        console.error('Ошибка сохранения сообщения:', err);
                        io.to(`chat:${room}`).emit('delete message', { id, room });
                        socket.emit('chat notice', 'Не удалось сохранить сообщение — оно не отправлено.');
                    })
                    .finally(() => { pendingMessageWrites.delete(id); });
                pendingMessageWrites.set(id, write);
            }

            // Остальным участникам сервера (у кого открыт другой чат) — чтобы сработали
            // кружок непрочитанных и звук. Ошибка здесь не должна ломать отправку.
            notifyMembersOutsideChat(room, outgoing, whisperTo)
                .catch(err => console.error('Ошибка рассылки уведомлений:', err));
        } catch (err) {
            console.error('Ошибка сохранения сообщения:', err);
        }
    });

    // Реакция-эмодзи на сообщение: повторный клик тем же эмодзи снимает свою реакцию.
    // Реагировать можно только на сообщения того чата, который открыт у этого сокета,
    // и не на шёпоты (иначе рассылка обновления выдала бы, что шёпот существует).
    socket.on('toggle reaction', async (payload) => {
        if (!socket.data || !socket.data.username || !currentChatRoom) return;
        const id = payload && Number(payload.id);
        const emoji = normalizeEmoji(payload && payload.emoji);
        if (!id || !Number.isFinite(id) || !emoji) return;

        try {
            await awaitPendingMessage(id);
            const username = socket.data.username;

            // Проверка сообщения и снятие своей реакции — одним запросом (раньше — отдельными,
            // а каждый запрос к удалённой БД это лишняя задержка).
            const first = await pool.query(
                `WITH msg AS (SELECT room, whisper_to FROM messages WHERE id = $1),
                      del AS (
                        DELETE FROM chat_reactions
                        WHERE message_id = $1 AND emoji = $2 AND LOWER(username) = LOWER($3)
                          AND EXISTS (SELECT 1 FROM msg WHERE room = $4 AND whisper_to IS NULL)
                        RETURNING 1
                      )
                 SELECT (SELECT room FROM msg) AS room,
                        (SELECT whisper_to FROM msg) AS whisper_to,
                        (SELECT COUNT(*) FROM del)::int AS removed`,
                [id, emoji, username, currentChatRoom]
            );
            const row = first.rows[0];
            if (!row || row.room !== currentChatRoom || row.whisper_to) return;

            let limitHit = false;
            if (row.removed === 0) {
                // Новая реакция; лимит видов реакций проверяем прямо в INSERT.
                const ins = await pool.query(
                    `INSERT INTO chat_reactions (message_id, emoji, username, created_at)
                     SELECT $1::int, $2::text, $3::text, $4::bigint
                     WHERE EXISTS (SELECT 1 FROM chat_reactions WHERE message_id = $1 AND emoji = $2)
                        OR (SELECT COUNT(DISTINCT emoji) FROM chat_reactions WHERE message_id = $1) < $5::int
                     ON CONFLICT DO NOTHING
                     RETURNING 1`,
                    [id, emoji, username, Date.now(), MAX_REACTION_KINDS_PER_MESSAGE]
                );
                limitHit = ins.rowCount === 0;
            }

            invalidateRecentMessagesCache(row.room);
            const map = await getReactionsByMessageIds([id]);
            const reactions = map[id] || {};
            const mine = (reactions[emoji] || []).some(u => String(u).toLowerCase() === String(username).toLowerCase());
            if (limitHit && !mine) {
                socket.emit('chat notice', 'На одно сообщение можно поставить не больше 20 разных реакций.');
                // Клиент уже показал реакцию сразу — возвращаем ему настоящее состояние.
                return socket.emit('message reactions', { id, room: row.room, reactions });
            }
            io.to(`chat:${row.room}`).emit('message reactions', { id, room: row.room, reactions });
        } catch (err) {
            console.error('Ошибка реакции:', err);
        }
    });

    // Замер пинга до сервера: клиент шлёт событие с подтверждением и меряет время ответа.
    socket.on('net ping', (ack) => {
        if (typeof ack === 'function') ack();
    });

    // Удаление собственного сообщения из чата. Разрешено удалять только свои —
    // проверка владения (по нику) целиком на сервере, см. deleteOwnMessage().
    // ---------- Рисунки поверх чата: общие для всех в комнате ----------
    let drawStamps = [];
    socket.on('draw stroke', async (payload, ack) => {
        const reply = (v) => { if (typeof ack === 'function') ack(v); };
        if (!socket.data || !socket.data.username || !currentChatRoom) return reply({ ok: false });
        const now = Date.now();
        drawStamps = drawStamps.filter(t => now - t < 10000);
        if (drawStamps.length >= 60) return reply({ ok: false, error: 'rate' });
        drawStamps.push(now);
        const stroke = sanitizeStroke(payload && payload.stroke);
        if (!stroke) return reply({ ok: false });
        const room = currentChatRoom;
        const username = socket.data.username;
        try {
            const r = await pool.query(
                `INSERT INTO chat_drawings (room, username, stroke, created_at) VALUES ($1, $2, $3, $4) RETURNING id`,
                [room, username, JSON.stringify(stroke), now]
            );
            const id = r.rows[0].id;
            reply({ ok: true, id });
            socket.to(`chat:${room}`).emit('draw stroke', { room, id, username, stroke });
            // держим в комнате не больше DRAW_MAX_PER_ROOM штрихов — самые старые удаляем
            pool.query(
                `DELETE FROM chat_drawings WHERE room = $1 AND id <= COALESCE((SELECT id FROM chat_drawings WHERE room = $1 ORDER BY id DESC OFFSET $2 LIMIT 1), 0)`,
                [room, DRAW_MAX_PER_ROOM]
            ).catch(() => {});
        } catch (err) {
            console.error('Ошибка сохранения рисунка:', err);
            reply({ ok: false });
        }
    });
    // Удалить свой штрих (отмена) или все свои штрихи в комнате (очистить)
    socket.on('draw delete', async (payload) => {
        if (!socket.data || !socket.data.username || !currentChatRoom) return;
        const room = currentChatRoom;
        const username = socket.data.username;
        try {
            let r;
            if (payload && payload.all) {
                r = await pool.query(`DELETE FROM chat_drawings WHERE room = $1 AND LOWER(username) = LOWER($2) RETURNING id`, [room, username]);
            } else {
                const id = Number(payload && payload.id);
                if (!Number.isFinite(id)) return;
                r = await pool.query(`DELETE FROM chat_drawings WHERE id = $1 AND room = $2 AND LOWER(username) = LOWER($3) RETURNING id`, [id, room, username]);
            }
            const ids = r.rows.map(x => x.id);
            if (ids.length) io.to(`chat:${room}`).emit('draw delete', { room, ids });
        } catch (err) {
            console.error('Ошибка удаления рисунка:', err);
        }
    });

    socket.on('delete message', async (payload) => {
        if (!socket.data || !socket.data.username) return;
        const id = payload && Number(payload.id);
        if (!id || !Number.isFinite(id)) return;

        try {
            await awaitPendingMessage(id);
            const deleted = await deleteOwnMessage(id, socket.data.username);
            if (deleted && deleted.room) {
                invalidateRecentMessagesCache(deleted.room);
                // Рассылаем всем, у кого сейчас открыт этот чат — включая самого автора
                // (на случай, если сообщение открыто в нескольких вкладках/устройствах).
                io.to(`chat:${deleted.room}`).emit('delete message', { id, room: deleted.room });
            }
        } catch (err) {
            console.error('Ошибка удаления сообщения:', err);
        }
    });

    function leaveCurrentRoom(sock) {
        if (currentUserRoom && rooms[currentUserRoom]) {
            const leavingEntry = rooms[currentUserRoom][sock.id];
            const leavingPeerId = (leavingEntry && leavingEntry.peerId) || (sock.data && sock.data.peerId);
            delete rooms[currentUserRoom][sock.id];
            sock.leave(currentUserRoom);

            if (leavingPeerId) {
                io.to(currentUserRoom).emit('user disconnected', leavingPeerId);
            }

            if (Object.keys(rooms[currentUserRoom]).length === 0) {
                delete rooms[currentUserRoom];
            }
            // Шлём и когда канал опустел — наблюдатели должны увидеть пустой список.
            broadcastRoomUsers(currentUserRoom);
            currentUserRoom = null;
        }
    }
});

// Актуальный список участников голосового канала получают:
//  1) те, кто сейчас В канале (socket.io-комната `room`);
//  2) те, кто просто СМОТРИТ этот сервер (комната `chat:${room}`), но не в голосе.
// Раньше наблюдатели (открыт сервер, но нет в звонке) не получали ничего и видели
// список только на момент клика. Push от сервера — без опроса, нагрузки почти нет.
function broadcastRoomUsers(room) {
    const users = getRoomUsers(room);
    const meta = roomCallMeta(room, users);
    io.to(room).emit('room users', users, room, meta);
    io.to(`chat:${room}`).except(room).emit('room users', users, room, meta);
}

// Только наблюдателям (для мьюта/демки: участники канала получают свои события отдельно).
function broadcastRoomUsersToWatchers(room) {
    const users = getRoomUsers(room);
    io.to(`chat:${room}`).except(room).emit('room users', users, room, roomCallMeta(room, users));
}

// Время разговора — одно на весь канал: считается на сервере от момента, когда канал стал занят,
// поэтому у всех (и у тех, кто в звонке, и у тех, кто просто смотрит канал) показывает одно и то же.
// Как только в канале никого не остаётся — отсчёт сразу сбрасывается.
const callStarts = {};
function roomCallMeta(room, users) {
    const now = Date.now();
    if (Object.keys(users || {}).length) {
        if (!callStarts[room]) callStarts[room] = now;
    } else {
        delete callStarts[room];
    }
    return { callStart: callStarts[room] || 0, now };
}

function getRoomUsers(room) {
    if (!rooms[room]) return {};
    const usersMap = {};
    for (let sId in rooms[room]) {
        let u = rooms[room][sId];
        // Сокет оборвался и ждёт переподключения (пауза 8 с) — человека в звонке уже нет,
        // не показываем его остальным и не считаем участником.
        if (!io.sockets.sockets.has(sId)) continue;
        if (u.peerId) {
            usersMap[u.peerId] = {
                username: u.username,
                avatar: u.avatar,
                displayName: u.displayName || '',
                banner: u.banner || '',
                activity: u.activity || null,
                sharing: !!u.sharing,
                micMuted: !!u.micMuted,
                deafened: !!u.deafened,
                micRevoked: !!u.micRevoked
            };
        }
    }
    return usersMap;
}

const PORT = process.env.PORT || 3000;

initDb()
    .then(async () => {
        await loadCustomRooms();
        server.listen(PORT, () => {
            console.log(`Сервер запущен на порту ${PORT}`);
        });
    })
    .catch(err => {
        console.error('Не удалось инициализировать базу данных:', err.message);
        if (err.code === 'ERR_INVALID_URL') {
            console.error(
                'DATABASE_URL не распознаётся как корректный URL. Скопируйте свежую строку целиком ' +
                'из Neon (кнопка "Connect" -> иконка копирования), не набирайте и не редактируйте вручную — ' +
                'в пароле могут быть спецсимволы, которые нужно правильно экранировать.'
            );
        }
        process.exit(1);
    });
