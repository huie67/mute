const socket = io();
// ---------- Устройство вывода звука ----------
// Голоса идут через общий AudioContext, уведомления и плейлист — через <audio>. Выбранное
// устройство применяем и к контексту (setSinkId), и к каждому медиа-элементу перед play().
var OUTPUT_DEVICE_KEY = 'mute_output_device';
var outputDeviceId = '';
try { outputDeviceId = localStorage.getItem(OUTPUT_DEVICE_KEY) || ''; } catch (e) {}
function applySinkToContext(ctx) {
    if (ctx && typeof ctx.setSinkId === 'function') {
        try { ctx.setSinkId(outputDeviceId || '').catch(() => {}); } catch (e) {}
    }
}
function applySinkToElement(el) {
    if (el && typeof el.setSinkId === 'function' && (el.__muteSink || '') !== outputDeviceId) {
        el.__muteSink = outputDeviceId;
        try { el.setSinkId(outputDeviceId || '').catch(() => {}); } catch (e) {}
    }
}
(function () {
    const Base = window.AudioContext || window.webkitAudioContext;
    if (Base && !Base.__muteSink) {
        class MuteAudioContext extends Base {
            constructor(...a) { super(...a); if (outputDeviceId) applySinkToContext(this); }
        }
        MuteAudioContext.__muteSink = true;
        window.AudioContext = MuteAudioContext;
    }
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...a) {
        applySinkToElement(this);
        return origPlay.apply(this, a);
    };
})();


// Иконки кнопок «добавить GIF в коллекцию» (нужны и в чате, и в пикере)
const GIF_ICON_PLUS_SM = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 5v14M5 12h14"></path></svg>';
const GIF_ICON_CHECK = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"></path></svg>';
// Вход и регистрация вынесены в отдельную страницу login.html (login.js).
const appContainer = document.getElementById('app-container');

const roomButtons = document.querySelectorAll('.room-btn');
const connectRoomBtn = document.getElementById('connect-room-btn');
const addServerBtn = document.getElementById('add-server-btn');
const customServersList = document.getElementById('custom-servers-list');

// ---------- Локальный список "моих" серверов (создал/вошёл по коду) ----------
// Сервера больше не рассылаются всем подряд — сервер отдаёт данные только по
// конкретным кодам. Какие именно коды нужно запрашивать, хранится в этом браузере.
const MY_CUSTOM_SERVERS_KEY = 'myCustomServerCodes';
function loadMyServerCodes() {
    try {
        const raw = JSON.parse(localStorage.getItem(MY_CUSTOM_SERVERS_KEY) || '[]');
        return Array.isArray(raw) ? raw.filter(c => typeof c === 'string') : [];
    } catch (e) { return []; }
}
function saveMyServerCodes(codes) {
    try { localStorage.setItem(MY_CUSTOM_SERVERS_KEY, JSON.stringify(codes)); } catch (e) { /* ignore */ }
}
function addMyServerCode(code) {
    if (!code) return;
    const codes = loadMyServerCodes();
    if (!codes.includes(code)) {
        codes.push(code);
        saveMyServerCodes(codes);
    }
}
function removeMyServerCode(code) {
    saveMyServerCodes(loadMyServerCodes().filter(c => c !== code));
}

// Запрашиваем данные только по серверам, которые мы уже создавали/к которым уже
// подключались — остальные для нас просто не существуют в списке.
socket.emit('get my custom rooms', { codes: loadMyServerCodes() });
function requestMyServers() {
    socket.emit('get my custom rooms', { codes: loadMyServerCodes() });
}
const serverAddModal = document.getElementById('server-add-modal');
const serverCreatedModal = document.getElementById('server-created-modal');
const createServerName = document.getElementById('create-server-name');
const createServerPassword = document.getElementById('create-server-password');
const createServerError = document.getElementById('create-server-error');
const joinServerCode = document.getElementById('join-server-code');
const joinServerPassword = document.getElementById('join-server-password');
const joinServerError = document.getElementById('join-server-error');
const createdServerName = document.getElementById('created-server-name');
const createdServerCode = document.getElementById('created-server-code');
let lastCreatedServer = null;

// ---------- Аватарка создаваемого сервера (ссылка или файл) ----------
const createServerAvatarPreview = document.getElementById('create-server-avatar-preview');
const createServerAvatarUrl = document.getElementById('create-server-avatar-url');
const createServerAvatarFile = document.getElementById('create-server-avatar-file');
let pendingCreateServerAvatarFile = null;

createServerAvatarUrl?.addEventListener('input', () => {
    pendingCreateServerAvatarFile = null; // ссылку ввели последней — она и победит
    const url = createServerAvatarUrl.value.trim();
    createServerAvatarPreview.src = url;
});

createServerAvatarFile?.addEventListener('change', () => {
    const file = createServerAvatarFile.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
        uiAlert('Можно загружать только изображения');
        createServerAvatarFile.value = '';
        return;
    }
    if (file.size > 8 * 1024 * 1024) {
        uiAlert('Файл слишком большой (максимум 8 МБ)');
        createServerAvatarFile.value = '';
        return;
    }
    pendingCreateServerAvatarFile = file; // файл выбрали последним — он и победит
    const reader = new FileReader();
    reader.onload = () => { createServerAvatarPreview.src = reader.result; };
    reader.readAsDataURL(file);
});

async function resolveServerAvatarUpload(pendingFile, urlInputValue) {
    if (pendingFile) {
        const formData = new FormData();
        formData.append('image', pendingFile);
        const res = await fetch('/upload', { method: 'POST', body: formData });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Ошибка загрузки файла');
        return data.url;
    }
    return urlInputValue.trim();
}

// ---------- Окно сервера: просмотр (гость) / редактирование (владелец) ----------
const serverInfoModal = document.getElementById('server-info-modal');
const serverInfoTitle = document.getElementById('server-info-title');
const serverInfoOwnerView = document.getElementById('server-info-owner-view');
const serverInfoGuestView = document.getElementById('server-info-guest-view');
const serverInfoAvatarPreview = document.getElementById('server-info-avatar-preview');
const serverInfoAvatarUrl = document.getElementById('server-info-avatar-url');
const serverInfoAvatarFile = document.getElementById('server-info-avatar-file');
const serverInfoAvatarPreviewGuest = document.getElementById('server-info-avatar-preview-guest');
const serverInfoNameGuest = document.getElementById('server-info-name-guest');
const serverInfoName = document.getElementById('server-info-name');
const serverInfoPassword = document.getElementById('server-info-password');
const serverInfoRemovePasswordBtn = document.getElementById('server-info-remove-password');
const serverInfoCode = document.getElementById('server-info-code');
const serverInfoError = document.getElementById('server-info-error');
const serverInfoSaveBtn = document.getElementById('server-info-save');
const serverInfoDeleteBtn = document.getElementById('server-info-delete');
const serverInfoLeaveBtn = document.getElementById('server-info-leave');
const serverInfoTabs = document.getElementById('server-info-tabs');
const serverMembersListEl = document.getElementById('server-members-list');
const serverMembersEmpty = document.getElementById('server-members-empty');
const serverMembersError = document.getElementById('server-members-error');
let pendingServerInfoAvatarFile = null;
let currentServerInfo = null; // { code, name, avatar, isOwner, isAdmin, canModerate }
let currentServerInfoRemovePassword = false;

// ---------- Вкладки в окне сервера (Настройки / Участники) ----------
// Своя, отдельная от общих настроек (switchSettingsTab), область запроса —
// см. комментарий у settingsTabButtons.
const serverInfoTabButtons = document.querySelectorAll('#server-info-tabs .settings-tab');
const serverInfoTabPanels = document.querySelectorAll('#server-info-modal .settings-tab-panel');
const SERVER_TAB_TITLES = { general: 'Обзор', members: 'Участники', bans: 'Чёрный список' };
function switchServerInfoTab(tabName) {
    serverInfoTabButtons.forEach(btn => btn.classList.toggle('active', btn.dataset.serverTab === tabName));
    serverInfoTabPanels.forEach(panel => panel.classList.toggle('active', panel.dataset.serverTabPanel === tabName));
    const titleEl = document.getElementById('srv-section-title');
    if (titleEl) titleEl.textContent = SERVER_TAB_TITLES[tabName] || '';
    // Кнопка «Сохранить» нужна только владельцу и только на вкладке «Обзор»
    if (serverInfoSaveBtn) {
        serverInfoSaveBtn.style.display = (tabName === 'general' && currentServerInfo && currentServerInfo.isOwner) ? 'block' : 'none';
    }
}
serverInfoTabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
        switchServerInfoTab(btn.dataset.serverTab);
        if (btn.dataset.serverTab === 'members' && currentServerInfo) {
            showServerError(serverMembersError, '');
            socket.emit('get server members', { code: currentServerInfo.code });
        }
        if (btn.dataset.serverTab === 'bans') requestServerBans();
    });
});

// Подвал с «Сохранить» показываем только когда сама кнопка видна (владелец, вкладка «Обзор»)
const serverInfoFooter = document.querySelector('#server-info-modal .srv-footer');
if (serverInfoFooter && serverInfoSaveBtn) {
    const syncFooter = () => { serverInfoFooter.style.display = serverInfoSaveBtn.style.display === 'none' ? 'none' : ''; };
    new MutationObserver(syncFooter).observe(serverInfoSaveBtn, { attributes: true, attributeFilter: ['style'] });
    syncFooter();
}

// Права могут измениться (повысили/разжаловали): вкладка «Чёрный список» только для модераторов
function syncServerInfoNav() {
    const bansTab = document.getElementById('srv-bans-tab');
    const isMod = !!(currentServerInfo && (currentServerInfo.isOwner || currentServerInfo.isAdmin || currentServerInfo.canModerate));
    if (bansTab) bansTab.style.display = isMod ? '' : 'none';
    if (!isMod) {
        const active = document.querySelector('#server-info-tabs .settings-tab.active');
        if (active && active.dataset.serverTab === 'bans') switchServerInfoTab('general');
    }
}

// ---------- Рендер списка участников сервера (кик/повышение) ----------
let lastServerMembers = [];
const serverMembersSearch = document.getElementById('srv-members-search');
serverMembersSearch?.addEventListener('input', () => renderServerMembers(lastServerMembers));

function srvBtn(label, cls, onClick, title) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'srv-btn' + (cls ? ' ' + cls : '');
    b.textContent = label;
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
}

function renderServerMembers(members) {
    if (!serverMembersListEl) return;
    lastServerMembers = Array.isArray(members) ? members : [];
    serverMembersListEl.innerHTML = '';

    // Счётчики: бейдж у вкладки и строка «в сети N из M»
    const total = lastServerMembers.length;
    const online = lastServerMembers.filter(m => m.online).length;
    const countEl = document.getElementById('srv-members-count');
    if (countEl) countEl.textContent = total ? String(total) : '';
    const summaryEl = document.getElementById('srv-members-summary');
    if (summaryEl) summaryEl.textContent = total ? `в сети ${online} из ${total}` : '';
    syncServerInfoNav();

    const query = ((serverMembersSearch && serverMembersSearch.value) || '').trim().toLowerCase();
    // Порядок: создатель, модераторы, затем те, кто в сети, затем остальные; внутри — по алфавиту
    const rank = (m) => m.isOwner ? 0 : m.isAdmin ? 1 : m.online ? 2 : 3;
    const list = lastServerMembers
        .filter(m => !query || m.username.toLowerCase().includes(query))
        .sort((x, y) => rank(x) - rank(y) || x.username.localeCompare(y.username));

    if (list.length === 0) {
        if (serverMembersEmpty) {
            serverMembersEmpty.textContent = total ? 'Ничего не найдено' : 'Никого нет';
            serverMembersEmpty.style.display = 'block';
        }
        return;
    }
    if (serverMembersEmpty) serverMembersEmpty.style.display = 'none';

    const meLower = ((currentUser && currentUser.username) || '').toLowerCase();
    const iAmOwner = !!(currentServerInfo && currentServerInfo.isOwner);
    const iAmModerator = !!(currentServerInfo && (currentServerInfo.isOwner || currentServerInfo.isAdmin));

    list.forEach(m => {
        const isSelf = m.username.toLowerCase() === meLower;
        const row = document.createElement('div');
        row.className = 'srv-member';

        const av = document.createElement('div');
        av.className = 'srv-av';
        const img = document.createElement('img');
        img.src = m.avatar || `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(m.username)}`;
        img.alt = '';
        av.appendChild(img);
        const dot = document.createElement('span');
        dot.className = 'srv-dot' + (m.online ? ' online' : '');
        dot.title = m.online ? 'В сети' : 'Не в сети';
        av.appendChild(dot);
        row.appendChild(av);

        const info = document.createElement('div');
        info.className = 'srv-minfo';
        const nameEl = document.createElement('div');
        nameEl.className = 'srv-mname';
        const nameText = document.createElement('span');
        nameText.textContent = m.username + (isSelf ? ' (вы)' : '');
        nameEl.appendChild(nameText);
        if (m.isOwner || m.isAdmin) {
            const badge = document.createElement('span');
            badge.className = 'srv-badge' + (m.isOwner ? ' owner' : '');
            badge.textContent = m.isOwner ? 'Создатель' : 'Модератор';
            nameEl.appendChild(badge);
        }
        info.appendChild(nameEl);
        const sub = document.createElement('div');
        sub.className = 'srv-msub';
        sub.textContent = m.online ? 'в сети' : 'не в сети';
        info.appendChild(sub);
        row.appendChild(info);

        if (iAmModerator && !m.isOwner && !isSelf) {
            const actions = document.createElement('div');
            actions.className = 'srv-mactions';
            if (!m.isAdmin) {
                actions.appendChild(srvBtn('Повысить', '', () => {
                    socket.emit('set server admin', { code: currentServerInfo.code, username: m.username, makeAdmin: true });
                }, 'Сделать модератором'));
            } else if (iAmOwner) {
                actions.appendChild(srvBtn('Разжаловать', '', () => {
                    socket.emit('set server admin', { code: currentServerInfo.code, username: m.username, makeAdmin: false });
                }, 'Снять права модератора'));
            }
            // Модератор не может выгнать другого модератора — только владелец.
            if (iAmOwner || !m.isAdmin) {
                actions.appendChild(srvBtn('Выгнать', 'danger', async () => {
                    if (!(await uiConfirm({ title: 'Выгнать участника?', text: `«${m.username}» будет исключён с сервера. Он сможет зайти снова по коду или ссылке.`, confirmText: 'Выгнать', danger: true }))) return;
                    socket.emit('kick server member', { code: currentServerInfo.code, username: m.username });
                }));
                // «В ЧС»: выгнать и закрыть возможность вернуться на сервер.
                actions.appendChild(srvBtn('В ЧС', 'danger', async () => {
                    if (!(await uiConfirm({ title: 'Добавить в чёрный список?', text: `«${m.username}» будет исключён и не сможет зайти на сервер, пока вы не уберёте его из списка.`, confirmText: 'В чёрный список', danger: true }))) return;
                    socket.emit('ban server member', { code: currentServerInfo.code, username: m.username });
                }, 'Добавить в чёрный список: выгнать и не пускать обратно'));
            }
            row.appendChild(actions);
        }
        serverMembersListEl.appendChild(row);
    });
}

// ---------- Чёрный список сервера ----------
const serverBansSection = document.getElementById('server-bans-section');
const serverBansListEl = document.getElementById('server-bans-list');
const serverBansEmpty = document.getElementById('server-bans-empty');
let lastBansRequestAt = 0;

// Список запрашиваем только у владельца/модераторов (сервер всем остальным и не ответит).
function requestServerBans() {
    if (!currentServerInfo || !currentServerInfo.canModerate && !currentServerInfo.isOwner && !currentServerInfo.isAdmin) {
        if (serverBansSection) serverBansSection.style.display = 'none';
        return;
    }
    const now = Date.now();
    if (now - lastBansRequestAt < 2000) return;
    lastBansRequestAt = now;
    socket.emit('get server bans', { code: currentServerInfo.code });
}

function renderServerBans(bans) {
    if (!serverBansSection || !serverBansListEl) return;
    serverBansSection.style.display = 'block';
    serverBansListEl.innerHTML = '';
    if (serverBansEmpty) serverBansEmpty.style.display = bans.length ? 'none' : 'block';
    bans.forEach(b => {
        const row = document.createElement('div');
        row.className = 'srv-member';
        const info = document.createElement('div');
        info.className = 'srv-minfo';
        const nameEl = document.createElement('div');
        nameEl.className = 'srv-mname';
        const nameText = document.createElement('span');
        nameText.textContent = b.username;
        nameEl.appendChild(nameText);
        info.appendChild(nameEl);
        const sub = document.createElement('div');
        sub.className = 'srv-msub';
        const when = b.bannedAt ? new Date(b.bannedAt).toLocaleDateString() : '';
        sub.textContent = [b.bannedBy ? `добавил(а): ${b.bannedBy}` : '', when].filter(Boolean).join(' · ');
        info.appendChild(sub);
        row.appendChild(info);
        row.appendChild(srvBtn('Убрать из ЧС', '', () => {
            socket.emit('unban server member', { code: currentServerInfo.code, username: b.username });
        }));
        serverBansListEl.appendChild(row);
    });
}

socket.on('server bans list', ({ code, bans } = {}) => {
    if (!currentServerInfo || currentServerInfo.code !== code) return;
    renderServerBans(Array.isArray(bans) ? bans : []);
});

// Небольшое всплывающее уведомление внизу экрана
function showToast(text, ms = 4500) {
    // Единый вид всех уведомлений — см. ui-notify.js (та же карточка, что и у приглашения в игру)
    MuteUI.toast(text, ms);
}

// Баннер "переподключение" — в отличие от showToast() не исчезает сам по себе,
// висит ровно пока соединение реально не в порядке (см. socket 'disconnect'/'connect' ниже).
const connectionBanner = document.getElementById('connection-status-banner');
const connectionBannerText = document.getElementById('connection-status-text');
function setConnectionBanner(visible, text) {
    if (!connectionBanner) return;
    if (text && connectionBannerText) connectionBannerText.textContent = text;
    connectionBanner.classList.toggle('visible', !!visible);
}

// Режим низкой производительности: пользовательская настройка (хранится на устройстве)
// + фактическая видимость окна. Активен ТОЛЬКО когда оба условия верны — включена
// настройка И окно сейчас свёрнуто/скрыто (document.visibilityState === 'hidden').
// В Tauri сворачивание окна тоже даёт 'hidden' — это тот же WebView2, что и вкладка
// браузера, отдельного API дёргать не нужно.
// Прежний режим «низкой производительности» (по неактивному окну) удалён: теперь так называется
// «Лёгкий интерфейс» (LIGHT_UI_KEY ниже). Константа оставлена, чтобы старый код проверок не ломался.
const lowPerfModeEnabled = false;
try { localStorage.removeItem('mute_low_perf_mode'); } catch (e) { /* ignore */ }

// «Окно неактивно» — это не только visibilityState === 'hidden'. В WebView2 (Tauri)
// при сворачивании окна кнопкой в своей шапке visibilitychange приходит не всегда, из-за
// чего режим раньше просто не срабатывал. Поэтому считаем окно неактивным, если оно
// скрыто ИЛИ потеряло фокус (свернули, переключились в другое приложение) ИЛИ Tauri
// сообщил, что окно свёрнуто.
let windowHasFocus = (typeof document.hasFocus === 'function') ? document.hasFocus() : true;
let windowMinimized = false;

function windowIsInactive() {
    return document.visibilityState === 'hidden' || !windowHasFocus || windowMinimized;
}

function lowPerfActive() {
    return lowPerfModeEnabled && windowIsInactive();
}

// Только визуальный слой: ставит/убирает CSS-класс, который глушит анимации и
// переходы (см. правило .low-perf-active в index.html). Никак не влияет на
// WebRTC-звонок, микрофон, Voice Gate, сокет — они продолжают работать в фоне,
// иначе звонок бы "замолкал" при простом сворачивании окна, что не нужно.
// ---------- Лёгкий интерфейс ----------
// Постоянно (независимо от окна): без размытия, анимаций, переходов и теней.
// Раньше часть этого делал режим низкой производительности — теперь он отвечает только
// за «окно неактивно», а оформление вынесено сюда.
const LIGHT_UI_KEY = 'mute_light_ui';
let lightUiEnabled = false;
try { lightUiEnabled = localStorage.getItem(LIGHT_UI_KEY) === '1'; } catch (e) { /* ignore */ }
document.documentElement.classList.toggle('light-ui', lightUiEnabled);

// Ползунок «Размытие окна подтверждения», в процентах: 0 % — окно непрозрачное и без блюра, 25 % ≈ 16 px,
// 100 % = 64 px и максимум прозрачности. Меняет только само окно (стекло карточки), не фон за ним.
// Значение лежит в localStorage: игры (iframe) и ui-notify.js подхватывают его событием storage.
(function initConfirmBlurSlider() {
    const KEY = 'mute_confirm_blur_pct', DEF = 25, MAX = 100;
    const clamp = (n) => Math.max(0, Math.min(MAX, Math.round(Number.isFinite(n) ? n : DEF)));
    let v = DEF;
    try { const raw = localStorage.getItem(KEY); if (raw !== null && raw !== '') v = clamp(+raw); } catch (e) { /* ignore */ }
    const apply = (p) => {
        const st = document.documentElement.style;
        st.setProperty('--confirm-blur', (Math.round(p * 0.64 * 10) / 10) + 'px');
        st.setProperty('--confirm-mix', (p <= 0 ? 100 : Math.max(45, 100 - 2 * p)) + '%');
    };
    apply(v);
    const range = document.getElementById('confirm-blur-range');
    const label = document.getElementById('confirm-blur-value');
    const reset = document.getElementById('confirm-blur-reset-btn');
    const show = (n) => { if (range) range.value = String(n); if (label) label.textContent = String(n); };
    show(v);
    const set = (n, save) => {
        n = clamp(n); apply(n); show(n);
        if (save) { try { localStorage.setItem(KEY, String(n)); } catch (e) { /* ignore */ } }
    };
    if (range) range.addEventListener('input', () => set(+range.value, true));
    if (reset) reset.addEventListener('click', () => set(DEF, true));
})();

function applyLowPerfState() {
    document.documentElement.classList.toggle('low-perf-active', lowPerfActive());
    applyRemoteMeterRate();
    // освобождение памяти (объявлено ниже в файле; на самой первой загрузке его ещё нет)
    if (typeof window.__syncMemoryRelease === 'function') window.__syncMemoryRelease();
}

// Как часто метры ЧУЖИХ голосов (только свечение "говорит") шлют отчёты главному потоку:
//  - окно активно                              → как обычно, каждые 50 мс;
//  - окно неактивно, режим низкой произв. выкл → урезано до раза в секунду;
//  - окно неактивно, режим низкой произв. вкл  → метры полностью выключены.
// Звук собеседников и гейт собственного микрофона от этого не зависят.
function remoteMeterReportMs() {
    if (!windowIsInactive()) return 50;
    return lowPerfModeEnabled ? 0 : 1000;
}
function sendRemoteMeterRate(node) {
    if (node && node.__isWorklet && node.port) {
        try { node.port.postMessage({ reportMs: remoteMeterReportMs() }); } catch (e) { /* ignore */ }
    }
}
function applyRemoteMeterRate() {
    // Вызывается и на загрузке, до объявления remoteAnalysers (let) — поэтому try.
    try {
        for (const id in remoteAnalysers) sendRemoteMeterRate(remoteAnalysers[id]);
    } catch (e) { /* ещё не инициализировано */ }
}

document.addEventListener('visibilitychange', applyLowPerfState);
window.addEventListener('blur', () => { windowHasFocus = false; applyLowPerfState(); });
window.addEventListener('focus', () => { windowHasFocus = true; windowMinimized = false; applyLowPerfState(); });
applyLowPerfState();

// Настройка «показывать всех участников сервера» (Кастомизация → Список участников), хранится на устройстве.
const SHOW_OFFCALL_KEY = 'mute_show_offcall_members';
let showOffCallMembers = false;
try { showOffCallMembers = localStorage.getItem(SHOW_OFFCALL_KEY) === '1'; } catch (e) { /* ignore */ }
let lastRenderedVoiceUsers = {};

// Кэш участников серверов для автодополнения @упоминаний в чате — обновляется
// при каждом приходе списка участников, независимо от того, открыта ли вкладка
// "Участники" в окне сервера (см. mentionMembersCache ниже).
socket.on('server members list', ({ code, members } = {}) => {
    if (code) mentionMembersCache[code] = members || [];

    // Обновился список участников (кто-то зашёл/вышел в сеть) — перерисовываем боковой список.
    if ((showOffCallMembers || isCallDetached()) && code && code === customCodeFromRoomName(sidebarRoom())) {
        updateVoiceUsersList(lastRenderedVoiceUsers);
    }

    if (!currentServerInfo || currentServerInfo.code !== code) return;
    // Свои права берём из свежего списка — так, если нас повысили/разжаловали,
    // кнопки управления появляются или пропадают сразу, без переоткрытия окна.
    const meLower = ((currentUser && currentUser.username) || '').toLowerCase();
    const me = (members || []).find(m => m.username.toLowerCase() === meLower);
    if (me) {
        currentServerInfo.isOwner = !!me.isOwner;
        currentServerInfo.isAdmin = !!me.isAdmin;
        currentServerInfo.canModerate = !!(me.isOwner || me.isAdmin);
    }
    renderServerMembers(members || []);
    requestServerBans();
});

// Нам выдали или сняли права модератора — узнаём сразу, на каком бы сервере ни находились.
socket.on('server role changed', ({ code, name, isAdmin } = {}) => {
    if (!code) return;
    showToast(isAdmin
        ? `Вас назначили модератором сервера «${name || code}»`
        : `С вас сняли права модератора сервера «${name || code}»`);
    if (currentServerInfo && currentServerInfo.code === code) {
        currentServerInfo.isAdmin = !!isAdmin;
        currentServerInfo.canModerate = !!(currentServerInfo.isOwner || isAdmin);
        socket.emit('get server members', { code });
    }
});

// Пришло, когда нас выгнал создатель или модератор сервера — ИЛИ когда сервер
// отказался пустить в чат при переподключении, потому что нас там больше нет
// (см. проверку членства в 'select chat room' на сервере).
socket.on('kicked from server', ({ code, name } = {}) => {
    if (!code) return;
    const roomName = `custom:${code}`;
    const btn = customServersList.querySelector(`[data-room="${roomName}"]`);
    if (btn) btn.remove();
    removeMyServerCode(code);
    if (currentServerInfo && currentServerInfo.code === code) {
        closeModal(serverInfoModal);
    }

    // ВАЖНО: если этот сервер был сейчас открыт (в чате и/или в голосовом канале),
    // сбрасываем это состояние локально. Раньше selectedRoom/currentUser.room
    // просто оставались указывать на удалённый сервер — при следующем
    // переподключении сокета клиент сам заново запрашивал 'select chat room'
    // для того же roomName, из-за чего кик "не держался" (см. серверную часть).
    if (selectedRoom === roomName) {
        selectedRoom = null;
        saveLastRoom(null);
        setChatEnabled(false);
        roomTitle.innerText = 'Выберите канал';
        connectRoomBtn.style.display = 'none';
        document.querySelectorAll('.custom-room-btn').forEach(b => b.classList.remove('active'));
    }
    if (currentUser.room === roomName) {
        socket.emit('leave voice');
        currentUser.room = null;
        cleanupCalls();
        connectedUsers = {};
        updateVoiceUsersList();
        renderCallHeader();
        renderPreviewUsers(); // сбрасывает заголовок "Ваш звонок" обратно, если он был показан
        setConnectRoomButtonState(false);
        screenBtn.disabled = true;
        screenBtn.title = 'Сначала подключитесь к голосовому каналу';
    }

    uiAlert(`Вас исключили с сервера «${name || code}».`);
});

serverInfoAvatarUrl?.addEventListener('input', () => {
    pendingServerInfoAvatarFile = null;
    const url = serverInfoAvatarUrl.value.trim();
    serverInfoAvatarPreview.src = url;
});

serverInfoAvatarFile?.addEventListener('change', () => {
    const file = serverInfoAvatarFile.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
        uiAlert('Можно загружать только изображения');
        serverInfoAvatarFile.value = '';
        return;
    }
    if (file.size > 8 * 1024 * 1024) {
        uiAlert('Файл слишком большой (максимум 8 МБ)');
        serverInfoAvatarFile.value = '';
        return;
    }
    pendingServerInfoAvatarFile = file;
    const reader = new FileReader();
    reader.onload = () => { serverInfoAvatarPreview.src = reader.result; };
    reader.readAsDataURL(file);
});

const muteBtn = document.getElementById('mute-btn');
const deafenBtn = document.getElementById('deafen-btn');

const playlistWidget = document.getElementById('playlist-widget');
const playlistWidgetInfo = document.getElementById('playlist-widget-info');
const playlistTrackNameEl = document.getElementById('playlist-track-name');
const playlistTrackSubEl = document.getElementById('playlist-track-sub');
const playlistPrevBtn = document.getElementById('playlist-prev-btn');
const playlistPlayPauseBtn = document.getElementById('playlist-playpause-btn');
const playlistNextBtn = document.getElementById('playlist-next-btn');
const playlistFileInput = document.getElementById('playlist-file-input');
const playlistFolderSelect = document.getElementById('playlist-folder-select');
const playlistFolderNewBtn = document.getElementById('playlist-folder-new-btn');
const playlistFolderDeleteBtn = document.getElementById('playlist-folder-delete-btn');
const playlistSettingsList = document.getElementById('playlist-settings-list');
const playlistEmptyHint = document.getElementById('playlist-empty-hint');
const playlistShuffleCheck = document.getElementById('playlist-shuffle-check');
const listenSessionBar = document.getElementById('listen-session-bar');
const listenSessionBarText = document.getElementById('listen-session-bar-text');
const listenSessionBarStop = document.getElementById('listen-session-bar-stop');
const listenSessionTrackName = document.getElementById('listen-session-track-name');
const listenSessionSeekRow = document.getElementById('listen-session-seek-row');
const listenSessionSeek = document.getElementById('listen-session-seek');
const listenSessionTimeCurrent = document.getElementById('listen-session-time-current');
const listenSessionTimeDuration = document.getElementById('listen-session-time-duration');
const listenSessionVolumeRow = document.getElementById('listen-session-volume-row');
const listenSessionVolume = document.getElementById('listen-session-volume');
const playlistSeekRow = document.getElementById('playlist-seek-row');
const playlistSeek = document.getElementById('playlist-seek');
const playlistTimeCurrent = document.getElementById('playlist-time-current');
const playlistTimeDuration = document.getElementById('playlist-time-duration');
const playlistVolumeBtn = document.getElementById('playlist-volume-btn');

// Обновляет видимую заливку кастомного таймлайна (Chrome/Edge рисуют её через CSS-переменную --fill,
// у Firefox заливка идёт нативно через ::-moz-range-progress)
function updateSeekFill(input) {
    const min = parseFloat(input.min) || 0;
    const max = parseFloat(input.max) || 100;
    const val = parseFloat(input.value) || 0;
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--fill', pct + '%');
}
[listenSessionSeek, playlistSeek].forEach(el => {
    if (el) el.addEventListener('input', () => updateSeekFill(el));
});

// Форматирует секунды в "м:сс" для меток времени плейлиста
function formatPlaylistTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
}
const settingsBtn = document.getElementById('settings-btn');
const settingsModal = document.getElementById('settings-modal');
const logoutConfirmModal = document.getElementById('logout-confirm-modal');
const logoutCancelBtn = document.getElementById('logout-cancel-btn');
const logoutConfirmBtn = document.getElementById('logout-confirm-btn');
const closeSettings = document.getElementById('close-settings');
const micSelect = document.getElementById('mic-select');
const micMeter = document.getElementById('mic-meter');
const micMonitorCheck = document.getElementById('mic-monitor-check');
const thresholdSlider = document.getElementById('threshold-slider');
const thresholdValueDisplay = document.getElementById('threshold-value');
const thresholdIndicator = document.getElementById('threshold-indicator');

const gateEnabledCheck = document.getElementById('gate-enabled-check');
const gateHangoverSlider = document.getElementById('gate-hangover-slider');
const gateHangoverValueDisplay = document.getElementById('gate-hangover-value');
const noiseCheck = document.getElementById('noise-suppression-check');
const echoCheck = document.getElementById('echo-cancellation-check');
const agcCheck = document.getElementById('agc-check');
const screenQualitySelect = document.getElementById('screen-quality-select');
const videoCodecSelect = document.getElementById('video-codec-select');
const cameraQualitySelect = document.getElementById('camera-quality-select');
const micVolumeSlider = document.getElementById('mic-volume-slider');
const micVolumeValueDisplay = document.getElementById('mic-volume-value');

const messageSoundVolumeSlider = document.getElementById('message-sound-volume-slider');
const messageSoundVolumeValueDisplay = document.getElementById('message-sound-volume-value');
const messageSoundCurrentLabel = document.getElementById('message-sound-current-label');
const messageSoundTestBtn = document.getElementById('message-sound-test-btn');
const messageSoundFileInput = document.getElementById('message-sound-file-input');
const messageSoundResetBtn = document.getElementById('message-sound-reset-btn');
const joinSoundVolumeSlider = document.getElementById('join-sound-volume-slider');
const joinSoundVolumeValueDisplay = document.getElementById('join-sound-volume-value');
const joinSoundCurrentLabel = document.getElementById('join-sound-current-label');
const joinSoundTestBtn = document.getElementById('join-sound-test-btn');
const joinSoundFileInput = document.getElementById('join-sound-file-input');
const joinSoundResetBtn = document.getElementById('join-sound-reset-btn');
const leaveSoundVolumeSlider = document.getElementById('leave-sound-volume-slider');
const leaveSoundVolumeValueDisplay = document.getElementById('leave-sound-volume-value');
const leaveSoundCurrentLabel = document.getElementById('leave-sound-current-label');
const leaveSoundTestBtn = document.getElementById('leave-sound-test-btn');
const leaveSoundFileInput = document.getElementById('leave-sound-file-input');
const leaveSoundResetBtn = document.getElementById('leave-sound-reset-btn');
const muteSoundVolumeSlider = document.getElementById('mute-sound-volume-slider');
const muteSoundVolumeValueDisplay = document.getElementById('mute-sound-volume-value');
const muteSoundCurrentLabel = document.getElementById('mute-sound-current-label');
const muteSoundTestBtn = document.getElementById('mute-sound-test-btn');
const muteSoundFileInput = document.getElementById('mute-sound-file-input');
const muteSoundResetBtn = document.getElementById('mute-sound-reset-btn');
const deafenSoundVolumeSlider = document.getElementById('deafen-sound-volume-slider');
const deafenSoundVolumeValueDisplay = document.getElementById('deafen-sound-volume-value');
const deafenSoundCurrentLabel = document.getElementById('deafen-sound-current-label');
const deafenSoundTestBtn = document.getElementById('deafen-sound-test-btn');
const deafenSoundFileInput = document.getElementById('deafen-sound-file-input');
const deafenSoundResetBtn = document.getElementById('deafen-sound-reset-btn');
const screenshareSoundVolumeSlider = document.getElementById('screenshare-sound-volume-slider');
const screenshareSoundVolumeValueDisplay = document.getElementById('screenshare-sound-volume-value');
const screenshareSoundCurrentLabel = document.getElementById('screenshare-sound-current-label');
const screenshareSoundTestBtn = document.getElementById('screenshare-sound-test-btn');
const screenshareSoundFileInput = document.getElementById('screenshare-sound-file-input');
const screenshareSoundResetBtn = document.getElementById('screenshare-sound-reset-btn');
const mentionSoundVolumeSlider = document.getElementById('mention-sound-volume-slider');
const mentionSoundVolumeValueDisplay = document.getElementById('mention-sound-volume-value');
const mentionSoundCurrentLabel = document.getElementById('mention-sound-current-label');
const mentionSoundTestBtn = document.getElementById('mention-sound-test-btn');
const mentionSoundFileInput = document.getElementById('mention-sound-file-input');
const mentionSoundResetBtn = document.getElementById('mention-sound-reset-btn');

const profileAvatarPreview = document.getElementById('profile-avatar-preview');
const profileAvatarUrlInput = document.getElementById('profile-avatar-url');
const profileAvatarFileInput = document.getElementById('profile-avatar-file');
const profileUsernameInput = document.getElementById('profile-username');
const profileDisplayNameInput = document.getElementById('profile-display-name');
const saveProfileBtn = document.getElementById('save-profile-btn');

const imageLightbox = document.getElementById('image-lightbox');
const lightboxImage = document.getElementById('lightbox-image');
const lightboxClose = document.getElementById('lightbox-close');

const roomTitle = document.getElementById('room-title');
const roomNameDisplay = document.getElementById('room-name-display');
const voiceUsersContainer = document.getElementById('voice-users-container');

const screenBtn = document.getElementById('screen-btn');
const SCREEN_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3.5" width="20" height="13" rx="2.2"></rect><path d="M12 16.5V20.5"></path><path d="M8 20.5H16"></path></svg>`;
const SCREEN_STOP_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3.5" width="20" height="13" rx="2.2"></rect><path d="M12 16.5V20.5"></path><path d="M8 20.5H16"></path><rect x="9.5" y="7" width="5" height="5" rx="1" fill="currentColor" stroke="none"></rect></svg>`;
const SCREEN_BTN_TITLE = 'Демонстрация экрана / веб-камера';
// sharing=true — идёт трансляция (кнопка красная «Остановить»), иначе — обычная иконка монитора
function setScreenBtnState(sharing) {
    screenBtn.innerHTML = sharing ? SCREEN_STOP_ICON_SVG : SCREEN_ICON_SVG;
    screenBtn.className = sharing ? 'btn-primary btn-danger call-action-btn screen-action-btn' : 'btn-primary call-action-btn screen-action-btn';
    const label = sharing ? 'Остановить трансляцию' : SCREEN_BTN_TITLE;
    screenBtn.setAttribute('aria-label', label);
    if (!screenBtn.disabled) screenBtn.title = label;
}
const streamSelectModal = document.getElementById('stream-select-modal');
const closeStreamModal = document.getElementById('close-stream-modal');

const messagesDiv = document.getElementById('messages');
const messageInput = document.getElementById('message-input');
const remoteVideos = document.getElementById('remote-videos');

// Кэш истории каналов в памяти ОТКЛЮЧЁН: раньше недавно открытые каналы держались в оперативной памяти,
// чтобы открываться мгновенно. Теперь канал каждый раз загружается с сервера, а в памяти остаётся
// только открытый. Чтобы вернуть кэш, поставьте число комнат больше нуля (например, 5).
const CHAT_HISTORY_CACHE_MAX_ROOMS = 0;
const CHAT_HISTORY_CACHE_MAX_MESSAGES = 100;
const chatHistoryCache = new Map();

// Непрочитанные сообщения: считаем только входящие сообщения чужих пользователей.
// Ограничиваем объём, чтобы состояние уведомлений не могло бесконечно расти.
const UNREAD_MAX_MESSAGES_PER_ROOM = 100;
const unreadByRoom = new Map();
const unreadStorageKey = 'muteUnreadMessages';

function loadUnreadState() {
    try {
        const raw = JSON.parse(localStorage.getItem(unreadStorageKey) || '{}');
        if (!raw || typeof raw !== 'object') return;
        for (const [room, value] of Object.entries(raw)) {
            const ids = Array.isArray(value) ? value.map(String).slice(-UNREAD_MAX_MESSAGES_PER_ROOM) : [];
            if (ids.length) unreadByRoom.set(room, ids);
        }
    } catch (_) {}
}

function saveUnreadState() {
    try {
        const out = {};
        unreadByRoom.forEach((ids, room) => { out[room] = ids.slice(-UNREAD_MAX_MESSAGES_PER_ROOM); });
        localStorage.setItem(unreadStorageKey, JSON.stringify(out));
    } catch (_) {}
}

function unreadCount(room) {
    return (unreadByRoom.get(String(room || '')) || []).length;
}

function updateUnreadBadge(room) {
    const key = String(room || '');
    if (!key) return;
    const buttons = document.querySelectorAll(`[data-room="${CSS.escape(key)}"]`);
    const count = unreadCount(key);
    buttons.forEach(btn => {
        let badge = btn.querySelector('.unread-count-badge');
        if (count > 0) {
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'unread-count-badge';
                btn.appendChild(badge);
            }
            badge.textContent = count > 99 ? '99+' : String(count);
            badge.title = `${count} непрочитанных сообщений`;
        } else if (badge) {
            badge.remove();
        }
    });
}

function markRoomRead(room) {
    const key = String(room || '');
    if (!key) return;
    unreadByRoom.delete(key);
    saveUnreadState();
    updateUnreadBadge(key);
}

function addUnreadMessage(room, payload) {
    const key = String(room || '');
    if (!key || !payload?.id) return;
    const ids = unreadByRoom.get(key) || [];
    const id = String(payload.id);
    if (!ids.includes(id)) ids.push(id);
    if (ids.length > UNREAD_MAX_MESSAGES_PER_ROOM) ids.splice(0, ids.length - UNREAD_MAX_MESSAGES_PER_ROOM);
    unreadByRoom.set(key, ids);
    saveUnreadState();
    updateUnreadBadge(key);
}

function getUnreadIds(room) {
    return new Set((unreadByRoom.get(String(room || '')) || []).map(String));
}

// Снимок непрочитанных на момент открытия канала из кэша (см. selectRoomButton):
// { ids: Set, at: время открытия }. Время нужно, чтобы при перерисовке чата свежей
// историей подсветка продолжила гаснуть с того же места, а не вспыхнула заново.
const unreadSnapshotByRoom = new Map();
// Состояние, которое читают функции ниже по файлу (объявлено здесь заранее, чтобы
// не попасть во временную мёртвую зону — см. комментарий у mentionAutocompleteEl).
let previewUsers = {};          // участники просматриваемого канала, пока мы в звонке другого
let previewUsersLoaded = false; // пришёл ли уже список участников просматриваемого канала
let chatBulkRender = false;     // идёт пакетная отрисовка истории — не скроллим на каждом сообщении
let chatPinnedToBottom = true;  // человек сейчас у конца чата (обновляется по событию scroll)
let chatScrollAnchor = null;    // удерживаемая позиция чата (см. holdChatAnchor)
// Где человек остановился в каждом канале: { комната: { id последнего прочитанного сообщения, atBottom } }.
// Нужно, чтобы при возврате в канал чат вставал на последнее прочитанное, а не куда попало.
const CHAT_READ_POS_KEY = 'mute:chatReadPosition';
const CHAT_READ_POS_MAX_ROOMS = 50;
let chatRenderedRoom = null;       // чей чат сейчас отрисован в messagesDiv
let chatMemoryReleased = false;    // лента очищена ради экономии памяти (вкладка была неактивна), история загрузится при возврате
let chatReadPositionByRoom = {};
try {
    const rawPos = JSON.parse(localStorage.getItem(CHAT_READ_POS_KEY) || '{}');
    if (rawPos && typeof rawPos === 'object' && !Array.isArray(rawPos)) chatReadPositionByRoom = rawPos;
} catch (e) { /* ignore */ }
const UNREAD_FLASH_MS = 1000; // должно совпадать с длительностью unread-flash в index.html

loadUnreadState();

// В кэше аватар не нужен (лента его не рисует), а у старых сообщений он мог быть
// большой data-URL — не держим его в памяти ×100 сообщений ×каждый канал.
function slimCachedMessage(m) {
    if (!m || typeof m !== 'object' || !m.avatar) return m;
    const { avatar, ...rest } = m;
    return rest;
}

// Подпись набора сообщений (id + реакции): по ней видно, изменилась ли история.
function chatHistorySignature(list) {
    return (list || []).map(m => `${m.id}:${m.reactions ? JSON.stringify(m.reactions) : ''}`).join('|');
}

// Полная очистка ленты с освобождением картинок: пустой src заставляет браузер сразу
// выбросить декодированные кадры (особенно GIF), а не ждать сборщика мусора.
function clearChatMessages() {
    messagesDiv.querySelectorAll('img').forEach(img => { img.removeAttribute('src'); });
    messagesDiv.innerHTML = '';
}

function getCachedChatHistory(room) {
    if (CHAT_HISTORY_CACHE_MAX_ROOMS <= 0) return null;
    const key = String(room || '');
    const cached = chatHistoryCache.get(key);
    if (!cached) return null;
    // LRU: недавно использованный канал переносим в конец Map.
    chatHistoryCache.delete(key);
    chatHistoryCache.set(key, cached);
    return cached.messages;
}

function setCachedChatHistory(room, messages) {
    if (CHAT_HISTORY_CACHE_MAX_ROOMS <= 0) return;
    const key = String(room || '');
    if (!key || !Array.isArray(messages)) return;
    chatHistoryCache.delete(key);
    chatHistoryCache.set(key, {
        messages: messages.slice(-CHAT_HISTORY_CACHE_MAX_MESSAGES).map(slimCachedMessage)
    });
    while (chatHistoryCache.size > CHAT_HISTORY_CACHE_MAX_ROOMS) {
        const oldestKey = chatHistoryCache.keys().next().value;
        if (oldestKey === undefined) break;
        chatHistoryCache.delete(oldestKey);
    }
}

function appendMessageToChatCache(room, payload) {
    const key = String(room || '');
    if (!key || !payload) return;
    const cached = chatHistoryCache.get(key);
    if (!cached) return;
    const id = payload.id != null ? String(payload.id) : null;
    if (id && cached.messages.some(m => String(m.id) === id)) return;
    cached.messages.push(slimCachedMessage(payload));
    if (cached.messages.length > CHAT_HISTORY_CACHE_MAX_MESSAGES) {
        cached.messages.splice(0, cached.messages.length - CHAT_HISTORY_CACHE_MAX_MESSAGES);
    }
    chatHistoryCache.delete(key);
    chatHistoryCache.set(key, cached);
}

function removeMessageFromChatCache(room, id) {
    const key = String(room || '');
    const cached = chatHistoryCache.get(key);
    if (!cached) return;
    cached.messages = cached.messages.filter(m => String(m.id) !== String(id));
}

// ---------- Упоминания (@ник) в чате ----------
// Кэш участников сервера по коду — берётся из событий 'server members list',
// которые сервер и так рассылает всем, у кого открыт чат этого сервера
// (см. scheduleBroadcastServerMembers на бэкенде), так что список для
// автодополнения обычно уже готов к моменту, когда человек набирает "@".
const mentionMembersCache = {};

// Комнаты пользовательских серверов на клиенте называются "custom:КОД" —
// список участников есть только у таких серверов (см. customCodeFromRoom в server.js).
function customCodeFromRoomName(room) {
    const r = String(room || '');
    return r.startsWith('custom:') ? r.slice('custom:'.length).trim().toUpperCase() : null;
}

function getMentionCandidates() {
    const code = customCodeFromRoomName(selectedRoom);
    if (!code) return [];
    return mentionMembersCache[code] || [];
}

// Состояние автодополнения объявлено здесь (а не ниже, рядом с остальной логикой
// подсказок) специально: setChatEnabled ниже вызывается сразу при загрузке страницы
// и обращается к mentionState через closeMentionAutocomplete — если объявить
// let-переменную позже по файлу, это обращение попадёт во временную мёртвую зону
// (TDZ) и бросит ReferenceError, из-за которого весь остальной скрипт (вход в
// аккаунт, голосовой чат и т.д.) просто не выполнится.
const mentionAutocompleteEl = document.getElementById('mention-autocomplete');
let mentionState = { active: false, startIndex: -1, query: '', items: [], activeIndex: 0 };
// Сообщение, на которое сейчас готовим ответ: { id, room, username, preview } (объявлено здесь
// же по той же причине — setChatEnabled вызывается при загрузке, см. комментарий выше).
let replyTarget = null;

function closeMentionAutocomplete() {
    mentionState = { active: false, startIndex: -1, query: '', items: [], activeIndex: 0 };
    if (mentionAutocompleteEl) {
        mentionAutocompleteEl.style.display = 'none';
        mentionAutocompleteEl.innerHTML = '';
    }
}

// Чат теперь отдельный для каждой комнаты — пока комната не выбрана, писать некуда.
function setChatEnabled(enabled) {
    messageInput.disabled = !enabled;
    messageInput.placeholder = enabled ? 'Написать в чат...' : 'Выберите сервер слева, чтобы открыть чат';
    ['attach-file-btn', 'emoji-btn', 'gif-btn'].forEach(id => {
        const b = document.getElementById(id);
        if (b) b.disabled = !enabled;
    });
    if (!enabled && typeof clearReply === 'function') clearReply();
    closeMentionAutocomplete();
}
setChatEnabled(false);

let myPeer = null;
let myPeerId = null;
let currentUser = { username: '', displayName: '', banner: '', activity: null, avatar: '', room: null, token: null };

// ---------- Профили: юзернейм (@username) + необязательный «ник» (отображаемое имя) + баннер ----------
// username — уникальный идентификатор (раньше «никнейм»): по нему упоминания, вход, роли.
// displayName — необязательное красивое имя, которое показывается вместо юзернейма.
// banner — URL нарисованного баннера. Профили других людей копим в кэше по юзернейму.
const profileCache = {};   // { 'username(lower)': { displayName, banner } }
let pendingBannerBlob = null;   // нарисованный, но ещё не загруженный баннер
let pendingBannerUrl = '';      // objectURL для превью несохранённого баннера
let pendingBannerDraft = '';    // dataURL черновика, чтобы можно было продолжить рисовать
let bannerRemoved = false;
function profileKey(username) { return String(username || '').trim().toLowerCase(); }
function rememberProfile(username, src) {
    if (!username || !src || typeof src !== 'object') return;
    if (src.displayName === undefined && src.banner === undefined && src.activity === undefined && src.recent === undefined) return;
    const key = profileKey(username);
    const cur = profileCache[key] || {};
    if (src.displayName !== undefined) cur.displayName = String(src.displayName || '');
    if (src.banner !== undefined) cur.banner = String(src.banner || '');
    if (src.activity !== undefined) cur.activity = sanitizeActivity(src.activity);
    if (src.recent !== undefined) cur.recent = sanitizeRecent(src.recent);
    profileCache[key] = cur;
}
function rememberUsersProfiles(users) {
    if (!users) return;
    Object.values(users).forEach(u => { if (u && u.username) rememberProfile(u.username, u); });
}
function getProfileData(username) {
    if (profileKey(username) === profileKey(currentUser.username)) {
        return { displayName: currentUser.displayName || '', banner: currentUser.banner || '', activity: currentUser.activity || null, recent: getRecentGameNames() };
    }
    return profileCache[profileKey(username)] || { displayName: '', banner: '', activity: null, recent: [] };
}
// Имя для показа: ник, если задан, иначе юзернейм.
function shownName(username) {
    const p = getProfileData(username);
    return (p.displayName && p.displayName.trim()) || username;
}
let pendingAvatarFile = null; // выбранный файл аватарки, ещё не загруженный на сервер

// ---------- Своя шапка окна десктоп-приложения (Tauri) ----------
// Страница открывается и в обычном браузере, и внутри Tauri (окно без системной рамки —
// decorations:false в tauri.conf.json), поэтому шапку показываем только когда точно
// понятно, что мы внутри Tauri (появляется window.__TAURI__, т.к. в конфиге включён
// withGlobalTauri). В браузере #app-titlebar остаётся скрытым через CSS.
(function initDesktopTitlebar() {
    if (!window.__TAURI__ || !window.__TAURI__.window) return; // обычный браузер — ничего не делаем
    document.documentElement.classList.add('tauri-app');

    const tauriWindow = window.__TAURI__.window.getCurrentWindow();
    const minimizeBtn = document.getElementById('titlebar-minimize');
    const maximizeBtn = document.getElementById('titlebar-maximize');
    const closeBtn = document.getElementById('titlebar-close');

    // Native-события окна: точнее, чем blur/visibilitychange в WebView2.
    const refreshWindowActivity = async () => {
        try {
            windowMinimized = await tauriWindow.isMinimized();
            windowHasFocus = await tauriWindow.isFocused();
        } catch (e) { /* ignore */ }
        applyLowPerfState();
    };
    // Для освобождения памяти: окно реально не на экране (свёрнуто или спрятано в трей) — спрашиваем у Tauri,
    // потому что visibilitychange в WebView2 в этих случаях приходит не всегда.
    window.__nativeWindowHidden = async () => {
        try { return (await tauriWindow.isMinimized()) || !(await tauriWindow.isVisible()); } catch (e) { return false; }
    };
    try { tauriWindow.onFocusChanged(({ payload }) => { windowHasFocus = !!payload; if (payload) windowMinimized = false; applyLowPerfState(); }); } catch (e) { /* ignore */ }
    try { tauriWindow.onResized(refreshWindowActivity); } catch (e) { /* ignore */ }
    refreshWindowActivity(); // начальное состояние: окно может быть запущено не в фокусе

    if (minimizeBtn) minimizeBtn.addEventListener('click', () => { windowMinimized = true; applyLowPerfState(); tauriWindow.minimize(); });
    if (closeBtn) closeBtn.addEventListener('click', () => tauriWindow.close());
    if (maximizeBtn) maximizeBtn.addEventListener('click', () => tauriWindow.toggleMaximize());

    // Двойной клик по шапке — тоже разворачивает/восстанавливает окно (привычное поведение).
    const titlebar = document.getElementById('app-titlebar');
    if (titlebar) {
        titlebar.addEventListener('dblclick', (e) => {
            if (e.target.closest('.titlebar-btn')) return;
            tauriWindow.toggleMaximize();
        });
    }
})();

// ---------- Кастомизация: цвет темы + чёрный/белый текст ----------
// Хранится в localStorage (моментально, работает без аккаунта) и, если пользователь
// вошёл в аккаунт, дублируется на сервере — чтобы тема была одинаковой на всех устройствах.
const THEME_STORAGE_KEY = 'voicechat_theme';
const DEFAULT_THEME = { accent: '#517dda', textMode: 'light', bgColor: '#181a1f' }; // как в исходном :root
let currentTheme = { ...DEFAULT_THEME };
let themeSaveServerTimer = null;

function clamp255(n) { return Math.max(0, Math.min(255, n)); }

function hexToRgbParts(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return null;
    const int = parseInt(m[1], 16);
    return { r: (int >> 16) & 255, g: (int >> 8) & 255, b: int & 255 };
}

function rgbPartsToHex({ r, g, b }) {
    const toHex = (n) => clamp255(Math.round(n)).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

// Принимает "#RRGGBB", "RRGGBB", "rgb(r,g,b)" или "r, g, b" — то, что реально вводят люди.
function parseColorInput(raw) {
    if (typeof raw !== 'string') return null;
    const value = raw.trim();
    if (!value) return null;

    const hexParts = hexToRgbParts(value);
    if (hexParts) return rgbPartsToHex(hexParts);

    const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/i.exec(value)
        || /^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/.exec(value);
    if (rgbMatch) {
        const [, r, g, b] = rgbMatch;
        if ([r, g, b].every(n => Number(n) <= 255)) {
            return rgbPartsToHex({ r: Number(r), g: Number(g), b: Number(b) });
        }
    }
    return null;
}

// percent > 0 — светлее, percent < 0 — темнее (как в редакторах тем).
function shadeHex(hex, percent) {
    const parts = hexToRgbParts(hex);
    if (!parts) return hex;
    const t = percent < 0 ? 0 : 255;
    const p = Math.abs(percent) / 100;
    return rgbPartsToHex({
        r: parts.r + (t - parts.r) * p,
        g: parts.g + (t - parts.g) * p,
        b: parts.b + (t - parts.b) * p
    });
}

function hexToRgbaString(hex, alpha) {
    const parts = hexToRgbParts(hex) || hexToRgbParts(DEFAULT_THEME.accent);
    return `rgba(${parts.r}, ${parts.g}, ${parts.b}, ${alpha})`;
}

function loadThemeFromStorage() {
    try {
        const raw = localStorage.getItem(THEME_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return {
            accent: parseColorInput(parsed.accent) || DEFAULT_THEME.accent,
            textMode: parsed.textMode === 'dark' ? 'dark' : 'light',
            bgColor: parseColorInput(parsed.bgColor) || DEFAULT_THEME.bgColor
        };
    } catch (e) { return null; }
}

function saveThemeToStorage(theme) {
    try { localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(theme)); } catch (e) { /* ignore */ }
}

// ---------- Иконка приложения в цвет темы ----------
// Значок микрофона (app-icon.png — одноцветный силуэт) перекрашивается в акцентный цвет
// (или вместо него берётся иконка, загруженная пользователем — см. importCustomIcon):
// во вкладке браузера — через favicon, в десктопном приложении — иконка окна и кнопка на
// панели задач (команда set_app_icon). Иконка самого .exe остаётся
// прежней (зашита при сборке), а у ярлыков иконка переписывается — см. syncShortcutIcon.
// (var, а не let: applyTheme может сработать раньше, чем выполнится эта строка.)
var appIconBaseImage = null;
var appIconTimer = null;
function loadAppIconBase() {
    return new Promise((resolve) => {
        if (appIconBaseImage) return resolve(appIconBaseImage);
        const img = new Image();
        img.onload = () => { appIconBaseImage = img; resolve(img); };
        img.onerror = () => resolve(null);
        img.src = '/app-icon.png';
    });
}
// Своя иконка пользователя (PNG 256x256 в виде data-URL). Если задана — используется вместо
// иконки в цвет темы: и для вкладки/окна/панели задач, и для ярлыков.
var CUSTOM_ICON_KEY = 'mute_custom_app_icon';
var customIconImage = null;
var customIconImageSrc = null;
function getCustomAppIcon() {
    try { return localStorage.getItem(CUSTOM_ICON_KEY) || null; } catch (e) { return null; }
}
function loadCustomIconImage(src) {
    return new Promise((resolve) => {
        if (customIconImage && customIconImageSrc === src) return resolve(customIconImage);
        const img = new Image();
        img.onload = () => { customIconImage = img; customIconImageSrc = src; resolve(img); };
        img.onerror = () => resolve(null);
        img.src = src;
    });
}
// Подпись текущей иконки: по ней решаем, нужно ли заново переписывать ярлыки.
function appIconSignature(color) {
    const c = getCustomAppIcon();
    if (!c) return color + '|' + currentTheme.bgColor + '|v2';
    let h = 0;
    for (let i = 0; i < c.length; i += 7) h = (h * 31 + c.charCodeAt(i)) | 0;
    return 'custom:' + c.length + ':' + h;
}
async function renderTintedAppIcon(color, size) {
    const custom = getCustomAppIcon();
    if (custom) {
        const img = await loadCustomIconImage(custom);
        if (img) {
            const cv = document.createElement('canvas');
            cv.width = cv.height = size;
            const ctx = cv.getContext('2d');
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, size, size);
            return cv;
        }
    }
    const [mic, bg] = await Promise.all([loadAppIconBase(), loadAppIconBg()]);
    if (!mic || !bg) return null;
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    // Фон: сдвигаем цвета картинки на разницу между цветом окна и стандартным #181a1f,
    // поэтому переливы круга сохраняются при любом цвете.
    ctx.drawImage(bg, 0, 0, size, size);
    const win = hexToRgbParts(currentTheme.bgColor) || { r: 24, g: 26, b: 31 };
    const pixels = ctx.getImageData(0, 0, size, size);
    const d = pixels.data;
    for (let i = 0; i < d.length; i += 4) {
        d[i] += win.r - 24;
        d[i + 1] += win.g - 26;
        d[i + 2] += win.b - 31;
    }
    ctx.putImageData(pixels, 0, 0);
    // Микрофон: красим только силуэт в акцентный цвет и кладём поверх фона.
    const top = document.createElement('canvas');
    top.width = top.height = size;
    const tc = top.getContext('2d');
    tc.imageSmoothingQuality = 'high';
    const m = Math.round(size * 0.66);
    const off = Math.round((size - m) / 2);
    tc.drawImage(mic, off, off, m, m);
    tc.globalCompositeOperation = 'source-in';
    tc.fillStyle = color;
    tc.fillRect(0, 0, size, size);
    ctx.drawImage(top, 0, 0);
    return cv;
}
let appIconBgPromise = null;
function loadAppIconBg() {
    if (!appIconBgPromise) {
        appIconBgPromise = new Promise((resolve) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = () => { appIconBgPromise = null; resolve(null); };
            i.src = 'app-icon-bg.png';
        });
    }
    return appIconBgPromise;
}
// Читает выбранную картинку и приводит к квадрату 256x256 (с прозрачными полями, без обрезки).
async function importCustomIcon(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) throw new Error('файл больше 5 МБ');
    const url = URL.createObjectURL(file);
    try {
        const img = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = () => reject(new Error('не удалось прочитать картинку'));
            i.src = url;
        });
        const w = img.naturalWidth || 256, h = img.naturalHeight || 256;
        const k = Math.min(256 / w, 256 / h);
        const dw = Math.round(w * k), dh = Math.round(h * k);
        const cv = document.createElement('canvas');
        cv.width = cv.height = 256;
        const ctx = cv.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, Math.round((256 - dw) / 2), Math.round((256 - dh) / 2), dw, dh);
        localStorage.setItem(CUSTOM_ICON_KEY, cv.toDataURL('image/png'));
        customIconImage = null;
        customIconImageSrc = null;
    } finally {
        URL.revokeObjectURL(url);
    }
}
async function refreshIconPreview() {
    const img = document.getElementById('custom-icon-preview');
    const label = document.getElementById('custom-icon-state');
    const resetBtn = document.getElementById('custom-icon-reset-btn');
    const custom = !!getCustomAppIcon();
    if (label) label.textContent = custom ? 'Своя иконка.' : 'Иконка в цвет темы.';
    if (resetBtn) resetBtn.style.display = custom ? '' : 'none';
    if (img) {
        const cv = await renderTintedAppIcon((typeof currentTheme !== 'undefined' && currentTheme.accent) || '#517dda', 96);
        if (cv) img.src = cv.toDataURL('image/png');
    }
}
async function updateAppIcon(color) {
    try {
        const small = await renderTintedAppIcon(color, 64);
        if (!small) return;
        let link = document.getElementById('app-favicon');
        if (!link) {
            link = document.createElement('link');
            link.id = 'app-favicon';
            link.rel = 'icon';
            document.head.appendChild(link);
        }
        link.type = 'image/png';
        link.href = small.toDataURL('image/png');
        refreshIconPreview();

        const t = window.__TAURI__;
        if (t && t.core && typeof t.core.invoke === 'function') {
            const big = await renderTintedAppIcon(color, 128);
            if (!big) return;
            const rgba = big.getContext('2d').getImageData(0, 0, 128, 128).data;
            await t.core.invoke('set_app_icon', { rgba: Array.from(rgba), width: 128, height: 128 });
            syncShortcutIcon(color);
        }
    } catch (e) { console.warn('[icon]', e); }
}
// Иконка ярлыков (рабочий стол, «Пуск», панель задач) — переписываем у существующих .lnk,
// удалять и создавать их заново не нужно. Только Windows-приложение; для того же цвета
// повторно не делаем (чтобы не гонять PowerShell при каждом запуске).
function setShortcutIconStatus(text, isError) {
    const el = document.getElementById('shortcut-icon-status');
    if (!el) return;
    el.textContent = text;
    el.style.display = text ? '' : 'none';
    el.style.color = isError ? 'var(--danger)' : 'var(--text-muted)';
}
// force=true — по кнопке: игнорируем запомненный цвет, а если ярлыков нет совсем — создаём
// ярлык на рабочем столе. Возвращает число обновлённых ярлыков или null при ошибке.
async function syncShortcutIcon(color, force) {
    const key = 'mute_shortcut_icon_color';
    try {
        const t = window.__TAURI__;
        if (!t || !t.core) return null;
        let prev = null;
        try { prev = localStorage.getItem(key); } catch (e) {}
        const sig = appIconSignature(color);
        if (!force && prev === sig) return null;
        const cv = await renderTintedAppIcon(color, 256);
        if (!cv) throw new Error('не удалось нарисовать иконку');
        const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
        if (!blob) throw new Error('не удалось сохранить PNG');
        const png = Array.from(new Uint8Array(await blob.arrayBuffer()));
        const res = await t.core.invoke('update_shortcut_icon', { png, create: !!force });
        const n = Array.isArray(res) ? res[0] : Number(res) || 0;
        const log = Array.isArray(res) ? String(res[1] || '') : '';
        if (n > 0) { try { localStorage.setItem(key, sig); } catch (e) {} } // 0 ярлыков — попробуем снова
        const msg = n > 0
            ? `Иконка обновлена у ярлыков: ${n}. Если на панели задач осталась старая — нажмите «Перезапустить Проводник».`
            : 'Ярлыки приложения не найдены. Нажмите «Обновить иконку ярлыков» в настройках → Кастомизация, чтобы создать ярлык на рабочем столе.';
        setShortcutIconStatus(msg + (force && log ? '\n\n' + log.trim() : ''), n === 0);
        if (force || n === 0 || prev) showToast(msg, 7000);
        return n;
    } catch (e) {
        console.warn('[shortcut-icon]', e);
        const m = 'Не удалось обновить иконку ярлыков: ' + (e && e.message ? e.message : String(e));
        setShortcutIconStatus(m, true);
        if (force) showToast(m, 7000);
        return null;
    }
}
document.addEventListener('DOMContentLoaded', () => {
    const upd = document.getElementById('shortcut-icon-update-btn');
    const rst = document.getElementById('shortcut-icon-explorer-btn');
    const pick = document.getElementById('custom-icon-upload-btn');
    const file = document.getElementById('custom-icon-file');
    const reset = document.getElementById('custom-icon-reset-btn');
    refreshIconPreview();
    if (pick && file) pick.addEventListener('click', () => file.click());
    if (file) file.addEventListener('change', async () => {
        const f = file.files && file.files[0];
        file.value = '';
        if (!f) return;
        try {
            await importCustomIcon(f);
        } catch (e) {
            const m = 'Не удалось загрузить иконку: ' + (e && e.message ? e.message : String(e));
            setShortcutIconStatus(m, true);
            showToast(m, 6000);
            return;
        }
        setShortcutIconStatus('Иконка загружена, применяю…', false);
        await updateAppIcon(currentTheme.accent);
        await refreshIconPreview();
        if (!(window.__TAURI__ && window.__TAURI__.core)) setShortcutIconStatus('Иконка вкладки обновлена.', false);
    });
    if (reset) reset.addEventListener('click', async () => {
        try { localStorage.removeItem(CUSTOM_ICON_KEY); } catch (e) {}
        customIconImage = null;
        customIconImageSrc = null;
        setShortcutIconStatus('Вернул иконку в цвет темы, применяю…', false);
        await updateAppIcon(currentTheme.accent);
        await refreshIconPreview();
        if (!(window.__TAURI__ && window.__TAURI__.core)) setShortcutIconStatus('', false);
    });
    if (upd) upd.addEventListener('click', async () => {
        upd.disabled = true;
        setShortcutIconStatus('Обновляю…', false);
        await syncShortcutIcon(currentTheme.accent, true);
        upd.disabled = false;
    });
    if (rst) rst.addEventListener('click', async () => {
        if (!(await uiConfirm({ title: 'Перезапустить Проводник?', text: 'На пару секунд пропадут панель задач и рабочий стол. Окна программ не закроются.', confirmText: 'Перезапустить' }))) return;
        try { await window.__TAURI__.core.invoke('restart_explorer'); } catch (e) { showToast('Не удалось перезапустить Проводник: ' + e, 6000); }
    });
});

// ---------- Автообновление приложения (Tauri updater) ----------
var appUpdateInfo = null;
var appUpdateBusy = false;
var APP_AUTO_UPDATE_KEY = 'mute_auto_update';
function isAutoUpdateOn() {
    try { return localStorage.getItem(APP_AUTO_UPDATE_KEY) !== '0'; } catch (e) { return true; }
}
function setUpdateStatus(text, isError) {
    const el = document.getElementById('app-update-status');
    if (!el) return;
    el.textContent = text;
    el.style.display = text ? '' : 'none';
    el.style.color = isError ? 'var(--danger)' : 'var(--text-muted)';
}
function isInCallNow() {
    try {
        return !!(typeof currentUser !== 'undefined' && currentUser && currentUser.room) ||
               (typeof activeCalls !== 'undefined' && Object.keys(activeCalls).length > 0);
    } catch (e) { return false; }
}
// Кнопка «скачать обновление» в шапке окна (рядом со «Свернуть»): видна только пока обновление есть.
function syncTitlebarUpdateBtn() {
    const b = document.getElementById('titlebar-update');
    if (!b) return;
    b.style.display = appUpdateInfo ? '' : 'none';
    b.classList.toggle('busy', !!appUpdateBusy);
    b.disabled = !!appUpdateBusy;
    b.title = appUpdateInfo
        ? (appUpdateBusy ? 'Устанавливаю ' + appUpdateInfo.version + '…' : 'Скачать и установить версию ' + appUpdateInfo.version)
        : 'Скачать и установить обновление';
}
async function installAppUpdate() {
    const t = window.__TAURI__;
    if (!t || !t.core || appUpdateBusy) return;
    appUpdateBusy = true;
    syncTitlebarUpdateBtn();
    const btn = document.getElementById('app-update-install-btn');
    if (btn) btn.disabled = true;
    setUpdateStatus('Устанавливаю ' + (appUpdateInfo ? appUpdateInfo.version : '') + '…', false);
    showToast('Устанавливаю обновление…', 6000);
    try {
        await t.core.invoke('install_update');
    } catch (e) {
        appUpdateBusy = false;
        syncTitlebarUpdateBtn();
        if (btn) btn.disabled = false;
        const m = 'Не удалось установить обновление: ' + (e && e.message ? e.message : String(e));
        setUpdateStatus(m, true);
        showToast(m, 7000);
    }
}
async function checkAppUpdate(manual) {
    const t = window.__TAURI__;
    if (!t || !t.core || appUpdateBusy) return null;
    const checkBtn = document.getElementById('app-update-check-btn');
    const installBtn = document.getElementById('app-update-install-btn');
    if (manual) { if (checkBtn) checkBtn.disabled = true; setUpdateStatus('Проверяю…', false); }
    try {
        const r = await t.core.invoke('check_update');
        if (!r) {
            appUpdateInfo = null;
            syncTitlebarUpdateBtn();
            if (installBtn) installBtn.style.display = 'none';
            if (manual) setUpdateStatus('У вас последняя версия.', false);
            return null;
        }
        appUpdateInfo = { version: r[0], current: r[1], notes: r[2] };
        syncTitlebarUpdateBtn();
        if (installBtn) installBtn.style.display = '';
        setUpdateStatus('Доступна версия ' + r[0] + ' (у вас ' + r[1] + ').' + (r[2] ? '\n' + r[2] : ''), false);
        if (!manual && isAutoUpdateOn()) {
            if (isInCallNow()) showToast('Доступна версия ' + r[0] + ' — обновлюсь после звонка.', 6000);
            else installAppUpdate();
        } else if (!manual) {
            showToast('Доступна версия ' + r[0] + '. Настройки → Кастомизация.', 7000);
        }
        return appUpdateInfo;
    } catch (e) {
        console.warn('[update]', e);
        if (manual) setUpdateStatus('Не удалось проверить обновления: ' + (e && e.message ? e.message : String(e)), true);
        return null;
    } finally {
        if (manual && checkBtn) checkBtn.disabled = false;
    }
}
document.addEventListener('DOMContentLoaded', () => {
    const t = window.__TAURI__;
    if (!t || !t.core) return;
    const ver = document.getElementById('app-update-version');
    const auto = document.getElementById('auto-update-check');
    const checkBtn = document.getElementById('app-update-check-btn');
    const installBtn = document.getElementById('app-update-install-btn');
    t.core.invoke('app_version').then((v) => { if (ver) ver.textContent = 'Версия: ' + v; }).catch(() => {});
    if (auto) {
        auto.checked = isAutoUpdateOn();
        auto.addEventListener('change', () => {
            try { localStorage.setItem(APP_AUTO_UPDATE_KEY, auto.checked ? '1' : '0'); } catch (e) {}
        });
    }
    if (checkBtn) checkBtn.addEventListener('click', () => checkAppUpdate(true));
    if (installBtn) installBtn.addEventListener('click', () => installAppUpdate());
    const titleUpd = document.getElementById('titlebar-update');
    if (titleUpd) titleUpd.addEventListener('click', () => installAppUpdate());
    setTimeout(() => checkAppUpdate(false), 8000);          // после запуска
    setInterval(() => { if (!appUpdateBusy) checkAppUpdate(false); }, 30 * 60 * 1000); // и раз в 30 минут
});


// ---------- Автообновление страницы после деплоя ----------
// Сервер отдаёт идентификатор версии клиента (/api/app-version). Если он изменился с момента загрузки
// страницы — перезагружаем её, но не во время звонка и не пока в поле сообщения набран текст.
var pageBuildId = null;
var pageReloadNotified = false;
function canReloadPageNow() {
    try {
        if (typeof isInCallNow === 'function' && isInCallNow()) return false;
        const input = document.getElementById('message-input');
        if (input && String(input.value || '').trim()) return false;
    } catch (e) {}
    return true;
}
async function checkPageVersion() {
    try {
        const r = await fetch('/api/app-version', { cache: 'no-store' });
        if (!r.ok) return;
        const { build } = await r.json();
        if (!build) return;
        if (pageBuildId === null) { pageBuildId = build; return; }
        if (build === pageBuildId) return;
        if (!canReloadPageNow()) {
            if (!pageReloadNotified) {
                pageReloadNotified = true;
                showToast('Вышла новая версия — обновлю после звонка.', 7000);
            }
            return;
        }
        // защита от цикла перезагрузок
        const last = Number(sessionStorage.getItem('mute_last_auto_reload') || 0);
        if (Date.now() - last < 30000) return;
        sessionStorage.setItem('mute_last_auto_reload', String(Date.now()));
        showToast('Обновляю страницу…', 2000);
        setTimeout(() => location.reload(), 1500);
    } catch (e) { /* сервер недоступен (идёт деплой) — проверим позже */ }
}
checkPageVersion();
setInterval(checkPageVersion, 60 * 1000);
window.addEventListener('focus', checkPageVersion);
socket.on('connect', () => setTimeout(checkPageVersion, 1500)); // после деплоя сокет переподключается


// ---------- Доступ приложения к микрофону (как разрешение в браузере, но только для Mute) ----------
// Это переключатель внутри приложения: когда доступ забран, микрофон физически отпускается
// (индикатор записи в системе гаснет), а в звонке вместо голоса идёт тишина. Системное разрешение
// Windows/браузера при этом не трогается — его по-прежнему можно менять в настройках системы.
var APP_MIC_KEY = 'mute_app_mic_allowed';
var appMicSilentTrack = null;
function appMicAllowed() {
    try { return localStorage.getItem(APP_MIC_KEY) !== '0'; } catch (e) { return true; }
}
async function releaseMicForApp() {
    if (appMicSilentTrack && !rawAudioStream && !processedTrack) return; // уже отпущен
    const old = processedTrack;
    if (rawAudioStream) { rawAudioStream.getTracks().forEach(t => t.stop()); rawAudioStream = null; }
    teardownAudioGraph(); // останавливает и processedTrack
    const silent = createSilentAudioTrack();
    if (!localMediaStream) localMediaStream = new MediaStream();
    if (old && localMediaStream.getAudioTracks().includes(old)) localMediaStream.removeTrack(old);
    localMediaStream.addTrack(silent);
    appMicSilentTrack = silent;
    replaceMicTrackForAllPeers(silent, old);
    applyGateToMicTrack();
}
async function refreshAppMicState() {
    const check = document.getElementById('app-mic-allowed');
    const label = document.getElementById('app-mic-state');
    const btn = document.getElementById('app-mic-request-btn');
    const allowed = appMicAllowed();
    if (check) check.checked = allowed;
    if (btn) btn.disabled = !allowed;
    if (!label) return;
    if (!allowed) { label.textContent = 'Доступ забран.'; return; }
    let sys = '';
    try {
        const st = await navigator.permissions.query({ name: 'microphone' });
        sys = st.state === 'granted' ? ' Система: разрешено.'
            : st.state === 'denied' ? ' Система: запрещено (Windows → Конфиденциальность → Микрофон).'
            : ' Система: ещё не запрашивалось.';
        st.onchange = () => refreshAppMicState();
    } catch (e) { /* permissions API недоступен */ }
    label.textContent = 'Доступ выдан.' + sys;
}
document.addEventListener('DOMContentLoaded', () => {
    const check = document.getElementById('app-mic-allowed');
    const btn = document.getElementById('app-mic-request-btn');
    refreshAppMicState();
    if (check) check.addEventListener('change', async () => {
        try { localStorage.setItem(APP_MIC_KEY, check.checked ? '1' : '0'); } catch (e) {}
        if (check.checked) {
            await initMediaStream(micSelect.value || null);
            showToast('Доступ к микрофону выдан.', 3500);
        } else {
            await releaseMicForApp();
            showToast('Доступ к микрофону забран.', 3500);
        }
        refreshAppMicState();
    });
    if (btn) btn.addEventListener('click', async () => {
        try {
            const st = await navigator.mediaDevices.getUserMedia({ audio: true });
            st.getTracks().forEach(t => t.stop());
            await loadMicrophones();
            showToast('Система разрешила микрофон.', 3500);
        } catch (e) {
            showToast('Система не дала доступ. Windows → Конфиденциальность → Микрофон.', 7000);
        }
        refreshAppMicState();
    });
});


// ---------- Выбор устройства вывода ----------
async function loadOutputDevices() {
    const sel = document.getElementById('output-select');
    if (!sel) return;
    if (typeof HTMLMediaElement.prototype.setSinkId !== 'function') {
        sel.innerHTML = '<option>Не поддерживается</option>';
        sel.disabled = true;
        return;
    }
    try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        sel.innerHTML = '';
        sel.appendChild(new Option('По умолчанию', ''));
        devices.filter(d => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
            .forEach((d, i) => sel.appendChild(new Option(d.label || ('Устройство ' + (i + 1)), d.deviceId)));
        sel.value = Array.from(sel.options).some(o => o.value === outputDeviceId) ? outputDeviceId : '';
    } catch (e) { console.warn(e); }
}
function applyOutputDeviceEverywhere() {
    if (typeof audioContext !== 'undefined') applySinkToContext(audioContext);
    document.querySelectorAll('audio, video').forEach(applySinkToElement);
    try { Object.values(notifyAudioCache || {}).forEach(applySinkToElement); } catch (e) {}
    try { applySinkToElement(playlistAudio); } catch (e) {}
    try { applySinkToElement(listenGuestAudio); } catch (e) {}
}
document.addEventListener('DOMContentLoaded', () => {
    const sel = document.getElementById('output-select');
    loadOutputDevices();
    if (sel) sel.addEventListener('change', () => {
        outputDeviceId = sel.value;
        try { localStorage.setItem(OUTPUT_DEVICE_KEY, outputDeviceId); } catch (e) {}
        applyOutputDeviceEverywhere();
        showToast('Устройство вывода изменено.', 2500);
    });
    if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', () => loadOutputDevices());
});

// ---------- Поиск по настройкам ----------
document.addEventListener('DOMContentLoaded', function () {
    const input = document.getElementById('settings-search');
    const box = document.getElementById('settings-search-results');
    const sidebar = document.querySelector('.settings-sidebar');
    if (!input || !box || !sidebar) return;
    const norm = (x) => String(x || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
    const tabNames = {};
    settingsTabButtons.forEach(b => { tabNames[b.dataset.tab] = ((b.querySelector('span') || b).textContent || '').trim(); });
    function collect() {
        const out = [];
        document.querySelectorAll('#settings-modal .settings-section').forEach(sec => {
            if (getComputedStyle(sec).display === 'none') return;
            const panel = sec.closest('.settings-tab-panel');
            if (!panel) return;
            const title = settingsSectionLabel(sec);
            out.push({ sec, tab: panel.dataset.tabPanel, title, tText: norm(title), text: norm(sec.textContent) });
        });
        return out;
    }
    function go(it) {
        input.value = '';
        run();
        switchSettingsTab(it.tab);
        setTimeout(() => {
            it.sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
            it.sec.classList.remove('flash-section');
            void it.sec.offsetWidth;
            it.sec.classList.add('flash-section');
            setTimeout(() => it.sec.classList.remove('flash-section'), 1000);
        }, 60);
    }
    function run() {
        const q = norm(input.value);
        sidebar.classList.toggle('searching', !!q);
        box.textContent = '';
        if (!q) return;
        const words = q.split(' ');
        const res = collect()
            .map(it => ({ it, score: words.every(w => it.tText.includes(w)) ? 2 : (words.every(w => it.text.includes(w)) ? 1 : 0) }))
            .filter(r => r.score)
            .sort((a, b) => b.score - a.score);
        if (!res.length) {
            const d = document.createElement('div');
            d.className = 'settings-search-empty';
            d.textContent = 'Ничего не найдено';
            box.appendChild(d);
            return;
        }
        res.forEach(({ it }) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'settings-search-item';
            const t = document.createElement('span');
            t.textContent = it.title || tabNames[it.tab];
            const g = document.createElement('small');
            g.textContent = tabNames[it.tab];
            b.append(t, g);
            b.addEventListener('click', () => go(it));
            box.appendChild(b);
        });
    }
    input.addEventListener('input', run);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { input.value = ''; run(); e.stopPropagation(); }
        else if (e.key === 'Enter') { const f = box.querySelector('.settings-search-item'); if (f) f.click(); }
    });
});

// ---------- Экспорт / импорт настроек ----------
// В файл попадают только настройки интерфейса и звука. Профиль, серверы, плейлист (он лежит
// в IndexedDB) и служебные значения конкретного компьютера не выгружаются.
function isExportableSettingKey(k) {
    if (k === 'voicechat_theme' || k === 'demoVolumes') return true;
    if (!/^mute[_:]/.test(k)) return false;
    return !/^(mute:chatReadPosition|mute_shortcut_icon_color|mute_output_device|mute:playlist\w*)$/.test(k);
}
document.addEventListener('DOMContentLoaded', () => {
    const exp = document.getElementById('settings-export-btn');
    const imp = document.getElementById('settings-import-btn');
    const file = document.getElementById('settings-import-file');
    if (exp) exp.addEventListener('click', () => {
        const data = {};
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (isExportableSettingKey(k)) data[k] = localStorage.getItem(k);
            }
        } catch (e) {}
        const blob = new Blob([JSON.stringify({ app: 'mute', version: 1, exported: new Date().toISOString(), data }, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'mute-settings-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        showToast('Настройки сохранены в файл.', 3500);
    });
    if (imp && file) {
        imp.addEventListener('click', () => file.click());
        file.addEventListener('change', async () => {
            const f = file.files && file.files[0];
            file.value = '';
            if (!f) return;
            try {
                const obj = JSON.parse(await f.text());
                if (!obj || obj.app !== 'mute' || typeof obj.data !== 'object' || !obj.data) throw new Error('это не файл настроек Mute');
                const entries = Object.entries(obj.data).filter(([k, v]) => isExportableSettingKey(k) && typeof v === 'string');
                if (!entries.length) throw new Error('в файле нет настроек');
                if (!(await uiConfirm({ title: 'Загрузить настройки?', text: 'Настроек в файле: ' + entries.length + '. Текущие будут заменены, страница перезагрузится.', confirmText: 'Загрузить' }))) return;
                entries.forEach(([k, v]) => localStorage.setItem(k, v));
                showToast('Настройки загружены, перезагружаю…', 2500);
                setTimeout(() => location.reload(), 1200);
            } catch (e) {
                showToast('Не удалось загрузить настройки: ' + (e && e.message ? e.message : e), 6000);
            }
        });
    }
});

// ---------- Закрытие в трей (только десктоп) ----------
document.addEventListener('DOMContentLoaded', () => {
    const t = window.__TAURI__;
    if (!t || !t.core) return;
    const check = document.getElementById('close-to-tray-check');
    let on = true;
    try { on = localStorage.getItem('mute_close_to_tray') !== '0'; } catch (e) {}
    if (check) check.checked = on;
    t.core.invoke('set_close_to_tray', { enabled: on }).catch(() => {});
    if (check) check.addEventListener('change', () => {
        try { localStorage.setItem('mute_close_to_tray', check.checked ? '1' : '0'); } catch (e) {}
        t.core.invoke('set_close_to_tray', { enabled: check.checked }).catch(() => {});
    });
});

// Выбор цвета отдаёт десятки значений в секунду — обновляем иконку, когда выбор «устоялся».
function scheduleAppIconUpdate(color) {
    clearTimeout(appIconTimer);
    appIconTimer = setTimeout(() => updateAppIcon(color), 300);
}

// Красит всё приложение: --accent используется во всех кнопках, ссылках, акцентах,
// подсветке активных элементов и т.д. по всему index.html через CSS-переменные.
function applyTheme(theme) {
    currentTheme = { ...DEFAULT_THEME, ...theme };
    if (String(currentTheme.bgColor).toLowerCase() === '#0f1117') currentTheme.bgColor = DEFAULT_THEME.bgColor;
    if (String(currentTheme.accent).toLowerCase() === '#6366f1') currentTheme.accent = DEFAULT_THEME.accent;
    const root = document.documentElement.style;
    const accent = currentTheme.accent;
    root.setProperty('--accent', accent);
    root.setProperty('--accent-hover', shadeHex(accent, -15));
    root.setProperty('--accent-soft', hexToRgbaString(accent, 0.15));
    scheduleAppIconUpdate(accent);

    const isDark = currentTheme.textMode === 'dark';
    const textColor = isDark ? '#0f1117' : '#f3f4f6';
    root.setProperty('--text', textColor);
    root.setProperty('--text-muted', hexToRgbaString(isDark ? '#0f1117' : '#f3f4f6', 0.65));
    root.setProperty('--text-faint', hexToRgbaString(isDark ? '#0f1117' : '#f3f4f6', 0.45));

    // Цвет окна: сам фон — это выбранный цвет, а карточки/панели/поля — его оттенки
    // (немного светлее для поднятых панелей, немного темнее для полей ввода),
    // чтобы вся иерархия поверхностей приложения оставалась читаемой при любом цвете.
    const bg = currentTheme.bgColor;
    const bgParts = hexToRgbParts(bg) || hexToRgbParts(DEFAULT_THEME.bgColor);
    const isLightBg = (bgParts.r * 299 + bgParts.g * 587 + bgParts.b * 114) / 1000 > 128;
    const raisedShift = isLightBg ? -4 : 4;
    const cardShift = isLightBg ? -7 : 7;
    // Поле ввода — мягкий оттенок цвета окна: на тёмной теме чуть светлее фона, но темнее карточки-секции
    // (раньше было темнее фона — «чёрное», потом светлее карточки — не отличалось от блока);
    // на светлой — чуть светлее фона. Всё считается от выбранного цвета окна.
    const inputShift = isLightBg ? 4 : 7;
    const borderShift = isLightBg ? -14 : 14;
    const borderSoftShift = isLightBg ? -9 : 8;
    // Цвет окна — это цвет шапки. Остальные оттенки смешиваются от базы, которая темнее шапки,
    // чтобы соотношение цветов осталось таким же, как было при #0f1117.
    const toBase = (v) => Math.max(0, Math.round((v - 10.2) / 0.96)).toString(16).padStart(2, '0');
    const base = isLightBg ? bg : '#' + [bgParts.r, bgParts.g, bgParts.b].map(toBase).join('');
    root.setProperty('--bg-app', base);
    root.setProperty('--bg-raised', bg);
    root.setProperty('--bg-card', shadeHex(base, cardShift));
    root.setProperty('--bg-input', shadeHex(base, inputShift));
    root.setProperty('--border', shadeHex(base, borderShift));
    root.setProperty('--border-soft', shadeHex(base, borderSoftShift));
    // Раньше эти оттенки (кнопки, аватарки-заглушки, боковая панель серверов) были
    // зашиты в CSS напрямую и не перекрашивались вместе с окном — теперь считаем их
    // тоже от выбранного цвета, поэтому перекрашивается действительно всё.
    root.setProperty('--bg-elevated', shadeHex(base, isLightBg ? -10 : 13));
    root.setProperty('--bg-elevated-hover', shadeHex(base, isLightBg ? -18 : 22));
    root.setProperty('--bg-sunken', shadeHex(base, isLightBg ? 9 : -6));
    root.setProperty('--border-strong', shadeHex(base, isLightBg ? -30 : 28));

    // Обновляем элементы настроек кастомизации, если панель уже отрисована.
    const picker = document.getElementById('theme-color-picker');
    const hexInput = document.getElementById('theme-color-hex');
    const textToggleBtn = document.getElementById('theme-text-toggle-btn');
    if (picker) picker.value = accent;
    if (hexInput) hexInput.value = accent;
    if (textToggleBtn) textToggleBtn.innerText = isDark ? 'Сделать текст белым' : 'Сделать текст чёрным';
    document.querySelectorAll('.theme-preset-btn').forEach(btn => {
        btn.classList.toggle('active', (btn.dataset.color || '').toLowerCase() === accent.toLowerCase());
    });

    const bgPicker = document.getElementById('theme-bg-color-picker');
    const bgHexInput = document.getElementById('theme-bg-color-hex');
    if (bgPicker) bgPicker.value = bg;
    if (bgHexInput) bgHexInput.value = bg;
    // Оверлей перекрашивается вместе с приложением
    if (typeof window.muteOverlayThemeChanged === 'function') window.muteOverlayThemeChanged();
}

// Сохраняет локально всегда, и на сервере — если пользователь вошёл в аккаунт
// (с небольшим дебаунсом, чтобы не долбить сервер на каждое движение цветового пикера).
// Показывает, реально ли сохранилось на аккаунте — раньше ошибка сохранения на сервере
// "проглатывалась" молча (только console.warn), и было не видно, что цвет не привязался
// к аккаунту, пока не перезайдёшь с другого устройства.
function setThemeSyncStatus(text, isError) {
    const hint = document.getElementById('theme-sync-hint');
    if (!hint) return;
    hint.textContent = text;
    hint.style.color = isError ? 'var(--danger)' : 'var(--text-faint)';
}

const THEME_SYNC_DEFAULT_HINT = 'Цвет темы сохраняется на этом устройстве и синхронизируется между устройствами, если вы вошли в аккаунт.';

function persistTheme(theme, { syncServer = true } = {}) {
    saveThemeToStorage(theme);
    if (!syncServer || !currentUser.token) return;
    if (themeSaveServerTimer) clearTimeout(themeSaveServerTimer);
    setThemeSyncStatus('Сохранение на аккаунте…', false);
    themeSaveServerTimer = setTimeout(async () => {
        try {
            const res = await authFetch('/auth/theme', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ accent: theme.accent, textMode: theme.textMode, bgColor: theme.bgColor })
            });
            if (!res.ok) {
                let message = 'Не удалось сохранить тему на аккаунте';
                try {
                    const data = await res.json();
                    if (data && data.error) message = data.error;
                } catch (e) { /* тело ответа не JSON — оставляем сообщение по умолчанию */ }
                if (res.status === 401) message = 'Сессия истекла — войдите заново, чтобы тема сохранялась на аккаунте';
                console.warn('[Внимание] Сервер отклонил сохранение темы:', message);
                setThemeSyncStatus(message, true);
                return;
            }
            setThemeSyncStatus('Сохранено на аккаунте ✓', false);
            setTimeout(() => setThemeSyncStatus(THEME_SYNC_DEFAULT_HINT, false), 2500);
        } catch (e) {
            console.warn('[Внимание] Не удалось синхронизировать тему с сервером (нет сети?):', e);
            setThemeSyncStatus('Нет соединения с сервером — тема сохранена только на этом устройстве', true);
        }
    }, 400);
}

function setThemeAccent(hex) {
    persistTheme({ ...currentTheme, accent: hex });
    applyTheme({ ...currentTheme, accent: hex });
}

function setThemeTextMode(mode) {
    persistTheme({ ...currentTheme, textMode: mode });
    applyTheme({ ...currentTheme, textMode: mode });
}

function setThemeBg(hex) {
    persistTheme({ ...currentTheme, bgColor: hex });
    applyTheme({ ...currentTheme, bgColor: hex });
}

function resetTheme() {
    persistTheme({ ...DEFAULT_THEME });
    applyTheme({ ...DEFAULT_THEME });
}

// Подтягивает актуальную тему с сервера (например, при входе на новом устройстве) и
// перезаписывает локальную копию, если на сервере что-то сохранено.
async function syncThemeFromServer() {
    if (!currentUser.token) return;
    try {
        const res = await authFetch('/auth/theme');
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.theme && (data.theme.accent || data.theme.textMode || data.theme.bgColor)) {
            const merged = {
                accent: parseColorInput(data.theme.accent) || currentTheme.accent,
                textMode: data.theme.textMode === 'dark' ? 'dark' : (data.theme.textMode === 'light' ? 'light' : currentTheme.textMode),
                bgColor: parseColorInput(data.theme.bgColor) || currentTheme.bgColor
            };
            saveThemeToStorage(merged);
            applyTheme(merged);
        }
    } catch (e) { /* нет сети — остаёмся с локальной темой */ }
}

// Применяем сохранённую тему сразу же, до входа в приложение, чтобы не было "мигания" стандартной темой.
applyTheme(loadThemeFromStorage() || DEFAULT_THEME);

const THEME_PRESETS = ['#517dda', '#22c55e', '#ef4444', '#f59e0b', '#06b6d4', '#ec4899', '#8b5cf6', '#f3f4f6'];
function renderThemePresets() {
    const container = document.getElementById('theme-presets');
    if (!container || container.childElementCount) return;
    THEME_PRESETS.forEach(color => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'theme-preset-btn';
        btn.style.background = color;
        btn.dataset.color = color;
        btn.title = color;
        btn.addEventListener('click', () => setThemeAccent(color));
        container.appendChild(btn);
    });
}

document.addEventListener('DOMContentLoaded', () => {
    renderThemePresets();
    applyTheme(currentTheme); // подсветить активный пресет/поля актуальным значением

    const picker = document.getElementById('theme-color-picker');
    const hexInput = document.getElementById('theme-color-hex');
    const errorEl = document.getElementById('theme-color-error');
    const resetBtn = document.getElementById('theme-reset-btn');
    const textToggleBtn = document.getElementById('theme-text-toggle-btn');

    if (picker) {
        picker.addEventListener('input', () => {
            if (errorEl) errorEl.style.display = 'none';
            setThemeAccent(picker.value);
        });
    }
    if (hexInput) {
        const tryApplyHex = () => {
            const parsed = parseColorInput(hexInput.value);
            if (!parsed) {
                if (errorEl) {
                    errorEl.textContent = 'Введите цвет в формате #RRGGBB или rgb(r, g, b)';
                    errorEl.style.display = 'block';
                }
                return;
            }
            if (errorEl) errorEl.style.display = 'none';
            setThemeAccent(parsed);
        };
        hexInput.addEventListener('change', tryApplyHex);
        hexInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryApplyHex(); });
    }
    if (resetBtn) resetBtn.addEventListener('click', resetTheme);
    if (textToggleBtn) {
        textToggleBtn.addEventListener('click', () => {
            setThemeTextMode(currentTheme.textMode === 'dark' ? 'light' : 'dark');
        });
    }

    const bgPicker = document.getElementById('theme-bg-color-picker');
    const bgHexInput = document.getElementById('theme-bg-color-hex');
    const bgErrorEl = document.getElementById('theme-bg-color-error');
    const bgResetBtn = document.getElementById('theme-bg-reset-btn');

    if (bgPicker) {
        bgPicker.addEventListener('input', () => {
            if (bgErrorEl) bgErrorEl.style.display = 'none';
            setThemeBg(bgPicker.value);
        });
    }
    if (bgHexInput) {
        const tryApplyBgHex = () => {
            const parsed = parseColorInput(bgHexInput.value);
            if (!parsed) {
                if (bgErrorEl) {
                    bgErrorEl.textContent = 'Введите цвет в формате #RRGGBB или rgb(r, g, b)';
                    bgErrorEl.style.display = 'block';
                }
                return;
            }
            if (bgErrorEl) bgErrorEl.style.display = 'none';
            setThemeBg(parsed);
        };
        bgHexInput.addEventListener('change', tryApplyBgHex);
        bgHexInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryApplyBgHex(); });
    }
    if (bgResetBtn) bgResetBtn.addEventListener('click', () => setThemeBg(DEFAULT_THEME.bgColor));
});
let selectedRoom = null; 

// Запоминаем последний открытый канал/сервер, чтобы после обновления страницы (F5)
// снова открылась та же вкладка, а не пустой экран без выбранного канала.
const LAST_ROOM_KEY = 'lastSelectedRoom';
function saveLastRoom(room) {
    try {
        if (room) localStorage.setItem(LAST_ROOM_KEY, room);
        else localStorage.removeItem(LAST_ROOM_KEY);
    } catch (e) { /* ignore */ }
}
function loadLastRoom() {
    try { return localStorage.getItem(LAST_ROOM_KEY); } catch (e) { return null; }
}
// Восстанавливаем только один раз за загрузку страницы — как только пользователь
// сам кликнет по какому-то каналу, автоматическое восстановление больше не нужно.
let lastRoomRestored = false;
function tryRestoreLastRoom() {
    if (lastRoomRestored || selectedRoom) return;
    const room = loadLastRoom();
    if (!room) return;
    const btn = document.querySelector(`[data-room="${CSS.escape(room)}"]`);
    if (!btn) return;
    lastRoomRestored = true;
    selectRoomButton(btn);
}

let localMediaStream = null; 
let rawAudioStream = null;
let isMuted = false;
let isDeafened = false;
let activeCalls = {};
let connectedUsers = {};
// Только что вышедшие участники: пока метка жива, запоздавшие события ('mute state', входящий
// звонок) НЕ имеют права снова добавить человека в список — раньше они «воскрешали» ушедшего.
const recentlyLeftPeers = new Map(); // peerId -> время метки
function markPeerLeft(peerId) { if (peerId) recentlyLeftPeers.set(peerId, Date.now()); }
function clearPeerLeft(peerId) { recentlyLeftPeers.delete(peerId); }
function isPeerRecentlyLeft(peerId) {
    const t = recentlyLeftPeers.get(peerId);
    if (t === undefined) return false;
    if (Date.now() - t > 20000) { recentlyLeftPeers.delete(peerId); return false; }
    return true;
}
const roomUserCounts = {}; 
let remoteAnalysers = {}; 
let remoteGainNodes = {}; 
// Громкость звука демонстрации по каждому собеседнику (в процентах, 0-150).
// Персистится в localStorage, чтобы настройка не сбрасывалась между заходами.
let demoVolumes = {};
try {
    const savedDemoVolumes = JSON.parse(localStorage.getItem('demoVolumes') || '{}');
    if (savedDemoVolumes && typeof savedDemoVolumes === 'object') demoVolumes = savedDemoVolumes;
} catch (e) { /* ignore */ }
let demoVolumesSaveTimer = null;
function saveDemoVolumes() {
    if (demoVolumesSaveTimer) clearTimeout(demoVolumesSaveTimer);
    demoVolumesSaveTimer = setTimeout(() => {
        demoVolumesSaveTimer = null;
        try { localStorage.setItem('demoVolumes', JSON.stringify(demoVolumes)); } catch (e) { /* ignore */ }
    }, 250);
}

let audioContext = null;
let analyserNode = null;
let gateThreshold = -45;
let micMonitorGain = null;
let micMonitorEnabled = false;


// ---------- Граф обработки своего микрофона ----------
// sourceNode — узел на "сырой" (необработанный) поток с микрофона. От него отдельно
// отходит analyserNode (для индикатора уровня и Voice Gate), поэтому анализ громкости
// продолжает работать ВСЕГДА, даже когда сам микрофон выключен Voice Gate'ом/мьютом —
// раньше анализатор слушал тот же трек, который выключался гейтом, из-за чего после
// падения громкости в тишину уровень намертво зависал на нуле и гейт больше никогда
// не открывался сам собой.
// Дальше сырой сигнал идёт через свой gain-узел громкости микрофона (micGainNode)
// в MediaStreamDestination — и уже этот, обработанный, трек (processedTrack)
// реально уходит собеседникам и включается/выключается Voice Gate'ом и кнопкой
// "Микрофон".
let sourceNode = null;
let micGainNode = null;
let destinationNode = null;
let processedTrack = null;
let micVolume = 1; // 0..2 (0%..200%), усиление своего микрофона перед отправкой

// ---------- Изменение голоса («Девчачий голос») ----------
// Между громкостью микрофона (micGainNode) и исходящим треком стоит узел voiceOutNode.
// Когда изменение голоса выключено, micGainNode подключён к нему напрямую; когда включено —
// сигнал идёт через AudioWorklet-питчшифтер (поднимает высоту голоса в реальном времени)
// и пару фильтров (срезаем «грудные» низы, чуть подсвечиваем верха), и уже потом уходит
// собеседникам и в самопрослушивание. Анализатор уровня/Voice Gate сидит на сыром
// источнике и от эффекта не зависит.
// Питчшифтер — классическая схема «две линии задержки с плавным кроссфейдом»: точка чтения
// движется по кольцевому буферу быстрее точки записи (ratio > 1 → выше по тону), а две
// точки, сдвинутые на полокна, перекрываются окном Ханна, чтобы не было щелчков на стыках.
const VOICE_CHANGER_PROCESSOR_NAME = 'mute-voice-changer';
const VOICE_CHANGER_PROCESSOR_CODE = `
class MuteVoiceChangerProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
        return [{ name: 'ratio', defaultValue: 1.335, minValue: 0.5, maxValue: 2.5, automationRate: 'k-rate' }];
    }
    constructor() {
        super();
        this._size = 16384;                 // степень двойки, с запасом больше окна
        this._mask = this._size - 1;
        this._buf = new Float32Array(this._size);
        this._w = 0;                        // позиция записи
        this._win = Math.max(64, Math.min(this._size / 2 - 8, Math.round(sampleRate * 0.045)));
        this._phase = 0;                    // 0..1, положение первой линии задержки
    }
    process(inputs, outputs, parameters) {
        const output = outputs[0];
        if (!output || !output.length) return true;
        const out = output[0];
        const inp = inputs[0] && inputs[0][0];
        const ratio = parameters.ratio[0];
        const win = this._win, buf = this._buf, mask = this._mask;
        const step = (ratio - 1) / win;
        let w = this._w, phase = this._phase;
        for (let i = 0; i < out.length; i++) {
            buf[w] = inp ? inp[i] : 0;

            let p2 = phase + 0.5;
            if (p2 >= 1) p2 -= 1;
            const g1 = 0.5 - 0.5 * Math.cos(6.283185307179586 * phase);
            const g2 = 0.5 - 0.5 * Math.cos(6.283185307179586 * p2);

            const pos1 = w - (phase * win + 1);
            const i1 = Math.floor(pos1), f1 = pos1 - i1;
            const s1 = buf[i1 & mask] + (buf[(i1 + 1) & mask] - buf[i1 & mask]) * f1;

            const pos2 = w - (p2 * win + 1);
            const i2 = Math.floor(pos2), f2 = pos2 - i2;
            const s2 = buf[i2 & mask] + (buf[(i2 + 1) & mask] - buf[i2 & mask]) * f2;

            out[i] = s1 * g1 + s2 * g2;

            w = (w + 1) & mask;
            phase -= step;
            if (phase < 0) phase += 1;
            else if (phase >= 1) phase -= 1;
        }
        // Остальные каналы (если вход стерео) просто копируем — дальше всё равно моно.
        for (let c = 1; c < output.length; c++) output[c].set(out);
        this._w = w;
        this._phase = phase;
        return true;
    }
}
registerProcessor('${VOICE_CHANGER_PROCESSOR_NAME}', MuteVoiceChangerProcessor);
`;
const VOICE_CHANGER_DEFAULT_SEMITONES = 5;   // «девчачий» голос по умолчанию
const VOICE_CHANGER_MIN_SEMITONES = -10;
const VOICE_CHANGER_MAX_SEMITONES = 10;
let voiceChangerEnabled = false;
let voiceChangerSemitones = VOICE_CHANGER_DEFAULT_SEMITONES;
let voiceOutNode = null;        // выход «после эффекта» → исходящий трек и самопрослушивание
let voiceChain = null;          // { node, highpass, shelf } пока эффект включён
let voiceChangerApplyId = 0;    // защита от гонок при быстром переключении
let voiceChangerModulePromise = null;

function semitonesToRatio(st) { return Math.pow(2, st / 12); }

function ensureVoiceChangerModule(ctx) {
    if (!voiceChangerModulePromise) {
        const blob = new Blob([VOICE_CHANGER_PROCESSOR_CODE], { type: 'application/javascript' });
        const blobUrl = URL.createObjectURL(blob);
        voiceChangerModulePromise = ctx.audioWorklet.addModule(blobUrl).catch(err => {
            voiceChangerModulePromise = null;
            throw err;
        });
    }
    return voiceChangerModulePromise;
}

function disposeVoiceChain() {
    if (!voiceChain) return;
    Object.values(voiceChain).forEach(n => { try { n.disconnect(); } catch (e) { /* ignore */ } });
    voiceChain = null;
}

// Собирает маршрут micGainNode → (эффект) → voiceOutNode под текущую настройку.
// Можно вызывать в любой момент, в том числе посреди звонка: трек и его подключение
// к собеседникам не пересоздаются, меняется только путь сигнала внутри графа.
async function applyVoiceChanger() {
    const myId = ++voiceChangerApplyId;
    const ctx = audioContext, inNode = micGainNode, outNode = voiceOutNode;
    if (!ctx || !inNode || !outNode) return;

    disposeVoiceChain();
    try { inNode.disconnect(); } catch (e) { /* ignore */ }

    if (voiceChangerEnabled && ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        try {
            await ensureVoiceChangerModule(ctx);
            if (myId !== voiceChangerApplyId || micGainNode !== inNode) return; // пришёл более свежий вызов
            const node = new AudioWorkletNode(ctx, VOICE_CHANGER_PROCESSOR_NAME, {
                numberOfInputs: 1,
                numberOfOutputs: 1,
                outputChannelCount: [1]
            });
            node.parameters.get('ratio').value = semitonesToRatio(voiceChangerSemitones);

            const highpass = ctx.createBiquadFilter();
            highpass.type = 'highpass';
            highpass.frequency.value = 130;
            const shelf = ctx.createBiquadFilter();
            shelf.type = 'highshelf';
            shelf.frequency.value = 3200;
            shelf.gain.value = 3;
            // Кроссфейд двух линий задержки чуть «проседает» по громкости (около -3 дБ) —
            // компенсируем, чтобы с эффектом голос не звучал тише, чем без него.
            const makeup = ctx.createGain();
            makeup.gain.value = 1.3;

            inNode.connect(node);
            node.connect(highpass);
            highpass.connect(shelf);
            shelf.connect(makeup);
            makeup.connect(outNode);
            voiceChain = { node, highpass, shelf, makeup };
            return;
        } catch (e) {
            console.warn('[Голос] Не удалось включить изменение голоса, отправляем как есть:', e);
        }
    }
    if (myId !== voiceChangerApplyId || micGainNode !== inNode) return;
    try { inNode.connect(outNode); } catch (e) { /* ignore */ }
}


// ---------- Пункт оптимизации №5: RMS-метр громкости через AudioWorklet ----------
// Раньше уровень/RMS считался опросом AnalyserNode из setInterval в ГЛАВНОМ потоке —
// это обычный JS-код, который конкурирует за время с рендерингом интерфейса и вообще
// со всем остальным JS в вкладке. AudioWorkletProcessor считает RMS прямо в отдельном,
// приоритетном аудио-потоке (вне главного потока), и просто шлёт уже готовое число (дБ)
// через MessagePort примерно раз в 50мс — на главном потоке остаётся только обработать
// готовое значение, а не крутить сам цикл опроса и не трогать WebAudio API из JS-тика.
// Если AudioWorklet почему-то недоступен (старый браузер, небезопасный контекст без
// HTTPS и т.п.) — откатываемся на прежний способ через AnalyserNode + setInterval,
// чтобы Voice Gate и индикаторы "говорит" не переставали работать вообще.
const RMS_METER_PROCESSOR_NAME = 'mute-rms-meter';
const RMS_METER_PROCESSOR_CODE = `
class MuteRmsMeterProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this._sumSquares = 0;
        this._count = 0;
        // ~50мс на один отчёт, независимо от sampleRate конкретного устройства.
        this._samplesPerReport = Math.max(1, Math.round(sampleRate * 0.05));
        this._off = false;
        // Команда с главного потока: { reportMs } — как часто слать отчёт; 0 — совсем не
        // считать и не слать. Используется ТОЛЬКО для метров чужих участников (они нужны
        // лишь для свечения "говорит"); метр собственного микрофона (гейт) не трогается.
        this.port.onmessage = (e) => {
            const ms = e.data && e.data.reportMs;
            if (typeof ms !== 'number') return;
            this._off = ms <= 0;
            if (ms > 0) this._samplesPerReport = Math.max(1, Math.round(sampleRate * ms / 1000));
            this._sumSquares = 0;
            this._count = 0;
        };
    }
    process(inputs) {
        if (this._off) return true; // метр выключен — вообще ничего не считаем
        const input = inputs[0];
        if (input && input.length > 0) {
            const channel = input[0];
            for (let i = 0; i < channel.length; i++) {
                const s = channel[i];
                this._sumSquares += s * s;
                this._count++;
            }
            if (this._count >= this._samplesPerReport) {
                const rms = Math.sqrt(this._sumSquares / this._count);
                const db = rms > 0 ? 20 * Math.log10(rms) : -100;
                this.port.postMessage(db);
                this._sumSquares = 0;
                this._count = 0;
            }
        }
        // true — не даём браузеру решить, что процессор больше не нужен, даже если
        // на входе временная тишина.
        return true;
    }
}
registerProcessor('${RMS_METER_PROCESSOR_NAME}', MuteRmsMeterProcessor);
`;
let rmsWorkletModulePromise = null;
function ensureRmsWorkletModule(ctx) {
    if (!rmsWorkletModulePromise) {
        const blob = new Blob([RMS_METER_PROCESSOR_CODE], { type: 'application/javascript' });
        const blobUrl = URL.createObjectURL(blob);
        rmsWorkletModulePromise = ctx.audioWorklet.addModule(blobUrl)
            .catch(err => {
                // Не застреваем навсегда с отклонённым промисом — даём шанс попробовать
                // ещё раз при следующем вызове (например, после смены/пересоздания контекста).
                rmsWorkletModulePromise = null;
                throw err;
            });
    }
    return rmsWorkletModulePromise;
}
// Создаёт узел-метр громкости: AudioWorkletNode, если доступен, иначе — AnalyserNode
// как раньше. Помечаем узел флагом __isWorklet, чтобы код выше по стеку знал, как
// именно с ним работать (событие port.onmessage vs опрос по таймеру).
async function createLevelMeterNode(ctx) {
    if (ctx.audioWorklet) {
        try {
            await ensureRmsWorkletModule(ctx);
            const node = new AudioWorkletNode(ctx, RMS_METER_PROCESSOR_NAME);
            node.__isWorklet = true;
            return node;
        } catch (e) {
            console.warn('[AudioWorklet] Не удалось создать метр громкости, откатываемся на AnalyserNode:', e);
        }
    }
    const node = ctx.createAnalyser();
    // 256 вместо 1024 — для RMS-гейта частотное разрешение не нужно, а точности по
    // времени с запасом хватает; буфер и вычисления в 4 раза легче (см. фолбэк-цикл).
    node.fftSize = 256;
    node.smoothingTimeConstant = 0.2;
    node.__isWorklet = false;
    return node;
}

// ---------- Voice Gate: реально отключает передачу микрофона при тишине/фоновом шуме ----------
// Лёгкая реализация на AnalyserNode (без тяжёлых ML-моделей шумоподавления):
// - openThreshold — громкость, выше которой канал точно открыт;
// - closeThreshold — чуть ниже (гистерезис), чтобы гейт не "дребезжал" на границе порога;
// - hangover — короткая задержка перед закрытием, чтобы не обрезать хвосты слов.
let gateEnabled = true;
let gateOpen = true;
let gateCloseTimer = null;
let micLastLevelAt = Date.now(); // когда метр уровня микрофона присылал данные в последний раз (для самовосстановления)
const GATE_HYSTERESIS_DB = 4;
// Раньше было жёстко зашито 300 мс — теперь регулируется ползунком в настройках
// (задержка перед тем, как гейт снова закроется/перестанет передавать после того,
// как вы замолчали; ползунок называется в интерфейсе "Задержка закрытия гейта").
let gateHangoverMs = 300;

// ---------- Рация (push-to-talk) ----------
// Включена: микрофон передаёт звук только пока удерживается назначенная клавиша
// (Voice Gate при этом не участвует). Небольшая задержка после отпускания — чтобы
// не обрезать конец слова.
const netQualityByPeer = {};   // peerId -> { level, title } (см. «Качество связи» ниже)
// Своя точка качества связи — пинг до сервера (объявлено здесь, рядом с netQualityByPeer, чтобы
// строка списка участников могла обратиться к ним в любой момент без TDZ).
const SELF_PING_TITLE_WAIT = 'Ваш пинг до сервера: измеряется…';
let selfNetQuality = { level: 'unknown', title: SELF_PING_TITLE_WAIT };
const selfPingSamples = [];
let selfPollScheduled = false;
let pttEnabled = false;
let pttHeld = false;
let pttReleaseTimer = null;
const PTT_RELEASE_DELAY_MS = 250;

// Единое правило «микрофон сейчас передаёт»: учитывает мьют/дефен, рацию и гейт.
// Модератор забрал у нас доступ к микрофону (см. событие 'mic access changed').
var micAccessRevoked = false;
function micShouldTransmit() {
    if (micAccessRevoked || !appMicAllowed() || isMuted || isDeafened) return false;
    if (pttEnabled) return pttHeld;
    return !gateEnabled || gateOpen;
}

function pttSet(down) {
    if (!pttEnabled) return;
    if (down) {
        if (pttReleaseTimer) { clearTimeout(pttReleaseTimer); pttReleaseTimer = null; }
        if (!pttHeld) { pttHeld = true; applyGateToMicTrack(); }
    } else {
        if (!pttHeld || pttReleaseTimer) return;
        pttReleaseTimer = setTimeout(() => {
            pttReleaseTimer = null;
            pttHeld = false;
            applyGateToMicTrack();
        }, PTT_RELEASE_DELAY_MS);
    }
}

// ---------- Настройки звука: сохранение между заходами ----------
const AUDIO_SETTINGS_KEY = 'mute:audioSettings';
function loadAudioSettings() {
    try {
        const raw = localStorage.getItem(AUDIO_SETTINGS_KEY);
        return raw ? JSON.parse(raw) : {};
    } catch (e) { return {}; }
}
function saveAudioSettings(patch) {
    try {
        const merged = Object.assign(loadAudioSettings(), patch);
        localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(merged));
    } catch (e) { /* ignore */ }
}

// ---------- Настройки видео: качество демонстрации экрана и камеры ----------
// По умолчанию 720p/30fps — компромисс между качеством картинки и нагрузкой на CPU при
// кодировании видео. Более высокие пресеты (вплоть до 4K/30 и 2K/60) доступны в настройках,
// но выбираются осознанно, а не включены по умолчанию, чтобы не грузить процессор всем
// без разбора.
const VIDEO_QUALITY_PRESETS = {
    '720p30': { width: 1280, height: 720, frameRate: 30 },
    '720p60': { width: 1280, height: 720, frameRate: 60 },
    '1080p30': { width: 1920, height: 1080, frameRate: 30 },
    '1080p60': { width: 1920, height: 1080, frameRate: 60 }
};
const VIDEO_SETTINGS_KEY = 'mute:videoSettings';
function loadVideoSettings() {
    try {
        const raw = localStorage.getItem(VIDEO_SETTINGS_KEY);
        const data = raw ? JSON.parse(raw) : {};
        // Максимум теперь Full HD: сохранённые раньше 2K/4K сами заменяются на 1080p с тем же FPS.
        ['screenQuality', 'cameraQuality'].forEach((k) => {
            const m = /^(\d+)p(\d+)$/.exec(data[k] || '');
            if (m && Number(m[1]) > 1080) data[k] = '1080p' + (m[2] === '60' ? '60' : '30');
        });
        return data;
    } catch (e) { return {}; }
}
function saveVideoSettings(patch) {
    try {
        const merged = Object.assign(loadVideoSettings(), patch);
        localStorage.setItem(VIDEO_SETTINGS_KEY, JSON.stringify(merged));
    } catch (e) { /* ignore */ }
}
function getScreenQualityPreset() {
    const saved = loadVideoSettings().screenQuality;
    return VIDEO_QUALITY_PRESETS[saved] || VIDEO_QUALITY_PRESETS['720p30'];
}
function getCameraQualityPreset() {
    const saved = loadVideoSettings().cameraQuality;
    return VIDEO_QUALITY_PRESETS[saved] || VIDEO_QUALITY_PRESETS['720p30'];
}
(function applySavedVideoSettings() {
    const saved = loadVideoSettings();
    if (screenQualitySelect) screenQualitySelect.value = saved.screenQuality || '720p30';
    if (cameraQualitySelect) cameraQualitySelect.value = saved.cameraQuality || '720p30';
    if (videoCodecSelect) videoCodecSelect.value = saved.videoCodec === 'auto' ? 'auto' : 'h264';
})();
if (videoCodecSelect) {
    videoCodecSelect.addEventListener('change', () => {
        saveVideoSettings({ videoCodec: videoCodecSelect.value });
        showToast('Кодек применится к новым соединениям: перезайди в канал.', 5000);
    });
}
if (screenQualitySelect) {
    screenQualitySelect.addEventListener('change', () => {
        saveVideoSettings({ screenQuality: screenQualitySelect.value });
    });
}
if (cameraQualitySelect) {
    cameraQualitySelect.addEventListener('change', () => {
        saveVideoSettings({ cameraQuality: cameraQualitySelect.value });
    });
}

// ---------- Локальная громкость каждого собеседника (только у себя) ----------
// Хранится по нику, а не по peerId — peerId у человека новый при каждом заходе,
// а ник стабилен, поэтому громкость, выставленная один раз, не сбрасывается.
const REMOTE_VOLUME_STORAGE_KEY = 'mute:remoteVolumes';
let remoteVoiceGainNodes = {};
let remoteAudioSources = {};
let remoteDemoAudioSources = {};
// Значения держим в памяти: раньше gain считался из localStorage, а запись туда шла с отложкой
// 250 мс — из-за этого громкость собеседника менялась с задержкой (и «догоняла» только когда
// перестаёшь двигать ползунок). Теперь память обновляется мгновенно, на диск пишем позже.
let remoteVolumesCache = null;
function loadRemoteVolumes() {
    if (remoteVolumesCache) return remoteVolumesCache;
    try {
        const raw = localStorage.getItem(REMOTE_VOLUME_STORAGE_KEY);
        remoteVolumesCache = raw ? (JSON.parse(raw) || {}) : {};
    } catch (e) { remoteVolumesCache = {}; }
    return remoteVolumesCache;
}
// Максимум громкости собеседника — 200% (раньше было 500%, ранее сохранённые значения выше обрезаются).
const REMOTE_VOLUME_MAX = 200;
function getRemoteVolumePercent(username) {
    const all = loadRemoteVolumes();
    const key = username || '';
    const v = (key in all) ? Number(all[key]) : 100;
    return Math.min(REMOTE_VOLUME_MAX, Math.max(0, Number.isFinite(v) ? v : 100));
}
// Участник «беззвучен» для нас: заглушен вручную или громкость на нуле.
function isRemoteSilenced(username) {
    return isRemoteLocallyMuted(username) || getRemoteVolumePercent(username) <= 0;
}
const SPEAKER_OFF_ICON_SVG = `<svg viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"></polygon><line x1="16" y1="9" x2="22" y2="15"></line><line x1="22" y1="9" x2="16" y2="15"></line></svg>`;
// Обновляет у всех участников значок «динамик с крестиком» у аватарки и затемнение строки.
function refreshLocalMuteUi() {
    Object.keys(connectedUsers || {}).forEach((id) => {
        if (id === myPeerId) return;
        const u = connectedUsers[id];
        const silenced = !!(u && u.username && isRemoteSilenced(u.username));
        const badge = document.getElementById(`local-badge-${id}`);
        if (badge) badge.classList.toggle('visible', silenced);
        const av = document.getElementById(`avatar-${id}`);
        const holder = av && av.closest('.voice-user-row, .call-strip-item');
        if (holder) holder.classList.toggle('local-muted', silenced);
    });
}
let remoteVolumeSaveTimer = null;
function saveRemoteVolume(username, percent) {
    const all = loadRemoteVolumes();
    all[username || ''] = percent; // сразу в память — gain читает отсюда
    if (remoteVolumeSaveTimer) clearTimeout(remoteVolumeSaveTimer);
    remoteVolumeSaveTimer = setTimeout(() => {
        remoteVolumeSaveTimer = null;
        try { localStorage.setItem(REMOTE_VOLUME_STORAGE_KEY, JSON.stringify(all)); } catch (e) {}
    }, 250);
}

// Заглушить участника только для себя (хранится на устройстве по нику).
const REMOTE_MUTE_STORAGE_KEY = 'mute:remoteMuted';
function loadRemoteMutes() {
    try { return JSON.parse(localStorage.getItem(REMOTE_MUTE_STORAGE_KEY) || '{}') || {}; } catch (e) { return {}; }
}
function isRemoteLocallyMuted(username) {
    return !!loadRemoteMutes()[username || ''];
}
function setRemoteLocallyMuted(username, muted) {
    try {
        const all = loadRemoteMutes();
        if (muted) all[username || ''] = true; else delete all[username || ''];
        localStorage.setItem(REMOTE_MUTE_STORAGE_KEY, JSON.stringify(all));
    } catch (e) { /* ignore */ }
}
// Итоговая громкость голоса участника: 0 при дефене или локальном мьюте, иначе выставленная.
function remoteGainValue(username) {
    return (isDeafened || isRemoteLocallyMuted(username) || isUserMicRevoked(username)) ? 0 : volumePercentToGain(getRemoteVolumePercent(username));
}

// Ползунок громкости собеседника — по ощущаемой громкости, а не по амплитуде. Раньше gain был
// равен процентам (200% = ×2 = всего +6 дБ), и на слух 100% и 200% почти не отличались.
// Человеку «в два раза громче» соответствуют примерно +10 дБ, поэтому gain = (процент/100)^1,66:
// 200% ≈ +10 дБ, 300% ≈ +16 дБ, 500% ≈ +23 дБ, 50% ≈ −10 дБ. 100% по-прежнему без изменений.
const VOLUME_CURVE_EXP = Math.log2(Math.pow(10, 10 / 20));
function volumePercentToGain(percent) {
    const p = Math.max(0, Number(percent) || 0) / 100;
    return p <= 0 ? 0 : Math.pow(p, VOLUME_CURVE_EXP);
}
function volumePercentToDbLabel(percent) {
    const g = volumePercentToGain(percent);
    if (g <= 0) return '−∞ дБ';
    const db = Math.round(20 * Math.log10(g));
    return (db > 0 ? '+' : db < 0 ? '−' : '') + Math.abs(db) + ' дБ';
}

// Мягкий ограничитель на выходе голосов. При усилении сигнал собеседника (он уже нормализован
// его браузером) упирался в 0 дБ и жёстко клиппировался — громче не становилось, только хрипело.
// Линейно до 0,6, выше — плавное сжатие пиков (без авто-усиления, как у DynamicsCompressor).
let remoteVoiceBus = null;
let remoteVoiceBusCtx = null;
function getRemoteVoiceBus() {
    if (!audioContext) return null;
    if (remoteVoiceBus && remoteVoiceBusCtx === audioContext) return remoteVoiceBus;
    try {
        const shaper = audioContext.createWaveShaper();
        const N = 2048, knee = 0.6, curve = new Float32Array(N);
        for (let i = 0; i < N; i++) {
            const x = (i / (N - 1)) * 2 - 1, a = Math.abs(x);
            curve[i] = Math.sign(x) * (a <= knee ? a : knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee)));
        }
        shaper.curve = curve;
        shaper.oversample = '2x';
        shaper.connect(audioContext.destination);
        remoteVoiceBus = shaper;
        remoteVoiceBusCtx = audioContext;
        return shaper;
    } catch (e) { return null; }
}

// Применяет громкость к голосу: и к конкретному peerId, и ко ВСЕМ соединениям с тем же ником
// (например, зависшее старое соединение после перезахода или второе устройство) — раньше
// менялся только один узел, и «не тот» продолжал играть со старой громкостью.
function applyRemoteVoiceGains(username, peerId) {
    Object.keys(remoteVoiceGainNodes).forEach((pid) => {
        const node = remoteVoiceGainNodes[pid];
        if (!node) return;
        const un = (connectedUsers[pid] && connectedUsers[pid].username) || '';
        if (pid === peerId || (username && un === username)) node.gain.value = remoteGainValue(un || username || '');
    });
}
function setRemoteVolumeForUser(username, percent, peerId) {
    saveRemoteVolume(username, percent);
    applyRemoteVoiceGains(username, peerId);
    refreshLocalMuteUi();
    try { if (audioContext && audioContext.state === 'suspended') audioContext.resume().catch(() => {}); } catch (e) {}
}
// Участнику забрали микрофон — его звук не воспроизводим (на случай, если его клиент всё равно шлёт аудио).
function isUserMicRevoked(username) {
    if (!username || typeof connectedUsers === 'undefined') return false;
    return Object.values(connectedUsers || {}).some(u => u && u.username === username && u.micRevoked);
}

(function applySavedAudioSettings() {
    const saved = loadAudioSettings();
    if (typeof saved.gateThreshold === 'number') gateThreshold = saved.gateThreshold;
    if (typeof saved.gateEnabled === 'boolean') gateEnabled = saved.gateEnabled;
    if (typeof saved.gateHangoverMs === 'number') gateHangoverMs = saved.gateHangoverMs;
    if (typeof saved.pttEnabled === 'boolean') pttEnabled = saved.pttEnabled;
    if (typeof saved.micVolume === 'number') micVolume = saved.micVolume;
    if (typeof saved.noiseSuppression === 'boolean' && noiseCheck) noiseCheck.checked = saved.noiseSuppression;
    if (typeof saved.echoCancellation === 'boolean' && echoCheck) echoCheck.checked = saved.echoCancellation;
    if (typeof saved.agc === 'boolean' && agcCheck) agcCheck.checked = saved.agc;
    if (typeof saved.voiceChangerEnabled === 'boolean') voiceChangerEnabled = saved.voiceChangerEnabled;
    if (typeof saved.voiceChangerSemitones === 'number') {
        voiceChangerSemitones = Math.min(VOICE_CHANGER_MAX_SEMITONES, Math.max(VOICE_CHANGER_MIN_SEMITONES, Math.round(saved.voiceChangerSemitones)));
    }
    if (gateEnabledCheck) gateEnabledCheck.checked = gateEnabled;
    if (gateHangoverSlider) gateHangoverSlider.value = gateHangoverMs;
    if (gateHangoverValueDisplay) gateHangoverValueDisplay.innerText = `${gateHangoverMs} мс`;
    if (thresholdSlider) thresholdSlider.value = gateThreshold;
    if (thresholdValueDisplay) thresholdValueDisplay.innerText = `${gateThreshold} дБ`;
    if (thresholdIndicator) thresholdIndicator.style.left = `${((gateThreshold + 70) / 60) * 100}%`;
    if (micVolumeSlider) micVolumeSlider.value = Math.round(micVolume * 100);
    if (micVolumeValueDisplay) micVolumeValueDisplay.innerText = `${Math.round(micVolume * 100)}%`;
    updateGateControlsDisabled();
})();

// Порог и задержка гейта имеют смысл только когда сам гейт включён — при
// выключенном чекбоксе визуально гасим эти два контрола (см. .control-group-disabled)
// и выставляем им disabled, а не просто прячем, чтобы было видно, что они есть,
// но сейчас не участвуют в работе.
function updateGateControlsDisabled() {
    const disabled = (gateEnabledCheck ? !gateEnabledCheck.checked : false) || pttEnabled;
    if (thresholdSlider) thresholdSlider.disabled = disabled;
    if (gateHangoverSlider) gateHangoverSlider.disabled = disabled;
    const thresholdGroup = document.getElementById('gate-threshold-group');
    const hangoverGroup = document.getElementById('gate-hangover-group');
    if (thresholdGroup) thresholdGroup.classList.toggle('control-group-disabled', disabled);
    if (hangoverGroup) hangoverGroup.classList.toggle('control-group-disabled', disabled);
}

// ---------- Звуковые уведомления (сообщение / вход / выход из комнаты) ----------
// Все три звука сделаны из одного и того же исходного колокольчика (mp3, который
// прислал пользователь): звук нарезан, обрезана тишина, и для входа/выхода собраны
// две разные короткие мелодии из двух нот на разной высоте — вход звучит выше и
// "восходяще", выход — ниже и "нисходяще", чтобы их легко было отличить на слух.
// Звуки встроены прямо в код как base64 (data URI), поэтому работают без отдельных
// файлов и без обращения к серверу.

// Встроенные звуки — собственный набор в духе современных мессенджеров (синтезированы, не записи):
// мягкие «капли» с быстрым скольжением высоты, пары нот вверх/вниз для входа/выхода и включения/выключения,
// колокольчик для упоминания и демонстрации. Для мьюта, дефена и демонстрации есть отдельные звуки на
// «включить» и «выключить» (unmute/undeafen/screenshareEnd); их громкость, свой файл и включение по
// каналам общие с основным звуком (см. SOUND_ALIAS).
//
// Звуки лежат ОТДЕЛЬНЫМИ файлами в папке /sounds (MP3, около 185 КБ всего), а не вшиты в скрипт строками
// base64 (это было ~1.2 МБ внутри script.js, которые браузер разбирал при каждой загрузке). Файлы
// скачиваются один раз и кэшируются надолго; при замене файла поднимите SOUNDS_VERSION, чтобы
// браузеры взяли новую версию. Звук начала созвона — мелодия около 10 секунд (три повтора фразы).
const SOUNDS_VERSION = 2;

// ---------- Наборы звуков ----------
// Звуки сгруппированы в наборы. Встроенные лежат в /sounds/<набор>/<звук>.mp3:
//   «Базовый» — новые мягкие синтезированные звуки (по умолчанию);
//   «Рофло»   — прежние звуки приложения.
// Свои наборы пользователь создаёт сам и загружает в них файлы; они хранятся в IndexedDB
// (там лимит куда больше, чем у localStorage), а пустые слоты своего набора играют из «Базового».
const SOUND_KEYS = ['message', 'mention', 'join', 'leave', 'mute', 'unmute', 'deafen', 'undeafen', 'screenshare', 'screenshareEnd', 'callstart'];
const BUILTIN_SOUND_PRESETS = [
    { id: 'basic', name: 'Базовый' },
    { id: 'rofl', name: 'Рофло' }
];
const DEFAULT_SOUND_PRESET = 'basic';
const SOUND_PRESET_KEY = 'mute:soundPreset';
const builtinSoundUrl = (presetId, name) => `/sounds/${presetId}/${name}.mp3?v=${SOUNDS_VERSION}`;

let soundCustomPresets = [];      // [{ id, name, sounds: { ключ: Blob }, names: { ключ: имя файла } }]
let soundCustomUrls = {};         // object URL файлов активного своего набора
const soundLabelRefreshers = [];  // функции обновления подписей в строках звуков

function getActiveSoundPresetId() {
    try { return localStorage.getItem(SOUND_PRESET_KEY) || DEFAULT_SOUND_PRESET; } catch (e) { return DEFAULT_SOUND_PRESET; }
}
// Активный набор. Если выбран свой, но он ещё не загрузился из IndexedDB (или удалён) — временно «Базовый».
function getActiveSoundPreset() {
    const id = getActiveSoundPresetId();
    const builtin = BUILTIN_SOUND_PRESETS.find((x) => x.id === id);
    if (builtin) return { id: builtin.id, name: builtin.name, custom: false };
    const own = soundCustomPresets.find((x) => x.id === id);
    if (own) return { id: own.id, name: own.name, custom: true, sounds: own.sounds || {}, names: own.names || {}, ref: own };
    return { id: DEFAULT_SOUND_PRESET, name: BUILTIN_SOUND_PRESETS[0].name, custom: false };
}
function refreshAllSoundLabels() { soundLabelRefreshers.forEach((fn) => { try { fn(); } catch (e) {} }); }

// Для «выключить»-звуков (unmute/undeafen/screenshareEnd) у своего набора может быть отдельный файл.
const SOUND_ALT = { mute: 'unmute', deafen: 'undeafen', screenshare: 'screenshareEnd' };

const notifyAudioCache = {};
const activeNotifyAudio = {};
// Отдельно отслеживаем предпросмотр из настроек, чтобы кнопка могла остановить
// именно свой тестовый звук, не затрагивая реальные уведомления приложения.
const activePreviewAudio = {};

function trackNotifyAudio(key, audio) {
    if (!activeNotifyAudio[key]) activeNotifyAudio[key] = new Set();
    activeNotifyAudio[key].add(audio);
    const cleanup = () => activeNotifyAudio[key]?.delete(audio);
    audio.addEventListener('ended', cleanup, { once: true });
    audio.addEventListener('error', cleanup, { once: true });
}

function stopNotifySound(key) {
    const set = activeNotifyAudio[key];
    if (!set) return;
    for (const audio of Array.from(set)) {
        try { audio.pause(); audio.currentTime = 0; } catch (e) {}
        set.delete(audio);
    }
}


// ---------- Настройки звука уведомлений: громкость + свой файл (для каждого типа) ----------
// Хранится отдельно от NOTIFY_SETTINGS_KEY звука микрофона/видео, чтобы не смешивать
// разные по смыслу настройки в одном объекте. custom*Sound — data URI (base64),
// который пользователь загрузил сам, вместо встроенного звука.
// Изначально свой звук можно было загрузить только для сообщений — теперь то же самое
// доступно и для звуков входа/выхода из голосового канала.
const NOTIFY_SETTINGS_KEY = 'mute:notifySettings';

// Стартовые громкости снижены (звуки уведомлений, плейлист, саундпад). Чтобы это почувствовали и те,
// у кого ползунки стоят на старых значениях по умолчанию, один раз сбрасываем ровно такие значения
// на новые. Всё, что менялось вручную, не трогаем.
(function migrateVolumeDefaultsV2() {
    const FLAG = 'mute:volumeDefaultsV2';
    try {
        if (localStorage.getItem(FLAG)) return;
        const OLD = { messageVolume: 0.5, joinVolume: 0.6, leaveVolume: 0.6, muteVolume: 0.5, deafenVolume: 0.5, screenshareVolume: 0.5, mentionVolume: 0.7, callstartVolume: 0.4 };
        const raw = localStorage.getItem('mute:notifySettings');
        if (raw) {
            const s = JSON.parse(raw) || {};
            let changed = false;
            Object.keys(OLD).forEach((k) => { if (s[k] === OLD[k]) { delete s[k]; changed = true; } });
            if (changed) localStorage.setItem('mute:notifySettings', JSON.stringify(s));
        }
        if (localStorage.getItem('mute_playlist_volume') === '70') localStorage.removeItem('mute_playlist_volume');
        const spRaw = localStorage.getItem('mute_soundpad_meta_v1');
        if (spRaw) {
            const sp0 = JSON.parse(spRaw);
            if (sp0 && sp0.master === 100) { sp0.master = 60; localStorage.setItem('mute_soundpad_meta_v1', JSON.stringify(sp0)); }
        }
        localStorage.setItem(FLAG, '1');
    } catch (e) { /* не критично */ }
})();

// V3: громкость уведомлений и саундпада теперь на квадратичной кривой (как у плейлиста), а стартовые
// значения ещё ниже. Чтобы ручные настройки не поменяли громкость, пересчитываем их (новый % = корень
// из старого), а значения «по умолчанию» прошлой версии сбрасываем на новые дефолты.
(function migrateVolumeCurveV3() {
    const FLAG = 'mute:volumeCurveV3';
    try {
        if (localStorage.getItem(FLAG)) return;
        const PREV_DEFAULTS = { messageVolume: 0.3, joinVolume: 0.35, leaveVolume: 0.35, muteVolume: 0.3, deafenVolume: 0.3, screenshareVolume: 0.3, mentionVolume: 0.45, callstartVolume: 0.25 };
        const raw = localStorage.getItem('mute:notifySettings');
        if (raw) {
            const st = JSON.parse(raw) || {};
            Object.keys(PREV_DEFAULTS).forEach((k) => {
                if (typeof st[k] !== 'number') return;
                if (st[k] === PREV_DEFAULTS[k]) delete st[k];
                else st[k] = Math.round(Math.sqrt(Math.min(1, Math.max(0, st[k]))) * 100) / 100;
            });
            localStorage.setItem('mute:notifySettings', JSON.stringify(st));
        }
        const spRaw = localStorage.getItem('mute_soundpad_meta_v1');
        if (spRaw) {
            const sp0 = JSON.parse(spRaw);
            if (sp0 && typeof sp0.master === 'number') {
                sp0.master = sp0.master === 60 ? 50 : Math.round(Math.sqrt(Math.min(100, Math.max(0, sp0.master)) / 100) * 100);
                localStorage.setItem('mute_soundpad_meta_v1', JSON.stringify(sp0));
            }
        }
        localStorage.setItem(FLAG, '1');
    } catch (e) { /* не критично */ }
})();

// V4: у каждого набора звуков своя громкость (notifySettings.presetVolumes[<набор>][<ключ>]), а шкала —
// децибельная: 80% ≈ −16 дБ (уведомления) и ≈ −12 дБ (саундпад). Прежние ручные значения пересчитываем так,
// чтобы реальная громкость не изменилась, и относим к набору, который был активен; «стандартные» — на новые 80%.
(function migratePerPresetVolumesV4() {
    const FLAG = 'mute:volumeCurveV4';
    try {
        if (localStorage.getItem(FLAG)) return;
        const V3_DEFAULTS = { messageVolume: 0.4, joinVolume: 0.4, leaveVolume: 0.4, muteVolume: 0.35, deafenVolume: 0.35, screenshareVolume: 0.35, mentionVolume: 0.5, callstartVolume: 0.4 };
        const raw = localStorage.getItem('mute:notifySettings');
        if (raw) {
            const st = JSON.parse(raw) || {};
            const presetId = localStorage.getItem('mute:soundPreset') || 'basic';
            const pv = (st.presetVolumes && typeof st.presetVolumes === 'object') ? st.presetVolumes : {};
            pv[presetId] = pv[presetId] || {};
            Object.keys(V3_DEFAULTS).forEach((k) => {
                if (typeof st[k] !== 'number') return;
                const f = st[k];
                if (f !== V3_DEFAULTS[k]) {
                    const p = f <= 0 ? 0 : 1 + (40 * Math.log10(Math.min(1, f))) / 80;
                    pv[presetId][k] = Math.round(Math.min(1, Math.max(0, p)) * 100) / 100;
                }
                delete st[k];
            });
            st.presetVolumes = pv;
            localStorage.setItem('mute:notifySettings', JSON.stringify(st));
        }
        const spRaw = localStorage.getItem('mute_soundpad_meta_v1');
        if (spRaw) {
            const sp0 = JSON.parse(spRaw);
            if (sp0 && typeof sp0.master === 'number') {
                const m = Math.min(100, Math.max(0, sp0.master));
                sp0.master = m === 50 ? 80 : (m <= 0 ? 0 : Math.round(Math.min(100, Math.max(0, (1 + (40 * Math.log10(m / 100)) / 60) * 100))));
                localStorage.setItem('mute_soundpad_meta_v1', JSON.stringify(sp0));
            }
        }
        localStorage.setItem(FLAG, '1');
    } catch (e) { /* не критично */ }
})();

// Описание каждого настраиваемого типа звука: под каким ключом хранить громкость,
// свой файл и его имя в localStorage, и какая громкость по умолчанию.
const CUSTOM_SOUND_TYPES = {
    message: { volumeKey: 'messageVolume', customKey: 'customMessageSound', nameKey: 'customMessageSoundName', defaultVolume: 0.8 },
    join: { volumeKey: 'joinVolume', customKey: 'customJoinSound', nameKey: 'customJoinSoundName', defaultVolume: 0.8 },
    leave: { volumeKey: 'leaveVolume', customKey: 'customLeaveSound', nameKey: 'customLeaveSoundName', defaultVolume: 0.8 },
    mute: { volumeKey: 'muteVolume', customKey: 'customMuteSound', nameKey: 'customMuteSoundName', defaultVolume: 0.8 },
    deafen: { volumeKey: 'deafenVolume', customKey: 'customDeafenSound', nameKey: 'customDeafenSoundName', defaultVolume: 0.8 },
    screenshare: { volumeKey: 'screenshareVolume', customKey: 'customScreenshareSound', nameKey: 'customScreenshareSoundName', defaultVolume: 0.8 },
    mention: { volumeKey: 'mentionVolume', customKey: 'customMentionSound', nameKey: 'customMentionSoundName', defaultVolume: 0.8 },
    callstart: { volumeKey: 'callstartVolume', customKey: 'customCallstartSound', nameKey: 'customCallstartSoundName', defaultVolume: 0.8 }
};

// ---------- Звук начала созвона: включение/выключение отдельно по каждому каналу ----------
// Хранится отдельно от общих настроек громкости — это список каналов (room id),
// для которых пользователь явно ОТКЛЮЧИЛ звук начала созвона. Отсутствие канала
// в списке значит "звук включён" (поведение по умолчанию).
// Для каждого уведомительного звука можно отдельно отключать конкретные голосовые каналы.
// Отсутствие канала в списке означает, что звук включён (так сохраняется старое поведение).
const SOUND_CHANNELS_KEY = 'mute:soundDisabledChannels';
const LEGACY_CALLSTART_CHANNELS_KEY = 'mute:callstartDisabledChannels';

function loadSoundDisabledChannels() {
    try {
        const raw = localStorage.getItem(SOUND_CHANNELS_KEY);
        const data = raw ? JSON.parse(raw) : {};
        if (data && typeof data === 'object' && !Array.isArray(data)) return data;
        return {};
    } catch (e) { return {}; }
}

function migrateLegacyCallstartChannels() {
    try {
        const data = loadSoundDisabledChannels();
        if (Array.isArray(data.callstart)) return;
        const legacyRaw = localStorage.getItem(LEGACY_CALLSTART_CHANNELS_KEY);
        const legacy = legacyRaw ? JSON.parse(legacyRaw) : [];
        if (Array.isArray(legacy) && legacy.length) {
            data.callstart = legacy;
            saveSoundDisabledChannels(data);
        }
    } catch (e) {}
}

migrateLegacyCallstartChannels();

function saveSoundDisabledChannels(data) {
    try { localStorage.setItem(SOUND_CHANNELS_KEY, JSON.stringify(data)); } catch (e) {}
}

function isSoundEnabledForChannel(key, roomId) {
    if (!roomId) return true;
    const data = loadSoundDisabledChannels();
    return !Array.isArray(data[key]) || !data[key].includes(roomId);
}

function setSoundEnabledForChannel(key, roomId, enabled) {
    if (!roomId) return;
    const data = loadSoundDisabledChannels();
    const list = Array.isArray(data[key]) ? data[key].slice() : [];
    const idx = list.indexOf(roomId);
    if (enabled && idx !== -1) list.splice(idx, 1);
    else if (!enabled && idx === -1) list.push(roomId);
    data[key] = list;
    saveSoundDisabledChannels(data);
}

// Совместимость со старой настройкой только для звука начала созвона.
function isCallstartEnabledForChannel(roomId) {
    return isSoundEnabledForChannel('callstart', roomId);
}
function setCallstartEnabledForChannel(roomId, enabled) {
    setSoundEnabledForChannel('callstart', roomId, enabled);
}

function loadNotifySettings() {
    try {
        const raw = localStorage.getItem(NOTIFY_SETTINGS_KEY);
        return raw ? JSON.parse(raw) : {};
    } catch (e) { return {}; }
}
function saveNotifySettings(patch) {
    try {
        const merged = Object.assign(loadNotifySettings(), patch);
        localStorage.setItem(NOTIFY_SETTINGS_KEY, JSON.stringify(merged));
        return true;
    } catch (e) {
        // Скорее всего переполнение localStorage (обычно лимит ~5 МБ) —
        // такое бывает, если загрузить слишком длинный/тяжёлый аудиофайл.
        console.warn('[Звук] Не удалось сохранить настройки уведомлений:', e);
        return false;
    }
}
// Громкость хранится отдельно для каждого набора звуков (встроенного или своего).
function getSoundSliderFraction(key) {
    const cfg = CUSTOM_SOUND_TYPES[key];
    if (!cfg) return 0.8;
    const st = loadNotifySettings();
    const pv = st.presetVolumes && st.presetVolumes[getActiveSoundPresetId()];
    const saved = pv && pv[cfg.volumeKey];
    const f = typeof saved === 'number' ? saved : cfg.defaultVolume;
    return Math.min(1, Math.max(0, f));
}
function setSoundSliderFraction(key, fraction) {
    const cfg = CUSTOM_SOUND_TYPES[key];
    if (!cfg) return false;
    const st = loadNotifySettings();
    const pv = (st.presetVolumes && typeof st.presetVolumes === 'object') ? st.presetVolumes : {};
    const id = getActiveSoundPresetId();
    pv[id] = Object.assign({}, pv[id], { [cfg.volumeKey]: fraction });
    return saveNotifySettings({ presetVolumes: pv });
}
// Децибельная шкала: каждый шаг ползунка — одинаковое изменение в дБ (так слышит ухо).
// range — на сколько дБ ниже максимума ползунок «0%»; при 80% и range 80 дБ получается −16 дБ.
function volumeSliderToGain(fraction, rangeDb) {
    const p = Math.min(1, Math.max(0, Number(fraction) || 0));
    return p <= 0 ? 0 : Math.pow(10, -((1 - p) * rangeDb) / 20);
}
const NOTIFY_VOLUME_RANGE_DB = 80;
const SOUNDPAD_VOLUME_RANGE_DB = 60;
// Реальная громкость воспроизведения уведомления.
function getSoundVolume(key) {
    return volumeSliderToGain(getSoundSliderFraction(key), NOTIFY_VOLUME_RANGE_DB);
}
function getCustomSound(key) {
    const cfg = CUSTOM_SOUND_TYPES[key];
    if (!cfg) return null;
    return loadNotifySettings()[cfg.customKey] || null;
}

// Пары «включить/выключить»: у второго звука свой встроенный файл, а настройки общие с основным.
const SOUND_ALIAS = { unmute: 'mute', undeafen: 'deafen', screenshareEnd: 'screenshare' };

// Откуда брать звук: свой набор → его файл (или «Базовый», если слот пуст);
// встроенный набор → свой файл «поверх набора» (старая настройка), иначе файл набора.
function resolveSoundSrc(key) {
    const base = SOUND_ALIAS[key] || key;
    const preset = getActiveSoundPreset();
    if (preset.custom) return soundCustomUrls[key] || soundCustomUrls[base] || builtinSoundUrl(DEFAULT_SOUND_PRESET, key);
    return getCustomSound(base) || builtinSoundUrl(preset.id, key);
}

function getNotifyAudio(key) {
    // Источник может смениться в рантайме (другой набор, загрузили свой файл или сбросили) —
    // поэтому кэш не просто "разово заполнили и забыли", а сверяем src при каждом обращении.
    const src = resolveSoundSrc(key);
    const cached = notifyAudioCache[key];
    if (!cached || cached.src !== src) {
        const audio = new Audio(src);
        audio.preload = 'auto';
        notifyAudioCache[key] = audio;
    }
    return notifyAudioCache[key];
}

// Прогрев: когда браузер свободен, в фоне подгружаем звуки активного набора (дальше они берутся из кэша). Так загрузка страницы не ждёт звуки, а первое воспроизведение всё равно мгновенное.
(function warmUpNotifySounds() {
    const run = () => SOUND_KEYS.forEach((k) => { try { getNotifyAudio(k); } catch (e) { /* не критично */ } });
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 4000 });
    else setTimeout(run, 2000);
})();

// ---------- Подсветка на панели задач ----------
// Когда окно не в фокусе, а пришло сообщение / упоминание / шёпот / начался созвон / кто-то
// зашёл в канал — мигает кнопка приложения на панели задач (в десктопном приложении) или
// меняется заголовок вкладки (в браузере). Гаснет само, как только вернётесь в окно.
// Подсветка идёт вместе со звуком, поэтому подчиняется тем же настройкам звука каналов.
const TASKBAR_FLASH_KEYS = new Set(['message', 'mention', 'callstart', 'join']);
const BASE_PAGE_TITLE = document.title || 'Mute';
let titleFlashOn = false;
function flashTaskbar() {
    if (document.hasFocus() && !document.hidden) return;
    const t = window.__TAURI__;
    if (t && t.core && typeof t.core.invoke === 'function') {
        t.core.invoke('flash_window').catch(e => console.warn('[flash]', e));
        return;
    }
    if (!titleFlashOn) {
        titleFlashOn = true;
        document.title = `(!) ${BASE_PAGE_TITLE}`;
    }
}
function clearTitleFlash() {
    if (!titleFlashOn) return;
    titleFlashOn = false;
    document.title = BASE_PAGE_TITLE;
}
window.addEventListener('focus', clearTitleFlash);
document.addEventListener('visibilitychange', () => { if (!document.hidden) clearTitleFlash(); });

// Проигрывает звук уведомления. Клонируем элемент, чтобы звуки могли накладываться
// друг на друга (например, если несколько человек заходят подряд).
function playNotifySound(key, volume = 0.6, roomId = null) {
    const baseKey = SOUND_ALIAS[key] || key;
    if (roomId && !isSoundEnabledForChannel(baseKey, roomId)) return null;
    // Событие, о котором сообщает звук, заодно подсвечивает окно на панели задач.
    if (TASKBAR_FLASH_KEYS.has(baseKey)) flashTaskbar();
    try {
        const base = getNotifyAudio(key);
        const instance = base.cloneNode(true);
        instance.volume = volume;
        trackNotifyAudio(key, instance);
        const started = instance.play();
        if (started && typeof started.catch === 'function') {
            started.catch((err) => {
                // Раньше ошибка глоталась молча — поэтому «иногда звука нет» было не отследить.
                console.warn('[Звук] не удалось воспроизвести', key, err && err.name);
                if (err && err.name === 'AbortError') setTimeout(() => { try { instance.play().catch(() => {}); } catch (e) {} }, 150);
            });
        }
        return instance;
    } catch (e) {
        console.warn('[Звук] Не удалось воспроизвести звук уведомления:', e);
        return null;
    }
}

// Новое сообщение в чате
function playMessageSound(room = selectedRoom) {
    playNotifySound('message', getSoundVolume('message'), room);
}

// Кто-то зашёл в комнату
function playJoinSound() {
    playNotifySound('join', getSoundVolume('join'), currentUser.room || selectedRoom);
}

// Кто-то вышел из комнаты
function playLeaveSound() {
    playNotifySound('leave', getSoundVolume('leave'), currentUser.room || selectedRoom);
}

// Звук входа/выхода ЧУЖОГО участника. Один и тот же вход/выход может прийти сразу
// несколькими путями ('room users' с разницей списков и отдельные 'user connected'/
// 'user disconnected'), поэтому одинаковый звук для того же человека в пределах пары
// секунд не повторяем.
const recentPresenceSounds = {};
function playPresenceSound(kind, peerId) {
    const key = `${kind}:${peerId}`;
    const now = Date.now();
    if (recentPresenceSounds[key] && now - recentPresenceSounds[key] < 2500) return;
    recentPresenceSounds[key] = now;
    if (kind === 'join') playJoinSound(); else playLeaveSound();
}

// Свой или чужой мьют микрофона включился/выключился. Раньше звук генерировался
// на лету осциллятором (Web Audio) и не мог быть заменён своим файлом — теперь
// это обычный настраиваемый звук уведомления, как сообщения/вход/выход.
function playMuteSound(on = true) {
    playNotifySound(on ? 'mute' : 'unmute', getSoundVolume('mute'), currentUser.room || selectedRoom);
}

// Свой или чужой дефен (выключение наушников) включился/выключился.
function playDeafenSound(on = true) {
    playNotifySound(on ? 'deafen' : 'undeafen', getSoundVolume('deafen'), currentUser.room || selectedRoom);
}

// Старт/остановка демонстрации экрана или веб-камеры.
function playScreenShareSound(on = true) {
    playNotifySound(on ? 'screenshare' : 'screenshareEnd', getSoundVolume('screenshare'), currentUser.room || selectedRoom);
}

// Кто-то упомянул нас через @ник в чате — отдельный, более заметный звук,
// проигрывается ВМЕСТО обычного звука сообщения (см. обработчик 'chat message').
function playMentionSound(room = selectedRoom) {
    playNotifySound('mention', getSoundVolume('mention'), room);
}

// Мелодия начала созвона — рингтон для участника, которому начинают звонить.
// Вызывающий её не слышит; звук включается отдельно для каждого канала.
// Настройка «Не беспокоить в звонке» (Спец. возможности): пока человек разговаривает в
// голосовом канале с кем-то, мелодия начала другого созвона не играет. Хранится на устройстве.
const CALLSTART_QUIET_IN_CALL_KEY = 'mute:callstartQuietInCall';
let callstartQuietInCall = false;
try { callstartQuietInCall = localStorage.getItem(CALLSTART_QUIET_IN_CALL_KEY) === '1'; } catch (e) { /* ignore */ }

// «В гс с кем-то» — мы в голосовом канале и там есть хотя бы один другой участник.
function isInCallWithSomeone() {
    if (!currentUser.room) return false;
    return Object.keys(connectedUsers || {}).some(peerId => peerId !== myPeerId);
}

function playCallstartSound(roomId) {
    if (!roomId || !isCallstartEnabledForChannel(roomId)) return;
    if (callstartQuietInCall && isInCallWithSomeone()) return;
    // Это рингтон для того, кому уже звонят: вызывающий сам его не слышит.
    playNotifySound('callstart', getSoundVolume('callstart'), roomId);
}

// Исходящий звонок: когда вы сами зашли в пустой канал, вам играет мелодия ожидания, пока кто-нибудь
// не зайдёт (или пока вы не выйдете, или не пройдёт минута). Если в канале уже кто-то есть, ничего не играет.
// Мелодия — та же, что и «начало созвона», с теми же настройками громкости и отключения для канала.
const outgoingRing = { armed: false, audio: null, timer: null };

function outgoingRingStop() {
    outgoingRing.armed = false;
    if (outgoingRing.timer) { clearTimeout(outgoingRing.timer); outgoingRing.timer = null; }
    if (outgoingRing.audio) {
        try { outgoingRing.audio.pause(); outgoingRing.audio.currentTime = 0; } catch (e) {}
        outgoingRing.audio = null;
    }
}

function outgoingRingArm() {
    outgoingRingStop();
    outgoingRing.armed = true; // решение (играть или нет) принимаем по первому списку участников канала
}

function outgoingRingUpdate(othersCount) {
    if (outgoingRing.armed) {
        outgoingRing.armed = false;
        if (othersCount === 0 && currentUser.room && isCallstartEnabledForChannel(currentUser.room)) {
            try {
                const a = getNotifyAudio('callstart').cloneNode(true);
                a.loop = true;
                a.volume = getSoundVolume('callstart');
                trackNotifyAudio('callstart', a);
                outgoingRing.audio = a;
                a.play().catch((err) => console.warn('[Звук] исходящий звонок:', err && err.name));
                outgoingRing.timer = setTimeout(outgoingRingStop, 60000);
            } catch (e) { console.warn('[Звук] исходящий звонок:', e); }
        }
        return;
    }
    if (outgoingRing.audio && othersCount > 0) outgoingRingStop();
}

// ---------- UI настроек звука (громкость + свой файл) — общая логика для всех типов ----------
function setupCustomSoundControls(key, els) {
    const cfg = CUSTOM_SOUND_TYPES[key];
    if (!cfg) return;
    const altKey = SOUND_ALT[key] || null;

    function refreshVolume() {
        const percent = Math.round(getSoundSliderFraction(key) * 100);
        if (els.slider) els.slider.value = percent;
        if (els.valueDisplay) els.valueDisplay.innerText = `${percent}%`;
    }
    function refreshLabel() {
        refreshVolume();
        if (!els.label) return;
        const preset = getActiveSoundPreset();
        let text, title;
        if (preset.custom) {
            const nm = preset.names[key];
            text = nm ? `Свой: ${nm}` : 'Базовый';
            title = nm ? `Файл из набора «${preset.name}»: ${nm}` : `В наборе «${preset.name}» звук не задан — играет из «Базового»`;
        } else {
            const nm = loadNotifySettings()[cfg.nameKey];
            text = nm ? `Свой: ${nm}` : preset.name;
            title = nm ? `Свой звук поверх набора «${preset.name}»: ${nm}` : `Набор «${preset.name}»`;
        }
        els.label.textContent = text;
        els.label.title = title;
    }
    soundLabelRefreshers.push(refreshLabel);

    (function applySaved() {
        const percent = Math.round(getSoundSliderFraction(key) * 100);
        if (els.slider) els.slider.value = percent;
        if (els.valueDisplay) els.valueDisplay.innerText = `${percent}%`;
        refreshLabel();
    })();

    if (els.slider) {
        els.slider.addEventListener('input', () => {
            const percent = Number(els.slider.value);
            if (els.valueDisplay) els.valueDisplay.innerText = `${percent}%`;
            setSoundSliderFraction(key, percent / 100);
        });
    }

    if (els.testBtn) {
        const setPreviewState = (playing) => {
            if (playing) {
                els.testBtn.title = 'Остановить';
                els.testBtn.setAttribute('aria-label', 'Остановить');
                els.testBtn.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"></rect></svg>';
            } else {
                els.testBtn.title = 'Проверить';
                els.testBtn.setAttribute('aria-label', 'Проверить');
                els.testBtn.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';
            }
        };

        els.testBtn.addEventListener('click', () => {
            const current = activePreviewAudio[key];
            if (current && !current.paused && !current.ended) {
                try { current.pause(); current.currentTime = 0; } catch (e) {}
                delete activePreviewAudio[key];
                setPreviewState(false);
                return;
            }

            const audio = playNotifySound(key, getSoundVolume(key));
            if (!audio) return;
            activePreviewAudio[key] = audio;
            setPreviewState(true);

            const finish = () => {
                if (activePreviewAudio[key] === audio) {
                    delete activePreviewAudio[key];
                    setPreviewState(false);
                }
            };
            audio.addEventListener('ended', finish, { once: true });
            audio.addEventListener('error', finish, { once: true });
        });
    }

    // Файл в строке: во встроенном наборе — «свой звук поверх набора» (как раньше, localStorage),
    // в своём наборе — запись слота в сам набор (IndexedDB).
    function attachFileInput(input, slotKey) {
        if (!input) return;
        input.addEventListener('change', () => {
            const file = input.files && input.files[0];
            input.value = '';
            if (!file) return;
            const preset = getActiveSoundPreset();
            if (preset.custom) { saveSlotToCustomPreset(preset, slotKey, file); return; }
            if (slotKey !== key) return;
            // Звук хранится как base64 в localStorage (лимит там обычно порядка 5 МБ на весь домен),
            // поэтому для «поверх набора» держим потолок в 2 МБ. В своих наборах лимит выше.
            const MAX_SIZE = 2 * 1024 * 1024;
            if (file.size > MAX_SIZE) {
                uiAlert('Файл слишком большой (максимум 2 МБ). Выберите более короткий звук или создайте свой набор — там лимит 5 МБ.');
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                const ok = saveNotifySettings({ [cfg.customKey]: reader.result, [cfg.nameKey]: file.name });
                if (!ok) {
                    uiAlert('Не удалось сохранить звук — возможно, он слишком большой для локального хранилища браузера.');
                    return;
                }
                delete notifyAudioCache[key]; // пересоздаём Audio с новым src при следующем проигрывании
                if (altKey) delete notifyAudioCache[altKey];
                refreshLabel();
                playNotifySound(key, getSoundVolume(key));
            };
            reader.onerror = () => uiAlert('Не удалось прочитать файл.');
            reader.readAsDataURL(file);
        });
    }
    attachFileInput(els.fileInput, key);
    if (altKey) attachFileInput(els.fileInputAlt, altKey);

    if (els.resetBtn) {
        els.resetBtn.addEventListener('click', async () => {
            const preset = getActiveSoundPreset();
            if (preset.custom) {
                [key, altKey].forEach((k) => { if (k) { delete preset.ref.sounds[k]; delete preset.ref.names[k]; } });
                try { await soundDbPut(preset.ref); } catch (e) { uiAlert('Не удалось сохранить набор.'); return; }
                rebuildSoundUrls();
                refreshAllSoundLabels();
                playNotifySound(key, getSoundVolume(key));
                return;
            }
            const settings = loadNotifySettings();
            delete settings[cfg.customKey];
            delete settings[cfg.nameKey];
            try { localStorage.setItem(NOTIFY_SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {}
            delete notifyAudioCache[key];
            if (altKey) delete notifyAudioCache[altKey];
            refreshLabel();
            playNotifySound(key, getSoundVolume(key));
        });
    }
}

setupCustomSoundControls('message', {
    slider: messageSoundVolumeSlider,
    valueDisplay: messageSoundVolumeValueDisplay,
    label: messageSoundCurrentLabel,
    testBtn: messageSoundTestBtn,
    fileInput: messageSoundFileInput,
    resetBtn: messageSoundResetBtn
});

setupCustomSoundControls('join', {
    slider: joinSoundVolumeSlider,
    valueDisplay: joinSoundVolumeValueDisplay,
    label: joinSoundCurrentLabel,
    testBtn: joinSoundTestBtn,
    fileInput: joinSoundFileInput,
    resetBtn: joinSoundResetBtn
});

setupCustomSoundControls('leave', {
    slider: leaveSoundVolumeSlider,
    valueDisplay: leaveSoundVolumeValueDisplay,
    label: leaveSoundCurrentLabel,
    testBtn: leaveSoundTestBtn,
    fileInput: leaveSoundFileInput,
    resetBtn: leaveSoundResetBtn
});

setupCustomSoundControls('mute', {
    slider: muteSoundVolumeSlider,
    valueDisplay: muteSoundVolumeValueDisplay,
    label: muteSoundCurrentLabel,
    testBtn: muteSoundTestBtn,
    fileInput: muteSoundFileInput,
    fileInputAlt: document.getElementById('mute-off-sound-file-input'),
    resetBtn: muteSoundResetBtn
});

setupCustomSoundControls('deafen', {
    slider: deafenSoundVolumeSlider,
    valueDisplay: deafenSoundVolumeValueDisplay,
    label: deafenSoundCurrentLabel,
    testBtn: deafenSoundTestBtn,
    fileInput: deafenSoundFileInput,
    fileInputAlt: document.getElementById('deafen-off-sound-file-input'),
    resetBtn: deafenSoundResetBtn
});

setupCustomSoundControls('screenshare', {
    slider: screenshareSoundVolumeSlider,
    valueDisplay: screenshareSoundVolumeValueDisplay,
    label: screenshareSoundCurrentLabel,
    testBtn: screenshareSoundTestBtn,
    fileInput: screenshareSoundFileInput,
    fileInputAlt: document.getElementById('screenshare-off-sound-file-input'),
    resetBtn: screenshareSoundResetBtn
});

setupCustomSoundControls('mention', {
    slider: mentionSoundVolumeSlider,
    valueDisplay: mentionSoundVolumeValueDisplay,
    label: mentionSoundCurrentLabel,
    testBtn: mentionSoundTestBtn,
    fileInput: mentionSoundFileInput,
    resetBtn: mentionSoundResetBtn
});

const callstartSoundVolumeSlider = document.getElementById('callstart-sound-volume-slider');
const callstartSoundVolumeValueDisplay = document.getElementById('callstart-sound-volume-value');
const callstartSoundCurrentLabel = document.getElementById('callstart-sound-current-label');
const callstartSoundTestBtn = document.getElementById('callstart-sound-test-btn');
const callstartSoundFileInput = document.getElementById('callstart-sound-file-input');
const callstartSoundResetBtn = document.getElementById('callstart-sound-reset-btn');
setupCustomSoundControls('callstart', {
    slider: callstartSoundVolumeSlider,
    valueDisplay: callstartSoundVolumeValueDisplay,
    label: callstartSoundCurrentLabel,
    testBtn: callstartSoundTestBtn,
    fileInput: callstartSoundFileInput,
    resetBtn: callstartSoundResetBtn
});

// ---------- Менеджер наборов звуков ----------
const SOUND_DB_NAME = 'mute-sound-presets';
const SOUND_PACK_FORMAT = 'mute-sound-pack';
const SOUND_PRESET_MAX_FILE = 5 * 1024 * 1024;

function soundDb() {
    return new Promise((resolve, reject) => {
        if (!window.indexedDB) { reject(new Error('IndexedDB недоступна')); return; }
        const req = indexedDB.open(SOUND_DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore('presets', { keyPath: 'id' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}
async function soundDbAll() {
    const db = await soundDb();
    return new Promise((resolve, reject) => {
        const q = db.transaction('presets', 'readonly').objectStore('presets').getAll();
        q.onsuccess = () => resolve(q.result || []);
        q.onerror = () => reject(q.error);
    });
}
async function soundDbPut(preset) {
    const db = await soundDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('presets', 'readwrite');
        tx.objectStore('presets').put({ id: preset.id, name: preset.name, sounds: preset.sounds, names: preset.names });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}
async function soundDbDelete(id) {
    const db = await soundDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('presets', 'readwrite');
        tx.objectStore('presets').delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

// Пересобирает object URL файлов активного своего набора и сбрасывает кэш Audio.
function rebuildSoundUrls() {
    Object.values(soundCustomUrls).forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
    soundCustomUrls = {};
    const preset = getActiveSoundPreset();
    if (preset.custom) {
        Object.keys(preset.sounds).forEach((k) => {
            try { soundCustomUrls[k] = URL.createObjectURL(preset.sounds[k]); } catch (e) {}
        });
    }
    Object.keys(notifyAudioCache).forEach((k) => delete notifyAudioCache[k]);
}

async function saveSlotToCustomPreset(preset, slotKey, file) {
    if (!SOUND_KEYS.includes(slotKey)) return;
    if (file.size > SOUND_PRESET_MAX_FILE) {
        uiAlert('Файл слишком большой (максимум 5 МБ). Выберите более короткий звук.');
        return;
    }
    preset.ref.sounds[slotKey] = new Blob([file], { type: file.type || 'audio/mpeg' });
    preset.ref.names[slotKey] = file.name;
    try { await soundDbPut(preset.ref); }
    catch (e) { uiAlert('Не удалось сохранить звук в набор — возможно, нет места в хранилище браузера.'); return; }
    rebuildSoundUrls();
    refreshAllSoundLabels();
    playNotifySound(slotKey, getSoundVolume(SOUND_ALIAS[slotKey] || slotKey));
}

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
    });
}
function dataUrlToBlob(url) {
    const comma = url.indexOf(',');
    const mime = (url.slice(0, comma).match(/^data:([^;,]+)/) || [])[1] || 'audio/mpeg';
    const bin = atob(url.slice(comma + 1));
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
}

(function setupSoundPresetManager() {
    const select = document.getElementById('sound-preset-select');
    const newBtn = document.getElementById('sound-preset-new-btn');
    const renameBtn = document.getElementById('sound-preset-rename-btn');
    const deleteBtn = document.getElementById('sound-preset-delete-btn');
    const exportBtn = document.getElementById('sound-preset-export-btn');
    const importBtn = document.getElementById('sound-preset-import-btn');
    const importInput = document.getElementById('sound-preset-import-input');
    const hint = document.getElementById('sound-preset-hint');
    if (!select) return;

    const allNames = () => BUILTIN_SOUND_PRESETS.map((x) => x.name).concat(soundCustomPresets.map((x) => x.name)).map((n) => n.toLowerCase());
    const validateName = (excludeName) => (v) => {
        const low = v.trim().toLowerCase();
        if (low === String(excludeName || '').toLowerCase()) return '';
        return allNames().includes(low) ? 'Набор с таким названием уже есть' : '';
    };
    const uniqueName = (name) => {
        let n = name, i = 2;
        while (allNames().includes(n.toLowerCase())) n = `${name} (${i++})`;
        return n;
    };

    function refreshUi() {
        const active = getActiveSoundPreset();
        select.innerHTML = '';
        const g1 = document.createElement('optgroup'); g1.label = 'Встроенные';
        BUILTIN_SOUND_PRESETS.forEach((x) => { const o = document.createElement('option'); o.value = x.id; o.textContent = x.name; g1.appendChild(o); });
        select.appendChild(g1);
        if (soundCustomPresets.length) {
            const g2 = document.createElement('optgroup'); g2.label = 'Мои наборы';
            soundCustomPresets.forEach((x) => { const o = document.createElement('option'); o.value = x.id; o.textContent = x.name; g2.appendChild(o); });
            select.appendChild(g2);
        }
        select.value = active.id;
        document.body.classList.toggle('sound-preset-custom', active.custom);
        [renameBtn, deleteBtn, exportBtn].forEach((b) => { if (b) b.disabled = !active.custom; });
        if (hint) {
            hint.textContent = active.custom
                ? 'Свой набор: загрузите звуки скрепкой в нужных строках. Что не загружено — играет из «Базового».'
                : 'Встроенный набор. Скрепка в строке заменит звук только у вас поверх набора. Чтобы собрать полностью свой набор — нажмите «Новый».';
        }
        refreshAllSoundLabels();
    }

    async function activate(id, preview = true) {
        try { localStorage.setItem(SOUND_PRESET_KEY, id); } catch (e) {}
        rebuildSoundUrls();
        refreshUi();
        if (preview) playNotifySound('message', getSoundVolume('message'));
    }

    select.addEventListener('change', () => activate(select.value));

    if (newBtn) newBtn.addEventListener('click', async () => {
        const name = await uiPrompt({ title: 'Новый набор звуков', placeholder: 'Например, «Тихий»', maxLength: 30, confirmText: 'Создать', validate: validateName() });
        if (!name) return;
        const preset = { id: 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, sounds: {}, names: {} };
        try { await soundDbPut(preset); }
        catch (e) { uiAlert('Не удалось создать набор: хранилище браузера недоступно.'); return; }
        soundCustomPresets.push(preset);
        await activate(preset.id, false);
        showToast('Набор создан. Загрузите свои звуки скрепкой в строках ниже.', 5000);
    });

    if (renameBtn) renameBtn.addEventListener('click', async () => {
        const cur = getActiveSoundPreset();
        if (!cur.custom) return;
        const name = await uiPrompt({ title: 'Название набора', value: cur.name, maxLength: 30, confirmText: 'Сохранить', validate: validateName(cur.name) });
        if (!name || name === cur.name) return;
        cur.ref.name = name;
        try { await soundDbPut(cur.ref); } catch (e) { uiAlert('Не удалось сохранить набор.'); return; }
        refreshUi();
    });

    if (deleteBtn) deleteBtn.addEventListener('click', async () => {
        const cur = getActiveSoundPreset();
        if (!cur.custom) return;
        const ok = await uiConfirm({ title: 'Удалить набор звуков?', text: `Набор «${cur.name}» и все его файлы будут удалены с этого устройства.`, confirmText: 'Удалить', danger: true });
        if (!ok) return;
        try { await soundDbDelete(cur.id); } catch (e) { uiAlert('Не удалось удалить набор.'); return; }
        soundCustomPresets = soundCustomPresets.filter((x) => x.id !== cur.id);
        await activate(DEFAULT_SOUND_PRESET, false);
    });

    if (exportBtn) exportBtn.addEventListener('click', async () => {
        const cur = getActiveSoundPreset();
        if (!cur.custom) return;
        try {
            const sounds = {};
            for (const k of Object.keys(cur.sounds)) sounds[k] = { name: cur.names[k] || '', data: await blobToDataUrl(cur.sounds[k]) };
            const blob = new Blob([JSON.stringify({ format: SOUND_PACK_FORMAT, version: 1, name: cur.name, sounds })], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${cur.name.replace(/[\\/:*?"<>|]+/g, '_')}.mutesounds`;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
            showToast('Набор сохранён в файл.', 3500);
        } catch (e) { uiAlert('Не удалось сохранить набор в файл.'); }
    });

    if (importBtn && importInput) {
        importBtn.addEventListener('click', () => importInput.click());
        importInput.addEventListener('change', async () => {
            const file = importInput.files && importInput.files[0];
            importInput.value = '';
            if (!file) return;
            try {
                const pack = JSON.parse(await file.text());
                if (!pack || pack.format !== SOUND_PACK_FORMAT || typeof pack.sounds !== 'object') throw new Error('format');
                const preset = { id: 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: uniqueName(String(pack.name || 'Импортированный').slice(0, 30)), sounds: {}, names: {} };
                for (const k of SOUND_KEYS) {
                    const s = pack.sounds[k];
                    if (!s || typeof s.data !== 'string' || !/^data:audio\//i.test(s.data)) continue;
                    const blob = dataUrlToBlob(s.data);
                    if (blob.size > SOUND_PRESET_MAX_FILE) continue;
                    preset.sounds[k] = blob;
                    preset.names[k] = String(s.name || k).slice(0, 80);
                }
                if (!Object.keys(preset.sounds).length) throw new Error('empty');
                await soundDbPut(preset);
                soundCustomPresets.push(preset);
                await activate(preset.id);
                showToast(`Набор «${preset.name}» загружен.`, 4000);
            } catch (e) {
                uiAlert('Не удалось загрузить набор. Нужен файл .mutesounds, сохранённый из Mute.');
            }
        });
    }

    refreshUi();
    soundDbAll().then((list) => {
        soundCustomPresets = list.map((x) => ({ id: x.id, name: x.name, sounds: x.sounds || {}, names: x.names || {} }));
        rebuildSoundUrls();
        refreshUi();
    }).catch(() => { /* IndexedDB недоступна — работают только встроенные наборы */ });
})();

// ---------- Списки каналов для каждого уведомительного звука ----------
// Каждый звук получает компактную кнопку со стрелкой. Список по умолчанию скрыт,
// а состояние чекбоксов хранится локально отдельно для каждого типа звука.
const soundChannelKeys = Object.keys(CUSTOM_SOUND_TYPES);

function renderSoundChannelLists() {
    const buttons = Array.from(document.querySelectorAll('.custom-room-btn[data-room]'));
    document.querySelectorAll('.sound-channel-wrap').forEach(wrap => {
        const key = wrap.dataset.soundKey;
        const list = wrap.querySelector('.sound-channel-list');
        if (!list || !key) return;
        list.innerHTML = '';
        if (!buttons.length) {
            const empty = document.createElement('span');
            empty.className = 'profile-hint';
            empty.textContent = 'Каналов пока нет.';
            list.appendChild(empty);
            return;
        }
        const seen = new Set();
        buttons.forEach(btn => {
            const roomId = btn.dataset.room;
            if (!roomId || seen.has(roomId)) return;
            seen.add(roomId);
            const row = document.createElement('label');
            row.className = 'sound-channel-row checkbox-label';
            const check = document.createElement('input');
            check.type = 'checkbox';
            check.checked = isSoundEnabledForChannel(key, roomId);
            check.addEventListener('change', () => setSoundEnabledForChannel(key, roomId, check.checked));
            const text = document.createElement('span');
            text.textContent = btn.dataset.displayName || roomId;
            row.append(check, text);
            list.appendChild(row);
        });
    });
}

function setupSoundChannelLists() {
    document.querySelectorAll('.sound-row').forEach(row => {
        const testBtn = row.querySelector('[id$="-sound-test-btn"]');
        if (!testBtn) return;
        const match = testBtn.id.match(/^([a-z]+)-sound-test-btn$/);
        const key = match?.[1];
        if (!key || !CUSTOM_SOUND_TYPES[key] || row.querySelector('.sound-channel-wrap')) return;

        // Удаляем старую встроенную разметку callstart из предыдущей версии.
        row.querySelectorAll('.callstart-channels-wrap').forEach(el => el.remove());

        const top = row.querySelector('.sound-row-top');
        if (top) {
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'sound-channel-toggle';
            toggle.title = 'Показать каналы';
            toggle.setAttribute('aria-expanded', 'false');
            toggle.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>';
            top.appendChild(toggle);

            const wrap = document.createElement('div');
            wrap.className = 'sound-channel-wrap';
            wrap.dataset.soundKey = key;
            wrap.hidden = true;
            wrap.innerHTML = '<div class="sound-channel-title">Каналы для этого звука</div><div class="sound-channel-list"></div>';
            row.appendChild(wrap);
            toggle.addEventListener('click', () => {
                const open = wrap.hidden;
                wrap.hidden = !open;
                toggle.setAttribute('aria-expanded', String(open));
                toggle.title = open ? 'Скрыть каналы' : 'Показать каналы';
                toggle.innerHTML = open
                    ? '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 15 12 9 18 15"></polyline></svg>'
                    : '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>';
            });
        }
    });
    renderSoundChannelLists();
}

setupSoundChannelLists();

// ---------- Свой плейлист ----------
// Личный, локальный (не синхронизируется между устройствами/участниками) плейлист:
// виджет с названием трека и управлением — над кнопками мьюта/наушников/настроек,
// а добавление и удаление треков — в настройках, вкладка "Плейлист".
// Сами аудиофайлы (могут весить по несколько МБ) хранятся в IndexedDB — localStorage
// для этого не годится (лимит браузера обычно ~5 МБ на весь домен). В localStorage
// лежат только лёгкие метаданные (id/название/порядок), чтобы список треков и
// текущий трек мгновенно восстанавливались при перезагрузке страницы.
const PLAYLIST_DB_NAME = 'mutePlaylistDB';
const PLAYLIST_DB_STORE = 'tracks';
const PLAYLIST_META_KEY = 'mute:playlistMeta';
const PLAYLIST_MAX_TRACK_SIZE = 20 * 1024 * 1024; // 20 МБ на трек

let playlistDbPromise = null;
function openPlaylistDb() {
    if (!window.indexedDB) return Promise.reject(new Error('IndexedDB недоступен'));
    if (playlistDbPromise) return playlistDbPromise;
    playlistDbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(PLAYLIST_DB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(PLAYLIST_DB_STORE)) {
                db.createObjectStore(PLAYLIST_DB_STORE, { keyPath: 'id' });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return playlistDbPromise;
}
async function playlistDbPut(id, blob) {
    const db = await openPlaylistDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(PLAYLIST_DB_STORE, 'readwrite');
        tx.objectStore(PLAYLIST_DB_STORE).put({ id, blob });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}
async function playlistDbGet(id) {
    const db = await openPlaylistDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(PLAYLIST_DB_STORE, 'readonly');
        const req = tx.objectStore(PLAYLIST_DB_STORE).get(id);
        req.onsuccess = () => resolve(req.result ? req.result.blob : null);
        req.onerror = () => reject(req.error);
    });
}
async function playlistDbDelete(id) {
    const db = await openPlaylistDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(PLAYLIST_DB_STORE, 'readwrite');
        tx.objectStore(PLAYLIST_DB_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

function loadPlaylistMeta() {
    try {
        const raw = localStorage.getItem(PLAYLIST_META_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
}
function savePlaylistMeta(list) {
    try { localStorage.setItem(PLAYLIST_META_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
}

const PLAYLIST_FOLDERS_KEY = 'mute:playlistFolders';
const PLAYLIST_ACTIVE_FOLDER_KEY = 'mute:playlistActiveFolder';
function loadPlaylistFolders() {
    try {
        const raw = JSON.parse(localStorage.getItem(PLAYLIST_FOLDERS_KEY) || '[]');
        return Array.isArray(raw) && raw.length ? raw : [{ id: 'folder_default', name: 'Моя музыка' }];
    } catch (e) {
        return [{ id: 'folder_default', name: 'Моя музыка' }];
    }
}
function savePlaylistFolders() {
    try { localStorage.setItem(PLAYLIST_FOLDERS_KEY, JSON.stringify(playlistFolders)); } catch (e) {}
}
let playlistFolders = loadPlaylistFolders();
let playlistActiveFolderId = localStorage.getItem(PLAYLIST_ACTIVE_FOLDER_KEY) || playlistFolders[0].id;
if (!playlistFolders.some(f => f.id === playlistActiveFolderId)) playlistActiveFolderId = playlistFolders[0].id;

let playlistTracks = loadPlaylistMeta(); // все треки; folderId определяет папку
let playlistCurrentIndex = -1;
function migratePlaylistFolders() {
    let changed = false;
    playlistTracks.forEach(t => {
        if (!t.folderId) { t.folderId = playlistFolders[0].id; changed = true; }
    });
    if (changed) savePlaylistMeta(playlistTracks);
    savePlaylistFolders();
}
migratePlaylistFolders();

function getActivePlaylistTracks() {
    return playlistTracks.filter(t => t.folderId === playlistActiveFolderId);
}
const playlistAudio = new Audio();
let playlistCurrentObjectUrl = null;
let playlistTrackLoading = false;

// Случайный порядок воспроизведения плейлиста — настройка хранится локально
const PLAYLIST_SHUFFLE_KEY = 'mute_playlist_shuffle';
function loadPlaylistShuffle() {
    try { return localStorage.getItem(PLAYLIST_SHUFFLE_KEY) === '1'; } catch (e) { return false; }
}
function savePlaylistShuffle(value) {
    try { localStorage.setItem(PLAYLIST_SHUFFLE_KEY, value ? '1' : '0'); } catch (e) { /* ignore */ }
}
let playlistShuffle = loadPlaylistShuffle();
if (playlistShuffleCheck) playlistShuffleCheck.checked = playlistShuffle;
if (playlistShuffleCheck) {
    playlistShuffleCheck.addEventListener('change', () => {
        playlistShuffle = playlistShuffleCheck.checked;
        savePlaylistShuffle(playlistShuffle);
    });
}
// Возвращает случайный индекс трека, отличный от текущего (если треков больше одного)
function getRandomPlaylistIndex() {
    if (getActivePlaylistTracks().length <= 1) return 0;
    let idx;
    do {
        idx = Math.floor(Math.random() * getActivePlaylistTracks().length);
    } while (idx === playlistCurrentIndex);
    return idx;
}

// Личная громкость музыки (плейлиста и совместного прослушивания) — у каждого своя,
// хранится только на этом устройстве и никогда не передаётся собеседнику.
const PLAYLIST_VOLUME_KEY = 'mute_playlist_volume';
// HTMLMediaElement.volume ограничен 1.0, поэтому ползунок 100–150% ничего не менял, а линейная
// шкала на слух почти не отличается между соседними значениями. Теперь 0–100% и кривая громкости
// (квадрат), как в системных микшерах: каждый шаг ползунка заметно слышен.
function playlistVolumeToGain(percent) {
    const p = Math.min(100, Math.max(0, Number(percent) || 0)) / 100;
    return p * p;
}
function loadPlaylistVolumePercent() {
    try {
        const raw = localStorage.getItem(PLAYLIST_VOLUME_KEY);
        const n = raw === null ? 50 : parseInt(raw, 10);
        return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 50;
    } catch (e) { return 50; }
}
function setPlaylistVolumePercent(percent) {
    const clamped = Math.min(100, Math.max(0, percent));
    playlistAudio.volume = playlistVolumeToGain(clamped);
    listenGuestAudioVolumeSafeSet(clamped);
    try { localStorage.setItem(PLAYLIST_VOLUME_KEY, String(clamped)); } catch (e) { /* ignore */ }
    if (playlistVolumeRangeEl) playlistVolumeRangeEl.value = clamped;
    if (listenSessionVolume) listenSessionVolume.value = clamped;
    try { playlistVolumeBtn.innerHTML = volumeIconSvg(clamped, 13); } catch (e) { /* ignore */ }
}
// listenGuestAudio объявлен чуть ниже по файлу — обёртка на случай вызова раньше инициализации
function listenGuestAudioVolumeSafeSet(percent) {
    if (typeof listenGuestAudio !== 'undefined' && listenGuestAudio) {
        listenGuestAudio.volume = playlistVolumeToGain(percent);
    }
}
let playlistVolumePercent = loadPlaylistVolumePercent();
try { playlistVolumeBtn.innerHTML = volumeIconSvg(playlistVolumePercent, 13); } catch (e) { /* ignore */ }
playlistAudio.volume = playlistVolumeToGain(playlistVolumePercent);
let playlistVolumeRangeEl = null; // ссылка на ползунок внутри попапа громкости плейлиста, пока он открыт

function stripExt(name) {
    const idx = String(name || '').lastIndexOf('.');
    return idx > 0 ? name.slice(0, idx) : name;
}

function updatePlaylistWidget() {
    const hasTracks = getActivePlaylistTracks().length > 0;
    playlistWidget.classList.toggle('has-tracks', hasTracks);
    const current = getActivePlaylistTracks()[playlistCurrentIndex];
    if (current) {
        playlistTrackNameEl.textContent = stripExt(current.name);
        const folderNow = playlistFolders.find(f => f.id === playlistActiveFolderId);
        playlistTrackSubEl.textContent = `${folderNow ? folderNow.name : 'Плейлист'} · ${playlistCurrentIndex + 1} из ${getActivePlaylistTracks().length}`;
    } else {
        playlistTrackNameEl.textContent = 'Нет трека';
        playlistTrackSubEl.textContent = hasTracks ? 'Выберите трек' : 'Плейлист пуст';
    }
    const isPlaying = !playlistAudio.paused && !!current;
    playlistPlayPauseBtn.classList.toggle('is-playing', isPlaying);
    const noTracks = !hasTracks;
    playlistPrevBtn.disabled = noTracks;
    playlistNextBtn.disabled = noTracks;
    playlistPlayPauseBtn.disabled = noTracks;
}

const PL_ICON = {
    chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>',
    plus: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"></path></svg>',
    edit: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>',
    trash: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>',
    play: '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"></polygon></svg>',
    pause: '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor"><rect x="6" y="4.5" width="4" height="15" rx="1.3"></rect><rect x="14" y="4.5" width="4" height="15" rx="1.3"></rect></svg>',
    x: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>',
    grip: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><circle cx="9" cy="6" r="1.6"></circle><circle cx="15" cy="6" r="1.6"></circle><circle cx="9" cy="12" r="1.6"></circle><circle cx="15" cy="12" r="1.6"></circle><circle cx="9" cy="18" r="1.6"></circle><circle cx="15" cy="18" r="1.6"></circle></svg>'
};
let playlistDragTrackId = null;
let playlistAddTargetFolderId = null; // в какой плейлист добавляем выбранные файлы

function playlistTrackIndexInFolder(folderId, trackId) {
    return playlistTracks.filter(t => t.folderId === folderId).findIndex(t => t.id === trackId);
}

// Переключает «текущий» плейлист (тот, из которого играют и который показывает виджет).
function switchPlaylistFolder(folderId) {
    if (folderId === playlistActiveFolderId || !playlistFolders.some(f => f.id === folderId)) return;
    playlistActiveFolderId = folderId;
    localStorage.setItem(PLAYLIST_ACTIVE_FOLDER_KEY, playlistActiveFolderId);
    playlistCurrentIndex = -1;
    playlistAudio.pause();
    playlistAudio.removeAttribute('src');
    if (playlistCurrentObjectUrl) { URL.revokeObjectURL(playlistCurrentObjectUrl); playlistCurrentObjectUrl = null; }
}

// Нажатие на трек в любом плейлисте: делаем его текущим и играем
function playTrackFromFolder(folderId, trackId) {
    switchPlaylistFolder(folderId);
    const idx = playlistTrackIndexInFolder(folderId, trackId);
    if (idx !== -1) playPlaylistTrack(idx);
}

function movePlaylistTrackToFolder(trackId, folderId) {
    const track = playlistTracks.find(t => t.id === trackId);
    if (!track || track.folderId === folderId || !playlistFolders.some(f => f.id === folderId)) return;
    // запоминаем, какой трек играет, чтобы индекс остался верным после переноса
    const curId = (getActivePlaylistTracks()[playlistCurrentIndex] || {}).id;
    track.folderId = folderId;
    savePlaylistMeta(playlistTracks);
    if (curId) {
        if (curId === trackId && folderId !== playlistActiveFolderId) {
            playlistAudio.pause();
            playlistAudio.removeAttribute('src');
            if (playlistCurrentObjectUrl) { URL.revokeObjectURL(playlistCurrentObjectUrl); playlistCurrentObjectUrl = null; }
            playlistCurrentIndex = -1;
        } else {
            playlistCurrentIndex = playlistTrackIndexInFolder(playlistActiveFolderId, curId);
        }
    }
    const f = playlistFolders.find(x => x.id === folderId);
    if (f) f.collapsed = false;
    savePlaylistFolders();
    refreshPlaylistUi();
}

// Перестановка трека внутри плейлиста (и между плейлистами): ставим перед/после целевого трека
function reorderPlaylistTrack(dragId, targetId, after) {
    const track = playlistTracks.find(t => t.id === dragId);
    const target = playlistTracks.find(t => t.id === targetId);
    if (!track || !target || track === target) return;
    if (track.folderId !== target.folderId) movePlaylistTrackToFolder(dragId, target.folderId);
    const curId = (getActivePlaylistTracks()[playlistCurrentIndex] || {}).id;
    playlistTracks = playlistTracks.filter(t => t !== track);
    const ti = playlistTracks.indexOf(target);
    track.folderId = target.folderId;
    playlistTracks.splice(after ? ti + 1 : ti, 0, track);
    playlistCurrentIndex = curId ? playlistTrackIndexInFolder(playlistActiveFolderId, curId) : -1;
    savePlaylistMeta(playlistTracks);
    refreshPlaylistUi();
}

function buildPlaylistTrackRow(track, folder, index) {
    const isCurrentFolder = folder.id === playlistActiveFolderId;
    const isCurrent = isCurrentFolder && index === playlistCurrentIndex;
    const isPlayingNow = isCurrent && !playlistAudio.paused;
    const row = document.createElement('div');
    row.className = 'sp-row pl-row' + (isCurrent ? ' playing' : '');

    const grip = document.createElement('span');
    grip.className = 'sp-grip';
    grip.title = 'Перетащите, чтобы поменять порядок или перенести в другой плейлист';
    grip.draggable = true;
    grip.innerHTML = PL_ICON.grip;
    grip.addEventListener('dragstart', (e) => {
        playlistDragTrackId = track.id;
        row.classList.add('dragging');
        if (e.dataTransfer) { e.dataTransfer.setData('text/plain', track.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setDragImage(row, 16, 16); }
    });
    grip.addEventListener('dragend', () => {
        playlistDragTrackId = null;
        row.classList.remove('dragging');
        document.querySelectorAll('.sp-section.drop-target').forEach(el => el.classList.remove('drop-target'));
        document.querySelectorAll('.sp-row.drop-above, .sp-row.drop-below').forEach(el => el.classList.remove('drop-above', 'drop-below'));
    });
    // Бросок на другую строку = поставить трек выше/ниже неё
    row.addEventListener('dragover', (e) => {
        if (!playlistDragTrackId || playlistDragTrackId === track.id) return;
        e.preventDefault();
        const r = row.getBoundingClientRect();
        const below = e.clientY > r.top + r.height / 2;
        row.classList.toggle('drop-below', below);
        row.classList.toggle('drop-above', !below);
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
    row.addEventListener('drop', (e) => {
        if (!playlistDragTrackId) return;
        e.preventDefault();
        e.stopPropagation();
        const below = row.classList.contains('drop-below');
        row.classList.remove('drop-above', 'drop-below');
        const id = playlistDragTrackId;
        playlistDragTrackId = null;
        document.querySelectorAll('.sp-section.drop-target').forEach(el => el.classList.remove('drop-target'));
        reorderPlaylistTrack(id, track.id, below);
    });

    // Кнопка: играть / пауза (у текущего трека во время игры — значок паузы)
    const play = document.createElement('button');
    play.className = 'sp-play';
    play.type = 'button';
    play.title = isPlayingNow ? 'Пауза' : 'Играть';
    play.innerHTML = isPlayingNow ? PL_ICON.pause : PL_ICON.play;
    play.addEventListener('click', () => {
        if (isCurrent) togglePlaylistPlayPause();
        else playTrackFromFolder(folder.id, track.id);
    });

    const nameWrap = document.createElement('div');
    nameWrap.className = 'sp-name-wrap';
    // Название можно менять прямо в списке (как у звуков)
    const name = document.createElement('input');
    name.type = 'text'; name.className = 'sp-name'; name.maxLength = 60;
    name.value = stripExt(track.name);
    name.title = 'Нажмите, чтобы переименовать';
    name.addEventListener('change', () => {
        track.name = name.value.trim() || 'Трек';
        name.value = track.name;
        savePlaylistMeta(playlistTracks);
        updatePlaylistWidget();
    });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    nameWrap.appendChild(name);

    const remove = document.createElement('button');
    remove.className = 'sp-del';
    remove.type = 'button';
    remove.title = 'Удалить трек';
    remove.innerHTML = PL_ICON.trash;
    remove.addEventListener('click', () => removePlaylistTrack(track.id));

    row.append(grip, play, nameWrap, remove);
    return row;
}

// Список: каждый плейлист — раздел, который сворачивается (как в саундпаде)
function renderPlaylistSettingsList() {
    if (!playlistSettingsList) return;
    playlistSettingsList.innerHTML = '';
    playlistFolders.forEach((folder) => {
        const tracks = playlistTracks.filter(t => t.folderId === folder.id);
        const isActiveFolder = folder.id === playlistActiveFolderId;

        const sec = document.createElement('div');
        sec.className = 'sp-section' + (folder.collapsed ? ' collapsed' : '');
        sec.dataset.folder = folder.id;

        const head = document.createElement('div');
        head.className = 'sp-sec-head';
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'sp-sec-toggle';
        toggle.title = folder.collapsed ? 'Развернуть плейлист' : 'Свернуть плейлист';
        toggle.innerHTML = PL_ICON.chevron;
        const nm = document.createElement('span'); nm.className = 'sp-sec-name'; nm.textContent = folder.name;
        const cnt = document.createElement('span'); cnt.className = 'sp-sec-count'; cnt.textContent = String(tracks.length);
        toggle.append(nm, cnt);
        if (isActiveFolder) {
            const tag = document.createElement('span');
            tag.className = 'pl-active-tag';
            tag.textContent = 'Текущий';
            toggle.appendChild(tag);
        }
        toggle.addEventListener('click', () => { folder.collapsed = !folder.collapsed; savePlaylistFolders(); renderPlaylistSettingsList(); });

        const addBtn = document.createElement('button');
        addBtn.type = 'button'; addBtn.className = 'sp-sec-btn'; addBtn.title = 'Добавить треки в этот плейлист';
        addBtn.setAttribute('aria-label', 'Добавить треки');
        addBtn.innerHTML = PL_ICON.plus;
        addBtn.addEventListener('click', () => {
            playlistAddTargetFolderId = folder.id;
            if (folder.collapsed) { folder.collapsed = false; savePlaylistFolders(); }
            if (playlistFileInput) playlistFileInput.click();
        });
        const renBtn = document.createElement('button');
        renBtn.type = 'button'; renBtn.className = 'sp-sec-btn'; renBtn.title = 'Переименовать плейлист';
        renBtn.innerHTML = PL_ICON.edit;
        renBtn.addEventListener('click', () => renamePlaylistFolder(folder.id));
        const delBtn = document.createElement('button');
        delBtn.type = 'button'; delBtn.className = 'sp-sec-btn danger'; delBtn.title = 'Удалить плейлист';
        delBtn.innerHTML = PL_ICON.trash;
        delBtn.disabled = playlistFolders.length <= 1;
        delBtn.addEventListener('click', () => deletePlaylistFolder(folder.id));
        head.append(toggle, addBtn, renBtn, delBtn);

        const body = document.createElement('div');
        body.className = 'sp-sec-body';
        if (!tracks.length) {
            const empty = document.createElement('div');
            empty.className = 'sp-sec-empty';
            empty.textContent = 'Пусто. Нажмите «+», чтобы добавить файлы, или перетащите сюда трек из другого плейлиста.';
            body.appendChild(empty);
        }
        tracks.forEach((track, i) => body.appendChild(buildPlaylistTrackRow(track, folder, i)));

        sec.addEventListener('dragover', (e) => { if (playlistDragTrackId) { e.preventDefault(); sec.classList.add('drop-target'); } });
        sec.addEventListener('dragleave', (e) => { if (!sec.contains(e.relatedTarget)) sec.classList.remove('drop-target'); });
        sec.addEventListener('drop', (e) => {
            e.preventDefault();
            sec.classList.remove('drop-target');
            const id = playlistDragTrackId;
            playlistDragTrackId = null;
            if (id) movePlaylistTrackToFolder(id, folder.id);
        });

        sec.append(head, body);
        playlistSettingsList.appendChild(sec);
    });
    const plSum = document.getElementById('playlist-summary');
    if (plSum) {
        const plural = (n, a, b, c) => { const m = n % 100, d = n % 10; return (m > 10 && m < 15) ? c : d === 1 ? a : (d >= 2 && d <= 4) ? b : c; };
        plSum.textContent = `${playlistFolders.length} ${plural(playlistFolders.length, 'плейлист', 'плейлиста', 'плейлистов')} · ${playlistTracks.length} ${plural(playlistTracks.length, 'трек', 'трека', 'треков')}`;
    }
}

async function renamePlaylistFolder(folderId) {
    const folder = playlistFolders.find(f => f.id === folderId);
    if (!folder) return;
    const clean = await uiPrompt({
        title: 'Переименовать плейлист', text: 'Новое название для плейлиста', value: folder.name, maxLength: 40,
        icon: PL_ICON.edit || '', confirmText: 'Сохранить',
        validate: (v) => playlistFolders.some(f => f.id !== folderId && f.name.toLowerCase() === v.toLowerCase()) ? 'Плейлист с таким названием уже существует' : ''
    });
    if (!clean || clean === folder.name) return;
    folder.name = clean;
    savePlaylistFolders();
    refreshPlaylistUi();
}

function renderPlaylistFolders() {
    if (!playlistFolderSelect) return;
    playlistFolderSelect.innerHTML = '';
    playlistFolders.forEach(folder => {
        const option = document.createElement('option');
        option.value = folder.id;
        option.textContent = folder.name;
        option.selected = folder.id === playlistActiveFolderId;
        playlistFolderSelect.appendChild(option);
    });
    if (playlistFolderDeleteBtn) playlistFolderDeleteBtn.disabled = playlistFolders.length <= 1;
}

async function createPlaylistFolder() {
    const clean = await uiPrompt({
        title: 'Новый плейлист', text: 'Придумайте название для плейлиста', placeholder: 'Например, Для работы', maxLength: 40,
        icon: PL_ICON.plus || '', confirmText: 'Создать',
        validate: (v) => playlistFolders.some(f => f.name.toLowerCase() === v.toLowerCase()) ? 'Плейлист с таким названием уже существует' : ''
    });
    if (!clean) return;
    // Новый плейлист просто появляется в списке; текущая музыка не прерывается
    playlistFolders.push({ id: `folder_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, name: clean, collapsed: false });
    savePlaylistFolders();
    refreshPlaylistUi();
}

async function deletePlaylistFolder(folderId) {
    if (playlistFolders.length <= 1) {
        uiAlert('Нельзя удалить последний плейлист.');
        return;
    }
    const folder = playlistFolders.find(f => f.id === folderId);
    if (!folder) return;
    if (!(await uiConfirm({ title: 'Удалить плейлист?', text: `Плейлист «${folder.name}» будет удалён вместе со всеми его треками.`, confirmText: 'Удалить', danger: true }))) return;
    const wasActive = folder.id === playlistActiveFolderId;
    const ids = new Set(playlistTracks.filter(t => t.folderId === folder.id).map(t => t.id));
    playlistTracks = playlistTracks.filter(t => t.folderId !== folder.id);
    ids.forEach(id => playlistDbDelete(id).catch(() => {}));
    playlistFolders = playlistFolders.filter(f => f.id !== folder.id);
    if (wasActive) {
        playlistActiveFolderId = playlistFolders[0].id;
        localStorage.setItem(PLAYLIST_ACTIVE_FOLDER_KEY, playlistActiveFolderId);
        playlistCurrentIndex = -1;
        playlistAudio.pause();
        playlistAudio.removeAttribute('src');
        if (playlistCurrentObjectUrl) { URL.revokeObjectURL(playlistCurrentObjectUrl); playlistCurrentObjectUrl = null; }
    }
    savePlaylistFolders();
    savePlaylistMeta(playlistTracks);
    refreshPlaylistUi();
}

if (playlistFolderSelect) {
    playlistFolderSelect.addEventListener('change', () => {
        playlistActiveFolderId = playlistFolderSelect.value;
        localStorage.setItem(PLAYLIST_ACTIVE_FOLDER_KEY, playlistActiveFolderId);
        playlistCurrentIndex = -1;
        playlistAudio.pause();
        playlistAudio.removeAttribute('src');
        if (playlistCurrentObjectUrl) { URL.revokeObjectURL(playlistCurrentObjectUrl); playlistCurrentObjectUrl = null; }
        refreshPlaylistUi();
    });
}
if (playlistFolderNewBtn) playlistFolderNewBtn.addEventListener('click', createPlaylistFolder);

function refreshPlaylistUi() {
    renderPlaylistFolders();
    updatePlaylistWidget();
    renderPlaylistSettingsList();
}

async function playPlaylistTrack(index) {
    if (index < 0 || index >= getActivePlaylistTracks().length) return;
    // Новый трек получает новый номер, чтобы старые состояния/файлы не могли вернуть воспроизведение назад.
    if (listenSession && listenSession.role === 'host') listenTrackGeneration++;
    const track = getActivePlaylistTracks()[index];
    playlistTrackLoading = true;
    try {
        const blob = await playlistDbGet(track.id);
        if (!blob) {
            uiAlert('Не удалось загрузить этот трек — возможно, он был удалён в другом окне.');
            return;
        }
        if (playlistCurrentObjectUrl) URL.revokeObjectURL(playlistCurrentObjectUrl);
        playlistCurrentObjectUrl = URL.createObjectURL(blob);
        // Сбрасываем ползунок и таймер сразу, до загрузки метаданных нового трека,
        // чтобы он не "застревал" на позиции предыдущего трека.
        isDraggingListenerSeek = false;
        playlistSeek.value = '0';
        playlistSeek.max = '1000';
        updateSeekFill(playlistSeek);
        playlistTimeCurrent.textContent = formatPlaylistTime(0);
        playlistTimeDuration.textContent = formatPlaylistTime(0);
        playlistAudio.src = playlistCurrentObjectUrl;
        playlistAudio.currentTime = 0;
        playlistCurrentIndex = index;
        await playlistAudio.play();
        if (listenSession && listenSession.role === 'host') sendCurrentTrackToListenGuest();
    } catch (e) {
        console.warn('[Плейлист] Не удалось воспроизвести трек:', e);
    } finally {
        playlistTrackLoading = false;
    }
    refreshPlaylistUi();
}

function togglePlaylistPlayPause() {
    if (!getActivePlaylistTracks().length) return;
    if (playlistCurrentIndex === -1) {
        playPlaylistTrack(0);
        return;
    }
    if (playlistAudio.paused) {
        playlistAudio.play().catch(() => {});
    } else {
        playlistAudio.pause();
    }
    refreshPlaylistUi();
}

function playlistPrevTrack() {
    if (!getActivePlaylistTracks().length) return;
    if (playlistShuffle) {
        playPlaylistTrack(getRandomPlaylistIndex());
        return;
    }
    const idx = playlistCurrentIndex <= 0 ? getActivePlaylistTracks().length - 1 : playlistCurrentIndex - 1;
    playPlaylistTrack(idx);
}
function playlistNextTrack() {
    if (!getActivePlaylistTracks().length) return;
    if (playlistShuffle) {
        playPlaylistTrack(getRandomPlaylistIndex());
        return;
    }
    const idx = playlistCurrentIndex === -1 || playlistCurrentIndex >= getActivePlaylistTracks().length - 1 ? 0 : playlistCurrentIndex + 1;
    playPlaylistTrack(idx);
}

playlistAudio.addEventListener('play', refreshPlaylistUi);
playlistAudio.addEventListener('pause', refreshPlaylistUi);
playlistAudio.addEventListener('ended', () => playlistNextTrack());

// Если мы сейчас хост совместного прослушивания — держим собеседника в курсе
// пуска/паузы своего плейлиста (смена самого трека шлётся отдельно, из playPlaylistTrack).
playlistAudio.addEventListener('play', () => { if (!playlistTrackLoading && listenSession && listenSession.role === 'host') sendListenStateToGuest(); });
playlistAudio.addEventListener('pause', () => { if (!playlistTrackLoading && listenSession && listenSession.role === 'host') sendListenStateToGuest(); });
playlistAudio.addEventListener('seeked', () => { if (listenSession && listenSession.role === 'host') sendListenStateToGuest(); });

playlistPlayPauseBtn.addEventListener('click', togglePlaylistPlayPause);
playlistPrevBtn.addEventListener('click', playlistPrevTrack);
playlistNextBtn.addEventListener('click', playlistNextTrack);

// ---------- Перемотка своего плейлиста (владелец плейлиста всегда может перематывать;
// если сейчас идёт совместное прослушивание и мы хост — перемотка сама уедет
// собеседнику через событие 'seeked' на playlistAudio, см. блок совместного прослушивания) ----------
playlistAudio.addEventListener('loadedmetadata', () => {
    playlistSeek.max = String(Math.max(1, Math.floor(playlistAudio.duration * 10) || 1));
    playlistTimeDuration.textContent = formatPlaylistTime(playlistAudio.duration);
    updateSeekFill(playlistSeek);
});
playlistAudio.addEventListener('timeupdate', () => {
    if (isDraggingListenerSeek) return;
    playlistSeek.value = String(Math.floor((playlistAudio.currentTime || 0) * 10));
    playlistTimeCurrent.textContent = formatPlaylistTime(playlistAudio.currentTime);
    updateSeekFill(playlistSeek);
});
playlistSeek.addEventListener('mousedown', () => { isDraggingListenerSeek = true; });
playlistSeek.addEventListener('touchstart', () => { isDraggingListenerSeek = true; }, { passive: true });
playlistSeek.addEventListener('input', () => {
    const t = parseInt(playlistSeek.value, 10) / 10;
    playlistTimeCurrent.textContent = formatPlaylistTime(t);
    if (playlistCurrentIndex !== -1 && isFinite(playlistAudio.duration)) {
        playlistAudio.currentTime = t;
    }
});
function stopDraggingPlaylistSeek() { isDraggingListenerSeek = false; }
playlistSeek.addEventListener('mouseup', stopDraggingPlaylistSeek);
playlistSeek.addEventListener('touchend', stopDraggingPlaylistSeek);
playlistSeek.addEventListener('change', stopDraggingPlaylistSeek);

// ---------- Громкость своей музыки (плейлист + совместное прослушивание) — попап, как у собеседников ----------
function closePlaylistVolumePopover() {
    const existing = document.getElementById('playlist-volume-popover');
    if (existing) existing.remove();
    playlistVolumeRangeEl = null;
    document.removeEventListener('mousedown', onDocMouseDownForPlaylistVolumePopover, true);
}
function onDocMouseDownForPlaylistVolumePopover(e) {
    const pop = document.getElementById('playlist-volume-popover');
    if (pop && !pop.contains(e.target) && e.target !== playlistVolumeBtn) closePlaylistVolumePopover();
}
playlistVolumeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (document.getElementById('playlist-volume-popover')) { closePlaylistVolumePopover(); return; }
    const pop = document.createElement('div');
    pop.id = 'playlist-volume-popover';
    pop.className = 'user-volume-popover fade-in';
    pop.innerHTML = `
        <div class="user-volume-popover-title">Громкость музыки</div>
        <input type="range" id="playlist-volume-range" min="0" max="100" step="1" value="${playlistVolumePercent}">
        <div class="user-volume-popover-value">${playlistVolumePercent}%</div>
        <span class="profile-hint">Только у вас — на плейлист и совместное прослушивание</span>
    `;
    document.body.appendChild(pop);
    const anchorRect = playlistVolumeBtn.getBoundingClientRect();
    const popWidth = 220;
    pop.style.left = `${Math.max(8, Math.min(anchorRect.left, window.innerWidth - popWidth - 8))}px`;
    pop.style.bottom = `${window.innerHeight - anchorRect.top + 8}px`;
    playlistVolumeRangeEl = pop.querySelector('#playlist-volume-range');
    const valueLabel = pop.querySelector('.user-volume-popover-value');
    playlistVolumeRangeEl.addEventListener('input', (ev) => {
        const val = parseInt(ev.target.value, 10);
        valueLabel.textContent = `${val}%`;
        playlistVolumePercent = val;
        setPlaylistVolumePercent(val);
    });
    playlistVolumeRangeEl.addEventListener('click', (ev) => ev.stopPropagation());
    setTimeout(() => document.addEventListener('mousedown', onDocMouseDownForPlaylistVolumePopover, true), 0);
});
playlistWidgetInfo.addEventListener('click', () => {
    switchSettingsTab('playlist');
    settingsModal.style.display = 'flex';
});

async function addPlaylistTracks(files, targetFolderId) {
    const folderId = (targetFolderId && playlistFolders.some(f => f.id === targetFolderId)) ? targetFolderId : playlistActiveFolderId;
    for (const file of Array.from(files || [])) {
        if (file.size > PLAYLIST_MAX_TRACK_SIZE) {
            uiAlert(`Файл «${file.name}» слишком большой (максимум 20 МБ).`);
            continue;
        }
        const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
        try {
            await playlistDbPut(id, file);
            playlistTracks.push({
                id,
                name: file.name,
                addedAt: Date.now(),
                folderId
            });
            savePlaylistMeta(playlistTracks);
        } catch (e) {
            console.warn('[Плейлист] Не удалось сохранить трек:', e);
            uiAlert(`Не удалось сохранить трек «${file.name}».`);
        }
    }
    refreshPlaylistUi();
}

async function removePlaylistTrack(id) {
    const anyTrack = playlistTracks.find(t => t.id === id);
    if (!anyTrack) return;
    if (anyTrack.folderId !== playlistActiveFolderId) {
        // трек из другого (не текущего) плейлиста: текущее воспроизведение не затрагиваем
        playlistTracks = playlistTracks.filter(t => t.id !== id);
        savePlaylistMeta(playlistTracks);
        try { await playlistDbDelete(id); } catch (e) { /* ignore */ }
        refreshPlaylistUi();
        return;
    }
    const activeTracks = getActivePlaylistTracks();
    const index = activeTracks.findIndex(t => t.id === id);
    if (index === -1) return;
    const isCurrent = index === playlistCurrentIndex;
    if (isCurrent) {
        playlistAudio.pause();
        playlistAudio.removeAttribute('src');
        if (playlistCurrentObjectUrl) { URL.revokeObjectURL(playlistCurrentObjectUrl); playlistCurrentObjectUrl = null; }
        playlistCurrentIndex = -1;
    } else if (index < playlistCurrentIndex) {
        playlistCurrentIndex -= 1;
    }
    playlistTracks = playlistTracks.filter(t => t.id !== id);
    savePlaylistMeta(playlistTracks);
    try { await playlistDbDelete(id); } catch (e) { /* ignore */ }
    refreshPlaylistUi();
}

playlistFileInput.addEventListener('change', () => {
    if (playlistFileInput.files && playlistFileInput.files.length) {
        addPlaylistTracks(playlistFileInput.files, playlistAddTargetFolderId);
    }
    playlistAddTargetFolderId = null;
    playlistFileInput.value = '';
});

refreshPlaylistUi();

// ==================== Совместное прослушивание плейлиста (2 человека) ====================
// Идея: приглашение/ответ/завершение идут через сервер (ретрансляция по peerId внутри
// голосовой комнаты — см. 'listen invite' и т.п. в server.js). А сама синхронизация
// (какой трек, играет/пауза, текущее время) и передача самого файла трека — НАПРЯМУЮ
// между двумя клиентами через отдельный PeerJS DataConnection, без участия сервера.
// Инициатор приглашения становится "хостом" (его плейлист — источник истины),
// принявший приглашение — "гостем" (просто зеркалит то, что играет у хоста).

let listenSession = null; // { peerId, username, role: 'host' | 'guest', conn }
let pendingIncomingListenInvite = null; // { peerId, username }
let pendingOutgoingListenInviteTo = null; // peerId, кому только что отправили приглашение
let listenInviteTimeoutId = null;
let listenSyncIntervalId = null;
const listenGuestAudio = new Audio(); // отдельный аудио-элемент гостя, не трогает свой плейлист
listenGuestAudio.volume = playlistVolumeToGain(playlistVolumePercent);
let listenGuestObjectUrl = null;
let listenGuestTrackMeta = null; // ждём бинарные данные трека после метаданных
let listenTrackGeneration = 0; // защищает гостя от запоздавших данных старого трека
let isDraggingListenerSeek = false; // хост сейчас тянет ползунок перемотки — не перетираем его значение

function closeListenInviteBanner() {
    const el = document.getElementById('listen-invite-banner');
    if (el) el.remove();
    if (listenInviteTimeoutId) { clearTimeout(listenInviteTimeoutId); listenInviteTimeoutId = null; }
}

function showListenInviteBanner(peerId, username) {
    closeListenInviteBanner();
    pendingIncomingListenInvite = { peerId, username };
    const banner = document.createElement('div');
    banner.id = 'listen-invite-banner';
    banner.className = 'fade-in';
    banner.innerHTML = `
        <div class="listen-invite-text"><b style="color:${getUserColor(username)}">${escapeHtml(username)}</b> предлагает послушать музыку вместе</div>
        <div class="listen-invite-actions">
            <button class="listen-invite-decline" type="button">Отклонить</button>
            <button class="listen-invite-accept" type="button">Принять</button>
        </div>
    `;
    document.body.appendChild(banner);
    banner.querySelector('.listen-invite-accept').addEventListener('click', () => acceptListenInvite());
    banner.querySelector('.listen-invite-decline').addEventListener('click', () => declineListenInvite());

    // Приглашение "протухает" через 30 секунд, если не ответили
    listenInviteTimeoutId = setTimeout(() => {
        if (pendingIncomingListenInvite && pendingIncomingListenInvite.peerId === peerId) {
            declineListenInvite();
        }
    }, 30000);
}

function acceptListenInvite() {
    if (!pendingIncomingListenInvite) return;
    const { peerId, username } = pendingIncomingListenInvite;
    pendingIncomingListenInvite = null;
    closeListenInviteBanner();

    socket.emit('listen invite response', { toPeerId: peerId, accepted: true });

    // Свою локальную музыку на время сессии останавливаем, чтобы не играли две дорожки разом
    if (!playlistAudio.paused) playlistAudio.pause();

    if (!myPeer) return;
    try {
        const conn = myPeer.connect(peerId, { label: 'listen-sync', reliable: true, serialization: 'binary' });
        conn.on('open', () => setupListenSession(conn, 'guest', peerId, username));
        conn.on('error', (e) => {
            console.warn('[Совместное прослушивание] Ошибка соединения:', e);
            showToast('Не удалось подключиться к собеседнику для совместного прослушивания.');
        });
    } catch (e) {
        console.warn('[Совместное прослушивание] Не удалось создать соединение:', e);
    }
}

function declineListenInvite() {
    if (!pendingIncomingListenInvite) { closeListenInviteBanner(); return; }
    const { peerId } = pendingIncomingListenInvite;
    pendingIncomingListenInvite = null;
    closeListenInviteBanner();
    socket.emit('listen invite response', { toPeerId: peerId, accepted: false });
}

function sendListenInvite(peerId, username) {
    if (listenSession) {
        showToast('Вы уже слушаете музыку вместе с кем-то — сначала завершите текущую сессию.');
        return;
    }
    pendingOutgoingListenInviteTo = peerId;
    socket.emit('listen invite', { toPeerId: peerId });
    showToast(`Приглашение отправлено: ${username}`);
    setTimeout(() => {
        if (pendingOutgoingListenInviteTo === peerId) pendingOutgoingListenInviteTo = null;
    }, 30000);
}

// Вызывается, когда PeerJS сообщает о входящем DataConnection — принимаем только
// ожидаемое соединение для совместного прослушивания (остальное не трогаем).
function handleIncomingListenDataConnection(conn) {
    if (conn.label !== 'listen-sync') return;
    if (pendingOutgoingListenInviteTo !== conn.peer) {
        // Соединение не от того, кого мы приглашали (либо мы никого не приглашали) — не принимаем.
        try { conn.close(); } catch (e) {}
        return;
    }
    const peerId = conn.peer;
    pendingOutgoingListenInviteTo = null;
    const username = (connectedUsers[peerId] && connectedUsers[peerId].username) || 'Собеседник';
    conn.on('open', () => setupListenSession(conn, 'host', peerId, username));
}

function refreshListenSessionUi() {
    if (!listenSession) {
        listenSessionBar.classList.remove('active');
        listenSessionSeekRow.classList.remove('visible');
        listenSessionVolumeRow.classList.remove('visible');
        if (playlistWidget) playlistWidget.classList.remove('hidden-by-listen');
        return;
    }
    listenSessionBar.classList.add('active');
    listenSessionBarText.innerHTML = listenSession.role === 'host'
        ? `с <b style="color:${getUserColor(listenSession.username)}">${escapeHtml(listenSession.username)}</b> — перематываете вы`
        : `с <b style="color:${getUserColor(listenSession.username)}">${escapeHtml(listenSession.username)}</b> — перематывает собеседник`;

    // Своя перемотка (у хоста) и своя громкость уже есть в обычном виджете плейлиста —
    // гостю же нужен отдельный (только для чтения) прогресс и своя громкость здесь.
    const isGuest = listenSession.role === 'guest';
    listenSessionSeekRow.classList.toggle('visible', isGuest);
    listenSessionVolumeRow.classList.toggle('visible', isGuest);
    (listenSessionTrackName.closest('.marq') || listenSessionTrackName).style.display = isGuest ? '' : 'none';
    if (isGuest) listenSessionVolume.value = String(Math.min(100, playlistVolumePercent));

    // Пока вам транслируют чужой плейлист (вы гость), свой модуль управления
    // треками не нужен — прячем, чтобы не путал и не мешал.
    if (playlistWidget) playlistWidget.classList.toggle('hidden-by-listen', isGuest);
}

function setupListenSession(conn, role, peerId, username) {
    if (listenSession) {
        try { listenSession.conn.close(); } catch (e) {}
    }
    listenSession = { peerId, username, role, conn };
    refreshListenSessionUi();
    showToast(role === 'host'
        ? `${username} присоединился к совместному прослушиванию`
        : `Вы слушаете музыку вместе с ${username}`);

    conn.on('data', (msg) => handleListenSyncMessage(msg));
    conn.on('close', () => endListenSession(true));
    conn.on('error', () => endListenSession(true));

    if (role === 'host') {
        // Гость только что подключился — сразу шлём ему текущий трек, если он есть
        if (playlistCurrentIndex !== -1) {
            sendCurrentTrackToListenGuest();
        }
        startListenHostSyncLoop();
    }
}

async function sendCurrentTrackToListenGuest() {
    if (!listenSession || listenSession.role !== 'host') return;
    const track = getActivePlaylistTracks()[playlistCurrentIndex];
    if (!track) return;
    const sessionAtStart = listenSession;
    const generation = ++listenTrackGeneration;
    try {
        const blob = await playlistDbGet(track.id);
        if (!blob || listenSession !== sessionAtStart || listenTrackGeneration !== generation) return;
        const buffer = await blob.arrayBuffer();
        if (listenSession !== sessionAtStart || listenTrackGeneration !== generation) return;
        listenSession.conn.send({
            type: 'track-meta',
            generation,
            name: track.name,
            mime: blob.type || 'audio/mpeg',
            currentTime: playlistAudio.currentTime || 0,
            playing: !playlistAudio.paused
        });
        listenSession.conn.send({ type: 'track-data', generation, buffer });
    } catch (e) {
        console.warn('[Совместное прослушивание] Не удалось отправить трек собеседнику:', e);
    }
}

function sendListenStateToGuest() {
    if (!listenSession || listenSession.role !== 'host') return;
    listenSession.conn.send({
        type: 'state',
        generation: listenTrackGeneration,
        playing: !playlistAudio.paused,
        currentTime: playlistAudio.currentTime || 0
    });
}

function startListenHostSyncLoop() {
    if (listenSyncIntervalId) clearInterval(listenSyncIntervalId);
    // Раз в 4 секунды подстраховочно шлём текущее время — на случай рассинхрона у гостя
    listenSyncIntervalId = setInterval(() => {
        if (listenSession && listenSession.role === 'host' && !playlistAudio.paused) {
            sendListenStateToGuest();
        }
    }, 4000);
}

function handleListenSyncMessage(msg) {
    if (!listenSession || listenSession.role !== 'guest') return;

    // Новый формат трека: метаданные и бинарные данные имеют один generation.
    if (msg && typeof msg === 'object' && msg.type === 'track-meta') {
        listenGuestTrackMeta = msg;
        return;
    }

    if (msg && typeof msg === 'object' && msg.type === 'track-data') {
        const meta = listenGuestTrackMeta;
        if (!meta || meta.generation !== msg.generation) return;
        listenGuestTrackMeta = null;
        try {
            const blob = new Blob([msg.buffer], { type: meta.mime || 'audio/mpeg' });
            if (listenGuestObjectUrl) URL.revokeObjectURL(listenGuestObjectUrl);
            listenGuestObjectUrl = URL.createObjectURL(blob);
            listenGuestAudio.src = listenGuestObjectUrl;
            const applyState = () => {
                listenGuestAudio.currentTime = Number(meta.currentTime) || 0;
                if (meta.playing) listenGuestAudio.play().catch(() => {});
                else listenGuestAudio.pause();
            };
            if (listenGuestAudio.readyState >= 1) applyState();
            else listenGuestAudio.addEventListener('loadedmetadata', applyState, { once: true });
            listenSessionTrackName.textContent = stripExt(meta.name);
        } catch (e) {
            console.warn('[Совместное прослушивание] Не удалось воспроизвести полученный трек:', e);
        }
        return;
    }

    // Совместимость со старыми клиентами: обычный ArrayBuffer после track-meta.
    const isBinary = msg instanceof ArrayBuffer || msg instanceof Uint8Array || msg instanceof Blob;
    if (isBinary) {
        if (!listenGuestTrackMeta) return;
        const meta = listenGuestTrackMeta;
        listenGuestTrackMeta = null;
        try {
            const blob = msg instanceof Blob ? msg : new Blob([msg], { type: meta.mime || 'audio/mpeg' });
            if (listenGuestObjectUrl) URL.revokeObjectURL(listenGuestObjectUrl);
            listenGuestObjectUrl = URL.createObjectURL(blob);
            listenGuestAudio.src = listenGuestObjectUrl;
            const applyState = () => {
                listenGuestAudio.currentTime = Number(meta.currentTime) || 0;
                if (meta.playing) listenGuestAudio.play().catch(() => {});
                else listenGuestAudio.pause();
            };
            if (listenGuestAudio.readyState >= 1) applyState();
            else listenGuestAudio.addEventListener('loadedmetadata', applyState, { once: true });
            listenSessionTrackName.textContent = stripExt(meta.name);
        } catch (e) {
            console.warn('[Совместное прослушивание] Не удалось воспроизвести полученный трек:', e);
        }
        return;
    }

    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'state') {
        // Состояние старого трека не должно перематывать новый трек назад.
        if (msg.generation && listenGuestTrackMeta && msg.generation !== listenGuestTrackMeta.generation) return;
        if (msg.playing && listenGuestAudio.paused) listenGuestAudio.play().catch(() => {});
        if (!msg.playing && !listenGuestAudio.paused) listenGuestAudio.pause();
        if (typeof msg.currentTime === 'number' && Math.abs(listenGuestAudio.currentTime - msg.currentTime) > 1.5) {
            listenGuestAudio.currentTime = msg.currentTime;
        }
        return;
    }
}
function endListenSession(silent) {
    if (!listenSession) return;
    const wasHost = listenSession.role === 'host';
    const peerId = listenSession.peerId;
    try { listenSession.conn.close(); } catch (e) {}
    listenSession = null;
    listenGuestTrackMeta = null;
    listenTrackGeneration++;
    if (listenSyncIntervalId) { clearInterval(listenSyncIntervalId); listenSyncIntervalId = null; }

    listenGuestAudio.pause();
    listenGuestAudio.removeAttribute('src');
    if (listenGuestObjectUrl) { URL.revokeObjectURL(listenGuestObjectUrl); listenGuestObjectUrl = null; }
    listenSessionTrackName.textContent = 'Нет трека';
    listenSessionSeek.value = '0';
    updateSeekFill(listenSessionSeek);
    listenSessionTimeCurrent.textContent = '0:00';
    listenSessionTimeDuration.textContent = '0:00';

    refreshListenSessionUi();

    if (!silent) {
        socket.emit('listen session end', { toPeerId: peerId });
        showToast('Совместное прослушивание завершено');
    } else {
        showToast('Собеседник вышел из совместного прослушивания');
    }
}

listenSessionBarStop.addEventListener('click', () => endListenSession(false));

// Прогресс воспроизведения у гостя — только для чтения (перематывает исключительно хост)
listenGuestAudio.addEventListener('loadedmetadata', () => {
    listenSessionSeek.max = String(Math.max(1, Math.floor(listenGuestAudio.duration * 10) || 1));
    listenSessionTimeDuration.textContent = formatPlaylistTime(listenGuestAudio.duration);
    updateSeekFill(listenSessionSeek);
});
listenGuestAudio.addEventListener('timeupdate', () => {
    listenSessionSeek.value = String(Math.floor((listenGuestAudio.currentTime || 0) * 10));
    updateSeekFill(listenSessionSeek);
    listenSessionTimeCurrent.textContent = formatPlaylistTime(listenGuestAudio.currentTime);
});

// Громкость гостя у себя — своя, не влияет на хоста и наоборот
listenSessionVolume.addEventListener('input', () => {
    const val = parseInt(listenSessionVolume.value, 10);
    playlistVolumePercent = val;
    setPlaylistVolumePercent(val);
});

socket.on('listen invite', ({ fromPeerId, fromUsername, toPeerId } = {}) => {
    if (toPeerId !== myPeerId) return;
    if (listenSession) {
        // Уже в сессии — сразу вежливо отклоняем, не показывая баннер
        socket.emit('listen invite response', { toPeerId: fromPeerId, accepted: false });
        return;
    }
    showListenInviteBanner(fromPeerId, fromUsername || 'Участник');
});

socket.on('listen invite response', ({ fromPeerId, fromUsername, toPeerId, accepted } = {}) => {
    if (toPeerId !== myPeerId) return;
    if (pendingOutgoingListenInviteTo !== fromPeerId) return;
    if (!accepted) {
        pendingOutgoingListenInviteTo = null;
        showToast(`${fromUsername || 'Собеседник'} отклонил приглашение`);
    }
    // Если accepted === true, ждём входящий PeerJS DataConnection
    // (см. handleIncomingListenDataConnection) — именно он завершает установку сессии.
});

socket.on('listen session end', ({ fromPeerId, toPeerId } = {}) => {
    if (toPeerId !== myPeerId) return;
    if (listenSession && listenSession.peerId === fromPeerId) {
        endListenSession(true);
    }
});

// "Заглушка" видеотрека: добавляется в каждый звонок с самого начала (вместе с аудио),
// чтобы видео-канал в WebRTC-соединении уже существовал у всех участников.
// Включение демонстрации — это просто подмена трека (replaceTrack), БЕЗ пересоздания
// звонка, поэтому чужие соединения никогда не рвутся и метаданные не путаются.
let placeholderVideoTrack = null;

// То же самое, но для звука демонстрации: отдельный (второй) аудиотрек в потоке.
// По умолчанию — полная тишина; когда включается демонстрация со звуком (захват экрана
// с audio:true), этот трек подменяется на реальный звук демонстрации через replaceTrack.
let placeholderDemoAudioTrack = null;
let currentDemoAudioTrack = null; // текущий трек в "слоте" звука демонстрации (плейсхолдер или реальный)

function createSilentAudioTrack() {
    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    const destination = audioContext.createMediaStreamDestination();
    return destination.stream.getAudioTracks()[0];
}

// Кто из участников сейчас реально показывает демонстрацию (по peerId).
// Не путать с наличием видеотрека в потоке — он есть всегда (либо реальный, либо заглушка).
const sharingPeers = new Set();

// Последний полученный MediaStream от каждого собеседника — нужен, чтобы можно было
// показать/скрыть видео-плитку в любой момент, не дожидаясь нового события 'stream'.
let remoteStreamsByPeer = {};

function createPlaceholderVideoTrack() {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 2;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, 2, 2);
    const stream = canvas.captureStream(1);
    return stream.getVideoTracks()[0];
}

const PROFILE_STORAGE_KEY = 'voicechat_profile';

function saveProfileToStorage() {
    try {
        localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({
            username: currentUser.username,
            displayName: currentUser.displayName || '',
            banner: currentUser.banner || '',
            avatar: currentUser.avatar,
            token: currentUser.token || null
        }));
    } catch (e) {
        console.warn('[Внимание] Не удалось сохранить профиль локально:', e);
    }
}

function loadProfileFromStorage() {
    try {
        const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

function clearProfileStorage() {
    try { localStorage.removeItem(PROFILE_STORAGE_KEY); } catch (e) { /* ignore */ }
}

// Отправляет на страницу входа (login.html); notice и ник показываются там над формой
function goToLoginPage(notice, username) {
    try {
        if (notice) sessionStorage.setItem('mute_login_notice', notice);
        if (username) sessionStorage.setItem('mute_login_user', username);
    } catch (e) { /* ignore */ }
    location.replace('login.html');
}

// ---------- Продление сессии (автовход) ----------
// Токен аккаунта живёт 30 дней и хранится в профиле. Чтобы не приходилось перезаходить:
//  • при запуске/обновлении страницы токен тихо продлевается на сервере (/auth/refresh);
//  • то же раз в несколько часов и при возврате в окно;
//  • если запрос с токеном вернул 401, один раз продлеваем и повторяем запрос.
// Результат: 'ok' — продлён; 'invalid' — сервер токен не признаёт (нужен пароль);
// 'offline' — сервер недоступен (остаёмся на прежнем токене и пробуем позже).
let lastTokenRefreshAt = 0;
let tokenRefreshPromise = null;
async function refreshAuthToken() {
    if (!currentUser.token) return 'invalid';
    if (tokenRefreshPromise) return tokenRefreshPromise;
    tokenRefreshPromise = (async () => {
        try {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
            const res = await fetch('/auth/refresh', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${currentUser.token}` },
                signal: ctrl ? ctrl.signal : undefined
            });
            if (timer) clearTimeout(timer);
            if (res.status === 401) return 'invalid';
            if (!res.ok) return 'offline';
            const data = await res.json();
            if (!data || !data.token) return 'offline';
            currentUser.token = data.token;
            if (data.username) currentUser.username = data.username;
            if (data.avatar) currentUser.avatar = data.avatar;
            if (data.displayName !== undefined) currentUser.displayName = data.displayName || '';
            if (data.banner !== undefined) currentUser.banner = data.banner || '';
            lastTokenRefreshAt = Date.now();
            saveProfileToStorage();
            return 'ok';
        } catch (e) {
            return 'offline';
        } finally {
            tokenRefreshPromise = null;
        }
    })();
    return tokenRefreshPromise;
}

// fetch с токеном: при 401 продлевает сессию и повторяет запрос один раз
async function authFetch(url, options = {}) {
    const withToken = () => ({
        ...options,
        headers: { ...(options.headers || {}), 'Authorization': `Bearer ${currentUser.token}` }
    });
    let res = await fetch(url, withToken());
    if (res.status === 401 && currentUser.token) {
        const r = await refreshAuthToken();
        if (r === 'ok') res = await fetch(url, withToken());
        else if (r === 'invalid') notifySessionExpired();
    }
    return res;
}

let sessionExpiredNotified = false;
function notifySessionExpired() {
    if (sessionExpiredNotified) return;
    sessionExpiredNotified = true;
    showToast('Сессия истекла — войдите заново (Настройки → Профиль → Выйти).', 8000);
}

// Каждые 6 часов и при возврате в окно (если прошло больше часа) — тихо продлеваем сессию
setInterval(() => { if (currentUser.token) refreshAuthToken(); }, 6 * 60 * 60 * 1000);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentUser.token && Date.now() - lastTokenRefreshAt > 60 * 60 * 1000) refreshAuthToken();
});

// Сервер сообщает, что выбранный ник уже занят — либо зарегистрированным аккаунтом,
// либо другим человеком, который прямо сейчас подключён под этим же именем — и подставил другой.
socket.on('username protected', ({ requested, assignedUsername }) => {
    currentUser.username = assignedUsername;
    saveProfileToStorage();

    if (profileUsernameInput) profileUsernameInput.value = assignedUsername;

    const localWrapName = document.querySelector('#local-video-wrap .video-username');
    if (localWrapName) {
        localWrapName.innerText = `${assignedUsername} (Вы)`;
        localWrapName.style.color = getUserColor(assignedUsername);
    }

    uiAlert(`Ник «${requested}» уже занят (аккаунтом или другим участником, который сейчас онлайн). Вам временно присвоен ник «${assignedUsername}». Если это ваш аккаунт — войдите через вкладку «Вход».`);
});

// ---------- Восстановление после разрыва соединения ----------
// socket.io-client сам переподключается при обрыве (сон ноутбука, разрыв Wi-Fi,
// сворачивание/фоновый режим приложения), но при новом подключении сервер выдаёт
// НОВЫЙ socket.id — это фактически новое соединение с нуля, без socket.data (ника)
// и без членства в комнате (rooms[room][id] сервер уже удалил при разрыве прежнего
// сокета). Раньше клиент после такого разрыва не переотправлял ни 'register user',
// ни 'join room' — сам он продолжал считать себя "в комнате" (currentUser.room не
// сбрасывался), но для сервера и всех остальных участников фактически исчезал:
// переставал приходить в 'room users', никто не получал от него 'mute state',
// а сам он переставал получать обновления о других — в том числе не видел, кто из
// уже присутствующих в муте/дефене. Теперь при восстановлении соединения заново
// регистрируемся и, если были в голосовом канале, заново в него заходим.
let hasConnectedBefore = false;
let wasEverDisconnected = false; // отличаем "первое подключение" от "реконнект после обрыва"

// Сам разрыв socket.io: сон ноутбука, обрыв Wi-Fi, сворачивание в фон, а также рестарт/
// деплой сервера (Render убивает старый процесс — все сокеты на нём рвутся разом).
// Показываем баннер сразу — иначе выглядит так, будто приложение "просто перестало
// отвечать", хотя socket.io-client уже в фоне сам пытается переподключиться.
socket.on('disconnect', (reason) => {
    console.warn('[Соединение] Разрыв:', reason);
    wasEverDisconnected = true;
    // 'io client disconnect' — это наш собственный вызов socket.disconnect() (например, logout),
    // баннер тут не нужен: мы сами закрыли соединение и ничего восстанавливать не будем.
    if (reason === 'io client disconnect') return;
    setConnectionBanner(true, 'Соединение потеряно — переподключаемся…');
});

// На каждую попытку реконнекта socket.io обновляем текст баннера, чтобы было видно,
// что клиент не завис, а реально пытается достучаться до сервера.
socket.io.on('reconnect_attempt', (attempt) => {
    setConnectionBanner(true, `Переподключение… (попытка ${attempt})`);
});

socket.on('connect', () => {
    if (!hasConnectedBefore) {
        hasConnectedBefore = true;
        return; // первое подключение — обычная инициализация и так идёт по остальному коду
    }
    console.log('[Соединение] Восстановлено после разрыва — заново регистрируемся на сервере.');
    setConnectionBanner(true, 'Соединение восстановлено — синхронизируем комнату…');

    // Новый сокет на сервере «чистый»: он не в голосовой комнате и не в комнате чата
    // (та, из которой приходят обновления списка участников и сообщения). Поэтому после
    // обрыва (фоновая вкладка, сон ноутбука, прокси Render) восстанавливаем всё сами.
    const restoreSubscriptions = () => {
        if (currentUser.room) {
            socket.emit('join room', { room: currentUser.room, peerId: myPeerId, micMuted: isMuted, deafened: isDeafened, auto: true });
    sendGateInfo(true);
        }
        if (selectedRoom) {
            // заодно перезагрузит историю чата — подтянет пропущенные сообщения
            socket.emit('select chat room', { room: selectedRoom });
            socket.emit('get room users', selectedRoom);
        }
        // Сигнальное WebSocket-соединение PeerJS — отдельное от socket.io и от этого
        // разрыва не лечится автоматически. Если оно тоже отвалилось, поднимаем его,
        // иначе после реконнекта чат работает, а входящие/исходящие звонки — нет.
        if (myPeer && !myPeer.destroyed && myPeer.disconnected) {
            try { myPeer.reconnect(); } catch (e) { /* ignore */ }
        }
        // Баннер прячем не сразу по факту TCP-коннекта, а только теперь, когда
        // реально отправлены все запросы на восстановление комнаты/чата/звонков.
        setConnectionBanner(false);
        if (wasEverDisconnected) showToast('Соединение восстановлено', 3000);
    };

    if (myPeerId) {
        // Ждём подтверждения регистрации (ник на сервере уже выставлен), и только потом входим в канал.
        // Таймаут — на случай, если ответ потерялся: всё равно восстанавливаемся.
        socket.timeout(5000).emit('register user', {
            username: currentUser.username,
            avatar: currentUser.avatar,
            displayName: currentUser.displayName || '',
            banner: currentUser.banner || '',
            activity: currentUser.activity || null,
            peerId: myPeerId,
            token: currentUser.token || null
        }, () => {
            requestMyServers();
            restoreSubscriptions();
        });
    } else {
        restoreSubscriptions();
    }
});

// Сам вход в приложение — вынесено отдельно, чтобы можно было вызвать
// как по клику "Войти в чат", так и автоматически при повторном открытии
// сайта (профиль уже сохранён в браузере, повторно логиниться не нужно).
async function completeLogin() {
    appContainer.style.display = 'flex';

    await initMediaStream();
    await loadMicrophones();

    if (!placeholderVideoTrack) {
        placeholderVideoTrack = createPlaceholderVideoTrack();
    }
    if (!localMediaStream.getVideoTracks().includes(placeholderVideoTrack)) {
        localMediaStream.addTrack(placeholderVideoTrack);
    }

    if (!placeholderDemoAudioTrack) {
        placeholderDemoAudioTrack = createSilentAudioTrack();
    }
    currentDemoAudioTrack = placeholderDemoAudioTrack;
    if (!localMediaStream.getAudioTracks().includes(placeholderDemoAudioTrack)) {
        localMediaStream.addTrack(placeholderDemoAudioTrack);
    }

    await initPeer();
    syncMyGifsFromServer(); // коллекция GIF из аккаунта (в фоне, без ожидания)
}

// Список ICE-серверов (STUN + TURN) для установки соединения между собеседниками.
// БЕЗ ЭТОГО у new Peer() используются только серверы по умолчанию из PeerJS
// (google-STUN + один бесплатный общий TURN на peerjs.com), которых для part
// прямого P2P-соединения вроде между двумя друзьями в одной сети — достаточно,
// но если третий человек сидит за более строгим NAT/firewall (мобильный интернет,
// корпоративная/учебная сеть, некоторые роутеры) и прямое соединение невозможно,
// а единственный бесплатный TURN-сервер PeerJS перегружен или недоступен —
// его WebRTC-соединение с остальными вообще не устанавливается: он никого не
// слышит, его не слышно и не видно демку (потому что медиапоток просто никогда
// не доходит), а связанные с этим соединением ползунки громкости не действуют
// (не на что влиять — аудиоузлы создаются только после реального прихода потока).
// Добавляем несколько независимых STUN/TURN-серверов, чтобы у браузера было
// больше путей для установления соединения.
// Запасной вариант, если TURN на сервере не настроен (не заданы TURN_KEY_ID / TURN_KEY_API_TOKEN)
// или запрос к /api/ice-servers не удался (сеть, сервер недоступен и т.п.) — бесплатный
// общий STUN от Cloudflare/Google и общедоступный Open Relay Project TURN (он ненадёжный).
const FALLBACK_ICE_SERVERS = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'turn:global.relay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:global.relay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turns:global.relay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
];

// Список ICE-серверов (STUN + TURN) для установки соединения между собеседниками.
// Берём его с бэкенда (/api/ice-servers): при настроенном Cloudflare TURN он отдаёт свежие
// короткоживущие креды — это надёжнее общего openrelayproject.
// Если бэкенд не настроен или недоступен — используем FALLBACK_ICE_SERVERS.
async function loadIceServersConfig() {
    try {
        const res = await fetch('/api/ice-servers');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data && data.configured && Array.isArray(data.iceServers) && data.iceServers.length) {
            console.log('[ICE] Используются TURN/STUN-серверы Cloudflare:',
                data.iceServers.map(s => Array.isArray(s.urls) ? s.urls.join(',') : s.urls).join(' | '));
            // Публичный STUN добавляем на всякий случай — он бесплатный и не расходует трафик TURN.
            const hasGoogleStun = data.iceServers.some(s => String(s.urls).includes('stun.l.google.com'));
            const servers = hasGoogleStun ? data.iceServers : [...data.iceServers, { urls: 'stun:stun.l.google.com:19302' }];
            return { iceServers: servers, sdpSemantics: 'unified-plan', iceCandidatePoolSize: 2 };
        }
        console.warn('[ICE] Причина от сервера:', data && data.reason, data && data.env);
        console.warn('[ICE] Сервер сообщил, что Cloudflare TURN НЕ настроен (нет TURN_KEY_ID / TURN_KEY_API_TOKEN, ' +
            'либо запрос к Cloudflare упал — смотри логи сервера). Используем общий openrelayproject — ' +
            'он часто не работает, и участники из разных сетей могут не слышать друг друга.');
    } catch (err) {
        console.warn('[ICE] Не удалось получить ICE-серверы с сервера, используем запасной список:', err);
    }
    return { iceServers: FALLBACK_ICE_SERVERS, sdpSemantics: 'unified-plan', iceCandidatePoolSize: 2 };
}

async function initPeer() {
    if (myPeer) return;
    const iceConfig = await loadIceServersConfig();
    if (myPeer) return; // на случай повторного вызова, пока ждали ответ сервера
    myPeer = new Peer({ config: iceConfig });

    myPeer.on('open', (id) => {
        myPeerId = id;
        console.log('[Peer] Мой Peer ID:', id);
        // После подтверждения регистрации сервер уже знает, кто мы (и вошли ли в аккаунт) —
        // только теперь можно получить полный список своих серверов, общий для всех устройств.
        socket.timeout(5000).emit('register user', {
            username: currentUser.username,
            avatar: currentUser.avatar,
            displayName: currentUser.displayName || '',
            banner: currentUser.banner || '',
            activity: currentUser.activity || null,
            peerId: id,
            token: currentUser.token || null
        }, () => requestMyServers());
    });

    myPeer.on('call', (call) => {
        console.log('[Звонок] Входящий звонок от:', call.peer);
        call.answer(localMediaStream, { sdpTransform: callSdpTransform });
        // ВАЖНО: обновлять connectedUsers по call.metadata можно только здесь, на
        // ПРИНИМАЮЩЕЙ стороне — тут call.metadata реально описывает того, кто звонит
        // (call.peer). На звонящей стороне (см. myPeer.call(...) ниже) в metadata
        // кладутся СВОИ СОБСТВЕННЫЕ username/avatar, чтобы представиться собеседнику —
        // если применить тот же код там, мы припишем звонящему (то есть себе) данные
        // собеседнику, которому звоним. Раньше это обновление жило внутри общей
        // handleIncomingCall(), вызываемой с обеих сторон, — поэтому у того из двух
        // участников, кто оказывался звонящим (кто именно — зависит от сравнения их
        // PeerJS ID, который выдаётся заново при каждом полном перезаходе), собеседник
        // отображался под ЕГО СОБСТВЕННЫМ ником и аватаркой.
        if (call.metadata && call.metadata.username && !isPeerRecentlyLeft(call.peer)) {
            const prev = connectedUsers[call.peer] || {};
            connectedUsers[call.peer] = { ...prev, username: call.metadata.username, avatar: call.metadata.avatar };
            rememberProfile(call.metadata.username, call.metadata);
            updateVoiceUsersList();
        }
        handleIncomingCall(call);
    });

    // Входящий DataConnection — используется только для совместного прослушивания
    // плейлиста (см. handleIncomingListenDataConnection ниже).
    myPeer.on('connection', (conn) => {
        if (conn.label === 'profile') { attachProfileConn(conn); return; }
        if (conn.label === 'demo-video') { attachDemoRxConn(conn); return; }
        handleIncomingListenDataConnection(conn);
    });

    myPeer.on('error', (err) => {
        console.error('[Ошибка] PeerJS:', err);

        // Собеседник в этот момент не зарегистрирован на сигнальном сервере PeerJS
        // (переподключается, вкладка засыпает и т.п.). Заготовка звонка при этом остаётся
        // в activeCalls в состоянии ICE "new" НАВСЕГДА — браузер не считает это ошибкой,
        // 'failed' никогда не наступает, и 'room users' больше не пытается перезвонить.
        // Убираем такой звонок сразу и планируем повтор.
        if (err && err.type === 'peer-unavailable') {
            const m = /peer\s+(\S+)/i.exec(String(err.message || ''));
            const pid = m && m[1];
            const stuck = pid && activeCalls[pid];
            if (stuck && !isIceConnected(stuck.peerConnection)) {
                stuck.__recovered = true;
                try { stuck.close(); } catch (e) {}
                if (activeCalls[pid] === stuck) delete activeCalls[pid];
                scheduleCallRetry(pid);
            }
        }

        // Сигнальное соединение PeerJS отвалилось — без него не проходят ни входящие, ни исходящие звонки.
        if (err && ['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
            setTimeout(() => {
                if (myPeer && !myPeer.destroyed && myPeer.disconnected) {
                    console.warn('[Peer] Повторная попытка подключиться к сигнальному серверу…');
                    try { myPeer.reconnect(); } catch (e) {}
                }
            }, 3000);
        }
    });

    // PeerJS общается со своим сигнальным сервером через отдельное WebSocket-соединение
    // (независимо от socket.io) — оно тоже может отвалиться (сон ноутбука, сворачивание
    // окна, разрыв сети) и тогда исходящие/входящие звонки перестают устанавливаться,
    // хотя text-чат и socket.io продолжают работать как ни в чём не бывало. 'disconnected'
    // не разрушает сам Peer-объект (id остаётся прежним) — reconnect() просто поднимает
    // сигнальное соединение заново.
    myPeer.on('disconnected', () => {
        console.warn('[Peer] Сигнальное соединение потеряно, пробуем восстановить…');
        if (!myPeer.destroyed) {
            myPeer.reconnect();
        }
    });
}

async function initMediaStream(deviceId = null, silent = false) {
    // Пользователь сам забрал у приложения доступ к микрофону (Настройки → Микрофон → Доступ к микрофону).
    if (!appMicAllowed()) { await releaseMicForApp(); return; }
    try {
        // Запоминаем старый ИСХОДЯЩИЙ трек (тот, что реально уходит собеседникам) ДО его
        // остановки — он понадобится, чтобы найти нужный сендер в активных звонках и
        // точечно его заменить. Это трек из графа обработки (processedTrack), а не сырой
        // трек микрофона — именно он лежит в localMediaStream и передаётся по WebRTC.
        const oldOutputTrack = processedTrack || appMicSilentTrack; // после возврата доступа заменяем «тихий» трек

        if (rawAudioStream) {
            rawAudioStream.getTracks().forEach(t => t.stop());
        }

        const constraints = {
            audio: {
                deviceId: deviceId ? { exact: deviceId } : undefined,
                echoCancellation: echoCheck.checked,
                noiseSuppression: noiseCheck.checked,
                autoGainControl: agcCheck.checked
            },
            video: false
        };

        rawAudioStream = await navigator.mediaDevices.getUserMedia(constraints);
        // Если система/драйвер оборвал трек (переподключили гарнитуру, сон ноутбука, устройство
        // забрало другое приложение) — сразу пересобираем микрофон, а не молчим до перезапуска.
        rawAudioStream.getAudioTracks().forEach((t) => t.addEventListener('ended', () => scheduleMicRecover('трек микрофона завершён')));

        // Строим граф обработки: сырой сигнал -> шумоподавление -> громкость микрофона ->
        // processedTrack. Сырой сигнал одновременно уходит в analyserNode (индикатор
        // уровня и Voice Gate), поэтому он "живой" независимо от того, включена ли
        // сейчас передача собеседникам.
        await setupAudioAnalyzer(rawAudioStream);
        const newOutputTrack = processedTrack;

        if (!localMediaStream) {
            localMediaStream = new MediaStream();
        } else if (oldOutputTrack && localMediaStream.getAudioTracks().includes(oldOutputTrack)) {
            // Убираем именно старый трек микрофона, а не вообще все аудиотреки —
            // иначе заодно слетал бы и слот звука демонстрации экрана.
            localMediaStream.removeTrack(oldOutputTrack);
        }

        localMediaStream.addTrack(newOutputTrack);
        applyGateToMicTrack();

        // Раньше новый трек оставался только в localMediaStream, а во ВСЕ уже
        // установленные звонки продолжал уходить старый (уже остановленный) трек —
        // из-за этого при смене микрофона/настроек звука собеседники переставали
        // вас слышать, хотя локально всё выглядело нормально. Теперь подменяем трек
        // во всех активных соединениях так же, как это уже делается для видео.
        replaceMicTrackForAllPeers(newOutputTrack, oldOutputTrack);
        if (appMicSilentTrack) { try { appMicSilentTrack.stop(); } catch (e) {} appMicSilentTrack = null; }

        if (activeVideoStream) {
            activeVideoStream.getVideoTracks().forEach(track => {
                if (!localMediaStream.getVideoTracks().includes(track)) {
                    localMediaStream.addTrack(track);
                }
            });
        }
    } catch (e) {
        console.error('[Ошибка] Доступ к микрофону:', e);
        if (!silent) uiAlert('Не удалось получить доступ к микрофону. Проверьте разрешения.');
    }
}

// Полностью отключает и обнуляет предыдущий граф обработки перед пересборкой
// (смена микрофона/профиля шумоподавления) — иначе старые узлы и исходящий
// трек продолжали бы висеть в памяти и в звонках.
function teardownAudioGraph() {
    if (sourceNode) { try { sourceNode.disconnect(); } catch (e) { /* ignore */ } }
    disposeVoiceChain();
    if (micGainNode) { try { micGainNode.disconnect(); } catch (e) { /* ignore */ } }
    micGainNode = null;
    if (voiceOutNode) { try { voiceOutNode.disconnect(); } catch (e) { /* ignore */ } }
    voiceOutNode = null;
    if (destinationNode) { try { destinationNode.disconnect(); } catch (e) { /* ignore */ } }
    destinationNode = null;
    if (processedTrack) { try { processedTrack.stop(); } catch (e) { /* ignore */ } }
    processedTrack = null;
    if (analyserNode) {
        // У AudioWorkletNode обязательно отвязываем обработчик сообщений — иначе старый
        // узел, даже отключённый от графа, может успеть прислать ещё пару "хвостовых"
        // сообщений и лишний раз дёрнуть UI закрытой над ним замыканием.
        if (analyserNode.port) { try { analyserNode.port.onmessage = null; } catch (e) { /* ignore */ } }
        try { analyserNode.disconnect(); } catch (e) { /* ignore */ }
    }
    analyserNode = null;
    sourceNode = null;
}

async function setupAudioAnalyzer(stream) {
    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    // AudioContext может создаться в состоянии 'suspended' (политики автозапуска
    // браузера/Electron) — тогда метр громкости не получает свежие данные, и
    // Voice Gate выглядит "мёртвым": уровень и порог не реагируют вообще ни на
    // что. Раньше resume() вызывался только при включении самопрослушивания —
    // теперь будим контекст сразу же, при каждой попытке его использовать.
    if (audioContext.state === 'suspended') {
        audioContext.resume().catch((e) => console.warn('[AudioContext] resume() не удался:', e));
    }

    teardownAudioGraph();
    micLastLevelAt = Date.now();
    try {
        sourceNode = audioContext.createMediaStreamSource(stream);

        // Анализатор уровня/Voice Gate — сидит прямо на сыром источнике, до всякого
        // выключения передачи, поэтому индикатор и порог срабатывания продолжают
        // "видеть" микрофон даже когда сам гейт закрыт.
        analyserNode = await createLevelMeterNode(audioContext);
        sourceNode.connect(analyserNode);

        micGainNode = audioContext.createGain();
        micGainNode.gain.value = micVolume;
        sourceNode.connect(micGainNode);

        destinationNode = audioContext.createMediaStreamDestination();
        // Всё, что уходит собеседникам (и в самопрослушивание), проходит через voiceOutNode —
        // между ним и micGainNode при необходимости включается изменение голоса.
        voiceOutNode = audioContext.createGain();
        voiceOutNode.connect(destinationNode);
        processedTrack = destinationNode.stream.getAudioTracks()[0];

        // Самопрослушивание микрофона ("Слышать себя"): подключаем к уже обработанному
        // сигналу (после громкости микрофона) — так слышно именно то, что реально
        // уходит собеседникам. Узел усиления живёт постоянно, чтобы включённость
        // самопрослушивания не сбрасывалась при пересборке графа.
        if (!micMonitorGain) {
            micMonitorGain = audioContext.createGain();
            micMonitorGain.gain.value = micMonitorEnabled ? 1 : 0;
            micMonitorGain.connect(audioContext.destination);
        }
        voiceOutNode.connect(micMonitorGain);

        await applyVoiceChanger();

        if (analyserNode.__isWorklet) {
            processAudioLevel(analyserNode);
        } else {
            processAudioLevelFallback(analyserNode);
        }
    } catch (e) {
        console.error('[Ошибка] Аудиоанализатор:', e);
    }
}

// Включает/выключает реальную передачу микрофона (не UI-индикатор), учитывая
// ручной мьют/дефен и состояние Voice Gate. Не трогает трек демонстрации звука.
// Также приглушает самопрослушивание ("Слышать себя") синхронно с гейтом —
// раньше micMonitorGain брал звук ДО гейта и был слышен всегда, даже когда
// микрофон реально отключён для собеседников, что вводило в заблуждение при
// проверке порога срабатывания.
function applyGateToMicTrack() {
    if (!localMediaStream) return;
    const micTransmit = micShouldTransmit();
    // Пока играет звук саундпада, исходящий трек должен быть открыт, даже если гейт/рация закрыты
    const shouldTransmit = micTransmit || (typeof soundpadTransmitActive === 'function' && soundpadTransmitActive());
    localMediaStream.getAudioTracks().forEach(track => {
        if (track !== currentDemoAudioTrack) {
            track.enabled = shouldTransmit;
        }
    });
    if (micMonitorGain) {
        micMonitorGain.gain.value = (micMonitorEnabled && micTransmit) ? 1 : 0;
    }
}

// Расходится ли реальное состояние исходящего трека с тем, что должно быть (по гейту/рации/мьюту).
// Таймер закрытия гейта выключает трек сам, а обработчики уровня сравнивали только свой запомненный
// lastIsSpeaking — если речь начиналась в промежутке между срабатыванием таймера и следующим замером,
// они видели «ничего не изменилось» и трек оставался выключенным на всю фразу. Эта проверка
// на каждом замере страхует от такого «залипания».
function gateTrackNeedsSync() {
    if (!localMediaStream) return false;
    const want = micShouldTransmit() || (typeof soundpadTransmitActive === 'function' && soundpadTransmitActive());
    const tracks = localMediaStream.getAudioTracks();
    for (let i = 0; i < tracks.length; i++) {
        if (tracks[i] !== currentDemoAudioTrack && tracks[i].enabled !== want) return true;
    }
    return false;
}

// RMS в дБFS по временной области — честная громкость сигнала, в отличие от простого
// среднего по частотным бинам (которое из-за квантования в байт легко "залипает" в
// нуле на тихом звуке и делает порог срабатывания малочувствительным/дёрганым).
function getRmsDb(analyser, floatBuffer) {
    analyser.getFloatTimeDomainData(floatBuffer);
    let sumSquares = 0;
    for (let i = 0; i < floatBuffer.length; i++) {
        sumSquares += floatBuffer[i] * floatBuffer[i];
    }
    const rms = Math.sqrt(sumSquares / floatBuffer.length);
    return rms > 0 ? 20 * Math.log10(rms) : -100;
}

// Детектор речи для кружка вокруг аватарки — по порогу ГЕЙТА, как и сам гейт:
//  • у вас — по вашему порогу и вашему времени удержания (настройки гейта);
//  • у собеседника — по ЕГО порогу (он присылает его через сервер, см. 'gate info');
//    пока порог неизвестен или у него гейт выключен, берём REMOTE_SPEECH_DEFAULT_DB.
// Работает на тех же замерах уровня, что уже приходят от аудио-узла: один if-сравнение на замер, без доп. нагрузки.
const REMOTE_SPEECH_DEFAULT_DB = -55;
const REMOTE_SPEECH_MARGIN_DB = 3;   // запас на сжатие/шумоподавление по дороге
const REMOTE_SPEECH_HOLD_MS = 300;
const peerGateTh = {};               // peerId -> порог гейта собеседника (дБ)
function createSpeechDetector(getThreshold, getHoldMs) {
    let active = false, lastLoud = 0;
    const detect = (db) => {
        const th = getThreshold();
        const now = performance.now();
        if (db > th) {
            lastLoud = now;
            active = true;
        } else if (active && db < th - GATE_HYSTERESIS_DB && now - lastLoud > getHoldMs()) {
            active = false;
        }
        return active;
    };
    detect.reset = () => { active = false; };
    return detect;
}
// Сообщаем остальным в комнате свой порог (если гейт выключен или рация — null)
let gateInfoTimer = null;
function sendGateInfo(immediate) {
    clearTimeout(gateInfoTimer);
    const go = () => {
        if (typeof socket === 'undefined' || !socket || !currentUser.room) return;
        socket.emit('gate info', { th: (gateEnabled && !pttEnabled) ? gateThreshold : null });
    };
    if (immediate) go(); else gateInfoTimer = setTimeout(go, 400);   // пока тянете ползунок — не спамим
}

// Основной путь: AudioWorkletNode сам присылает готовое значение в дБ через порт
// примерно раз в 50мс — здесь просто реагируем на уже посчитанные данные, никакого
// собственного цикла опроса на главном потоке не крутится вообще.
function processAudioLevel(node) {
    const localNode = node;
    // Элементы UI не пересоздаются на каждое сообщение — ищем их в DOM один раз, а не
    // при каждом отчёте от воркла.
    const gateDebugStatus = document.getElementById('gate-debug-status');
    let myAvatarElem = document.getElementById(`avatar-${myPeerId}`);

    let messageCount = 0;
    let lastIsSpeaking = null;
    let lastVisualSpeaking = false;
    const speechDetect = createSpeechDetector(() => gateThreshold, () => gateHangoverMs);

    localNode.port.onmessage = (event) => {
        if (analyserNode !== localNode) {
            // граф пересобран (смена мика/профиля) — старый узел больше не актуален
            localNode.port.onmessage = null;
            return;
        }
        const volumeDb = event.data;
        micLastLevelAt = Date.now();
        messageCount++;
        // Полоску уровня и дебаг-текст обновляем через отчёт (то есть ~раз в 100мс) —
        // глазом разницы с каждым отчётом (~50мс) не видно, а лишних стилевых
        // пересчётов вдвое меньше. Саму логику гейта ниже это не касается — она
        // считается на каждом отчёте, чтобы отклик оставался быстрым.
        // В режиме низкой производительности (окно свёрнуто) полоску/текст вообще
        // не трогаем — их всё равно никто не видит.
        if (messageCount % 2 === 0 && !lowPerfActive()) {
            let meterPercent = Math.max(0, Math.min(100, ((volumeDb + 70) / 60) * 100));
            micMeter.style.width = `${meterPercent}%`;

            if (gateDebugStatus && gateDebugStatus.offsetParent !== null) {
                const ctxState = audioContext ? audioContext.state : 'нет контекста';
                const gateState = !gateEnabled ? 'выключен' : (gateOpen ? 'открыт' : 'закрыт');
                gateDebugStatus.innerText = `Уровень: ${volumeDb.toFixed(1)} дБ · Гейт: ${gateState} · Аудио-контекст: ${ctxState}`;
            }
        }

        // Гистерезис + hangover: открываем канал сразу при превышении порога,
        // закрываем только после короткой задержки ниже порога — так не режет слова.
        if (volumeDb > gateThreshold) {
            gateOpen = true;
            if (gateCloseTimer) {
                clearTimeout(gateCloseTimer);
                gateCloseTimer = null;
            }
        } else if (volumeDb < gateThreshold - GATE_HYSTERESIS_DB && gateOpen && !gateCloseTimer) {
            gateCloseTimer = setTimeout(() => {
                gateOpen = false;
                gateCloseTimer = null;
                applyGateToMicTrack();
            }, gateHangoverMs);
        }

        const isSpeaking = micShouldTransmit();
        if (isSpeaking !== lastIsSpeaking) {
            lastIsSpeaking = isSpeaking;
            applyGateToMicTrack(); // функциональная часть — работает всегда, даже в низкой производительности
        } else if (gateTrackNeedsSync()) {
            applyGateToMicTrack();
        }
        // Кружок: микрофон передаёт И громкость выше вашего порога гейта (даже если гейт выключен или рация)
        if (!isSpeaking) speechDetect.reset();
        const visualSpeaking = isSpeaking && speechDetect(volumeDb);
        if (visualSpeaking !== lastVisualSpeaking && !lowPerfActive()) {
            lastVisualSpeaking = visualSpeaking;
            if (!myAvatarElem || !myAvatarElem.isConnected) myAvatarElem = document.getElementById(`avatar-${myPeerId}`);
            if (myAvatarElem) myAvatarElem.classList.toggle('speaking', visualSpeaking);
        }
    };
}

// Запасной путь — используется только если AudioWorklet недоступен в этом браузере/
// контексте. Прежний способ: опрос AnalyserNode из setInterval в главном потоке.
function processAudioLevelFallback(node) {
    const localAnalyser = node;
    const dataArray = new Float32Array(localAnalyser.fftSize);

    const gateDebugStatus = document.getElementById('gate-debug-status');
    let myAvatarElem = document.getElementById(`avatar-${myPeerId}`);

    const intervalId = setInterval(check, 50);
    let tickCount = 0;
    let lastIsSpeaking = null;
    let lastVisualSpeaking = false;
    const speechDetect = createSpeechDetector(() => gateThreshold, () => gateHangoverMs);

    function check() {
        if (analyserNode !== localAnalyser) {
            clearInterval(intervalId);
            return;
        }
        if (audioContext && audioContext.state === 'suspended') {
            audioContext.resume().catch(() => { /* попробуем снова на следующем тике */ });
        }
        let volumeDb = getRmsDb(localAnalyser, dataArray);
        micLastLevelAt = Date.now();
        tickCount++;
        const shouldRedraw = (tickCount % 2 === 0) && !lowPerfActive();

        if (shouldRedraw) {
            let meterPercent = Math.max(0, Math.min(100, ((volumeDb + 70) / 60) * 100));
            micMeter.style.width = `${meterPercent}%`;

            if (gateDebugStatus && gateDebugStatus.offsetParent !== null) {
                const ctxState = audioContext ? audioContext.state : 'нет контекста';
                const gateState = !gateEnabled ? 'выключен' : (gateOpen ? 'открыт' : 'закрыт');
                gateDebugStatus.innerText = `Уровень: ${volumeDb.toFixed(1)} дБ · Гейт: ${gateState} · Аудио-контекст: ${ctxState}`;
            }
        }

        if (volumeDb > gateThreshold) {
            gateOpen = true;
            if (gateCloseTimer) {
                clearTimeout(gateCloseTimer);
                gateCloseTimer = null;
            }
        } else if (volumeDb < gateThreshold - GATE_HYSTERESIS_DB && gateOpen && !gateCloseTimer) {
            gateCloseTimer = setTimeout(() => {
                gateOpen = false;
                gateCloseTimer = null;
                applyGateToMicTrack();
            }, gateHangoverMs);
        }

        const isSpeaking = micShouldTransmit();
        if (isSpeaking !== lastIsSpeaking) {
            lastIsSpeaking = isSpeaking;
            applyGateToMicTrack(); // функциональная часть — работает всегда, даже в низкой производительности
        } else if (gateTrackNeedsSync()) {
            applyGateToMicTrack();
        }
        // Кружок: микрофон передаёт И громкость выше вашего порога гейта (даже если гейт выключен или рация)
        if (!isSpeaking) speechDetect.reset();
        const visualSpeaking = isSpeaking && speechDetect(volumeDb);
        if (visualSpeaking !== lastVisualSpeaking && !lowPerfActive()) {
            lastVisualSpeaking = visualSpeaking;
            if (!myAvatarElem || !myAvatarElem.isConnected) myAvatarElem = document.getElementById(`avatar-${myPeerId}`);
            if (myAvatarElem) myAvatarElem.classList.toggle('speaking', visualSpeaking);
        }
    }
    check();
}

async function setupRemoteAudioAnalyzer(stream, peerId) {
    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    try {
        const micTrack = stream.getAudioTracks()[0];
        if (!micTrack) return;
        const micStream = new MediaStream([micTrack]);

        const source = audioContext.createMediaStreamSource(micStream);
        remoteAudioSources[peerId] = source;

        // Узел громкости создаём ДО асинхронной загрузки анализатора: если она упадёт, голос всё равно
        // слышно, а ползунок громкости сразу есть что менять.
        const username = (connectedUsers[peerId] && connectedUsers[peerId].username) || '';
        const voiceGain = audioContext.createGain();
        voiceGain.gain.value = remoteGainValue(username);
        source.connect(voiceGain);
        voiceGain.connect(getRemoteVoiceBus() || audioContext.destination);
        remoteVoiceGainNodes[peerId] = voiceGain;

        const remoteAnalyser = await createLevelMeterNode(audioContext);
        source.connect(remoteAnalyser);
        remoteAnalysers[peerId] = remoteAnalyser;
        sendRemoteMeterRate(remoteAnalyser);

        if (remoteAnalyser.__isWorklet) {
            processRemoteAudioLevel(peerId, remoteAnalyser);
        } else {
            processRemoteAudioLevelFallback(peerId, remoteAnalyser);
        }
    } catch (e) {
        console.error('[Ошибка] Удалённый аудиоанализатор:', e);
    }
}

// Звук демонстрации — отдельный (второй) аудиотрек в потоке собеседника.
// Слышен ТОЛЬКО когда его видео открыто в полноэкранном режиме — громкость
// регулируется через отдельный gain-узел, а не через сам <audio>-элемент
// (его держим заглушенным, чтобы не проигрывать звук в обход регулировки громкости).
function setupRemoteDemoAudio(stream, peerId) {
    const demoTrack = stream.getAudioTracks()[1];
    if (!demoTrack) return;

    if (!audioContext) {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    try {
        const demoStream = new MediaStream([demoTrack]);

        const source = audioContext.createMediaStreamSource(demoStream);
        remoteDemoAudioSources[peerId] = source;
        const gainNode = audioContext.createGain();
        const initialVolume = demoVolumes[peerId] ?? 100;
        gainNode.gain.value = 0; // реальную громкость выставит refreshDemoAudioGains (звук только на полном экране)
        source.connect(gainNode);
        gainNode.connect(audioContext.destination);

        remoteGainNodes[peerId] = gainNode;
        refreshDemoAudioGains();
    } catch (e) {
        console.error('[Ошибка] Звук демонстрации:', e);
    }
}

// Чью демку слушаем (выбирается кликом по плитке). Пока ничего не выбрано, все демки молчат.
let listenDemoPeer = null;

function refreshDemoTiles() {
    if (listenDemoPeer && !document.getElementById(`video-${listenDemoPeer}`)) listenDemoPeer = null;
    // Плитки сеткой на всю ширину (одна растягивается, несколько — как в Discord).
    remoteVideos.classList.toggle('multi-view', remoteVideos.children.length >= 1);
    remoteVideos.querySelectorAll('.video-wrapper[id^="video-"]').forEach((w) => {
        const on = w.id === `video-${listenDemoPeer}`;
        w.classList.toggle('demo-listening', on);
        w.title = on ? 'Нажмите, чтобы выключить звук' : 'Нажмите, чтобы слушать эту демку';
        let badge = w.querySelector('.demo-listen-badge');
        if (on && !badge) {
            badge = document.createElement('div');
            badge.className = 'demo-listen-badge';
            badge.textContent = 'Звук включён';
            w.appendChild(badge);
        } else if (!on && badge) {
            badge.remove();
        }
    });
    refreshDemoAudioGains();
}

remoteVideos.addEventListener('click', (e) => {
    const w = e.target.closest('.video-wrapper[id^="video-"]');
    if (!w || e.target.closest('button, input, .demo-volume-popup')) return;
    const id = w.id.slice('video-'.length);
    listenDemoPeer = listenDemoPeer === id ? null : id;
    refreshDemoTiles();
});
new MutationObserver(refreshDemoTiles).observe(remoteVideos, { childList: true });

// На полном экране стрелки влево/вправо переключают на соседнюю демку.
document.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const cur = document.fullscreenElement;
    if (!cur || !cur.id || !cur.id.startsWith('video-')) return;
    const tiles = Array.from(remoteVideos.querySelectorAll('.video-wrapper[id^="video-"]'));
    const i = tiles.indexOf(cur);
    if (tiles.length < 2 || i < 0) return;
    e.preventDefault();
    const next = tiles[(i + (e.key === 'ArrowRight' ? 1 : tiles.length - 1)) % tiles.length];
    next.requestFullscreen().catch(() => {});
});

// Определяет, чей video-wrapper сейчас на полном экране (или null, если никто)
function getFullscreenPeerId() {
    const el = document.fullscreenElement;
    if (!el || !el.id || !el.id.startsWith('video-')) return null;
    return el.id.slice('video-'.length);
}

// Звук демонстрации слышен только у демки, открытой на весь экран, или выбранной кликом по плитке (listenDemoPeer);
// громкость задаёт ползунок (см. setupDemoVolumeControl, значение запоминается в demoVolumes). Остальные демки молчат.
// Дефен полностью глушит всё входящее аудио, включая демку.
function refreshDemoAudioGains() {
    const active = getFullscreenPeerId() || listenDemoPeer;
    Object.keys(remoteGainNodes).forEach(id => {
        if (!remoteGainNodes[id]) return;
        const volumePercent = demoVolumes[id] ?? 100;
        remoteGainNodes[id].gain.value = (isDeafened || id !== active) ? 0 : (volumePercent / 100);
    });
}

// Вешает обработчики на кнопку-иконку громкости и слайдер конкретного участника:
// клик по иконке открывает/закрывает всплывающий ползунок, а перетаскивание
// слайдера сразу меняет громкость его демонстрации через gain-узел (без влияния
// на то, что слышат остальные, и без изменения громкости его микрофона).
function setupDemoVolumeControl(peerId) {
    const btn = document.getElementById(`demo-vol-btn-${peerId}`);
    const popup = document.getElementById(`demo-vol-popup-${peerId}`);
    const slider = document.getElementById(`demo-vol-slider-${peerId}`);
    const valueLabel = document.getElementById(`demo-vol-value-${peerId}`);
    if (!btn || !popup || !slider) return;

    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = popup.classList.toggle('show');
        btn.classList.toggle('popup-open', isOpen);
    });

    slider.addEventListener('input', (e) => {
        e.stopPropagation();
        const percent = parseInt(e.target.value, 10);
        demoVolumes[peerId] = percent;
        if (valueLabel) valueLabel.innerText = `${percent}%`;
        refreshDemoAudioGains();
        saveDemoVolumes();
    });

    // Клик по слайдеру/попапу не должен закрывать его и не должен запускать
    // фулскрин (клик по видео-обёртке используется под другие действия).
    popup.addEventListener('click', (e) => e.stopPropagation());

    // Закрываем попап при клике вне его.
    document.addEventListener('click', (e) => {
        if (!popup.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
            popup.classList.remove('show');
            btn.classList.remove('popup-open');
        }
    });
}

// Основной путь: узел сам шлёт готовое значение в дБ через порт — никакого собственного
// опроса на главном потоке.
function processRemoteAudioLevel(peerId, node) {
    const localNode = node;
    let avatarElem = document.getElementById(`avatar-${peerId}`);
    let lastIsSpeaking = null;
    const speechDetect = createSpeechDetector(() => (typeof peerGateTh[peerId] === 'number' ? peerGateTh[peerId] : REMOTE_SPEECH_DEFAULT_DB) - REMOTE_SPEECH_MARGIN_DB, () => REMOTE_SPEECH_HOLD_MS);

    localNode.port.onmessage = (event) => {
        if (remoteAnalysers[peerId] !== localNode) {
            localNode.port.onmessage = null;
            return;
        }
        if (lowPerfActive()) return; // индикатор говорящего у собеседника — чисто визуальный, никто его сейчас не видит
        const volumeDb = event.data;
        const isSpeaking = !isDeafened && speechDetect(volumeDb);

        if (isSpeaking !== lastIsSpeaking) {
            lastIsSpeaking = isSpeaking;
            if (!avatarElem || !avatarElem.isConnected) avatarElem = document.getElementById(`avatar-${peerId}`);
            if (avatarElem) avatarElem.classList.toggle('speaking', isSpeaking);
        }
    };
}

// Запасной путь — используется только если AudioWorklet недоступен в этом браузере/
// контексте. Прежний способ: опрос AnalyserNode из setInterval.
function processRemoteAudioLevelFallback(peerId, node) {
    const analyser = node;
    const dataArray = new Float32Array(analyser.fftSize);

    let avatarElem = document.getElementById(`avatar-${peerId}`);
    let lastIsSpeaking = null;
    const speechDetect = createSpeechDetector(() => (typeof peerGateTh[peerId] === 'number' ? peerGateTh[peerId] : REMOTE_SPEECH_DEFAULT_DB) - REMOTE_SPEECH_MARGIN_DB, () => REMOTE_SPEECH_HOLD_MS);

    const intervalId = setInterval(checkRemote, 50);
    let fallbackTick = 0;

    function checkRemote() {
        if (remoteAnalysers[peerId] !== analyser) {
            clearInterval(intervalId);
            return;
        }
        if (lowPerfActive()) return; // индикатор говорящего у собеседника — чисто визуальный, никто его сейчас не видит
        // Окно неактивно, но режим низкой производительности выключен — урезаем до раза в секунду
        if (windowIsInactive() && (++fallbackTick % 20) !== 0) return;
        let volumeDb = getRmsDb(analyser, dataArray);
        const isSpeaking = !isDeafened && speechDetect(volumeDb);

        if (isSpeaking !== lastIsSpeaking) {
            lastIsSpeaking = isSpeaking;
            if (!avatarElem || !avatarElem.isConnected) avatarElem = document.getElementById(`avatar-${peerId}`);
            if (avatarElem) avatarElem.classList.toggle('speaking', isSpeaking);
        }
    }
    checkRemote();
}

// Подключиться: трубка с «волнами» (входящий/идущий звонок).
const CONNECT_PHONE_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path><path d="M14.05 2a9 9 0 0 1 8 7.94"></path><path d="M14.05 6A5 5 0 0 1 18 10"></path></svg>`;
// Покинуть: классическая «положенная» трубка (завершить звонок).
const DISCONNECT_PHONE_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path transform="translate(12 12.5) rotate(135) scale(0.78) translate(-12 -12)" d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>`;
function setConnectRoomButtonState(connected) {
    if (!connectRoomBtn) return;
    connectRoomBtn.innerHTML = connected ? DISCONNECT_PHONE_SVG : CONNECT_PHONE_SVG;
    connectRoomBtn.className = connected ? 'btn-primary btn-danger call-action-btn' : 'btn-primary call-action-btn';
    connectRoomBtn.setAttribute('aria-label', connected ? 'Покинуть голосовой канал' : 'Подключиться к голосовому каналу');
    connectRoomBtn.title = connected ? 'Покинуть голосовой канал' : 'Подключиться к голосовому каналу';
}

setConnectRoomButtonState(false);

let roomSwitchTimer = null;
let lastRoomSwitchAt = 0;
function selectRoomButton(btn) {
    const roomName = btn.getAttribute('data-room');
    const displayName = btn.getAttribute('data-display-name') || roomName;
    roomButtons.forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.custom-room-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const previousRoom = selectedRoom;
    const roomChanged = selectedRoom !== roomName;
    selectedRoom = roomName;
    saveLastRoom(roomName);

    if (currentUser.room === roomName) {
        setConnectRoomButtonState(true);
        roomTitle.innerText = `Канал: ${displayName}`;
    } else {
        setConnectRoomButtonState(false);
        roomTitle.innerText = `Канал: ${displayName} (Просмотр)`;
    }
    connectRoomBtn.style.display = 'inline-block';
    // Звонок не зависит от открытого канала: основной список остаётся списком звонка,
    // а новый просматриваемый канал (если он не наш звонок) показывается отдельным блоком.
    if (roomChanged) { previewUsers = {}; previewUsersLoaded = false; }
    renderPreviewUsers();
    socket.emit('get room users', roomName);

    // Чат — свой для каждого сервера. Переключаем его только если реально сменили комнату,
    // чтобы повторный клик (открывающий настройки сервера) не дёргал историю чата заново.
    if (roomChanged) {
        // Пока в ленте ещё чат прежнего канала — запоминаем, докуда человек дочитал.
        rememberChatReadPosition(previousRoom);
        setChatEnabled(true);
        closeMentionAutocomplete();

        // Сначала мгновенно показываем локальную историю, если этот канал уже
        // открывался. Сервер всё равно проверит членство и пришлёт свежую историю
        // в фоне — поэтому кэш не влияет на безопасность и актуальность данных.
        const cachedHistory = getCachedChatHistory(roomName);
        if (cachedHistory) {
            clearChatMessages();
            lastMessageDateKey = null;
            // См. комментарий у socket.on('chat history') — один и тот же защитный
            // try/catch на сообщение нужен и здесь, иначе быстрый локальный рендер
            // из кэша мог так же обрываться после первого сообщения.
            renderChatBatch(cachedHistory, 'Не удалось отрисовать сообщение из кэша:');
            chatRenderedRoom = roomName;
            markUnreadMessagesInChat(roomName);
            // Нет новых сообщений — встаём на последнее прочитанное в этом канале.
            if (!messagesDiv.querySelector('.unread-divider')) {
                restoreChatPosition(chatReadPositionByRoom[roomName]);
            }
            // Свежая история с сервера перерисует чат целиком — запоминаем, что было
            // непрочитанным, чтобы разделитель «Непрочитанные» не пропал при перерисовке.
            unreadSnapshotByRoom.set(String(roomName), { ids: getUnreadIds(roomName), at: Date.now() });
            markRoomRead(roomName);
        } else {
            unreadSnapshotByRoom.delete(String(roomName)); // старый снимок не должен гасить вспышку
            // Кэша каналов нет — не оставляем в ленте чат прежнего канала, пока история нового грузится с сервера
            clearChatMessages();
            lastMessageDateKey = null;
            chatRenderedRoom = null;
        }

        // Запрос к серверу чуть откладываем: при быстром листании каналов уходит только
        // запрос последнего, а не пять подряд (каждый — с загрузкой истории и перерисовкой).
        // Первый переход после паузы отправляем сразу (без задержки); только при быстром
        // листании подряд откладываем, чтобы ушёл запрос лишь последнего канала.
        const sendRoomSelect = () => {
            if (selectedRoom !== roomName) return;
            socket.emit('select chat room', { room: roomName });
            // Список участников для автодополнения @упоминаний — запрашиваем явно,
            // чтобы подсказки были готовы, даже если человек начнёт печатать "@" сразу же.
            const mentionCode = customCodeFromRoomName(roomName);
            if (mentionCode) socket.emit('get server members', { code: mentionCode });
        };
        clearTimeout(roomSwitchTimer);
        const sinceLast = Date.now() - lastRoomSwitchAt;
        lastRoomSwitchAt = Date.now();
        if (sinceLast > 400) sendRoomSelect();
        else roomSwitchTimer = setTimeout(sendRoomSelect, 120);
    }
}

roomButtons.forEach(btn => btn.addEventListener('click', () => selectRoomButton(btn)));

// Название канала по его id (сервер мог быть переименован — берём из иконки в рейле).
function roomDisplayName(room) {
    if (!room) return '';
    const btn = document.querySelector(`[data-room="${CSS.escape(String(room))}"]`);
    return btn?.getAttribute('data-display-name') || String(room);
}

// Строка «в каком канале вы в звонке» в боковой панели. Звонок живёт независимо от того,
// какой канал открыт в чате, поэтому здесь есть «Выйти», а по клику на название можно
// вернуться в канал звонка.
// ---------- Таймер разговора: одинаковый у всех ----------
// Старт отсчёта приходит с сервера (когда канал стал занят) вместе со списком участников, поэтому
// он общий для всех и виден, даже если вы не в звонке, а просто смотрите канал.
const roomCallStart = {};   // канал -> момент начала разговора по ЧАСАМ ЭТОГО УСТРОЙСТВА
function formatCallTime(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s2 = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s2).padStart(2, '0')}` : `${m}:${String(s2).padStart(2, '0')}`;
}
function noteRoomCallMeta(room, meta) {
    if (!room || !meta || typeof meta !== 'object') return;
    if (meta.callStart && meta.now) roomCallStart[room] = meta.callStart - (meta.now - Date.now());   // поправка на разницу часов
    else delete roomCallStart[room];
    updateCallTimer();
}
// Заголовок боковой панели — название канала, чьи участники сейчас показаны.
function updateSidebarHeading() {
    const heading = document.getElementById('voice-users-heading');
    if (!heading) return;
    const room = (typeof sidebarRoom === 'function') ? sidebarRoom() : null;
    const name = room ? roomDisplayName(room) : '';
    const text = name || 'Канал не выбран';
    if (heading.textContent !== text) heading.textContent = text;
    heading.title = name || '';
}
function updateCallTimer() {
    updateSidebarHeading();
    // Таймер перед аватарками в шапке приложения: время звонка, в котором вы сидите (то же значение, что в списке участников).
    const stripTimer = document.getElementById('call-strip-timer');
    if (stripTimer) {
        const callSt = currentUser.room ? roomCallStart[currentUser.room] : 0;
        stripTimer.style.display = callSt ? '' : 'none';
        if (callSt) { const txt = formatCallTime(Date.now() - callSt); if (stripTimer.textContent !== txt) stripTimer.textContent = txt; }
    }
    const el = document.getElementById('call-timer');
    if (!el) return;
    const room = sidebarRoom();      // канал, чьи участники сейчас в боковой панели
    const st = room ? roomCallStart[room] : 0;
    if (!st) { el.style.display = 'none'; return; }
    el.style.display = '';
    el.textContent = formatCallTime(Date.now() - st);
}
setInterval(updateCallTimer, 500);

function renderCallHeader() {
    updateCallTimer();
    if (!currentUser.room) {
        roomNameDisplay.classList.remove('in-call');
        roomNameDisplay.innerHTML = `${ROOM_OUT_ICON_SVG}<span>Вы не в звонке</span>`;
        return;
    }
    roomNameDisplay.classList.add('in-call');
    roomNameDisplay.innerHTML = `${ROOM_IN_ICON_SVG}<span class="call-room-name" title="Перейти в канал звонка">${escapeHtml(roomDisplayName(currentUser.room))}</span><button type="button" class="call-leave-mini" title="Покинуть звонок">Выйти</button>`;
}

roomNameDisplay.addEventListener('click', (e) => {
    if (!currentUser.room) return;
    if (e.target.closest('.call-leave-mini')) {
        leaveVoiceChannel();
        return;
    }
    if (e.target.closest('.call-room-name') && currentUser.room !== selectedRoom) {
        const btn = document.querySelector(`.custom-room-btn[data-room="${CSS.escape(String(currentUser.room))}"]`);
        if (btn) selectRoomButton(btn);
    }
});

// Запоминаем, в каком голосовом канале вы сидите (на время жизни вкладки): после обновления
// страницы (F5) вернёмся в тот же звонок сами.
const RESUME_VOICE_KEY = 'mute_resume_voice';
function saveResumeVoice(room) {
    try {
        if (room) sessionStorage.setItem(RESUME_VOICE_KEY, JSON.stringify({ room, user: currentUser.username || '' }));
        else sessionStorage.removeItem(RESUME_VOICE_KEY);
    } catch (e) { /* ignore */ }
}

function connectToSelectedRoom() {
    if (!selectedRoom) return;
    // При входе в войс не оставляем уже проигрывающуюся мелодию созвона/превью.
    stopNotifySound('callstart');

    if (currentUser.room === selectedRoom) {
        leaveVoiceChannel();
        return;
    }

    if (currentUser.room) leaveVoiceChannel();
    joinVoiceRoom(selectedRoom, false);
}

// resume=true — автоматический возврат после обновления страницы: без «мелодии ожидания»
function joinVoiceRoom(room, resume) {
    currentUser.room = room;
    saveResumeVoice(room);
    renderCallHeader();
    if (room === selectedRoom) {
        roomTitle.innerText = `Канал: ${roomDisplayName(room)}`;
        setConnectRoomButtonState(true);
        // Мы теперь в звонке именно этого канала — отдельный «просмотр» не нужен.
        previewUsers = {};
        previewUsersLoaded = false;
        renderPreviewUsers();
    } else {
        renderPreviewUsers();
    }
    screenBtn.disabled = false;
    screenBtn.title = activeVideoStream ? 'Остановить трансляцию' : SCREEN_BTN_TITLE;

    socket.emit('join room', { room, peerId: myPeerId, micMuted: isMuted, deafened: isDeafened });
    sendGateInfo(true);
    if (audioContext && audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    playJoinSound();
    // Если вы зашли в пустой канал, пока никто не ответит, играет мелодия ожидания (см. outgoingRingUpdate).
    if (!resume) outgoingRingArm();
    broadcastMuteState();
}

// Возврат в звонок после обновления страницы. Вызывается, когда список серверов уже загружен,
// а вход в аккаунт и PeerJS готовы (нужен peerId).
let voiceResumed = false;
function tryResumeVoice(attempt = 0) {
    if (voiceResumed || currentUser.room) return;
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(RESUME_VOICE_KEY) || 'null'); } catch (e) { /* ignore */ }
    if (!saved || !saved.room) { voiceResumed = true; return; }
    if (saved.user && saved.user !== (currentUser.username || '')) { voiceResumed = true; saveResumeVoice(null); return; }
    if (!myPeerId) {                       // PeerJS ещё не поднялся — чуть подождём
        if (attempt < 40) setTimeout(() => tryResumeVoice(attempt + 1), 250);
        return;
    }
    const btn = document.querySelector(`[data-room="${CSS.escape(saved.room)}"]`);
    if (!btn) { voiceResumed = true; saveResumeVoice(null); return; }   // канала больше нет
    voiceResumed = true;
    joinVoiceRoom(saved.room, true);
}
// Браузер может не дать звук без жеста после перезагрузки — «будим» аудио первым же кликом/клавишей
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => {
    if (audioContext && audioContext.state === 'suspended') audioContext.resume().catch(() => {});
}, { capture: true }));

connectRoomBtn.addEventListener('click', connectToSelectedRoom);

function openModal(modal) { if (modal) modal.style.display = 'flex'; }
function closeModal(modal) { if (modal) modal.style.display = 'none'; }
function showServerError(el, text) {
    if (!el) return;
    el.innerText = text || '';
    el.style.display = text ? 'block' : 'none';
}

// ---------- Окно «Добавить сервер»: вкладки «Создать» / «Войти по коду» ----------
const serverAddTabButtons = document.querySelectorAll('#server-add-tabs .settings-tab');
const serverAddTabPanels = document.querySelectorAll('#server-add-modal .settings-tab-panel');
let currentServerAddTab = 'create';
function switchServerAddTab(tabName) {
    currentServerAddTab = tabName;
    serverAddTabButtons.forEach(btn => btn.classList.toggle('active', btn.dataset.addTab === tabName));
    serverAddTabPanels.forEach(panel => panel.classList.toggle('active', panel.dataset.addTabPanel === tabName));
    showServerError(createServerError, '');
    showServerError(joinServerError, '');
    // Фокус на первом поле нужной вкладки — можно сразу печатать
    setTimeout(() => (tabName === 'join' ? joinServerCode : createServerName)?.focus(), 0);
}
serverAddTabButtons.forEach(btn => btn.addEventListener('click', () => switchServerAddTab(btn.dataset.addTab)));

function openServerAddModal(tabName = 'create') {
    createServerName.value = '';
    createServerPassword.value = '';
    createServerAvatarUrl.value = '';
    createServerAvatarFile.value = '';
    pendingCreateServerAvatarFile = null;
    createServerAvatarPreview.src = '';
    joinServerCode.value = '';
    joinServerPassword.value = '';
    openModal(serverAddModal);
    switchServerAddTab(tabName);
}

addServerBtn?.addEventListener('click', () => openServerAddModal('create'));
document.getElementById('close-server-add')?.addEventListener('click', () => closeModal(serverAddModal));

// Enter в полях — отправить форму текущей вкладки
[createServerName, createServerPassword].forEach(el => el?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('create-server-submit')?.click();
}));
[joinServerCode, joinServerPassword].forEach(el => el?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('join-server-submit')?.click();
}));
// Escape закрывает окно
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && serverAddModal.style.display === 'flex') closeModal(serverAddModal);
});

document.getElementById('close-created-server')?.addEventListener('click', () => closeModal(serverCreatedModal));

// ---------- Порядок серверов: запоминаем расположение иконок (на этом устройстве, отдельно для каждого аккаунта) ----------
const serverOrderKey = () => 'mute_server_order_' + String((currentUser && currentUser.username) || '').toLowerCase();
function loadServerOrder() {
    try { const a = JSON.parse(localStorage.getItem(serverOrderKey()) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function saveServerOrder() {
    try {
        const codes = Array.from(customServersList.querySelectorAll('.custom-room-btn')).map(b => b.dataset.room);
        localStorage.setItem(serverOrderKey(), JSON.stringify(codes));
    } catch (e) { /* ignore */ }
}
// Известные серверы — в сохранённом порядке, новые (которых ещё нет в порядке) — в конце
function sortByServerOrder(rooms) {
    const order = loadServerOrder();
    if (!order.length) return rooms;
    const pos = new Map(order.map((k, i) => [k, i]));
    const rank = (r) => (pos.has('custom:' + r.code) ? pos.get('custom:' + r.code) : Infinity);
    return rooms.map((r, i) => ({ r, i })).sort((a, b) => {
        const pa = rank(a.r), pb = rank(b.r);
        if (pa === pb) return a.i - b.i;
        return pa < pb ? -1 : 1;
    }).map(x => x.r);
}

socket.on('custom rooms list', (rooms) => {
    if (!Array.isArray(rooms)) return;

    // Сервер убрали на другом устройстве этого же аккаунта (вышли с него) — закрываем
    // его и здесь, если он был сейчас открыт, чтобы не остаться в «пустом» канале.
    if (selectedRoom && selectedRoom.startsWith('custom:') && !rooms.some(r => `custom:${r.code}` === selectedRoom)) {
        const gone = selectedRoom;
        if (currentUser.room === gone) leaveVoiceChannel();
        selectedRoom = null;
        saveLastRoom(null);
        setChatEnabled(false);
        roomTitle.innerText = 'Выберите канал';
        connectRoomBtn.style.display = 'none';
        document.querySelectorAll('.custom-room-btn').forEach(b => b.classList.remove('active'));
    }

    customServersList.innerHTML = '';
    for (const room of sortByServerOrder(rooms)) {
        addCustomServerButton(room);
        addMyServerCode(room.code); // запоминаем и локально — список с сервера общий для устройств
    }
    // Пересборка списка не должна сбрасывать подсветку открытого сервера
    if (selectedRoom) {
        const sel = customServersList.querySelector(`[data-room="${CSS.escape(selectedRoom)}"]`);
        if (sel) sel.classList.add('active');
    }
    if (typeof renderSoundChannelLists === 'function') renderSoundChannelLists();
    // Список серверов только что отрисован — самое время открыть тот канал,
    // который был открыт до обновления страницы (если он ещё существует).
    tryRestoreLastRoom();
    // Обновили страницу посреди звонка/игры — возвращаемся в них автоматически
    tryResumeVoice();
    if (typeof window.muteResumeGame === 'function') window.muteResumeGame();
});

function addCustomServerButton(data) {
    if (!customServersList || !data?.code) return;
    const old = customServersList.querySelector(`[data-room="custom:${data.code}"]`);
    if (old) old.remove();
    const btn = document.createElement('div');
    btn.className = 'server-icon custom-server-icon custom-room-btn';
    btn.dataset.room = `custom:${data.code}`;
    btn.dataset.displayName = data.name || data.code;
    btn.dataset.avatar = data.avatar || '';
    btn.title = `${data.name || 'Сервер'}\nКод: ${data.code}`;
    if (data.avatar) {
        btn.style.backgroundImage = `url('${data.avatar}')`;
        btn.style.backgroundSize = 'cover';
        btn.style.backgroundPosition = 'center';
    } else {
        btn.innerText = (data.name || data.code).slice(0, 2).toUpperCase();
    }
    if (data.hasPassword) {
        const lock = document.createElement('span');
        lock.className = 'lock-dot';
        lock.innerHTML = '<svg viewBox="0 0 24 24" width="9" height="9" fill="currentColor" aria-hidden="true"><path d="M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2zm-7-2a2 2 0 0 1 4 0v2h-4V7z"/></svg>';
        btn.appendChild(lock);
    }
    btn.addEventListener('click', () => {
        // Первый клик — просто заходим на сервер (выбираем канал), как в обычные комнаты.
        // Настройки/код открываются только вторым кликом — когда сервер уже выбран.
        if (selectedRoom === btn.getAttribute('data-room')) {
            openServerInfo(data.code);
        } else {
            selectRoomButton(btn);
        }
    });
    customServersList.appendChild(btn);
    // Иконки пересоздаются (список серверов пришёл заново, сервер переименовали) —
    // без этого кружок непрочитанных пропадал, хотя сами данные ещё лежат в unreadByRoom.
    updateUnreadBadge(btn.dataset.room);
    if (currentUser.room === btn.dataset.room) renderCallHeader();
    return btn;
}

// ---------- Перетаскивание серверов: зажмите иконку и перенесите на новое место ----------
(function setupServerDrag() {
    const list = customServersList;
    if (!list) return;
    const THRESHOLD = 6;     // сдвиг в px, после которого клик превращается в перетаскивание
    let st = null, suppressClick = false;

    list.addEventListener('dragstart', (e) => e.preventDefault());
    list.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.pointerType === 'touch') return;      // на сенсорных экранах рейка прокручивается пальцем
        const btn = e.target.closest && e.target.closest('.custom-room-btn');
        if (!btn || !list.contains(btn)) return;
        st = { btn, x: e.clientX, y: e.clientY, started: false, ghost: null, offY: 0 };
    });

    function start() {
        const r = st.btn.getBoundingClientRect();
        st.offY = st.y - r.top;
        const g = st.btn.cloneNode(true);
        g.removeAttribute('data-room'); g.removeAttribute('id');
        g.classList.add('server-drag-ghost');
        g.style.width = r.width + 'px'; g.style.height = r.height + 'px'; g.style.left = r.left + 'px'; g.style.top = r.top + 'px';
        document.body.appendChild(g);
        st.ghost = g;
        st.btn.classList.add('drag-placeholder');
        document.body.classList.add('server-dragging');
        st.started = true;
    }

    // Ставим иконку перед первым сервером, середина которого ниже курсора; остальные плавно сдвигаются
    function reorder(y) {
        const btn = st.btn;
        const sibs = Array.from(list.querySelectorAll('.custom-room-btn')).filter(x => x !== btn);
        let before = null;
        for (const s of sibs) { const r = s.getBoundingClientRect(); if (y < r.top + r.height / 2) { before = s; break; } }
        if (btn.nextElementSibling === before) return;
        const firstTop = new Map(sibs.map(s => [s, s.getBoundingClientRect().top]));
        list.insertBefore(btn, before);
        for (const s of sibs) {
            const dy = firstTop.get(s) - s.getBoundingClientRect().top;
            if (dy && s.animate) s.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 160, easing: 'ease-out' });
        }
    }

    document.addEventListener('pointermove', (e) => {
        if (!st) return;
        if (!st.started) {
            if (Math.hypot(e.clientX - st.x, e.clientY - st.y) < THRESHOLD) return;
            start();
        }
        st.ghost.style.top = (e.clientY - st.offY) + 'px';
        const rail = document.getElementById('servers-rail');
        if (rail) {            // у края рейки — прокручиваем её
            const rr = rail.getBoundingClientRect();
            if (e.clientY < rr.top + 28) rail.scrollTop -= 10; else if (e.clientY > rr.bottom - 28) rail.scrollTop += 10;
        }
        reorder(e.clientY);
    });

    function finish() {
        if (!st) return;
        const s = st; st = null;
        if (!s.started) return;
        s.ghost.remove();
        s.btn.classList.remove('drag-placeholder');
        document.body.classList.remove('server-dragging');
        saveServerOrder();
        suppressClick = true;                       // отпускание кнопки не должно «кликнуть» по серверу
        setTimeout(() => { suppressClick = false; }, 60);
    }
    document.addEventListener('pointerup', finish);
    document.addEventListener('pointercancel', finish);
    window.addEventListener('click', (e) => {
        if (suppressClick) { e.stopPropagation(); e.preventDefault(); }
    }, true);
})();

// ---------- Логика окна сервера (просмотр/редактирование) ----------
function openServerInfo(code) {
    showServerError(serverInfoError, '');
    socket.emit('get custom room info', { code });
}

socket.on('custom room info', (data) => {
    if (!data || !data.code) return;
    currentServerInfo = data;
    currentServerInfoRemovePassword = false;
    pendingServerInfoAvatarFile = null;
    serverInfoAvatarFile.value = '';
    showServerError(serverInfoError, '');
    showServerError(serverMembersError, '');

    serverInfoTitle.innerText = data.isOwner ? 'Управление сервером' : 'Сервер';
    serverInfoCode.innerText = data.code;
    const navAvatar = document.getElementById('srv-nav-avatar');
    const navName = document.getElementById('srv-nav-name');
    if (navAvatar) navAvatar.src = data.avatar || '';
    if (navName) navName.textContent = data.name || data.code;
    if (serverMembersSearch) serverMembersSearch.value = '';
    const countEl0 = document.getElementById('srv-members-count');
    if (countEl0) countEl0.textContent = '';

    // Вкладка "Участники" теперь видна всем, кто открыл сервер — кнопки
    // "Выгнать"/"Повысить" в ней всё равно показываются только создателю и
    // модераторам (см. renderServerMembers).
    if (serverInfoTabs) serverInfoTabs.style.display = 'flex';
    if (serverMembersListEl) serverMembersListEl.innerHTML = '';
    if (serverMembersEmpty) serverMembersEmpty.style.display = 'none';
    switchServerInfoTab('general');
    syncServerInfoNav();
    socket.emit('get server members', { code: data.code });

    if (data.isOwner) {
        serverInfoOwnerView.style.display = 'flex';
        serverInfoGuestView.style.display = 'none';
        serverInfoSaveBtn.style.display = 'block';
        serverInfoDeleteBtn.style.display = 'block';
        serverInfoLeaveBtn.style.display = 'none';
        serverInfoPassword.placeholder = 'Пароль';
        serverInfoName.value = data.name || '';
        serverInfoAvatarUrl.value = data.avatar || '';
        serverInfoAvatarPreview.src = data.avatar || '';
        serverInfoPassword.value = '';
        serverInfoRemovePasswordBtn.style.display = data.hasPassword ? 'block' : 'none';
    } else {
        serverInfoOwnerView.style.display = 'none';
        serverInfoGuestView.style.display = 'flex';
        serverInfoSaveBtn.style.display = 'none';
        serverInfoDeleteBtn.style.display = 'none';
        serverInfoLeaveBtn.style.display = 'block';
        serverInfoNameGuest.innerText = data.name || data.code;
        serverInfoAvatarPreviewGuest.src = data.avatar || '';
    }

    openModal(serverInfoModal);
});

serverInfoRemovePasswordBtn?.addEventListener('click', () => {
    currentServerInfoRemovePassword = true;
    serverInfoPassword.value = '';
    serverInfoPassword.placeholder = 'Пароль будет удалён';
    serverInfoRemovePasswordBtn.style.display = 'none';
});

document.getElementById('server-info-delete')?.addEventListener('click', async () => {
    if (!currentServerInfo) return;
    const sure = await uiConfirm({ title: 'Удалить сервер?', text: `Сервер «${currentServerInfo.name || currentServerInfo.code}» будет удалён навсегда. Это действие необратимо, все участники потеряют к нему доступ.`, confirmText: 'Удалить навсегда', danger: true });
    if (!sure || !currentServerInfo) return;
    socket.emit('delete custom room', { code: currentServerInfo.code });
});

document.getElementById('server-info-leave')?.addEventListener('click', () => {
    if (!currentServerInfo) return;
    const btn = customServersList.querySelector(`[data-room="custom:${currentServerInfo.code}"]`);
    if (btn) btn.remove();
    removeMyServerCode(currentServerInfo.code);
    // Если мы сейчас в голосовом канале этого сервера — сначала выходим из звонка,
    // иначе локально звонок продолжит «висеть», а у остальных мы останемся в списке.
    const leftRoomName = `custom:${currentServerInfo.code}`;
    if (currentUser.room === leftRoomName) leaveVoiceChannel();
    if (selectedRoom === leftRoomName) {
        selectedRoom = null;
        saveLastRoom(null);
        setChatEnabled(false);
        roomTitle.innerText = 'Выберите канал';
        connectRoomBtn.style.display = 'none';
    }
    socket.emit('leave custom room', { code: currentServerInfo.code });
    closeModal(serverInfoModal);
});

serverInfoSaveBtn?.addEventListener('click', async () => {
    if (!currentServerInfo) return;
    showServerError(serverInfoError, '');
    const name = serverInfoName.value.trim();
    if (name.length < 2) return showServerError(serverInfoError, 'Введите название сервера.');

    serverInfoSaveBtn.disabled = true;
    serverInfoSaveBtn.innerText = 'Сохранение...';
    try {
        const avatar = await resolveServerAvatarUpload(pendingServerInfoAvatarFile, serverInfoAvatarUrl.value);
        socket.emit('update custom room', {
            code: currentServerInfo.code,
            name,
            avatar,
            password: serverInfoPassword.value,
            removePassword: currentServerInfoRemovePassword
        });
    } catch (err) {
        showServerError(serverInfoError, err.message || 'Не удалось загрузить фото сервера.');
        serverInfoSaveBtn.disabled = false;
        serverInfoSaveBtn.innerText = 'Сохранить изменения';
    }
});

socket.on('custom room updated', (data) => {
    if (!data || !data.code) return;
    // Обновляем иконку, только если этот сервер уже есть у нас в списке — иначе
    // чужое редактирование сервера, которым мы не пользуемся, не должно "подсовывать"
    // его нам в сайдбар.
    const existing = customServersList.querySelector(`[data-room="custom:${data.code}"]`);
    if (existing) addCustomServerButton(data);
    if (currentServerInfo && currentServerInfo.code === data.code) {
        serverInfoSaveBtn.disabled = false;
        serverInfoSaveBtn.innerText = 'Сохранить изменения';
        closeModal(serverInfoModal);
    }
});

socket.on('custom room deleted', ({ code } = {}) => {
    if (!code) return;
    const btn = customServersList.querySelector(`[data-room="custom:${code}"]`);
    if (btn) btn.remove();
    removeMyServerCode(code);
    if (currentServerInfo && currentServerInfo.code === code) {
        closeModal(serverInfoModal);
    }
});

document.getElementById('close-server-info')?.addEventListener('click', () => closeModal(serverInfoModal));

document.getElementById('srv-copy-code')?.addEventListener('click', () => serverInfoCode.click());
serverInfoCode?.addEventListener('click', async () => {
    const code = serverInfoCode.innerText.trim();
    if (!code) return;
    try {
        await navigator.clipboard.writeText(code);
        const old = serverInfoCode.innerText;
        serverInfoCode.innerText = 'СКОПИРОВАНО!';
        setTimeout(() => { serverInfoCode.innerText = old; }, 900);
    } catch (_) {
        const area = document.createElement('textarea');
        area.value = code;
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
    }
});

document.getElementById('create-server-submit')?.addEventListener('click', async () => {
    showServerError(createServerError, '');
    const name = createServerName.value.trim();
    if (name.length < 2) return showServerError(createServerError, 'Введите название сервера.');

    const submitBtn = document.getElementById('create-server-submit');
    submitBtn.disabled = true;
    submitBtn.innerText = 'Создание...';
    try {
        const avatar = await resolveServerAvatarUpload(pendingCreateServerAvatarFile, createServerAvatarUrl.value);
        socket.emit('create custom room', { name, password: createServerPassword.value, avatar });
    } catch (err) {
        showServerError(createServerError, err.message || 'Не удалось загрузить фото сервера.');
    } finally {
        submitBtn.disabled = false;
        submitBtn.innerText = 'Создать';
    }
});

document.getElementById('join-server-submit')?.addEventListener('click', () => {
    showServerError(joinServerError, '');
    const code = joinServerCode.value.trim().toUpperCase();
    if (code.length !== 6) return showServerError(joinServerError, 'Код должен содержать 6 символов.');
    socket.emit('join custom room', { code, password: joinServerPassword.value });
});

joinServerCode?.addEventListener('input', () => {
    joinServerCode.value = joinServerCode.value.replace(/[^a-z0-9]/gi, '').slice(0, 6).toUpperCase();
});

createdServerCode?.addEventListener('click', async () => {
    const code = createdServerCode.innerText.trim();
    if (!code) return;
    try {
        await navigator.clipboard.writeText(code);
        const old = createdServerCode.innerText;
        createdServerCode.innerText = 'СКОПИРОВАНО!';
        setTimeout(() => { createdServerCode.innerText = old; }, 900);
    } catch (_) {
        const area = document.createElement('textarea');
        area.value = code;
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
    }
});

document.getElementById('join-created-server')?.addEventListener('click', () => {
    if (!lastCreatedServer) return;
    closeModal(serverCreatedModal);
    const btn = addCustomServerButton(lastCreatedServer);
    selectRoomButton(btn);
    connectToSelectedRoom();
});

socket.on('custom room created', (data) => {
    lastCreatedServer = data;
    addMyServerCode(data.code);
    addCustomServerButton(data);
    closeModal(serverAddModal);
    createdServerName.innerText = data.name;
    createdServerCode.innerText = data.code;
    openModal(serverCreatedModal);
});

socket.on('custom room joined', (data) => {
    addMyServerCode(data.code);
    closeModal(serverAddModal);
    const btn = addCustomServerButton(data);
    selectRoomButton(btn);
    connectToSelectedRoom();
});

socket.on('custom room error', (message) => {
    let target = createServerError;
    if (serverInfoModal.style.display === 'flex') {
        // Ошибки кика/повышения относятся к вкладке "Участники" — показываем их там,
        // а не в скрытой в этот момент вкладке "Настройки".
        const membersTabActive = document.querySelector('#server-info-tabs .settings-tab[data-server-tab="members"]')?.classList.contains('active');
        target = membersTabActive ? serverMembersError : serverInfoError;
        serverInfoSaveBtn.disabled = false;
        serverInfoSaveBtn.innerText = 'Сохранить изменения';
    } else if (serverAddModal.style.display === 'flex') {
        target = currentServerAddTab === 'join' ? joinServerError : createServerError;
    }
    showServerError(target, message);
});

// Этот же аккаунт зашёл в голосовой канал с другого устройства/вкладки — работает только
// последнее подключение, поэтому здесь выходим из звонка.
socket.on('voice session taken', () => {
    if (currentUser.room) leaveVoiceChannel();
    showToast('Вы зашли в голосовой канал с другого устройства — здесь звонок завершён');
});

function leaveVoiceChannel() {
    outgoingRingStop();
    if (activeVideoStream) {
        stopVideoStream();
    }
    if (listenSession) endListenSession(false);
    cleanupCalls();
    socket.emit('leave voice');

    // Звук собственного выхода из комнаты
    playLeaveSound();
    currentUser.room = null;
    saveResumeVoice(null);
    roomTitle.innerText = `Канал: ${roomDisplayName(selectedRoom)} (Просмотр)`;
    renderCallHeader();
    previewUsers = {};
    renderPreviewUsers();
    setConnectRoomButtonState(false);
    screenBtn.disabled = true;
    screenBtn.title = 'Сначала подключитесь к голосовому каналу';
    connectedUsers = {};
    updateVoiceUsersList();
    socket.emit('get room users', selectedRoom);
}

function cleanupCalls() {
    for (const peerId in activeCalls) {
        try { activeCalls[peerId].close(); } catch (e) {}
        cleanupRemoteAudio(peerId);
    }
    activeCalls = {};
    remoteStreamsByPeer = {};
    sharingPeers.clear();
    remoteVideos.innerHTML = '';
}

// Кто-то начал созвон (пустой голосовой канал стал занят). Сервер шлёт это событие всем
// участникам сервера, независимо от того, какой чат у них сейчас открыт. Сам звонящий
// и те, кто уже в этом звонке, его не получают. Рингтон остановится, как только
// человек нажмёт «Подключиться» (connectToSelectedRoom → stopNotifySound('callstart')).
socket.on('call started', ({ room } = {}) => {
    if (!room || currentUser.room === room) return;
    playCallstartSound(room);
});

socket.on('room users', (usersInRoom, room, meta) => {
    noteRoomCallMeta(room, meta);
    rememberUsersProfiles(usersInRoom);
    const nextRoomUserCount = Object.keys(usersInRoom || {}).length;
    if (room) roomUserCounts[room] = nextRoomUserCount;

    // Рингтон начала созвона здесь больше НЕ играет: этот список приходит только тем,
    // у кого открыт именно этот канал, а звонок должен быть слышен и когда человек сидит
    // в другом чате. Теперь рингтон запускает отдельное событие 'call started' (см. выше).
    // Сервер шлёт список и участникам канала, и тем, кто просто смотрит сервер (см. broadcastRoomUsers).
    // `room` — какой именно канал обновился: обновления чужих каналов игнорируем.
    const inVoiceRoom = room ? room === currentUser.room : currentUser.room === selectedRoom;
    if (room && !inVoiceRoom && room !== selectedRoom) return;

    if (!inVoiceRoom) {
        if (!currentUser.room) {
            // Не в звонке — основной список показывает просматриваемый канал.
            connectedUsers = usersInRoom;
            updateVoiceUsersList(usersInRoom);
        } else {
            // Мы в звонке ДРУГОГО канала: основной список (наш звонок) не трогаем,
            // а просматриваемый канал показываем отдельным блоком ниже.
            previewUsers = usersInRoom || {};
            previewUsersLoaded = true;
            renderPreviewUsers();
        }
        return;
    }

    // Кто зашёл/вышел — определяем по разнице со старым списком. Раньше звук входа
    // решался в 'user connected' по "нет ли человека в connectedUsers", но сервер
    // шлёт 'room users' (где новичок уже есть) РАНЬШЕ 'user connected', поэтому
    // человек всегда считался "уже был" и звук входа не играл вообще.
    const prevPeerIds = Object.keys(connectedUsers || {});
    const wasAlreadyInCall = prevPeerIds.includes(myPeerId);
    connectedUsers = usersInRoom;
    if (currentUser.room) outgoingRingUpdate(Object.keys(usersInRoom || {}).filter(id => id !== myPeerId).length);
    Object.keys(usersInRoom || {}).forEach(clearPeerLeft);
    if (currentUser.room && wasAlreadyInCall) {
        const nextPeerIds = Object.keys(usersInRoom || {});
        nextPeerIds.forEach(id => {
            if (id !== myPeerId && !prevPeerIds.includes(id)) playPresenceSound('join', id);
        });
        prevPeerIds.forEach(id => {
            if (id !== myPeerId && !nextPeerIds.includes(id)) playPresenceSound('leave', id);
        });
    }

    for (let peerId in usersInRoom) {
        if (usersInRoom[peerId] && usersInRoom[peerId].sharing) {
            sharingPeers.add(peerId);
        } else {
            sharingPeers.delete(peerId);
        }
    }

    // Раньше здесь полностью перезаписывалась своя запись без micMuted/deafened —
    // из-за этого свой же значок мьюта "слетал" каждый раз, когда кто угодно
    // заходил в канал или выходил из него (сервер рассылает 'room users' всем).
    // Состояние мьюта/дефена у нас уже есть локально (isMuted/isDeafened) — берём его оттуда.
    connectedUsers[myPeerId] = {
        username: currentUser.username,
        avatar: currentUser.avatar,
        micMuted: isMuted,
        deafened: isDeafened,
        micRevoked: micAccessRevoked
    };
    // Громкость пересчитываем заново: у тех, кому забрали микрофон, звук обнуляется, у кого вернули — восстанавливается.
    Object.keys(remoteVoiceGainNodes).forEach(pid => {
        const un = (connectedUsers[pid] && connectedUsers[pid].username) || '';
        if (remoteVoiceGainNodes[pid]) remoteVoiceGainNodes[pid].gain.value = remoteGainValue(un);
    });
    if (typeof refreshVolumeMixer === 'function') refreshVolumeMixer();
    // Профили (ник, баннер) собеседников по звонку: связываемся напрямую и применяем то, что уже пришло.
    if (currentUser.room) Object.keys(usersInRoom || {}).forEach(ensureProfileConn);
    applyPeerProfiles();
    // Список звонка рисуем всегда — он не зависит от того, какой канал открыт в чате.
    updateVoiceUsersList();

    for (let peerId in usersInRoom) {
        // ВАЖНО: раньше звонок инициировали ОБЕ стороны одновременно (каждый, у кого
        // ещё нет activeCalls[peerId], звонит другому) — при входе/повторном входе в
        // канал это почти всегда означало ДВЕ параллельные PeerJS-связи между одной
        // и той же парой людей. У обеих сторон они регистрировались под одним и тем
        // же ключом (peerId) в activeCalls, а звуковой <audio>-элемент и узлы
        // анализатора/громкости тоже общие по id. Когда позже закрывалась "лишняя"
        // (более старая/более медленная) из двух связей, её обработчик 'close' удалял
        // этот общий <audio>-элемент и узлы — даже если ВТОРАЯ, актуальная связь
        // всё ещё была жива и по ней продолжали идти данные. Из-за этого после
        // выхода и повторного захода в канал человека переставали слышать без
        // видимой ошибки. Теперь звонок инициирует только одна сторона —
        // детерминированно, по сравнению peerId — а вторая всегда просто отвечает
        // через myPeer.on('call'), так что на каждую пару гарантированно ровно одна
        // связь.
        if (peerId !== myPeerId && !activeCalls[peerId] && myPeerId < peerId) {
            startCall(peerId);
        }
        renderRemoteVideoState(peerId);
    }
});

// Страховка от «призраков»: раз в 15 с, пока мы в звонке, запрашиваем у сервера актуальный
// список. Любая запись, которой там нет, исчезнет, даже если какое-то событие потерялось.
setInterval(() => {
    if (currentUser && currentUser.room && socket && socket.connected) {
        socket.emit('get room users', currentUser.room);
    }
}, 15000);

// Кто-то другой включил/выключил мьют или дефен — обновляем его значки и
// проигрываем соответствующий сигнал (тот же, что слышит сам переключивший),
// чтобы это было слышно всем участникам комнаты, а не только ему одному.
socket.on('mute state', ({ peerId, micMuted, deafened }) => {
    // Неизвестного/ушедшего участника не создаём заново пустой записью: актуальный статус мьюта
    // всё равно приходит в 'room users'. Раньше опоздавшее событие оставляло «призрак» в списке.
    if (!connectedUsers[peerId] || isPeerRecentlyLeft(peerId)) return;
    const prevMicMuted = !!connectedUsers[peerId].micMuted;
    const prevDeafened = !!connectedUsers[peerId].deafened;

    connectedUsers[peerId].micMuted = micMuted;
    connectedUsers[peerId].deafened = deafened;
    setUserStatusBadges(peerId, micMuted, deafened);

    if (deafened !== prevDeafened) {
        playDeafenSound(deafened);
    } else if (micMuted !== prevMicMuted) {
        playMuteSound(micMuted);
    }
});

// Кто-то другой включил/выключил демонстрацию экрана — обновляем видео-плитку
// и проигрываем сигнал демонстрации, слышный всем участникам комнаты.
socket.on('video state', ({ peerId, sharing }) => {
    if (sharing) {
        sharingPeers.add(peerId);
    } else {
        sharingPeers.delete(peerId);
    }
    renderRemoteVideoState(peerId);
    playScreenShareSound(!!sharing);
});

function cleanupRemoteAudio(peerId) {
    const keepAlive = remoteAudioKeepAlive[peerId];
    if (keepAlive) {
        try { keepAlive.pause(); keepAlive.srcObject = null; keepAlive.remove(); } catch (e) {}
        delete remoteAudioKeepAlive[peerId];
    }
    const source = remoteAudioSources[peerId];
    if (source) { try { source.disconnect(); } catch (e) {} }
    delete remoteAudioSources[peerId];

    const demoSource = remoteDemoAudioSources[peerId];
    if (demoSource) { try { demoSource.disconnect(); } catch (e) {} }
    delete remoteDemoAudioSources[peerId];

    const analyser = remoteAnalysers[peerId];
    if (analyser) {
        if (analyser.port) { try { analyser.port.onmessage = null; } catch (e) {} }
        try { analyser.disconnect(); } catch (e) {}
    }
    delete remoteAnalysers[peerId];

    const gain = remoteGainNodes[peerId];
    if (gain) { try { gain.disconnect(); } catch (e) {} }
    delete remoteGainNodes[peerId];

    const voiceGain = remoteVoiceGainNodes[peerId];
    if (voiceGain) { try { voiceGain.disconnect(); } catch (e) {} }
    delete remoteVoiceGainNodes[peerId];
}

// Скрытые <audio>-элементы для входящих потоков. Chromium/WebView2 отдаёт в Web Audio
// (createMediaStreamSource) ТИШИНУ для удалённого WebRTC-потока, пока этот поток не
// подключён к какому-нибудь медиа-элементу. Из-за этого собеседника не было слышно, а
// индикатор "говорит" (он считается по тому же аудиографу) не загорался. Элемент заглушён
// (muted) — реальный звук по-прежнему идёт через gain-узлы, чтобы работали громкость и дефен.
const remoteAudioKeepAlive = {};

function attachRemoteStream(stream, peerId) {
    let el = remoteAudioKeepAlive[peerId];
    if (!el) {
        el = document.createElement('audio');
        el.autoplay = true;
        el.muted = true;
        el.setAttribute('playsinline', '');
        el.style.display = 'none';
        document.body.appendChild(el);
        remoteAudioKeepAlive[peerId] = el;
    }
    if (el.srcObject !== stream) el.srcObject = stream;
    el.play().catch(() => { /* автозапуск заглушённого элемента обычно разрешён */ });

    if (audioContext && audioContext.state === 'suspended') audioContext.resume().catch(() => {});

    // Событие 'stream' PeerJS может прийти несколько раз (по разу на трек), поэтому
    // каждый узел создаём только один раз — иначе звук удваивался бы.
    const tracks = stream.getAudioTracks();
    if (tracks[0] && !remoteAudioSources[peerId]) setupRemoteAudioAnalyzer(stream, peerId);
    if (tracks[1] && !remoteDemoAudioSources[peerId]) setupRemoteDemoAudio(stream, peerId);
}

// Сколько раз подряд уже пытались перезвонить конкретному собеседнику после
// неудачного ICE-соединения — чтобы не долбить бесконечно, если человек правда
// недоступен (закрыл вкладку и т.п.), а не просто временный сбой сети/TURN.
const callRetryCount = {};
const MAX_CALL_RETRIES = 8;
// Если за это время соединение так и не стало 'connected' — считаем звонок неудачным, не дожидаясь,
// пока браузер сам объявит 'failed' (а он может не объявить никогда — см. peer-unavailable).
const CALL_CONNECT_TIMEOUT_MS = 15000;

function isIceConnected(pc) {
    return !!pc && (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');
}

// Исходящий звонок. Звонит только сторона с меньшим peerId (см. 'room users').
// ---------- Настройка Opus в SDP: DTX + пакеты по 40 мс ----------
// В mesh-звонке (каждый с каждым) свой голос кодируется и шифруется отдельно для КАЖДОГО
// собеседника. Два флага в SDP снижают эту нагрузку:
//  1) usedtx=1 — Opus DTX: в паузах кодирование и отправка тишины пропускаются (раньше
//     тишина при закрытом гейте кодировалась и слалась непрерывно; заодно перестаёт зря
//     кодироваться "пустая" дорожка звука демонстрации);
//  2) ptime/maxptime/minptime = 40 мс — вместо 50 пакетов в секунду на собеседника
//     уходит 25: вдвое меньше шифрований и сетевых отправок. Цена — примерно +20 мс к
//     задержке голоса и чуть больше потеряется звука при потере одного пакета.
// Параметры записываются в собственное SDP каждой стороны (offer и answer): отправитель
// читает их из SDP принимающего. Моно Chrome и так использует по
// умолчанию. Битрейт ограничен через maxaveragebitrate (OPUS_MAX_BITRATE). При любой ошибке разбора возвращаем SDP без изменений.
const OPUS_PTIME_MS = 40; // 20 — вернуть стандартные пакеты
const OPUS_MAX_BITRATE = 32000; // бит/с для голоса; 0 — не ограничивать (по умолчанию Chrome ~32 кбит/с)
function enableOpusDtx(sdp) {
    try {
        const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
        const parts = sdp.split(eol + 'm=');
        for (let i = 0; i < parts.length; i++) {
            const isFirst = i === 0;
            let section = isFirst ? parts[i] : 'm=' + parts[i];
            if (!section.startsWith('m=audio')) continue;
            const rtpmap = section.match(/a=rtpmap:(\d+) opus\/48000[^\r\n]*/i);
            if (!rtpmap) continue;
            const pt = rtpmap[1];

            // fmtp: usedtx=1 и minptime под нужный размер пакета
            const fmtpRe = new RegExp('a=fmtp:' + pt + ' ([^\\r\\n]*)');
            const setParam = (params, key, val) => {
                const re = new RegExp('(^|;)' + key + '=[^;]*');
                return re.test(params) ? params.replace(re, '$1' + key + '=' + val) : params + ';' + key + '=' + val;
            };
            if (fmtpRe.test(section)) {
                section = section.replace(fmtpRe, (m, params) => {
                    let p = setParam(params, 'usedtx', 1);
                    if (OPUS_PTIME_MS > 20) p = setParam(p, 'minptime', OPUS_PTIME_MS);
                    if (OPUS_MAX_BITRATE > 0) p = setParam(p, 'maxaveragebitrate', OPUS_MAX_BITRATE);
                    return 'a=fmtp:' + pt + ' ' + p;
                });
            } else {
                const p = 'usedtx=1' + (OPUS_PTIME_MS > 20 ? ';minptime=' + OPUS_PTIME_MS : '')
                    + (OPUS_MAX_BITRATE > 0 ? ';maxaveragebitrate=' + OPUS_MAX_BITRATE : '');
                section = section.replace(rtpmap[0], rtpmap[0] + eol + 'a=fmtp:' + pt + ' ' + p);
            }

            // ptime/maxptime — размер пакета (старые значения, если были, заменяем)
            if (OPUS_PTIME_MS > 20) {
                section = section.replace(/a=(max)?ptime:\d+(\r?\n)?/g, '');
                const fm = section.match(fmtpRe);
                section = section.replace(fm[0], fm[0] + eol + 'a=ptime:' + OPUS_PTIME_MS + eol + 'a=maxptime:' + OPUS_PTIME_MS);
            }
            parts[i] = isFirst ? section : section.slice(2);
        }
        return parts.join(eol + 'm=');
    } catch (e) {
        return sdp;
    }
}

// ---------- Видеокодек: предпочитаем H.264 и показываем, какой работает на самом деле ----------
// H.264 Chromium на Windows умеет кодировать на видеокарте, VP8/VP9 — почти всегда на процессоре.
function preferredVideoCodec() {
    return loadVideoSettings().videoCodec === 'auto' ? 'auto' : 'h264';
}

// Ставит H.264 первым в списке видеокодеков SDP (вместе с их RTX). Если H.264 в SDP нет — не трогает.
function preferH264(sdp) {
    try {
        if (preferredVideoCodec() !== 'h264') return sdp;
        const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
        const lines = sdp.split(eol);
        const start = lines.findIndex(l => l.startsWith('m=video'));
        if (start < 0) return sdp;
        let end = lines.findIndex((l, i) => i > start && l.startsWith('m='));
        if (end < 0) end = lines.length;
        const sec = lines.slice(start, end);
        const mParts = sec[0].split(' ');
        const pts = mParts.slice(3);
        const name = {}, fmtp = {};
        sec.forEach(l => {
            let m = l.match(/^a=rtpmap:(\d+) ([^\/\s]+)/);
            if (m) name[m[1]] = m[2].toUpperCase();
            m = l.match(/^a=fmtp:(\d+) (.*)$/);
            if (m) fmtp[m[1]] = m[2];
        });
        const h264 = pts.filter(pt => name[pt] === 'H264');
        if (!h264.length) return sdp;
        // packetization-mode=1 нужен аппаратным кодерам — такие вперёд.
        const mode1 = (pt) => (/packetization-mode=1/.test(fmtp[pt] || '') ? 1 : 0);
        h264.sort((a, b) => mode1(b) - mode1(a));
        const rtxOf = (pt) => pts.filter(p => name[p] === 'RTX' && new RegExp('(^|;)apt=' + pt + '(;|$)').test(fmtp[p] || ''));
        const front = [];
        h264.forEach(pt => { front.push(pt); rtxOf(pt).forEach(r => front.push(r)); });
        const rest = pts.filter(pt => !front.includes(pt));
        sec[0] = mParts.slice(0, 3).concat(front, rest).join(' ');
        return lines.slice(0, start).concat(sec, lines.slice(end)).join(eol);
    } catch (e) {
        return sdp;
    }
}

// Chrome/WebView2 стартует видео примерно с 300 кбит/с и поднимает битрейт медленно: первые секунды (а при
// любой просадке канала и дольше) демка мыльная. Подсказываем кодеру нормальный старт и нижнюю границу.
function addVideoBitrateHints(sdp) {
    try {
        const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
        const lines = sdp.split(eol);
        const start = lines.findIndex(l => l.startsWith('m=video'));
        if (start < 0) return sdp;
        let end = lines.findIndex((l, i) => i > start && l.startsWith('m='));
        if (end < 0) end = lines.length;
        const hint = 'x-google-start-bitrate=4000;x-google-min-bitrate=1500';
        const names = {};
        for (let i = start; i < end; i++) {
            const m = lines[i].match(/^a=rtpmap:(\d+) ([^\/\s]+)/);
            if (m) names[m[1]] = m[2].toUpperCase();
        }
        const out = [];
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            const m = (i >= start && i < end) ? l.match(/^a=fmtp:(\d+) (.*)$/) : null;
            if (m && ['H264', 'VP8', 'VP9', 'AV1'].includes(names[m[1]]) && !/x-google-start-bitrate/.test(m[2])) {
                out.push(l + ';' + hint);
            } else {
                out.push(l);
            }
        }
        return out.join(eol);
    } catch (e) {
        return sdp;
    }
}

function callSdpTransform(sdp) {
    return addVideoBitrateHints(preferH264(enableOpusDtx(sdp)));
}

// Видео демонстрации зрителям: по умолчанию WebRTC ограничивает битрейт 1080p примерно 2,5–5 Мбит/с
// и долго «разгоняется», из-за чего картинка мыльная. Задаём потолок битрейта по выбранному качеству
// и просим не снижать разрешение (для режима «плавность» — не снижать FPS).
function ensureVideoSenderQuality() {
    const kbps = window.__videoMaxKbps;
    if (!kbps || !activeVideoStream) return;
    const degradation = window.__videoDegradation || 'maintain-resolution';
    for (const peerId in activeCalls) {
        const pc = activeCalls[peerId] && activeCalls[peerId].peerConnection;
        if (!pc) continue;
        const sender = pc.getSenders().find(sn => sn.track && sn.track.kind === 'video');
        if (!sender) continue;
        try {
            const params = sender.getParameters();
            if (!params.encodings || !params.encodings.length) continue;
            const enc = params.encodings[0];
            const fps = window.__videoMaxFps || 0;
            if (enc.maxBitrate === kbps * 1000 && params.degradationPreference === degradation && (!fps || enc.maxFramerate === fps)) continue;
            enc.maxBitrate = kbps * 1000;
            if (fps) enc.maxFramerate = fps;
            enc.scaleResolutionDownBy = 1;
            params.degradationPreference = degradation;
            sender.setParameters(params).catch(err => console.warn('[Видео] не удалось задать битрейт:', err));
        } catch (err) {
            console.warn('[Видео] параметры отправки:', err);
        }
    }
}

// Параметры отправки (битрейт, режим деградации) подхватываются и у зрителей, зашедших после старта демки.
setInterval(() => { try { ensureVideoSenderQuality(); } catch (e) {} }, 2000);

function startCall(peerId) {
    if (!myPeer || myPeer.destroyed || !localMediaStream) { scheduleCallRetry(peerId); return; }
    const call = myPeer.call(peerId, localMediaStream, {
        metadata: { username: currentUser.username, avatar: currentUser.avatar, displayName: currentUser.displayName || '', banner: currentUser.banner || '' },
        sdpTransform: callSdpTransform
    });
    // PeerJS возвращает undefined, если сигнальное соединение сейчас разорвано.
    if (!call) { scheduleCallRetry(peerId); return; }
    handleIncomingCall(call);
}

function scheduleCallRetry(peerId) {
    // Перезваниваем только та сторона, что и должна звонить этой паре
    // (детерминированно, по сравнению peerId — см. 'room users'), иначе
    // опять получим двойное соединение.
    if (!(myPeerId < peerId) || !currentUser.room) return;
    const attempts = (callRetryCount[peerId] || 0) + 1;
    callRetryCount[peerId] = attempts;
    if (attempts > MAX_CALL_RETRIES) {
        console.warn(`[ICE] Исчерпан лимит попыток дозвониться до ${peerId}`);
        return;
    }
    setTimeout(() => {
        if (activeCalls[peerId] || !currentUser.room || !connectedUsers[peerId]) return;
        startCall(peerId);
    }, Math.min(1000 * attempts, 8000));
}

// После установления связи пишем в консоль, ЧЕРЕЗ ЧТО именно она идёт:
// host/srflx — напрямую, relay — через TURN. Если у кого-то relay не встречается
// никогда, а связь с другой сетью не поднимается — TURN не работает.
async function logSelectedCandidatePair(pc, peerId) {
    try {
        const stats = await pc.getStats();
        let pair = null;
        stats.forEach(r => {
            if (r.type === 'transport' && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId);
        });
        if (!pair) {
            stats.forEach(r => {
                if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r;
            });
        }
        if (!pair) return;
        const local = stats.get(pair.localCandidateId) || {};
        const remote = stats.get(pair.remoteCandidateId) || {};
        console.log(`[ICE] Связь с ${peerId} установлена: у меня=${local.candidateType}/${local.protocol}, ` +
            `у собеседника=${remote.candidateType}/${remote.protocol}` +
            (local.candidateType === 'relay' || remote.candidateType === 'relay' ? '  (через TURN)' : ''));
    } catch (e) { /* ignore */ }
}

// Раньше, если ICE-соединение для конкретного звонка не устанавливалось (или
// обрывалось из-за временных проблем с TURN/сетью), звонок так и оставался
// висеть в activeCalls "навечно" — событие 'room users' видело, что запись уже
// есть, и никогда не пробовало перезвонить. Из-за этого часть участников
// оказывалась отрезанной друг от друга (например, 3 человека слышат друг друга,
// а ещё двое — только друг друга). Теперь при провале ICE (или если связь не
// поднялась за CALL_CONNECT_TIMEOUT_MS) звонок закрывается и, если мы —
// инициирующая сторона для этой пары, пробуем позвонить снова.
function watchCallConnection(call, peerId) {
    const pc = call.peerConnection;
    if (!pc) return;

    // Диагностика: показывает, КАКОЙ именно сервер (STUN/TURN) не ответил и почему.
    pc.addEventListener('icecandidateerror', (e) => {
        console.warn(`[ICE candidate error] с ${peerId}: url=${e.url} код=${e.errorCode} текст="${e.errorText}"`);
    });

    const recover = async (reason) => {
        if (call.__recovered) return;
        // Уже есть ДРУГОЙ (новый) звонок с этим человеком — старый таймер не должен его трогать.
        // Раньше запоздавший таймер старого звонка удалял запись НОВОГО звонка из activeCalls
        // и его аудио-узлы, из-за чего возникали дубли соединений и пропадал звук.
        if (activeCalls[peerId] && activeCalls[peerId] !== call) return;
        if (isIceConnected(pc)) return;
        call.__recovered = true;

        try {
            const stats = await pc.getStats();
            const cands = [];
            stats.forEach(r => {
                if (r.type === 'local-candidate' || r.type === 'remote-candidate') {
                    cands.push(`${r.type}:${r.candidateType}${r.protocol ? '/' + r.protocol : ''}`);
                }
            });
            console.warn(`[ICE] Кандидаты для ${peerId}:`, cands.join(', ') || '(нет ни одного)');
        } catch (e) { /* ignore */ }
        console.warn(`[ICE] Соединение с ${peerId} не поднялось (${reason}, state=${pc.iceConnectionState}), переустанавливаем звонок`);

        // Повторная проверка после await: за это время могли создать новый звонок.
        if (activeCalls[peerId] && activeCalls[peerId] !== call) return;
        try { call.close(); } catch (e) {}
        if (activeCalls[peerId] === call) delete activeCalls[peerId];
        cleanupRemoteAudio(peerId);
        delete remoteStreamsByPeer[peerId];
        const el = document.getElementById(`video-${peerId}`);
        if (el) el.remove();

        scheduleCallRetry(peerId);
    };

    // Сторожевой таймер: связь должна подняться за разумное время.
    setTimeout(() => recover('таймаут установки связи'), CALL_CONNECT_TIMEOUT_MS);

    pc.addEventListener('iceconnectionstatechange', () => {
        const state = pc.iceConnectionState;
        console.log(`[ICE] Состояние соединения с ${peerId}:`, state);
        if (state === 'failed' || state === 'disconnected') {
            // Даём немного времени на самовосстановление (ICE restart браузера).
            setTimeout(() => recover(`ICE ${state}`), 4000);
        } else if (state === 'connected' || state === 'completed') {
            callRetryCount[peerId] = 0;
            logSelectedCandidatePair(pc, peerId);
        }
    });
}

function handleIncomingCall(call) {
    if (call.peer === myPeerId) return;
    activeCalls[call.peer] = call;
    watchCallConnection(call, call.peer);

    call.on('stream', (remoteStream) => {
        const prev = remoteStreamsByPeer[call.peer];
        if (prev && prev !== remoteStream) cleanupRemoteAudio(call.peer);
        remoteStreamsByPeer[call.peer] = remoteStream;

        attachRemoteStream(remoteStream, call.peer);
        // Второй аудиотрек (звук демонстрации) может добавиться позже первого события.
        if (!remoteStream.__muteTrackWatch) {
            remoteStream.__muteTrackWatch = true;
            remoteStream.addEventListener('addtrack', () => attachRemoteStream(remoteStream, call.peer));
        }
        renderRemoteVideoState(call.peer);
    });

    call.on('close', () => {
        // Если этот звонок уже заменён новым — его закрытие не должно ломать новый
        // (иначе пропадали <audio>-элемент и узлы громкости живого соединения).
        if (activeCalls[call.peer] && activeCalls[call.peer] !== call) return;
        const wrap = document.getElementById(`video-${call.peer}`);
        if (wrap) wrap.remove();
        delete activeCalls[call.peer];
        cleanupRemoteAudio(call.peer);
        delete remoteStreamsByPeer[call.peer];
        sharingPeers.delete(call.peer);
    });
}

// Показывает или скрывает видео-плитку конкретного участника в зависимости от того,
// шарит ли он сейчас (sharingPeers), не завязываясь на факт наличия видеотрека
// в потоке — он присутствует всегда (либо реальный, либо чёрная заглушка).
function renderRemoteVideoState(peerId) {
    const remoteStream = remoteStreamsByPeer[peerId];
    let wrap = document.getElementById(`video-${peerId}`);

    if (!remoteStream || !sharingPeers.has(peerId)) {
        if (wrap) wrap.remove();
        if (demoRx[peerId]) closeDemoRx(peerId);
        return;
    }

    const userInfo = connectedUsers[peerId] || { username: 'Участник' };

    if (!wrap) {
        wrap = document.createElement('div');
        wrap.id = `video-${peerId}`;
        wrap.className = 'video-wrapper fade-in';
        wrap.innerHTML = `
            <span class="video-username" style="color:${getUserColor(userInfo.username)}">${userInfo.username}</span>
            <button class="fullscreen-btn" onclick="toggleFullscreen(this)">На весь экран</button>
            <button class="demo-volume-btn" id="demo-vol-btn-${peerId}" title="Громкость демонстрации">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                </svg>
            </button>
            <div class="demo-volume-popup" id="demo-vol-popup-${peerId}">
                <span>Громкость демки: <span id="demo-vol-value-${peerId}">${demoVolumes[peerId] ?? 100}%</span></span>
                <input type="range" id="demo-vol-slider-${peerId}" min="0" max="150" step="1" value="${demoVolumes[peerId] ?? 100}">
            </div>
            <video autoplay playsinline muted></video>
        `;
        remoteVideos.appendChild(wrap);
        setupDemoVolumeControl(peerId);
    } else {
        const nameSpan = wrap.querySelector('.video-username');
        if (nameSpan) {
            nameSpan.innerText = userInfo.username;
            nameSpan.style.color = getUserColor(userInfo.username);
        }
    }

    const videoEl = wrap.querySelector('video');
    // ВАЖНО: элемент обязан быть заглушён. В потоке демонстрирующего два аудиотрека (голос и звук
    // демки), и незаглушённое <video> проигрывало их напрямую на полной громкости, в обход
    // ползунков: громкость человека (пока он показывает экран) и громкость демки ничего не меняли,
    // голос ещё и звучал дважды. Реальный звук идёт только через gain-узлы (см. attachRemoteStream).
    videoEl.muted = true;
    const shownStream = getDemoRxStream(peerId) || remoteStream; // прямой поток H.264, если он идёт, иначе видеотрек WebRTC
    if (videoEl.srcObject !== shownStream) {
        videoEl.srcObject = shownStream;
        videoEl.play().catch(err => { if (err && err.name === 'AbortError') return; /* srcObject сменили (WebRTC -> прямой поток), это нормально */ console.log("[Внимание] Автоплей заблокирован:", err); });
    }
}

socket.on('user connected', ({ username, avatar, peerId, displayName, banner }) => {
    rememberProfile(username, { displayName, banner });
    // Раньше здесь запись полностью перезаписывалась заново собранным объектом
    // без micMuted/deafened — а событие 'room users' (с уже верным статусом мута)
    // приходит непосредственно ПЕРЕД этим событием, и его тут же затирало.
    // Из-за этого человек, зашедший в канал уже в муте, первое время (а то и
    // насовсем, если никто больше не переключал мьют) отображался как НЕ в муте.
    // Теперь просто дополняем существующую запись, а не заменяем её целиком.
    clearPeerLeft(peerId);
    const prev = connectedUsers[peerId] || {};
    connectedUsers[peerId] = { ...prev, username, avatar };
    if (currentUser.room) updateVoiceUsersList();

    // Звук входа здесь НЕ играем: 'user connected' приходит и при быстром
    // переподключении того же человека (тот же peerId, новый сокет) — это не
    // новый вход. Звук входа определяется по разнице списков в 'room users'.
});

socket.on('gate info', ({ peerId, th } = {}) => {
    if (!peerId) return;
    if (typeof th === 'number') peerGateTh[peerId] = th; else delete peerGateTh[peerId];
});
socket.on('gate infos', (map) => {
    if (map && typeof map === 'object') Object.keys(map).forEach((pid) => { if (typeof map[pid] === 'number') peerGateTh[pid] = map[pid]; });
});

socket.on('user disconnected', (peerId) => {
    delete peerGateTh[peerId];
    markPeerLeft(peerId);
    const wasPresent = !!connectedUsers[peerId];
    delete connectedUsers[peerId];
    cleanupRemoteAudio(peerId);
    delete remoteStreamsByPeer[peerId];
    sharingPeers.delete(peerId);
    if (currentUser.room) updateVoiceUsersList();
    if (listenSession && listenSession.peerId === peerId) endListenSession(true);

    // Звук выхода — только если мы сами сейчас в голосовом канале
    if (wasPresent && peerId !== myPeerId && currentUser.room) {
        playPresenceSound('leave', peerId);
    }

    if (activeCalls[peerId]) {
        activeCalls[peerId].close();
        delete activeCalls[peerId];
    }
    const el = document.getElementById(`video-${peerId}`);
    if (el) el.remove();
});

// Иконки для значков статуса — те же, что и на самих кнопках mute/deafen
const MIC_OFF_ICON_SVG = `<svg viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <rect x="9" y="2" width="6" height="12" rx="3"></rect>
    <path d="M5 10a7 7 0 0 0 14 0"></path>
    <line x1="12" y1="19" x2="12" y2="22"></line>
    <line x1="8" y1="22" x2="16" y2="22"></line>
    <line x1="3" y1="3" x2="21" y2="21"></line>
</svg>`;

const DEAFEN_OFF_ICON_SVG = `<svg viewBox="0 0 24 24" width="9" height="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 14v-2a8 8 0 0 1 16 0v2"></path>
    <rect x="2" y="14" width="5" height="7" rx="2"></rect>
    <rect x="17" y="14" width="5" height="7" rx="2"></rect>
    <line x1="3" y1="3" x2="21" y2="21"></line>
</svg>`;

// Иконки для индикатора "в каком канале мы сейчас находимся" (замена эмодзи)
const ROOM_IN_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;
const ROOM_OUT_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`;

// Настройка «показывать всех участников сервера» (Кастомизация → Список участников).
// Хранится на этом устройстве.

function buildOffCallRows(users, room) {
    // Основной список — это звонок (если мы в нём), иначе просматриваемый канал.
    const code = customCodeFromRoomName(room || sidebarRoom());
    if (!code) return [];
    const members = mentionMembersCache[code];
    if (!members || !members.length) return [];

    const inCall = new Set(Object.values(users || {})
        .map(u => String(u && u.username || '').toLowerCase())
        .filter(Boolean));
    const rest = members.filter(m => m && m.username && !inCall.has(m.username.toLowerCase()));
    rest.sort((a, b) => {
        if (!!a.online !== !!b.online) return a.online ? -1 : 1;
        return a.username.localeCompare(b.username, 'ru');
    });

    return rest.map(m => {
        const row = document.createElement('div');
        row.className = 'voice-user-row offcall' + (m.online ? '' : ' offline');
        rememberProfile(m.username, m);
        row.innerHTML = `
            <div class="user-avatar-wrap" data-user="${escapeHtml(m.username)}">
                <img src="${/^(https?:|data:|blob:|\/)/.test(m.avatar || '') ? m.avatar : `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(m.username)}`}" class="user-avatar" alt="">
                <span class="presence-dot${m.online ? ' online' : ''}" title="${m.online ? 'В сети' : 'Не в сети'}"></span>
            </div>
            ${(() => {
                const a = m.online ? getProfileData(m.username).activity : null;
                const nm = `<span class="voice-user-name" title="@${escapeHtml(m.username)}" style="color:${getUserColor(m.username)}">${escapeHtml(shownName(m.username))}</span>`;
                if (a) return `<div class="voice-user-main">${nm}<span class="voice-user-activity" title="Играет в ${escapeHtml(a.name)}">${escapeHtml(a.name)}</span></div>`;
                return nm;
            })()}
        `;
        row.classList.add('clickable');
        row.addEventListener('click', () => openProfileCard(m.username, m.avatar || ''));
        return row;
    });
}

// Строка участника. interactive=false — для блока «просмотр» (мы в этом канале не
// в звонке): без id (чтобы не дублировать id строк основного списка) и без громкости.
function buildVoiceUserRow(id, user, interactive = true) {
    const row = document.createElement('div');
    row.className = 'voice-user-row' + (interactive && id !== myPeerId && isRemoteSilenced(user.username) ? ' local-muted' : '');
    const ids = (kind) => interactive ? `id="${kind}-${id}"` : '';
    const nq = (interactive && id !== myPeerId) ? netQualityByPeer[id] : null;
    let netQualityHtml = (interactive && id !== myPeerId)
        ? `<span class="net-quality q-${nq ? nq.level : 'unknown'}" id="netq-${id}" title="${nq ? escapeHtml(nq.title) : 'Качество связи: измеряется…'}"></span>`
        : '';
    // Своя точка: к себе WebRTC-соединения нет, поэтому показываем пинг до сервера.
    if (interactive && id === myPeerId) {
        netQualityHtml = `<span class="net-quality self q-${selfNetQuality.level}" id="netq-self" title="${escapeHtml(selfNetQuality.title)}"></span>`;
        scheduleSelfNetQualityPoll();
    }
    const nameHtml = `<span class="voice-user-name" title="@${escapeHtml(user.username || 'Участник')}" style="color:${getUserColor(user.username)}">${escapeHtml(user.username ? shownName(user.username) : 'Участник')}</span>`;
    const act = user.username ? getProfileData(user.username).activity : null;
    const mainNameHtml = act
        ? `<div class="voice-user-main">${nameHtml}<span class="voice-user-activity" title="Играет в ${escapeHtml(act.name)}">${escapeHtml(act.name)}</span></div>`
        : nameHtml;
    row.innerHTML = `
        <div class="user-avatar-wrap">
            <img src="${user.avatar || 'https://api.dicebear.com/7.x/identicon/svg?seed=def'}" class="user-avatar" ${ids('avatar')} alt="">
            <span class="status-badge mic-mute-badge${(user.micMuted && !user.deafened) ? ' visible' : ''}" ${ids('mic-badge')} title="Микрофон выключен">${MIC_OFF_ICON_SVG}</span>
            <span class="status-badge deafen-badge${user.deafened ? ' visible' : ''}" ${ids('deafen-badge')} title="Наушники выключены">${DEAFEN_OFF_ICON_SVG}</span>
            ${(interactive && id !== myPeerId) ? `<span class="status-badge local-mute-badge${(user.username && isRemoteSilenced(user.username)) ? ' visible' : ''}" id="local-badge-${id}" title="Вы не слышите этого участника">${SPEAKER_OFF_ICON_SVG}</span>` : ''}
        </div>
        ${mainNameHtml}
        ${user.micRevoked ? '<span class="mic-revoked-tag" title="Модератор отключил этому участнику микрофон">без микрофона</span>' : ''}
        ${netQualityHtml}
    `;
    // Клик по аватарке — карточка профиля (клик по остальной строке по-прежнему открывает громкость).
    const avWrap = row.querySelector('.user-avatar-wrap');
    if (avWrap && user.username) {
        avWrap.classList.add('profile-link');
        avWrap.dataset.user = user.username;
        avWrap.addEventListener('click', (e) => { e.stopPropagation(); openProfileCard(user.username, user.avatar || ''); });
    }
    // Громкость каждого собеседника можно менять только у себя — по клику на его
    // строку в списке. На себя самого это не вешаем.
    if (interactive && id !== myPeerId) {
        row.classList.add('clickable');
        row.title = 'Нажать: громкость и заглушение только для себя';
        row.addEventListener('click', () => openUserVolumePopover(id, row, user.username || 'Участник'));
    }
    return row;
}

// ---------- Звонок в шапке / просмотр другого канала ----------
// Если мы в звонке, но открыт ДРУГОЙ канал (или окно игр), то:
//   • участники нашего звонка выносятся в шапку окна (только аватарки, рамка у говорящего);
//   • боковая панель показывает открытый канал: кто сидит в его голосовом, кто в сети, кто нет.
function isGameOpen() { return document.body.classList.contains('game-open'); }
function isCallDetached() {
    if (!currentUser.room) return false;
    return isGameOpen() || (!!selectedRoom && selectedRoom !== currentUser.room);
}
// Канал, чьи участники сейчас показаны в боковой панели.
function sidebarRoom() {
    if (isCallDetached()) return selectedRoom || currentUser.room;
    return currentUser.room || selectedRoom;
}

// Десктоп (Tauri): полоса живёт в шапке приложения между названием и кнопками окна.
// Браузер: кастомной шапки нет — полоса остаётся в верхней панели канала.
function placeCallStrip(strip) {
    const titlebar = document.getElementById('app-titlebar');
    const useTitlebar = document.documentElement.classList.contains('tauri-app') && !!titlebar;
    if (useTitlebar) {
        const controls = titlebar.querySelector('.titlebar-controls');
        if (strip.parentElement !== titlebar) titlebar.insertBefore(strip, controls);
    } else {
        const topBar = document.querySelector('.top-bar');
        const panel = topBar && topBar.querySelector('.channel-action-panel');
        if (topBar && strip.parentElement !== topBar) topBar.insertBefore(strip, panel);
    }
}

function renderCallStrip() {
    const strip = document.getElementById('call-strip');
    if (!strip) return;
    placeCallStrip(strip);
    const on = isCallDetached();
    document.body.classList.toggle('call-strip-on', on);
    if (!on) { if (strip.childElementCount) strip.innerHTML = ''; return; }

    strip.innerHTML = '';
    const timerEl = document.createElement('div');
    timerEl.className = 'call-strip-timer';
    timerEl.id = 'call-strip-timer';
    timerEl.title = 'Время разговора';
    timerEl.style.display = 'none';
    strip.appendChild(timerEl);
    updateCallTimer();
    const users = connectedUsers || {};
    Object.keys(users).forEach((id) => {
        const u = users[id];
        if (!u) return;
        const name = u.username ? shownName(u.username) : 'Участник';
        const item = document.createElement('div');
        item.className = 'call-strip-item' + (id !== myPeerId && u.username && isRemoteSilenced(u.username) ? ' local-muted' : '');
        item.dataset.name = name;
        item.dataset.color = u.username ? getUserColor(u.username) : '';
        item.title = id === myPeerId ? `${name} (вы)` : `${name} — нажмите: громкость`;
        // id у аватарки и значков — те же, что в списке звонка: на них опираются «говорит» и мьют.
        item.innerHTML = `
            <div class="user-avatar-wrap">
                <img src="${escapeHtml(u.avatar || 'https://api.dicebear.com/7.x/identicon/svg?seed=def')}" class="user-avatar" id="avatar-${id}" alt="">
                <span class="status-badge mic-mute-badge${(u.micMuted && !u.deafened) ? ' visible' : ''}" id="mic-badge-${id}">${MIC_OFF_ICON_SVG}</span>
                <span class="status-badge deafen-badge${u.deafened ? ' visible' : ''}" id="deafen-badge-${id}">${DEAFEN_OFF_ICON_SVG}</span>
                ${id !== myPeerId ? `<span class="status-badge local-mute-badge${(u.username && isRemoteSilenced(u.username)) ? ' visible' : ''}" id="local-badge-${id}">${SPEAKER_OFF_ICON_SVG}</span>` : ''}
            </div>`;
        item.addEventListener('click', () => {
            if (id === myPeerId) { if (u.username) openProfileCard(u.username, u.avatar || ''); return; }
            openUserVolumePopover(id, item, u.username || 'Участник');
        });
        strip.appendChild(item);
    });
}

// Блок «не в звонке»: остальные участники сервера (в сети / не в сети).
// detached=true — это просмотр чужого канала: без заголовка «Не в звонке», показываем всегда.
function appendOffCallBlock(users, room, detached) {
    const offRows = buildOffCallRows(users, room);
    if (!offRows.length) return;
    if (!detached) {
        const divider = document.createElement('div');
        divider.className = 'voice-offcall-divider';
        divider.textContent = `Не в звонке — ${offRows.length}`;
        voiceUsersContainer.appendChild(divider);
    }
    const onlineRows = offRows.filter(r => !r.classList.contains('offline'));
    const offlineRows = offRows.filter(r => r.classList.contains('offline'));
    [['В сети', onlineRows], ['Не в сети', offlineRows]].forEach(([title, rows]) => {
        if (!rows.length) return;
        const sub = document.createElement('div');
        sub.className = 'voice-offcall-sub';
        sub.textContent = `${title} — ${rows.length}`;
        voiceUsersContainer.appendChild(sub);
        rows.forEach(r => voiceUsersContainer.appendChild(r));
    });
}

// Боковая панель, пока звонок вынесен в шапку: открытый канал целиком.
function renderDetachedSidebar() {
    const room = sidebarRoom();
    const viewingOther = !!selectedRoom && selectedRoom !== currentUser.room;
    const users = viewingOther ? (previewUsers || {}) : (connectedUsers || {});
    lastRenderedVoiceUsers = users;
    voiceUsersContainer.innerHTML = '';

    const ids = Object.keys(users);
    const loaded = !viewingOther || previewUsersLoaded;
    if (ids.length) {
        const sub = document.createElement('div');
        sub.className = 'voice-offcall-sub';
        sub.textContent = `В голосовом канале — ${ids.length}`;
        voiceUsersContainer.appendChild(sub);
        ids.forEach(id => voiceUsersContainer.appendChild(buildVoiceUserRow(id, users[id], false)));
    } else if (loaded) {
        const empty = document.createElement('div');
        empty.className = 'voice-preview-empty';
        empty.textContent = 'Никого нет в голосовом канале';
        voiceUsersContainer.appendChild(empty);
    }
    appendOffCallBlock(users, room, true);
}

// Вызывается при смене канала/режима: перерисовывает список с учётом того, где мы сейчас.
// Старый отдельный блок «Просмотр» больше не нужен — просматриваемый канал теперь в основном списке.
function renderPreviewUsers() {
    const wrap = document.getElementById('voice-preview');
    const cont = document.getElementById('voice-preview-container');
    if (wrap) wrap.style.display = 'none';
    if (cont) cont.innerHTML = '';
    updateSidebarHeading();
    if (currentUser.room) updateVoiceUsersList(connectedUsers);
    else renderCallStrip();
}

function updateVoiceUsersList(users = connectedUsers) {
    // Перерисовка пересоздаёт аватарки — запоминаем, кто сейчас говорит, чтобы рамка не пропадала.
    const speakingIds = Array.from(document.querySelectorAll('.user-avatar.speaking[id]')).map(el => el.id);
    updateSidebarHeading();
    renderCallStrip();

    if (isCallDetached()) {
        renderDetachedSidebar();
    } else {
        lastRenderedVoiceUsers = users;
        voiceUsersContainer.innerHTML = '';
        for (let id in users) {
            voiceUsersContainer.appendChild(buildVoiceUserRow(id, users[id], true));
        }
        // Остальные участники сервера — в том же списке, ниже тех, кто в звонке.
        if (showOffCallMembers) appendOffCallBlock(users, null, false);
    }

    speakingIds.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.add('speaking');
    });
}

// Окно игр открылось/закрылось — переносим звонок в шапку или обратно в список.
(function watchGameOpenForCallStrip() {
    let last = isGameOpen();
    new MutationObserver(() => {
        const now = isGameOpen();
        if (now === last) return;
        last = now;
        if (currentUser.room) updateVoiceUsersList(connectedUsers);
        else renderCallStrip();
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
})();

// ---------- Масштаб интерфейса (только десктоп-приложение) ----------
// Используем настоящий масштаб страницы WebView2 (как Ctrl +/−), а не CSS zoom: так
// правильно работают всплывающие окна, перетаскивание разделителей и размеры в vh/vw.
// Значение хранится на устройстве и применяется при каждом запуске.
const UI_SCALE_KEY = 'mute_ui_scale';
const UI_SCALE_MIN = 50, UI_SCALE_MAX = 200, UI_SCALE_DEFAULT = 100;

function loadUiScale() {
    try {
        const n = parseInt(localStorage.getItem(UI_SCALE_KEY), 10);
        if (Number.isFinite(n)) return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, n));
    } catch (e) { /* ignore */ }
    return UI_SCALE_DEFAULT;
}

// Возвращает Promise<string|null>: null — применилось, строка — текст причины, почему нет.
function applyUiScale(percent) {
    const t = window.__TAURI__;
    const invoke = t && t.core && t.core.invoke;
    if (typeof invoke !== 'function') {
        return Promise.resolve('API Tauri недоступен.');
    }
    return Promise.resolve()
        .then(() => invoke('set_ui_scale', { percent }))
        .then(() => null)
        .catch(e => { console.warn('[ui-scale]', e); return String((e && e.message) || e); });
}

(function initUiScaleSetting() {
    const range = document.getElementById('ui-scale-range');
    const label = document.getElementById('ui-scale-value');
    const resetBtn = document.getElementById('ui-scale-reset-btn');
    if (!range) return;
    const saved = loadUiScale();
    range.value = saved;
    if (label) label.textContent = saved + '%';
    const errEl = document.getElementById('ui-scale-error');
    const show = (reason) => {
        if (!errEl) return;
        errEl.textContent = reason ? ('Не удалось применить масштаб: ' + reason + ' Пересоберите приложение (npm run tauri build) и установите заново.') : '';
        errEl.style.display = reason ? '' : 'none';
    };
    if (saved !== UI_SCALE_DEFAULT) applyUiScale(saved).then(show);

    // Пока тянем ползунок — меняем только цифру: если масштабировать на лету,
    // ползунок «убегает» из-под курсора. Применяем при отпускании.
    range.addEventListener('input', () => { if (label) label.textContent = range.value + '%'; });
    range.addEventListener('change', () => {
        const v = parseInt(range.value, 10) || UI_SCALE_DEFAULT;
        try { localStorage.setItem(UI_SCALE_KEY, String(v)); } catch (e) { /* ignore */ }
        applyUiScale(v).then(show);
    });
    if (resetBtn) resetBtn.addEventListener('click', () => {
        range.value = UI_SCALE_DEFAULT;
        if (label) label.textContent = UI_SCALE_DEFAULT + '%';
        try { localStorage.removeItem(UI_SCALE_KEY); } catch (e) { /* ignore */ }
        applyUiScale(UI_SCALE_DEFAULT).then(show);
    });
})();

// Переключатель в настройках кастомизации
(function initOffCallMembersSetting() {
    const check = document.getElementById('show-offcall-members-check');
    if (!check) return;
    check.checked = showOffCallMembers;
    check.addEventListener('change', () => {
        showOffCallMembers = check.checked;
        try { localStorage.setItem(SHOW_OFFCALL_KEY, showOffCallMembers ? '1' : '0'); } catch (e) { /* ignore */ }
        const code = customCodeFromRoomName(currentUser.room || selectedRoom);
        if (showOffCallMembers && code) socket.emit('get server members', { code });
        updateVoiceUsersList(lastRenderedVoiceUsers);
    });
})();

// Переключатель «Не беспокоить в звонке» в Спец. возможностях
(function initCallstartQuietInCallSetting() {
    const check = document.getElementById('callstart-quiet-in-call-check');
    if (!check) return;
    check.checked = callstartQuietInCall;
    check.addEventListener('change', () => {
        callstartQuietInCall = check.checked;
        try { localStorage.setItem(CALLSTART_QUIET_IN_CALL_KEY, callstartQuietInCall ? '1' : '0'); } catch (e) { /* ignore */ }
        // Если уже играет чужой рингтон, а мы сейчас в звонке — сразу его глушим.
        if (callstartQuietInCall && isInCallWithSomeone()) stopNotifySound('callstart');
    });
})();

// ---------- Попап громкости конкретного собеседника (только локально, у себя) ----------
function closeUserVolumePopover() {
    const existing = document.getElementById('user-volume-popover');
    if (existing) existing.remove();
    document.removeEventListener('mousedown', onDocMouseDownForVolumePopover, true);
}

function onDocMouseDownForVolumePopover(e) {
    const pop = document.getElementById('user-volume-popover');
    if (pop && !pop.contains(e.target)) closeUserVolumePopover();
}

function openUserVolumePopover(peerId, anchorEl, username) {
    closeUserVolumePopover();

    const percent = getRemoteVolumePercent(username);
    // Модератору (создателю сервера или админу) в звонке сервера доступно управление чужим микрофоном.
    const roomCode = customCodeFromRoomName(currentUser.room);
    const canModMic = !!(currentServerInfo && currentServerInfo.canModerate && roomCode &&
        String(currentServerInfo.code).toUpperCase() === String(roomCode).toUpperCase());
    const micRevoked = !!(connectedUsers[peerId] && connectedUsers[peerId].micRevoked);
    const pop = document.createElement('div');
    pop.id = 'user-volume-popover';
    pop.className = 'user-volume-popover fade-in';
    pop.innerHTML = `
        <div class="user-volume-popover-title">Громкость: <span style="color:${getUserColor(username)}">${escapeHtml(username)}</span></div>
        <input type="range" id="user-volume-range" min="0" max="200" step="1" value="${percent}">
        <div class="user-volume-popover-value">${percent}% · ${volumePercentToDbLabel(percent)}</div>
        <span class="profile-hint">Меняется только у вас — собеседник об этом не узнает</span>
        <button type="button" class="listen-invite-btn" id="user-profile-btn"><span>Открыть профиль</span></button>
        <button type="button" class="listen-invite-btn" id="user-local-mute-btn"></button>
        ${canModMic ? `<div class="user-volume-popover-divider"></div>
        <button type="button" class="listen-invite-btn${micRevoked ? ' is-active' : ''}" id="user-mic-access-btn"><span>${micRevoked ? 'Вернуть доступ к микрофону' : 'Забрать доступ к микрофону'}</span></button>` : ''}
        <div class="user-volume-popover-divider"></div>
        <button type="button" class="listen-invite-btn${listenSession && listenSession.peerId === peerId ? ' is-active' : ''}" id="listen-invite-popover-btn">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
            <span>${listenSession && listenSession.peerId === peerId ? 'Завершить совместное прослушивание' : 'Слушать музыку вместе'}</span>
        </button>
    `;
    document.body.appendChild(pop);

    pop.querySelector('#user-profile-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        closeUserVolumePopover();
        const av = (connectedUsers[peerId] && connectedUsers[peerId].avatar) || '';
        openProfileCard(username, av);
    });
    const micAccessBtn = pop.querySelector('#user-mic-access-btn');
    if (micAccessBtn) micAccessBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeUserVolumePopover();
        socket.emit('set mic access', { username, allowed: micRevoked });
    });

    pop.querySelector('#listen-invite-popover-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        closeUserVolumePopover();
        if (listenSession && listenSession.peerId === peerId) {
            endListenSession(false);
        } else if (!playlistTracks.length) {
            uiAlert('Сначала добавьте хотя бы один трек в свой плейлист (Настройки → Плейлист).');
        } else {
            sendListenInvite(peerId, username);
        }
    });

    const anchorRect = anchorEl.getBoundingClientRect();
    const popWidth = 220;
    pop.style.left = `${Math.max(8, Math.min(anchorRect.left, window.innerWidth - popWidth - 8))}px`;
    pop.style.top = `${Math.min(anchorRect.bottom + 6, window.innerHeight - 110)}px`;

    const localMuteBtn = pop.querySelector('#user-local-mute-btn');
    const refreshLocalMuteBtn = () => {
        const m = isRemoteLocallyMuted(username);
        localMuteBtn.classList.toggle('is-active', m);
        localMuteBtn.innerHTML = `<span>${m ? 'Включить звук участника' : 'Заглушить для себя'}</span>`;
    };
    refreshLocalMuteBtn();
    localMuteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setRemoteLocallyMuted(username, !isRemoteLocallyMuted(username));
        applyRemoteVoiceGains(username, peerId);
        refreshLocalMuteUi();
        refreshLocalMuteBtn();
    });

    const rangeInput = pop.querySelector('#user-volume-range');
    const valueLabel = pop.querySelector('.user-volume-popover-value');
    rangeInput.addEventListener('input', (e) => {
        const val = parseInt(e.target.value, 10);
        valueLabel.innerText = `${val}% · ${volumePercentToDbLabel(val)}`;
        setRemoteVolumeForUser(username, val, peerId);
    });
    rangeInput.addEventListener('click', (e) => e.stopPropagation());

    setTimeout(() => document.addEventListener('mousedown', onDocMouseDownForVolumePopover, true), 0);
}

// ---------- Микшер громкости (панель со стеклом/блюром) ----------
// Одна панель вместо россыпи ползунков: громкость каждого участника, музыки, демки и микрофона.
// Участники/музыка/демка меняются только у вас; микрофон — ваша исходящая громкость.
var refreshVolumeMixer = null;
(function setupVolumeMixer() {
    const btn = document.getElementById('mixer-btn');
    if (!btn) return;
    let panel = null, sig = '', timer = null, dragging = false;

    const peers = () => Object.keys(connectedUsers || {})
        .filter((id) => id !== myPeerId && connectedUsers[id] && connectedUsers[id].username)
        .map((id) => ({ id, name: connectedUsers[id].username, avatar: connectedUsers[id].avatar || '' }));
    const sharers = () => Array.from(sharingPeers || []).filter((id) => id !== myPeerId && connectedUsers[id]);

    function slider(kind, id, min, max, value, label) {
        return `<input type="range" class="vm-range" data-kind="${kind}" data-id="${escapeHtml(String(id))}" min="${min}" max="${max}" step="1" value="${value}" aria-label="${escapeHtml(label)}">`;
    }
    function build() {
        const ps = peers(), ss = sharers();
        const music = loadPlaylistVolumePercent();
        const mic = Math.round((typeof micVolume === 'number' ? micVolume : 1) * 100);
        let h = `<div class="vm-head"><span>Громкость</span><button type="button" class="vm-close" data-act="close" aria-label="Закрыть">×</button></div>`;
        h += `<div class="vm-section"><div class="vm-title">Участники</div>`;
        if (!ps.length) h += `<div class="vm-empty">В звонке пока никого</div>`;
        ps.forEach((u) => {
            const pct = getRemoteVolumePercent(u.name), muted = isRemoteLocallyMuted(u.name);
            h += `<div class="vm-row${muted ? ' is-muted' : ''}" data-name="${escapeHtml(u.name)}">
                <div class="vm-line"><span class="vm-name" style="color:${getUserColor(u.name)}">${escapeHtml(u.name)}</span>
                <span class="vm-val" data-val-for="user:${escapeHtml(u.id)}">${pct}% · ${volumePercentToDbLabel(pct)}</span>
                <button type="button" class="vm-mute${muted ? ' on' : ''}" data-act="mute" data-id="${escapeHtml(u.id)}" data-name="${escapeHtml(u.name)}" title="${muted ? 'Включить звук' : 'Заглушить для себя'}">${volumeIconSvg(muted ? 0 : 100, 13)}</button></div>
                ${slider('user', u.id, 0, REMOTE_VOLUME_MAX, pct, 'Громкость ' + u.name)}</div>`;
        });
        h += `</div><div class="vm-section"><div class="vm-title">Музыка</div><div class="vm-row">
            <div class="vm-line"><span class="vm-name">Плейлист</span><span class="vm-val" data-val-for="music:m">${music}%</span></div>
            ${slider('music', 'm', 0, 100, music, 'Громкость музыки')}</div></div>`;
        if (ss.length) {
            h += `<div class="vm-section"><div class="vm-title">Демонстрация экрана</div>`;
            ss.forEach((id) => {
                const v = demoVolumes[id] ?? 100;
                h += `<div class="vm-row"><div class="vm-line"><span class="vm-name" style="color:${getUserColor(connectedUsers[id].username)}">${escapeHtml(connectedUsers[id].username)}</span><span class="vm-val" data-val-for="demo:${escapeHtml(id)}">${v}%</span></div>
                ${slider('demo', id, 0, 150, v, 'Громкость демки')}</div>`;
            });
            h += `</div>`;
        }
        h += `<div class="vm-section"><div class="vm-title">Мой микрофон</div><div class="vm-row">
            <div class="vm-line"><span class="vm-name">Исходящая громкость</span><span class="vm-val" data-val-for="mic:m">${mic}%</span></div>
            ${slider('mic', 'm', 0, 200, mic, 'Громкость микрофона')}</div></div>`;
        return h;
    }
    function signature() {
        return JSON.stringify([peers().map((u) => [u.id, u.name, isRemoteLocallyMuted(u.name)]), sharers()]);
    }
    function render(force) {
        if (!panel) return;
        const s = signature();
        if (!force && (s === sig || dragging)) return;
        sig = s;
        const top = panel.scrollTop;
        panel.innerHTML = build();
        panel.scrollTop = top;
    }
    function position() {
        const r = btn.getBoundingClientRect();
        const w = 300;
        panel.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
        panel.style.bottom = Math.max(8, window.innerHeight - r.top + 8) + 'px';
    }
    function close() {
        if (!panel) return;
        panel.remove(); panel = null;
        clearInterval(timer); timer = null;
        document.removeEventListener('mousedown', onDown, true);
        document.removeEventListener('keydown', onKey, true);
        btn.classList.remove('mixer-open');
    }
    function onDown(e) { if (panel && !panel.contains(e.target) && !btn.contains(e.target)) close(); }
    function onKey(e) { if (e.key === 'Escape') close(); }
    function setVal(kind, id, text) {
        const el = panel && panel.querySelector(`[data-val-for="${kind}:${id}"]`);
        if (el) el.textContent = text;
    }

    function onInput(e) {
        const r = e.target.closest('.vm-range');
        if (!r) return;
        const kind = r.dataset.kind, id = r.dataset.id, v = parseInt(r.value, 10);
        if (kind === 'user') {
            const name = (connectedUsers[id] && connectedUsers[id].username) || '';
            setRemoteVolumeForUser(name, v, id);
            setVal('user', id, `${v}% · ${volumePercentToDbLabel(v)}`);
        } else if (kind === 'music') {
            setPlaylistVolumePercent(v);
            setVal('music', id, `${v}%`);
        } else if (kind === 'demo') {
            demoVolumes[id] = v;
            refreshDemoAudioGains(); saveDemoVolumes();
            const own = document.getElementById(`demo-vol-slider-${id}`), lbl = document.getElementById(`demo-vol-value-${id}`);
            if (own) own.value = v;
            if (lbl) lbl.innerText = `${v}%`;
            setVal('demo', id, `${v}%`);
        } else if (kind === 'mic' && micVolumeSlider) {
            micVolumeSlider.value = v;
            micVolumeSlider.dispatchEvent(new Event('input', { bubbles: true }));
            setVal('mic', id, `${v}%`);
        }
    }
    function open() {
        close();
        panel = document.createElement('div');
        panel.id = 'volume-mixer';
        panel.className = 'volume-mixer fade-in';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', 'Микшер громкости');
        document.body.appendChild(panel);
        render(true);
        position();
        btn.classList.add('mixer-open');
        panel.addEventListener('input', onInput);
        panel.addEventListener('pointerdown', (e) => { if (e.target.closest('.vm-range')) dragging = true; });
        window.addEventListener('pointerup', () => { dragging = false; render(false); }, true);
        panel.addEventListener('click', (e) => {
            const b = e.target.closest('[data-act]');
            if (!b) return;
            if (b.dataset.act === 'close') close();
            else if (b.dataset.act === 'mute') {
                const name = b.dataset.name;
                setRemoteLocallyMuted(name, !isRemoteLocallyMuted(name));
                applyRemoteVoiceGains(name, b.dataset.id);
                refreshLocalMuteUi();
                render(true);
            }
        });
        setTimeout(() => { document.addEventListener('mousedown', onDown, true); document.addEventListener('keydown', onKey, true); }, 0);
        timer = setInterval(() => render(false), 1000);
    }
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        btn.classList.remove('mixer-pop'); void btn.offsetWidth; btn.classList.add('mixer-pop');
        panel ? close() : open();
    });
    btn.addEventListener('animationend', () => btn.classList.remove('mixer-pop'));
    refreshVolumeMixer = () => render(false);
})();

// ---------- Качество связи с участниками ----------
// Раз в несколько секунд читаем статистику WebRTC каждого соединения: пинг (RTT) и долю
// потерянных аудиопакетов за последний интервал. Показываем цветной точкой у ника.
const NET_QUALITY_KEY = 'mute_show_net_quality';
const NET_QUALITY_POLL_MS = 4000;
let showNetQuality = true;
try { showNetQuality = localStorage.getItem(NET_QUALITY_KEY) !== '0'; } catch (e) { /* ignore */ }
document.documentElement.classList.toggle('no-net-quality', !showNetQuality);
const netQualityPrev = {};     // peerId -> { lost, recv }
let netQualityBusy = false;
// Своя точка: пинг до сервера (socket.io с подтверждением). Берём медиану трёх последних замеров,
// чтобы одиночный скачок не перекрашивал точку.

function scheduleSelfNetQualityPoll() {
    // Строку со своей точкой только что нарисовали — не ждём следующего тика опроса.
    if (selfPollScheduled || selfPingSamples.length) return;
    selfPollScheduled = true;
    setTimeout(() => { selfPollScheduled = false; pollNetQuality(); }, 600);
}

function measureServerPing() {
    return new Promise((resolve) => {
        if (!socket.connected) return resolve(null);
        const t0 = performance.now();
        socket.timeout(3000).emit('net ping', (err) => resolve(err ? null : performance.now() - t0));
    });
}

async function updateSelfNetQuality() {
    const ms = await measureServerPing();
    if (ms == null) {
        selfPingSamples.length = 0;
        selfNetQuality = { level: 'bad', title: 'Нет связи с сервером' };
    } else {
        selfPingSamples.push(ms);
        if (selfPingSamples.length > 3) selfPingSamples.shift();
        const sorted = [...selfPingSamples].sort((a, b) => a - b);
        const med = sorted[Math.floor(sorted.length / 2)];
        selfNetQuality = { level: netQualityLevel(med, 0), title: `Ваш пинг до сервера: ${Math.round(med)} мс` };
    }
    const el = document.getElementById('netq-self');
    if (el) {
        el.className = `net-quality self q-${selfNetQuality.level}`;
        el.title = selfNetQuality.title;
    }
}

function netQualityLevel(rttMs, lossPct) {
    if (rttMs == null) return 'unknown';
    if (rttMs < 150 && lossPct < 3) return 'good';
    if (rttMs < 300 && lossPct < 10) return 'ok';
    return 'bad';
}

async function pollNetQuality() {
    if (netQualityBusy || !showNetQuality || !currentUser.room || windowIsInactive()) return;
    netQualityBusy = true;
    try {
        const peerIds = Object.keys(activeCalls);
        for (const peerId of peerIds) {
            const call = activeCalls[peerId];
            const pc = call && call.peerConnection;
            if (!pc) continue;
            let rtt = null, lost = 0, recv = 0, jitter = null;
            try {
                const stats = await pc.getStats();
                stats.forEach(r => {
                    if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && typeof r.currentRoundTripTime === 'number') {
                        rtt = r.currentRoundTripTime * 1000;
                    }
                    if (r.type === 'inbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) {
                        lost += r.packetsLost || 0;
                        recv += r.packetsReceived || 0;
                        if (typeof r.jitter === 'number') jitter = r.jitter * 1000;
                    }
                });
            } catch (e) { continue; }
            const prev = netQualityPrev[peerId];
            netQualityPrev[peerId] = { lost, recv };
            let lossPct = 0;
            if (prev) {
                const dLost = Math.max(0, lost - prev.lost);
                const dRecv = Math.max(0, recv - prev.recv);
                lossPct = (dLost + dRecv) > 0 ? (100 * dLost) / (dLost + dRecv) : 0;
            }
            const level = netQualityLevel(rtt, lossPct);
            const title = rtt == null
                ? 'Качество связи: нет данных'
                : `Пинг ${Math.round(rtt)} мс · потери ${lossPct.toFixed(1)}%` + (jitter != null ? ` · джиттер ${Math.round(jitter)} мс` : '');
            netQualityByPeer[peerId] = { level, title };
            const el = document.getElementById(`netq-${peerId}`);
            if (el) {
                el.className = `net-quality q-${level}`;
                el.title = title;
            }
        }
        await updateSelfNetQuality();
        // забываем тех, с кем звонка уже нет
        Object.keys(netQualityByPeer).forEach(id => {
            if (!activeCalls[id]) { delete netQualityByPeer[id]; delete netQualityPrev[id]; }
        });
    } finally {
        netQualityBusy = false;
    }
}
setInterval(pollNetQuality, NET_QUALITY_POLL_MS);

// Обновляет значки конкретного участника без перерисовки всего списка.
// При дефене показываем ТОЛЬКО значок наушников: микрофон и так подразумевается выключенным,
// два значка сразу (микрофон + наушники) только загромождали аватарку.
function setUserStatusBadges(peerId, micMuted, deafened) {
    const micBadge = document.getElementById(`mic-badge-${peerId}`);
    if (micBadge) micBadge.classList.toggle('visible', !!micMuted && !deafened);
    const deafenBadge = document.getElementById(`deafen-badge-${peerId}`);
    if (deafenBadge) deafenBadge.classList.toggle('visible', !!deafened);
}

let activeVideoStream = null;

screenBtn.addEventListener('click', () => {
    if (!currentUser.room) {
        uiAlert('Сначала подключитесь к голосовому каналу');
        return;
    }
    if (!activeVideoStream) {
        openStreamModal();
    } else {
        stopVideoStream();
    }
});

// ---------- Окно запуска трансляции ----------
// Тип (экран / камера), разрешение и FPS, приоритет (плавность/чёткость), звук демонстрации,
// выбор камеры с живым предпросмотром. Выбор окна/экрана остаётся системным (getDisplayMedia).
const streamEls = {
    kindBtns: document.querySelectorAll('#stream-kind .stream-kind-btn'),
    res: document.getElementById('stream-res-select'),
    fps: document.getElementById('stream-fps-select'),
    priority: document.getElementById('stream-priority-select'),
    surfaceGroup: document.getElementById('stream-surface-group'),
    surface: document.getElementById('stream-surface-select'),
    audioGroup: document.getElementById('stream-audio-group'),
    audio: document.getElementById('stream-audio-check'),
    deviceGroup: document.getElementById('stream-device-group'),
    device: document.getElementById('stream-device-select'),
    preview: document.getElementById('stream-preview'),
    previewVideo: document.getElementById('stream-preview-video'),
    previewNote: document.getElementById('stream-preview-note'),
    mirrorGroup: document.getElementById('stream-mirror-group'),
    mirror: document.getElementById('stream-mirror-check'),
    startBtn: document.getElementById('stream-start-btn'),
    cancelBtn: document.getElementById('stream-cancel-btn')
};
let streamKind = 'screen';
let streamPreviewStream = null;
let streamPreviewToken = 0;

function streamModalOpen() { return streamSelectModal.style.display === 'flex'; }

function stopStreamPreview() {
    streamPreviewToken++; // отменяет запрос предпросмотра, который ещё ждёт ответа
    if (streamPreviewStream) {
        streamPreviewStream.getTracks().forEach(t => t.stop());
        streamPreviewStream = null;
    }
    streamEls.previewVideo.srcObject = null;
}

function closeStreamModalWindow() {
    stopStreamPreview();
    hideDesktopSources();
    streamSelectModal.style.display = 'none';
}

function parseQualityKey(key) {
    const m = /^(\d+)p(\d+)$/.exec(key || '');
    return m ? { res: m[1], fps: m[2] } : { res: '720', fps: '30' };
}

// Разрешения 720p и 1080p доступны и в 30, и в 60 FPS, блокировать нечего.
function syncStreamFpsOptions() {}

async function refreshStreamCameraList(preferId) {
    let devices = [];
    try { devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch (e) { /* ignore */ }
    const sel = streamEls.device;
    sel.innerHTML = '';
    if (!devices.length) {
        const o = document.createElement('option');
        o.value = ''; o.textContent = 'Камеры не найдены';
        sel.appendChild(o);
        return;
    }
    devices.forEach((d, i) => {
        const o = document.createElement('option');
        o.value = d.deviceId;
        o.textContent = d.label || `Камера ${i + 1}`; // подписи появляются после выдачи доступа
        sel.appendChild(o);
    });
    const want = preferId || loadVideoSettings().cameraDeviceId;
    if (want && devices.some(d => d.deviceId === want)) sel.value = want;
}

async function startStreamPreview() {
    stopStreamPreview();
    const token = streamPreviewToken;
    streamEls.previewNote.textContent = 'Запуск камеры…';
    try {
        const video = { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } };
        if (streamEls.device.value) video.deviceId = { exact: streamEls.device.value };
        const s = await navigator.mediaDevices.getUserMedia({ video, audio: false });
        if (token !== streamPreviewToken || !streamModalOpen() || streamKind !== 'cam') {
            s.getTracks().forEach(t => t.stop()); // пока ждали, окно закрыли или переключили на экран
            return;
        }
        streamPreviewStream = s;
        streamEls.previewVideo.srcObject = s;
        streamEls.previewNote.textContent = '';
        await refreshStreamCameraList(s.getVideoTracks()[0].getSettings().deviceId);
    } catch (e) {
        if (token === streamPreviewToken) streamEls.previewNote.textContent = 'Нет доступа к камере или она занята другой программой';
    }
}

function applyStreamKind(kind) {
    streamKind = kind;
    streamEls.kindBtns.forEach(b => b.classList.toggle('active', b.dataset.kind === kind));
    const saved = loadVideoSettings();
    const q = parseQualityKey(kind === 'screen' ? saved.screenQuality : saved.cameraQuality);
    streamEls.res.value = q.res;
    streamEls.fps.value = q.fps;
    syncStreamFpsOptions();
    const isCam = kind === 'cam';
    streamEls.deviceGroup.style.display = isCam ? '' : 'none';
    streamEls.preview.style.display = isCam ? '' : 'none';
    const desk = !isCam && isDesktopCaptureAvailable();
    streamEls.mirrorGroup.style.display = isCam ? '' : 'none';
    applyPreviewMirror();
    streamEls.audioGroup.style.display = isCam ? 'none' : '';
    streamEls.surfaceGroup.style.display = (isCam || desk) ? 'none' : '';
    const streamCard = streamSelectModal.querySelector('.stream-modal');
    if (streamCard) streamCard.classList.toggle('stream-modal-wide', desk);
    if (desk) showDesktopSources(); else hideDesktopSources();
    if (isCam) {
        refreshStreamCameraList().then(() => { if (streamModalOpen() && streamKind === 'cam') startStreamPreview(); });
    } else {
        stopStreamPreview();
    }
}

// Режимы демонстрации. Значения select (detail / auto / motion) остались прежними, поэтому сохранённый выбор не сбивается.
// hint — подсказка кодеру WebRTC, degradation — что жертвовать при нехватке канала или процессора,
// bpp — потолок битрейта в битах на пиксель (1080p30: 0,20 ≈ 12,4; 0,15 ≈ 9,3; 0,10 ≈ 6,2 Мбит/с; 1080p60 упирается в потолок 25 Мбит/с).
const STREAM_MODES = {
    detail: { hint: 'detail', degradation: 'maintain-resolution', bpp: 0.20 },
    auto: { hint: '', degradation: 'maintain-resolution', bpp: 0.15 },
    motion: { hint: 'motion', degradation: 'maintain-framerate', bpp: 0.10 }
};

// Отражение камеры: в предпросмотре — через CSS, а в трансляции кадры зеркалятся на canvas (см. makeMirroredCameraStream).
function applyPreviewMirror() {
    streamEls.previewVideo.style.transform = (streamKind === 'cam' && streamEls.mirror.checked) ? 'scaleX(-1)' : '';
}
streamEls.mirror.addEventListener('change', applyPreviewMirror);

// Применяет режим к видеодорожке и к параметрам отправки зрителям (их подхватывает ensureVideoSenderQuality).
function applyStreamMode(track, priority, preset, screen) {
    const m = STREAM_MODES[priority] || STREAM_MODES.auto;
    if (track) { try { track.contentHint = m.hint; } catch (e) {} }
    if (screen && preset) {
        window.__videoMaxKbps = Math.max(3000, Math.min(25000, Math.round(preset.width * preset.height * preset.frameRate * m.bpp / 1000)));
        window.__videoMaxFps = preset.frameRate;
        window.__videoDegradation = m.degradation;
    } else {
        window.__videoMaxKbps = 0;
        window.__videoMaxFps = 0;
    }
}

function openStreamModal() {
    const saved = loadVideoSettings();
    streamEls.priority.value = STREAM_MODES[saved.streamPriority] ? saved.streamPriority : 'auto';
    streamEls.mirror.checked = saved.cameraMirror === true;
    streamEls.audio.checked = saved.streamAudio !== false;
    streamEls.surface.value = saved.streamSurface || 'auto';
    streamSelectModal.style.display = 'flex';
    applyStreamKind(saved.streamKind === 'cam' ? 'cam' : 'screen');
}

streamEls.kindBtns.forEach(b => b.addEventListener('click', () => applyStreamKind(b.dataset.kind)));
streamEls.res.addEventListener('change', syncStreamFpsOptions);
streamEls.device.addEventListener('change', () => { if (streamKind === 'cam') startStreamPreview(); });
closeStreamModal.addEventListener('click', closeStreamModalWindow);
streamEls.cancelBtn.addEventListener('click', closeStreamModalWindow);
streamSelectModal.addEventListener('mousedown', (e) => { if (e.target === streamSelectModal) closeStreamModalWindow(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && streamModalOpen()) closeStreamModalWindow(); });

streamEls.startBtn.addEventListener('click', async () => {
    const kind = streamKind;
    const key = `${streamEls.res.value}p${streamEls.fps.value}`;
    const preset = VIDEO_QUALITY_PRESETS[key] || VIDEO_QUALITY_PRESETS['720p30'];
    const priority = streamEls.priority.value;
    const withAudio = streamEls.audio.checked;
    const deviceId = streamEls.device.value;

    // Запоминаем выбор: следующий запуск открывается с теми же настройками, а страница настроек видео остаётся в синхроне
    const surface = streamEls.surface.value;
    const patch = { streamKind: kind, streamPriority: priority, streamAudio: withAudio, streamSurface: surface, cameraMirror: streamEls.mirror.checked };
    if (kind === 'screen') { patch.screenQuality = key; if (screenQualitySelect) screenQualitySelect.value = key; }
    else { patch.cameraQuality = key; if (cameraQualitySelect) cameraQualitySelect.value = key; if (deviceId) patch.cameraDeviceId = deviceId; }
    saveVideoSettings(patch);

    // Десктопный клиент: источник выбран тут же, в списке с превью (как в Discord).
    let desktopPick = null;
    if (kind === 'screen' && isDesktopCaptureAvailable()) {
        desktopPick = dsrc.selected;
        if (!desktopPick) {
            if (dsrc.box) { dsrc.box.classList.add('need-pick'); setTimeout(() => dsrc.box && dsrc.box.classList.remove('need-pick'), 900); }
            showToast('Выберите окно или экран');
            return;
        }
    }

    closeStreamModalWindow(); // заодно освобождает камеру, занятую предпросмотром
    try {
        const video = { width: { ideal: preset.width }, height: { ideal: preset.height }, frameRate: { ideal: preset.frameRate } };
        let stream;
        if (kind === 'screen') {
            // В десктопном клиенте (Tauri) вместо системного окна WebView2 показываем свой список источников.
            if (desktopPick) {
                startDesktopCapture(desktopPick, { preset, withAudio, priority });
                return;
            }
            // displaySurface — только подсказка: системное окно выбора заранее откроет вкладку «Экран» или «Окно»
            if (surface !== 'auto') video.displaySurface = surface;
            stream = await navigator.mediaDevices.getDisplayMedia({ video, audio: withAudio });
        } else {
            try {
                stream = await navigator.mediaDevices.getUserMedia({ video: deviceId ? { ...video, deviceId: { exact: deviceId } } : video, audio: false });
            } catch (err) {
                if (!deviceId) throw err;
                stream = await navigator.mediaDevices.getUserMedia({ video, audio: false }); // выбранной камеры уже нет — берём любую
            }
        }
        if (kind === 'cam' && streamEls.mirror.checked) stream = makeMirroredCameraStream(stream, preset.frameRate);
        const vt = stream.getVideoTracks()[0];
        applyStreamMode(vt, priority, preset, kind === 'screen');
        startVideoStream(stream);
        if (kind === 'screen') setTimeout(ensureVideoSenderQuality, 400);
    } catch (e) { console.error(e); }
});

// ---------- Демонстрация в десктопном клиенте: свой выбор источника ----------
// Rust (wgc.rs) захватывает выбранное окно/экран по HWND (Windows Graphics Capture) и присылает кадры
// прямо в это окно: они рисуются на canvas и становятся обычной видеодорожкой. Звук приложения
// приходит событием capture-audio (capture.rs). Скрытого окна-пустышки больше нет.
function isDesktopCaptureAvailable() {
    return !!(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.event);
}

// ---------- Список источников с превью внутри окна «Начать трансляцию» (десктопный клиент) ----------
const dsrc = { box: null, grid: null, tab: 'windows', items: [], thumbs: new Map(), selected: null, token: 0 };

function isScreenSourceName(match) { return match === 'Entire screen' || /^Screen \d+$/.test(match); }

function ensureDesktopSourcesBox() {
    if (dsrc.box) return dsrc.box;
    const box = document.createElement('div');
    box.id = 'stream-sources';
    box.className = 'stream-sources';

    const head = document.createElement('div');
    head.className = 'stream-sources-head';
    const tabs = document.createElement('div');
    tabs.className = 'stream-src-tabs';
    [['windows', 'Окна'], ['screens', 'Экраны']].forEach(([id, label]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'stream-src-tab';
        b.dataset.tab = id;
        b.textContent = label;
        b.addEventListener('click', () => { dsrc.tab = id; renderDesktopSources(); });
        tabs.appendChild(b);
    });
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.className = 'stream-src-refresh';
    refresh.title = 'Обновить список';
    refresh.textContent = 'Обновить';
    refresh.addEventListener('click', () => loadDesktopSources(true));
    head.append(tabs, refresh);

    const grid = document.createElement('div');
    grid.className = 'stream-src-grid';
    box.append(head, grid);
    streamEls.preview.parentNode.insertBefore(box, streamEls.preview.nextSibling);
    dsrc.box = box;
    dsrc.grid = grid;
    return box;
}

function showDesktopSources() {
    ensureDesktopSourcesBox().style.display = '';
    const saved = loadVideoSettings();
    dsrc.tab = saved.streamSurface === 'monitor' ? 'screens' : 'windows';
    loadDesktopSources(true);
}

function hideDesktopSources() {
    dsrc.token++; // отменяет загрузку превью
    if (dsrc.box) dsrc.box.style.display = 'none';
}

async function loadDesktopSources(reset) {
    const { invoke } = window.__TAURI__.core;
    const token = ++dsrc.token;
    if (reset) { dsrc.thumbs.clear(); }
    try {
        dsrc.items = await invoke('list_capture_sources');
    } catch (e) {
        console.error('list_capture_sources', e);
        dsrc.items = [];
    }
    if (token !== dsrc.token) return;
    if (dsrc.selected && !dsrc.items.some(([, m]) => m === dsrc.selected)) dsrc.selected = null;
    renderDesktopSources();

    // Превью подгружаем по очереди (по 3 одновременно), чтобы список открылся сразу.
    const todo = dsrc.items.map(([, m]) => m).filter(m => !dsrc.thumbs.has(m));
    let next = 0;
    const worker = async () => {
        while (token === dsrc.token && next < todo.length) {
            const m = todo[next++];
            try {
                dsrc.thumbs.set(m, await invoke('capture_thumbnail', { source: m }));
            } catch (e) {
                dsrc.thumbs.set(m, '');
            }
            if (token === dsrc.token) updateDesktopTile(m);
        }
    };
    worker(); worker(); worker();
}

function updateDesktopTile(match) {
    if (!dsrc.grid) return;
    dsrc.grid.querySelectorAll('.stream-src-tile').forEach(tile => {
        if (tile.dataset.match !== match) return;
        const prev = tile.querySelector('.stream-src-prev');
        const url = dsrc.thumbs.get(match);
        prev.textContent = '';
        if (url) {
            const img = document.createElement('img');
            img.alt = '';
            img.src = url;
            prev.appendChild(img);
        } else {
            prev.textContent = 'нет превью';
        }
    });
}

function renderDesktopSources() {
    if (!dsrc.grid) return;
    dsrc.box.querySelectorAll('.stream-src-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === dsrc.tab));
    dsrc.grid.textContent = '';
    const list = dsrc.items.filter(([, m]) => (dsrc.tab === 'screens') === isScreenSourceName(m));
    if (!list.length) {
        const empty = document.createElement('div');
        empty.className = 'stream-src-empty';
        empty.textContent = dsrc.tab === 'screens' ? 'Экранов не найдено' : 'Открытых окон не найдено';
        dsrc.grid.appendChild(empty);
        return;
    }
    list.forEach(([label, match]) => {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.className = 'stream-src-tile' + (dsrc.selected === match ? ' selected' : '');
        tile.dataset.match = match;
        tile.title = label;
        const prev = document.createElement('div');
        prev.className = 'stream-src-prev';
        prev.textContent = '…';
        const cap = document.createElement('div');
        cap.className = 'stream-src-cap';
        cap.textContent = label;
        tile.append(prev, cap);
        tile.addEventListener('click', () => {
            dsrc.selected = match;
            dsrc.grid.querySelectorAll('.stream-src-tile').forEach(t => t.classList.toggle('selected', t === tile));
        });
        tile.addEventListener('dblclick', () => { dsrc.selected = match; streamEls.startBtn.click(); });
        dsrc.grid.appendChild(tile);
        if (dsrc.thumbs.has(match)) updateDesktopTile(match);
    });
}

async function openDesktopSourcePicker(opts) {
    const { invoke } = window.__TAURI__.core;
    let sources = [];
    try {
        sources = await invoke('list_capture_sources');
    } catch (e) {
        console.error('list_capture_sources', e);
        uiAlert('Не удалось получить список окон: ' + e);
        return;
    }

    const old = document.getElementById('desktop-source-modal');
    if (old) old.remove();
    const modal = document.createElement('div');
    modal.id = 'desktop-source-modal';
    modal.className = 'modal-overlay';
    modal.style.display = 'flex';
    const card = document.createElement('div');
    card.className = 'modal-card fade-in';
    card.style.cssText = 'width:820px;max-width:94vw;max-height:84vh;gap:12px;';
    const head = document.createElement('div');
    head.className = 'modal-card-head';
    const h3 = document.createElement('h3');
    h3.textContent = 'Что показывать?';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'settings-close';
    close.title = 'Закрыть';
    close.textContent = '✕';
    head.append(h3, close);

    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;overflow-y:auto;padding:2px;';

    let closed = false;
    const closeModal = () => { closed = true; modal.remove(); };
    close.addEventListener('click', closeModal);

    const tiles = [];
    sources.forEach(([label, match]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.title = label;
        b.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:6px;text-align:left;cursor:pointer;'
            + 'background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:var(--radius-md);';
        b.addEventListener('mouseenter', () => { b.style.background = 'var(--surface-hover)'; });
        b.addEventListener('mouseleave', () => { b.style.background = 'var(--surface)'; });
        const prev = document.createElement('div');
        prev.style.cssText = 'aspect-ratio:16/9;width:100%;display:flex;align-items:center;justify-content:center;'
            + 'background:var(--bg-sunken);border-radius:6px;overflow:hidden;color:var(--text-muted);font-size:12px;';
        prev.textContent = '…';
        const img = document.createElement('img');
        img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:none;';
        img.alt = '';
        prev.appendChild(img);
        const cap = document.createElement('div');
        cap.textContent = label;
        cap.style.cssText = 'font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        b.append(prev, cap);
        b.addEventListener('click', () => {
            closeModal();
            startDesktopCapture(match, opts);
        });
        grid.appendChild(b);
        tiles.push({ match, prev, img });
    });

    card.append(head, grid);
    modal.appendChild(card);
    modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
    document.body.appendChild(modal);

    // Миниатюры подгружаем по очереди (по 3 одновременно), чтобы окно выбора открылось сразу.
    let next = 0;
    const worker = async () => {
        while (!closed && next < tiles.length) {
            const t = tiles[next++];
            try {
                const url = await invoke('capture_thumbnail', { source: t.match });
                if (closed) return;
                t.img.src = url;
                t.img.style.display = 'block';
                t.prev.firstChild.nodeType === 3 && (t.prev.firstChild.textContent = '');
            } catch (e) {
                console.warn('[capture] capture_thumbnail:', t.match, e);
                t.prev.firstChild.nodeType === 3 && (t.prev.firstChild.textContent = 'нет превью: ' + String((e && e.message) || e).slice(0, 90));
            }
        }
    };
    worker(); worker(); worker();
}

// Звук демки от Rust: PCM f32, 48 кГц, 2 канала -> AudioWorklet -> аудиодорожка.
function b64ToF32(b64) {
    const bin = atob(b64);
    const buf = new ArrayBuffer(bin.length);
    const u8 = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Float32Array(buf, 0, bin.length >> 2);
}

async function createDemoAudioSink() {
    const code = `
    class P extends AudioWorkletProcessor {
        constructor() {
            super();
            this.size = 48000;
            this.buf = new Float32Array(this.size * 2);
            this.r = 0; this.w = 0; this.n = 0;
            this.port.onmessage = (e) => {
                const d = e.data, frames = d.length >> 1;
                for (let i = 0; i < frames; i++) {
                    this.buf[this.w * 2] = d[i * 2];
                    this.buf[this.w * 2 + 1] = d[i * 2 + 1];
                    this.w = (this.w + 1) % this.size;
                    if (this.n < this.size) this.n++; else this.r = (this.r + 1) % this.size;
                }
                // Не копим задержку: больше ~150 мс -> оставляем последние ~100 мс.
                if (this.n > 7200) {
                    const drop = this.n - 4800;
                    this.r = (this.r + drop) % this.size;
                    this.n -= drop;
                }
            };
        }
        process(inputs, outputs) {
            const out = outputs[0], L = out[0], R = out[1] || out[0];
            for (let i = 0; i < L.length; i++) {
                if (this.n > 0) {
                    L[i] = this.buf[this.r * 2];
                    R[i] = this.buf[this.r * 2 + 1];
                    this.r = (this.r + 1) % this.size;
                    this.n--;
                } else { L[i] = 0; R[i] = 0; }
            }
            return true;
        }
    }
    registerProcessor('pcm-player', P);`;
    const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    try {
        await ctx.audioWorklet.addModule(url);
    } finally {
        URL.revokeObjectURL(url);
    }
    const node = new AudioWorkletNode(ctx, 'pcm-player', { numberOfInputs: 0, outputChannelCount: [2] });
    const dest = ctx.createMediaStreamDestination();
    node.connect(dest);
    try { await ctx.resume(); } catch (e) {}
    return { ctx, node, track: dest.stream.getAudioTracks()[0] || null };
}

// ---------- Демка «напрямую»: готовый H.264 от Rust уходит зрителям без повторного кодирования ----------
// Раньше: Rust кодирует H.264 -> страница декодирует в canvas -> браузер кодирует canvas заново для каждого зрителя
// (два прохода сжатия, плюс отдельный кодер на каждого зрителя). Теперь тот же поток H.264 пересылается зрителям
// по DataConnection (надёжный, упорядоченный канал, кадры режутся на куски), а у зрителя декодируется через WebCodecs.
// Звук идёт как прежде по WebRTC. Если у зрителя нет WebCodecs/H.264, канал не поднялся или не хватает скорости,
// для него автоматически включается старый путь (видеотрек по WebRTC): остальных зрителей это не затрагивает.
const DEMO_CHUNK = 60000;          // размер куска сообщения (у SCTP есть предел на размер одного сообщения)
const DEMO_BUF_LIMIT = 1500000;    // сколько байт можно держать в очереди канала зрителя; больше — кадр пропускаем
const DEMO_NET_BPP = { detail: 0.16, auto: 0.12, motion: 0.09 }; // бит на пиксель для потока, который уходит зрителям
const demoRx = {};                 // зритель: peerId демонстрирующего -> состояние приёма

// Окно не активно: свёрнуто, скрыто или потеряло фокус (кроме случая, когда фокус ушёл в игру внутри Mute).
function appInactive() {
    return document.hidden || (!document.hasFocus() && !(document.body && document.body.classList.contains('game-open')));
}
// Окно снова активно: просим у демонстрирующих свежий ключевой кадр, чтобы картинка не осталась старой.
function resumeDemoRx() {
    Object.keys(demoRx).forEach((id) => {
        const rx = demoRx[id];
        if (rx && rx.wasIdle && rx.askKey) { rx.wasIdle = false; rx.askKey(); }
    });
}

function demoDirectEnabled() {
    try {
        return loadVideoSettings().demoDirect !== false && !!myPeer && !myPeer.destroyed
            && !!(window.__TAURI__ && window.__TAURI__.core);
    } catch (e) { return false; }
}

function demoChunks(buf, id) {
    const src = new Uint8Array(buf);
    const total = Math.max(1, Math.ceil(src.length / DEMO_CHUNK));
    const out = [];
    for (let i = 0; i < total; i++) {
        const part = src.subarray(i * DEMO_CHUNK, Math.min(src.length, (i + 1) * DEMO_CHUNK));
        const m = new Uint8Array(8 + part.length);
        const dv = new DataView(m.buffer);
        dv.setUint32(0, id >>> 0, true);
        dv.setUint16(4, i, true);
        dv.setUint16(6, total, true);
        m.set(part, 8);
        out.push(m);
    }
    return out;
}

// Просим Rust выдать внеочередной ключевой кадр (вошёл зритель, кадр потерялся). Чаще раза в 400 мс не шлём.
let demoKeyAt = 0;
function demoRequestKey() {
    const now = Date.now();
    if (now - demoKeyAt < 400) return;
    demoKeyAt = now;
    try {
        const t = window.__TAURI__;
        if (t && t.core) t.core.invoke('wgc_request_key').catch(() => {});
    } catch (e) {}
}

function setPeerVideoTrack(peerId, track) {
    const call = activeCalls[peerId];
    const pc = call && call.peerConnection;
    if (!pc || !track) return;
    const sender = pc.getSenders().find(sn => sn.track && sn.track.kind === 'video');
    if (sender && sender.track !== track) sender.replaceTrack(track).catch(err => console.warn('[Демка] замена видеотрека:', err));
}

// ----- Демонстрирующий -----
function createDemoTx(realTrack) {
    const tx = { peers: {}, cfg: null, msgId: 0, timer: 0, closed: false };

    const toRtc = (peerId, dead) => {
        const p = tx.peers[peerId];
        if (!p || tx.closed) return;
        if (p.mode !== 'rtc') console.warn(`[Демка] ${peerId}: обычный видеотрек по WebRTC` + (dead ? ' (прямой канал отключён)' : ''));
        p.mode = 'rtc';
        if (dead) p.dead = true;
        setPeerVideoTrack(peerId, realTrack);
        if (dead) { try { p.conn && p.conn.close(); } catch (e) {} }
    };
    const toData = (peerId) => {
        const p = tx.peers[peerId];
        if (!p || p.dead || tx.closed) return;
        p.mode = 'data';
        p.needKey = true;
        setPeerVideoTrack(peerId, placeholderVideoTrack); // отдельный кодер браузера этому зрителю больше не нужен
        if (tx.cfg) sendChunks(p, demoChunks(tx.cfg, ++tx.msgId));
        demoRequestKey(); // не ждём планового ключевого кадра
    };
    const sendChunks = (p, chunks) => {
        try { for (const c of chunks) p.conn.send(c); } catch (e) { console.warn('[Демка] отправка:', e); }
    };
    const open = (peerId) => {
        let conn = null;
        try { conn = myPeer.connect(peerId, { label: 'demo-video', reliable: true, serialization: 'raw' }); } catch (e) {}
        const p = { conn, mode: 'pending', needKey: true, drops: [], at: Date.now(), dead: false };
        tx.peers[peerId] = p;
        if (!conn) { toRtc(peerId, true); return; }
        conn.on('data', (d) => {
            if (d === 'ready') toData(peerId);
            else if (d === 'key') demoRequestKey();
            else if (d === 'fail') toRtc(peerId, true);
        });
        conn.on('close', () => { if (tx.peers[peerId] === p && !tx.closed) toRtc(peerId, true); });
        conn.on('error', () => { if (tx.peers[peerId] === p && !tx.closed) toRtc(peerId, true); });
    };
    tx.sync = () => {
        if (tx.closed) return;
        for (const id in tx.peers) { if (tx.peers[id].mode === 'data' && tx.peers[id].needKey) { demoRequestKey(); break; } }
        for (const peerId in activeCalls) {
            if (peerId === myPeerId) continue;
            const call = activeCalls[peerId];
            if (!call || !call.peerConnection) continue;
            if (!tx.peers[peerId]) open(peerId);
        }
        for (const peerId in tx.peers) {
            const p = tx.peers[peerId];
            if (!activeCalls[peerId]) {
                try { p.conn && p.conn.close(); } catch (e) {}
                delete tx.peers[peerId];
            } else if (p.mode === 'pending' && Date.now() - p.at > 6000) {
                toRtc(peerId, false); // зритель не ответил: пока показываем старым путём, ответит позже — переключим
            } else if (p.mode === 'rtc') {
                // Звонок могли пересоздать (ICE упал): новый звонок стартует с заглушкой, возвращаем реальный трек.
                setPeerVideoTrack(peerId, realTrack);
            }
        }
    };
    tx.pushConfig = (buf) => {
        tx.cfg = buf;
        for (const peerId in tx.peers) {
            const p = tx.peers[peerId];
            if (p.mode !== 'data') continue;
            p.needKey = true;
            sendChunks(p, demoChunks(buf, ++tx.msgId));
        }
    };
    tx.pushFrame = (buf, kind) => {
        let chunks = null;
        const key = kind === 2;
        for (const peerId in tx.peers) {
            const p = tx.peers[peerId];
            if (p.mode !== 'data') continue;
            if (p.needKey && !key) continue;
            const dc = p.conn && p.conn.dataChannel;
            if (!dc || dc.readyState !== 'open') continue;
            if (dc.bufferedAmount > DEMO_BUF_LIMIT) {
                // Зритель не успевает принимать: пропускаем кадр и ждём следующий ключевой.
                p.needKey = true;
                demoRequestKey();
                const now = Date.now();
                p.drops = p.drops.filter(t => now - t < 10000);
                p.drops.push(now);
                if (p.drops.length >= 4) toRtc(peerId, true); // канал не тянет: адаптивный WebRTC для этого зрителя
                continue;
            }
            if (key) p.needKey = false;
            if (!chunks) chunks = demoChunks(buf, ++tx.msgId);
            sendChunks(p, chunks);
        }
    };
    tx.destroy = () => {
        tx.closed = true;
        clearInterval(tx.timer);
        for (const peerId in tx.peers) { try { tx.peers[peerId].conn && tx.peers[peerId].conn.close(); } catch (e) {} }
        tx.peers = {};
    };
    tx.timer = setInterval(() => { try { tx.sync(); } catch (e) {} }, 1500);
    setTimeout(() => { try { tx.sync(); } catch (e) {} }, 0);
    return tx;
}

// ----- Зритель -----
function getDemoRxStream(peerId) {
    const r = demoRx[peerId];
    return r && r.shown ? r.stream : null;
}

function closeDemoRx(peerId) {
    const rx = demoRx[peerId];
    if (!rx) return;
    delete demoRx[peerId];
    try { if (rx.decoder && rx.decoder.state !== 'closed') rx.decoder.close(); } catch (e) {}
    try { rx.conn.close(); } catch (e) {}
    try { if (rx.stream) rx.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
    renderRemoteVideoState(peerId); // вернёт плитку на обычный видеотрек WebRTC (если демка ещё идёт)
}

function attachDemoRxConn(conn) {
    const peerId = conn.peer;
    if (demoRx[peerId]) closeDemoRx(peerId);
    const rx = { conn, canvas: null, ctx: null, stream: null, shown: false, decoder: null, cfg: null, needKey: true, errors: 0, parts: [], bytes: 0, frames: 0, w: 0, h: 0, hudPrev: null };
    demoRx[peerId] = rx;

    let keyAskAt = 0;
    const askKey = () => {
        const now = Date.now();
        if (now - keyAskAt < 500) return;
        keyAskAt = now;
        try { conn.send('key'); } catch (e) {}
    };
    rx.askKey = askKey;

    const fail = (why) => {
        console.warn('[Демка] приём напрямую не работает:', why);
        try { conn.send('fail'); } catch (e) {}
        setTimeout(() => { if (demoRx[peerId] === rx) closeDemoRx(peerId); }, 150);
    };

    const draw = (frame) => {
        const w = frame.displayWidth, h = frame.displayHeight;
        rx.frames++; rx.w = w; rx.h = h;
        if (!rx.canvas) {
            rx.canvas = document.createElement('canvas');
            rx.ctx = rx.canvas.getContext('2d', { alpha: false });
        }
        if (rx.canvas.width !== w || rx.canvas.height !== h) { rx.canvas.width = w; rx.canvas.height = h; }
        rx.ctx.drawImage(frame, 0, 0);
        if (!rx.shown) {
            rx.stream = rx.canvas.captureStream();
            rx.shown = true;
            renderRemoteVideoState(peerId);
        }
    };

    const makeDecoder = (cfg) => {
        try { if (rx.decoder && rx.decoder.state !== 'closed') rx.decoder.close(); } catch (e) {}
        rx.cfg = cfg;
        rx.needKey = true;
        rx.decoder = new VideoDecoder({
            output: (frame) => { try { draw(frame); } finally { frame.close(); } },
            error: (e) => {
                if (demoRx[peerId] !== rx) return;
                console.warn('[Демка] декодер:', e);
                if (!rx.shown || ++rx.errors > 3) fail((e && e.message) || e);
                else makeDecoder(rx.cfg);
            }
        });
        rx.decoder.configure({ codec: cfg.codec, codedWidth: cfg.w, codedHeight: cfg.h, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true, avc: { format: 'annexb' } });
    };

    const onMessage = (u8) => {
        if (u8.length < 9) return;
        const kind = u8[0];
        if (kind === 4) {
            try { makeDecoder(JSON.parse(new TextDecoder().decode(u8.subarray(9)))); }
            catch (e) { fail(e); }
        } else if ((kind === 2 || kind === 3) && rx.decoder && rx.decoder.state === 'configured') {
            if (appInactive()) { rx.needKey = true; rx.wasIdle = true; return; } // окно не активно: кадры не декодируем и не рисуем
            const key = kind === 2;
            if (rx.needKey && !key) return;
            if (!key && rx.decoder.decodeQueueSize > 8) { rx.needKey = true; askKey(); return; } // не успеваем: ждём ключевой, чтобы не копить задержку
            if (key) rx.needKey = false;
            const ts = Number(new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getBigUint64(1, true));
            try { rx.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts, data: u8.subarray(9) })); }
            catch (e) { console.warn('[Демка] decode:', e); rx.needKey = true; askKey(); }
        }
    };

    conn.on('data', (d) => {
        if (demoRx[peerId] !== rx) return;
        const u8 = d instanceof ArrayBuffer ? new Uint8Array(d) : (ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : null);
        if (!u8 || u8.length < 8) return;
        rx.bytes += u8.length;
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const idx = dv.getUint16(4, true), total = dv.getUint16(6, true);
        if (idx === 0) rx.parts = [];
        rx.parts.push(u8.subarray(8));
        if (idx !== total - 1) return;
        let len = 0;
        rx.parts.forEach(x => { len += x.length; });
        const whole = new Uint8Array(len);
        let o = 0;
        rx.parts.forEach(x => { whole.set(x, o); o += x.length; });
        rx.parts = [];
        onMessage(whole);
    });
    conn.on('close', () => { if (demoRx[peerId] === rx) closeDemoRx(peerId); });
    conn.on('error', () => { if (demoRx[peerId] === rx) closeDemoRx(peerId); });

    const announce = async () => {
        let ok = false;
        try {
            if (typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined') {
                const sup = await VideoDecoder.isConfigSupported({ codec: 'avc1.640028', codedWidth: 1920, codedHeight: 1080, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true, avc: { format: 'annexb' } });
                ok = !!(sup && sup.supported);
            }
        } catch (e) { ok = false; }
        if (demoRx[peerId] !== rx) return;
        if (ok) { try { conn.send('ready'); } catch (e) {} } else fail('нет WebCodecs/H.264');
    };
    if (conn.open) announce(); else conn.on('open', announce);
}

// Демка без окна-пустышки: кадры от Rust (Windows Graphics Capture, JPEG) рисуются на canvas
// прямо в этом окне, canvas.captureStream() даёт видеодорожку, звук приходит от Rust отдельно.
function startDesktopCapture(match, opts) {
    opts = opts || {};
    const { invoke, Channel } = window.__TAURI__.core;
    const { listen } = window.__TAURI__.event;
    const sid = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const preset = opts.preset || VIDEO_QUALITY_PRESETS['720p30'];
    const wantAudio = opts.withAudio !== false;
    const unlisten = [];
    let finished = false;
    let audio = null;
    let videoTrack = null;
    let liveStream = null;
    let decoder = null;
    let gotFirst = false;
    let wantCodec = 'jpeg';
    let demoTx = null;
    let lastCfgBuf = null;

    const cleanup = () => {
        if (finished) return Promise.resolve();
        finished = true;
        window.__muteCaptureCleanup = null;
        if (demoTx) { try { demoTx.destroy(); } catch (e) {} demoTx = null; }
        window.__demoTx = null;
        unlisten.forEach(fn => { try { fn(); } catch (e) {} });
        const stopped = invoke('capture_native_stop').catch(() => {});
        try { if (videoTrack) videoTrack.stop(); } catch (e) {}
        try { if (audio && audio.ctx) audio.ctx.close(); } catch (e) {}
        try { if (decoder && decoder.state !== 'closed') decoder.close(); } catch (e) {}
        return stopped;
    };

    return new Promise(async (resolve) => {
        // Аппаратный путь не завёлся — тихо пробуем запасной (JPEG). Сначала дожидаемся остановки прежней сессии.
        const retryJpeg = async (why) => {
            if (finished) return;
            console.warn('[capture] H.264 не заработал, пробую JPEG:', why);
            await cleanup();
            resolve(await startDesktopCapture(match, Object.assign({}, opts, { forceJpeg: true })));
        };
        const fail = (msg) => {
            cleanup();
            console.error('[capture]', msg);
            if (!/NotAllowed|AbortError/.test(String(msg))) uiAlert('Не удалось начать демонстрацию: ' + msg);
            resolve(false);
        };

        try {
            // Звук: дорожка из AudioWorklet, в неё льются куски PCM от Rust.
            if (wantAudio) {
                try {
                    audio = await createDemoAudioSink();
                } catch (e) {
                    console.warn('[capture] звук не настроился:', e);
                    audio = null;
                }
                unlisten.push(await listen('capture-audio', (ev) => {
                    if (ev.payload.sid !== sid || !audio) return;
                    const f32 = b64ToF32(ev.payload.d);
                    audio.node.port.postMessage(f32, [f32.buffer]);
                }));
            }
            unlisten.push(await listen('capture-audio-log', (ev) => {
                if (ev.payload.sid !== sid) return;
                console.log('[capture] звук:', ev.payload.msg);
            }));
            unlisten.push(await listen('wgc-closed', (ev) => {
                if (ev.payload.sid !== sid) return;
                // Закрыли показываемое окно (или выбранный источник пропал).
                const wasLive = !!liveStream && activeVideoStream === liveStream;
                cleanup();
                if (wasLive) stopVideoStream();
                else resolve(false);
            }));

            // Разворачивает свёрнутое окно и запускает запись звука приложения.
            await invoke('capture_native_start', { sid, source: match, audio: wantAudio && !!audio });
            if (finished) return;

            // Кадры приходят от Rust двумя способами:
            //  - H.264 (кодирует видеокарта): декодируем через WebCodecs и рисуем на canvas;
            //  - JPEG (запасной путь, если аппаратного кодера нет): рисуем через createImageBitmap.
            // Формат сообщения: [тип u8][значение u64 LE][данные]. Типы: 1 JPEG, 2/3 H.264 ключевой/обычный, 4 настройка декодера.
            if (typeof VideoDecoder !== 'undefined' && !opts.forceJpeg) {
                try {
                    const sup = await VideoDecoder.isConfigSupported({ codec: 'avc1.640028', codedWidth: 1920, codedHeight: 1080, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true, avc: { format: 'annexb' } });
                    if (sup && sup.supported) wantCodec = 'h264';
                } catch (e) { console.warn('[capture] проверка H.264:', e); }
            }
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d', { alpha: false });
            const ch = new Channel();
            let firstFrame = null;
            const first = new Promise((res) => { firstFrame = res; });
            const drawSource = (src, w, h) => {
                if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
                ctx.drawImage(src, 0, 0);
                if (!gotFirst) { gotFirst = true; firstFrame(); }
            };

            // --- JPEG: берём только самый свежий кадр, порядок проверяем по номеру ---
            let latest = null, busy = false, lastSeq = -1;
            const draw = async () => {
                if (busy || !latest || finished) return;
                busy = true;
                const buf = latest; latest = null;
                try {
                    const seq = Number(new DataView(buf).getBigUint64(1, true));
                    if (!(seq < lastSeq && lastSeq - seq < 1000000)) {
                        lastSeq = seq;
                        const bm = await createImageBitmap(new Blob([new Uint8Array(buf, 9)], { type: 'image/jpeg' }));
                        drawSource(bm, bm.width, bm.height);
                        bm.close();
                    }
                } catch (e) { console.warn('[capture] кадр:', e); }
                busy = false;
                if (latest) draw();
            };

            // --- H.264: WebCodecs ---
            let decCfg = null, needKey = true, decErrors = 0;
            const makeDecoder = (cfg) => {
                try { if (decoder && decoder.state !== 'closed') decoder.close(); } catch (e) {}
                decCfg = cfg;
                needKey = true;
                decoder = new VideoDecoder({
                    output: (frame) => {
                        try { drawSource(frame, frame.displayWidth, frame.displayHeight); } finally { frame.close(); }
                    },
                    error: (e) => {
                        console.warn('[capture] декодер H.264:', e);
                        if (finished || !decCfg) return;
                        if (!gotFirst && !opts.forceJpeg) { retryJpeg(e); return; }
                        if (++decErrors > 3) { fail('декодер H.264 не работает: ' + ((e && e.message) || e)); return; }
                        makeDecoder(decCfg);
                    }
                });
                decoder.configure({ codec: cfg.codec, codedWidth: cfg.w, codedHeight: cfg.h, hardwareAcceleration: 'prefer-hardware', optimizeForLatency: true, avc: { format: 'annexb' } });
            };

            ch.onmessage = (m) => {
                const buf = (m instanceof ArrayBuffer) ? m : (ArrayBuffer.isView(m) ? m.buffer : new Uint8Array(m).buffer);
                if (buf.byteLength < 9 || finished) return;
                const dv = new DataView(buf);
                const kind = dv.getUint8(0);
                if (kind === 1) {
                    latest = buf;
                    draw();
                } else if (kind === 4) {
                    lastCfgBuf = buf;
                    if (demoTx) demoTx.pushConfig(buf);
                    try { makeDecoder(JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 9)))); }
                    catch (e) { console.warn('[capture] настройка декодера:', e); }
                } else if ((kind === 2 || kind === 3) && decoder && decoder.state === 'configured') {
                    const key = kind === 2;
                    if (demoTx) demoTx.pushFrame(buf, kind);
                    if (needKey && !key) return;
                    // Декодер не успевает: пропускаем кадры до следующего ключевого, чтобы не копить задержку.
                    if (!key && decoder.decodeQueueSize > 8) { needKey = true; return; }
                    if (key) needKey = false;
                    try {
                        decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: Number(dv.getBigUint64(1, true)), data: new Uint8Array(buf, 9) }));
                    } catch (e) { console.warn('[capture] decode:', e); needKey = true; }
                }
            };
            const directPath = wantCodec === 'h264' && demoDirectEnabled();
            // netBpp: битрейт потока считается из размера кадра (бит на пиксель), а не «с запасом на повторное сжатие».
            await invoke('wgc_stream', { source: match, sid, width: preset.width, height: preset.height, fps: preset.frameRate, onFrame: ch, codec: wantCodec, netBpp: directPath ? (DEMO_NET_BPP[opts.priority] || DEMO_NET_BPP.auto) : undefined });
            let timeoutId = null;
            const timeout = new Promise((_, rej) => { timeoutId = setTimeout(() => rej(new Error('кадры не приходят (окно не обновляется или не поддерживает захват)')), 10000); });
            try { await Promise.race([first, timeout]); } finally { clearTimeout(timeoutId); }
            if (finished) return;

            const cs = canvas.captureStream(preset.frameRate);
            videoTrack = cs.getVideoTracks()[0];
            if (!videoTrack) throw new Error('не удалось получить видеодорожку');
            const stream = new MediaStream([videoTrack]);
            if (audio && audio.track) stream.addTrack(audio.track);
            liveStream = stream;
            window.__muteCaptureCleanup = cleanup;
            // Режим «Качество / Авто / Плавность»: подсказка кодеру, потолок битрейта и что жертвовать при нехватке канала.
            applyStreamMode(videoTrack, opts.priority, preset, true);
            if (directPath) {
                demoTx = createDemoTx(videoTrack);
                window.__demoTx = demoTx;
                if (lastCfgBuf) demoTx.pushConfig(lastCfgBuf);
            }
            startVideoStream(stream);
            setTimeout(ensureVideoSenderQuality, 400);
            resolve(true);
        } catch (e) {
            if (finished) return; // уже обработано (откат на JPEG, закрытое окно и т.п.)
            if (wantCodec === 'h264' && !gotFirst && !opts.forceJpeg) {
                await retryJpeg(e);
                return;
            }
            fail((e && e.message) || String(e));
        }
    });
}

// Камера с отражением: кадры рисуются на canvas зеркально, поэтому отражённое видео видят и зрители, и ты сам.
// Рисование идёт по таймеру, а не по requestAnimationFrame: тот замирает, когда окно свёрнуто.
function makeMirroredCameraStream(src, fps) {
    const camTrack = src.getVideoTracks()[0];
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = src;
    video.play().catch(() => {});
    const canvas = document.createElement('canvas');
    const st = camTrack.getSettings();
    canvas.width = st.width || 1280;
    canvas.height = st.height || 720;
    const ctx = canvas.getContext('2d', { alpha: false });
    const rate = fps || 30;
    const timer = setInterval(() => {
        if (video.readyState < 2) return;
        if (video.videoWidth && (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight)) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
        }
        ctx.setTransform(-1, 0, 0, 1, canvas.width, 0);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    }, Math.round(1000 / rate));
    const out = canvas.captureStream(rate);
    const outTrack = out.getVideoTracks()[0];
    let done = false;
    const cleanup = () => {
        if (done) return;
        done = true;
        clearInterval(timer);
        src.getTracks().forEach(t => t.stop());
        video.srcObject = null;
    };
    const origStop = outTrack.stop.bind(outTrack);
    outTrack.stop = () => { origStop(); cleanup(); };
    camTrack.onended = () => { if (!done) { cleanup(); outTrack.dispatchEvent(new Event('ended')); } };
    return out;
}

function startVideoStream(stream) {
    activeVideoStream = stream;
    showLocalVideo(activeVideoStream);

    const realTrack = activeVideoStream.getVideoTracks()[0];
    realTrack.onended = () => stopVideoStream();

    // Демка «напрямую» (см. createDemoTx): видео уходит зрителям по DataConnection, а в WebRTC остаётся заглушка.
    // Реальный трек получит только тот зритель, для которого прямой канал не заработал (делает сам createDemoTx).
    if (!window.__demoTx) {
        // Меняем в локальном потоке заглушку на реальный трек — это важно для тех,
        // кто присоединится к комнате ПОЗЖЕ: им звонок уйдёт уже с реальным видео.
        if (localMediaStream.getVideoTracks().includes(placeholderVideoTrack)) {
            localMediaStream.removeTrack(placeholderVideoTrack);
        }
        if (!localMediaStream.getVideoTracks().includes(realTrack)) {
            localMediaStream.addTrack(realTrack);
        }

        // А для тех, кто УЖЕ в звонке — просто подменяем трек в существующем
        // соединении, без его пересоздания.
        replaceVideoTrackForAllPeers(realTrack);
    }

    // Если демонстрация экрана захвачена со звуком (системный аудиовывод) — передаём
    // его отдельным аудиотреком, подменяя тем же способом "слот" звука демонстрации.
    const demoAudioTrack = activeVideoStream.getAudioTracks()[0];
    if (demoAudioTrack) {
        demoAudioTrack.onended = () => {
            if (localMediaStream.getAudioTracks().includes(demoAudioTrack)) {
                localMediaStream.removeTrack(demoAudioTrack);
            }
            if (!localMediaStream.getAudioTracks().includes(placeholderDemoAudioTrack)) {
                localMediaStream.addTrack(placeholderDemoAudioTrack);
            }
            replaceDemoAudioTrackForAllPeers(placeholderDemoAudioTrack);
        };

        if (localMediaStream.getAudioTracks().includes(currentDemoAudioTrack)) {
            localMediaStream.removeTrack(currentDemoAudioTrack);
        }
        localMediaStream.addTrack(demoAudioTrack);
        replaceDemoAudioTrackForAllPeers(demoAudioTrack);
    }

    setScreenBtnState(true);

    playScreenShareSound(true);
    socket.emit('video state', { sharing: true });
}

function showLocalVideo(stream) {
    let wrap = document.getElementById('local-video-wrap');
    if (!wrap) {
        wrap = document.createElement('div');
        wrap.id = 'local-video-wrap';
        wrap.className = 'video-wrapper fade-in';
        wrap.innerHTML = `
            <span class="video-username" style="color:${getUserColor(currentUser.username)}">${currentUser.username} (Вы)</span>
            <button class="fullscreen-btn" onclick="toggleFullscreen(this)">На весь экран</button>
            <video autoplay muted playsinline></video>
        `;
        remoteVideos.prepend(wrap);
    }
    const videoEl = wrap.querySelector('video');
    videoEl.srcObject = stream;
}

function stopVideoStream() {
    window.__videoMaxKbps = 0;
    window.__videoMaxFps = 0;
    if (window.__demoTx) { try { window.__demoTx.destroy(); } catch (e) {} window.__demoTx = null; }
    // Если демонстрация шла через нативный захват десктопного клиента — останавливаем его.
    if (typeof window.__muteCaptureCleanup === 'function') window.__muteCaptureCleanup();
    if (activeVideoStream) {
        activeVideoStream.getTracks().forEach(t => t.stop());
        activeVideoStream.getVideoTracks().forEach(t => {
            if (localMediaStream.getVideoTracks().includes(t)) {
                localMediaStream.removeTrack(t);
            }
        });
        activeVideoStream.getAudioTracks().forEach(t => {
            if (localMediaStream.getAudioTracks().includes(t)) {
                localMediaStream.removeTrack(t);
            }
        });
    }
    activeVideoStream = null;

    if (!localMediaStream.getVideoTracks().includes(placeholderVideoTrack)) {
        localMediaStream.addTrack(placeholderVideoTrack);
    }
    if (!localMediaStream.getAudioTracks().includes(placeholderDemoAudioTrack)) {
        localMediaStream.addTrack(placeholderDemoAudioTrack);
    }

    replaceVideoTrackForAllPeers(placeholderVideoTrack);
    replaceDemoAudioTrackForAllPeers(placeholderDemoAudioTrack);

    const localWrap = document.getElementById('local-video-wrap');
    if (localWrap) localWrap.remove();

    setScreenBtnState(false);

    playScreenShareSound(false);
    socket.emit('video state', { sharing: false });
}

function replaceVideoTrackForAllPeers(track) {
    for (let peerId in activeCalls) {
        const call = activeCalls[peerId];
        if (call && call.peerConnection) {
            const senders = call.peerConnection.getSenders();
            const videoSender = senders.find(s => s.track && s.track.kind === 'video');
            if (videoSender) {
                videoSender.replaceTrack(track).catch(err => console.warn('[Внимание] Ошибка замены видеотрека:', err));
            }
        }
    }
}

// Как и со звуком демонстрации: аудиотреков в соединении два (микрофон + демо),
// поэтому ищем сендер именно по ССЫЛКЕ на СТАРЫЙ трек микрофона, а не просто
// по kind === 'audio' — иначе можно случайно подменить звук демонстрации.
function replaceMicTrackForAllPeers(newTrack, oldTrack) {
    if (!oldTrack) return;
    for (let peerId in activeCalls) {
        const call = activeCalls[peerId];
        if (call && call.peerConnection) {
            const senders = call.peerConnection.getSenders();
            const micSender = senders.find(s => s.track === oldTrack);
            if (micSender) {
                micSender.replaceTrack(newTrack).catch(err => console.warn('[Внимание] Ошибка замены трека микрофона:', err));
            }
        }
    }
}

// В отличие от видео, аудиотреков в соединении два (микрофон + звук демонстрации),
// поэтому ищем сендер именно по ССЫЛКЕ на текущий трек в "слоте" демо-звука,
// а не просто по kind === 'audio' (иначе рискуем случайно подменить микрофон).
function replaceDemoAudioTrackForAllPeers(newTrack) {
    const previousTrack = currentDemoAudioTrack;
    for (let peerId in activeCalls) {
        const call = activeCalls[peerId];
        if (call && call.peerConnection) {
            const senders = call.peerConnection.getSenders();
            const demoSender = senders.find(s => s.track === previousTrack);
            if (demoSender) {
                demoSender.replaceTrack(newTrack).catch(err => console.warn('[Внимание] Ошибка замены звука демонстрации:', err));
            }
        }
    }
    currentDemoAudioTrack = newTrack;
}

settingsBtn.addEventListener('click', () => {
    profileUsernameInput.value = currentUser.username;
    profileAvatarUrlInput.value = currentUser.avatar;
    profileAvatarPreview.src = currentUser.avatar;
    pendingAvatarFile = null;
    if (profileDisplayNameInput) profileDisplayNameInput.value = currentUser.displayName || '';
    resetPendingBanner();
    renderBannerPreview();
    updatePasswordGroup();
    switchSettingsTab('profile');
    settingsModal.style.display = 'flex';
});

// ---------- Вкладки в окне настроек ----------
// Запрос ограничен контейнером #settings-tabs/#settings-modal, а не всем документом —
// иначе он захватил бы и вкладки окна сервера ("Настройки"/"Участники"), которые
// используют те же CSS-классы для одинакового вида, но переключаются отдельно.
const settingsTabButtons = document.querySelectorAll('#settings-tabs .settings-tab');
const settingsTabPanels = document.querySelectorAll('#settings-modal .settings-tab-panel');
const settingsSectionTitle = document.getElementById('settings-section-title');
function switchSettingsTab(tabName) {
    settingsTabButtons.forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tabName));
    settingsTabPanels.forEach(panel => panel.classList.toggle('active', panel.dataset.tabPanel === tabName));
    // Заголовок справа повторяет название выбранного раздела
    const activeBtn = Array.from(settingsTabButtons).find(btn => btn.dataset.tab === tabName);
    if (settingsSectionTitle && activeBtn) settingsSectionTitle.innerText = activeBtn.innerText.trim();
    if (tabName === 'sound' && typeof renderSoundChannelLists === 'function') renderSoundChannelLists();
    if (tabName === 'mic' && typeof loadOutputDevices === 'function') loadOutputDevices();
    renderSettingsSubtopics(tabName);
}
// Подтемы: под выбранным пунктом появляется список его секций, клик по подтеме прокручивает к секции.
function settingsSectionLabel(sec) {
    const t = sec.querySelector('.settings-section-title');
    return t ? t.textContent.replace(/\s+/g, ' ').trim() : '';
}
function renderSettingsSubtopics(tabName) {
    settingsTabButtons.forEach(btn => {
        let list = btn.nextElementSibling;
        if (!list || !list.classList.contains('settings-subtopics')) {
            list = document.createElement('div');
            list.className = 'settings-subtopics';
            btn.insertAdjacentElement('afterend', list);
        }
        list.textContent = '';
        if (btn.dataset.tab !== tabName) { list.classList.remove('open'); return; }
        const panel = document.querySelector('#settings-modal .settings-tab-panel[data-tab-panel="' + tabName + '"]');
        if (!panel) return;
        panel.querySelectorAll('.settings-section').forEach(sec => {
            if (getComputedStyle(sec).display === 'none') return; // например, пункты только для десктопа в браузере
            const label = settingsSectionLabel(sec);
            if (!label) return;
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'settings-subtopic';
            b.textContent = label;
            b._sec = sec;
            b.addEventListener('click', () => {
                setActiveSubtopic(b);
                subtopicClickLock = Date.now() + 700; // пока идёт плавная прокрутка, подсветку не перебивает scroll-spy
                sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
                sec.classList.remove('flash-section');
                void sec.offsetWidth;
                sec.classList.add('flash-section');
                setTimeout(() => sec.classList.remove('flash-section'), 1000);
            });
            list.appendChild(b);
        });
        list.classList.toggle('open', list.children.length > 0);
    });
    updateActiveSubtopic();
}
// Подсветка текущей подтемы: активной считается секция, которая сейчас у верхнего края окна настроек.
let subtopicClickLock = 0;
function setActiveSubtopic(btn) {
    document.querySelectorAll('#settings-tabs .settings-subtopic').forEach(b => b.classList.toggle('active', b === btn));
}
function updateActiveSubtopic() {
    const body = document.querySelector('#settings-modal .settings-body');
    const items = Array.from(document.querySelectorAll('#settings-tabs .settings-subtopics.open .settings-subtopic'));
    if (!body || !items.length) return;
    let current = items[0];
    const top = body.getBoundingClientRect().top + 40;
    for (const b of items) {
        if (b._sec && b._sec.getBoundingClientRect().top <= top) current = b;
    }
    // докрутили до самого низа — активна последняя секция
    if (body.scrollTop + body.clientHeight >= body.scrollHeight - 4) current = items[items.length - 1];
    setActiveSubtopic(current);
}
(function () {
    const body = document.querySelector('#settings-modal .settings-body');
    if (body) body.addEventListener('scroll', () => {
        if (Date.now() < subtopicClickLock) return;
        updateActiveSubtopic();
    }, { passive: true });
})();
settingsTabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
        if (btn.classList.contains('active')) {
            // повторный клик по открытому пункту сворачивает / разворачивает подтемы
            const list = btn.nextElementSibling;
            if (list && list.classList.contains('settings-subtopics') && list.children.length) list.classList.toggle('open');
        } else {
            switchSettingsTab(btn.dataset.tab);
        }
    });
});

closeSettings.addEventListener('click', () => {
    settingsModal.style.display = 'none';
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && settingsModal.style.display === 'flex') settingsModal.style.display = 'none';
});

window.addEventListener('click', (event) => {
    if (event.target === settingsModal) {
        settingsModal.style.display = 'none';
    }
});

window.toggleFullscreen = function(btn) {
    const wrapper = btn.closest('.video-wrapper');

    if (!document.fullscreenElement) {
        wrapper.requestFullscreen().then(() => {
            refreshDemoAudioGains();
        }).catch(err => uiAlert(err.message));
    } else {
        document.exitFullscreen().then(() => {
            refreshDemoAudioGains();
        });
    }
};

// Подстраховка от повторного 'suspended' у AudioContext (браузер/Electron может
// приостановить его снова, например при сворачивании окна) — на любой клик
// пробуем разбудить, иначе Voice Gate и индикатор уровня молча перестанут
// реагировать на звук без какой-либо видимой ошибки.
document.addEventListener('click', () => {
    if (audioContext && audioContext.state === 'suspended') {
        audioContext.resume().catch(() => {});
    }
});

// Пока вкладка/окно свёрнуты, гейт (см. check() в processAudioLevel) сам
// периодически пытается разбудить AudioContext через setInterval. Но как
// только пользователь возвращается в приложение — будим контекст сразу же,
// не дожидаясь ближайшего тика, чтобы микрофон включался без задержки.
// GIF-анимации во всём интерфейсе Mute: при неактивном/скрытом окне GIF заменяются статичным первым кадром.
// Это касается сообщений, аватарок и GIF-иконок каналов/серверов. Размеры не меняются.
const GIF_PAUSE_PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
let gifsPaused = false;
function isGifUrl(src) { return typeof src === 'string' && /\.gif(?:[?#]|$)/i.test(src); }
// Первый кадр GIF (статичная картинка) для неактивного окна. Считается один раз на ссылку и запоминается.
// Если сервер картинки не разрешает чтение пикселей (CORS), остаётся пустая заглушка, как раньше.
const gifFrameCache = new Map(); // ссылка -> Promise<blob-ссылка | null>
function gifFirstFrame(src) {
    if (gifFrameCache.has(src)) return gifFrameCache.get(src);
    const p = new Promise((resolve) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => {
            try {
                const k = Math.min(1, 512 / Math.max(im.naturalWidth, im.naturalHeight, 1));
                const c = document.createElement('canvas');
                c.width = Math.max(1, Math.round(im.naturalWidth * k));
                c.height = Math.max(1, Math.round(im.naturalHeight * k));
                c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
                c.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : null), 'image/png');
            } catch (e) { resolve(null); }
        };
        im.onerror = () => resolve(null);
        im.src = src;
    });
    gifFrameCache.set(src, p);
    if (gifFrameCache.size > 300) { // не копим бесконечно: выкидываем самую старую
        const oldest = gifFrameCache.keys().next().value;
        gifFrameCache.get(oldest).then((u) => { if (u) URL.revokeObjectURL(u); });
        gifFrameCache.delete(oldest);
    }
    return p;
}
function pauseGifElement(img) {
    if (!(img instanceof HTMLImageElement) || img.dataset.gifSrc) return;
    const src = img.getAttribute('src');
    if (!src || src === GIF_PAUSE_PLACEHOLDER || !isGifUrl(src)) return;
    img.dataset.gifSrc = src; img.src = GIF_PAUSE_PLACEHOLDER;
    gifFirstFrame(src).then((frame) => { if (frame && img.dataset.gifSrc === src) img.src = frame; });
}
function resumeGifElement(img) { const src = img.dataset.gifSrc; if (!src) return; img.src = src; delete img.dataset.gifSrc; }
function pauseBackgroundGifElement(el) {
    if (!(el instanceof HTMLElement) || el.dataset.gifBgSrc) return;
    const bg = el.style.backgroundImage || '';
    const match = bg.match(/^url\([\"']?(.*?)[\"']?\)$/i);
    if (!match || !isGifUrl(match[1])) return;
    const src = match[1];
    el.dataset.gifBgSrc = src; el.style.backgroundImage = `url(\"${GIF_PAUSE_PLACEHOLDER}\")`;
    gifFirstFrame(src).then((frame) => { if (frame && el.dataset.gifBgSrc === src) el.style.backgroundImage = `url(\"${frame}\")`; });
}
function resumeBackgroundGifElement(el) {
    const src = el.dataset.gifBgSrc; if (!src) return;
    el.style.backgroundImage = `url(\"${src.replace(/\"/g, '\\\"')}\")`; delete el.dataset.gifBgSrc;
}
function pauseAllGifs() {
    // Игра открыта в iframe: фокус уходит в неё, но окно Mute видно — GIF-аватарки должны продолжать крутиться
    if (!document.hidden && document.body && document.body.classList.contains('game-open')) return;
    if (gifsPaused) return; gifsPaused = true;
    document.querySelectorAll('img').forEach(pauseGifElement);
    document.querySelectorAll('[style*=\"background-image\"]').forEach(pauseBackgroundGifElement);
}
function resumeAllGifs() {
    resumeDemoRx();
    if (!gifsPaused) return; gifsPaused = false;
    document.querySelectorAll('img[data-gif-src]').forEach(resumeGifElement);
    document.querySelectorAll('[data-gif-bg-src]').forEach(resumeBackgroundGifElement);
}
function syncGifActivity() { if (document.hidden || !document.hasFocus()) pauseAllGifs(); else resumeAllGifs(); }
const gifPauseObserver = new MutationObserver((mutations) => {
    if (!gifsPaused) return;
    for (const mutation of mutations) for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches('img')) pauseGifElement(node);
        node.querySelectorAll?.('img').forEach(pauseGifElement);
        if (node instanceof HTMLElement) pauseBackgroundGifElement(node);
        node.querySelectorAll?.('[style*=\"background-image\"]').forEach(pauseBackgroundGifElement);
    }
});
gifPauseObserver.observe(document.documentElement, { childList: true, subtree: true });
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && audioContext && audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    if (!document.hidden) resyncRoomUsers(); syncGifActivity();
});
window.addEventListener('blur', () => setTimeout(() => { if (!document.hasFocus()) pauseAllGifs(); }, 60));
window.addEventListener('focus', () => { resumeAllGifs(); resyncRoomUsers(); });
window.addEventListener('online', resyncRoomUsers);

// ---------- Актуальность списка участников, когда вкладка неактивна ----------
// Основной механизм — push с сервера (см. broadcastRoomUsers): события приходят по
// WebSocket и обрабатываются даже в фоне, никакого опроса по таймеру (он в фоне
// всё равно троттлится браузером и только грузил бы CPU/сеть).
// Страховка от пропущенных событий (вкладку могли «заморозить», сокет — переподключиться):
// при возврате в окно один раз запрашиваем свежий снимок. Это один маленький запрос.
let lastRoomUsersResync = 0;
function resyncRoomUsers() {
    if (!socket.connected) return;
    const now = Date.now();
    if (now - lastRoomUsersResync < 1000) return; // focus + visibilitychange приходят вместе
    lastRoomUsersResync = now;
    if (selectedRoom) socket.emit('get room users', selectedRoom);
    if (currentUser.room && currentUser.room !== selectedRoom) socket.emit('get room users', currentUser.room);
}

// Просим браузер не замораживать вкладку в фоне (Chrome/Edge замораживают скрытые вкладки
// после ~5 минут без звука — и тогда сокет перестаёт обрабатывать события). Web Lock
// ничего не считает и не потребляет CPU — это просто флаг «страница занята».
try {
    if (navigator.locks && navigator.locks.request) {
        navigator.locks.request('mute-keep-alive', () => new Promise(() => {})).catch(() => {});
    }
} catch (e) {}

document.addEventListener('fullscreenchange', () => {
    refreshDemoAudioGains();
    // На полном экране кнопка должна предлагать выйти, а не открыть ещё раз.
    document.querySelectorAll('.fullscreen-btn').forEach((b) => {
        const w = b.closest('.video-wrapper');
        b.textContent = (w && w === document.fullscreenElement) ? 'Свернуть' : 'На весь экран';
    });
});

// Сообщает остальным участникам комнаты раздельный статус: выключен ли у нас
// микрофон (мьют) и выключены ли у нас наушники (дефен) — это два разных значка.
function broadcastMuteState() {
    if (currentUser.room) {
        socket.emit('mute state', { micMuted: isMuted, deafened: isDeafened });
    }
    if (myPeerId && (currentUser.room || connectedUsers[myPeerId])) {
        if (!connectedUsers[myPeerId]) {
            connectedUsers[myPeerId] = { username: currentUser.username, avatar: currentUser.avatar };
        }
        connectedUsers[myPeerId].micMuted = isMuted;
        connectedUsers[myPeerId].deafened = isDeafened;
        setUserStatusBadges(myPeerId, isMuted, isDeafened);
    }
}

muteBtn.addEventListener('click', () => {
    if (isDeafened) return;
    if (micAccessRevoked && isMuted) {
        showToast('Модератор отключил вам микрофон — включить его нельзя.', 4000);
        return;
    }
    isMuted = !isMuted;
    applyGateToMicTrack();
    muteBtn.classList.toggle('active', isMuted);
    playMuteSound(isMuted);
    broadcastMuteState();
});

deafenBtn.addEventListener('click', () => {
    isDeafened = !isDeafened;
    applyGateToMicTrack();

    refreshDemoAudioGains();

    // Голос собеседников тоже идёт через gain-узлы (см. setupRemoteAudioAnalyzer) — при
    // дефене обнуляем их, при отмене дефена возвращаем именно ту громкость, которую
    // пользователь выставил каждому индивидуально, а не единую 100%.
    Object.keys(remoteVoiceGainNodes).forEach(peerId => {
        const username = (connectedUsers[peerId] && connectedUsers[peerId].username) || '';
        remoteVoiceGainNodes[peerId].gain.value = remoteGainValue(username);
    });

    deafenBtn.classList.toggle('active', isDeafened);
    
    muteBtn.classList.toggle('active', isDeafened || isMuted);
    muteBtn.disabled = isDeafened;
    playDeafenSound(isDeafened);
    broadcastMuteState();
});

// Модератор забрал / вернул нам доступ к микрофону (или сервер сообщает текущее состояние при входе в канал).
socket.on('mic access changed', ({ allowed, initial } = {}) => {
    const wasRevoked = micAccessRevoked;
    micAccessRevoked = !allowed;
    if (micAccessRevoked) {
        isMuted = true;
        muteBtn.classList.add('active');
        applyGateToMicTrack();
        broadcastMuteState();
        if (!wasRevoked) {
            playMuteSound();
            showToast('Модератор отключил вам микрофон.', 5000);
        }
    } else if (wasRevoked && !initial) {
        showToast('Вам вернули доступ к микрофону — можете включить его.', 5000);
    }
    if (myPeerId && connectedUsers[myPeerId]) {
        connectedUsers[myPeerId].micRevoked = micAccessRevoked;
        updateVoiceUsersList();
    }
});

// ---------- Язык интерфейса (подготовка под будущие переводы) ----------
// Сейчас переводов нет: выбор просто сохраняется, а интерфейс остаётся на русском.
// Чтобы добавить язык — заполнить словарь I18N и помечать элементы атрибутом data-i18n="ключ"
// (applyI18n подставит перевод, а если ключа нет — оставит исходный русский текст).
const LANGUAGE_KEY = 'mute_ui_language';
const SUPPORTED_LANGUAGES = ['ru', 'en'];
const I18N = { ru: {}, en: {} };
let uiLanguage = 'ru';
try {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    if (SUPPORTED_LANGUAGES.includes(saved)) uiLanguage = saved;
} catch (e) { /* ignore */ }

function t(key, fallback) {
    const dict = I18N[uiLanguage] || {};
    return dict[key] !== undefined ? dict[key] : (fallback !== undefined ? fallback : key);
}

function applyI18n() {
    document.documentElement.lang = uiLanguage;
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const dict = I18N[uiLanguage] || {};
        const key = el.dataset.i18n;
        if (dict[key] !== undefined) el.textContent = dict[key];
    });
}

(function initLanguageSetting() {
    applyI18n();
    const select = document.getElementById('ui-language-select');
    if (!select) return;
    select.value = uiLanguage;
    select.addEventListener('change', () => {
        uiLanguage = SUPPORTED_LANGUAGES.includes(select.value) ? select.value : 'ru';
        try { localStorage.setItem(LANGUAGE_KEY, uiLanguage); } catch (e) { /* ignore */ }
        applyI18n();
    });
})();

// ---------- Спец. возможности: горячие клавиши ----------
// Комбинации хранятся на устройстве. В приложении (Tauri) они регистрируются глобально —
// работают и при свёрнутом окне; в браузере — только пока вкладка в фокусе.
const KEYBINDS_KEY = 'mute_keybinds_v1';
const KEYBIND_ACTIONS = [
    { id: 'mute', label: 'Включить / выключить микрофон' },
    { id: 'deafen', label: 'Включить / выключить наушники' },
    { id: 'leave', label: 'Покинуть звонок' },
    { id: 'playpause', label: 'Плеер: старт / пауза' },
    { id: 'prevtrack', label: 'Плеер: предыдущий трек' },
    { id: 'nexttrack', label: 'Плеер: следующий трек' },
    { id: 'voicechanger', label: 'Изменение голоса' },
    { id: 'overlayedit', label: 'Оверлей: режим настройки' },
    { id: 'ptt', label: 'Рация: удерживайте, чтобы говорить' },
    { id: 'spstop', label: 'Саундпад: остановить все звуки' }
];
let keybinds = { mute: '', deafen: '', leave: '', playpause: '', prevtrack: '', nexttrack: '', voicechanger: '', overlayedit: '', ptt: '', spstop: '', global: true };
try {
    const raw = localStorage.getItem(KEYBINDS_KEY);
    if (raw) keybinds = { ...keybinds, ...JSON.parse(raw) };
} catch (e) { /* ignore */ }
const keybindGlobalOk = {};   // какие действия реально зарегистрированы глобально
let keybindRecording = null;  // id действия, для которого сейчас ждём комбинацию

function saveKeybinds() {
    try { localStorage.setItem(KEYBINDS_KEY, JSON.stringify(keybinds)); } catch (e) { /* ignore */ }
    updatePttKeyHint();
}

function updatePttKeyHint() {
    const el = document.getElementById('ptt-key-hint');
    if (!el) return;
    el.textContent = keybinds.ptt ? ` Сейчас: ${prettyCombo(keybinds.ptt)}.` : ' Клавиша пока не назначена.';
}

function runKeybindAction(id) {
    if (typeof id === 'string' && id.startsWith('sp:')) { spPlayToggle(id.slice(3)); return; }
    if (id === 'spstop') { spStopAll(); return; }
    if (id === 'mute') { if (!muteBtn.disabled) muteBtn.click(); }
    else if (id === 'deafen') deafenBtn.click();
    else if (id === 'leave') { if (currentUser.room) leaveVoiceChannel(); }
    else if (id === 'playpause') togglePlaylistPlayPause();
    else if (id === 'prevtrack') playlistPrevTrack();
    else if (id === 'nexttrack') playlistNextTrack();
    else if (id === 'ptt') pttSet(true);
    else if (id === 'overlayedit') { if (typeof window.muteOverlayToggleEdit === 'function') window.muteOverlayToggleEdit(); }
    else if (id === 'voicechanger') {
        const check = document.getElementById('voice-changer-check');
        if (check && !check.disabled) {
            check.checked = !check.checked;
            check.dispatchEvent(new Event('change'));
        }
    }
}

function keyEventToCombo(e) {
    // У синтетических keydown (например, когда Chrome подставляет значение автозаполнения
    // в поле ввода) поля e.code нет вообще — раньше это ронуло .replace() ниже.
    if (!e || typeof e.code !== 'string' || !e.code) return null;
    if (/^(Control|Shift|Alt|Meta)(Left|Right)$/.test(e.code)) return null; // только модификатор
    const mods = [];
    if (e.ctrlKey) mods.push('Control');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Super');
    const key = e.code.replace(/^Key/, '').replace(/^Digit/, '');
    return [...mods, key].join('+');
}

function prettyCombo(combo) {
    return combo.replace('Control', 'Ctrl').replace('Super', 'Win').replace(/\+Arrow/, '+');
}

function showKeybindError(text) {
    const el = document.getElementById('keybind-error');
    if (!el) return;
    el.textContent = text || '';
    el.style.display = text ? 'block' : 'none';
}

function renderKeybindList() {
    const list = document.getElementById('keybind-list');
    if (!list) return;
    list.innerHTML = '';
    KEYBIND_ACTIONS.filter(a => !a.hidden).forEach(a => {
        const row = document.createElement('div');
        row.className = 'keybind-row';
        const label = document.createElement('span');
        label.className = 'keybind-label';
        label.textContent = a.label;

        const controls = document.createElement('div');
        controls.className = 'keybind-controls';
        const btn = document.createElement('button');
        btn.type = 'button';
        const combo = keybinds[a.id];
        const recording = keybindRecording === a.id;
        btn.className = 'keybind-btn' + (combo ? '' : ' empty') + (recording ? ' recording' : '');
        btn.textContent = recording ? 'Нажмите комбинацию…' : (combo ? prettyCombo(combo) : 'Не задано');
        btn.addEventListener('click', () => startKeybindRecording(a.id));
        controls.appendChild(btn);

        if (combo && !recording) {
            const clear = document.createElement('button');
            clear.type = 'button';
            clear.className = 'keybind-clear';
            clear.title = 'Убрать';
            clear.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
            clear.addEventListener('click', () => {
                keybinds[a.id] = '';
                saveKeybinds();
                showKeybindError('');
                renderKeybindList();
                syncGlobalShortcuts();
            });
            controls.appendChild(clear);
        }
        row.appendChild(label);
        row.appendChild(controls);
        list.appendChild(row);
    });
}

function stopKeybindRecording() {
    keybindRecording = null;
    renderKeybindList();
    if (typeof renderSoundpad === 'function') renderSoundpad();
    syncGlobalShortcuts();
}

async function startKeybindRecording(id) {
    showKeybindError('');
    keybindRecording = id;
    renderKeybindList();
    if (typeof renderSoundpad === 'function') renderSoundpad();
    // Пока ждём комбинацию, снимаем глобальные привязки — чтобы нажатие не сработало как действие.
    const gs = window.__TAURI__ && window.__TAURI__.globalShortcut;
    if (gs) { try { await gs.unregisterAll(); } catch (e) { /* ignore */ } }
    KEYBIND_ACTIONS.forEach(a => { keybindGlobalOk[a.id] = false; });
}

// capture-фаза: перехватываем нажатие раньше остальных обработчиков (в т.ч. Esc, закрывающего настройки)
document.addEventListener('keydown', (e) => {
    if (!keybindRecording) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === 'Escape') { stopKeybindRecording(); return; }
    const combo = keyEventToCombo(e);
    if (!combo) return; // пока зажат только Ctrl/Shift/Alt — ждём основную клавишу

    // Без Ctrl/Alt/Win допускаем только клавиши, которые ничего не печатают (F1–F24, Insert, Home и т.п.),
    // иначе обычная буква перестала бы вводиться в чате.
    const hasMainMod = e.ctrlKey || e.altKey || e.metaKey;
    const nonPrinting = /^(F\d{1,2}|Insert|Home|End|PageUp|PageDown|Pause|ScrollLock|PrintScreen|Numpad\w+)$/.test(e.code);
    if (!hasMainMod && !nonPrinting) {
        showKeybindError('Добавьте Ctrl или Alt (или выберите F-клавишу), иначе клавиша перестанет печататься.');
        return;
    }

    KEYBIND_ACTIONS.forEach(a => { if (keybinds[a.id] === combo) keybinds[a.id] = ''; }); // без дублей
    keybinds[keybindRecording] = combo;
    saveKeybinds();
    showKeybindError('');
    stopKeybindRecording();
}, true);

// Обычный (в пределах окна) обработчик — для браузера и как запасной вариант.
document.addEventListener('keydown', (e) => {
    if (keybindRecording || e.repeat) return;
    const combo = keyEventToCombo(e);
    if (!combo) return;
    const action = KEYBIND_ACTIONS.find(a => keybinds[a.id] && keybinds[a.id] === combo && !keybindGlobalOk[a.id]);
    if (!action) return;
    e.preventDefault();
    runKeybindAction(action.id);
});

// Отпускание клавиши рации в обычном (оконном) режиме — в браузере и когда глобальная
// привязка не сработала.
document.addEventListener('keyup', (e) => {
    const combo = keybinds.ptt;
    if (!combo || keybindGlobalOk.ptt || typeof e.code !== 'string') return;
    const main = combo.split('+').pop();
    const code = e.code.replace(/^Key/, '').replace(/^Digit/, '');
    const isMod = /^(Control|Shift|Alt|Meta)(Left|Right)$/.test(e.code);
    if (code === main || (isMod && combo.includes('+'))) pttSet(false);
});
window.addEventListener('blur', () => { if (!keybindGlobalOk.ptt) pttSet(false); });

// Глобальные комбинации (только в приложении Tauri, плагин global-shortcut).
async function syncGlobalShortcuts() {
    const gs = window.__TAURI__ && window.__TAURI__.globalShortcut;
    KEYBIND_ACTIONS.forEach(a => { keybindGlobalOk[a.id] = false; });
    if (!gs) return;
    try { await gs.unregisterAll(); } catch (e) { /* ignore */ }
    if (!keybinds.global || keybindRecording) return;
    const failed = [];
    for (const a of KEYBIND_ACTIONS) {
        const combo = keybinds[a.id];
        if (!combo) continue;
        try {
            await gs.register(combo, (ev) => {
                if (a.id === 'ptt') {
                    // Рации нужны и нажатие, и отпускание клавиши.
                    if (!ev || ev.state === 'Pressed') pttSet(true);
                    else if (ev.state === 'Released') pttSet(false);
                    return;
                }
                if (!ev || ev.state === 'Pressed') runKeybindAction(a.id);
            });
            keybindGlobalOk[a.id] = true;
        } catch (e) {
            console.warn('[Горячие клавиши] Не удалось зарегистрировать', combo, e);
            failed.push(prettyCombo(combo));
        }
    }
    showKeybindError(failed.length ? `Не удалось занять глобально: ${failed.join(', ')}. Работает только при открытом окне.` : '');
}

(function initKeybindsUI() {
    renderKeybindList();
    const isTauri = !!(window.__TAURI__ && window.__TAURI__.globalShortcut);
    const group = document.getElementById('keybind-global-group');
    const check = document.getElementById('keybind-global-check');
    const hint = document.getElementById('keybind-hint');
    if (isTauri && group && check) {
        group.style.display = 'block';
        check.checked = !!keybinds.global;
        check.addEventListener('change', () => {
            keybinds.global = check.checked;
            saveKeybinds();
            syncGlobalShortcuts();
        });
    } else if (hint) {
        hint.textContent += ' В браузере комбинации работают, пока вкладка открыта и в фокусе.';
    }
    syncGlobalShortcuts();
})();

async function loadMicrophones() {
    try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const mics = devices.filter(d => d.kind === 'audioinput');
        micSelect.innerHTML = '';
        mics.forEach((mic, i) => {
            const opt = document.createElement('option');
            opt.value = mic.deviceId;
            opt.innerText = mic.label || `Микрофон ${i + 1}`;
            micSelect.appendChild(opt);
        });

        // Если поток уже захвачен (initMediaStream вызывается раньше загрузки
        // списка, чтобы сначала получить разрешение на микрофон), отражаем в
        // селекте реально используемое устройство, а не первое в списке.
        const activeTrack = rawAudioStream && rawAudioStream.getAudioTracks()[0];
        const activeDeviceId = activeTrack && activeTrack.getSettings().deviceId;
        if (activeDeviceId && mics.some(m => m.deviceId === activeDeviceId)) {
            micSelect.value = activeDeviceId;
        }
    } catch (e) { console.error(e); }
}

micSelect.addEventListener('change', (e) => initMediaStream(e.target.value));

// ---------- Самовосстановление микрофона ----------
// Раньше, если микрофонный трек обрывался или метр уровня «замирал» (сон/пробуждение, смена
// устройства, приостановленный AudioContext), гейт оставался закрытым и человека не было слышно,
// хотя он говорит и индикатор «в сети» горит. Теперь раз в 2 секунды проверяем:
//  1) AudioContext запущен (иначе будим);
//  2) микрофонный трек жив (иначе пересобираем микрофон);
//  3) метр уровня присылает данные (иначе открываем гейт, чтобы голос шёл, и пересобираем).
let micRecovering = false;
let micLastRecoverAt = 0;
function scheduleMicRecover(reason) {
    if (micRecovering || !appMicAllowed() || micAccessRevoked) return;
    if (Date.now() - micLastRecoverAt < 5000) return;
    micRecovering = true;
    micLastRecoverAt = Date.now();
    console.warn('[Микрофон] Восстановление:', reason);
    setTimeout(async () => {
        try {
            const sel = micSelect && micSelect.value ? micSelect.value : null;
            await initMediaStream(sel, true);
            const t = rawAudioStream && rawAudioStream.getAudioTracks()[0];
            if (!t || t.readyState === 'ended') await initMediaStream(null, true); // выбранного устройства уже нет — берём по умолчанию
        } catch (e) {
            console.warn('[Микрофон] Не удалось восстановить:', e);
        } finally {
            micLastLevelAt = Date.now();
            micRecovering = false;
            applyGateToMicTrack();
        }
    }, 300);
}
function micWatchdogTick() {
    if (!rawAudioStream || !appMicAllowed() || micAccessRevoked) return;
    if (audioContext && audioContext.state !== 'running' && audioContext.state !== 'closed') {
        audioContext.resume().catch(() => {});
    }
    const t = rawAudioStream.getAudioTracks()[0];
    if (!t || t.readyState === 'ended') { scheduleMicRecover('микрофонный трек не активен'); return; }
    // В свёрнутом окне отчёты метра могут приходить реже — по ним не судим (проверим при возврате в окно)
    if (!document.hidden && audioContext && audioContext.state === 'running' && Date.now() - micLastLevelAt > 2500) {
        // метр молчит — не оставляем гейт закрытым наглухо
        if (!gateOpen) { gateOpen = true; applyGateToMicTrack(); }
        scheduleMicRecover('метр уровня не присылает данные');
    }
}
setInterval(micWatchdogTick, 2000);
window.addEventListener('focus', micWatchdogTick);
document.addEventListener('visibilitychange', () => { if (!document.hidden) micWatchdogTick(); });
window.addEventListener('online', micWatchdogTick);


// Список устройств может измениться уже после старта (подключили гарнитуру,
// отключили USB-микрофон и т.п.) — обновляем список, не трогая текущий поток.
navigator.mediaDevices.addEventListener('devicechange', () => {
    loadMicrophones().catch(() => {});
});
noiseCheck.addEventListener('change', () => {
    saveAudioSettings({ noiseSuppression: noiseCheck.checked });
    initMediaStream(micSelect.value);
});

// "Слышать себя": просто крутим громкость постоянного gain-узла — не нужно
// пересоздавать поток или трогать анализатор/индикатор уровня.
micMonitorCheck.addEventListener('change', () => {
    micMonitorEnabled = micMonitorCheck.checked;
    applyGateToMicTrack();
    if (micMonitorEnabled && audioContext && audioContext.state === 'suspended') {
        audioContext.resume().catch(() => {});
    }
});
echoCheck.addEventListener('change', () => {
    saveAudioSettings({ echoCancellation: echoCheck.checked });
    initMediaStream(micSelect.value);
});
agcCheck.addEventListener('change', () => {
    saveAudioSettings({ agc: agcCheck.checked });
    initMediaStream(micSelect.value);
});

// Громкость своего микрофона — просто крутим gain уже существующего узла,
// без пересборки графа и без обрыва звонков.
if (micVolumeSlider) {
    micVolumeSlider.addEventListener('input', (e) => {
        const percent = parseInt(e.target.value, 10);
        micVolume = percent / 100;
        if (micVolumeValueDisplay) micVolumeValueDisplay.innerText = `${percent}%`;
        if (micGainNode) micGainNode.gain.value = micVolume;
        saveAudioSettings({ micVolume });
    });
}

// Настройка «Рация (push-to-talk)» на вкладке микрофона.
(function initPttSetting() {
    const check = document.getElementById('ptt-enabled-check');
    updatePttKeyHint();
    if (!check) return;
    check.checked = pttEnabled;
    check.addEventListener('change', () => {
        pttEnabled = check.checked;
        sendGateInfo();
        pttHeld = false;
        if (pttReleaseTimer) { clearTimeout(pttReleaseTimer); pttReleaseTimer = null; }
        if (pttEnabled && gateCloseTimer) { clearTimeout(gateCloseTimer); gateCloseTimer = null; }
        saveAudioSettings({ pttEnabled });
        updateGateControlsDisabled();
        applyGateToMicTrack();
    });
})();

// Переключатели «Лёгкий интерфейс» и «Качество связи» в кастомизации.
(function initLightUiAndNetQuality() {
    const lightCheck = document.getElementById('light-ui-check');
    if (lightCheck) {
        lightCheck.checked = lightUiEnabled;
        lightCheck.addEventListener('change', () => {
            lightUiEnabled = lightCheck.checked;
            try { localStorage.setItem(LIGHT_UI_KEY, lightUiEnabled ? '1' : '0'); } catch (e) { /* ignore */ }
            document.documentElement.classList.toggle('light-ui', lightUiEnabled);
        });
    }
    const nqCheck = document.getElementById('net-quality-check');
    if (nqCheck) {
        nqCheck.checked = showNetQuality;
        nqCheck.addEventListener('change', () => {
            showNetQuality = nqCheck.checked;
            try { localStorage.setItem(NET_QUALITY_KEY, showNetQuality ? '1' : '0'); } catch (e) { /* ignore */ }
            document.documentElement.classList.toggle('no-net-quality', !showNetQuality);
            if (showNetQuality) pollNetQuality();
        });
    }
})();

// Изменение голоса («Девчачий голос»): включение и высота. Работает на лету, без
// пересборки микрофона и без обрыва звонка.
(function initVoiceChangerControls() {
    const check = document.getElementById('voice-changer-check');
    const slider = document.getElementById('voice-changer-pitch-slider');
    const valueEl = document.getElementById('voice-changer-pitch-value');
    const group = document.getElementById('voice-changer-pitch-group');
    const hint = document.getElementById('voice-changer-hint');
    if (!check || !slider) return;

    const supported = typeof AudioWorkletNode !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
    slider.min = VOICE_CHANGER_MIN_SEMITONES;
    slider.max = VOICE_CHANGER_MAX_SEMITONES;
    slider.value = voiceChangerSemitones;
    check.checked = voiceChangerEnabled && supported;
    const refresh = () => {
        if (valueEl) valueEl.innerText = voiceChangerSemitones > 0 ? `+${voiceChangerSemitones}` : `${voiceChangerSemitones}`;
        if (group) group.classList.toggle('control-group-disabled', !check.checked);
        slider.disabled = !check.checked;
    };
    refresh();

    if (!supported) {
        check.disabled = true;
        if (hint) hint.innerText = 'Изменение голоса не поддерживается в этом браузере (нужен AudioWorklet и HTTPS).';
        return;
    }

    check.addEventListener('change', () => {
        voiceChangerEnabled = check.checked;
        saveAudioSettings({ voiceChangerEnabled });
        refresh();
        if (audioContext && audioContext.state === 'suspended') audioContext.resume().catch(() => {});
        applyVoiceChanger();
    });
    slider.addEventListener('input', () => {
        voiceChangerSemitones = parseInt(slider.value, 10);
        saveAudioSettings({ voiceChangerSemitones });
        refresh();
        if (voiceChain && voiceChain.node) {
            voiceChain.node.parameters.get('ratio').value = semitonesToRatio(voiceChangerSemitones);
        }
    });
})();


thresholdSlider.addEventListener('input', (e) => {
    gateThreshold = parseInt(e.target.value, 10);
        sendGateInfo();
    thresholdValueDisplay.innerText = `${gateThreshold} дБ`;
    let posPercent = ((gateThreshold + 70) / 60) * 100;
    thresholdIndicator.style.left = `${posPercent}%`;
    saveAudioSettings({ gateThreshold });
});

if (gateHangoverSlider) {
    gateHangoverSlider.addEventListener('input', (e) => {
        gateHangoverMs = parseInt(e.target.value, 10);
        if (gateHangoverValueDisplay) gateHangoverValueDisplay.innerText = `${gateHangoverMs} мс`;
        saveAudioSettings({ gateHangoverMs });
    });
}

gateEnabledCheck.addEventListener('change', (e) => {
    gateEnabled = e.target.checked;
        sendGateInfo();
    if (!gateEnabled) {
        // Гейт выключен — считаем канал всегда "открытым" по громкости,
        // передача теперь зависит только от ручного мьюта/дефена.
        if (gateCloseTimer) {
            clearTimeout(gateCloseTimer);
            gateCloseTimer = null;
        }
        gateOpen = true;
    }
    updateGateControlsDisabled();
    applyGateToMicTrack();
    saveAudioSettings({ gateEnabled });
});

// ---------- Уникальный цвет ника ----------
// Стабильный хэш из имени -> HSL-цвет. У одного и того же ника всегда один и тот же
// цвет (на всех устройствах и после перезахода), у разных ников — заметно разные цвета.
function hashStringToInt(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash << 5) - hash + str.charCodeAt(i);
        hash |= 0;
    }
    return Math.abs(hash);
}

function getUserColor(name) {
    const safeName = name || 'Участник';
    const hash = hashStringToInt(safeName);
    const hue = hash % 360;
    // Насыщенность/светлота подобраны так, чтобы цвет было хорошо видно на тёмном фоне
    return `hsl(${hue}, 70%, 65%)`;
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// Разделитель даты вставляется перед первым сообщением нового дня. lastMessageDateKey
// хранит дату последнего отрисованного сообщения — сбрасывается при полной
// перезагрузке истории (иначе после переоткрытия чата разделители перестанут
// появляться повторно для тех же дат).
let lastMessageDateKey = null;
const MONTHS_RU_GENITIVE = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

// Сколько сообщений держим в DOM одновременно. Без этого лимита долгая
// активная сессия чата (особенно с картинками — каждая держит в памяти
// раскодированный битмап) постепенно раздувает потребление ОЗУ, пока вкладку
// не приходится перезагружать. В базе (Neon Postgres) история не трогается —
// это чисто ограничение того, что отрисовано на экране прямо сейчас.
const MAX_RENDERED_MESSAGES = 200;
function trimRenderedMessages() {
    // Считаем только сами сообщения, разделители дат в лимит не входят.
    while (messagesDiv.querySelectorAll('.chat-message').length > MAX_RENDERED_MESSAGES) {
        const first = messagesDiv.firstElementChild;
        if (!first) break;
        first.remove();
    }
    // Разделитель даты, оставшийся без единого сообщения под собой (например,
    // после того как все сообщения этого дня выше были обрезаны), больше не нужен.
    while (messagesDiv.firstElementChild && messagesDiv.firstElementChild.classList.contains('chat-date-separator')) {
        messagesDiv.firstElementChild.remove();
    }
}

function formatMessageTime(date) {
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

function formatDateSeparator(date) {
    const now = new Date();
    const day = date.getDate();
    const month = MONTHS_RU_GENITIVE[date.getMonth()];
    // Год добавляем только если сообщение не из текущего года — чтобы не загромождать
    // разделитель лишними цифрами для обычной, самой частой ситуации.
    return date.getFullYear() === now.getFullYear() ? `${day} ${month}` : `${day} ${month} ${date.getFullYear()}`;
}

function dateKeyOf(date) {
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function maybeInsertDateSeparator(date) {
    const key = dateKeyOf(date);
    if (key === lastMessageDateKey) return;
    lastMessageDateKey = key;
    const sep = document.createElement('div');
    sep.className = 'chat-date-separator';
    sep.textContent = formatDateSeparator(date);
    messagesDiv.appendChild(sep);
}

// Экранирование спецсимволов регулярных выражений в нике (ники не ограничены
// по составу символов на сервере, так что подстраховываемся).
function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Находит вхождения "@ник" в тексте сообщения, где ник — реальный участник
// сервера из переданного списка. Возвращает массив {index, length, username}
// с позициями в ИСХОДНОМ (неэкранированном) тексте.
function findMentionMatches(text, members) {
    if (!text || !members || !members.length) return [];
    const names = [...new Set(members.map(m => m && m.username).filter(Boolean))]
        .sort((a, b) => b.length - a.length) // сначала длинные ники — иначе короткий "hu" мог бы "съесть" часть "huie"
        .map(escapeRegExp);
    if (!names.length) return [];

    // Перед "@" (или перед "wh@") не должно быть буквы/цифры/другого "@" (чтобы не путать с email),
    // а после ника не должно идти продолжение слова (иначе "@huie" не должен
    // матчиться как "@hu" из-за более раннего варианта в списке).
    // Необязательный префикс "wh" — шёпот: wh@ник.
    const pattern = new RegExp(`(^|[^\\wа-яА-ЯёЁ@])(wh)?@(${names.join('|')})(?![\\wа-яА-ЯёЁ])`, 'giu');
    const matches = [];
    let m;
    while ((m = pattern.exec(text))) {
        const whisper = !!m[2];
        matches.push({
            index: m.index + m[1].length,
            length: (whisper ? 2 : 0) + 1 + m[3].length,
            username: m[3],
            whisper
        });
        if (m.index === pattern.lastIndex) pattern.lastIndex++; // защита от зацикливания на пустом совпадении
    }
    return matches;
}

// "f@" — отметить всех участников сервера. Ищется отдельно от ников, поэтому работает
// и когда список участников ещё не загружен.
function findEveryoneMatches(text) {
    if (!text) return [];
    const pattern = /(^|[^\wа-яА-ЯёЁ@])f@(?![\wа-яА-ЯёЁ@])/giu;
    const out = [];
    let m;
    while ((m = pattern.exec(text))) {
        out.push({ index: m.index + m[1].length, length: 2, everyone: true });
    }
    return out;
}

// Собирает HTML текста сообщения с подсвеченными @упоминаниями. Текст всё
// равно полностью экранируется — подсветка добавляется поверх escapeHtml.
// Экранирует текст и превращает http(s)-ссылки в кликабельные. Принимаются только
// http/https; всё остальное (в том числе javascript:) остаётся обычным текстом.
function linkifyText(text) {
    const re = /https?:\/\/[^\s<>"']+/gi;
    let html = '', last = 0, m;
    while ((m = re.exec(text)) !== null) {
        let url = m[0];
        // хвостовая пунктуация и лишние закрывающие скобки не входят в ссылку
        let trail = '';
        while (/[.,!?;:)\]}»…]$/.test(url)) {
            if (url.endsWith(')') && (url.match(/\(/g) || []).length >= (url.match(/\)/g) || []).length) break;
            trail = url.slice(-1) + trail;
            url = url.slice(0, -1);
        }
        if (url.length < 9) continue;
        html += escapeHtml(text.slice(last, m.index));
        html += `<a class="msg-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
        html += escapeHtml(trail);
        last = m.index + m[0].length;
    }
    return html + escapeHtml(text.slice(last));
}

// ---------- Обмен профилями напрямую между участниками звонка (без участия сервера) ----------
// Каждый, кто сидит в одном канале, по маленькому PeerJS-соединению присылает ник и ссылку на
// баннер. Так профили видны уже сейчас, даже если сервер про displayName/banner ничего не знает.
const profileConns = {};      // peerId -> DataConnection
const profileByPeer = {};     // peerId -> { displayName, banner } (на случай, если пришло раньше 'room users')
function myProfilePayload() {
    return { type: 'profile', displayName: currentUser.displayName || '', banner: currentUser.banner || '',
        activity: currentUser.activity || null, recent: getRecentGameNames() };
}
function sanitizeProfilePayload(d) {
    if (!d || d.type !== 'profile') return null;
    const name = typeof d.displayName === 'string' ? d.displayName.trim().slice(0, 32) : '';
    let banner = typeof d.banner === 'string' ? d.banner.trim() : '';
    if (banner.length > 600 || !/^(https?:)?\/\/|^\/[^/]/i.test(banner)) banner = '';
    return { displayName: name, banner, activity: sanitizeActivity(d.activity), recent: sanitizeRecent(d.recent) };
}
function applyPeerProfiles() {
    let changed = false;
    Object.keys(profileByPeer).forEach(pid => {
        const un = connectedUsers[pid] && connectedUsers[pid].username;
        if (!un) return;
        rememberProfile(un, profileByPeer[pid]);
        changed = true;
        if (profileCardEl && profileCardEl._user && profileKey(profileCardEl._user) === profileKey(un) && profileCardEl._fill) profileCardEl._fill();
    });
    return changed;
}
function attachProfileConn(conn) {
    const pid = conn.peer;
    profileConns[pid] = conn;
    const send = () => { try { conn.send(myProfilePayload()); } catch (e) { /* ignore */ } };
    conn.on('open', send);
    conn.on('data', (d) => {
        const clean = sanitizeProfilePayload(d);
        if (!clean) return;
        profileByPeer[pid] = clean;
        if (applyPeerProfiles() && currentUser.room) updateVoiceUsersList();
    });
    conn.on('close', () => {
        if (profileConns[pid] === conn) delete profileConns[pid];
        // человек отключился — «Играет в…» у него больше не актуально
        const un = connectedUsers[pid] && connectedUsers[pid].username;
        if (un) { rememberProfile(un, { activity: null }); if (currentUser.room) updateVoiceUsersList(); }
    });
    conn.on('error', () => {});
    if (conn.open) send();
}
function ensureProfileConn(peerId) {
    if (!peerId || peerId === myPeerId || profileConns[peerId]) return;
    if (!myPeer || myPeer.destroyed) return;
    if (!(String(myPeerId) > String(peerId))) return; // инициатор — тот, у кого id «больше»; второй просто принимает
    try {
        const conn = myPeer.connect(peerId, { label: 'profile', reliable: true, serialization: 'json' });
        if (conn) attachProfileConn(conn);
    } catch (e) { /* ignore */ }
}
function broadcastMyProfile() {
    Object.values(profileConns).forEach(c => { if (c && c.open) { try { c.send(myProfilePayload()); } catch (e) {} } });
}

// Открывает ссылку во внешнем браузере. В десктопном приложении пробуем по очереди все
// доступные способы (плагин opener, shell, команды); если ничего не сработало — копируем
// ссылку в буфер и честно об этом говорим, чтобы клик не «молчал».
async function openExternalLink(url) {
    const t = window.__TAURI__;
    if (t) {
        const attempts = [];
        if (t.core && typeof t.core.invoke === 'function') attempts.push(() => t.core.invoke('open_external_url', { url }));
        if (t.opener && typeof t.opener.openUrl === 'function') attempts.push(() => t.opener.openUrl(url));
        if (t.shell && typeof t.shell.open === 'function') attempts.push(() => t.shell.open(url));
        if (t.core && typeof t.core.invoke === 'function') {
            attempts.push(() => t.core.invoke('plugin:opener|open_url', { url }));
            attempts.push(() => t.core.invoke('plugin:shell|open', { path: url }));
            attempts.push(() => t.core.invoke('open_download', { url }));
        }
        let firstErr = null;
        for (const run of attempts) {
            try { await run(); return; } catch (err) { if (firstErr === null) firstErr = err; }
        }
        console.warn('[Ссылка] не удалось открыть через приложение:', firstErr);
        try { await navigator.clipboard.writeText(url); } catch (e) {}
        showToast('Не удалось открыть ссылку (' + String(firstErr && (firstErr.message || firstErr)).slice(0, 140) + '). Она скопирована в буфер обмена.', 8000);
        return;
    } else {
        const w = window.open(url, '_blank', 'noopener');
        if (w) return;
    }
    try { await navigator.clipboard.writeText(url); showToast('Не удалось открыть ссылку — она скопирована в буфер обмена', 5000); }
    catch (err) { showToast('Не удалось открыть ссылку: ' + url, 6000); }
}

function renderMessageTextWithMentions(text, members, myUsername) {
    const tokens = [...findMentionMatches(text, members), ...findEveryoneMatches(text)]
        .sort((a, b) => a.index - b.index);
    if (!tokens.length) return linkifyText(text);

    const meLower = (myUsername || '').toLowerCase();
    let html = '';
    let lastIndex = 0;
    tokens.forEach((tok) => {
        if (tok.index < lastIndex) return; // токены не должны пересекаться
        html += linkifyText(text.slice(lastIndex, tok.index));
        if (tok.everyone) {
            html += `<span class="mention mention-all">f@</span>`;
        } else {
            const isMe = tok.username.toLowerCase() === meLower;
            // Цвет упоминания = цвет ника этого человека (тот же getUserColor, что у имени в чате и списке голоса)
            html += `<span class="mention${isMe ? ' mention-me' : ''}${tok.whisper ? ' mention-whisper' : ''}" data-user="${escapeHtml(tok.username)}" style="--mc:${getUserColor(tok.username)}">${tok.whisper ? 'wh' : ''}@${escapeHtml(tok.username)}</span>`;
        }
        lastIndex = tok.index + tok.length;
    });
    html += linkifyText(text.slice(lastIndex));
    return html;
}

// ---------- Ответы, реакции, смайлики и файлы в чате ----------
const RECENT_EMOJI_KEY = 'mute:recentEmoji';
const RECENT_EMOJI_MAX = 24;
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👀'];
const MAX_CLIENT_FILE_MB = 10; // должно совпадать с MAX_FILE_MB на сервере (по умолчанию 10)
const EMOJI_CATEGORIES = [
    { icon: '😀', list: '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 👾 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾' },
    { icon: '👍', list: '👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤏 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 🦾 🦵 🦶 👂 👃 👀 👁️ 👅 👄 🧠 🙋 🙆 🙅 🙇 🤦 🤷 🙎 🙍 💁 🤰 👶 🧒 👦 👧 🧑 👨 👩 🧓 👴 👵' },
    { icon: '❤️', list: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 💢 💥 💫 💦 💨 💤 ✨ ⭐ 🌟 🔥 🎉 🎊 🎈 🎁 🏆 🥇 🥈 🥉 🎮 🎧 🎤 🎵 🎶 🎬 🎯 🎲 🧩' },
    { icon: '🐶', list: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🦆 🦉 🐺 🐴 🦄 🐝 🦋 🐌 🐞 🐢 🐍 🐙 🦀 🐠 🐬 🐳 🦈 🐘 🦒 🐑 🐓 🌸 🌹 🌻 🌲 🌴 🍀 🍄 🌈 ☀️ 🌙 ⛅ ☁️ ❄️ ⚡ 🌊 🌍' },
    { icon: '🍕', list: '🍏 🍎 🍌 🍉 🍇 🍓 🍒 🍑 🍍 🥝 🍅 🥑 🥕 🌽 🥔 🍞 🧀 🍳 🥓 🍔 🍟 🍕 🌭 🌮 🍝 🍣 🍜 🍩 🍪 🎂 🍰 🍫 🍬 🍭 🍦 ☕ 🍵 🥛 🍺 🍻 🥂 🍷 🍸 🥃 🥤' },
    { icon: '⚽', list: '⚽ 🏀 🏈 ⚾ 🎾 🏐 🏓 🥊 🎸 🎹 🥁 🎻 📱 💻 ⌨️ 🖥️ 🖱️ 📷 🎥 📺 💡 🔋 🔑 🔒 🔔 📎 📌 ✏️ 📝 📚 💰 💳 🚀 ✈️ 🚗 🚲 ⏰ 🏠 💊 🧸' },
    { icon: '✅', list: '✅ ❌ ⚠️ ❓ ❗ ➕ ➖ ✔️ ✖️ ➡️ ⬅️ ⬆️ ⬇️ 🔄 🔊 🔇 🆗 🆒 🆕 🔞 💬 ♻️ ❤️‍🔥 🚫 ⭕ 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪' }
].map(c => ({ icon: c.icon, items: c.list.split(/\s+/).filter(Boolean) }));

function loadRecentEmoji() {
    try {
        const raw = JSON.parse(localStorage.getItem(RECENT_EMOJI_KEY) || '[]');
        return Array.isArray(raw) ? raw.filter(e => typeof e === 'string').slice(0, RECENT_EMOJI_MAX) : [];
    } catch (e) { return []; }
}
function rememberRecentEmoji(emoji) {
    try {
        const list = [emoji, ...loadRecentEmoji().filter(e => e !== emoji)].slice(0, RECENT_EMOJI_MAX);
        localStorage.setItem(RECENT_EMOJI_KEY, JSON.stringify(list));
    } catch (e) { /* ignore */ }
}

// --- Выбор смайликов (один общий всплывающий блок) ---
let emojiPickerEl = null;
let emojiPickerState = null; // { onPick, closeOnPick, anchor, tab }

function ensureEmojiPicker() {
    if (emojiPickerEl) return emojiPickerEl;
    emojiPickerEl = document.createElement('div');
    emojiPickerEl.className = 'emoji-picker';
    emojiPickerEl.innerHTML = '<div class="emoji-sections"></div><div class="emoji-quick"></div><div class="emoji-tabs"></div><div class="emoji-grid"></div>';
    document.body.appendChild(emojiPickerEl);
    emojiPickerEl.addEventListener('mousedown', (e) => { if (!e.target.closest('.gif-link-input')) e.preventDefault(); }); // не уводим фокус из поля чата (кроме поля для ссылки на GIF)
    emojiPickerEl.addEventListener('click', (e) => {
        // Раздел GIF: убрать из коллекции / добавить свой / отправить
        const gifDel = e.target.closest('.my-gif-del');
        if (gifDel) { e.stopPropagation(); removeMyGif(gifDel.closest('.my-gif').dataset.id); return; }
        const gifSave = e.target.closest('.my-gif-save');
        if (gifSave) {
            e.stopPropagation();
            const it = gifSave.closest('.my-gif');
            if (it && it.dataset.remoteUrl) {
                addGifToCollection(it.dataset.remoteUrl, it.dataset.remoteName).then((ok) => {
                    if (ok) { gifSave.classList.add('saved'); gifSave.innerHTML = GIF_ICON_CHECK; }
                });
            }
            return;
        }
        const gifItem = e.target.closest('.my-gif');
        if (gifItem && gifItem.dataset.remoteUrl && emojiPickerState) { const ru = gifItem.dataset.remoteUrl, rn = gifItem.dataset.remoteName; closeEmojiPicker(); sendRemoteGif(ru, rn); return; }
        if (gifItem && emojiPickerState) {
            const g = myGifs.find((x) => x.id === gifItem.dataset.id);
            if (g) { closeEmojiPicker(); sendMyGif(g); }
            return;
        }
        const cell = e.target.closest('.emoji-cell');
        if (cell && emojiPickerState) {
            const emoji = cell.dataset.emoji;
            rememberRecentEmoji(emoji);
            const { onPick, closeOnPick } = emojiPickerState;
            const keepOpen = e.shiftKey || !closeOnPick;
            if (!keepOpen) closeEmojiPicker();
            else renderEmojiGrid();
            onPick(emoji);
            return;
        }
        const sec = e.target.closest('.emoji-section');
        if (sec && emojiPickerState) {
            if (sec.dataset.section === 'gif') {
                emojiPickerState.tab = gifTabIndex();
            } else {
                const last = emojiPickerState.lastEmojiTab;
                emojiPickerState.tab = (typeof last === 'number') ? last : (loadRecentEmoji().length ? 0 : 1);
            }
            renderEmojiGrid();
            positionEmojiPicker(); // высота окна в разделах разная — держим его у кнопки
            return;
        }
        const tab = e.target.closest('.emoji-tab');
        if (tab && emojiPickerState) {
            emojiPickerState.tab = Number(tab.dataset.tab);
            renderEmojiGrid();
        }
    });
    document.addEventListener('mousedown', (e) => {
        if (!emojiPickerEl.classList.contains('open')) return;
        if (emojiPickerEl.contains(e.target)) return;
        if (emojiPickerState && emojiPickerState.anchor && emojiPickerState.anchor.contains(e.target)) return;
        closeEmojiPicker();
    }, true);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && emojiPickerEl.classList.contains('open')) closeEmojiPicker();
    });
    window.addEventListener('blur', () => closeEmojiPicker());
    messagesDiv.addEventListener('scroll', () => closeEmojiPicker(), { passive: true });
    return emojiPickerEl;
}

function closeEmojiPicker() {
    if (emojiPickerEl) emojiPickerEl.classList.remove('open');
    emojiPickerState = null;
    gifAddMode = null;
    updateEmojiBtnIcon();
}

function renderEmojiGrid() {
    if (!emojiPickerEl || !emojiPickerState) return;
    const mkCell = (emoji) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'emoji-cell';
        b.dataset.emoji = emoji;
        b.textContent = emoji;
        return b;
    };
    const quick = emojiPickerEl.querySelector('.emoji-quick');
    quick.innerHTML = '';
    quick.style.display = emojiPickerState.quick ? 'flex' : 'none';
    if (emojiPickerState.quick) QUICK_REACTIONS.forEach(e => quick.appendChild(mkCell(e)));

    // Вкладка 0 — недавние, дальше — категории, в конце (только в чате, не у реакций) — «GIF».
    const gifTab = gifTabIndex();
    const isGifTab = !!emojiPickerState.allowGif && emojiPickerState.tab === gifTab;
    if (!isGifTab) emojiPickerState.lastEmojiTab = emojiPickerState.tab;

    // Верхний переключатель разделов «Смайлики | GIF» (только в чате; у реакций GIF нет).
    const sections = emojiPickerEl.querySelector('.emoji-sections');
    sections.innerHTML = '';
    sections.style.display = emojiPickerState.allowGif ? 'flex' : 'none';
    if (emojiPickerState.allowGif) {
        [['emoji', 'Смайлики'], ['gif', 'GIF']].forEach(([key, label]) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'emoji-section' + ((key === 'gif') === isGifTab ? ' active' : '');
            b.dataset.section = key;
            b.textContent = label;
            sections.appendChild(b);
        });
    }

    // Вкладка 0 — недавние, дальше — категории. В разделе GIF ряд категорий не нужен.
    const tabs = emojiPickerEl.querySelector('.emoji-tabs');
    tabs.innerHTML = '';
    tabs.style.display = isGifTab ? 'none' : 'flex';
    if (!isGifTab) {
        ['🕘', ...EMOJI_CATEGORIES.map(c => c.icon)].forEach((icon, i) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'emoji-tab' + (i === emojiPickerState.tab ? ' active' : '');
            b.dataset.tab = String(i);
            b.textContent = icon;
            tabs.appendChild(b);
        });
    }

    const grid = emojiPickerEl.querySelector('.emoji-grid');
    grid.innerHTML = '';
    grid.classList.toggle('gif-mode', isGifTab);
    updateEmojiBtnIcon();
    if (isGifTab) { renderMyGifGrid(grid); return; }
    const items = emojiPickerState.tab === 0 ? loadRecentEmoji() : EMOJI_CATEGORIES[emojiPickerState.tab - 1].items;
    if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'emoji-empty';
        empty.textContent = 'Пока пусто — выберите смайлик из других вкладок';
        grid.appendChild(empty);
    } else {
        items.forEach(e => grid.appendChild(mkCell(e)));
    }
}

// quick — ряд быстрых реакций сверху; closeOnPick — закрывать после выбора (Shift — оставить).
function openEmojiPicker({ anchor, onPick, quick = false, closeOnPick = true, allowGif = false, startTab = null }) {
    ensureEmojiPicker();
    if (emojiPickerEl.classList.contains('open') && emojiPickerState && emojiPickerState.anchor === anchor) {
        closeEmojiPicker();
        return;
    }
    const hasRecent = loadRecentEmoji().length > 0;
    emojiPickerState = { onPick, closeOnPick, anchor, quick, allowGif, tab: startTab !== null ? startTab : (hasRecent ? 0 : 1) };
    renderEmojiGrid();
    emojiPickerEl.classList.add('open');
    positionEmojiPicker();
}

function positionEmojiPicker() {
    if (!emojiPickerEl || !emojiPickerState || !emojiPickerState.anchor) return;
    const r = emojiPickerState.anchor.getBoundingClientRect();
    const w = emojiPickerEl.offsetWidth || 328;
    const h = emojiPickerEl.offsetHeight || 330;
    let left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
    let top = r.top - h - 6;
    if (top < 8) top = Math.min(r.bottom + 6, window.innerHeight - h - 8);
    emojiPickerEl.style.left = `${left}px`;
    emojiPickerEl.style.top = `${Math.max(8, top)}px`;
}

function insertEmojiIntoInput(emoji) {
    if (messageInput.disabled) return;
    const start = messageInput.selectionStart ?? messageInput.value.length;
    const end = messageInput.selectionEnd ?? start;
    messageInput.setRangeText(emoji, start, end, 'end');
    messageInput.focus();
    messageInput.dispatchEvent(new Event('input', { bubbles: true }));
}

const emojiBtn = document.getElementById('emoji-btn');
if (emojiBtn) {
    emojiBtn.addEventListener('click', () => {
        openEmojiPicker({ anchor: emojiBtn, onPick: insertEmojiIntoInput, quick: false, closeOnPick: true, allowGif: true });
    });
}

// Отдельная кнопка GIF: то же окно, но сразу на разделе GIF (раздел остаётся и в окне смайликов)
const gifBtn = document.getElementById('gif-btn');
if (gifBtn) {
    gifBtn.addEventListener('click', () => {
        openEmojiPicker({ anchor: gifBtn, onPick: insertEmojiIntoInput, quick: false, closeOnPick: true, allowGif: true, startTab: gifTabIndex() });
    });
}

// --- Ответы на сообщения ---

function messagePreviewText(m) {
    const t = String((m && m.text) || '').replace(/\s+/g, ' ').trim();
    if (t) return t.length > 120 ? t.slice(0, 120) + '…' : t;
    if (m && m.hasImage) return 'Фото';
    if (m && m.fileName) return `${m.fileName}`;
    return '';
}

function setReplyTarget(target) {
    replyTarget = target;
    const bar = document.getElementById('reply-bar');
    const textEl = document.getElementById('reply-bar-text');
    if (!bar || !textEl) return;
    textEl.textContent = '';
    if (!target) { bar.classList.remove('visible'); return; }
    const label = document.createElement('span');
    label.textContent = 'Ответ для ';
    const who = document.createElement('b');
    who.textContent = target.username;
    textEl.append(label, who, document.createTextNode(`: ${target.preview}`));
    bar.classList.add('visible');
    messageInput.focus();
}
function clearReply() { setReplyTarget(null); }

// Добавляет к исходящему сообщению id цитируемого и сбрасывает ответ.
function withReply(payload) {
    if (replyTarget && replyTarget.room === selectedRoom) payload.replyTo = replyTarget.id;
    clearReply();
    return payload;
}

document.getElementById('reply-bar-cancel')?.addEventListener('click', clearReply);
messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && replyTarget && !mentionState.active) clearReply();
});

function jumpToMessage(id) {
    const part = messagesDiv.querySelector(`.msg-part[data-id="${CSS.escape(String(id))}"]`);
    if (!part) { showToast('Исходное сообщение далеко выше — в ленте его уже нет'); return; }
    chatScrollAnchor = null;
    part.scrollIntoView({ block: 'center', behavior: 'smooth' });
    part.classList.remove('msg-jump-flash');
    void part.offsetWidth; // перезапуск анимации
    part.classList.add('msg-jump-flash');
    setTimeout(() => part.classList.remove('msg-jump-flash'), 1700);
}

// --- Реакции ---
function normChatName(n) { return String(n || '').trim().toLowerCase(); }

function renderReactions(part, reactions) {
    const box = part.querySelector(':scope > .msg-reactions');
    if (!box) return;
    box.innerHTML = '';
    const me = normChatName(currentUser.username);
    Object.entries(reactions || {}).forEach(([emoji, users]) => {
        if (!Array.isArray(users) || !users.length) return;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'reaction-chip' + (users.some(u => normChatName(u) === me) ? ' mine' : '');
        chip.dataset.emoji = emoji;
        const shown = users.slice(0, 10).join(', ') + (users.length > 10 ? ` и ещё ${users.length - 10}` : '');
        chip.title = shown;
        const em = document.createElement('span');
        em.className = 'rc-emoji';
        em.textContent = emoji;
        const cnt = document.createElement('span');
        cnt.className = 'rc-count';
        cnt.textContent = String(users.length);
        chip.append(em, cnt);
        box.appendChild(chip);
    });
    if (part._msg) part._msg.reactions = reactions || {};
}

function toggleReaction(messageId, emoji) {
    if (messageId == null || !emoji) return;
    // Показываем реакцию сразу, не дожидаясь сервера; настоящее состояние придёт
    // событием 'message reactions' и перерисует её (или откатит, если сервер отказал).
    const part = messagesDiv.querySelector(`.msg-part[data-id="${CSS.escape(String(messageId))}"]`);
    if (part && part._msg) {
        const me = normChatName(currentUser.username);
        const next = {};
        Object.entries(part._msg.reactions || {}).forEach(([e, users]) => { next[e] = Array.isArray(users) ? users.slice() : []; });
        const users = next[emoji] || [];
        const has = users.some(u => normChatName(u) === me);
        next[emoji] = has ? users.filter(u => normChatName(u) !== me) : [...users, currentUser.username];
        if (!next[emoji].length) delete next[emoji];
        renderReactions(part, next);
    }
    socket.emit('toggle reaction', { id: messageId, emoji });
}

function updateCachedReactions(room, id, reactions) {
    const cached = chatHistoryCache.get(String(room || ''));
    if (!cached) return;
    const m = cached.messages.find(x => String(x.id) === String(id));
    if (m) m.reactions = reactions;
}

socket.on('message reactions', ({ id, room, reactions } = {}) => {
    if (id == null) return;
    const r = room || selectedRoom;
    updateCachedReactions(r, id, reactions || {});
    if (r !== selectedRoom) return;
    const part = messagesDiv.querySelector(`.msg-part[data-id="${CSS.escape(String(id))}"]`);
    if (part) renderReactions(part, reactions || {});
});

// --- Клики по сообщениям (одним обработчиком на всю ленту) ---
const HOVER_NONE = window.matchMedia ? window.matchMedia('(hover: none)') : { matches: false };

// --- Карточка профиля по наведению на ник / аватарку / @упоминание (через ~0,5 с) ---
(function setupProfileHover() {
    const SEL = '.msg-sender[data-user], .msg-avatar[data-user], .mention[data-user], .user-avatar-wrap[data-user]';
    const OPEN_DELAY = 500, CLOSE_DELAY = 250;
    let openTimer = null, closeTimer = null, hoverAnchor = null;
    const clearOpen = () => { clearTimeout(openTimer); openTimer = null; };
    const clearClose = () => { clearTimeout(closeTimer); closeTimer = null; };
    const isPopover = () => !!(profileCardEl && profileCardEl.classList && profileCardEl.classList.contains('profile-popover'));
    const scheduleClose = () => {
        clearClose();
        closeTimer = setTimeout(() => { if (isPopover() && !profileCardEl._pinned) closeProfileCard(); }, CLOSE_DELAY);
    };
    function avatarFor(el) {
        const imgEl = el.matches('.msg-avatar, .user-avatar-wrap') ? el.querySelector('img')
            : (el.matches('.msg-sender') ? el.closest('.chat-message')?.querySelector('.msg-avatar img') : null);
        return imgEl ? imgEl.src : '';
    }
    // Слушаем весь документ: аватарки есть и в чате, и в списках участников
    document.addEventListener('mouseover', (e) => {
        if (HOVER_NONE.matches) return;
        if (profileCardEl && profileCardEl.contains(e.target)) return;
        const el = e.target.closest(SEL);
        if (!el || !el.dataset.user) return;
        if (e.relatedTarget && el.contains(e.relatedTarget)) return;
        hoverAnchor = el;
        clearClose();
        if (isPopover() && profileCardEl._anchor === el) return;
        clearOpen();
        openTimer = setTimeout(() => {
            openTimer = null;
            if (hoverAnchor !== el || !el.isConnected) return;
            openProfileCard(el.dataset.user, avatarFor(el), { anchor: el });
        }, OPEN_DELAY);
    });
    document.addEventListener('mouseout', (e) => {
        const el = e.target.closest && e.target.closest(SEL);
        if (!el) return;
        if (e.relatedTarget && el.contains(e.relatedTarget)) return;
        if (hoverAnchor === el) hoverAnchor = null;
        clearOpen();
        if (isPopover()) scheduleClose();
    });
    // Курсор перешёл на саму карточку — не закрываем; ушёл с неё — закрываем (если не закреплена кликом)
    document.addEventListener('mouseover', (e) => {
        if (isPopover() && profileCardEl.contains(e.target)) clearClose();
    });
    document.addEventListener('mouseout', (e) => {
        if (isPopover() && profileCardEl.contains(e.target) && !(e.relatedTarget && (profileCardEl.contains(e.relatedTarget) || (profileCardEl._anchor && profileCardEl._anchor.contains(e.relatedTarget))))) scheduleClose();
    });
    // Клик мимо закреплённой карточки закрывает её
    document.addEventListener('mousedown', (e) => {
        if (isPopover() && !profileCardEl.contains(e.target) && !(e.target.closest && e.target.closest(SEL))) closeProfileCard();
    });
    // Прокрутка чата сдвигает ник из-под карточки — просто закрываем
    messagesDiv.addEventListener('scroll', () => { clearOpen(); if (isPopover()) closeProfileCard(); }, { passive: true });
})();
messagesDiv.addEventListener('click', (e) => {
    // Скачивание файла. В десктопном приложении (WebView2) ссылка с target=_blank и
    // скачивание «молча» не срабатывают — просим приложение открыть ссылку в браузере
    // по умолчанию, который и скачает файл (сервер отдаёт его под настоящим именем).
    // Клик по нику или аватарке автора — карточка профиля.
    const whoEl = e.target.closest('.msg-sender[data-user], .msg-avatar[data-user], .mention[data-user]');
    if (whoEl && whoEl.dataset.user) {
        const imgEl = whoEl.matches('.msg-avatar') ? whoEl.querySelector('img')
            : (whoEl.matches('.msg-sender') ? whoEl.closest('.chat-message')?.querySelector('.msg-avatar img') : null);
        openProfileCard(whoEl.dataset.user, imgEl ? imgEl.src : '', { anchor: whoEl, pinned: true });
        return;
    }
    // Ссылки в тексте сообщений: в десктопном приложении открываем в браузере по умолчанию.
    const msgLink = e.target.closest('a.msg-link');
    if (msgLink) {
        e.preventDefault();
        e.stopPropagation();
        openExternalLink(msgLink.href);
        return;
    }
    const fileLink = e.target.closest('a.chat-file');
    if (fileLink && window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
        e.preventDefault();
        window.__TAURI__.core.invoke('open_download', { url: fileLink.href })
            .catch(err => { console.warn('[download]', err); showToast('Не удалось начать скачивание'); });
        return;
    }

    const part = e.target.closest('.msg-part');
    if (!part) return;

    const quote = e.target.closest('.msg-reply-quote');
    if (quote && !quote.classList.contains('rq-deleted')) {
        jumpToMessage(quote.dataset.replyId);
        return;
    }

    const chip = e.target.closest('.reaction-chip');
    if (chip) { toggleReaction(part.dataset.id, chip.dataset.emoji); return; }

    const gifSaveBtn = e.target.closest('.chat-gif-save');
    if (gifSaveBtn) {
        e.stopPropagation();
        if (gifSaveBtn.classList.contains('saved')) { showToast('Этот GIF уже в вашей коллекции'); return; }
        const nm = gifSaveBtn.dataset.name;
        addGifToCollection(gifSaveBtn.dataset.url, nm && nm !== 'image' ? nm : '').then((ok) => {
            if (ok) { gifSaveBtn.classList.add('saved'); gifSaveBtn.innerHTML = GIF_ICON_CHECK; gifSaveBtn.title = 'Уже в коллекции'; }
        });
        return;
    }

    const chatImg = e.target.closest('img.chat-image');
    if (chatImg) { openImageLightbox(chatImg.currentSrc || chatImg.src); return; }

    const reactBtn = e.target.closest('.msg-act-react');
    if (reactBtn) {
        const id = part.dataset.id;
        openEmojiPicker({ anchor: reactBtn, quick: true, closeOnPick: true, onPick: (emoji) => toggleReaction(id, emoji) });
        return;
    }

    const copyBtn = e.target.closest('.msg-act-copy');
    if (copyBtn) {
        const m = part._msg;
        const text = String((m && m.text) || (part.querySelector('.msg-text')?.innerText) || '').trim();
        if (!text) { showToast('В этом сообщении нет текста', 2500); return; }
        copyTextToClipboard(text).then(ok => showToast(ok ? 'Скопировано' : 'Не удалось скопировать', 2000));
        return;
    }

    const replyBtn = e.target.closest('.msg-act-reply');
    if (replyBtn) {
        const m = part._msg;
        if (!m) return;
        setReplyTarget({ id: m.id, room: selectedRoom, username: m.username, preview: messagePreviewText(m) });
        return;
    }

    // На сенсорных экранах нет наведения — панель действий открывается касанием по сообщению.
    if (HOVER_NONE.matches && !e.target.closest('a, button, img')) {
        const wasOpen = part.classList.contains('actions-open');
        messagesDiv.querySelectorAll('.msg-part.actions-open').forEach(p => p.classList.remove('actions-open'));
        if (!wasOpen) part.classList.add('actions-open');
    }
});

// --- Файлы и фото: загрузка с прогрессом ---
const activeUploads = new Set(); // XMLHttpRequest текущих загрузок
let uploadCancelRequested = false;
const MAX_ATTACHMENTS_PER_MESSAGE = 10; // должно совпадать с MAX_ATTACHMENTS на сервере
const UPLOAD_PARALLEL = 3;               // сколько файлов грузим одновременно
const MAX_CLIENT_IMAGE_MB = 8;

function formatFileSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return `${n} Б`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} КБ`;
    return `${(n / 1024 / 1024).toFixed(1)} МБ`;
}

function setUploadStatus(name, pct) {
    const box = document.getElementById('upload-status');
    if (!box) return;
    if (name == null) { box.classList.remove('visible'); return; }
    box.classList.add('visible');
    document.getElementById('upload-status-name').textContent = name;
    document.getElementById('upload-status-fill').style.width = `${pct}%`;
    document.getElementById('upload-status-pct').textContent = `${Math.round(pct)}%`;
}

function postFormWithProgress(url, formData, onProgress) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        activeUploads.add(xhr);
        xhr.open('POST', url);
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress((e.loaded / e.total) * 100); };
        xhr.onload = () => {
            activeUploads.delete(xhr);
            let data = {};
            try { data = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ }
            if (xhr.status >= 200 && xhr.status < 300) resolve(data);
            else reject(new Error(data.error || `Ошибка загрузки (${xhr.status})`));
        };
        xhr.onerror = () => { activeUploads.delete(xhr); reject(new Error('Нет связи с сервером')); };
        xhr.onabort = () => { activeUploads.delete(xhr); reject(new Error('cancelled')); };
        xhr.send(formData);
    });
}

function isChatImageFile(file) {
    return ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type);
}

function sendChatPayloadAndStick(payload) {
    const stick = chatPinnedToBottom || isChatNearBottom();
    socket.emit('chat message', withReply(payload));
    if (stick) {
        scrollChatToBottom();
        holdChatAnchor({ type: 'bottom' });
    }
}

function setAttachButtonsDisabled(disabled) {
    ['attach-file-btn'].forEach(id => { const b = document.getElementById(id); if (b) b.disabled = disabled; });
}

// Фото и любые файлы — одним потоком: выбранное (или перетащенное) грузится параллельно
// и уходит ОДНИМ сообщением со всеми вложениями.
let chatUploadBusy = false;
async function sendChatFiles(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length || messageInput.disabled) return;
    if (chatUploadBusy) { showToast('Подождите — предыдущие файлы ещё загружаются'); return; }

    const jobs = [];
    for (const file of files) {
        if (file.size === 0) { showToast(`«${file.name}» пустой`); continue; }
        if (file.size > MAX_CLIENT_FILE_MB * 1024 * 1024) {
            showToast(`«${file.name}» слишком большой (максимум ${MAX_CLIENT_FILE_MB} МБ)`);
            continue;
        }
        // Фото крупнее лимита для картинок отправляем как обычный файл, а не отбрасываем.
        const asImage = isChatImageFile(file) && file.size <= MAX_CLIENT_IMAGE_MB * 1024 * 1024;
        jobs.push({ file, asImage, loaded: 0, result: null });
    }
    if (jobs.length > MAX_ATTACHMENTS_PER_MESSAGE) {
        showToast(`В одном сообщении не больше ${MAX_ATTACHMENTS_PER_MESSAGE} вложений — лишние пропущены`);
        jobs.length = MAX_ATTACHMENTS_PER_MESSAGE;
    }
    if (!jobs.length) return;

    chatUploadBusy = true;
    uploadCancelRequested = false;
    setAttachButtonsDisabled(true);

    const totalBytes = jobs.reduce((n, j) => n + j.file.size, 0);
    const label = jobs.length === 1 ? jobs[0].file.name : `Файлов: ${jobs.length}`;
    const refresh = () => {
        const loaded = jobs.reduce((n, j) => n + j.loaded, 0);
        setUploadStatus(label, totalBytes ? (loaded / totalBytes) * 100 : 0);
    };
    refresh();

    let next = 0;
    const worker = async () => {
        while (!uploadCancelRequested) {
            const job = jobs[next++];
            if (!job) return;
            const onP = (p) => { job.loaded = job.file.size * (p / 100); refresh(); };
            try {
                const formData = new FormData();
                if (job.asImage) {
                    formData.append('image', job.file);
                    const data = await postFormWithProgress('/upload', formData, onP);
                    job.result = { kind: 'image', url: data.url, name: job.file.name, size: job.file.size };
                } else {
                    formData.append('name', job.file.name); // до файла: имя в UTF-8 без «кракозябр»
                    formData.append('file', job.file);
                    const data = await postFormWithProgress('/upload-file', formData, onP);
                    job.result = { kind: 'file', url: data.url, name: data.name, size: data.size };
                }
                job.loaded = job.file.size;
                refresh();
            } catch (err) {
                if (err.message === 'cancelled') { uploadCancelRequested = true; return; }
                console.error('[Ошибка] Загрузка вложения:', err);
                showToast(`Не удалось загрузить «${job.file.name}»: ${err.message}`);
            }
        }
    };

    try {
        await Promise.all(Array.from({ length: Math.min(UPLOAD_PARALLEL, jobs.length) }, worker));
        if (!uploadCancelRequested) {
            const attachments = jobs.map(j => j.result).filter(Boolean);
            if (attachments.length) sendChatPayloadAndStick({ text: '', attachments });
        }
    } finally {
        activeUploads.clear();
        chatUploadBusy = false;
        setUploadStatus(null);
        setAttachButtonsDisabled(messageInput.disabled);
    }
}

document.getElementById('upload-status-cancel')?.addEventListener('click', () => {
    uploadCancelRequested = true;
    activeUploads.forEach(x => x.abort());
});

(function initChatAttachments() {
    const fileBtn = document.getElementById('attach-file-btn');
    const fileInput = document.getElementById('attach-file-input');

    if (fileBtn && fileInput) {
        fileBtn.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', () => { const f = Array.from(fileInput.files); fileInput.value = ''; sendChatFiles(f); });
    }

    // Вставка из буфера (скриншот, скопированный файл) — только если в буфере нет текста.
    messageInput.addEventListener('paste', (e) => {
        const cd = e.clipboardData;
        if (!cd || !cd.files || !cd.files.length) return;
        if (cd.getData('text/plain')) return;
        e.preventDefault();
        sendChatFiles(Array.from(cd.files));
    });

    // Перетаскивание: файлы можно бросить в ЛЮБОЕ место окна — они уйдут в открытый чат.
    // Обработчики на window ещё и не дают браузеру открыть брошенный файл вместо приложения.
    const overlay = document.createElement('div');
    overlay.id = 'drop-overlay';
    overlay.innerHTML = '<div class="drop-card"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg><span>Отпустите, чтобы отправить в чат</span></div>';
    document.body.appendChild(overlay);

    const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
    const modalOpen = () => Array.from(document.querySelectorAll('.modal-overlay')).some(m => getComputedStyle(m).display !== 'none');
    let depth = 0;
    let dropAllowed = false;
    const hideOverlay = () => { depth = 0; overlay.classList.remove('visible'); };

    window.addEventListener('dragenter', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        if (depth === 0) dropAllowed = !messageInput.disabled && !modalOpen();
        depth++;
        if (dropAllowed) overlay.classList.add('visible');
    });
    window.addEventListener('dragover', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = dropAllowed ? 'copy' : 'none';
    });
    window.addEventListener('dragleave', (e) => {
        if (!hasFiles(e)) return;
        depth = Math.max(0, depth - 1);
        if (!depth) overlay.classList.remove('visible');
    });
    window.addEventListener('drop', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        const dropped = Array.from(e.dataTransfer.files || []);
        hideOverlay();
        if (modalOpen()) return;
        if (messageInput.disabled) { showToast('Сначала откройте чат сервера, потом перетащите файлы'); return; }
        sendChatFiles(dropped);
    });
    // Если перетаскивание оборвали (Esc, ушли за окно) — убираем подсказку.
    window.addEventListener('dragend', hideOverlay);
    window.addEventListener('blur', hideOverlay);
})();


// ---------- Общее рисование прямо по фону чата (как в Instagram): кисть / маркер / неон / ластик ----------
// Штрихи видят все в комнате и они сохраняются на сервере. Рисунок «приклеен» к ленте: x хранится
// долей ширины, y — пикселями от начала ленты, поэтому штрихи едут вместе с чатом при прокрутке.
(function initChatDrawing() {
    const openBtn = document.getElementById('draw-btn');
    const chatPanelEl = document.getElementById('chat-panel');
    if (!openBtn || !chatPanelEl) return;

    const COLORS = ['#ffffff', '#111111', '#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#00c7be', '#0a84ff', '#5e5ce6', '#bf5af2', '#ff2d92'];
    const ICON = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    const TOOLS = [
        ['pen', 'Кисть', ICON('<path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>')],
        ['marker', 'Маркер', ICON('<path d="M9 11l-6 6v3h3l6-6"></path><path d="M22 5.54a2 2 0 0 0-2.83-2.83l-11.17 11.17 2.83 2.83L22 5.54z"></path>')],
        ['neon', 'Неон', ICON('<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"></path>')],
        ['eraser', 'Ластик', ICON('<path d="M20 20H9l-6-6a2 2 0 0 1 0-2.83L13 3.17a2 2 0 0 1 2.83 0L21 8.34a2 2 0 0 1 0 2.83L12 20"></path>')]
    ];

    let layer = null, canvas = null, ctx = null, undoBtn, redoBtn, sizeDot;
    let tool = 'pen', color = '#ff3b30', size = 8;
    // штрих: { id, username, tool, color, size, pts:[{x: доля ширины, y: px от начала ленты}], minY, maxY }
    let strokes = [], redoStack = [];
    // Все размеры хранятся в «условных пикселях» для чата шириной REF: при другой ширине окна рисунок
    // масштабируется целиком (линии, толщина и расстояния — пропорционально), а не искажается.
    const REF = 400;
    let current = null, dpr = 1, rafId = 0, cw = REF, kScale = 1, strokesRoom = null;

    const me = () => String(currentUser.username || '').toLowerCase();
    const isMine = (st) => String(st.username || '').toLowerCase() === me();

    function fromWire(id, username, st) {
        const pts = (st.pts || []).map(p => ({ x: Number(p[0]), y: Number(p[1]) })).filter(p => isFinite(p.x) && isFinite(p.y));
        if (!pts.length) return null;
        // ay — высота опорной точки штриха в ленте (px); точки хранятся относительно неё в условных единицах.
        // У старых штрихов ay не было — опорной берём их первую точку.
        let ay = Number(st.ay);
        if (!isFinite(ay)) { ay = pts[0].y; const y0 = pts[0].y; pts.forEach(p => { p.y -= y0; }); }
        let minY = Infinity, maxY = -Infinity;
        pts.forEach(p => { if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; });
        return { id, username, tool: st.tool, color: st.color, size: Number(st.size) || 8, ay, pts, minY, maxY };
    }
    function toWire(st) {
        return { tool: st.tool, color: st.color, size: st.size, ay: Math.round(st.ay * 10) / 10, pts: st.pts.map(p => [Math.round(p.x * 10000) / 10000, Math.round(p.y * 10) / 10]) };
    }

    function build() {
        layer = document.createElement('div');
        layer.className = 'dw-layer';
        layer.innerHTML = `
            <canvas class="dw-canvas"></canvas>
            <div class="dw-toolbar" role="toolbar" aria-label="Рисование">
                <div class="dw-row">
                    <div class="dw-tools" data-role="tools"></div>
                    <div class="dw-size"><span class="dw-size-dot"></span><input type="range" min="2" max="48" value="${size}" data-role="size" aria-label="Толщина"></div>
                </div>
                <div class="dw-row"><div class="dw-colors" data-role="colors"></div></div>
                <div class="dw-row">
                    <button type="button" class="dw-act" data-act="undo" title="Отменить свой последний штрих (Ctrl+Z)" disabled>${ICON('<polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path>')}</button>
                    <button type="button" class="dw-act" data-act="redo" title="Вернуть (Ctrl+Y)" disabled>${ICON('<polyline points="15 14 20 9 15 4"></polyline><path d="M4 20v-7a4 4 0 0 1 4-4h12"></path>')}</button>
                    <button type="button" class="dw-act" data-act="clear" title="Стереть все твои линии в этом чате">Стереть мои</button>
                    <span class="dw-spacer"></span>
                    <button type="button" class="dw-send dw-done" data-act="close" title="Закрыть панель (Esc). Рисунок остаётся в чате">Готово</button>
                </div>
            </div>`;
        chatPanelEl.appendChild(layer);

        canvas = layer.querySelector('.dw-canvas');
        ctx = canvas.getContext('2d');
        sizeDot = layer.querySelector('.dw-size-dot');
        undoBtn = layer.querySelector('[data-act="undo"]');
        redoBtn = layer.querySelector('[data-act="redo"]');

        const toolsEl = layer.querySelector('[data-role="tools"]');
        TOOLS.forEach(([id, label, icon]) => {
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'dw-tool' + (id === tool ? ' active' : ''); b.dataset.tool = id; b.title = label; b.setAttribute('aria-label', label);
            b.innerHTML = icon;
            toolsEl.appendChild(b);
        });
        const activateTool = (id) => {
            tool = id;
            toolsEl.querySelectorAll('.dw-tool').forEach(x => x.classList.toggle('active', x.dataset.tool === id));
            updateDot();
        };
        toolsEl.addEventListener('click', (e) => { const b = e.target.closest('.dw-tool'); if (b) activateTool(b.dataset.tool); });

        const colorsEl = layer.querySelector('[data-role="colors"]');
        COLORS.forEach((c) => {
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'dw-swatch' + (c === color ? ' active' : ''); b.style.background = c; b.dataset.color = c; b.title = c;
            colorsEl.appendChild(b);
        });
        const custom = document.createElement('input');
        custom.type = 'color'; custom.className = 'dw-color-input'; custom.value = '#ff3b30'; custom.title = 'Свой цвет';
        colorsEl.appendChild(custom);
        const setColor = (c) => {
            color = c;
            colorsEl.querySelectorAll('.dw-swatch').forEach(x => x.classList.toggle('active', x.dataset.color === c));
            if (tool === 'eraser') activateTool('pen'); else updateDot();
        };
        colorsEl.addEventListener('click', (e) => { const b = e.target.closest('.dw-swatch'); if (b) setColor(b.dataset.color); });
        custom.addEventListener('input', () => {
            if (/^#[0-9a-f]{6}$/i.test(custom.value)) setColor(custom.value);
        });

        layer.querySelector('[data-role="size"]').addEventListener('input', (e) => { size = Number(e.target.value) || 8; updateDot(); });

        layer.querySelector('.dw-toolbar').addEventListener('click', (e) => {
            const a = e.target.closest('[data-act]'); if (!a) return;
            switch (a.dataset.act) {
                case 'close': close(); break;
                case 'undo': undo(); break;
                case 'redo': redo(); break;
                case 'clear': clearMine(); break;
            }
        });

        canvas.addEventListener('pointerdown', onDown);
        canvas.addEventListener('pointermove', onMove);
        canvas.addEventListener('pointerup', onUp);
        canvas.addEventListener('pointercancel', onUp);
        canvas.addEventListener('contextmenu', (e) => e.preventDefault());
        // Колесо мыши над холстом листает чат (холст перекрывает ленту)
        canvas.addEventListener('wheel', (e) => { e.preventDefault(); messagesDiv.scrollTop += e.deltaY; }, { passive: false });
        messagesDiv.addEventListener('scroll', scheduleRender, { passive: true });
        document.addEventListener('keydown', (e) => {
            if (!layer.classList.contains('open')) return;
            const k = e.key.toLowerCase();
            if (k === 'escape') { e.preventDefault(); close(); }
            else if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
            else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
        });
        if (window.ResizeObserver) new ResizeObserver(() => fitCanvas()).observe(messagesDiv);
        updateDot();
    }

    function fitCanvas() {
        if (!canvas) return;
        const pr = chatPanelEl.getBoundingClientRect();
        const mr = messagesDiv.getBoundingClientRect();
        if (mr.width < 10 || mr.height < 10) return;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        cw = mr.width; kScale = 1; // рисунок не масштабируется: размер и позиция фиксированы
        const w = Math.round(mr.width * dpr), h = Math.round(mr.height * dpr);
        canvas.style.left = (mr.left - pr.left) + 'px';
        canvas.style.top = (mr.top - pr.top) + 'px';
        canvas.style.width = mr.width + 'px';
        canvas.style.height = mr.height + 'px';
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        render();
    }
    function scheduleRender() { if (rafId || (!strokes.length && !current)) return; rafId = requestAnimationFrame(() => { rafId = 0; render(); }); }

    function styleFor(c, st) {
        c.lineCap = 'round'; c.lineJoin = 'round';
        c.shadowBlur = 0; c.shadowColor = 'transparent'; c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
        if (st.tool === 'eraser') { c.globalCompositeOperation = 'destination-out'; c.strokeStyle = c.fillStyle = '#000'; c.lineWidth = st.size * 1.8; }
        else if (st.tool === 'marker') { c.strokeStyle = c.fillStyle = st.color; c.lineWidth = st.size * 2.2; c.lineCap = 'butt'; c.globalAlpha = 0.5; }
        else if (st.tool === 'neon') { c.strokeStyle = c.fillStyle = st.color; c.lineWidth = st.size; c.shadowColor = st.color; c.shadowBlur = st.size * 2.2; }
        else { c.strokeStyle = c.fillStyle = st.color; c.lineWidth = st.size; }
    }
    function tracePath(c, pts) {
        c.beginPath();
        c.moveTo(pts[0].x * REF, pts[0].y);
        for (let i = 1; i < pts.length - 1; i++) {
            const mx = (pts[i].x + pts[i + 1].x) / 2 * REF, my = (pts[i].y + pts[i + 1].y) / 2;
            c.quadraticCurveTo(pts[i].x * REF, pts[i].y, mx, my);
        }
        const l = pts[pts.length - 1];
        c.lineTo(l.x * REF, l.y);
    }
    function drawStroke(c, st) {
        const pts = st.pts;
        if (!pts.length) return;
        c.save();
        styleFor(c, st);
        if (pts.length === 1) { c.beginPath(); c.arc(pts[0].x * REF, pts[0].y, c.lineWidth / 2, 0, Math.PI * 2); c.fill(); }
        else { tracePath(c, pts); c.stroke(); }
        if (st.tool === 'neon') { // белая «сердцевина» поверх свечения
            c.shadowBlur = 0; c.strokeStyle = c.fillStyle = '#fff'; c.globalAlpha = 0.85; c.lineWidth = Math.max(1, st.size * 0.35);
            if (pts.length === 1) { c.beginPath(); c.arc(pts[0].x * REF, pts[0].y, c.lineWidth / 2, 0, Math.PI * 2); c.fill(); }
            else { tracePath(c, pts); c.stroke(); }
        }
        c.restore();
    }
    function render() {
        if (!ctx || !canvas.width) return;
        const top = messagesDiv.scrollTop, viewH = canvas.height / dpr, k = kScale;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const all = current ? strokes.concat(current) : strokes;
        for (const st of all) {
            const pad = st.size * 3;
            if (st.ay + (st.maxY + pad) * k < top || st.ay + (st.minY - pad) * k > top + viewH) continue;
            // фигура масштабируется вместе с шириной чата, но её опорная точка остаётся на своём месте в ленте
            ctx.setTransform(dpr * k, 0, 0, dpr * k, 0, (st.ay - top) * dpr);
            drawStroke(ctx, st);
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    function refresh() {
        layer.classList.toggle('visible-ink', strokes.length > 0);
        const mine = strokes.some(isMine);
        if (undoBtn) { undoBtn.disabled = !mine; redoBtn.disabled = !redoStack.length; }
        fitCanvas();
    }
    function updateDot() {
        if (!sizeDot) return;
        const d = Math.max(4, Math.min(24, size));
        sizeDot.style.width = sizeDot.style.height = d + 'px';
        sizeDot.style.background = tool === 'eraser' ? 'transparent' : color;
        sizeDot.style.boxShadow = tool === 'eraser' ? 'inset 0 0 0 2px var(--text-muted)' : (tool === 'neon' ? `0 0 8px ${color}` : 'none');
        sizeDot.style.opacity = tool === 'marker' ? '0.55' : '1';
    }

    // ----- ввод -----
    function toPt(e) {
        const r = canvas.getBoundingClientRect();
        return { x: (e.clientX - r.left) / REF, y: (e.clientY - r.top + messagesDiv.scrollTop - current.ay) / kScale };
    }
    function addPoint(pt) {
        const last = current.pts[current.pts.length - 1];
        if (last && Math.abs(last.x - pt.x) * REF < 1 && Math.abs(last.y - pt.y) < 1) return; // лишние точки не копим
        current.pts.push(pt);
        if (pt.y < current.minY) current.minY = pt.y;
        if (pt.y > current.maxY) current.maxY = pt.y;
    }
    function onDown(e) {
        if (e.button !== undefined && e.button !== 0) return;
        if (!selectedRoom) return;
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        const r0 = canvas.getBoundingClientRect();
        current = { id: null, username: currentUser.username, tool, color, size, ay: e.clientY - r0.top + messagesDiv.scrollTop, pts: [], minY: 0, maxY: 0 };
        current.pts.push(toPt(e));
        render();
    }
    function onMove(e) {
        if (!current) return;
        const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        (evs.length ? evs : [e]).forEach(ev => addPoint(toPt(ev)));
        render();
    }
    function onUp() {
        if (!current) return;
        const st = current;
        current = null;
        if (st.pts.length > 2000) st.pts = st.pts.filter((_, i) => i % Math.ceil(st.pts.length / 2000) === 0);
        publish(st);
    }
    // Штрих сразу виден у автора, на сервер уходит целиком; по ответу получает настоящий id
    function publish(st) {
        strokes.push(st);
        redoStack = redoStack.filter(() => false);
        strokesRoom = selectedRoom;
        refresh();
        socket.emit('draw stroke', { stroke: toWire(st) }, (res) => {
            if (res && res.ok) { st.id = res.id; }
            else {
                strokes = strokes.filter(x => x !== st); refresh();
                showToast(res && res.error === 'rate' ? 'Слишком быстро — подождите секунду' : 'Не удалось сохранить рисунок');
            }
        });
    }
    function undo() {
        for (let i = strokes.length - 1; i >= 0; i--) {
            const st = strokes[i];
            if (!isMine(st) || st.id == null) continue;
            strokes.splice(i, 1);
            redoStack.push(st);
            socket.emit('draw delete', { id: st.id });
            refresh();
            return;
        }
    }
    function redo() {
        const st = redoStack.pop();
        if (!st) return;
        st.id = null;
        publish(st);
    }
    function clearMine() {
        if (!strokes.some(isMine)) return;
        strokes = strokes.filter(st => !isMine(st));
        redoStack = [];
        socket.emit('draw delete', { all: true });
        refresh();
    }

    // ----- приём от сервера -----
    socket.on('draw history', (data) => {
        if (!data || (data.room && data.room !== selectedRoom)) return;
        strokesRoom = data.room || selectedRoom;
        strokes = (data.strokes || []).map(r => fromWire(r.id, r.username, r.stroke)).filter(Boolean);
        redoStack = [];
        refresh();
    });
    socket.on('draw stroke', (data) => {
        if (!data || data.room !== selectedRoom) return;
        if (strokes.some(st => st.id === data.id)) return;
        const st = fromWire(data.id, data.username, data.stroke);
        if (!st) return;
        strokes.push(st);
        refresh();
    });
    socket.on('draw delete', (data) => {
        if (!data || data.room !== selectedRoom) return;
        const ids = new Set(data.ids || []);
        const before = strokes.length;
        strokes = strokes.filter(st => st.id == null || !ids.has(st.id));
        if (strokes.length !== before) refresh();
    });
    // Сменили канал — чужие штрихи не показываем, пока не придёт история нового
    setInterval(() => { if (strokes.length && strokesRoom && strokesRoom !== selectedRoom) { strokes = []; redoStack = []; refresh(); } }, 400);

    function open() {
        if (messageInput.disabled) { showToast('Сначала откройте чат сервера'); return; }
        if (layer.classList.contains('open')) { close(); return; }
        layer.classList.add('open');
        chatPanelEl.classList.add('drawing-mode');
        openBtn.classList.add('active');
        fitCanvas();
    }
    function close() {
        layer.classList.remove('open');
        chatPanelEl.classList.remove('drawing-mode');
        openBtn.classList.remove('active');
        current = null;
        render();
    }

    build();
    openBtn.addEventListener('click', open);
})();

// Ссылка на скачивание идёт через наш сервер (/download) — так файл сохраняется под своим именем.
function fileDownloadHref(url, name) {
    return `/download?url=${encodeURIComponent(url)}&name=${encodeURIComponent(name || 'file')}`;
}

const FILE_ICON_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>';
const DOWNLOAD_ICON_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';
const COPY_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
async function copyTextToClipboard(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* запасной вариант ниже */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return !!ok;
    } catch (e) { return false; }
}
const REPLY_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"></polyline><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>';
const REACT_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M8 14s1.5 2 4 2 4-2 4-2"></path><line x1="9" y1="9" x2="9.01" y2="9"></line><line x1="15" y1="9" x2="15.01" y2="9"></line></svg>';
const TRASH_ICON_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>';

// Сообщение из одних смайликов (до 6 штук) показываем крупно.
const EMOJI_ONLY_RE = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u200D\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}]|\s)+$/u;
function isEmojiOnlyText(text) {
    const t = String(text || '').trim();
    if (!t || t.length > 40 || !EMOJI_ONLY_RE.test(t)) return false;
    const count = (t.match(/\p{Extended_Pictographic}|\p{Regional_Indicator}{2}/gu) || []).length;
    return count >= 1 && count <= 6;
}

function buildReplyQuoteHtml(reply, replyTo) {
    if (!reply && replyTo == null) return '';
    if (!reply || reply.deleted) {
        return '<div class="msg-reply-quote rq-deleted"><span class="rq-text">Исходное сообщение удалено</span></div>';
    }
    const preview = messagePreviewText({ text: reply.text, hasImage: reply.has_image, fileName: reply.file_name });
    return `<div class="msg-reply-quote" data-reply-id="${Number(reply.id)}" title="Перейти к сообщению">` +
        `<span class="rq-author" style="color:${getUserColor(reply.username)}">${escapeHtml(reply.username || 'Участник')}</span>` +
        `<span class="rq-text">${escapeHtml(preview)}</span></div>`;
}

function buildFileCardHtml(url, name, size) {
    if (!url) return '';
    const sizeText = formatFileSize(size);
    return `<a class="chat-file" href="${fileDownloadHref(url, name)}" target="_blank" rel="noopener noreferrer" title="Скачать ${escapeHtml(name || 'файл')}">` +
        `<span class="cf-icon">${FILE_ICON_SVG}</span>` +
        `<span class="cf-meta"><span class="cf-name">${escapeHtml(name || 'Файл')}</span>${sizeText ? `<span class="cf-size">${sizeText}</span>` : ''}</span>` +
        `<span class="cf-dl">${DOWNLOAD_ICON_SVG}</span></a>`;
}

// Список вложений сообщения: новый формат (attachments) или старые поля image_url / file_*.
function normalizeAttachments({ image_url, file_url, file_name, file_size, attachments }) {
    if (Array.isArray(attachments) && attachments.length) return attachments.filter(a => a && a.url);
    const list = [];
    if (image_url) list.push({ kind: 'image', url: image_url });
    if (file_url) list.push({ kind: 'file', url: file_url, name: file_name, size: file_size });
    return list;
}

// Фото — сверху (одно крупно или сеткой), файлы — карточками ниже. Клик по фото открывает
// просмотр (обработчик на всей ленте, см. messagesDiv 'click').
function buildAttachmentsHtml(list) {
    const images = list.filter(a => a.kind === 'image');
    const files = list.filter(a => a.kind !== 'image');
    const img = (a) => `<img src="${escapeHtml(a.url)}" class="chat-image" alt="Изображение" loading="lazy" decoding="async">`;
    // На GIF в чате — кнопка «в мою коллекцию»
    const isGif = (a) => /\.gif(?:[?#]|$)/i.test(String(a.url || ''));
    const saveBtn = (a) => {
        if (!isGif(a)) return '';
        const saved = myGifs.some((g) => g.url === a.url);
        return `<button type="button" class="chat-gif-save${saved ? ' saved' : ''}" data-url="${escapeHtml(a.url)}" data-name="${escapeHtml(a.name || '')}" title="${saved ? 'Уже в коллекции' : 'Добавить в мои GIF'}">${saved ? GIF_ICON_CHECK : GIF_ICON_PLUS_SM}</button>`;
    };
    let html = '';
    if (images.length === 1) {
        html += `<div class="chat-image-wrap"><span class="chat-img-box">${img(images[0])}${saveBtn(images[0])}</span></div>`;
    } else if (images.length > 1) {
        html += `<div class="chat-gallery gallery-${Math.min(images.length, 4)}">` +
            images.map(a => `<div class="chat-gallery-cell">${img(a)}${saveBtn(a)}</div>`).join('') + '</div>';
    }
    files.forEach(a => { html += buildFileCardHtml(a.url, a.name, a.size); });
    return html;
}

function buildMessageActionsHtml({ id, canInteract, isMine }) {
    let html = '<div class="msg-actions">';
    html += `<button type="button" class="msg-act-copy" title="Копировать текст">${COPY_ICON_SVG}</button>`;
    if (canInteract) {
        html += `<button type="button" class="msg-act-react" title="Добавить реакцию">${REACT_ICON_SVG}</button>`;
        html += `<button type="button" class="msg-act-reply" title="Ответить">${REPLY_ICON_SVG}</button>`;
    }
    if (isMine) {
        html += `<button type="button" class="msg-delete-btn" title="Удалить сообщение" onclick="deleteMyMessage(${JSON.stringify(id)})">${TRASH_ICON_SVG}</button>`;
    }
    return html + '</div>';
}

// Аватарка автора сообщения (как .msg-avatar в оверлее): круг 30 px слева от блока сообщений.
// Запасной вариант — тот же идентикон, что и в автодополнении упоминаний; если картинка не
// загрузилась (нет сети) — буква ника на цветном фоне. Элемент вставляется только в начало
// блока (.chat-message), вне .msg-part, поэтому удаление/объединение сообщений не затрагивает.
function buildChatAvatarEl(name, avatarUrl) {
    const wrap = document.createElement('span');
    wrap.className = 'msg-avatar';
    wrap.dataset.user = name || '';
    wrap.setAttribute('aria-hidden', 'true');
    const initial = (String(name || '?').trim().charAt(0) || '?').toUpperCase();
    const showInitial = () => {
        wrap.textContent = initial;
        wrap.style.background = getUserColor(name);
    };
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    img.draggable = false;
    img.src = avatarUrl || `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(name || '')}`;
    img.addEventListener('error', () => { img.remove(); showInitial(); }, { once: true });
    wrap.appendChild(img);
    return wrap;
}

function renderChatMessage({ id, username, user, avatar, text, image_url, file_url, file_name, file_size, attachments, reply, reply_to, reactions, created_at, whisper_to, cid, pending }) {
    const name = username || user || 'Участник';
    // Прилипать к низу нужно, только если человек и так смотрит на конец чата (или это
    // его собственное сообщение). Измеряем ДО добавления сообщения — после него
    // scrollHeight уже вырастет. Раньше чат прыгал вниз при каждом новом сообщении,
    // даже если человек читал историю выше.
    // Своё сообщение тоже НЕ тянет вниз, если человек в этот момент читает историю выше.
    const wasAtBottom = chatPinnedToBottom || isChatNearBottom();
    // created_at приходит с сервера как Date.now() (мс) — если вдруг отсутствует или же
    // после парсинга получилась невалидная дата (например, у старых записей в БД, ещё
    // до фикса с BIGINT-как-строкой), подстраховываемся текущим временем, чтобы не
    // сломать рендер и не показать "NaN:NaN".
    let date = created_at ? new Date(created_at) : new Date();
    if (isNaN(date.getTime())) date = new Date();

    maybeInsertDateSeparator(date);

    // Сравниваем без учёта регистра/пробелов, как и в остальных местах, где мы
    // определяем "это моё сообщение" — иначе из-за малейшего расхождения регистра
    // кнопка удаления могла бы не появиться у собственного же сообщения.
    const normNameForDelete = (n) => String(n || '').trim().toLowerCase();
    const isMine = (id != null || !!pending) && !!normNameForDelete(currentUser.username) && normNameForDelete(name) === normNameForDelete(currentUser.username);
    const isWhisper = Array.isArray(whisper_to) && whisper_to.length > 0;

    // Объединение сообщений: подряд идущие сообщения одного автора в пределах одной
    // минуты (11:11, 11:11, 11:11) складываются в один блок — ник и время показываются
    // один раз. Как только минута сменилась (11:12) или написал кто-то другой —
    // начинается новый блок со своим ником и временем.
    const minuteKey = `${dateKeyOf(date)}-${date.getHours()}-${date.getMinutes()}`;
    const whisperKey = isWhisper ? whisper_to.map(n => String(n).toLowerCase()).sort().join(',') : '';
    const groupKey = `${normNameForDelete(name)}|${minuteKey}|${whisperKey}`;
    const lastEl = messagesDiv.lastElementChild;
    const joinGroup = !!(lastEl && lastEl.classList.contains('chat-message') && lastEl.dataset.groupKey === groupKey);

    // Каждое сообщение — отдельная часть (.msg-part) со своим id: удаляется по отдельности.
    const part = document.createElement('div');
    part.className = 'msg-part';
    if (id != null) part.dataset.id = id;

    // Ответ: цитата над сообщением (в объединённом блоке — у каждого сообщения своя).
    let html = buildReplyQuoteHtml(reply, reply_to);
    if (!joinGroup) {
        html += `<strong class="msg-sender" data-user="${escapeHtml(name)}" title="@${escapeHtml(name)}" style="color:${getUserColor(name)}">${escapeHtml(shownName(name))}</strong> `;
        if (isWhisper) {
            const meLowerW = (currentUser.username || '').toLowerCase();
            const iAmSender = name.toLowerCase() === meLowerW;
            const others = whisper_to.filter(n => String(n).toLowerCase() !== name.toLowerCase());
            const label = iAmSender
                ? `шёпот → ${others.map(escapeHtml).join(', ')}`
                : 'шепчет вам';
            html += `<span class="whisper-tag" title="Это сообщение видят только отмеченные участники">${label}</span> `;
        }
    }
    if (text) html += `<span class="msg-text${isEmojiOnlyText(text) ? ' jumbo' : ''}">${renderMessageTextWithMentions(text, getMentionCandidates(), currentUser.username)}</span>`;
    // loading="lazy" + decoding="async" (см. buildAttachmentsHtml) — картинка декодируется
    // только когда реально прокручена в область видимости: в активном чате с историей фото
    // это заметно снижает нагрузку на GPU.
    const atts = normalizeAttachments({ image_url, file_url, file_name, file_size, attachments });
    html += buildAttachmentsHtml(atts);
    // Реакции — прямо под сообщением, а время уже под ними (если реакций нет — время
    // остаётся в строке сообщения, см. CSS у .msg-reactions). На шёпот реагировать и
    // отвечать нельзя — сервер такие запросы всё равно отклонит.
    const canInteract = id != null && !isWhisper;
    html += '<div class="msg-reactions"></div>';
    // Время — только у первого сообщения блока (у остальных та же минута).
    if (!joinGroup) html += `<span class="msg-time">${formatMessageTime(date)}</span>`;
    if (id != null) html += buildMessageActionsHtml({ id, canInteract, isMine });
    part.innerHTML = html;
    const firstFileAtt = atts.find(a => a.kind !== 'image');
    part._msg = { id, username: name, text: text || '', hasImage: atts.some(a => a.kind === 'image'), fileName: firstFileAtt ? (firstFileAtt.name || null) : null, reactions: reactions || {} };
    // Своё сообщение, показанное сразу, не дожидаясь сервера: см. renderPendingMessage.
    if (pending) {
        part.classList.add('pending');
        if (cid) part.dataset.cid = cid;
    }
    renderReactions(part, reactions || {});

    let msg;
    if (joinGroup) {
        msg = lastEl;
        part.classList.add('fade-in');
        msg.appendChild(part);
    } else {
        msg = document.createElement('div');
        msg.className = 'chat-message fade-in';
        msg.dataset.groupKey = groupKey;
        if (isMine) msg.classList.add('own-message');
        if (isWhisper) msg.classList.add('chat-whisper');
        msg.appendChild(buildChatAvatarEl(name, avatar));
        msg.appendChild(part);
        messagesDiv.appendChild(msg);
    }
    // Если окно уже неактивно, не запускаем GIF, добавленный в фоне.
    // ВАЖНО: раньше здесь стояли имена chatGifsPaused / isChatGif, которых нигде нет —
    // на КАЖДОМ сообщении бросался ReferenceError. Он обрывал и renderChatMessage (после
    // него не срабатывали ни прокрутка вниз, ни trimRenderedMessages), и обработчик
    // 'chat message' целиком, поэтому в открытом чате не играл звук нового сообщения.
    // Настоящее состояние паузы GIF — gifsPaused (см. блок GIF ниже по файлу).
    if (gifsPaused) part.querySelectorAll('img').forEach(pauseGifElement);
    // При пакетной отрисовке истории (chatBulkRender) позицию выставляет вызывающий код —
    // либо вниз, либо на последнее прочитанное сообщение.
    if (!chatBulkRender && wasAtBottom) {
        scrollChatToBottom();
        holdChatAnchor({ type: 'bottom' });
    }
    trimRenderedMessages();
}

// Удаление собственного сообщения: сервер сам проверяет владение по нику (ID сокета
// не хватило бы — после перезахода/другого устройства id меняется), поэтому здесь
// достаточно отправить id и дождаться подтверждающего события 'delete message'.
// Универсальное подтверждение вместо нативного confirm(): resolve(true) — подтвердили, false — отмена/Esc/клик мимо.
function uiConfirm({ title = 'Подтвердите действие', text = '', preview = '', confirmText = 'Подтвердить', cancelText = 'Отмена', danger = false, hideCancel = false, icon = '' } = {}) {
    // Значок по смыслу: удаление — корзина, выход/исключение — дверь со стрелкой
    if (!icon) icon = /удал/i.test(title) ? 'trash' : /выйти|покинуть|выгнать|чёрный список/i.test(title) ? 'exit' : '';
    return MuteUI.confirm({ title, text, preview, yes: confirmText, no: cancelText, danger, hideCancel, icon });
}

// Замена нативного prompt(): окно ввода текста в стиле приложения.
// Возвращает строку или null (отмена / Esc / клик мимо). validate(value) -> текст ошибки или ''.
function uiPrompt({ title = 'Введите значение', text = '', value = '', placeholder = '', maxLength = 40, confirmText = 'Сохранить', cancelText = 'Отмена', icon = '', validate = null } = {}) {
    return new Promise((resolve) => {
        const prevFocus = document.activeElement;
        const overlay = document.createElement('div');
        overlay.className = 'un-overlay';
        overlay.innerHTML = `
            <div class="un-card un-info un-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
                <div class="un-head">
                    <div class="un-icon">${icon || MuteUI.icons.info}</div>
                    <div class="un-body">
                        <div class="un-title">${escapeHtml(title)}</div>
                        ${text ? `<div class="un-sub">${escapeHtml(text)}</div>` : ''}
                    </div>
                </div>
                <div class="un-field">
                    <input type="text" class="un-input" maxlength="${maxLength}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false">
                    <span class="un-count"></span>
                </div>
                <div class="un-error" role="alert"></div>
                <div class="un-btns">
                    <button type="button" class="un-btn un-no" data-act="cancel">${escapeHtml(cancelText)}</button>
                    <button type="button" class="un-btn un-yes" data-act="ok">${escapeHtml(confirmText)}</button>
                </div>
            </div>`;
        const input = overlay.querySelector('.un-input');
        const count = overlay.querySelector('.un-count');
        const errEl = overlay.querySelector('.un-error');
        const okBtn = overlay.querySelector('[data-act="ok"]');
        input.value = value;
        const check = () => {
            const v = input.value.trim();
            count.textContent = `${input.value.length}/${maxLength}`;
            let err = '';
            if (v && validate) err = validate(v) || '';
            errEl.textContent = err;
            overlay.classList.toggle('has-error', !!err);
            okBtn.disabled = !v || !!err;
            return !okBtn.disabled;
        };
        const done = (val) => {
            document.removeEventListener('keydown', onKey, true);
            if (window.MuteUI && MuteUI.closeOverlay) MuteUI.closeOverlay(overlay); else overlay.remove();
            try { prevFocus && prevFocus.focus && prevFocus.focus(); } catch (e) {}
            resolve(val);
        };
        const submit = () => { if (check()) done(input.value.trim()); };
        const onKey = (e) => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
            else if (e.key === 'Enter' && !e.target.closest('[data-act="cancel"]')) { e.preventDefault(); e.stopPropagation(); submit(); }
        };
        input.addEventListener('input', check);
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(null); });
        overlay.addEventListener('click', (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'ok') submit(); else if (act === 'cancel') done(null);
        });
        document.addEventListener('keydown', onKey, true);
        document.body.appendChild(overlay);
        check();
        input.focus();
        input.select();
    });
}

// Замена нативного uiAlert(): своё окно с одной кнопкой
function uiAlert(text, title = 'Внимание') {
    return uiConfirm({ title, text: String(text == null ? '' : text), confirmText: 'Понятно', hideCancel: true });
}

window.deleteMyMessage = async function(id) {
    if (id == null) return;
    let preview = '';
    try {
        const part = messagesDiv.querySelector(`.msg-part[data-id="${CSS.escape(String(id))}"]`);
        const m = part && part._msg;
        preview = (m && messagePreviewText(m)) || (part && part.querySelector('.msg-text')?.innerText.trim().slice(0, 120)) || '';
    } catch (e) { /* без превью */ }
    const ok = await uiConfirm({
        title: 'Удалить сообщение?',
        text: 'Сообщение удалится у всех, это нельзя отменить.',
        preview,
        confirmText: 'Удалить',
        danger: true
    });
    if (!ok) return;
    socket.emit('delete message', { id, room: selectedRoom });
};

// Удаляет одно сообщение из объединённого блока. Если это последнее сообщение блока —
// убираем весь блок. Если удалили первое, а другие остались — ник (и метку шёпота) и
// время переносим на следующее сообщение, чтобы блок не остался без автора и времени.
function removeMessagePart(part) {
    const group = part.closest('.chat-message');
    if (!group) { part.remove(); return; }
    const parts = group.querySelectorAll(':scope > .msg-part');
    if (parts.length <= 1) { group.remove(); return; }
    if (parts[0] === part) {
        const next = parts[1];
        const frag = document.createDocumentFragment();
        part.querySelectorAll(':scope > .msg-sender, :scope > .whisper-tag').forEach(n => {
            frag.appendChild(n);
            frag.appendChild(document.createTextNode(' '));
        });
        // Ник — после цитаты (если у следующего сообщения она есть), время — после реакций.
        const nextQuote = next.querySelector(':scope > .msg-reply-quote');
        next.insertBefore(frag, nextQuote ? nextQuote.nextSibling : next.firstChild);
        const time = part.querySelector(':scope > .msg-time');
        if (time) next.insertBefore(time, next.querySelector(':scope > .msg-actions'));
    }
    part.remove();
}

// ---------- Мгновенный показ своих сообщений ----------
// Своё текстовое сообщение рисуем сразу при нажатии Enter (чуть бледнее), а когда сервер
// пришлёт то же сообщение с тем же cid — просто «подтверждаем» его на месте: ставим
// настоящий id и панель действий. Без этого автор ждал полный круг до сервера и обратно.
let clientMsgSeq = 0;
function makeClientMessageId() {
    clientMsgSeq++;
    return `c${Date.now().toString(36)}${clientMsgSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function renderPendingMessage({ cid, text, replyTarget: rt }) {
    renderChatMessage({
        id: null,
        username: currentUser.username,
        avatar: currentUser.avatar,
        text,
        created_at: Date.now(),
        reactions: {},
        reply_to: rt ? rt.id : null,
        reply: rt ? { id: rt.id, deleted: false, username: rt.username, text: rt.preview, has_image: false, file_name: null } : null,
        cid,
        pending: true
    });
    // Если сервер так и не ответил (сообщение отклонено) — не оставляем «призрак» в ленте.
    setTimeout(() => {
        const part = messagesDiv.querySelector(`.msg-part.pending[data-cid="${CSS.escape(cid)}"]`);
        if (!part) return;
        removeMessagePart(part);
        showToast('Сообщение не отправлено — проверьте соединение');
    }, 15000);
}

function confirmPendingMessage(part, payload) {
    part.classList.remove('pending');
    delete part.dataset.cid;
    if (payload.id != null) part.dataset.id = payload.id;
    if (part._msg) part._msg.id = payload.id;
    if (payload.id != null && !part.querySelector(':scope > .msg-actions')) {
        part.insertAdjacentHTML('beforeend', buildMessageActionsHtml({ id: payload.id, canInteract: true, isMine: true }));
    }
}

socket.on('delete message', ({ id, room }) => {
    if (room && room !== selectedRoom) return;
    if (id == null) return;
    removeMessageFromChatCache(room || selectedRoom, id);
    const el = messagesDiv.querySelector(`.msg-part[data-id="${CSS.escape(String(id))}"]`);
    if (el) removeMessagePart(el);
});

// ---------- Позиция прокрутки чата ----------
// chatBulkRender — идёт пакетная отрисовка истории: не скроллим на каждом сообщении.
// Якорь позиции: картинки грузятся уже после отрисовки и меняют высоту чата, из-за чего
// позиция «уезжала». Пока человек сам не начал скроллить, при каждой загрузке
// картинки возвращаем чат на нужное место (но не дольше нескольких секунд).
const CHAT_ANCHOR_HOLD_MS = 3000;

function isChatNearBottom(threshold = 120) {
    return messagesDiv.scrollHeight - messagesDiv.scrollTop - messagesDiv.clientHeight <= threshold;
}
// Флаг обновляем только на реальной прокрутке: когда картинка догрузилась и чат «вырос»,
// scroll не срабатывает — и человек, который был внизу, по-прежнему считается «внизу».
messagesDiv.addEventListener('scroll', () => { chatPinnedToBottom = isChatNearBottom(); }, { passive: true });
function scrollChatToBottom() {
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
    chatPinnedToBottom = true;
}
// Ставит чат так, чтобы элемент (разделитель «Непрочитанные») был примерно на трети
// высоты: сверху виден кусочек уже прочитанного, ниже — новое.
function scrollChatToElement(el) {
    if (!el || !el.isConnected) return;
    const top = el.getBoundingClientRect().top - messagesDiv.getBoundingClientRect().top + messagesDiv.scrollTop;
    messagesDiv.scrollTop = Math.max(0, top - Math.round(messagesDiv.clientHeight * 0.3));
    chatPinnedToBottom = isChatNearBottom();
}
function holdChatAnchor(anchor) {
    chatScrollAnchor = Object.assign({ until: Date.now() + CHAT_ANCHOR_HOLD_MS }, anchor);
    // Сразу после отрисовки браузер ещё дорассчитывает высоты (шрифты, переносы,
    // картинки) — повторяем прокрутку на следующих кадрах, пока человек сам не тронул чат.
    requestAnimationFrame(() => {
        applyChatAnchor();
        requestAnimationFrame(applyChatAnchor);
    });
}
function applyChatAnchor() {
    const a = chatScrollAnchor;
    if (!a || Date.now() > a.until) { chatScrollAnchor = null; return; }
    if (a.type === 'bottom') scrollChatToBottom();
    else if (a.type === 'element') scrollChatToElement(a.el);
    else if (a.type === 'read') scrollChatToReadMessage(a.el);
}

// ---------- Последнее прочитанное сообщение ----------
// Ставит чат так, чтобы сообщение el было у нижнего края — ровно как человек его оставил.
function scrollChatToReadMessage(el) {
    if (!el || !el.isConnected) return;
    const boxTop = messagesDiv.getBoundingClientRect().top;
    const elBottom = el.getBoundingClientRect().bottom - boxTop + messagesDiv.scrollTop;
    messagesDiv.scrollTop = Math.max(0, elBottom - messagesDiv.clientHeight + 12);
    chatPinnedToBottom = isChatNearBottom();
}

// Что человек успел прочитать: у конца чата — «всё», иначе — самое нижнее сообщение,
// которое уже показалось на экране.
function computeChatReadPosition() {
    const parts = messagesDiv.querySelectorAll('.msg-part[data-id]');
    if (!parts.length) return null;
    if (chatPinnedToBottom || isChatNearBottom()) {
        return { id: String(parts[parts.length - 1].dataset.id), atBottom: true };
    }
    const viewBottom = messagesDiv.getBoundingClientRect().bottom;
    let found = null;
    for (const part of parts) {
        if (part.getBoundingClientRect().top < viewBottom - 8) found = part;
        else break;
    }
    return found ? { id: String(found.dataset.id), atBottom: false } : null;
}

// Запоминаем позицию, пока в messagesDiv ещё чат ЭТОЙ комнаты (до переключения/закрытия).
function rememberChatReadPosition(room) {
    if (!room || chatRenderedRoom !== room) return;
    const pos = computeChatReadPosition();
    if (!pos) return;
    delete chatReadPositionByRoom[room];
    chatReadPositionByRoom[room] = pos;
    const keys = Object.keys(chatReadPositionByRoom);
    if (keys.length > CHAT_READ_POS_MAX_ROOMS) {
        keys.slice(0, keys.length - CHAT_READ_POS_MAX_ROOMS).forEach(k => delete chatReadPositionByRoom[k]);
    }
    try { localStorage.setItem(CHAT_READ_POS_KEY, JSON.stringify(chatReadPositionByRoom)); } catch (e) { /* ignore */ }
}

// Возвращает чат на сохранённую позицию. false — сообщения уже нет в ленте (осталось внизу).
function restoreChatPosition(pos) {
    if (!pos) return false;
    if (pos.atBottom) {
        scrollChatToBottom();
        holdChatAnchor({ type: 'bottom' });
        return true;
    }
    const el = messagesDiv.querySelector(`.msg-part[data-id="${CSS.escape(String(pos.id))}"]`);
    if (!el) return false;
    scrollChatToReadMessage(el);
    holdChatAnchor({ type: 'read', el });
    return true;
}

window.addEventListener('pagehide', () => rememberChatReadPosition(chatRenderedRoom));
document.addEventListener('visibilitychange', () => {
    if (document.hidden) rememberChatReadPosition(chatRenderedRoom);
});
messagesDiv.addEventListener('load', applyChatAnchor, true); // load у <img> не всплывает — ловим в capture
['wheel', 'touchstart', 'mousedown', 'keydown'].forEach(ev =>
    messagesDiv.addEventListener(ev, () => { chatScrollAnchor = null; }, { passive: true }));

// Отрисовывает пачку сообщений (история / кэш). Каждое — в своём try/catch, см.
// комментарий у socket.on('chat history'). По умолчанию после пачки — прокрутка вниз;
// если есть непрочитанные, markUnreadMessagesInChat потом переставит чат на них.
function renderChatBatch(list, errLabel) {
    chatBulkRender = true;
    try {
        (list || []).forEach((msg) => {
            try {
                renderChatMessage(msg);
            } catch (err) {
                console.error(errLabel, err, msg);
            }
        });
    } finally {
        chatBulkRender = false;
    }
    scrollChatToBottom();
    holdChatAnchor({ type: 'bottom' });
}

function markUnreadMessagesInChat(room) {
    const ids = getUnreadIds(room);
    const snapshot = unreadSnapshotByRoom.get(String(room || ''));
    if (snapshot) snapshot.ids.forEach(id => ids.add(id));
    if (!ids.size) return;
    // Сколько уже прошло с момента первой отрисовки (если чат перерисовывается
    // свежей историей сразу после показа из кэша) — вспышка должна быть одна.
    const elapsed = snapshot ? Date.now() - snapshot.at : 0;
    const flash = elapsed < UNREAD_FLASH_MS;
    const parts = Array.from(messagesDiv.querySelectorAll('.msg-part[data-id]'));
    let firstUnread = null;
    parts.forEach(part => {
        if (ids.has(String(part.dataset.id))) {
            if (!firstUnread) firstUnread = part;
            if (!flash) return; // вспышка уже отыграла — сообщение выглядит как обычное
            part.classList.add('unread-message');
            // Отрицательная задержка «перематывает» анимацию на уже прошедшее время.
            if (elapsed > 0) part.style.animationDelay = `-${elapsed}ms`;
            // Убираем класс после окончания, чтобы не оставлять лишнего в DOM.
            setTimeout(() => part.classList.remove('unread-message'), UNREAD_FLASH_MS - elapsed + 50);
        }
    });
    if (firstUnread && !messagesDiv.querySelector('.unread-divider')) {
        const divider = document.createElement('div');
        divider.className = 'unread-divider';
        divider.textContent = 'Непрочитанные';
        firstUnread.parentElement?.before(divider);
    }
    // Заходим в канал — показываем место, где закончилось прочитанное, а не конец чата:
    // разделитель «Непрочитанные» встаёт примерно на трети высоты, а прямо над ним
    // виден последний прочитанный кусок. Если над разделителем читать нечего (непрочитано
    // всё, что есть в ленте) — прыгать некуда, остаёмся внизу.
    const marker = messagesDiv.querySelector('.unread-divider');
    if (firstUnread && marker) {
        const firstMsg = messagesDiv.querySelector('.chat-message');
        const hasReadAbove = !!firstMsg && !!(firstMsg.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING);
        if (hasReadAbove) {
            scrollChatToElement(marker);
            holdChatAnchor({ type: 'element', el: marker });
        } else {
            scrollChatToBottom();
            holdChatAnchor({ type: 'bottom' });
        }
    }
}

socket.on('chat history', (data) => {
    // Пришла история чата другой комнаты, чем та, что сейчас открыта (например,
    // ответ на уже неактуальный запрос) — игнорируем, чтобы не подмешать чужой чат.
    const room = data && data.room;
    const history = (data && data.messages) || [];
    if (room && room !== selectedRoom) return;

    const targetRoom = room || selectedRoom;
    if (replyTarget && replyTarget.room !== targetRoom) clearReply();
    // Если этот же канал уже показан (свежая история пришла после кэша или после
    // переподключения) — запоминаем, где человек сейчас, и возвращаем его туда же,
    // а не бросаем в конец чата.
    const liveView = chatRenderedRoom === targetRoom ? computeChatReadPosition() : null;

    // Лента уже показывает ровно эти же сообщения (из кэша) — не перерисовываем её заново:
    // полная перерисовка при каждом переключении канала — главный источник лишней нагрузки.
    const prevCached = chatHistoryCache.get(String(targetRoom || ''));
    if (chatRenderedRoom === targetRoom && prevCached &&
        chatHistorySignature(prevCached.messages) === chatHistorySignature(history)) {
        setCachedChatHistory(targetRoom, history);
        unreadSnapshotByRoom.delete(String(targetRoom || ''));
        markRoomRead(targetRoom);
        return;
    }

    setCachedChatHistory(room || selectedRoom, history);
    clearChatMessages();
    lastMessageDateKey = null; // заново расставляем разделители дат для свежезагруженной истории
    // Каждое сообщение рендерим в своём try/catch: раньше одно "плохое" сообщение
    // (например, повреждённые данные шёпота или неожиданный формат строки из БД)
    // бросало исключение прямо внутри forEach — а forEach на исключении молча
    // останавливается и больше не вызывает колбэк для оставшихся элементов.
    // Из-за этого при повторном заходе в канал (когда история приходит не из кэша,
    // а заново с сервера) в чате оставалось только первое сообщение, всё
    // остальное просто не успевало отрисоваться, и код ниже (снятие пометки
    // непрочитанного) тоже не выполнялся. Изоляция ошибки на уровне одного
    // сообщения гарантирует, что вся остальная история и кружок непрочитанных
    // отрисуются, даже если какое-то одно сообщение не смогло отрендериться.
    renderChatBatch(history, 'Не удалось отрисовать сообщение истории:');
    chatRenderedRoom = targetRoom;
    markUnreadMessagesInChat(targetRoom);
    unreadSnapshotByRoom.delete(String(targetRoom || ''));
    markRoomRead(targetRoom);
    if (liveView) {
        restoreChatPosition(liveView);
    } else if (!messagesDiv.querySelector('.unread-divider')) {
        restoreChatPosition(chatReadPositionByRoom[targetRoom]);
    }
});

// ---------- Системные уведомления о сообщениях ----------
const DESKTOP_NOTIFY_KEY = 'mute_desktop_notify';
let desktopNotifyOn = true;
try { desktopNotifyOn = localStorage.getItem(DESKTOP_NOTIFY_KEY) !== '0'; } catch (e) {}

function askNotifyPermission() {
    if (window.__TAURI__ || !('Notification' in window) || Notification.permission !== 'default') return;
    Notification.requestPermission();
}

(function initDesktopNotify() {
    const check = document.getElementById('desktop-notify-check');
    if (check) {
        check.checked = desktopNotifyOn;
        check.addEventListener('change', () => {
            desktopNotifyOn = check.checked;
            try { localStorage.setItem(DESKTOP_NOTIFY_KEY, desktopNotifyOn ? '1' : '0'); } catch (e) {}
            if (desktopNotifyOn) askNotifyPermission();
        });
    }
    document.getElementById('desktop-notify-test')?.addEventListener('click', () => {
        askNotifyPermission();
        MuteUI.toast('Сверни окно: уведомление придёт через 5 секунд');
        setTimeout(() => showDesktopNotification('Mute', 'Проверка уведомления', false, true), 5000);
    });
    // Браузер спрашивает разрешение только после действия пользователя
    document.addEventListener('click', () => { if (desktopNotifyOn) askNotifyPermission(); }, { once: true });
})();

function showDesktopNotification(title, body, otherChannel, test) {
    if (!desktopNotifyOn && !test) return;
    if (!test) {
        // В WebView2 document.hasFocus() часто остаётся true, когда окно уже не активно (игра поверх, другое окно),
        // поэтому в десктопном клиенте опираемся на события окна Tauri (windowIsInactive).
        const inTauri = !!(window.__TAURI__ && window.__TAURI__.core);
        const appActive = inTauri ? !windowIsInactive() : (document.hasFocus() && !document.hidden);
        if (appActive) {
            // Приложение в фокусе: открытый чат и так перед глазами, про другой канал хватит тоста внутри приложения.
            if (otherChannel) MuteUI.toast({ title, text: body, ms: 4500 });
            return;
        }
        // Не в фокусе (игра поверх, другое окно), свёрнуто или в трее: уведомление приходит, даже если чат открыт.
    }
    const t = window.__TAURI__;
    if (t && t.core && typeof t.core.invoke === 'function') {
        const css = getComputedStyle(document.documentElement);
        const bg = css.getPropertyValue('--bg-card').trim();
        const text = css.getPropertyValue('--text').trim();
        const accent = css.getPropertyValue('--accent').trim();
        t.core.invoke('show_notification', { title, body, bg, text, accent }).catch(e => {
            console.warn('[notify]', e);
            // Причину видно прямо в приложении (например, установлена старая сборка без этой команды)
            MuteUI.toast({ title: 'Окошко уведомления не открылось', text: String(e), ms: 12000 });
        });
        return;
    }
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
        const n = new Notification(title, { body, silent: true });
        n.onclick = () => { window.focus(); n.close(); };
    } catch (e) { console.warn('[notify]', e); }
}

// Решает, какой звук/тост показать для чужого сообщения. Работает и для открытого
// канала, и для остальных серверов пользователя (там сообщение только копит кружок
// непрочитанных и играет звук, но в ленту не рендерится).
function notifyIncomingMessage(payload, room, senderName) {
    const isCurrent = room === selectedRoom;
    const code = customCodeFromRoomName(room);
    const cachedMembers = (code && mentionMembersCache[code]) || [];
    // Для неоткрытого сервера список участников мог ещё не загружаться — добавляем
    // самих себя, иначе @упоминание не распознается и прозвучит обычный звук.
    const candidates = isCurrent
        ? getMentionCandidates()
        : [...cachedMembers, { username: currentUser.username }];
    const mentions = findMentionMatches(payload.text || '', candidates);
    const meLower = (currentUser.username || '').toLowerCase();
    const iAmMentioned = !!meLower && mentions.some(m => m.username.toLowerCase() === meLower);
    const isWhisper = Array.isArray(payload.whisper_to) && payload.whisper_to.length > 0;
    // "f@" отмечает всех, но не в шёпоте (шёпот видят только его адресаты)
    const everyoneMentioned = !isWhisper && findEveryoneMatches(payload.text || '').length > 0;

    // В тосте про чужой сервер добавляем его название, иначе непонятно, откуда сообщение.
    let where = '';
    if (!isCurrent) {
        const btn = document.querySelector(`[data-room="${CSS.escape(String(room))}"]`);
        const name = btn?.getAttribute('data-display-name');
        if (name) where = ` (${name})`;
    }

    if (isWhisper) {
        playMentionSound(room);
        if (isCurrent || !desktopNotifyOn) showToast(`${senderName} прошептал(а) вам${where}`);
    } else if (iAmMentioned) {
        playMentionSound(room);
        if (isCurrent || !desktopNotifyOn) showToast(`${senderName} упомянул(а) вас в чате${where}`);
    } else if (everyoneMentioned) {
        playMentionSound(room);
        if (isCurrent || !desktopNotifyOn) showToast(`${senderName} отметил(а) всех участников${where}`);
    } else {
        playMessageSound(room);
    }

    // Системное уведомление (подчиняется тем же настройкам звука каналов)
    const soundKey = (isWhisper || iAmMentioned || everyoneMentioned) ? 'mention' : 'message';
    if (isSoundEnabledForChannel(soundKey, room)) {
        const text = String(payload.text || '').trim() || 'Вложение';
        const kindLabel = isWhisper ? ' (шёпот)' : (iAmMentioned ? ' (упоминание)' : '');
        showDesktopNotification(`${senderName}${kindLabel}${where}`, text.length > 160 ? text.slice(0, 160) + '…' : text, !isCurrent);
    }
}

socket.on('chat message', (payload) => {
    const room = payload.room || selectedRoom;
    const senderName = payload.username || payload.user;
    const normName = (n) => String(n || '').trim().toLowerCase();
    const isOwnMessage = !!normName(currentUser.username) && normName(senderName) === normName(currentUser.username);

    // Сообщение другого сервера: не рендерим в ленту, но копим кружок непрочитанных
    // и проигрываем звук (сервер присылает такие сообщения всем участникам сервера,
    // даже если они сейчас смотрят другой канал или сидят в войсе другого сервера).
    if (room !== selectedRoom) {
        if (isOwnMessage) return;
        appendMessageToChatCache(room, payload);
        addUnreadMessage(room, payload);
        notifyIncomingMessage(payload, room, senderName);
        return;
    }

    // Лента очищена ради памяти (вкладка неактивна): сообщение не рисуем, оно придёт вместе с историей
    // при возврате; но непрочитанное и звук учитываем, как для любого неоткрытого канала.
    if (chatMemoryReleased) {
        if (isOwnMessage) return;
        addUnreadMessage(room, payload);
        notifyIncomingMessage(payload, room, senderName);
        return;
    }

    // Это эхо нашего же сообщения, уже показанного сразу? Тогда просто подтверждаем его.
    if (isOwnMessage && payload.cid) {
        const pend = messagesDiv.querySelector(`.msg-part.pending[data-cid="${CSS.escape(String(payload.cid))}"]`);
        if (pend) {
            appendMessageToChatCache(room, payload);
            confirmPendingMessage(pend, payload);
            return;
        }
    }

    appendMessageToChatCache(room, payload);
    try {
        renderChatMessage(payload);
    } catch (err) {
        // Сбой отрисовки одного сообщения не должен отключать звук уведомления.
        console.error('Не удалось отрисовать новое сообщение:', err, payload);
    }

    // Звук — только для чужих сообщений, свои же мы и так видим, что отправили.
    if (!isOwnMessage) notifyIncomingMessage(payload, room, senderName);
});

// Сервер сообщает, почему сообщение не ушло (например, неверный ник после wh@)
socket.on('chat notice', (text) => { if (text) showToast(String(text)); });

// ---------- Автодополнение @упоминаний в поле ввода чата ----------
// (mentionAutocompleteEl, mentionState и closeMentionAutocomplete объявлены выше,
// рядом с setChatEnabled — см. комментарий там про порядок объявления.)

function renderMentionAutocomplete() {
    if (!mentionAutocompleteEl) return;
    mentionAutocompleteEl.innerHTML = '';
    mentionState.items.forEach((m, idx) => {
        const row = document.createElement('div');
        row.className = 'mention-item' + (idx === mentionState.activeIndex ? ' active' : '');

        const avatar = document.createElement('img');
        avatar.className = 'mention-avatar';
        avatar.src = m.avatar || `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(m.username)}`;
        avatar.alt = '';
        row.appendChild(avatar);

        const nameEl = document.createElement('span');
        nameEl.className = 'mention-name';
        nameEl.style.color = getUserColor(m.username);
        nameEl.textContent = m.username;
        row.appendChild(nameEl);

        const dot = document.createElement('span');
        dot.className = 'mention-status-dot';
        dot.style.background = m.online ? '#3ba55d' : '#6b7280';
        dot.title = m.online ? 'В сети' : 'Не в сети';
        row.appendChild(dot);

        // mousedown, а не click — срабатывает раньше blur поля ввода,
        // иначе список бы закрывался (и терял выбор) до обработки клика.
        row.addEventListener('mousedown', (e) => {
            e.preventDefault();
            applyMention(idx);
        });

        mentionAutocompleteEl.appendChild(row);
    });
    mentionAutocompleteEl.style.display = mentionState.items.length ? 'block' : 'none';
}

// Смотрит на текст перед курсором: если там набирается "@ник" — ищет среди
// участников текущего сервера подходящие варианты (по началу ника) и
// показывает подсказку. Иначе — скрывает её.
function updateMentionAutocomplete() {
    const value = messageInput.value;
    const cursor = messageInput.selectionStart ?? value.length;
    const beforeCursor = value.slice(0, cursor);

    // "@" в начале строки или после пробела/переноса, дальше — без пробелов до курсора.
    // Допускается префикс "wh" (шёпот): wh@ник. "f@" — команда "отметить всех", подсказок ников для неё нет.
    const match = beforeCursor.match(/(^|\s)(wh|f)?@([^\s@]{0,32})$/iu);
    if (!match) { closeMentionAutocomplete(); return; }
    if ((match[2] || '').toLowerCase() === 'f') { closeMentionAutocomplete(); return; }

    const query = match[3];
    const startIndex = cursor - query.length - 1; // позиция символа '@'
    const candidates = getMentionCandidates();
    if (!candidates.length) { closeMentionAutocomplete(); return; }

    const lowerQuery = query.toLowerCase();
    const meLower = (currentUser.username || '').toLowerCase();
    const items = candidates
        .filter(m => m && m.username && m.username.toLowerCase() !== meLower)
        .filter(m => m.username.toLowerCase().startsWith(lowerQuery))
        .sort((a, b) => {
            if (a.online !== b.online) return a.online ? -1 : 1;
            return a.username.localeCompare(b.username, 'ru');
        })
        .slice(0, 8);

    if (!items.length) { closeMentionAutocomplete(); return; }

    const activeIndex = mentionState.active && mentionState.startIndex === startIndex
        ? Math.min(mentionState.activeIndex, items.length - 1)
        : 0;
    mentionState = { active: true, startIndex, query, items, activeIndex };
    renderMentionAutocomplete();
}

// Подставляет выбранный ник вместо набранного "@запроса" и ставит курсор сразу после него.
function applyMention(idx) {
    const item = mentionState.items[idx];
    if (!item) { closeMentionAutocomplete(); return; }

    const value = messageInput.value;
    const before = value.slice(0, mentionState.startIndex);
    const after = value.slice(mentionState.startIndex + 1 + mentionState.query.length);
    const insertion = `@${item.username} `;

    messageInput.value = before + insertion + after;
    autosizeMessageInput();
    const newCursor = (before + insertion).length;
    closeMentionAutocomplete();
    messageInput.focus();
    messageInput.setSelectionRange(newCursor, newCursor);
}

messageInput.addEventListener('input', updateMentionAutocomplete);
messageInput.addEventListener('click', updateMentionAutocomplete);
messageInput.addEventListener('blur', () => {
    // Небольшая задержка, чтобы клик по подсказке (mousedown) успел обработаться раньше закрытия.
    setTimeout(closeMentionAutocomplete, 150);
});

// Поле ввода — textarea: растёт по мере набора, Enter отправляет, Shift+Enter — новая строка.
function autosizeMessageInput() {
    messageInput.style.height = 'auto';
    const borders = messageInput.offsetHeight - messageInput.clientHeight;
    messageInput.style.height = `${messageInput.scrollHeight + borders}px`;
}
messageInput.addEventListener('input', autosizeMessageInput);
window.addEventListener('resize', autosizeMessageInput);

messageInput.addEventListener('keydown', (e) => {
    e.stopPropagation();

    if (mentionState.active) {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            mentionState.activeIndex = (mentionState.activeIndex + 1) % mentionState.items.length;
            renderMentionAutocomplete();
            return;
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            mentionState.activeIndex = (mentionState.activeIndex - 1 + mentionState.items.length) % mentionState.items.length;
            renderMentionAutocomplete();
            return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            applyMention(mentionState.activeIndex);
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            closeMentionAutocomplete();
            return;
        }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) e.preventDefault(); // не вставлять перенос строки при отправке
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && messageInput.value.trim() && !messageInput.disabled) {
        // Позицию меряем ДО отправки: вниз прокручиваем, только если человек и так
        // находится у конца чата. Если он читает историю выше — не трогаем прокрутку.
        const stickToBottom = chatPinnedToBottom || isChatNearBottom();
        const text = messageInput.value.trim();
        const cid = makeClientMessageId();
        const rt = (replyTarget && replyTarget.room === selectedRoom) ? replyTarget : null; // withReply его сбросит
        socket.emit('chat message', withReply({ text, cid }));
        // Шёпот (wh@) сервер может отклонить — его мгновенно не рисуем, ждём ответ сервера.
        if (!/wh@/i.test(text) && !/^\/(geo|гео)(\s|$)/i.test(text)) {
            try { renderPendingMessage({ cid, text, replyTarget: rt }); }
            catch (err) { console.error('Не удалось показать сообщение сразу:', err); }
        }
        messageInput.value = '';
        autosizeMessageInput();
        closeMentionAutocomplete();
        if (stickToBottom) {
            scrollChatToBottom();
            holdChatAnchor({ type: 'bottom' });
        }
    }
});
// Раньше здесь был обработчик 'input', который прокручивал чат вниз уже при первом
// набранном символе. Теперь набор текста прокрутку не меняет — только отправка (см. выше).

// Полноэкранный просмотр фото из чата
window.openImageLightbox = function(url) {
    lightboxImage.src = url;
    imageLightbox.style.display = 'flex';
};

function closeImageLightbox() {
    imageLightbox.style.display = 'none';
    lightboxImage.src = '';
}

lightboxClose.addEventListener('click', closeImageLightbox);
imageLightbox.addEventListener('click', (e) => {
    if (e.target === imageLightbox) closeImageLightbox();
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && imageLightbox.style.display === 'flex') closeImageLightbox();
});

// Своя модалка подтверждения выхода вместо нативного confirm(). Помимо более приятного
// вида, это чинит баг в Electron-приложении: браузерный (синхронный) confirm() блокирует
// рендер-процесс, и последующий location.reload() иногда происходит в состоянии, из которого
// окно не возвращает фокус клавиатуре/мыши — поля ника и пароля после этого визуально есть,
// но недоступны для ввода/клика. Обычный DOM-модал такой проблемы не вызывает.
const logoutBtn = document.getElementById('logout-btn');

async function openLogoutConfirm() {
    const ok = await uiConfirm({ title: 'Выйти из профиля?', text: 'При следующем входе потребуется пароль.', confirmText: 'Выйти', danger: true });
    if (!ok) return;
    clearProfileStorage();
    saveLastRoom(null);
    location.replace('login.html');
}

function closeLogoutConfirm() {
    logoutConfirmModal.style.display = 'none';
}

logoutBtn.addEventListener('click', openLogoutConfirm);
logoutCancelBtn.addEventListener('click', closeLogoutConfirm);
logoutConfirmModal.addEventListener('click', (e) => {
    if (e.target === logoutConfirmModal) closeLogoutConfirm();
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && logoutConfirmModal.style.display === 'flex') closeLogoutConfirm();
});

logoutConfirmBtn.addEventListener('click', () => {
    closeLogoutConfirm();
    clearProfileStorage();
    saveLastRoom(null);
    location.replace('login.html');
});

// Автовход: если профиль уже сохранён в этом браузере — сразу пропускаем экран регистрации.
(async () => {
    const stored = loadProfileFromStorage();
    if (stored && stored.username) {
        currentUser.username = stored.username;
        currentUser.avatar = stored.avatar || '';
        currentUser.displayName = stored.displayName || '';
        currentUser.banner = stored.banner || '';
        currentUser.token = stored.token || null;
        // Автовход: перед запуском продлеваем токен. Если сервер его больше не признаёт (например,
        // истёк срок или аккаунт удалён), честно показываем экран входа с ником, а не делаем вид,
        // что вы в аккаунте, при том что часть настроек без токена не работает.
        if (currentUser.token) {
            const refreshed = await refreshAuthToken();
            if (refreshed === 'invalid') {
                const lastName = currentUser.username;
                currentUser.token = null;
                clearProfileStorage();
                goToLoginPage('Сессия истекла — войдите заново.', lastName);
                return;
            }
        }
        await completeLogin();
        syncThemeFromServer(); // подтягиваем тему, если её поменяли на другом устройстве
    }
})();

// ---------- Профиль: смена ника и аватарки (ссылкой или файлом) ----------

profileAvatarUrlInput.addEventListener('input', () => {
    pendingAvatarFile = null; // ссылку ввели последней — она и победит
    const url = profileAvatarUrlInput.value.trim();
    if (url) profileAvatarPreview.src = url;
});

profileAvatarFileInput.addEventListener('change', () => {
    const file = profileAvatarFileInput.files[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
        uiAlert('Можно загружать только изображения');
        profileAvatarFileInput.value = '';
        return;
    }
    if (file.size > 8 * 1024 * 1024) {
        uiAlert('Файл слишком большой (максимум 8 МБ)');
        profileAvatarFileInput.value = '';
        return;
    }

    pendingAvatarFile = file; // файл выбрали последним — он и победит
    const reader = new FileReader();
    reader.onload = () => { profileAvatarPreview.src = reader.result; };
    reader.readAsDataURL(file);
});

saveProfileBtn.addEventListener('click', async () => {
    const newUsername = profileUsernameInput.value.trim();
    if (!newUsername) {
        uiAlert('Введите никнейм');
        return;
    }

    saveProfileBtn.disabled = true;
    saveProfileBtn.innerText = 'Сохранение...';
    try {
        let newAvatar = currentUser.avatar;

        if (pendingAvatarFile) {
            const formData = new FormData();
            formData.append('image', pendingAvatarFile);
            const res = await fetch('/upload', { method: 'POST', body: formData });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Ошибка загрузки файла');
            newAvatar = data.url;
        } else if (profileAvatarUrlInput.value.trim()) {
            newAvatar = profileAvatarUrlInput.value.trim();
        }

        // Баннер: нарисованный → загружаем как картинку; «Убрать» → пустая строка.
        const newDisplayName = (profileDisplayNameInput ? profileDisplayNameInput.value : '').trim().slice(0, 32);
        let newBanner = currentUser.banner || '';
        if (bannerRemoved) newBanner = '';
        if (pendingBannerBlob) {
            const fd = new FormData();
            fd.append('image', new File([pendingBannerBlob], 'banner.png', { type: 'image/png' }));
            const bres = await fetch('/upload', { method: 'POST', body: fd });
            const bdata = await bres.json().catch(() => ({}));
            if (!bres.ok) throw new Error(bdata.error || 'Не удалось загрузить баннер');
            newBanner = bdata.url;
        }

        // Если это зарегистрированный аккаунт (есть токен) — сначала сохраняем ник/аватарку
        // на сервере. Он же проверит, не занят ли новый ник, и перевыпустит токен.
        if (currentUser.token) {
            const res = await authFetch('/auth/profile', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: newUsername, avatar: newAvatar, displayName: newDisplayName, banner: newBanner })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Не удалось сохранить профиль на сервере');

            currentUser.token = data.token;
            currentUser.username = data.username;
            currentUser.avatar = data.avatar || newAvatar;
            currentUser.displayName = data.displayName !== undefined ? (data.displayName || '') : newDisplayName;
            currentUser.banner = data.banner !== undefined ? (data.banner || '') : newBanner;
        } else {
            currentUser.username = newUsername;
            currentUser.avatar = newAvatar;
            currentUser.displayName = newDisplayName;
            currentUser.banner = newBanner;
        }

        pendingAvatarFile = null;
        resetPendingBanner();
        saveProfileToStorage();

        // Обновляем себя локально сразу, не дожидаясь ответа сервера
        // Только если вы реально в голосовом канале: иначе вас «закидывало» в список ГС, хотя вы не подключены
        if (myPeerId && currentUser.room && connectedUsers[myPeerId]) {
            connectedUsers[myPeerId].username = currentUser.username;
            connectedUsers[myPeerId].avatar = currentUser.avatar;
        }
        updateVoiceUsersList();

        const localWrapName = document.querySelector('#local-video-wrap .video-username');
        if (localWrapName) {
            localWrapName.innerText = `${currentUser.username} (Вы)`;
            localWrapName.style.color = getUserColor(currentUser.username);
        }

        broadcastMyProfile();
        socket.emit('update profile', {
            username: currentUser.username,
            displayName: currentUser.displayName || '',
            banner: currentUser.banner || '',
            activity: currentUser.activity || null,
            avatar: currentUser.avatar,
            token: currentUser.token || null
        });

        settingsModal.style.display = 'none';
    } catch (err) {
        console.error('[Ошибка] Сохранение профиля:', err);
        uiAlert(err.message || 'Не удалось сохранить профиль');
    } finally {
        saveProfileBtn.disabled = false;
        saveProfileBtn.innerText = 'Сохранить профиль';
    }
});
// ---------- Баннер профиля: превью, редактор-рисовалка и карточка профиля ----------
const profileBannerPreview = document.getElementById('profile-banner-preview');
const profileBannerImg = document.getElementById('profile-banner-img');

function resetPendingBanner() {
    if (pendingBannerUrl) { try { URL.revokeObjectURL(pendingBannerUrl); } catch (e) {} }
    pendingBannerBlob = null; pendingBannerUrl = ''; pendingBannerDraft = ''; bannerRemoved = false;
}
function renderBannerPreview() {
    if (!profileBannerPreview || !profileBannerImg) return;
    const src = pendingBannerUrl || (bannerRemoved ? '' : (currentUser.banner || ''));
    profileBannerImg.hidden = !src;
    if (src) profileBannerImg.src = src; else profileBannerImg.removeAttribute('src');
    profileBannerPreview.classList.toggle('has-banner', !!src);
    const rm = document.getElementById('banner-remove-btn');
    if (rm) rm.disabled = !src;
}
// Сохраняет баннер сразу: загружает картинку, записывает в профиль и сообщает остальным.
// blob = null — убрать баннер. Отдельно нажимать «Сохранить профиль» не нужно.
async function saveBannerNow(blob) {
    let url = '';
    if (blob) {
        const fd = new FormData();
        fd.append('image', new File([blob], 'banner.png', { type: 'image/png' }));
        const ures = await fetch('/upload', { method: 'POST', body: fd });
        const udata = await ures.json().catch(() => ({}));
        if (!ures.ok || !udata.url) throw new Error(udata.error || 'Не удалось загрузить баннер');
        url = udata.url;
    }
    if (currentUser.token) {
        const res = await authFetch('/auth/profile', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: currentUser.username, banner: url })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Не удалось сохранить баннер');
        if (data.token) currentUser.token = data.token;
        currentUser.banner = data.banner !== undefined ? (data.banner || '') : url;
    } else {
        currentUser.banner = url;
    }
    saveProfileToStorage();
    broadcastMyProfile();
    if (socket && socket.connected) {
        socket.emit('update profile', {
            username: currentUser.username,
            displayName: currentUser.displayName || '',
            banner: currentUser.banner || '',
            activity: currentUser.activity || null,
            avatar: currentUser.avatar,
            token: currentUser.token || null
        });
    }
    resetPendingBanner();
    renderBannerPreview();
}
document.getElementById('banner-remove-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('banner-remove-btn');
    btn.disabled = true;
    try {
        await saveBannerNow(null);
        showToast('Баннер убран', 3000);
    } catch (err) {
        showToast(err.message || 'Не удалось убрать баннер', 5000);
    } finally {
        renderBannerPreview();
    }
});

// ----- Редактор -----
(function initBannerEditor() {
    const modal = document.getElementById('banner-editor-modal');
    const canvas = document.getElementById('banner-canvas');
    if (!modal || !canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const W = canvas.width, H = canvas.height;
    const colorInput = document.getElementById('be-color');
    const sizeInput = document.getElementById('be-size');
    const sizeLabel = document.getElementById('be-size-label');
    const bgInput = document.getElementById('be-bg');
    const fillShapeChk = document.getElementById('be-fill-shape');
    const undoBtn = document.getElementById('be-undo');
    const redoBtn = document.getElementById('be-redo');
    const wrap = canvas.parentElement;

    let tool = 'brush', color = colorInput.value, size = +sizeInput.value, bg = bgInput.value;
    let drawing = false, startPt = null, lastPt = null, snapshot = null, textBox = null;
    let undoStack = [], redoStack = [];

    function setBg(c) { bg = c; canvas.style.background = c; bgInput.value = c; }
    function pushHistory() {
        undoStack.push({ img: ctx.getImageData(0, 0, W, H), bg });
        if (undoStack.length > 40) undoStack.shift();
        redoStack = [];
        syncHistoryBtns();
    }
    function syncHistoryBtns() { undoBtn.disabled = undoStack.length <= 1; redoBtn.disabled = !redoStack.length; }
    function restore(entry) { ctx.putImageData(entry.img, 0, 0); setBg(entry.bg); }
    function undo() { if (undoStack.length <= 1) return; redoStack.push(undoStack.pop()); restore(undoStack[undoStack.length - 1]); syncHistoryBtns(); }
    function redo() { if (!redoStack.length) return; const e = redoStack.pop(); undoStack.push(e); restore(e); syncHistoryBtns(); }

    function pt(e) {
        const r = canvas.getBoundingClientRect();
        return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
    }
    function hexToRgba(hex) {
        const h = hex.replace('#', '');
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 255];
    }
    function setupStroke(erase) {
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.lineWidth = size; ctx.strokeStyle = color; ctx.fillStyle = color;
        ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    }

    function floodFill(x, y, rgba) {
        x = Math.floor(x); y = Math.floor(y);
        const img = ctx.getImageData(0, 0, W, H), d = img.data;
        const idx = (x, y) => (y * W + x) * 4;
        const i0 = idx(x, y);
        const target = [d[i0], d[i0 + 1], d[i0 + 2], d[i0 + 3]];
        if (target.every((v, k) => v === rgba[k])) return;
        const tol = 48;
        const match = (i) => Math.abs(d[i] - target[0]) <= tol && Math.abs(d[i + 1] - target[1]) <= tol &&
            Math.abs(d[i + 2] - target[2]) <= tol && Math.abs(d[i + 3] - target[3]) <= tol;
        const stack = [[x, y]];
        const seen = new Uint8Array(W * H);
        while (stack.length) {
            let [cx, cy] = stack.pop();
            while (cy >= 0 && !seen[cy * W + cx] && match(idx(cx, cy))) cy--;
            cy++;
            let left = false, right = false;
            while (cy < H && !seen[cy * W + cx] && match(idx(cx, cy))) {
                const i = idx(cx, cy);
                d[i] = rgba[0]; d[i + 1] = rgba[1]; d[i + 2] = rgba[2]; d[i + 3] = rgba[3];
                seen[cy * W + cx] = 1;
                if (cx > 0) { const m = !seen[cy * W + cx - 1] && match(idx(cx - 1, cy)); if (m && !left) { stack.push([cx - 1, cy]); left = true; } else if (!m) left = false; }
                if (cx < W - 1) { const m = !seen[cy * W + cx + 1] && match(idx(cx + 1, cy)); if (m && !right) { stack.push([cx + 1, cy]); right = true; } else if (!m) right = false; }
                cy++;
            }
        }
        ctx.putImageData(img, 0, 0);
    }

    function drawShape(a, b, shiftKey) {
        setupStroke(false);
        if (tool === 'line') {
            let { x, y } = b;
            if (shiftKey) { // с Shift — строго горизонталь/вертикаль/45°
                const dx = b.x - a.x, dy = b.y - a.y, ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(dx, dy);
                x = a.x + Math.cos(ang) * len; y = a.y + Math.sin(ang) * len;
            }
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(x, y); ctx.stroke();
        } else if (tool === 'rect') {
            let w = b.x - a.x, h = b.y - a.y;
            if (shiftKey) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
            if (fillShapeChk.checked) ctx.fillRect(a.x, a.y, w, h); else ctx.strokeRect(a.x, a.y, w, h);
        } else if (tool === 'ellipse') {
            let w = b.x - a.x, h = b.y - a.y;
            if (shiftKey) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
            ctx.beginPath(); ctx.ellipse(a.x + w / 2, a.y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
            if (fillShapeChk.checked) ctx.fill(); else ctx.stroke();
        }
    }

    function commitText(value, at) {
        value = (value || '').trim();
        if (!value) return;
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = color;
        ctx.font = `700 ${Math.max(14, size * 3)}px system-ui, "Segoe UI", sans-serif`;
        ctx.textBaseline = 'top';
        ctx.fillText(value, at.x, at.y);
        pushHistory();
    }
    function closeTextBox(commit) {
        if (!textBox) return;
        const { el, at } = textBox;
        textBox = null;
        const v = el.value;
        el.remove();
        if (commit) commitText(v, at);
    }
    function openTextBox(at) {
        closeTextBox(true);
        const r = canvas.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
        const el = document.createElement('input');
        el.type = 'text'; el.className = 'be-text-input'; el.maxLength = 60; el.placeholder = 'Текст…';
        el.style.left = (r.left - wr.left + at.x * (r.width / W)) + 'px';
        el.style.top = (r.top - wr.top + at.y * (r.height / H)) + 'px';
        el.style.color = color;
        el.style.fontSize = Math.max(14, size * 3) * (r.width / W) + 'px';
        el.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') { ev.preventDefault(); closeTextBox(true); }
            else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeTextBox(false); }
        });
        el.addEventListener('blur', () => setTimeout(() => closeTextBox(true), 0));
        wrap.appendChild(el);
        textBox = { el, at };
        setTimeout(() => el.focus(), 0);
    }

    canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const p = pt(e);
        if (tool === 'text') { e.preventDefault(); openTextBox(p); return; }
        closeTextBox(true);
        if (tool === 'picker') {
            const px = ctx.getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1).data;
            const hex = px[3] < 8 ? bg : '#' + [px[0], px[1], px[2]].map(v => v.toString(16).padStart(2, '0')).join('');
            color = hex; colorInput.value = hex; syncSwatches();
            return;
        }
        if (tool === 'fill') {
            // Заливка пустой (прозрачной) области красит фон-слой; чтобы заливать «поверх фона», красим пиксели.
            floodFill(p.x, p.y, hexToRgba(color));
            pushHistory();
            return;
        }
        drawing = true; startPt = p; lastPt = p;
        canvas.setPointerCapture(e.pointerId);
        if (tool === 'brush' || tool === 'eraser') {
            setupStroke(tool === 'eraser');
            ctx.beginPath(); ctx.arc(p.x, p.y, size / 2, 0, Math.PI * 2);
            ctx.fillStyle = color; ctx.fill();
        } else {
            snapshot = ctx.getImageData(0, 0, W, H);
        }
    });
    canvas.addEventListener('pointermove', (e) => {
        if (!drawing) return;
        const p = pt(e);
        if (tool === 'brush' || tool === 'eraser') {
            setupStroke(tool === 'eraser');
            ctx.beginPath(); ctx.moveTo(lastPt.x, lastPt.y); ctx.lineTo(p.x, p.y); ctx.stroke();
            lastPt = p;
        } else if (snapshot) {
            ctx.putImageData(snapshot, 0, 0);
            drawShape(startPt, p, e.shiftKey);
        }
    });
    function endDraw() {
        if (!drawing) return;
        drawing = false; snapshot = null;
        ctx.globalCompositeOperation = 'source-over';
        pushHistory();
    }
    canvas.addEventListener('pointerup', endDraw);
    canvas.addEventListener('pointercancel', endDraw);

    // Инструменты и параметры
    function syncSwatches() {
        modal.querySelectorAll('.be-swatch').forEach(b => b.classList.toggle('active', b.dataset.color.toLowerCase() === color.toLowerCase()));
    }
    modal.querySelectorAll('.be-tool').forEach(b => b.addEventListener('click', () => {
        closeTextBox(true);
        tool = b.dataset.tool;
        modal.querySelectorAll('.be-tool').forEach(x => x.classList.toggle('active', x === b));
        canvas.style.cursor = tool === 'picker' ? 'copy' : tool === 'text' ? 'text' : 'crosshair';
        modal.querySelector('.be-fill-shape-wrap').style.visibility = (tool === 'rect' || tool === 'ellipse') ? 'visible' : 'hidden';
    }));
    modal.querySelectorAll('.be-swatch').forEach(b => b.addEventListener('click', () => {
        color = b.dataset.color; colorInput.value = color; syncSwatches();
        if (tool === 'eraser' || tool === 'picker') modal.querySelector('.be-tool[data-tool="brush"]').click();
    }));
    colorInput.addEventListener('input', () => { color = colorInput.value; syncSwatches(); });
    sizeInput.addEventListener('input', () => { size = +sizeInput.value; sizeLabel.textContent = size + ' px'; });
    bgInput.addEventListener('change', () => { setBg(bgInput.value); pushHistory(); });
    undoBtn.addEventListener('click', undo);
    redoBtn.addEventListener('click', redo);
    document.getElementById('be-clear').addEventListener('click', () => {
        closeTextBox(false);
        ctx.clearRect(0, 0, W, H); pushHistory();
    });

    function loadImageOntoCanvas(src) {
        return new Promise((resolve) => {
            if (!src) return resolve(false);
            const img = new Image();
            if (!/^data:|^blob:/.test(src)) img.crossOrigin = 'anonymous';
            img.onload = () => {
                try {
                    ctx.clearRect(0, 0, W, H);
                    ctx.drawImage(img, 0, 0, W, H);
                    ctx.getImageData(0, 0, 1, 1); // бросит ошибку, если холст «испачкан» чужим источником
                    resolve(true);
                } catch (err) { ctx.clearRect(0, 0, W, H); resolve(false); }
            };
            img.onerror = () => resolve(false);
            img.src = src;
        });
    }

    async function openEditor() {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, W, H);
        undoStack = []; redoStack = [];
        setBg('#1b1d24');
        const loaded = await loadImageOntoCanvas(pendingBannerDraft || (!bannerRemoved && currentUser.banner) || '');
        if (loaded && !pendingBannerDraft) setBg('#1b1d24');
        pushHistory();
        modal.querySelector('.be-tool[data-tool="brush"]').click();
        syncSwatches();
        modal.style.display = 'flex';
    }
    function closeEditor() {
        closeTextBox(false);
        modal.style.display = 'none';
        modal.querySelector('.be-confirm')?.remove();
    }
    // Есть ли несохранённый рисунок: что-то нарисовано (история длиннее исходного снимка) или набирается текст
    function editorDirty() { return undoStack.length > 1 || !!textBox; }
    let closeAsking = false;
    async function requestClose() {
        if (closeAsking) return;
        if (!editorDirty()) { closeEditor(); return; }
        closeAsking = true;
        // Единый вид подтверждений — ui-notify.js
        const ok = await uiConfirm({ title: 'Выйти без сохранения?', text: 'Нарисованный баннер не будет сохранён.', confirmText: 'Выйти', cancelText: 'Остаться', danger: true });
        closeAsking = false;
        if (ok) closeEditor();
    }

    document.getElementById('banner-draw-btn')?.addEventListener('click', openEditor);
    document.getElementById('be-cancel').addEventListener('click', requestClose);
    document.getElementById('be-apply').addEventListener('click', () => {
        closeTextBox(true);
        // Итог = фон + рисунок, склеенные в одну картинку
        const out = document.createElement('canvas');
        out.width = W; out.height = H;
        const octx = out.getContext('2d');
        octx.fillStyle = bg; octx.fillRect(0, 0, W, H);
        octx.drawImage(canvas, 0, 0);
        const applyBtn = document.getElementById('be-apply');
        out.toBlob(async (blob) => {
            if (!blob) { showToast('Не удалось сохранить рисунок'); return; }
            applyBtn.disabled = true;
            const label = applyBtn.textContent;
            applyBtn.textContent = 'Сохраняем…';
            try {
                await saveBannerNow(blob);
                closeEditor();
                showToast('Баннер сохранён', 3000);
            } catch (err) {
                // не вышло — оставляем рисунок в редакторе, чтобы не потерять
                showToast((err && err.message) || 'Не удалось сохранить баннер', 6000);
            } finally {
                applyBtn.disabled = false;
                applyBtn.textContent = label;
            }
        }, 'image/png');
    });
    modal.addEventListener('keydown', (e) => {
        if (e.target && e.target.tagName === 'INPUT' && e.target.type === 'text') return;
        const k = e.key.toLowerCase();
        if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
        else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
        else if (k === 'escape') { requestClose(); }
    });
    modal.tabIndex = -1;
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) requestClose(); });
    // горячие клавиши ловим, когда редактор открыт
    document.addEventListener('keydown', (e) => {
        if (modal.style.display === 'flex' && !modal.contains(document.activeElement)) modal.focus();
    });
})();

// ----- Карточка профиля -----
let profileCardEl = null;
const profileFetchTried = new Set();
function closeProfileCard() { if (profileCardEl) { profileCardEl.remove(); profileCardEl = null; } }
function openProfileCard(username, avatarUrl, opts) {
    if (!username) return;
    closeProfileCard();
    const popAnchor = opts && opts.anchor ? opts.anchor : null;
    const isSelf = profileKey(username) === profileKey(currentUser.username);
    const avatar = (isSelf ? currentUser.avatar : avatarUrl) || `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(username)}`;
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay profile-card-overlay';
    overlay.style.display = 'flex';
    overlay.innerHTML = `
        <div class="modal-card profile-card fade-in" role="dialog" aria-label="Профиль">
            <div class="pc-banner" style="--pc-color:${getUserColor(username)}"><img class="pc-banner-img" alt="" hidden></div>
            <img class="pc-avatar" alt="" src="${escapeHtml(avatar)}">
            <div class="pc-body">
                <div class="pc-name"></div>
                <div class="pc-username">@${escapeHtml(username)}</div>
                <div class="pc-activity" hidden></div>
                <div class="pc-recent" hidden></div>
            </div>
        </div>`;
    let root = overlay;
    const fill = () => {
        const prof = getProfileData(username);
        root.querySelector('.pc-name').textContent = (prof.displayName && prof.displayName.trim()) || username;
        const bi = root.querySelector('.pc-banner-img');
        if (prof.banner) { bi.src = prof.banner; bi.hidden = false; } else { bi.hidden = true; }
        root.querySelector('.pc-banner').classList.toggle('has-banner', !!prof.banner);
        const actEl = root.querySelector('.pc-activity');
        if (prof.activity && prof.activity.name) {
            actEl.hidden = false;
            actEl.innerHTML = `<span class="pc-act-label">Играет</span><b>${escapeHtml(prof.activity.name)}</b><span class="pc-act-time">${escapeHtml(formatActivityElapsed(prof.activity.since))}</span>`;
        } else { actEl.hidden = true; actEl.textContent = ''; }
        const recEl = root.querySelector('.pc-recent');
        const recent = (prof.recent || []).filter(n => !(prof.activity && prof.activity.name === n)).slice(0, 5);
        if (recent.length) {
            recEl.hidden = false;
            recEl.innerHTML = `<span class="pc-act-label">Недавно играл</span>` + recent.map(n => `<span class="pc-chip">${escapeHtml(n)}</span>`).join('');
        } else { recEl.hidden = true; recEl.textContent = ''; }
    };
    fill();
    overlay._user = username; overlay._fill = fill;
    if (popAnchor) {
        // Всплывающая карточка рядом с ником/аватаркой (по наведению), без затемнения экрана
        const card = overlay.querySelector('.profile-card');
        card.classList.add('profile-popover');
        card._user = username; card._fill = fill; card._anchor = popAnchor;
        card._pinned = !!(opts && opts.pinned);
        root = card;
        card.style.visibility = 'hidden';
        document.body.appendChild(card);
        const r = popAnchor.getBoundingClientRect();
        const w = card.offsetWidth, h = card.offsetHeight, m = 8;
        let x = r.left;
        if (x + w > innerWidth - m) x = r.right - w;
        x = Math.max(m, Math.min(x, innerWidth - w - m));
        let y = r.bottom + 8, below = true;
        if (y + h > innerHeight - m) { y = r.top - h - 8; below = false; }
        y = Math.max(m, Math.min(y, innerHeight - h - m));
        card.style.left = x + 'px';
        card.style.top = y + 'px';
        card.style.setProperty('--pc-oy', below ? '0%' : '100%');
        card.style.visibility = '';
        profileCardEl = card;
    } else {
        overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeProfileCard(); });
        document.body.appendChild(overlay);
        profileCardEl = overlay;
    }

    // Если о человеке ничего не знаем — один раз пробуем спросить сервер (необязательный эндпоинт).
    const known = getProfileData(username);
    if (!isSelf && !known.banner && !known.displayName && !profileFetchTried.has(profileKey(username))) {
        profileFetchTried.add(profileKey(username));
        fetch('/api/profile/' + encodeURIComponent(username)).then(r => r.ok ? r.json() : null).then(data => {
            if (!data) return;
            rememberProfile(username, { displayName: data.displayName || '', banner: data.banner || '' });
            if (profileCardEl === root) fill();
            if (currentUser.room) updateVoiceUsersList();
        }).catch(() => {});
    }
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && profileCardEl) closeProfileCard(); });

// ---------- Смена пароля ----------
const changePasswordBtn = document.getElementById('change-password-btn');
const changePasswordModal = document.getElementById('change-password-modal');
function updatePasswordGroup() {
    const group = document.getElementById('password-group');
    if (!group) return;
    const hasAccount = !!currentUser.token;
    if (changePasswordBtn) changePasswordBtn.disabled = !hasAccount;
    const hint = document.getElementById('password-hint');
    if (hint) hint.textContent = hasAccount ? 'Нужно знать текущий пароль.' : 'Пароль есть только у зарегистрированного аккаунта.';
}
function showPasswordError(msg) {
    const el = document.getElementById('cp-error');
    if (!el) return;
    el.textContent = msg || '';
    el.style.display = msg ? 'block' : 'none';
}
function closeChangePassword() {
    if (!changePasswordModal) return;
    changePasswordModal.style.display = 'none';
    ['cp-current', 'cp-new', 'cp-repeat'].forEach(id => { const i = document.getElementById(id); if (i) i.value = ''; });
    showPasswordError('');
}
changePasswordBtn?.addEventListener('click', () => {
    if (!currentUser.token) { showToast('Сменить пароль можно только в зарегистрированном аккаунте'); return; }
    showPasswordError('');
    changePasswordModal.style.display = 'flex';
    setTimeout(() => document.getElementById('cp-current')?.focus(), 0);
});
document.getElementById('cp-cancel')?.addEventListener('click', closeChangePassword);
changePasswordModal?.addEventListener('mousedown', (e) => { if (e.target === changePasswordModal) closeChangePassword(); });
changePasswordModal?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeChangePassword();
    if (e.key === 'Enter') { e.preventDefault(); document.getElementById('cp-save').click(); }
});
document.getElementById('cp-save')?.addEventListener('click', async () => {
    const cur = document.getElementById('cp-current').value;
    const next = document.getElementById('cp-new').value;
    const rep2 = document.getElementById('cp-repeat').value;
    if (!cur) return showPasswordError('Введите текущий пароль');
    if (next.length < 6) return showPasswordError('Новый пароль — минимум 6 символов');
    if (next === cur) return showPasswordError('Новый пароль совпадает со старым');
    if (next !== rep2) return showPasswordError('Новые пароли не совпадают');
    const btn = document.getElementById('cp-save');
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Сохраняем…';
    try {
        const res = await authFetch('/auth/password', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword: cur, newPassword: next })
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 404 || res.status === 405) throw new Error('Сервер пока не поддерживает смену пароля');
        if (!res.ok) throw new Error(data.error || 'Не удалось сменить пароль');
        if (data.token) { currentUser.token = data.token; saveProfileToStorage(); }
        closeChangePassword();
        showToast('Пароль изменён', 4000);
    } catch (err) {
        showPasswordError(err.message || 'Не удалось сменить пароль');
    } finally {
        btn.disabled = false;
        btn.textContent = label;
    }
});
document.getElementById('profile-view-self-btn')?.addEventListener('click', () => {
    openProfileCard(currentUser.username, currentUser.avatar);
});

// ---------- Игровая активность («Играет в …», как в Discord) ----------
// Автоопределение: раз в 15 секунд спрашиваем у приложения список запущенных процессов
// (команда get_running_processes) и ищем среди них известные игры. В браузере (не в приложении)
// определять нечего. В сеть уходит только название игры и время начала.
const ACTIVITY_ENABLED_KEY = 'mute:activityEnabled';
const ACTIVITY_RECENT_KEY = 'mute:activityRecent';
const ACTIVITY_CUSTOM_KEY = 'mute:activityCustomGames';
const ACTIVITY_HIDDEN_KEY = 'mute:activityHiddenGames';
const ACTIVITY_DEFAULT_GAMES = {
    'cs2.exe': 'Counter-Strike 2', 'dota2.exe': 'Dota 2', 'valorant-win64-shipping.exe': 'VALORANT',
    'fortniteclient-win64-shipping.exe': 'Fortnite', 'gta5.exe': 'Grand Theft Auto V', 'rdr2.exe': 'Red Dead Redemption 2',
    'rocketleague.exe': 'Rocket League', 'r5apex.exe': 'Apex Legends', 'overwatch.exe': 'Overwatch 2',
    'league of legends.exe': 'League of Legends', 'rustclient.exe': 'Rust', 'tslgame.exe': 'PUBG',
    'destiny2.exe': 'Destiny 2', 'eldenring.exe': 'ELDEN RING', 'cyberpunk2077.exe': 'Cyberpunk 2077',
    'warframe.x64.exe': 'Warframe', 'rainbowsix.exe': 'Rainbow Six Siege', 'terraria.exe': 'Terraria',
    'stardew valley.exe': 'Stardew Valley', 'witcher3.exe': 'The Witcher 3', 'robloxplayerbeta.exe': 'Roblox',
    'minecraft.windows.exe': 'Minecraft', 'vrchat.exe': 'VRChat', 'among us.exe': 'Among Us',
    'helldivers2.exe': 'Helldivers 2', 'bg3.exe': "Baldur's Gate 3", 'genshinimpact.exe': 'Genshin Impact',
    'hollow knight.exe': 'Hollow Knight', 'palworld-win64-shipping.exe': 'Palworld', 'left4dead2.exe': 'Left 4 Dead 2',
    'hl2.exe': 'Half-Life 2 / Source', 'csgo.exe': 'Counter-Strike: GO', 'tf_win64.exe': 'Team Fortress 2',
    'wow.exe': 'World of Warcraft', 'diablo iv.exe': 'Diablo IV', 'starfield.exe': 'Starfield',
    'sekiro.exe': 'Sekiro', 'hades.exe': 'Hades', 'celeste.exe': 'Celeste', 'factorio.exe': 'Factorio',
    'valheim.exe': 'Valheim', 'lethal company.exe': 'Lethal Company', 'phasmophobia.exe': 'Phasmophobia',
    'fivem.exe': 'FiveM', 'eurotrucks2.exe': 'Euro Truck Simulator 2', 'forzahorizon5.exe': 'Forza Horizon 5',
    'deadbydaylight-win64-shipping.exe': 'Dead by Daylight', 'subnautica.exe': 'Subnautica', '7daystodie.exe': '7 Days to Die',
    'escapefromtarkov.exe': 'Escape from Tarkov', 'beamng.drive.x64.exe': 'BeamNG.drive', 'osu!.exe': 'osu!',
    'squadgame.exe': 'Squad', 'shootergame.exe': 'ARK: Survival'
};
let activityAutoCurrent = null;       // { name, since } из автоопределения
let launcherScanUnavailable = false;  // в установленной версии приложения нет команды get_launcher_games
let activityUnavailable = false;      // команда get_running_processes недоступна
let activityLastError = '';           // текст ошибки от приложения — показываем в настройках
let activityRetryAt = 0;              // когда можно снова попробовать после ошибки
let activityAppVersion = '';
let activitySentKey = null;           // что мы уже сообщили серверу (чтобы не слать одно и то же)
let activityTimer = null;

function sanitizeActivity(a) {
    if (!a || typeof a !== 'object') return null;
    const name = typeof a.name === 'string' ? a.name.trim().slice(0, 48) : '';
    if (!name) return null;
    const since = Number(a.since);
    return { name, since: Number.isFinite(since) && since > 0 ? since : Date.now() };
}
function sanitizeRecent(r) {
    if (!Array.isArray(r)) return [];
    return r.filter(n => typeof n === 'string' && n.trim()).map(n => n.trim().slice(0, 48)).slice(0, 5);
}
function activityEnabled() { try { return localStorage.getItem(ACTIVITY_ENABLED_KEY) !== '0'; } catch (e) { return true; } }
function getRecentGames() {
    try { const a = JSON.parse(localStorage.getItem(ACTIVITY_RECENT_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function getRecentGameNames() { return getRecentGames().map(g => g.name).slice(0, 5); }
function pushRecentGame(name) {
    if (!name) return;
    const list = getRecentGames().filter(g => g.name !== name);
    list.unshift({ name, at: Date.now() });
    try { localStorage.setItem(ACTIVITY_RECENT_KEY, JSON.stringify(list.slice(0, 8))); } catch (e) {}
}
function formatActivityElapsed(since) {
    const mins = Math.max(0, Math.floor((Date.now() - (since || Date.now())) / 60000));
    if (mins < 1) return 'только что';
    if (mins < 60) return mins + ' мин';
    const h = Math.floor(mins / 60), m = mins % 60;
    return h + ' ч' + (m ? ' ' + m + ' мин' : '');
}
function getCustomGames() {
    try {
        const o = JSON.parse(localStorage.getItem(ACTIVITY_CUSTOM_KEY) || '{}');
        return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
    } catch (e) { return {}; }
}
function setCustomGames(o) { try { localStorage.setItem(ACTIVITY_CUSTOM_KEY, JSON.stringify(o)); } catch (e) {} }
function customGamesToText(o) { return Object.keys(o).map(k => k + ' = ' + o[k]).join('\n'); }
function parseCustomGames(text) {
    const out = {};
    String(text || '').split(/\r?\n/).forEach(line => {
        const i = line.indexOf('=');
        if (i < 1) return;
        let exe = line.slice(0, i).trim().toLowerCase();
        const name = line.slice(i + 1).trim().slice(0, 48);
        if (!exe || !name) return;
        if (!/\.exe$/.test(exe)) exe += '.exe';
        out[exe] = name;
    });
    return out;
}
// Скрытые игры: не попадают в профиль, сравнение без учёта регистра
function getHiddenGames() {
    try { const a = JSON.parse(localStorage.getItem(ACTIVITY_HIDDEN_KEY) || '[]'); return Array.isArray(a) ? a.filter(n => typeof n === 'string' && n.trim()) : []; } catch (e) { return []; }
}
function setHiddenGames(list) { try { localStorage.setItem(ACTIVITY_HIDDEN_KEY, JSON.stringify(list.slice(0, 100))); } catch (e) {} }
function isGameHidden(name) {
    const n = String(name || '').trim().toLowerCase();
    return !!n && getHiddenGames().some(h => h.trim().toLowerCase() === n);
}
function hideGame(name) {
    const n = String(name || '').trim().slice(0, 48);
    if (!n || isGameHidden(n)) return;
    setHiddenGames(getHiddenGames().concat(n));
}
function unhideGame(name) {
    const n = String(name || '').trim().toLowerCase();
    setHiddenGames(getHiddenGames().filter(h => h.trim().toLowerCase() !== n));
}
function renderHiddenGames() {
    const list = document.getElementById('activity-hidden-list');
    if (list) {
        list.textContent = '';
        const hidden = getHiddenGames();
        if (!hidden.length) { const e = document.createElement('span'); e.className = 'profile-hint'; e.textContent = 'Скрытых игр нет.'; list.appendChild(e); }
        hidden.forEach(n => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'pc-chip';
            b.style.cssText = 'cursor:pointer;border:0;color:inherit;';
            b.title = 'Показывать снова';
            b.textContent = n + ' ✕';
            b.addEventListener('click', () => { unhideGame(n); renderHiddenGames(); detectActivity(); });
            list.appendChild(b);
        });
    }
    const cur = document.getElementById('activity-hide-current');
    if (cur) {
        const a = currentUser && currentUser.activity;
        cur.hidden = !a;
        if (a) cur.textContent = 'Скрыть «' + a.name + '»';
    }
}
// Свои игры имеют приоритет над встроенным списком
function getKnownGames() { return Object.assign({}, ACTIVITY_DEFAULT_GAMES, getCustomGames()); }

// Сообщаем серверу текущую игру. Вызывается и при смене, и на каждом тике, и после переподключения:
// раньше, если игра находилась до подключения сокета, сервер о ней так и не узнавал.
function syncActivityToServer() {
    if (typeof socket === 'undefined' || !socket || !socket.connected) return;
    const act = currentUser.activity || null;
    const key = act ? act.name + '|' + act.since : '';
    if (key === activitySentKey) return;
    activitySentKey = key;
    socket.emit('update activity', { activity: act });
}
function setCurrentActivity(next) {
    const prev = currentUser.activity;
    if ((prev && prev.name) !== (next && next.name)) {
        currentUser.activity = next;
        if (next) pushRecentGame(next.name);
        broadcastMyProfile();
        if (currentUser.room) updateVoiceUsersList();
    }
    syncActivityToServer();
    renderActivityStatus();
}
async function detectActivity() {
    let next = null;
    if (activityEnabled()) {
        const t = window.__TAURI__;
        if (activityUnavailable && Date.now() >= activityRetryAt) activityUnavailable = false; // повторная попытка раз в минуту
        if (t && t.core && !activityUnavailable) {
            try {
                const procs = await t.core.invoke('get_running_processes');
                const known = getKnownGames();
                let found = '';
                for (const p of (procs || [])) { const n = known[String(p).toLowerCase()]; if (n && !isGameHidden(n)) { found = n; break; } }
                // Игры нет в списке — ищем любые игры по папкам лаунчеров (Steam, Epic, GOG…), нужна новая сборка приложения
                if (!found && !launcherScanUnavailable) {
                    try {
                        const lg = (await t.core.invoke('get_launcher_games') || []).filter(g => g && g[1] && !isGameHidden(g[1]));
                        if (Array.isArray(lg) && lg.length) {
                            const keep = activityAutoCurrent && lg.find(g => g && g[1] === activityAutoCurrent.name);
                            const g = keep || lg[0];
                            if (g && g[1]) found = String(g[1]).trim().slice(0, 48);
                        }
                    } catch (e) { launcherScanUnavailable = true; }
                }
                if (found) {
                    if (!activityAutoCurrent || activityAutoCurrent.name !== found) activityAutoCurrent = { name: found, since: Date.now() };
                    next = activityAutoCurrent;
                } else activityAutoCurrent = null;
                activityLastError = '';
            } catch (e) {
                activityUnavailable = true; // команда недоступна — пробуем ещё раз через минуту
                activityRetryAt = Date.now() + 60000;
                activityLastError = String((e && e.message) || e || '');
                activityAutoCurrent = null;
                console.warn('[Игры] get_running_processes:', e);
                if (!activityAppVersion) {
                    try { activityAppVersion = String(await t.core.invoke('app_version')); } catch (e2) { activityAppVersion = '?'; }
                }
            }
        }
    } else {
        activityAutoCurrent = null;
    }
    setCurrentActivity(next);
}
function renderActivityStatus() {
    const el = document.getElementById('activity-status');
    if (!el) return;
    const t = window.__TAURI__;
    let text;
    if (!activityEnabled()) text = 'Выключено — другие не видят, во что вы играете.';
    else if (currentUser.activity) text = `Сейчас: ${currentUser.activity.name} · ${formatActivityElapsed(currentUser.activity.since)}`;
    else if (!(t && t.core)) text = 'Игры определяются автоматически, но только в приложении.';
    else if (activityUnavailable) {
        const err = activityLastError;
        let why;
        if (/not found|unknown command|no such command|not registered/i.test(err)) why = 'в установленной версии приложения ещё нет этой команды — нужно установить новую сборку';
        else if (/not allowed|permission|denied|forbidden|acl/i.test(err)) why = 'команде не хватает разрешения (capabilities) в приложении';
        else why = err || 'неизвестная ошибка';
        text = `Автоопределение недоступно: ${why}.` + (activityAppVersion ? ` Версия приложения: ${activityAppVersion}.` : '');
    }
    else text = 'Запущенных игр из списка не найдено.';
    el.textContent = text;
    renderHiddenGames();
}
function startActivityLoop() {
    if (activityTimer) return;
    detectActivity();
    activityTimer = setInterval(detectActivity, 15000);
}
document.addEventListener('DOMContentLoaded', () => {
    const chk = document.getElementById('activity-enabled');
    if (chk) {
        chk.checked = activityEnabled();
        chk.addEventListener('change', () => {
            try { localStorage.setItem(ACTIVITY_ENABLED_KEY, chk.checked ? '1' : '0'); } catch (e) {}
            activityAutoCurrent = null;
            detectActivity();
        });
    }
    const hideInput = document.getElementById('activity-hide-input');
    const doHide = (name) => { hideGame(name); if (hideInput) hideInput.value = ''; activityAutoCurrent = null; detectActivity(); renderHiddenGames(); };
    document.getElementById('activity-hide-add')?.addEventListener('click', () => doHide(hideInput && hideInput.value));
    hideInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doHide(hideInput.value); } });
    document.getElementById('activity-hide-current')?.addEventListener('click', () => {
        const a = currentUser && currentUser.activity;
        if (a) doHide(a.name);
    });
    renderHiddenGames();
    const customTa = document.getElementById('activity-custom');
    const pickList = document.getElementById('activity-pick-list');
    if (customTa) customTa.value = customGamesToText(getCustomGames());
    document.getElementById('activity-save-btn')?.addEventListener('click', () => {
        setCustomGames(parseCustomGames(customTa.value));
        customTa.value = customGamesToText(getCustomGames());
        activityAutoCurrent = null;
        detectActivity();
        showToast('Список игр сохранён', 2500);
    });
    document.getElementById('activity-pick-btn')?.addEventListener('click', async () => {
        const t = window.__TAURI__;
        if (!pickList) return;
        pickList.textContent = '';
        if (!(t && t.core)) { pickList.textContent = 'Доступно только в приложении.'; return; }
        try {
            const SKIP = /^(svchost|system|registry|idle|csrss|wininit|winlogon|services|lsass|smss|dwm|explorer|conhost|fontdrvhost|taskhostw|sihost|ctfmon|searchhost|runtimebroker|textinputhost|shellexperiencehost|startmenuexperiencehost|backgroundtaskhost|audiodg|spoolsv|wudfhost|dllhost|msedge|msedgewebview2|chrome|firefox|opera|brave|discord|telegram|steam|steamwebhelper|epicgameslauncher|mute|code|cmd|powershell|taskmgr|searchindexer|securityhealthsystray|onedrive|nvcontainer|nvidia.*|rtkaudu.*|amd.*|radeon.*)\.exe$/i;
            const known = getKnownGames();
            const procs = (await t.core.invoke('get_running_processes') || [])
                .map(p => String(p).toLowerCase())
                .filter(p => p.endsWith('.exe') && !SKIP.test(p) && !known[p]);
            if (!procs.length) { pickList.textContent = 'Новых процессов не найдено.'; return; }
            procs.forEach(exe => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'pc-chip';
                b.style.cssText = 'cursor:pointer;border:0;color:inherit;';
                b.textContent = exe;
                b.addEventListener('click', async () => {
                    const base = exe.replace(/\.exe$/, '');
                    const name = await uiPrompt({ title: 'Название игры', text: 'Как показывать ' + exe + ' в статусе', value: base, maxLength: 48, confirmText: 'Добавить' });
                    if (!name) return;
                    const o = getCustomGames(); o[exe] = name.slice(0, 48);
                    setCustomGames(o);
                    customTa.value = customGamesToText(o);
                    b.remove();
                    activityAutoCurrent = null;
                    detectActivity();
                });
                pickList.appendChild(b);
            });
        } catch (e) { pickList.textContent = 'Не удалось получить процессы: ' + ((e && e.message) || e); }
    });
    renderActivityStatus();
    startActivityLoop();
    // после (пере)подключения сокета сервер про нашу игру ещё не знает — сообщаем заново
    if (typeof socket !== 'undefined' && socket) {
        socket.on('connect', () => { activitySentKey = null; syncActivityToServer(); });
    }
});

// ---------- Изменение размера панелей перетаскиванием (как в Discord) ----------
function makeColumnResizable(resizerEl, targetEl, { min, max, storageKey, invert = false, onResize = null }) {
    if (!resizerEl || !targetEl) return;

    // Восстанавливаем сохранённую ширину
    const saved = localStorage.getItem(storageKey);
    if (saved) {
        const w = Math.min(max, Math.max(min, parseInt(saved, 10)));
        if (!Number.isNaN(w)) targetEl.style.width = w + 'px';
    }

    let startX = 0;
    let startWidth = 0;
    let pendingX = null;
    let raf = 0;

    // Ширина меняется не чаще одного раза за кадр: с открытой демкой каждое изменение перестраивает видео,
    // и по событию на каждое движение мыши всё дёргалось.
    function apply() {
        raf = 0;
        if (pendingX === null) return;
        const delta = pendingX - startX;
        const rawWidth = invert ? startWidth - delta : startWidth + delta;
        const newWidth = Math.min(max, Math.max(min, rawWidth));
        targetEl.style.width = newWidth + 'px';
        if (onResize) onResize();
    }

    function onMove(e) {
        pendingX = e.clientX;
        if (!raf) raf = requestAnimationFrame(apply);
    }

    function finish(e) {
        resizerEl.removeEventListener('pointermove', onMove);
        resizerEl.removeEventListener('pointerup', finish);
        resizerEl.removeEventListener('pointercancel', finish);
        resizerEl.removeEventListener('lostpointercapture', finish);
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        apply();
        pendingX = null;
        try { if (e && e.pointerId !== undefined) resizerEl.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        document.body.classList.remove('resizing-col');
        resizerEl.classList.remove('resizing');
        localStorage.setItem(storageKey, parseInt(targetEl.style.width, 10));
    }

    resizerEl.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        startX = e.clientX;
        startWidth = targetEl.getBoundingClientRect().width;
        document.body.classList.add('resizing-col');
        resizerEl.classList.add('resizing');
        // Захват указателя: движения доходят до разделителя и над видео, и над iframe, и за краем окна.
        try { resizerEl.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        resizerEl.addEventListener('pointermove', onMove);
        resizerEl.addEventListener('pointerup', finish);
        resizerEl.addEventListener('pointercancel', finish);
        resizerEl.addEventListener('lostpointercapture', finish);
    });
}

makeColumnResizable(
    document.getElementById('sidebar-resizer'),
    document.getElementById('sidebar'),
    { min: 180, max: 420, storageKey: 'mute:sidebarWidth' }
);

// ---------- Бегущая строка для длинных названий треков ----------
// Разметка: <span class="marq"><span class="marq-text">название</span></span>. Остальной код по-прежнему
// пишет в marq-text через textContent. Здесь только меряем: влезает ли текст в обёртку. Если нет — ставим
// .is-marquee и CSS-переменные (см. стили .marq). Меряем редко: при смене текста и размера обёртки
// (ресайз колонки, показ/скрытие плеера), а не по таймеру; сама анимация — только transform.
(function initMarquee() {
    const SPEED_PX_S = 28;      // скорость прокрутки
    const MOVE_SHARE = 0.64;    // доля цикла, когда текст движется (остальное — паузы по краям)
    const wraps = Array.from(document.querySelectorAll('.marq'));
    if (!wraps.length) return;

    function measure(wrap) {
        const text = wrap.firstElementChild;
        if (!text) return;
        const box = wrap.clientWidth;
        const over = text.scrollWidth - box;   // scrollWidth даёт полную ширину текста и в сжатом, и в расправленном виде
        if (box > 0 && over > 1) {
            const shift = over + 6;            // небольшой запас, чтобы последняя буква не прилипала к краю
            wrap.style.setProperty('--marq-shift', `-${shift}px`);
            wrap.style.setProperty('--marq-dur', `${Math.max(7, (2 * shift / SPEED_PX_S) / MOVE_SHARE).toFixed(1)}s`);
            wrap.classList.add('is-marquee');
        } else {
            wrap.classList.remove('is-marquee');
        }
    }

    const pending = new Set();
    let raf = 0;
    function schedule(wrap) {
        pending.add(wrap);
        if (raf) return;
        raf = requestAnimationFrame(() => {
            raf = 0;
            pending.forEach(measure);
            pending.clear();
        });
    }

    wraps.forEach((wrap) => {
        const text = wrap.firstElementChild;
        if (!text) return;
        // новый текст — начинаем показ с начала названия
        new MutationObserver(() => {
            text.style.animation = 'none';
            void text.offsetWidth;
            text.style.animation = '';
            schedule(wrap);
        }).observe(text, { childList: true, characterData: true, subtree: true });
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => schedule(wrap)).observe(wrap);
        schedule(wrap);
    });
})();

// Пока нет ни демонстраций, ни видео участников — всё место справа отдаём чату.
(function syncVideoArea() {
    const mc = document.querySelector('.main-content');
    if (!mc || !remoteVideos) return;
    const update = () => mc.classList.toggle('has-videos', remoteVideos.children.length > 0);
    new MutationObserver(update).observe(remoteVideos, { childList: true });
    update();
})();

makeColumnResizable(
    document.getElementById('chat-resizer'),
    document.getElementById('chat-panel'),
    {
        min: 260, max: 640, storageKey: 'mute:chatWidth', invert: true,
        // Если чат был прокручен до конца, при смене ширины остаёмся внизу (иначе при переносе строк список «уезжает»).
        onResize: () => {
            const m = document.getElementById('messages');
            if (m && m.dataset.stick === '1') m.scrollTop = m.scrollHeight;
        }
    }
);
(function trackChatStick() {
    const m = document.getElementById('messages');
    if (!m) return;
    m.addEventListener('scroll', () => { m.dataset.stick = (m.scrollHeight - m.scrollTop - m.clientHeight < 40) ? '1' : '0'; }, { passive: true });
    m.dataset.stick = '1';
})();


// ---------- Оверлей поверх игр (только десктоп) ----------
// Отдельное прозрачное окно (см. overlay.html и lib.rs). Здесь мы только собираем состояние —
// кто в звонке, кто говорит, что играет — и шлём его окну оверлея событием.
document.addEventListener('DOMContentLoaded', () => {
    const t = window.__TAURI__;
    if (!t || !t.core || !t.event) return;
    const check = document.getElementById('overlay-enable-check');
    const editBtn = document.getElementById('overlay-edit-btn');
    const KEY = 'mute_overlay_enabled';
    const GAME_KEY = 'mute_overlay_game_only';
    const gameCheck = document.getElementById('overlay-game-only-check');
    let gameOnly = true;
    try { gameOnly = localStorage.getItem(GAME_KEY) !== '0'; } catch (e) {}
    const sendGameOnly = () => t.core.invoke('overlay_set_game_only', { enabled: gameOnly }).catch(() => {});
    sendGameOnly();
    if (gameCheck) {
        gameCheck.checked = gameOnly;
        gameCheck.addEventListener('change', () => {
            gameOnly = gameCheck.checked;
            try { localStorage.setItem(GAME_KEY, gameOnly ? '1' : '0'); } catch (e) {}
            sendGameOnly();
        });
    }
    let enabled = false;
    let editing = false;
    try { enabled = localStorage.getItem(KEY) === '1'; } catch (e) {}

    function collectState() {
        const users = [];
        const inCall = !!(currentUser && currentUser.room);
        const callStripEl = document.getElementById('call-strip');
        if (inCall && callStripEl && isCallDetached()) {
            // Звонок вынесен в шапку, а в сайдбаре сейчас другой канал — участников берём из шапки.
            callStripEl.querySelectorAll('.call-strip-item').forEach((item) => {
                const img = item.querySelector('.user-avatar');
                users.push({
                    id: img && img.id ? img.id : '',
                    name: item.dataset.name || 'Участник',
                    color: item.dataset.color || '',
                    avatar: img ? img.src : '',
                    speaking: !!(img && img.classList.contains('speaking')),
                    muted: !!item.querySelector('.mic-mute-badge.visible'),
                    deafened: !!item.querySelector('.deafen-badge.visible')
                });
            });
        } else if (inCall) {
            voiceUsersContainer.querySelectorAll('.voice-user-row:not(.offcall)').forEach((row) => {
                const img = row.querySelector('.user-avatar');
                const nameEl = row.querySelector('.voice-user-name');
                users.push({
                    id: img && img.id ? img.id : '',
                    name: nameEl ? nameEl.textContent.trim() : 'Участник',
                    color: nameEl && nameEl.style ? nameEl.style.color : '',
                    avatar: img ? img.src : '',
                    speaking: !!(img && img.classList.contains('speaking')),
                    muted: !!row.querySelector('.mic-mute-badge.visible'),
                    deafened: !!row.querySelector('.deafen-badge.visible')
                });
            });
        }
        let title = '', playing = false, pos = 0, dur = 0;
        const guest = typeof listenSession !== 'undefined' && listenSession && listenSession.role === 'guest';
        if (guest) {
            title = listenSessionTrackName.textContent.trim();
            playing = !!(typeof listenGuestAudio !== 'undefined' && listenGuestAudio && !listenGuestAudio.paused);
            if (typeof listenGuestAudio !== 'undefined' && listenGuestAudio) {
                pos = listenGuestAudio.currentTime || 0;
                dur = isFinite(listenGuestAudio.duration) ? listenGuestAudio.duration : 0;
            }
        } else {
            const name = playlistTrackNameEl.textContent.trim();
            title = name && name !== 'Нет трека' ? name : '';
            playing = !playlistAudio.paused;
            pos = playlistAudio.currentTime || 0;
            dur = isFinite(playlistAudio.duration) ? playlistAudio.duration : 0;
        }
        const demo = blockVisible('video') ? pickDemo() : null;
        const theme = (typeof currentTheme !== 'undefined' && currentTheme) ? { accent: currentTheme.accent, bg: currentTheme.bgColor, textMode: currentTheme.textMode } : null;
        return { inCall, users, theme, music: { title, playing, pos: Math.round(pos * 10) / 10, dur: Math.round(dur) }, demo: { available: !!demo, name: demo ? demo.name : '' } };
    }

    let lastJson = '';
    function pushState(force) {
        if (!enabled) return;
        const state = collectState();
        const json = JSON.stringify(state);
        if (!force && json === lastJson) return;
        lastJson = json;
        t.event.emit('overlay-state', state).catch(() => {});
    }
    let timer = null;
    window.muteOverlayThemeChanged = () => schedulePush();
    function schedulePush() {
        if (!enabled || timer) return;
        timer = setTimeout(() => { timer = null; checkRtcSource(); pushState(false); }, 60);
    }

    // Следим за списком участников (класс .speaking, бейджи мьюта, вход/выход) и за плеером.
    new MutationObserver(schedulePush).observe(voiceUsersContainer, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'src']
    });
    { const cs = document.getElementById('call-strip'); if (cs) new MutationObserver(schedulePush).observe(cs, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'src'] }); }
    new MutationObserver(schedulePush).observe(remoteVideos, { childList: true });
    [playlistTrackNameEl, listenSessionTrackName].forEach((el) => {
        if (el) new MutationObserver(schedulePush).observe(el, { subtree: true, childList: true, characterData: true });
    });
    ['play', 'pause', 'ended', 'emptied', 'seeked', 'loadedmetadata', 'durationchange'].forEach((ev) => {
        playlistAudio.addEventListener(ev, schedulePush);
        if (typeof listenGuestAudio !== 'undefined' && listenGuestAudio) listenGuestAudio.addEventListener(ev, schedulePush);
    });

    // Пока играет музыка — раз в 5 с уточняем позицию (между этим оверлей считает время сам)
    setInterval(() => { if (enabled && (!playlistAudio.paused || (typeof listenGuestAudio !== 'undefined' && listenGuestAudio && !listenGuestAudio.paused))) pushState(true); }, 5000);

    function setEditUi() {
        if (!editBtn) return;
        editBtn.textContent = editing ? 'Закончить настройку' : 'Настроить оверлей';
        editBtn.disabled = !enabled;
    }

    async function setEditing(on) {
        if (!enabled) return;
        try {
            await t.core.invoke('overlay_set_edit', { enabled: on });
            editing = on;
            t.event.emit('overlay-edit', on).catch(() => {});
        } catch (e) {
            editing = false;
            showToast('Оверлей: ' + e, 5000);
        }
        setEditUi();
    }

    async function setEnabled(on) {
        enabled = on;
        try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) {}
        if (on) {
            try { await t.core.invoke('overlay_open'); }
            catch (e) { showToast('Не удалось открыть оверлей: ' + e, 6000); enabled = false; if (check) check.checked = false; }
            lastJson = '';
            pushState(true);
        } else {
            editing = false;
            try { await t.core.invoke('overlay_close'); } catch (e) {}
        }
        setEditUi();
    }

    // ----- Настройки оверлея. Хранятся в одном ключе (его же читает и сам оверлей), синхронизируются событиями -----
    const CFG_KEY = 'mute_overlay_v1';
    const BLOCKS = ['voice', 'music', 'video'];
    const BLOCK_DEFAULT_VISIBLE = { voice: true, music: true, video: false };
    function readCfg() { try { return JSON.parse(localStorage.getItem(CFG_KEY) || '{}') || {}; } catch (e) { return {}; } }
    function writeCfg(c) { try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch (e) {} }
    function blockVisible(k) {
        const c = readCfg();
        return c[k] && typeof c[k].visible === 'boolean' ? c[k].visible : BLOCK_DEFAULT_VISIBLE[k];
    }
    function pushCfgToOverlay() { t.event.emit('overlay-config', { cfg: readCfg() }).catch(() => {}); }
    function setBlockVisible(k, v) {
        const c = readCfg();
        c[k] = Object.assign({}, c[k], { visible: !!v });
        writeCfg(c); pushCfgToOverlay(); schedulePush();
    }
    function syncChecks() {
        BLOCKS.forEach((k) => { const el = document.getElementById('overlay-block-' + k); if (el) el.checked = blockVisible(k); });
    }
    BLOCKS.forEach((k) => {
        const el = document.getElementById('overlay-block-' + k);
        if (el) el.addEventListener('change', () => setBlockVisible(k, el.checked));
    });
    syncChecks();
    // Что-то изменили в панели самого оверлея (режим настройки) — берём его настройки целиком
    t.event.listen('overlay-config-changed', (ev) => {
        const m = ev && ev.payload;
        if (m && typeof m === 'object') writeCfg(m);
        syncChecks(); schedulePush();
    });

    // ----- Видео чужой демонстрации экрана в оверлее -----
    // Оверлей — отдельное окно, поэтому видеотрек передаём ему локальным WebRTC-соединением
    // (сигналы идут событиями Tauri). Битрейт и частота кадров ограничены, чтобы не грузить игру.
    let rtc = null;
    function pickDemo() {
        if (typeof sharingPeers === 'undefined') return null;
        for (const id of sharingPeers) {
            const st = getDemoRxStream(id) || remoteStreamsByPeer[id];
            const tr = st && st.getVideoTracks().find((x) => x.readyState === 'live');
            if (tr) return { id, track: tr, name: (connectedUsers[id] && connectedUsers[id].username) || '' };
        }
        return null;
    }
    function closeRtc() {
        if (!rtc) return;
        const r = rtc; rtc = null;
        try { r.pc.close(); } catch (e) {}
    }
    t.event.listen('ov-rtc-offer', async (ev) => {
        closeRtc();
        const demo = pickDemo();
        if (!demo || !enabled || !blockVisible('video') || !ev || !ev.payload) { t.event.emit('ov-rtc-none', null).catch(() => {}); return; }
        const pc = new RTCPeerConnection({ iceServers: [] });
        const me = rtc = { pc, demoId: demo.id, trackId: demo.track.id, pending: [], haveRemote: false };
        pc.onicecandidate = (e) => { if (e.candidate && rtc === me) t.event.emit('ov-rtc-ice', { c: e.candidate.toJSON() }).catch(() => {}); };
        try {
            await pc.setRemoteDescription({ type: 'offer', sdp: ev.payload.sdp });
            const tr = pc.getTransceivers()[0];
            tr.direction = 'sendonly';
            await tr.sender.replaceTrack(demo.track);
            await pc.setLocalDescription(await pc.createAnswer());
            try {
                const p = tr.sender.getParameters();
                if (!p.encodings || !p.encodings.length) p.encodings = [{}];
                p.encodings[0].maxBitrate = 1200000;
                p.encodings[0].maxFramerate = 20;
                p.encodings[0].scaleResolutionDownBy = 2;
                await tr.sender.setParameters(p);
            } catch (e) { /* параметры — необязательная оптимизация */ }
            if (rtc !== me) return;
            me.haveRemote = true;
            me.pending.splice(0).forEach((c) => pc.addIceCandidate(c).catch(() => {}));
            t.event.emit('ov-rtc-answer', { sdp: pc.localDescription.sdp }).catch(() => {});
        } catch (e) {
            console.warn('[overlay video]', e);
            if (rtc === me) closeRtc();
            t.event.emit('ov-rtc-none', null).catch(() => {});
        }
    });
    t.event.listen('ov-rtc-ice', (ev) => {
        const c = ev && ev.payload && ev.payload.c;
        if (!rtc || !c) return;
        if (rtc.haveRemote) rtc.pc.addIceCandidate(c).catch(() => {}); else rtc.pending.push(c);
    });
    t.event.listen('ov-rtc-stop', closeRtc);
    // Демонстрацию сменили или она закончилась — пусть оверлей запросит видео заново
    function checkRtcSource() {
        if (!rtc) return;
        const demo = pickDemo();
        if (!demo || demo.id !== rtc.demoId || demo.track.id !== rtc.trackId) {
            closeRtc();
            t.event.emit('ov-rtc-restart', null).catch(() => {});
        }
    }

    // Бинд «Оверлей: режим настройки»
    window.muteOverlayToggleEdit = () => {
        if (!enabled) { showToast('Оверлей выключен: включите его в настройках.', 3500); return; }
        setEditing(!editing);
    };

    // Окно оверлея после загрузки просит текущее состояние.
    t.event.listen('overlay-request-state', () => {
        pushCfgToOverlay(); // возвращаем оверлею его сохранённые положение/размеры/прозрачность
        pushState(true);
        if (editing) t.event.emit('overlay-edit', true).catch(() => {});
    });
    // «Готово» в панели самого оверлея
    t.event.listen('overlay-edit-changed', (ev) => { editing = !!(ev && ev.payload); setEditUi(); });

    if (check) {
        check.checked = enabled;
        check.addEventListener('change', () => setEnabled(check.checked));
    }
    if (editBtn) editBtn.addEventListener('click', () => setEditing(!editing));
    setEditUi();
    if (enabled) setEnabled(true);
});

// ---------- Запрет копирования всего, кроме текста сообщений и полей ввода ----------
document.addEventListener('copy', (e) => {
    const target = e.target;
    const isAllowed = target && (
        target.closest('.msg-text') ||
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA'
    );
    if (!isAllowed) {
        e.preventDefault();
    }
});


// Если картинка аватарки не грузится (например, Cloudinary отвечает 401/404, файл удалён),
// подставляем сгенерированный identicon вместо «битой» картинки.
const brokenAvatarUrls = new Set();
document.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.classList.contains('user-avatar')) return;
    if (img.dataset.avatarFallback) return; // не зацикливаться
    img.dataset.avatarFallback = '1';
    brokenAvatarUrls.add(img.src);
    const row = img.closest('.voice-user-row, .member-row, .message, [data-username]');
    const nameEl = row && row.querySelector('.voice-user-name, .username, .msg-username');
    const seed = (nameEl && nameEl.textContent.trim()) || (row && row.dataset.username) || (img.src.split('/').pop() || 'user');
    img.src = `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(seed)}`;
}, true);


// ===================================================================================
// Саундпад: свои короткие звуки, которые слышат участники канала (и вы сами).
// Файлы лежат в IndexedDB браузера/приложения (только на этом устройстве), названия, громкости
// и настройки — в localStorage, горячие клавиши — в общей системе горячих клавиш (keybinds),
// поэтому работают и глобально (в игре), как остальные.
// Звук подмешивается в исходящий поток (destinationNode) мимо шумоподавления и «изменения голоса».
// ===================================================================================
const SP_META_KEY = 'mute_soundpad_meta_v1';
const SP_MAX_BYTES = 10 * 1024 * 1024;
const SP_MAX_SOUNDS = 100;
let sp = { sounds: [], groups: [], master: 80 };
try {
    const raw = JSON.parse(localStorage.getItem(SP_META_KEY) || 'null');
    if (raw && typeof raw === 'object') {
        sp = { ...sp, ...raw };
        if (!Array.isArray(sp.sounds)) sp.sounds = [];
    }
} catch (e) { /* ignore */ }
// Группы звуков (как плейлисты в «Плейлисте»): у каждого звука есть groupId.
if (!sp.groups.length) sp.groups = [{ id: 'grp_default', name: 'Основная' }];
sp.sounds.forEach((s) => { if (!sp.groups.some((g) => g.id === s.groupId)) s.groupId = sp.groups[0].id; });
let spAddTarget = null; // в какой раздел добавляем выбранные файлы
function spSave() { try { localStorage.setItem(SP_META_KEY, JSON.stringify(sp)); } catch (e) { /* ignore */ } }

// ---- хранилище файлов ----
let spDbPromise = null;
function spDb() {
    if (!spDbPromise) {
        spDbPromise = new Promise((resolve, reject) => {
            if (!window.indexedDB) { reject(new Error('IndexedDB недоступна')); return; }
            const req = indexedDB.open('mute_soundpad_v1', 1);
            req.onupgradeneeded = () => req.result.createObjectStore('sounds');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }
    return spDbPromise;
}
async function spDbOp(mode, fn) {
    const db = await spDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('sounds', mode);
        const req = fn(tx.objectStore('sounds'));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}
const spPutBlob = (id, blob) => spDbOp('readwrite', (s) => s.put(blob, id));
const spGetBlob = (id) => spDbOp('readonly', (s) => s.get(id));
const spDelBlob = (id) => spDbOp('readwrite', (s) => s.delete(id));

// ---- воспроизведение ----
let spLocalCtx = null;            // запасной контекст, если микрофон ещё не запущен (звук только себе)
const spBuffers = new Map();      // id -> AudioBuffer
const spPlaying = new Map();      // id -> экземпляр воспроизведения
let spTx = 0;                     // сколько звуков сейчас уходит в канал

function soundpadTransmitActive() { return spTx > 0 && !isMuted && !isDeafened; }

function spContext() {
    if (audioContext && audioContext.state !== 'closed') return audioContext;
    if (!spLocalCtx) spLocalCtx = new (window.AudioContext || window.webkitAudioContext)();
    return spLocalCtx;
}
async function spGetBuffer(id, ctx) {
    if (spBuffers.has(id)) return spBuffers.get(id);
    const blob = await spGetBlob(id);
    if (!blob) throw new Error('Файл звука не найден');
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    spBuffers.set(id, buf);
    return buf;
}
function spFindSound(id) { return sp.sounds.find((s) => s.id === id); }

// Общая громкость саундпада — децибельная шкала (80% ≈ −12 дБ).
function spMasterGain() { return volumeSliderToGain((Number(sp.master) || 0) / 100, SOUNDPAD_VOLUME_RANGE_DB); }
async function spPlay(id) {
    const snd = spFindSound(id);
    if (!snd) return;
    try {
        const ctx = spContext();
        if (ctx.state !== 'running') await ctx.resume().catch(() => {});
        const buf = await spGetBuffer(id, ctx);
        if (spPlaying.has(id)) spPlaying.get(id).stop();

        const src = ctx.createBufferSource();
        src.buffer = buf;
        const gain = ctx.createGain();
        gain.gain.value = (Math.max(0, Math.min(100, snd.vol)) / 100) * spMasterGain();
        src.connect(gain);

        // Передаём в канал, если вы в звонке и не заглушены; сами слышим, если наушники не выключены.
        const sending = !!(ctx === audioContext && destinationNode && currentUser.room && !isMuted && !isDeafened);
        const hearing = !isDeafened;
        if (!sending && !hearing) { showToast('Звук выключен (наушники отключены) — включите звук, чтобы слышать саундпад.'); return; }
        if (sending) gain.connect(destinationNode);
        if (hearing) gain.connect(ctx.destination);

        const inst = {
            sending,
            gainNode: gain,
            sound: snd,
            stopped: false,
            stop() { try { src.stop(); } catch (e) { /* уже остановлен */ } },
            finish() {
                if (this.stopped) return;
                this.stopped = true;
                try { src.disconnect(); gain.disconnect(); } catch (e) { /* ignore */ }
                if (spPlaying.get(id) === this) spPlaying.delete(id);
                if (this.sending) spTx = Math.max(0, spTx - 1);
                applyGateToMicTrack();
                spUpdatePlayingUi();
            }
        };
        src.onended = () => inst.finish();
        spPlaying.set(id, inst);
        if (sending) { spTx++; applyGateToMicTrack(); }
        src.start();
        spUpdatePlayingUi();
    } catch (e) {
        console.warn('[Саундпад]', e);
        showToast('Не удалось воспроизвести звук: ' + (e && e.message ? e.message : e));
    }
}
// Громкость звука/общая громкость меняется на лету, в том числе у уже играющих звуков
function spApplyLiveVolumes() {
    spPlaying.forEach((inst) => {
        if (inst.gainNode && inst.sound) {
            inst.gainNode.gain.value = (Math.max(0, Math.min(100, inst.sound.vol)) / 100) * spMasterGain();
        }
    });
}
function spPlayToggle(id) {
    if (spPlaying.has(id)) spPlaying.get(id).stop();
    else spPlay(id);
}
function spStopAll() { Array.from(spPlaying.values()).forEach((i) => i.stop()); }

// ---- горячие клавиши звуков (динамические действия общей системы) ----
function spSyncKeybindActions() {
    for (let i = KEYBIND_ACTIONS.length - 1; i >= 0; i--) {
        if (String(KEYBIND_ACTIONS[i].id).startsWith('sp:')) KEYBIND_ACTIONS.splice(i, 1);
    }
    sp.sounds.forEach((s) => KEYBIND_ACTIONS.push({ id: 'sp:' + s.id, label: 'Саундпад: ' + s.name, hidden: true }));
}

// ---- добавление / удаление ----
const spNewId = () => 'snd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
async function spAddFiles(files) {
    let added = 0;
    for (const file of Array.from(files || [])) {
        if (sp.sounds.length >= SP_MAX_SOUNDS) { showToast(`Максимум ${SP_MAX_SOUNDS} звуков.`); break; }
        if (!/^audio\//.test(file.type) && !/\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|webm)$/i.test(file.name)) { showToast(`«${file.name}» — не аудиофайл.`); continue; }
        if (file.size > SP_MAX_BYTES) { showToast(`«${file.name}» больше 10 МБ — выберите файл покороче.`); continue; }
        try {
            const ctx = spContext();
            const buf = await ctx.decodeAudioData(await file.arrayBuffer());
            const id = spNewId();
            await spPutBlob(id, file);
            spBuffers.set(id, buf);
            sp.sounds.push({ id, groupId: spAddTarget || sp.groups[0].id, name: file.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Звук', vol: 100, dur: Math.round(buf.duration * 10) / 10 });
            added++;
        } catch (e) {
            console.warn('[Саундпад] не удалось добавить', file.name, e);
            showToast(`Не удалось прочитать «${file.name}».`);
        }
    }
    spAddTarget = null;
    if (added) { spSave(); spSyncKeybindActions(); renderSoundpad(); }
}
async function spRemove(id) {
    const snd = spFindSound(id);
    if (!snd) return;
    if (!(await uiConfirm({ title: 'Удалить звук?', text: `Звук «${snd.name}» будет удалён.`, confirmText: 'Удалить', danger: true }))) return;
    if (spPlaying.has(id)) spPlaying.get(id).stop();
    sp.sounds = sp.sounds.filter((s) => s.id !== id);
    spBuffers.delete(id);
    try { await spDelBlob(id); } catch (e) { /* ignore */ }
    if (keybinds['sp:' + id]) { delete keybinds['sp:' + id]; saveKeybinds(); }
    spSave();
    spSyncKeybindActions();
    syncGlobalShortcuts();
    renderSoundpad();
}

// ---- интерфейс ----
const spEl = {
    list: document.getElementById('sp-list'),
    file: document.getElementById('sp-file-input'),
    stopAll: document.getElementById('sp-stopall-btn'),
    sectionNew: document.getElementById('sp-section-new-btn'),
    master: document.getElementById('sp-master-slider'),
    masterVal: document.getElementById('sp-master-value'),
    btn: document.getElementById('soundpad-btn'),
    pop: document.getElementById('soundpad-pop'),
    grid: document.getElementById('sp-pop-grid'),
    popStop: document.getElementById('sp-pop-stop'),
    popSettings: document.getElementById('sp-pop-settings'),
    popVol: document.getElementById('sp-pop-vol')
};
const SP_ICON_PLAY = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"></polygon></svg>';
const SP_ICON_STOP = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="6" y="4.5" width="4" height="15" rx="1.3"></rect><rect x="14" y="4.5" width="4" height="15" rx="1.3"></rect></svg>';
const SP_ICON_X = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
const SP_ICON_TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>';

function spComboLabel(id) {
    const combo = keybinds['sp:' + id];
    return combo ? prettyCombo(combo) : '';
}

const SP_ICON_CHEVRON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>';
const SP_ICON_PLUS = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"></path></svg>';
const SP_ICON_EDIT = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>';
const SP_ICON_GRIP = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><circle cx="9" cy="6" r="1.6"></circle><circle cx="15" cy="6" r="1.6"></circle><circle cx="9" cy="12" r="1.6"></circle><circle cx="15" cy="12" r="1.6"></circle><circle cx="9" cy="18" r="1.6"></circle><circle cx="15" cy="18" r="1.6"></circle></svg>';
let spDragId = null;

// Строка одного звука в настройках
function spBuildRow(s) {
    const row = document.createElement('div');
    row.className = 'sp-row' + (spPlaying.has(s.id) ? ' playing' : '');
    row.dataset.id = s.id;

    const grip = document.createElement('span');
    grip.className = 'sp-grip'; grip.title = 'Перетащите, чтобы поменять порядок или перенести в другой раздел'; grip.draggable = true;
    grip.innerHTML = SP_ICON_GRIP;
    grip.addEventListener('dragstart', (e) => {
        spDragId = s.id;
        row.classList.add('dragging');
        if (e.dataTransfer) { e.dataTransfer.setData('text/plain', s.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setDragImage(row, 16, 16); }
    });
    grip.addEventListener('dragend', () => {
        spDragId = null;
        row.classList.remove('dragging');
        document.querySelectorAll('.sp-section.drop-target').forEach((el) => el.classList.remove('drop-target'));
        document.querySelectorAll('.sp-row.drop-above, .sp-row.drop-below').forEach((el) => el.classList.remove('drop-above', 'drop-below'));
    });

    const play = document.createElement('button');
    play.type = 'button'; play.className = 'sp-play'; play.title = 'Проиграть / остановить';
    play.innerHTML = spPlaying.has(s.id) ? SP_ICON_STOP : SP_ICON_PLAY;
    play.addEventListener('click', () => spPlayToggle(s.id));

    const nameWrap = document.createElement('div');
    nameWrap.className = 'sp-name-wrap';
    const name = document.createElement('input');
    name.type = 'text'; name.className = 'sp-name'; name.value = s.name; name.maxLength = 40;
    name.addEventListener('change', () => {
        s.name = name.value.trim() || 'Звук';
        name.value = s.name;
        spSave(); spSyncKeybindActions(); spRenderPop();
    });
    const dur = document.createElement('span');
    dur.className = 'sp-dur';
    dur.textContent = s.dur ? `${s.dur.toFixed(1)} с` : '';
    nameWrap.append(name, dur);

    const vol = document.createElement('input');
    vol.type = 'range'; vol.min = '0'; vol.max = '100'; vol.step = '1'; vol.value = String(s.vol);
    vol.title = 'Громкость этого звука';
    vol.style.setProperty('--fill', s.vol + '%');
    vol.addEventListener('input', () => { s.vol = Number(vol.value); vol.style.setProperty('--fill', vol.value + '%'); spSave(); spApplyLiveVolumes(); });

    const keys = document.createElement('span');
    keys.className = 'sp-keys';
    const recording = keybindRecording === 'sp:' + s.id;
    const key = document.createElement('button');
    const combo = spComboLabel(s.id);
    key.type = 'button';
    key.className = 'sp-key' + (combo ? '' : ' empty') + (recording ? ' recording' : '');
    key.textContent = recording ? 'Нажмите клавишу…' : (combo || 'Клавиша');
    key.addEventListener('click', () => {
        if (recording) stopKeybindRecording(); else startKeybindRecording('sp:' + s.id);
    });
    keys.appendChild(key);
    if (combo && !recording) {
        const clear = document.createElement('button');
        clear.type = 'button'; clear.className = 'sp-key-clear'; clear.title = 'Убрать клавишу';
        clear.innerHTML = SP_ICON_X;
        clear.addEventListener('click', () => {
            keybinds['sp:' + s.id] = '';
            saveKeybinds(); syncGlobalShortcuts(); renderSoundpad();
        });
        keys.appendChild(clear);
    }

    const del = document.createElement('button');
    del.type = 'button'; del.className = 'sp-del'; del.title = 'Удалить звук';
    del.innerHTML = SP_ICON_TRASH;
    del.addEventListener('click', () => spRemove(s.id));

    // Бросок на другую строку = поставить звук выше/ниже неё (в том числе в другом разделе)
    row.addEventListener('dragover', (e) => {
        if (!spDragId || spDragId === s.id) return;
        e.preventDefault();
        const r = row.getBoundingClientRect();
        const below = e.clientY > r.top + r.height / 2;
        row.classList.toggle('drop-below', below);
        row.classList.toggle('drop-above', !below);
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-above', 'drop-below'));
    row.addEventListener('drop', (e) => {
        if (!spDragId) return;
        e.preventDefault();
        e.stopPropagation();
        const below = row.classList.contains('drop-below');
        row.classList.remove('drop-above', 'drop-below');
        const snd = spFindSound(spDragId);
        spDragId = null;
        document.querySelectorAll('.sp-section.drop-target').forEach((el) => el.classList.remove('drop-target'));
        if (!snd || snd === s) return;
        sp.sounds = sp.sounds.filter((x) => x !== snd);
        const ti = sp.sounds.indexOf(s);
        snd.groupId = s.groupId;
        sp.sounds.splice(below ? ti + 1 : ti, 0, snd);
        spSave(); renderSoundpad();
    });

    row.append(grip, play, nameWrap, vol, keys, del);
    return row;
}

// Большой список: разделы, которые сворачиваются и разворачиваются
function renderSoundpad() {
    if (spEl.list) {
        spEl.list.innerHTML = '';
        sp.groups.forEach((g) => {
            const sounds = sp.sounds.filter((s) => s.groupId === g.id);
            const sec = document.createElement('div');
            sec.className = 'sp-section' + (g.collapsed ? ' collapsed' : '');
            sec.dataset.group = g.id;

            const head = document.createElement('div');
            head.className = 'sp-sec-head';
            const toggle = document.createElement('button');
            toggle.type = 'button'; toggle.className = 'sp-sec-toggle';
            toggle.title = g.collapsed ? 'Развернуть раздел' : 'Свернуть раздел';
            toggle.innerHTML = SP_ICON_CHEVRON;
            const nm = document.createElement('span'); nm.className = 'sp-sec-name'; nm.textContent = g.name;
            const cnt = document.createElement('span'); cnt.className = 'sp-sec-count'; cnt.textContent = String(sounds.length);
            toggle.append(nm, cnt);
            toggle.addEventListener('click', () => { g.collapsed = !g.collapsed; spSave(); renderSoundpad(); });

            const addBtn = document.createElement('button');
            addBtn.type = 'button'; addBtn.className = 'sp-sec-btn'; addBtn.title = 'Добавить звуки в этот раздел';
            addBtn.setAttribute('aria-label', 'Добавить звуки');
            addBtn.innerHTML = SP_ICON_PLUS;
            addBtn.addEventListener('click', () => {
                spAddTarget = g.id;
                if (g.collapsed) { g.collapsed = false; spSave(); }
                if (spEl.file) spEl.file.click();
            });
            const renBtn = document.createElement('button');
            renBtn.type = 'button'; renBtn.className = 'sp-sec-btn'; renBtn.title = 'Переименовать раздел';
            renBtn.innerHTML = SP_ICON_EDIT;
            renBtn.addEventListener('click', () => spRenameSection(g.id));
            const delBtn = document.createElement('button');
            delBtn.type = 'button'; delBtn.className = 'sp-sec-btn danger'; delBtn.title = 'Удалить раздел';
            delBtn.innerHTML = SP_ICON_TRASH;
            delBtn.disabled = sp.groups.length <= 1;
            delBtn.addEventListener('click', () => spDeleteSection(g.id));
            head.append(toggle, addBtn, renBtn, delBtn);

            const body = document.createElement('div');
            body.className = 'sp-sec-body';
            if (!sounds.length) {
                const empty = document.createElement('div');
                empty.className = 'sp-sec-empty';
                empty.textContent = 'Пусто. Нажмите «+», чтобы добавить файлы (mp3, wav, ogg, до 10 МБ), или перетащите сюда звук из другого раздела.';
                body.appendChild(empty);
            }
            sounds.forEach((s) => body.appendChild(spBuildRow(s)));

            // перетаскивание звука из другого раздела
            sec.addEventListener('dragover', (e) => { if (spDragId) { e.preventDefault(); sec.classList.add('drop-target'); } });
            sec.addEventListener('dragleave', (e) => { if (!sec.contains(e.relatedTarget)) sec.classList.remove('drop-target'); });
            sec.addEventListener('drop', (e) => {
                e.preventDefault();
                sec.classList.remove('drop-target');
                const snd = spFindSound(spDragId);
                spDragId = null;
                if (!snd || snd.groupId === g.id) return;
                snd.groupId = g.id;
                g.collapsed = false;
                spSave(); renderSoundpad();
            });

            sec.append(head, body);
            spEl.list.appendChild(sec);
        });
    }
    const spSum = document.getElementById('sp-summary');
    if (spSum) {
        const plural = (n, a, b, c) => { const m = n % 100, d = n % 10; return (m > 10 && m < 15) ? c : d === 1 ? a : (d >= 2 && d <= 4) ? b : c; };
        spSum.textContent = `${sp.groups.length} ${plural(sp.groups.length, 'раздел', 'раздела', 'разделов')} · ${sp.sounds.length} ${plural(sp.sounds.length, 'звук', 'звука', 'звуков')}`;
    }
    if (spEl.master) { spEl.master.value = String(sp.master); spEl.master.style.setProperty('--fill', sp.master + '%'); if (spEl.masterVal) spEl.masterVal.textContent = sp.master + '%'; }
    spUpdateVolIcon();
    spRenderPop();
}

async function spCreateSection() {
    const clean = await uiPrompt({
        title: 'Новый раздел', text: 'Придумайте название для раздела звуков', placeholder: 'Например, Мемы', maxLength: 30,
        icon: SP_ICON_PLUS, confirmText: 'Создать',
        validate: (v) => sp.groups.some((g) => g.name.toLowerCase() === v.toLowerCase()) ? 'Раздел с таким названием уже существует' : ''
    });
    if (!clean) return;
    const g = { id: 'grp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: clean, collapsed: false };
    sp.groups.push(g);
    spSave();
    renderSoundpad();
    const el = spEl.list && spEl.list.querySelector(`.sp-section[data-group="${g.id}"]`);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
async function spRenameSection(id) {
    const g = sp.groups.find((x) => x.id === id);
    if (!g) return;
    const clean = await uiPrompt({
        title: 'Переименовать раздел', text: 'Новое название для раздела', value: g.name, maxLength: 30,
        icon: PL_ICON.edit || '', confirmText: 'Сохранить',
        validate: (v) => sp.groups.some((x) => x.id !== id && x.name.toLowerCase() === v.toLowerCase()) ? 'Раздел с таким названием уже существует' : ''
    });
    if (!clean || clean === g.name) return;
    g.name = clean;
    spSave();
    renderSoundpad();
}
async function spDeleteSection(id) {
    if (sp.groups.length <= 1) { uiAlert('Нельзя удалить последний раздел.'); return; }
    const g = sp.groups.find((x) => x.id === id);
    if (!g) return;
    const doomed = sp.sounds.filter((s) => s.groupId === g.id);
    const msg = doomed.length
        ? `Удалить раздел «${g.name}» вместе со всеми звуками в нём (${doomed.length})?`
        : `Удалить пустой раздел «${g.name}»?`;
    if (!(await uiConfirm({ title: 'Удалить раздел?', text: msg, confirmText: 'Удалить', danger: true }))) return;
    for (const s of doomed) {
        if (spPlaying.has(s.id)) spPlaying.get(s.id).stop();
        spBuffers.delete(s.id);
        try { await spDelBlob(s.id); } catch (e) { /* ignore */ }
        if (keybinds['sp:' + s.id]) delete keybinds['sp:' + s.id];
    }
    sp.sounds = sp.sounds.filter((s) => s.groupId !== g.id);
    sp.groups = sp.groups.filter((x) => x.id !== g.id);
    saveKeybinds();
    spSave();
    spSyncKeybindActions();
    syncGlobalShortcuts();
    renderSoundpad();
}

// Быстрая панель: те же разделы (общее состояние «свёрнуто/развёрнуто»), пустые не показываем
// Иконка динамика по уровню громкости: 0 — выключен, до 33 — без волн, до 66 — одна волна, выше — две
function volumeIconSvg(pct, size = 16) {
    const p = Number(pct) || 0;
    const body = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>';
    let extra;
    if (p <= 0) extra = '<line x1="16" y1="9" x2="22" y2="15"></line><line x1="22" y1="9" x2="16" y2="15"></line>';
    else if (p <= 33) extra = '';
    else if (p <= 66) extra = '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>';
    else extra = '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>';
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}${extra}</svg>`;
}
function spUpdateVolIcon() {
    if (spEl.popVol) spEl.popVol.innerHTML = volumeIconSvg(sp.master, 16);
}
function spCloseVolPop() {
    const p = document.getElementById('sp-volume-popover');
    if (p) p.remove();
    document.removeEventListener('mousedown', spOnDocDownVolPop, true);
}
function spOnDocDownVolPop(e) {
    const p = document.getElementById('sp-volume-popover');
    if (p && !p.contains(e.target) && !(spEl.popVol && spEl.popVol.contains(e.target))) spCloseVolPop();
}
function spToggleVolPop() {
    if (document.getElementById('sp-volume-popover')) { spCloseVolPop(); return; }
    const pop = document.createElement('div');
    pop.id = 'sp-volume-popover';
    pop.className = 'user-volume-popover sp-volume-popover fade-in';
    pop.innerHTML = `
        <div class="user-volume-popover-title">Громкость саундпада</div>
        <input type="range" id="sp-volume-range" min="0" max="100" step="1" value="${sp.master}">
        <div class="user-volume-popover-value">${sp.master}%</div>
        <span class="profile-hint">Только у вас — общая громкость всех звуков</span>
    `;
    document.body.appendChild(pop);
    const r = spEl.popVol.getBoundingClientRect();
    const popW = 220;
    pop.style.left = `${Math.max(8, Math.min(r.right - popW, window.innerWidth - popW - 8))}px`;
    if (r.bottom + 8 + pop.offsetHeight < window.innerHeight - 8) pop.style.top = `${r.bottom + 8}px`;
    else pop.style.bottom = `${window.innerHeight - r.top + 8}px`;
    const range = pop.querySelector('#sp-volume-range');
    const label = pop.querySelector('.user-volume-popover-value');
    range.style.setProperty('--fill', sp.master + '%');
    range.addEventListener('input', () => {
        sp.master = Number(range.value);
        range.style.setProperty('--fill', sp.master + '%');
        label.textContent = sp.master + '%';
        spApplyLiveVolumes();
        spUpdateVolIcon();
        if (spEl.master) { spEl.master.value = String(sp.master); spEl.master.style.setProperty('--fill', sp.master + '%'); }
        if (spEl.masterVal) spEl.masterVal.textContent = sp.master + '%';
        spSave();
    });
    range.addEventListener('click', (ev) => ev.stopPropagation());
    setTimeout(() => document.addEventListener('mousedown', spOnDocDownVolPop, true), 0);
}

function spRenderPop() {
    if (!spEl.grid) return;
    spEl.grid.innerHTML = '';
    let any = false;
    sp.groups.forEach((g) => {
        const sounds = sp.sounds.filter((s) => s.groupId === g.id);
        if (!sounds.length) return;
        any = true;
        const head = document.createElement('button');
        head.type = 'button';
        head.className = 'sp-pop-sec' + (g.collapsed ? ' collapsed' : '');
        head.innerHTML = SP_ICON_CHEVRON;
        const nm = document.createElement('b'); nm.textContent = g.name;
        const cnt = document.createElement('span'); cnt.textContent = String(sounds.length);
        head.append(nm, cnt);
        head.addEventListener('click', () => { g.collapsed = !g.collapsed; spSave(); renderSoundpad(); spPositionPop(); });
        spEl.grid.appendChild(head);
        if (g.collapsed) return;
        const grid = document.createElement('div');
        grid.className = 'sp-pop-grid';
        sounds.forEach((s) => {
            const pad = document.createElement('button');
            pad.type = 'button';
            pad.className = 'sp-pad' + (spPlaying.has(s.id) ? ' playing' : '');
            pad.dataset.id = s.id;
            const ico = document.createElement('span');
            ico.className = 'sp-pad-ico';
            ico.innerHTML = spPlaying.has(s.id) ? SP_ICON_STOP : SP_ICON_PLAY;
            const text = document.createElement('span');
            text.className = 'sp-pad-text';
            const b = document.createElement('b'); b.textContent = s.name;
            text.appendChild(b);
            pad.append(ico, text);
            const combo = spComboLabel(s.id);
            if (combo) { const k = document.createElement('kbd'); k.textContent = combo; pad.appendChild(k); }
            pad.addEventListener('click', () => spPlayToggle(s.id));
            grid.appendChild(pad);
        });
        spEl.grid.appendChild(grid);
    });
    if (!any) {
        const empty = document.createElement('div');
        empty.className = 'sp-empty';
        empty.textContent = 'Звуков пока нет. Добавьте их в настройках.';
        spEl.grid.appendChild(empty);
    }
}

function spUpdatePlayingUi() {
    document.querySelectorAll('.sp-row[data-id]').forEach((row) => {
        const on = spPlaying.has(row.dataset.id);
        row.classList.toggle('playing', on);
        const btn = row.querySelector('.sp-play');
        if (btn) btn.innerHTML = on ? SP_ICON_STOP : SP_ICON_PLAY;
    });
    document.querySelectorAll('.sp-pad[data-id]').forEach((pad) => {
        const on = spPlaying.has(pad.dataset.id);
        pad.classList.toggle('playing', on);
        const ico = pad.querySelector('.sp-pad-ico');
        if (ico) ico.innerHTML = on ? SP_ICON_STOP : SP_ICON_PLAY;
    });
}

function spPositionPop() {
    if (!spEl.btn || !spEl.pop) return;
    const r = spEl.btn.getBoundingClientRect();
    const w = spEl.pop.offsetWidth || 300;
    spEl.pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
    spEl.pop.style.bottom = Math.max(8, window.innerHeight - r.top + 8) + 'px';
    spEl.pop.style.top = 'auto';
}
function spTogglePop(force) {
    if (!spEl.pop) return;
    spCloseVolPop();
    const open = typeof force === 'boolean' ? force : spEl.pop.hidden;
    spEl.pop.hidden = !open;
    if (spEl.btn) spEl.btn.classList.toggle('active', open);
    if (open) { spRenderPop(); spPositionPop(); }
}

(function initSoundpad() {
    if (spEl.btn) spEl.btn.addEventListener('click', (e) => { e.stopPropagation(); spTogglePop(); });
    document.addEventListener('mousedown', (e) => {
        if (!spEl.pop || spEl.pop.hidden) return;
        if (spEl.pop.contains(e.target) || (spEl.btn && spEl.btn.contains(e.target))) return;
        if (e.target.closest && e.target.closest('#sp-volume-popover')) return;
        spTogglePop(false);
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && spEl.pop && !spEl.pop.hidden && !keybindRecording) spTogglePop(false); });
    window.addEventListener('resize', () => { if (spEl.pop && !spEl.pop.hidden) spPositionPop(); });
    if (spEl.popStop) spEl.popStop.addEventListener('click', spStopAll);
    if (spEl.popSettings) spEl.popSettings.addEventListener('click', () => {
        spTogglePop(false);
        if (typeof settingsBtn !== 'undefined' && settingsBtn) settingsBtn.click();
        switchSettingsTab('soundpad');
    });
    if (spEl.stopAll) spEl.stopAll.addEventListener('click', spStopAll);
    if (spEl.file) spEl.file.addEventListener('change', async () => { await spAddFiles(spEl.file.files); spEl.file.value = ''; });
    if (spEl.sectionNew) spEl.sectionNew.addEventListener('click', spCreateSection);
    if (spEl.master) spEl.master.addEventListener('input', () => {
        sp.master = Number(spEl.master.value);
        spEl.master.style.setProperty('--fill', sp.master + '%');
        spApplyLiveVolumes();
        if (spEl.masterVal) spEl.masterVal.textContent = sp.master + '%';
        spUpdateVolIcon();
        const vr = document.getElementById('sp-volume-range');
        if (vr) { vr.value = String(sp.master); vr.style.setProperty('--fill', sp.master + '%'); const vv = document.querySelector('#sp-volume-popover .user-volume-popover-value'); if (vv) vv.textContent = sp.master + '%'; }
        spSave();
    });
    // Громкость прямо в быстрой панели: попап, как у плеера
    if (spEl.popVol) spEl.popVol.addEventListener('click', (e) => { e.stopPropagation(); spToggleVolPop(); });
    spSyncKeybindActions();
    renderSoundpad();
    syncGlobalShortcuts();
})();


// ---- Единый стиль: заливка всех ползунков акцентным цветом ----
// CSS рисует дорожку градиентом по переменной --fill. Её ведёт этот блок: при вводе, при программной
// установке .value (громкость, пороги и т.д.) и для ползунков, созданных позже.
(function initRangeFill() {
    try {
        const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        if (desc && desc.set && desc.get) {
            Object.defineProperty(HTMLInputElement.prototype, 'value', {
                configurable: true,
                enumerable: desc.enumerable,
                get: desc.get,
                set(v) {
                    desc.set.call(this, v);
                    if (this.type === 'range') updateSeekFill(this);
                }
            });
        }
    } catch (e) { /* без патча заливка обновляется только при вводе */ }
    document.addEventListener('input', (e) => { if (e.target && e.target.type === 'range') updateSeekFill(e.target); }, true);
    const initAll = () => document.querySelectorAll('input[type="range"]').forEach(updateSeekFill);
    initAll();
    // Ползунки, которые строятся позже через innerHTML (громкость участника, демонстрации, плеера и т.д.),
    // получают значение атрибутом value, а не свойством — заливку для них считает наблюдатель.
    try {
        const mo = new MutationObserver((muts) => {
            for (const m of muts) {
                if (m.type === 'attributes') { if (m.target.type === 'range') updateSeekFill(m.target); continue; }
                m.addedNodes.forEach((n) => {
                    if (n.nodeType !== 1) return;
                    if (n.matches && n.matches('input[type="range"]')) updateSeekFill(n);
                    if (n.querySelectorAll) n.querySelectorAll('input[type="range"]').forEach(updateSeekFill);
                });
            }
        });
        mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['value', 'min', 'max'] });
    } catch (e) { /* без наблюдателя заливка у динамических ползунков появится только после ввода */ }
    // ползунки в скрытых вкладках/окнах получают значения позже — обновляем при открытии настроек
    document.addEventListener('click', (e) => { if (e.target && e.target.closest && e.target.closest('.settings-tab, #settings-btn')) setTimeout(initAll, 0); }, true);
})();


// ---------- Освобождение памяти, когда вкладка/окно неактивны ----------
// Если окно неактивно дольше 30 секунд, освобождаем то, что тяжелее всего и легко восстанавливается.
// Срабатывает и по нативным событиям Tauri (свернули, спрятали в трей), а не только по visibilitychange:
// в WebView2 он при сворачивании приходит не всегда. Если окно просто потеряло фокус, но видно на экране —
// ленту чата не трогаем (её могут читать), чистим только незаметное: звуки саундпада, кэш каналов, окно GIF.
//  • ленту чата вместе с картинками и GIF (декодированные кадры занимают больше всего памяти) —
//    при возврате история заново загружается с сервера (кэша каналов больше нет);
//  • декодированные звуки саундпада (AudioBuffer до сотен МБ у длинных файлов) — декодируются снова
//    при следующем нажатии, если ничего не играет.
// Звонок, голос, демонстрации, музыка и звуки уведомлений не затрагиваются.
const MEMORY_RELEASE_AFTER_MS = 30 * 1000;
let memoryReleaseTimer = null;

// Окно «не на экране» — свёрнуто или скрыто (не просто потеряло фокус: на втором мониторе чат читают).
function windowIsOffscreen() { return document.hidden || windowMinimized; }

// Дополнительно, только в приложении (Tauri/Windows): просим Rust-часть ужать рабочий набор процессов
// (Mute + WebView2) — команда trim_memory. Через 5 с после очистки (чтобы успела сработать сборка мусора),
// потом раз в 5 минут, пока окно остаётся свёрнутым. В обычном браузере и в старых сборках без команды
// ничего не происходит.
const NATIVE_TRIM_FIRST_MS = 5 * 1000;
const NATIVE_TRIM_EVERY_MS = 5 * 60 * 1000;
let nativeTrimTimer = null;
function stopNativeTrim() {
    if (nativeTrimTimer) { clearTimeout(nativeTrimTimer); nativeTrimTimer = null; }
}
async function nativeTrimTick() {
    nativeTrimTimer = null;
    const t = window.__TAURI__;
    if (!(t && t.core && typeof t.core.invoke === 'function')) return;
    let offscreen = windowIsOffscreen();
    if (!offscreen && typeof window.__nativeWindowHidden === 'function') offscreen = await window.__nativeWindowHidden();
    if (!offscreen || !windowIsInactive()) return; // окно вернулось на экран — больше не трогаем
    try {
        const r = await t.core.invoke('trim_memory');
        console.log('[Память] Рабочий набор ужат у процессов (ужато, найдено):', r);
    } catch (e) {
        return; // сборка приложения без команды trim_memory — повторять незачем
    }
    if (!nativeTrimTimer) nativeTrimTimer = setTimeout(nativeTrimTick, NATIVE_TRIM_EVERY_MS);
}

async function releaseInactiveMemory() {
    memoryReleaseTimer = null;
    if (!windowIsInactive()) return; // успели вернуться в окно
    let offscreen = windowIsOffscreen();
    if (!offscreen && typeof window.__nativeWindowHidden === 'function') offscreen = await window.__nativeWindowHidden();
    if (!windowIsInactive()) return; // пока ждали ответ Tauri, вернулись в окно
    const freed = [];

    // Безопасно даже если окно видно, но без фокуса: пользователь этого не заметит.
    if (typeof spBuffers !== 'undefined' && spBuffers.size && spPlaying.size === 0) {
        spBuffers.clear();
        freed.push('звуки саундпада');
    }
    if (chatHistoryCache.size) { chatHistoryCache.clear(); freed.push('кэш истории каналов'); }
    if (emojiPickerEl) {
        const grid = emojiPickerEl.querySelector('.emoji-grid');
        if (grid && grid.firstChild) { closeEmojiPicker(); grid.innerHTML = ''; freed.push('окно смайликов/GIF'); }
    }

    // Только когда окно действительно не на экране: лента чата вместе с картинками и GIF.
    if (offscreen) {
        if (selectedRoom && messagesDiv && messagesDiv.firstElementChild) {
            rememberChatReadPosition(chatRenderedRoom); // запоминаем, докуда дочитали
            clearChatMessages();                          // убирает и src картинок, и сами узлы
            lastMessageDateKey = null;
            chatRenderedRoom = null;
            chatMemoryReleased = true;
            freed.push('лента чата');
        }
        if (!nativeTrimTimer) nativeTrimTimer = setTimeout(nativeTrimTick, NATIVE_TRIM_FIRST_MS);
    } else {
        // Окно видно, но без фокуса — проверим ещё раз позже: вдруг его свернут/спрячут в трей без события.
        memoryReleaseTimer = setTimeout(releaseInactiveMemory, 60 * 1000);
    }
    if (freed.length) console.log('[Память] Окно неактивно — освобождено:', freed.join(', '));
}

function restoreAfterInactive() {
    if (!chatMemoryReleased) return;
    chatMemoryReleased = false;
    if (!selectedRoom) return;
    // Загружаем историю открытого канала заново; разделитель «Непрочитанные» и позиция чтения восстановятся
    unreadSnapshotByRoom.set(String(selectedRoom), { ids: getUnreadIds(selectedRoom), at: Date.now() });
    if (socket && socket.connected) socket.emit('select chat room', { room: selectedRoom });
}

// Единая точка: вызывается из applyLowPerfState — то есть по visibilitychange, blur/focus
// и нативным событиям окна Tauri (сворачивание, фокус, resize).
function syncMemoryRelease() {
    if (!windowIsOffscreen()) { restoreAfterInactive(); stopNativeTrim(); } // окно снова на экране — вернуть ленту чата
    if (windowIsInactive()) {
        if (!memoryReleaseTimer) memoryReleaseTimer = setTimeout(releaseInactiveMemory, MEMORY_RELEASE_AFTER_MS);
    } else if (memoryReleaseTimer) {
        clearTimeout(memoryReleaseTimer);
        memoryReleaseTimer = null;
    }
}
window.__syncMemoryRelease = syncMemoryRelease;
syncMemoryRelease();


// ---------- Мои GIF: раздел окна смайликов ----------
// В окне смайликов (кнопка рядом с полем чата) есть раздел «GIF» со своими GIF. Файл загружается обычным
// /upload (Cloudinary), в сообщение уходит ссылка-картинка, поэтому у остальных GIF выглядит как любая
// загруженная картинка. Список GIF хранится на устройстве, а при входе в аккаунт — ещё и на сервере
// (/auth/gifs), чтобы он был одинаковым на всех устройствах. Сами файлы с Cloudinary при удалении из
// коллекции не стираются: убирается только ссылка из вашего списка.
const MY_GIFS_KEY = 'mute_my_gifs_v1';
const MY_GIFS_SYNCED_KEY = 'mute_my_gifs_synced_for';
const MY_GIFS_MAX = 100;
const MY_GIF_MAX_BYTES = 8 * 1024 * 1024; // как лимит /upload на сервере
let myGifs = (function loadMyGifsLocal() {
    try {
        const a = JSON.parse(localStorage.getItem(MY_GIFS_KEY) || '[]');
        return Array.isArray(a) ? a.filter((g) => g && typeof g.id === 'string' && typeof g.url === 'string').slice(0, MY_GIFS_MAX) : [];
    } catch (e) { return []; }
})();
let myGifsPushTimer = null;
let myGifFileInput = null;
let myGifUploading = false;

function saveMyGifsLocal() {
    try { localStorage.setItem(MY_GIFS_KEY, JSON.stringify(myGifs)); } catch (e) { /* ignore */ }
    syncChatGifSaveButtons();
}

// Кнопки «+» у GIF в ленте чата: если гифка уже в коллекции — галочка вместо плюсика (и наоборот после удаления).
function syncChatGifSaveButtons() {
    const btns = document.querySelectorAll('.chat-gif-save');
    btns.forEach((b) => {
        const saved = myGifs.some((g) => g.url === b.dataset.url);
        if (b.classList.contains('saved') === saved) return;
        b.classList.toggle('saved', saved);
        b.innerHTML = saved ? GIF_ICON_CHECK : GIF_ICON_PLUS_SM;
        b.title = saved ? 'Уже в коллекции' : 'Добавить в мои GIF';
    });
}

// Уменьшенное превью: Cloudinary умеет сжимать и анимированные GIF; если не вышло — покажем оригинал
function gifThumbUrl(url) {
    return /\/image\/upload\//.test(url) && !/\/image\/upload\/[^/]*\bw_\d+/.test(url)
        ? url.replace('/image/upload/', '/image/upload/w_240,c_limit/')
        : url;
}

function gifTabIndex() { return EMOJI_CATEGORIES.length + 1; }
function isGifTabOpen() {
    return !!(emojiPickerEl && emojiPickerEl.classList.contains('open') && emojiPickerState && emojiPickerState.allowGif && emojiPickerState.tab === gifTabIndex());
}

// Кнопка GIF подсвечивается, пока открыт раздел GIF (у кнопки смайликов иконка теперь всегда смайлик)
function updateEmojiBtnIcon() {
    const gb = document.getElementById('gif-btn');
    if (gb) gb.classList.remove('active');   // без подложки: раздел GIF не подсвечивает кнопку
    const eb = document.getElementById('emoji-btn');
    if (eb) eb.classList.remove('show-gif');
}

let gifLinkDraft = ''; // набранное в поле ссылки (сохраняется при перерисовке раздела)
let gifAddMode = null;  // null — плитка «Добавить GIF»; 'menu' — выбор «Файлом / По ссылке»; 'link' — поле для ссылки
const looksLikeUrl = (v) => /^https?:\/\/\S+$/i.test(String(v || '').trim());

const GIF_ICON_PLUS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"></path></svg>';
const GIF_ICON_FILE = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path><path d="M14 3v5h5"></path></svg>';
const GIF_ICON_LINK = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"></path><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"></path></svg>';
const GIF_ICON_BACK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"></path></svg>';

function setGifAddMode(mode) {
    gifAddMode = mode;
    refreshGifTabIfOpen();
}

// Плитка «Добавить GIF» → выбор способа: файлом или по ссылке (ссылка вставляется в поле, GIF добавляется сразу)
function buildGifAddControl() {
    if (gifAddMode === 'link') {
        const row = document.createElement('div');
        row.className = 'gif-link-row';
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'gif-link-back';
        back.title = 'Назад';
        back.innerHTML = GIF_ICON_BACK;
        back.disabled = myGifUploading;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'gif-link-input';
        input.placeholder = 'Вставьте ссылку на GIF';
        input.maxLength = 1000;
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.value = gifLinkDraft;
        input.disabled = myGifUploading;
        const linkBtn = document.createElement('button');
        linkBtn.type = 'button';
        linkBtn.className = 'gif-link-btn';
        linkBtn.textContent = myGifUploading ? 'Добавляю…' : 'Добавить';
        linkBtn.disabled = myGifUploading;
        const submit = () => { gifLinkDraft = input.value; return addMyGifFromUrl(input.value); }; // при ошибке адрес остаётся в поле, его можно поправить
        back.addEventListener('click', () => setGifAddMode('menu'));
        input.addEventListener('input', () => { gifLinkDraft = input.value; });
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
        input.addEventListener('paste', () => setTimeout(() => { gifLinkDraft = input.value; if (looksLikeUrl(input.value)) submit(); }, 0));
        linkBtn.addEventListener('click', submit);
        row.append(back, input, linkBtn);
        if (!myGifUploading) setTimeout(() => input.focus(), 0);
        return row;
    }
    if (gifAddMode === 'menu') {
        const menu = document.createElement('div');
        menu.className = 'gif-add-menu';
        const mk = (cls, icon, label, onClick) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = cls;
            b.innerHTML = icon + '<span>' + label + '</span>';
            b.addEventListener('click', onClick);
            return b;
        };
        menu.append(
            mk('gif-add-opt gif-add-file', GIF_ICON_FILE, 'Файлом', () => { gifAddMode = null; pickGifFiles(); refreshGifTabIfOpen(); }),
            mk('gif-add-opt gif-add-link', GIF_ICON_LINK, 'По ссылке', () => setGifAddMode('link'))
        );
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'gif-link-back';
        close.title = 'Отмена';
        close.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
        close.addEventListener('click', () => setGifAddMode(null));
        menu.appendChild(close);
        return menu;
    }
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'my-gif-add';
    add.innerHTML = GIF_ICON_PLUS + '<span>' + (myGifUploading ? 'Загрузка…' : 'Добавить GIF') + '</span>';
    add.disabled = myGifUploading;
    add.addEventListener('click', () => setGifAddMode('menu'));
    return add;
}

// ---------- Поиск гифок в бесплатной библиотеке (Klipy; запросы идут через наш сервер) ----------
let gifSource = 'mine';          // 'mine' — мои GIF, 'search' — поиск в библиотеке
let gifSearchQuery = '';
let gifSearchItems = [];
let gifSearchPage = 1;
let gifSearchHasNext = false;
let gifSearchLoading = false;
let gifSearchError = '';
let gifSearchConfigured = true;
let gifSearchReq = 0;
let gifSearchTimer = null;
let gifSearchLoaded = false;

async function gifSearchLoad(reset) {
    const my = ++gifSearchReq;
    if (reset) { gifSearchPage = 1; gifSearchItems = []; gifSearchHasNext = false; }
    gifSearchLoading = true; gifSearchError = '';
    gifSearchRenderResults();
    try {
        const u = encodeURIComponent((currentUser && currentUser.username) || '');
        const r = await fetch('/api/gifs?q=' + encodeURIComponent(gifSearchQuery.trim()) + '&page=' + gifSearchPage + '&u=' + u);
        const d = await r.json().catch(() => ({}));
        if (my !== gifSearchReq) return;   // пришёл устаревший ответ
        if (!r.ok) throw new Error(d.error || 'Не удалось получить гифки');
        gifSearchConfigured = d.configured !== false;
        gifSearchItems = gifSearchItems.concat(d.items || []);
        gifSearchHasNext = !!d.hasNext;
        gifSearchLoaded = true;
    } catch (e) {
        if (my !== gifSearchReq) return;
        gifSearchError = (e && e.message) || 'Не удалось получить гифки';
    } finally {
        if (my === gifSearchReq) { gifSearchLoading = false; gifSearchRenderResults(); }
    }
}

function sendRemoteGif(url, name) {
    if (!url || messageInput.disabled) return;
    sendChatPayloadAndStick({ text: '', attachments: [{ kind: 'image', url, name: name || 'GIF', size: null }] });
    messageInput.focus();
}

function gifSearchRenderResults() {
    const box = document.getElementById('gif-search-results');
    if (!box) return;
    box.innerHTML = '';
    if (!gifSearchConfigured) {
        const m = document.createElement('div');
        m.className = 'emoji-empty';
        m.textContent = 'Поиск гифок ещё не настроен: на сервере нужно задать KLIPY_API_KEY (бесплатный ключ на partner.klipy.com).';
        box.appendChild(m);
        return;
    }
    gifSearchItems.forEach((g) => {
        const item = document.createElement('div');
        item.className = 'my-gif';
        item.dataset.remoteUrl = g.url;
        item.dataset.remoteName = g.title || 'GIF';
        item.title = g.title || 'GIF';
        if (g.w && g.h) item.style.aspectRatio = g.w + ' / ' + g.h;
        const img = document.createElement('img');
        img.alt = g.title || 'GIF';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.draggable = false;
        img.src = g.preview || g.url;
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'my-gif-save' + (myGifs.some((x) => x.url === g.url) ? ' saved' : '');
        save.title = 'Добавить в мою коллекцию';
        save.innerHTML = save.classList.contains('saved') ? GIF_ICON_CHECK : GIF_ICON_PLUS_SM;
        item.append(img, save);
        box.appendChild(item);
    });
    const note = document.createElement('div');
    note.className = 'emoji-empty gif-search-note';
    if (gifSearchLoading) note.textContent = 'Загрузка…';
    else if (gifSearchError) note.textContent = gifSearchError;
    else if (!gifSearchItems.length && gifSearchLoaded) note.textContent = 'Ничего не найдено';
    else if (gifSearchHasNext) {
        const more = document.createElement('button');
        more.type = 'button'; more.className = 'gif-link-btn gif-more-btn'; more.textContent = 'Показать ещё';
        more.addEventListener('click', () => { gifSearchPage += 1; gifSearchLoad(false); });
        note.appendChild(more);
    } else if (gifSearchItems.length) { note.textContent = 'Гифки от Klipy'; }
    if (note.textContent || note.firstChild) box.appendChild(note);
}

function buildGifSearchPanel() {
    const wrap = document.createElement('div');
    wrap.className = 'gif-search-wrap';
    const row = document.createElement('div');
    row.className = 'gif-search-row';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'gif-link-input gif-search-input';
    input.placeholder = 'Поиск гифок…';
    input.maxLength = 80;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.value = gifSearchQuery;
    input.addEventListener('input', () => {
        gifSearchQuery = input.value;
        clearTimeout(gifSearchTimer);
        gifSearchTimer = setTimeout(() => gifSearchLoad(true), 350);   // ждём, пока человек допечатает
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(gifSearchTimer); gifSearchLoad(true); } });
    row.appendChild(input);
    const results = document.createElement('div');
    results.id = 'gif-search-results';
    results.className = 'gif-search-results';
    wrap.append(row, results);
    setTimeout(() => input.focus(), 0);
    return wrap;
}

function buildGifSourceSwitch() {
    const sw = document.createElement('div');
    sw.className = 'gif-source-switch';
    [['mine', 'Мои'], ['search', 'Поиск']].forEach(([id, label]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'gif-source-btn' + (gifSource === id ? ' active' : '');
        b.textContent = label;
        b.addEventListener('click', () => {
            if (gifSource === id) return;
            gifSource = id;
            gifAddMode = null;
            refreshGifTabIfOpen();
        });
        sw.appendChild(b);
    });
    return sw;
}

function renderMyGifGrid(grid) {
    grid.innerHTML = '';
    grid.appendChild(buildGifSourceSwitch());
    if (gifSource === 'search') {
        grid.appendChild(buildGifSearchPanel());
        if (!gifSearchLoaded && !gifSearchLoading) gifSearchLoad(true);   // сначала показываем популярные
        else gifSearchRenderResults();
        return;
    }
    grid.appendChild(buildGifAddControl());

    if (!myGifs.length) {
        const empty = document.createElement('div');
        empty.className = 'emoji-empty';
        empty.textContent = 'Здесь будут ваши GIF. Нажмите «Добавить GIF»: можно выбрать файл (до 8 МБ) или вставить ссылку.';
        grid.appendChild(empty);
        return;
    }
    myGifs.forEach((g) => {
        const item = document.createElement('div');
        item.className = 'my-gif';
        item.dataset.id = g.id;
        item.title = g.name || 'GIF';
        const img = document.createElement('img');
        img.alt = g.name || 'GIF';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.draggable = false;
        img.src = gifThumbUrl(g.url);
        img.addEventListener('error', () => { if (img.src !== g.url) img.src = g.url; }, { once: true });
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'my-gif-del';
        del.title = 'Убрать из коллекции';
        del.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
        item.append(img, del);
        grid.appendChild(item);
    });
}

function gifNameFromUrl(u) {
    try {
        const seg = decodeURIComponent(new URL(u).pathname.split('/').filter(Boolean).pop() || '');
        const name = seg.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[-_]+/g, ' ').trim().slice(0, 60);
        return name || 'GIF';
    } catch (e) { return 'GIF'; }
}

// Ссылка на GIF → сервер сам скачивает файл и кладёт в наш Cloudinary, в коллекцию попадает уже наша ссылка
async function addMyGifFromUrl(raw) {
    const url = String(raw || '').trim();
    if (!url) { showToast('Вставьте ссылку на GIF'); return false; }
    if (/^http:\/\//i.test(url)) { showToast('Нужна ссылка, начинающаяся с https://'); return false; }
    if (!/^https:\/\/\S{4,}$/i.test(url)) { showToast('Это не похоже на ссылку. Пример: https://…/cat.gif'); return false; }
    if (myGifUploading) { showToast('GIF уже загружаются — дождитесь окончания'); return false; }
    if (myGifs.length >= MY_GIFS_MAX) { showToast(`В коллекции не больше ${MY_GIFS_MAX} GIF`); return false; }
    myGifUploading = true;
    refreshGifTabIfOpen(); // кнопка станет «Добавляю…»
    try {
        let res;
        try {
            res = await fetch('/api/gif-from-url', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url })
            });
        } catch (netErr) {
            throw new Error('Нет связи с сервером. Попробуйте ещё раз.');
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.url) throw new Error(data.error || 'Не удалось добавить GIF по ссылке');
        myGifs.unshift({
            id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            url: data.url,
            name: gifNameFromUrl(url),
            at: Date.now()
        });
        gifLinkDraft = '';
        gifAddMode = null;
        saveMyGifsLocal();
        scheduleMyGifsPush();
        showToast('GIF добавлен в вашу коллекцию');
        return true;
    } catch (err) {
        showToast(err && err.message ? err.message : 'Не удалось добавить GIF по ссылке');
        return false;
    } finally {
        myGifUploading = false;
        refreshGifTabIfOpen();
    }
}

function refreshGifTabIfOpen() {
    if (isGifTabOpen()) renderEmojiGrid();
}

// Добавляет GIF в личную коллекцию по готовой ссылке (из поиска или из чата).
// Ссылки нашего Cloudinary и Klipy сервер принимает как есть, остальные он сам скачивает (addMyGifFromUrl).
function isDirectGifHost(url) {
    try {
        const h = new URL(url).hostname.toLowerCase();
        return h === 'res.cloudinary.com' || /(^|\.)klipy\.(com|co)$/.test(h);
    } catch (e) { return false; }
}
async function addGifToCollection(url, name) {
    url = String(url || '').trim();
    if (!/^https:\/\//i.test(url)) { showToast('Не удалось добавить этот GIF'); return false; }
    if (myGifs.some((g) => g.url === url)) { showToast('Этот GIF уже в вашей коллекции'); return true; }
    if (myGifs.length >= MY_GIFS_MAX) { showToast(`В коллекции не больше ${MY_GIFS_MAX} GIF`); return false; }
    if (!isDirectGifHost(url)) return addMyGifFromUrl(url);
    myGifs.unshift({
        id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        url,
        name: String(name || '').trim().slice(0, 60) || gifNameFromUrl(url),
        at: Date.now()
    });
    saveMyGifsLocal();
    scheduleMyGifsPush();
    showToast('GIF добавлен в вашу коллекцию');
    refreshGifTabIfOpen();
    return true;
}

function sendMyGif(g) {
    if (!g || messageInput.disabled) return;
    sendChatPayloadAndStick({ text: '', attachments: [{ kind: 'image', url: g.url, name: g.name || 'GIF', size: null }] });
    messageInput.focus();
}

function removeMyGif(id) {
    myGifs = myGifs.filter((g) => g.id !== id);
    saveMyGifsLocal();
    scheduleMyGifsPush();
    refreshGifTabIfOpen();
}

function pickGifFiles() {
    if (!myGifFileInput) {
        myGifFileInput = document.createElement('input');
        myGifFileInput.type = 'file';
        myGifFileInput.accept = 'image/gif';
        myGifFileInput.multiple = true;
        myGifFileInput.style.display = 'none';
        document.body.appendChild(myGifFileInput);
        myGifFileInput.addEventListener('change', async () => {
            const files = Array.from(myGifFileInput.files || []);
            myGifFileInput.value = '';
            if (files.length) await addMyGifFiles(files);
        });
    }
    myGifFileInput.click();
}

async function addMyGifFiles(files) {
    if (myGifUploading) { showToast('GIF уже загружаются — дождитесь окончания'); return; }
    myGifUploading = true;
    let added = 0;
    try {
        for (const file of files) {
            if (myGifs.length >= MY_GIFS_MAX) { showToast(`В коллекции не больше ${MY_GIFS_MAX} GIF`); break; }
            if (!/^image\/gif$/i.test(file.type) && !/\.gif$/i.test(file.name)) { showToast(`«${file.name}» — не GIF`); continue; }
            if (file.size > MY_GIF_MAX_BYTES) { showToast(`«${file.name}» больше 8 МБ — выберите файл поменьше`); continue; }
            try {
                const fd = new FormData();
                fd.append('image', file);
                const data = await postFormWithProgress('/upload', fd, () => {});
                if (!data || !data.url) throw new Error('сервер не вернул ссылку');
                if (myGifs.some((g) => g.url === data.url)) continue;
                myGifs.unshift({
                    id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                    url: data.url,
                    name: file.name.replace(/\.gif$/i, '').slice(0, 60) || 'GIF',
                    at: Date.now()
                });
                added++;
            } catch (err) {
                if (err && err.message === 'cancelled') break;
                console.error('[GIF] Не удалось загрузить', file.name, err);
                showToast(`Не удалось загрузить «${file.name}»: ${err && err.message ? err.message : err}`);
            }
        }
    } finally {
        myGifUploading = false;
    }
    if (added) {
        saveMyGifsLocal();
        scheduleMyGifsPush();
        showToast(added === 1 ? 'GIF добавлен в вашу коллекцию' : `Добавлено GIF: ${added}`);
        // окно закрывается при выборе файла (смена фокуса) — открываем его снова на разделе GIF
        const btn = document.getElementById('gif-btn') || document.getElementById('emoji-btn');
        if (btn && !btn.disabled) {
            if (emojiPickerEl && emojiPickerEl.classList.contains('open')) refreshGifTabIfOpen();
            else openEmojiPicker({ anchor: btn, onPick: insertEmojiIntoInput, quick: false, closeOnPick: true, allowGif: true, startTab: gifTabIndex() });
        }
    }
}

// ---- синхронизация с аккаунтом ----
function scheduleMyGifsPush(delay = 800) {
    if (!currentUser.token) return; // гость: только на этом устройстве
    clearTimeout(myGifsPushTimer);
    myGifsPushTimer = setTimeout(async () => {
        try {
            await authFetch('/auth/gifs', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ gifs: myGifs })
            });
        } catch (e) { /* повторим при следующем изменении или входе */ }
    }, delay);
}

async function syncMyGifsFromServer() {
    if (!currentUser.token) return;
    try {
        const res = await authFetch('/auth/gifs');
        if (!res.ok) return;
        const data = await res.json();
        const server = Array.isArray(data.gifs) ? data.gifs : [];
        const syncedFor = localStorage.getItem(MY_GIFS_SYNCED_KEY);
        if (!server.length && myGifs.length && syncedFor !== currentUser.username) {
            // первый вход этого ника на устройстве: на сервере пусто, а локально GIF уже есть — отправляем их
            scheduleMyGifsPush(0);
        } else {
            myGifs = server.slice(0, MY_GIFS_MAX); // дальше источник истины — сервер (удаления тоже синхронизируются)
            saveMyGifsLocal();
            refreshGifTabIfOpen();
        }
        localStorage.setItem(MY_GIFS_SYNCED_KEY, currentUser.username);
    } catch (e) { /* нет связи — остаёмся на локальной коллекции */ }
}


// =====================================================================
// ИГРЫ В MUTE: /game открывает экран выбора, /geo и /chess запускают игру сразу
// =====================================================================
(function setupMuteGames() {
    const style = document.createElement('style');
    style.textContent = `
    .main-content{position:relative}
    #game-overlay{position:absolute;inset:0;z-index:30;background:var(--bg-app,#0e1016);display:flex;flex-direction:column;min-width:0}
    #game-overlay iframe{flex:1;border:0;width:100%;height:100%;background:var(--bg-app,#0e1016)}
    #game-overlay-close{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);z-index:2;padding:9px 20px;border:1px solid rgba(255,255,255,.14);border-radius:12px;background:rgba(20,22,28,.45);color:rgba(255,255,255,.78);font:600 13px system-ui,sans-serif;cursor:pointer;backdrop-filter:blur(12px) saturate(1.4);-webkit-backdrop-filter:blur(12px) saturate(1.4);box-shadow:0 4px 20px rgba(0,0,0,.18);transition:background .2s,border-color .2s,color .2s,box-shadow .2s}
    #game-overlay-close:hover{background:rgba(231,76,60,.92);border-color:#e74c3c;color:#fff;box-shadow:0 0 20px rgba(231,76,60,.6)}
    #game-overlay-close{display:none}
    #game-overlay.in-game #game-overlay-close{display:block}
    /* Пока открыта игра, всё под ней скрыто и не должно участвовать в композитинге: на части видеокарт
       WebView2 из-за слоёв с размытием под iframe даёт тёмные вспышки и полосы при движении мыши */
    body.game-open .main-content > :not(#game-overlay){visibility:hidden !important}
    /* Блюр отключаем только у скрытого под игрой интерфейса (он и вызывал вспышки на части видеокарт).
       Всё, что рисуется ПОВЕРХ игры — окно настроек и другие окна, меню по правой кнопке, выпадающие списки,
       саундпад, микшер, подсказки, уведомления, кнопка выхода из игры — сохраняет своё стекло с размытием
       самой игры. В «Лёгком интерфейсе» блюр по-прежнему выключен везде. */
    body.game-open .main-content > :not(#game-overlay),
    body.game-open .main-content > :not(#game-overlay) *,
    body.game-open .top-bar,
    body.game-open .top-bar *{backdrop-filter:none !important;-webkit-backdrop-filter:none !important}
    body.game-open .top-bar{display:none !important}
    /* Окно поверх игры: размываем саму игру фильтром на iframe — это настоящий блюр и не зависит от того,
       захватывает ли backdrop-filter содержимое iframe (в WebView2 оно часто остаётся резким). */
    #game-overlay{overflow:hidden}
    #game-overlay iframe{transition:filter .15s}
    body.game-open.modal-over-game #game-overlay iframe{filter:blur(2px)}
    html.light-ui body.game-open.modal-over-game #game-overlay iframe{filter:none}
    #game-server-icon{font-size:22px;flex-shrink:0;user-select:none}
    /* Пока игра открыта: левая колонка сжимается до узкой полоски серверов, участники канала и плеер скрыты,
       а кнопки микрофона/звука/саундпада/настроек выстраиваются в вертикальный столбик под иконками. */
    body.game-open .left-col{width:72px !important}
    body.game-open .left-top > .sidebar,
    body.game-open #sidebar-resizer{display:none !important}
    body.game-open .bottom-actions .playlist-widget,
    body.game-open .bottom-actions .listen-session-bar{display:none !important}
    body.game-open .left-col > .bottom-actions{margin:0 6px 8px;min-width:calc(100% - 12px);padding:6px 4px}
    body.game-open .bottom-actions .action-row{flex-direction:column;align-items:stretch;gap:6px}
    body.game-open .left-col > .bottom-actions{padding:9px 4px !important}
    body.game-open .bottom-actions .icon-btn{height:36px !important;min-height:36px}
    /* окно подтверждения выхода из игры (в стиле окон приложения) */
    .gc-overlay{position:fixed;inset:0;z-index:1000000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.4);backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px);animation:gc-ov-in .15s ease}
    .gc-card{width:380px;max-width:calc(100vw - 32px);box-sizing:border-box;background:color-mix(in srgb,var(--bg-card,#1f2126) var(--confirm-mix,50%),transparent);backdrop-filter:blur(var(--confirm-blur,16px));-webkit-backdrop-filter:blur(var(--confirm-blur,16px));color:var(--text,#f3f4f6);border:1px solid var(--border,#303137);border-radius:18px;padding:26px 28px 24px;box-shadow:0 20px 45px rgba(0,0,0,.45);display:flex;flex-direction:column;gap:16px;animation:gc-dlg-in .15s ease}
    @keyframes gc-ov-in{from{background-color:rgba(0,0,0,0);backdrop-filter:blur(0);-webkit-backdrop-filter:blur(0)}}
    @keyframes gc-dlg-in{from{backdrop-filter:blur(0);-webkit-backdrop-filter:blur(0);background-color:transparent;border-color:transparent;box-shadow:none;transform:scale(.97)}}
    @keyframes gc-child-in{from{opacity:0}}
    .gc-card>*{animation:gc-child-in .15s ease}
    /* уход: блюр фона и окна плавно сходит на нет, затем окно убирается из DOM */
    .gc-overlay.un-closing{background-color:rgba(0,0,0,0);backdrop-filter:blur(0);-webkit-backdrop-filter:blur(0);pointer-events:none;transition:background-color .15s ease,backdrop-filter .15s ease,-webkit-backdrop-filter .15s ease}
    .gc-overlay.un-closing .gc-card{backdrop-filter:blur(0);-webkit-backdrop-filter:blur(0);background-color:transparent;border-color:transparent;box-shadow:none;transform:scale(.97);animation:none;transition:backdrop-filter .15s ease,-webkit-backdrop-filter .15s ease,background-color .15s ease,border-color .15s ease,box-shadow .15s ease,transform .15s ease}
    .gc-overlay.un-closing .gc-card>*{opacity:0;animation:none;transition:opacity .15s ease}
    html.light-ui .gc-overlay,html.light-ui .gc-card,html.light-ui .gc-card>*{animation:none;transition:none}
    .gc-head{display:flex;align-items:center;gap:14px}
    .gc-icon{width:46px;height:46px;flex-shrink:0;border-radius:14px;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--danger,#ef4444) 15%,transparent);color:var(--danger,#ef4444)}
    .gc-card h3{margin:0;font-size:18px;font-weight:700;color:var(--text,#f3f4f6)}
    .gc-sub{margin-top:2px;font-size:13px;color:var(--text-muted,#9ca3af);line-height:1.45}
    .gc-btns{display:flex;gap:10px}
    .gc-btns button{flex:1;padding:12px;border:0;border-radius:10px;font:inherit;font-size:14px;font-weight:600;cursor:pointer;transition:background .2s,transform .1s}
    .gc-btns button:active{transform:scale(.97)}
    .gc-cancel{background:var(--bg-elevated,#2d2f34);color:var(--text,#f3f4f6)}
    .gc-cancel:hover{background:var(--bg-elevated-hover,#434549)}
    .gc-ok{background:var(--danger,#ef4444);color:#fff}
    .gc-ok:hover{filter:brightness(.9)}`;
    document.head.appendChild(style);

    const SVG = (inner) => '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
    const GAMES = {
        picker: { title: 'Игры', url: '/games.html', icon: SVG('<rect x="2.5" y="7" width="19" height="11" rx="5"/><path d="M7.5 10.5v4M5.5 12.5h4"/><circle cx="15.5" cy="11.5" r=".9" fill="currentColor"/><circle cx="18" cy="13.7" r=".9" fill="currentColor"/>') },
        geo:    { title: 'GeoGame', url: '/geo.html', icon: SVG('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18"/>') },
        chess:  { title: 'Шахматы', url: '/chess.html', icon: SVG('<text x="12" y="19.5" text-anchor="middle" font-size="21" stroke="none" fill="currentColor" font-family="Segoe UI Symbol,Noto Sans Symbols 2,Apple Symbols,DejaVu Sans,sans-serif">\u265E\uFE0E</text>') },
    };
    const gameInfo = (g) => GAMES[g] || GAMES.geo;

    let gameOverlay = null;     // { el, iframe, icon, sessionId, isHost, game, code }  (game === 'picker' — экран выбора)

    // Запоминаем открытую игру (на время жизни вкладки), чтобы после обновления страницы (F5)
    // вернуть человека в ту же комнату, а не выкидывать из игры.
    const RESUME_GAME_KEY = 'mute_resume_game';
    function saveResumeGame(g) {
        try {
            // игровой хаб, партия с ботом или комната с кодом (лобби / идущая игра); иначе — нечего восстанавливать
            if (g && g.game && (g.game === 'picker' || g.bot || g.code)) {
                sessionStorage.setItem(RESUME_GAME_KEY, JSON.stringify({ game: g.game, code: g.code || null, bot: !!g.bot, host: !!g.isHost, user: currentUser.username || '' }));
            } else sessionStorage.removeItem(RESUME_GAME_KEY);
        } catch (e) { /* ignore */ }
    }
    const isBotQuery = (query) => /(?:^|&)mode=bot(?:&|$)/.test(query || '');
    function clearResumeGame() { try { sessionStorage.removeItem(RESUME_GAME_KEY); } catch (e) { /* ignore */ } }
    const bridgeListeners = []; // [event, cb] — снимаем при закрытии игры

    // Иконка игр — постоянный «канал» в самом низу списка серверов (лежит в index.html после списка, поэтому всегда последняя).
    const gameIcon = document.getElementById('game-server-icon');
    function resetGameIcon() {
        if (!gameIcon) return;
        gameIcon.classList.remove('active');
        gameIcon.title = GAMES.picker.title;
        gameIcon.innerHTML = GAMES.picker.icon;
    }
    resetGameIcon();
    if (gameIcon) {
        const toggleGames = () => {
            if (!gameOverlay) { openGame('picker', '', null, false); return; }       // игра не открыта — показываем выбор игр
            setGameVisible(gameOverlay.el.style.display === 'none');                // открыта — прячем/показываем окно
        };
        gameIcon.addEventListener('click', toggleGames);
        gameIcon.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleGames(); } });
    }

    window.muteGameBridge = {
        request(type, payload) {
            return new Promise((resolve, reject) => {
                socket.timeout(20000).emit('game:req', { type, payload }, (err, res) => {
                    if (err) return reject(new Error('Нет ответа от сервера'));
                    if (res && res.error) return reject(new Error(res.error));
                    resolve(res || {});
                });
            });
        },
        on(event, cb) { socket.on(event, cb); bridgeListeners.push([event, cb]); },
        profile() {
            return { displayName: currentUser.displayName || currentUser.username, photoURL: currentUser.avatar || '' };
        },
        // Кого можно пригласить: участники ВСЕХ ваших серверов (не только открытого сейчас) —
        // быть в звонке для этого не нужно. Списки недостающих серверов подгружаются сами.
        members() {
            const me = String(currentUser.username || '').toLowerCase();
            const seen = new Map();
            const codes = new Set();
            document.querySelectorAll('[data-room]').forEach((b) => {
                const c = customCodeFromRoomName(b.getAttribute('data-room'));
                if (c) codes.add(c);
            });
            const cur = customCodeFromRoomName(currentUser.room || selectedRoom);
            if (cur) codes.add(cur);
            codes.forEach((code) => {
                const list = mentionMembersCache[code];
                if (!list) { try { socket.emit('get server members', { code }); } catch (e) { /* ignore */ } return; }
                list.forEach((m) => {
                    if (!m || !m.username) return;
                    const key = m.username.toLowerCase();
                    if (key === me) return;
                    const prev = seen.get(key);
                    // если человек есть на нескольких серверах — «в сети», если хоть где-то в сети
                    if (prev) { prev.online = prev.online || !!m.online; if (!prev.avatar) prev.avatar = m.avatar || ''; return; }
                    seen.set(key, { username: m.username, avatar: m.avatar || '', online: !!m.online });
                });
            });
            return [...seen.values()].sort((a, b) => (b.online - a.online) || a.username.localeCompare(b.username));
        }
    };

    // Игра — «отдельный сервер»: иконка в списке серверов, окно занимает область справа от каналов (шапка остаётся).
    function setGameVisible(visible) {
        if (!gameOverlay) return;
        gameOverlay.el.style.display = visible ? 'flex' : 'none';
        gameOverlay.icon.classList.toggle('active', visible);
        document.body.classList.toggle('game-open', visible);
        if (visible && !document.hidden && typeof resumeAllGifs === 'function') resumeAllGifs();
        if (visible) {
            // карта и панорама в скрытом окне теряют размер — сообщаем им, что окно снова видно
            try { gameOverlay.iframe.contentWindow.dispatchEvent(new Event('resize')); } catch (e) {}
        }
    }

    // В играх правая кнопка мыши не работает: меню браузера и приложения над игрой не открываются.
    (function blockRightClickInGames() {
        const go = document.getElementById('game-overlay');
        if (go) go.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); }, true);
    })();

    // Класс modal-over-game на body, пока над игрой открыто какое-либо окно (настройки, диалоги…) или всплывающее
    // меню (по правой кнопке, саундпад, микшер громкости). Пока класс есть, сама игра размывается (см. стили выше):
    // backdrop-filter в WebView2 содержимое iframe часто не захватывает, а размытие самого iframe работает всегда.
    // Подсказки (.ui-tip) сюда не входят — они появляются при каждом наведении, и игра бы мигала.
    (function watchModalsOverGame() {
        const WINDOWS = '.modal-overlay:not(.profile-card-overlay), .un-overlay, .gc-overlay';
        const MENUS = '.ctx-menu, .soundpad-pop, .volume-mixer, .user-volume-popover, .us-menu, .uc-pop';
        const watched = new WeakSet();
        const isShown = (el) => {
            if (el.classList && el.classList.contains('un-closing')) return false;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || !(parseFloat(cs.opacity) > 0)) return false;
            return el.getClientRects().length > 0;
        };
        const update = () => {
            let open = false;
            document.querySelectorAll(WINDOWS + ', ' + MENUS).forEach((el) => {
                if (!open && isShown(el)) open = true;
            });
            document.body.classList.toggle('modal-over-game', open);
        };
        const mo = new MutationObserver(update);
        const attach = () => {
            document.querySelectorAll('.modal-overlay, .un-overlay, .gc-overlay, ' + MENUS).forEach((el) => {
                if (watched.has(el)) return;
                watched.add(el);
                mo.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
            });
            update();
        };
        new MutationObserver(attach).observe(document.body, { childList: true });
        new MutationObserver(attach).observe(document.documentElement, { childList: true });
        attach();
        // игра открылась/закрылась — класс game-open меняется, пересчитываем
        new MutationObserver(update).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    })();

    // Окно подтверждения выхода — такое же, как при выходе из лобби внутри игры
    function confirmExitGame(onConfirm) {
        if (document.querySelector('.gc-overlay')) return;
        // Окно рисуем ВНУТРИ игры тем же MuteUI.confirm, что и «Сдаться»: стекло окна видит страницу игры,
        // поэтому ползунок блюра окна работает (поверх iframe backdrop-filter в WebView2 игру не захватывает).
        try {
            const w = gameOverlay && gameOverlay.iframe && gameOverlay.iframe.contentWindow;
            if (w && w.MuteUI && typeof w.MuteUI.confirm === 'function' && w.document && w.document.body) {
                if (w.document.querySelector('.un-overlay')) return;
                w.MuteUI.confirm({ title: 'Выйти из игры?', text: 'Вы покинете игру и вернётесь в Mute', icon: 'exit', yes: 'Выйти', no: 'Отмена', danger: true })
                    .then((ok) => { if (ok) onConfirm(); });
                return;
            }
        } catch (e) { /* игра ещё не загрузилась / недоступна — окно ниже */ }
        const overlay = document.createElement('div');
        overlay.className = 'gc-overlay';
        const card = document.createElement('div');
        card.className = 'gc-card';
        card.innerHTML = `
            <div class="gc-head">
                <div class="gc-icon"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg></div>
                <div><h3>Выйти из игры?</h3><div class="gc-sub">Вы покинете игру и вернётесь в Mute</div></div>
            </div>
            <div class="gc-btns">
                <button type="button" class="gc-cancel">Отмена</button>
                <button type="button" class="gc-ok">Выйти</button>
            </div>`;
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
        const close = () => {
            document.removeEventListener('keydown', onKey, true);
            if (overlay.classList.contains('un-closing')) return;
            if (document.documentElement.classList.contains('light-ui')) { overlay.remove(); return; }
            overlay.classList.add('un-closing');
            setTimeout(() => overlay.remove(), 170);
        };
        document.addEventListener('keydown', onKey, true);
        card.querySelector('.gc-cancel').onclick = close;
        card.querySelector('.gc-ok').onclick = () => { close(); onConfirm(); };
        overlay.onclick = (e) => { if (e.target === overlay) close(); };
    }

    function codeFromQuery(query) {
        const m = /(?:^|&)code=(\d{4})(?:&|$)/.exec(query || '');
        return m ? m[1] : null;
    }

    function openGame(game, query, sessionId, isHost) {
        if (gameOverlay) return false;
        const host = document.querySelector('.main-content');
        if (!host || !gameIcon) return false;
        const el = document.createElement('div');
        el.id = 'game-overlay';
        const iframe = document.createElement('iframe');
        iframe.setAttribute('allow', 'fullscreen; geolocation');
        iframe.src = gameInfo(game).url + (query ? '?' + query : '');
        const close = document.createElement('button');
        close.id = 'game-overlay-close';
        close.textContent = '✕ Выйти из игры';
        close.onclick = () => confirmExitGame(() => closeGame(false));
        el.append(iframe, close);
        host.appendChild(el);

        const icon = gameIcon;
        icon.title = gameInfo(game).title;
        icon.innerHTML = gameInfo(game).icon;

        gameOverlay = { el, iframe, icon, sessionId, isHost, game, code: codeFromQuery(query), bot: isBotQuery(query) };
        saveResumeGame(gameOverlay);
        setGameVisible(true);
        try { window.muteGameBridge.members(); } catch (e) { /* заранее подгружаем списки участников всех серверов для приглашений */ }
        return true;
    }

    // Экран выбора уже открыт как «канал» — выбранная игра заменяет его в том же окне и на той же иконке
    function replacePicker(game, query, sessionId, isHost) {
        const g = gameOverlay;
        if (!g || g.game !== 'picker') return false;
        g.game = game; g.sessionId = sessionId; g.isHost = isHost;
        g.el.classList.remove('in-game');
        g.code = codeFromQuery(query);
        g.bot = isBotQuery(query);
        saveResumeGame(g);
        g.iframe.src = gameInfo(game).url + (query ? '?' + query : '');
        g.icon.title = gameInfo(game).title;
        g.icon.innerHTML = gameInfo(game).icon;
        setGameVisible(true);
        return true;
    }
    // Запускает игру: заменяет экран выбора или открывает новое окно
    function enterGame(game, query, sessionId, isHost) {
        if (gameOverlay) return replacePicker(game, query, sessionId, isHost);
        return openGame(game, query, sessionId, isHost);
    }

    // graceful=false: просим игру выйти из комнаты и ждём её ответа (или 1.5 с)
    function closeGame(done) {
        if (!gameOverlay) return;
        const g = gameOverlay;
        const finish = () => {
            if (gameOverlay !== g) return;
            gameOverlay = null;
            clearResumeGame();
            g.el.remove();
            resetGameIcon();
            document.body.classList.remove('game-open');
            bridgeListeners.splice(0).forEach(([ev, cb]) => socket.off(ev, cb));
            if (g.isHost) socket.emit('game:closed', { sessionId: g.sessionId });
        };
        if (done) return finish();
        if (g.game === 'picker') return finish();
        try { g.iframe.contentWindow.postMessage({ type: 'mute-game-close' }, location.origin); } catch (e) {}
        g.closeTimer = setTimeout(finish, 1500);
    }

    window.addEventListener('message', (e) => {
        if (e.origin !== location.origin || !e.data) return;
        if (e.data.type === 'mute-game-phase') {
            if (gameOverlay) gameOverlay.el.classList.toggle('in-game', e.data.phase === 'game');
        } else if (e.data.type === 'mute-game-room' && gameOverlay && gameOverlay.isHost) {
            gameOverlay.code = String(e.data.code || '');
            saveResumeGame(gameOverlay);
            socket.emit('game:room', { sessionId: gameOverlay.sessionId, code: e.data.code });
        } else if (e.data.type === 'mute-game-close-pending' && gameOverlay) {
            // Игра спрашивает «Выйти из партии?» — ждём ответа и показываем окно игры
            clearTimeout(gameOverlay.closeTimer);
            setGameVisible(true);
        } else if (e.data.type === 'mute-game-closed') {
            closeGame(true);
        } else if (e.data.type === 'mute-game-pick' && gameOverlay && gameOverlay.game === 'picker') {
            // На экране выбора нажали на игру: сервер создаст сессию и пришлёт game:launch
            if (e.data.game === 'chess-bot') replacePicker('chess', 'mode=bot', null, false); // партия с ботом идёт локально, сессия на сервере не нужна
            else if (GAMES[e.data.game] && e.data.game !== 'picker') socket.emit('game:start', { game: e.data.game });
        }
    });

    const railEl = document.getElementById('servers-rail');
    if (railEl) {
        railEl.addEventListener('click', (e) => {
            const icon = e.target.closest && e.target.closest('.server-icon');
            if (icon && icon.id !== 'game-server-icon' && gameOverlay) {
                const gameShown = gameOverlay.el.style.display !== 'none';
                setGameVisible(false);
                // Игра была открыта: клик по комнате только возвращает в неё,
                // а не открывает настройки сервера (они — вторым кликом).
                if (gameShown && icon.dataset && icon.dataset.room && icon.dataset.room === selectedRoom) {
                    e.stopPropagation();
                }
            }
        }, true);
    }

    // После обновления страницы: заходим в ту же комнату тем же игроком (хост остаётся хостом)
    let gameResumed = false;
    // После перезагрузки страницы игры не открываются сами
    window.muteResumeGame = function () { clearResumeGame(); };

    // Хост: сервер принял /geo — открываем игру и создаём комнату
    socket.on('game:picker', () => {
        if (gameOverlay) {
            if (gameOverlay.game === 'picker') setGameVisible(true);
            else showToast('Игра уже открыта');
            return;
        }
        openGame('picker', '', null, false);
    });

    socket.on('game:launch', ({ sessionId, invited, game } = {}) => {
        game = GAMES[game] ? game : 'geo';
        if (!enterGame(game, 'mode=create', sessionId, true)) {
            socket.emit('game:closed', { sessionId });
            showToast('Игра уже открыта');
            return;
        }
    });

    // Приглашённые: карточка «Принять / Отклонить» (общий стиль уведомлений — ui-notify.js)
    function removeInvite(sessionId) {
        const el = document.querySelector(`.un-card[data-session="${sessionId}"]`);
        if (el) el.remove();
    }
    socket.on('game:invite', ({ sessionId, code, from, fromUsername, game } = {}) => {
        if (!sessionId || !code) return;
        game = GAMES[game] ? game : 'geo';
        if (gameOverlay && gameOverlay.game !== 'picker') { socket.emit('game:invite:respond', { sessionId, accepted: false }); return; }
        removeInvite(sessionId);
        const c = MuteUI.card({ type: 'info', title: 'Приглашение в ' + gameInfo(game).title, icon: gameInfo(game).icon });
        const card = c.el;
        card.dataset.session = sessionId;
        const sub = document.createElement('div');
        sub.className = 'un-sub';
        const nameEl = document.createElement('b');
        nameEl.textContent = from || 'Участник';
        // цвет ника — тот же, что у этого игрока в игре и в чате
        nameEl.style.color = getUserColor(fromUsername || from);
        sub.append(nameEl, ' зовёт вас сыграть');
        c.body.appendChild(sub);
        const btns = document.createElement('div');
        btns.className = 'un-btns';
        const yes = document.createElement('button'); yes.className = 'un-btn un-yes'; yes.textContent = 'Принять';
        const no = document.createElement('button'); no.className = 'un-btn un-no'; no.textContent = 'Отклонить';
        yes.onclick = () => {
            card.remove();
            if (enterGame(game, `mode=join&code=${encodeURIComponent(code)}`, sessionId, false)) {
                socket.emit('game:invite:respond', { sessionId, accepted: true });
            }
        };
        no.onclick = () => { card.remove(); socket.emit('game:invite:respond', { sessionId, accepted: false }); };
        btns.append(yes, no);
        card.append(btns);
        c.show();
        try { playNotifySound && playNotifySound('mention'); } catch (e) {}
        setTimeout(() => card.remove(), 5 * 60 * 1000);
    });
    socket.on('game:invite:cancel', ({ sessionId, reason } = {}) => {
        removeInvite(sessionId);
    });
    // «Отклонил приглашение»: та же карточка, что и приглашение, только без кнопок
    socket.on('game:invite:result', ({ username, accepted } = {}) => {
        if (accepted) return;
        const game = gameOverlay && gameOverlay.game !== 'picker' ? gameOverlay.game : 'geo';
        const c = MuteUI.card({ type: 'error', title: 'Приглашение отклонено', icon: gameInfo(game).icon });
        const sub = document.createElement('div');
        sub.className = 'un-sub';
        const nameEl = document.createElement('b');
        nameEl.textContent = username || 'Участник';
        nameEl.style.color = getUserColor(username);
        sub.append(nameEl, ' не хочет играть');
        c.body.appendChild(sub);
        c.el.style.cursor = 'pointer';
        c.el.onclick = () => c.remove();
        c.show();
        try { playNotifySound && playNotifySound('mention'); } catch (e) {}
        setTimeout(c.remove, 6000);
    });
})();

// ---------- Снегопад: снежинки падают и копятся сугробами на панелях ----------
// Снег ложится ровно туда, куда упал: на верх поля ввода чата, нижней панели (мьют и др.),
// иконок серверов и окон. Сугроб повторяет форму элемента (скруглённые углы, круглые иконки),
// высота не ограничена, на краях снег слегка свисает «козырьком». Включается в настройках.
(function initSnowfall() {
    const SNOW_KEY = 'mute_snow';
    const COL = 3;                       // ширина столбика сугроба, px
    const SLOPE = COL * 1.15;            // естественный угол откоса: ~45°
    const AREA = 10;                     // «объём» одной снежинки (px²)
    const LEDGES = [
        { sel: '.chat-input-area' },
        { sel: '.bottom-actions' },
        { sel: '.server-icon', all: true },
        { sel: '.server-add-btn', all: true },
        { sel: '.modal-card', all: true },
        { sel: '#game-overlay-close' },
        // элементы игры (она открыта во фрейме той же страницы)
        { sel: '.lobby-card', frame: true },
        { sel: '#hudCompass', frame: true },
        { sel: '.hud-pill', frame: true, all: true },
        { sel: '.hud-player-pill', frame: true, all: true },
        { sel: '#map-container', frame: true },
        { sel: '#confirmBtn', frame: true },
        { sel: '#spectateWidget', frame: true },
    ];
    const gameFrame = () => {
        const f = document.querySelector('#game-overlay iframe');
        try { return f && f.contentDocument && f.contentDocument.body ? f : null; } catch (e) { return null; }
    };
    const AMOUNT_KEY = 'mute_snow_amount';
    let enabled = true, amount = 130;
    try {
        enabled = localStorage.getItem(SNOW_KEY) !== '0';
        const am = parseInt(localStorage.getItem(AMOUNT_KEY), 10);
        if (am >= 10 && am <= 400) amount = am;
    } catch (e) { /* ignore */ }

    // Задний слой — сугробы страницы (под окнами, z=1999: окна их перекрывают).
    // Передний слой — падающий снег, комки и сугробы на самих окнах (поверх всего).
    const mk = (z, id) => {
        const el = document.createElement('canvas');
        el.id = id;
        el.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:' + z + ';';
        document.body.appendChild(el);
        return el;
    };
    const cvsB = mk(1999, 'snow-canvas-back'), cvs = mk(3000, 'snow-canvas');
    const cB = cvsB.getContext('2d'), c = cvs.getContext('2d');
    let W = 0, H = 0, dpr = 1;
    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        W = window.innerWidth; H = window.innerHeight;
        [cvs, cvsB].forEach(e => { e.width = Math.round(W * dpr); e.height = Math.round(H * dpr); });
    }
    resize();
    window.addEventListener('resize', resize);

    // --- снежинки ---
    const flakes = [];
    const rnd = (a, b) => a + Math.random() * (b - a);
    function spawn(f, anywhere) {
        f.x = rnd(-40, W + 40);
        f.y = anywhere ? rnd(-20, H) : rnd(-30, -4);
        f.r = rnd(1, 3.1);
        f.v = 18 + f.r * 14 + rnd(0, 14);
        f.ph = rnd(0, Math.PI * 2);
        f.sw = rnd(8, 22);
        f.a = rnd(0.55, 0.95);
        return f;
    }
    function setAmount(n, instant) {   // добавляет или убирает снежинки, чтобы их стало ровно n
        while (flakes.length < n) flakes.push(spawn({}, instant !== false));
        if (flakes.length > n) flakes.length = n;
    }
    setAmount(amount);

    // --- сугробы ---
    // L.cols[i] — высота снега над поверхностью элемента в столбике i; L.d[i] — на сколько
    // поверхность элемента в этом столбике опущена от верхней линии (скруглённые углы / круг).
    let ledges = [];
    const store = new WeakMap();        // el -> высоты, чтобы сугроб не пропадал при обновлении списка
    function collectLedges() {
        const seen = new Set(), found = [];
        const fr = gameFrame();
        LEDGES.forEach(def => {
            const doc = def.frame ? (fr && fr.contentDocument) : document;
            if (!doc) return;
            const nodes = def.all ? doc.querySelectorAll(def.sel) : [doc.querySelector(def.sel)];
            nodes.forEach(el => { if (el && !seen.has(el)) { seen.add(el); found.push(el); } });
        });
        const foundSet = new Set(found);
        ledges.forEach(L => { if (!foundSet.has(L.el)) { releaseSnow(L.el); } });   // элемент убрали из страницы — снег с него падает
        ledges = found.map(el => ({ el, frame: el.ownerDocument !== document, front: el.matches('.modal-card'), cover: false, on: false, left: 0, top: 0, width: 0, cols: store.get(el) || new Float32Array(0), d: new Float32Array(0) }));
    }
    // --- комки снега, которые падают, когда сугроб лишился опоры (окно закрыли) ---
    const chunks = [];
    // Снежная пыль: мелкие частицы, которые медленно оседают и гаснут (след от падающего снега, брызги)
    const dust = [];
    function puff(x, y, n, spread, up) {
        for (let k = 0; k < n && dust.length < 700; k++) {
            dust.push({ x: x + rnd(-spread, spread), y: y + rnd(-2, 2), vx: rnd(-35, 35), vy: -rnd(0, up || 40), life: 0, max: rnd(0.5, 1.4), r: rnd(0.6, 1.7) });
        }
    }
    // Сбрасывает долю снега (frac=1 — весь) с кромки: убавляет столбики и пускает вниз комки
    function shedGeo(g, frac) {
        const cols = g.cols, n = cols.length, step = Math.max(1, Math.ceil(n / 70));
        for (let i = 0; i < n; i += step) {
            const m = Math.min(step, n - i);
            let h = 0; for (let k = i; k < i + m; k++) h += cols[k];
            h /= m;
            const take = frac >= 1 ? h : h * frac * rnd(0.4, 1);
            if (take < 0.3) continue;
            for (let k = i; k < i + m; k++) cols[k] = Math.max(0, cols[k] - take);
            const area = take * g.colW * m;
            const cnt = Math.min(4, Math.max(1, Math.round(area / 30)));
            for (let k = 0; k < cnt && chunks.length < 500; k++) {
                const vol = area / cnt;
                chunks.push({
                    x: g.left + (i + rnd(0, m)) * g.colW,
                    y: g.top + g.d[i] - rnd(0, h),
                    vx: rnd(-40, 40), vy: rnd(0, 40),
                    delay: rnd(0, 0.45),                       // комки срываются не одновременно
                    o1: rnd(-1, 1), o2: rnd(-0.8, 0.8),
                    vol, r: Math.min(4.5, 1.2 + Math.sqrt(vol) * 0.3), a: rnd(0.8, 1)
                });
            }
            puff(g.left + (i + m / 2) * g.colW, g.top + g.d[i] - h * 0.5, Math.min(8, Math.round(area / 18)), m * g.colW / 2, 30);
        }
    }
    // Края с большим количеством снега осыпаются сами: тяжёлый козырёк срывается и падает
    function edgeSlides(L, dt) {
        const a = L.cols, n = a.length;
        if (n < 8) return;
        for (let side = 0; side < 2; side++) {
            const idx = side ? [n - 1, n - 2, n - 3, n - 4] : [0, 1, 2, 3];
            const eh = (a[idx[0]] + a[idx[1]] + a[idx[2]] + a[idx[3]]) / 4;
            if (eh < 8) continue;
            if (Math.random() >= Math.min(2.2, (eh - 8) * 0.06) * dt) continue;
            const take = Math.min(eh * 0.6, 3 + (eh - 8) * 0.5) * rnd(0.6, 1);
            idx.forEach(j => { a[j] = Math.max(0, a[j] - take * rnd(0.7, 1)); });
            const area = take * L.colW * 4 * 0.9, cnt = Math.min(3, Math.max(1, Math.round(area / 35)));
            const ex = side ? L.left + n * L.colW : L.left, ey = L.top + L.d[idx[0]];
            for (let k = 0; k < cnt && chunks.length < 500; k++) {
                const vol = area / cnt;
                chunks.push({
                    x: ex + (side ? -1 : 1) * rnd(0, 8), y: ey - eh * rnd(0.2, 1),
                    vx: (side ? 1 : -1) * rnd(10, 55), vy: rnd(0, 30),
                    delay: rnd(0, 0.2), o1: rnd(-1, 1), o2: rnd(-0.8, 0.8),
                    vol, r: Math.min(4.5, 1.2 + Math.sqrt(vol) * 0.3), a: rnd(0.8, 1)
                });
            }
            puff(ex, ey - eh * 0.6, 6, 6, 30);
        }
    }
    function releaseSnow(el) {
        const g = el._snow;
        el._snow = null;
        if (g && g.on) shedGeo(g, 1);
    }
    function radiusPx(val, w, h) {
        const v = parseFloat(val) || 0;
        const r = String(val).includes('%') ? v / 100 * Math.min(w, h) : v;
        return Math.max(0, Math.min(r, w / 2, h / 2));
    }
    function measure() {
        // пока открыто окно, снег не ложится на то, что под ним (сугробы под окном остаются на заднем слое)
        const covered = Array.from(document.querySelectorAll('.modal-overlay')).some(m => getComputedStyle(m).display !== 'none');
        for (const L of ledges) {
            const doc = L.el.ownerDocument, win = doc.defaultView;
            if (!win) { L.on = false; continue; }
            let r = L.el.getBoundingClientRect();
            const local = r;                       // координаты внутри своего документа (для проверки перекрытия)
            if (L.frame) {
                const fr = gameFrame();
                if (!fr) { L.on = false; continue; }
                const fb = fr.getBoundingClientRect();
                r = { left: local.left + fb.left, top: local.top + fb.top, width: local.width, height: local.height, right: local.right + fb.left, bottom: local.bottom + fb.top };
            }
            const cs = win.getComputedStyle(L.el);
            let vis = r.width > 12 && r.height > 8 && r.bottom > 0 && r.top < H && cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity) > 0.05;
            if (vis) {   // элемент закрыт другим (чат под игрой, страница под окном) — сугроб не показываем
                const hit = doc.elementFromPoint(Math.min(doc.documentElement.clientWidth - 1, Math.max(0, local.left + local.width / 2)), Math.min(doc.documentElement.clientHeight - 1, Math.max(0, local.top + local.height / 2)));
                if (hit && !(L.el.contains(hit) || hit.contains(L.el))) vis = false;
            }
            L.on = vis;
            L.cover = covered && !L.front;
            if (!vis) { if (L.front) releaseSnow(L.el); continue; }
            L.left = r.left; L.top = r.top; L.width = r.width;
            const n = Math.max(3, Math.round(r.width / COL));
            L.colW = r.width / n;
            const rl = radiusPx(cs.borderTopLeftRadius, r.width, r.height);
            const rr = radiusPx(cs.borderTopRightRadius, r.width, r.height);
            if (L.cols.length !== n) { // ширина изменилась — переносим сугроб на новое число столбиков
                const old = L.cols, next = new Float32Array(n);
                if (old.length) for (let i = 0; i < n; i++) next[i] = old[Math.min(old.length - 1, Math.floor(i * old.length / n))];
                L.cols = next;
            }
            if (L.d.length !== n) L.d = new Float32Array(n);   // форма элемента: пересоздаётся и при обновлении списка кромок
            store.set(L.el, L.cols);
            // элемент двигается или меняет размер (анимация, наведение, смена раскладки) — снег с него осыпается
            const pr = L.el._snowRect;
            L.el._snowRect = { left: L.left, top: L.top, width: r.width, height: r.height };
            if (pr && !L.cover) {
                const dm = Math.abs(L.left - pr.left) + Math.abs(L.top - pr.top) + Math.abs(r.width - pr.width) + Math.abs(r.height - pr.height);
                if (dm > 1.5) shedGeo({ cols: L.cols, d: L.d, left: L.left, top: L.top, colW: L.colW }, Math.max(0.15, Math.min(0.9, dm / 40)));
            }
            L.el._snow = { on: L.front, left: L.left, top: L.top, colW: L.colW, cols: L.cols, d: L.d };
            for (let i = 0; i < n; i++) {
                const x = (i + 0.5) * L.colW;
                let d = 0;
                if (rl > 0 && x < rl) d = rl - Math.sqrt(Math.max(0, rl * rl - (rl - x) * (rl - x)));
                else if (rr > 0 && x > r.width - rr) { const dx = x - (r.width - rr); d = rr - Math.sqrt(Math.max(0, rr * rr - dx * dx)); }
                L.d[i] = d;
            }
        }
    }
    const surf = (L, i) => L.top + L.d[i] - L.cols[i];   // y верха снега в столбике i

    function addSnow(L, x, area) {
        area = area || AREA;
        const i = Math.floor((x - L.left) / L.colW);
        const w = [0.08, 0.2, 0.44, 0.2, 0.08];
        for (let k = -2; k <= 2; k++) {
            const j = i + k;
            if (j < 0 || j >= L.cols.length) continue;
            L.cols[j] += area * w[k + 2] / L.colW;
        }
    }
    function settle(dt) { // сугроб оседает: сглаживается и держит естественный откос
        const k = Math.min(1, dt * 2.2);
        for (const L of ledges) {
            if (!L.on) continue;
            const a = L.cols, d = L.d, n = a.length, prev = Float32Array.from(a);
            for (let i = 0; i < n; i++) {
                const l = prev[Math.max(0, i - 1)], r = prev[Math.min(n - 1, i + 1)];
                a[i] = prev[i] + (((l + r) / 2) - prev[i]) * 0.3 * k;
            }
            for (let pass = 0; pass < 2; pass++) { // слишком крутой пик осыпается в стороны
                for (let i = 1; i < n; i++) {
                    const diff = a[i] - a[i - 1] - (d[i] - d[i - 1]);   // разница высот поверхности снега
                    const slope = SLOPE * (L.colW / COL);
                    if (diff > slope) { const x = (diff - slope) / 2; a[i] -= x; a[i - 1] += x; }
                    else if (-diff > slope) { const x = (-diff - slope) / 2; a[i - 1] -= x; a[i] += x; }
                }
            }
            for (let i = 0; i < n; i++) if (a[i] < 0) a[i] = 0;
            if (!L.cover) edgeSlides(L, dt);
        }
    }

    function drawDrift(L, c) {
        const a = L.cols, n = a.length, cw = L.colW;
        let any = false, hMax = 0;
        for (let i = 0; i < n; i++) { if (a[i] > 0.15) any = true; if (a[i] > hMax) hMax = a[i]; }
        if (!any) return;
        const x0 = L.left;
        const lipL = Math.min(7, a[0] * 0.45), lipR = Math.min(7, a[n - 1] * 0.45);   // козырёк на краях
        c.beginPath();
        c.moveTo(x0, L.top + L.d[0] + 2);
        c.quadraticCurveTo(x0 - lipL, L.top + L.d[0] - a[0] * 0.35, x0 + cw * 0.5, surf(L, 0));
        for (let i = 1; i < n; i++) {
            const px = x0 + i * cw, py = (surf(L, i - 1) + surf(L, i)) / 2;
            c.quadraticCurveTo(x0 + (i - 0.5) * cw, surf(L, i - 1), px, py);
        }
        c.lineTo(x0 + (n - 0.5) * cw, surf(L, n - 1));
        c.quadraticCurveTo(x0 + n * cw + lipR, L.top + L.d[n - 1] - a[n - 1] * 0.35, x0 + n * cw, L.top + L.d[n - 1] + 2);
        // низ — по форме элемента (чуть заходит внутрь, чтобы не было щели)
        for (let i = n - 1; i >= 0; i--) c.lineTo(x0 + (i + 0.5) * cw, L.top + L.d[i] + 2);
        c.closePath();
        const g = c.createLinearGradient(0, L.top - hMax, 0, L.top + 3);
        g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#d8e5f6');
        c.fillStyle = g;
        c.shadowColor = 'rgba(120,150,200,0.45)'; c.shadowBlur = 4; c.shadowOffsetY = -1;
        c.fill();
        c.shadowColor = 'transparent'; c.shadowBlur = 0; c.shadowOffsetY = 0;
    }

    // --- тряска окна: быстро двигаем окно туда-сюда — снег осыпается ---
    let lastSX = window.screenX, lastSY = window.screenY, lastPT = performance.now(), lastDirX = 0, lastDirY = 0, lastShed = 0;
    const reversals = [];
    function detectShake(now) {
        const sx = window.screenX, sy = window.screenY, dtp = (now - lastPT) / 1000;
        if (dtp < 0.008) return;
        const vx = (sx - lastSX) / dtp, vy = (sy - lastSY) / dtp;
        lastSX = sx; lastSY = sy; lastPT = now;
        const speed = Math.hypot(vx, vy);
        const dx = Math.abs(vx) > 220 ? Math.sign(vx) : 0, dy = Math.abs(vy) > 220 ? Math.sign(vy) : 0;
        if (dx && lastDirX && dx !== lastDirX) reversals.push(now);
        if (dy && lastDirY && dy !== lastDirY) reversals.push(now);
        if (dx) lastDirX = dx;
        if (dy) lastDirY = dy;
        while (reversals.length && now - reversals[0] > 900) reversals.shift();
        const hard = speed > 2600;                        // резкий рывок тоже считается
        if ((reversals.length >= 2 || hard) && now - lastShed > 130) {
            lastShed = now;
            const frac = Math.max(0.2, Math.min(0.65, speed / 3200));
            for (const L of ledges) {
                if (!L.on || L.cover) continue;
                shedGeo({ cols: L.cols, d: L.d, left: L.left, top: L.top, colW: L.colW }, frac);
            }
            // встряхнули — снежинки в воздухе тоже слегка разлетаются
            flakes.forEach(f => { f.ph += rnd(-1, 1); f.x += rnd(-12, 12); });
        }
    }

    // --- наведение мыши: снег осыпается с иконки/кнопки, на которую навели (сама кнопка при этом не двигается) ---
    document.addEventListener('mouseover', (e) => {
        if (!enabled) return;
        const t = e.target;
        if (!t || !t.closest) return;
        for (const L of ledges) {
            if (L.cover || !L.el || !L.el.contains(t)) continue;
            if (e.relatedTarget && L.el.contains(e.relatedTarget)) continue;   // мышь уже была над этим элементом
            shedGeo({ cols: L.cols, d: L.d, left: L.left, top: L.top, colW: L.colW }, 0.5);
        }
    }, true);

    // --- цикл ---
    let last = performance.now(), tCollect = 0, tMeasure = 0, tSettle = 0, wind = 0, windT = 0, running = false;
    function snowAllowed() {
        return enabled && !document.hidden && !document.documentElement.classList.contains('light-ui')
            && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    function frame(now) {
        if (!snowAllowed()) { running = false; clearAll(); return; }
        const dt = Math.min(0.05, (now - last) / 1000); last = now;
        tCollect += dt; tMeasure += dt; tSettle += dt; windT += dt;
        if (tCollect > 1.5 || !ledges.length) { tCollect = 0; collectLedges(); tMeasure = 1; }
        if (tMeasure > 0.1) { tMeasure = 0; measure(); }
        if (tSettle > 0.1) { settle(tSettle); tSettle = 0; }
        wind = Math.sin(windT * 0.23) * 14 + Math.sin(windT * 0.07) * 8;
        detectShake(now);

        cB.setTransform(dpr, 0, 0, dpr, 0, 0); cB.clearRect(0, 0, W, H);
        c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
        for (const L of ledges) if (L.on) drawDrift(L, L.front ? c : cB);
        // падающие комки снега: срываются с задержкой, оставляют пыль и разбиваются о поверхность
        for (let k = chunks.length - 1; k >= 0; k--) {
            const q = chunks[k];
            if (q.delay > 0) { q.delay -= dt; }
            else {
                const py = q.y;
                q.vy += 650 * dt; q.vx *= (1 - 0.8 * dt); q.y += q.vy * dt; q.x += q.vx * dt;
                if (Math.random() < 0.5) puff(q.x, q.y, 1, 2, 0);   // пылевой шлейф
                let landed = false;
                for (const L of ledges) {
                    if (!L.on || L.cover || q.x < L.left || q.x >= L.left + L.width) continue;
                    const i = Math.min(L.cols.length - 1, Math.max(0, Math.floor((q.x - L.left) / L.colW)));
                    const sy = surf(L, i);
                    if (py <= sy + 0.5 && q.y >= sy) { addSnow(L, q.x, q.vol * 0.75); puff(q.x, sy, 3 + Math.round(q.vol / 25), 6, 55); landed = true; break; }
                }
                if (landed || q.y > H + 10) { chunks.splice(k, 1); continue; }
            }
            c.globalAlpha = q.a; c.fillStyle = '#f2f7ff';
            c.beginPath(); c.arc(q.x, q.y, q.r, 0, Math.PI * 2); c.fill();
            c.beginPath(); c.arc(q.x + q.o1 * q.r, q.y + q.o2 * q.r, q.r * 0.7, 0, Math.PI * 2); c.fill();
            c.beginPath(); c.arc(q.x - q.o1 * q.r * 0.8, q.y - q.o2 * q.r * 0.6, q.r * 0.55, 0, Math.PI * 2); c.fill();
        }
        // пыль: лёгкие частицы, оседают и гаснут
        c.fillStyle = '#fff';
        for (let k = dust.length - 1; k >= 0; k--) {
            const d = dust[k];
            d.life += dt;
            if (d.life >= d.max) { dust.splice(k, 1); continue; }
            d.vy += 160 * dt; d.vx *= (1 - 1.5 * dt); d.x += d.vx * dt; d.y += d.vy * dt;
            c.globalAlpha = (1 - d.life / d.max) * 0.8;
            c.beginPath(); c.arc(d.x, d.y, d.r, 0, Math.PI * 2); c.fill();
        }
        c.fillStyle = '#fff';
        for (const f of flakes) {
            const py = f.y;
            f.y += f.v * dt;
            f.ph += dt * 1.4;
            f.x += (wind + Math.sin(f.ph) * f.sw) * dt;
            // приземление: снежинка пересекла поверхность (элемента или уже лежащего снега) в своём столбике
            let landed = false;
            for (const L of ledges) {
                if (!L.on || L.cover || f.x < L.left || f.x >= L.left + L.width) continue;
                const i = Math.min(L.cols.length - 1, Math.max(0, Math.floor((f.x - L.left) / L.colW)));
                const sy = surf(L, i);
                if (py <= sy + 0.5 && f.y >= sy) { addSnow(L, f.x); landed = true; break; }
            }
            if (landed || f.y > H + 6 || f.x < -60 || f.x > W + 60) spawn(f, false);
            c.globalAlpha = f.a;
            c.beginPath(); c.arc(f.x, f.y, f.r, 0, Math.PI * 2); c.fill();
        }
        c.globalAlpha = 1;
        requestAnimationFrame(frame);
    }
    function start() {
        if (running || !snowAllowed()) return;
        running = true; last = performance.now(); requestAnimationFrame(frame);
    }
    function clearAll() {
        [c, cB].forEach(x => { x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, cvs.width, cvs.height); });
    }
    function applyState() {
        if (snowAllowed()) start();
        else if (!running) clearAll();
    }
    document.addEventListener('visibilitychange', applyState);
    new MutationObserver(applyState).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    // настройка в «Кастомизации»
    const check = document.getElementById('snow-check');
    if (check) {
        check.checked = enabled;
        check.addEventListener('change', () => {
            enabled = check.checked;
            try { localStorage.setItem(SNOW_KEY, enabled ? '1' : '0'); } catch (e) { /* ignore */ }
            if (!enabled) { ledges.forEach(L => L.cols.fill(0)); chunks.length = 0; dust.length = 0; }
            applyState();
        });
    }
    const slider = document.getElementById('snow-amount'), sliderVal = document.getElementById('snow-amount-value');
    if (slider) {
        slider.value = String(amount);
        if (sliderVal) sliderVal.textContent = String(amount);
        slider.addEventListener('input', () => {
            amount = Number(slider.value) || 130;
            if (sliderVal) sliderVal.textContent = String(amount);
            try { localStorage.setItem(AMOUNT_KEY, String(amount)); } catch (e) { /* ignore */ }
            setAmount(amount, false);
        });
    }
    applyState();
})();


// =====================================================================
// Своё меню по правой кнопке мыши (вместо стандартного меню браузера).
// Содержимое зависит от того, куда кликнули: текст и поля ввода, ссылка, картинка/GIF,
// сообщение в чате, участник. Shift + правая кнопка открывает обычное меню браузера.
// =====================================================================
// Клик по названию/значку в шапке окна — перезагрузка страницы (бренд — не область перетаскивания)
(function setupTitlebarReload() {
    const brand = document.getElementById('titlebar-brand');
    if (!brand) return;
    brand.addEventListener('click', () => location.reload());
    brand.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); location.reload(); } });
})();

(function setupContextMenu() {
    let menuEl = null;
    let cleanup = null;
    let activePart = null;   // сообщение, по которому открыто меню (подсвечено)

    const ICONS = {
        copy: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15V6a2 2 0 0 1 2-2h9"></path></svg>',
        cut: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"></circle><circle cx="6" cy="18" r="3"></circle><path d="M20 4L8.1 15.9M14.5 14.5L20 20M8.1 8.1L12 12"></path></svg>',
        paste: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="3" width="8" height="4" rx="1"></rect><path d="M16 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2"></path></svg>',
        all: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2"></path><rect x="8" y="8" width="8" height="8" rx="1"></rect></svg>',
        link: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"></path><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"></path></svg>',
        open: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9"></path><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"></path></svg>',
        plus: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"></path></svg>',
        reply: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"></path><path d="M20 20v-7a4 4 0 0 0-4-4H4"></path></svg>',
        react: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M8 14s1.5 2 4 2 4-2 4-2"></path><path d="M9 9h.01M15 9h.01"></path></svg>',
        user: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"></circle><path d="M4 21a8 8 0 0 1 16 0"></path></svg>',
        trash: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"></path></svg>'
    };

    function closeMenu() {
        if (cleanup) { cleanup(); cleanup = null; }
        if (menuEl) { menuEl.remove(); menuEl = null; }
        if (activePart) { activePart.classList.remove('ctx-active'); activePart = null; }
    }

    function copyText(text, okMsg) {
        copyTextToClipboard(String(text || '')).then((ok) => showToast(ok ? (okMsg || 'Скопировано') : 'Не удалось скопировать', 2000));
    }

    function getSelectionText(editable) {
        if (editable && typeof editable.selectionStart === 'number') {
            return editable.value.substring(editable.selectionStart, editable.selectionEnd);
        }
        const sel = window.getSelection();
        return sel ? sel.toString() : '';
    }

    // Список пунктов для места клика. Пункт: { label, icon, run, danger, disabled } или 'sep'
    function buildItems(e) {
        const t = e.target;
        const items = [];
        const addSep = () => { if (items.length && items[items.length - 1] !== 'sep') items.push('sep'); };

        // 1) Поля ввода
        const editable = t.closest('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="file"]), textarea, [contenteditable="true"]');
        if (editable) {
            const readOnly = editable.readOnly || editable.disabled;
            const sel = getSelectionText(editable);
            if (!readOnly) items.push({ label: 'Вырезать', icon: ICONS.cut, disabled: !sel, run: () => { editable.focus(); document.execCommand('cut'); } });
            items.push({ label: 'Копировать', icon: ICONS.copy, disabled: !sel, run: () => { editable.focus(); document.execCommand('copy'); } });
            if (!readOnly) {
                items.push({
                    label: 'Вставить', icon: ICONS.paste,
                    run: async () => {
                        try {
                            const text = await navigator.clipboard.readText();
                            editable.focus();
                            if (!document.execCommand('insertText', false, text) && typeof editable.value === 'string') {
                                editable.value += text;
                                editable.dispatchEvent(new Event('input', { bubbles: true }));
                            }
                        } catch (err) { showToast('Нет доступа к буферу обмена — вставьте через Ctrl+V', 3000); }
                    }
                });
            }
            items.push('sep');
            items.push({ label: 'Выделить всё', icon: ICONS.all, run: () => { editable.focus(); if (editable.select) editable.select(); else document.execCommand('selectAll'); } });
            return items;
        }

        // 2) Выделенный текст
        const selText = getSelectionText(null).trim();
        if (selText) items.push({ label: 'Копировать', icon: ICONS.copy, run: () => copyText(selText) });

        // 3) Ссылка
        const link = t.closest('a[href]');
        if (link && /^https?:/i.test(link.href) && !link.classList.contains('chat-file-card')) {
            addSep();
            items.push({ label: 'Открыть ссылку', icon: ICONS.open, run: () => link.click() });
            items.push({ label: 'Копировать ссылку', icon: ICONS.link, run: () => copyText(link.href, 'Ссылка скопирована') });
        }

        // 4) Картинка / GIF в чате
        const img = t.closest('img.chat-image');
        if (img) {
            const src = img.currentSrc || img.src;
            addSep();
            items.push({ label: 'Открыть', icon: ICONS.open, run: () => img.click() });
            if (/\.gif(?:[?#]|$)/i.test(src)) items.push({ label: 'Добавить в мои GIF', icon: ICONS.plus, run: () => addGifToCollection(src, '') });
            items.push({ label: 'Копировать ссылку на картинку', icon: ICONS.link, run: () => copyText(src, 'Ссылка скопирована') });
        }

        // 5) Сообщение в чате
        const part = t.closest('.msg-part');
        if (part && messagesDiv && messagesDiv.contains(part)) {
            addSep();
            const q = (sel) => part.querySelector(sel);
            const reply = q('.msg-act-reply'), react = q('.msg-act-react'), del = q('.msg-delete-btn');
            const text = String((part._msg && part._msg.text) || (q('.msg-text') && q('.msg-text').innerText) || '').trim();
            if (reply) items.push({ label: 'Ответить', icon: ICONS.reply, run: () => reply.click() });
            if (react) items.push({ label: 'Добавить реакцию', icon: ICONS.react, run: () => react.click() });
            if (text) items.push({ label: 'Копировать текст', icon: ICONS.copy, run: () => copyText(text) });
            if (del) { items.push('sep'); items.push({ label: 'Удалить сообщение', icon: ICONS.trash, danger: true, run: () => del.click() }); }
        }

        // 6) Участник (список и звонок)
        const row = t.closest('.voice-user-row, .srv-member');
        if (row) {
            const holder = row.querySelector('[data-user]');
            let name = holder ? holder.dataset.user : '';
            if (!name) {
                const n = row.querySelector('.srv-mname span, .user-name, .username');
                name = n ? n.textContent.replace(/\s*\(вы\)\s*$/, '').trim() : '';
            }
            addSep();
            items.push({ label: 'Открыть профиль', icon: ICONS.user, run: () => (row.querySelector('.user-avatar-wrap, .srv-av') || row).click() });
            if (name) items.push({ label: 'Копировать юз', icon: ICONS.copy, run: () => copyText(name, 'Юз скопирован') });
        }

        while (items[0] === 'sep') items.shift();
        while (items[items.length - 1] === 'sep') items.pop();
        return items;
    }

    function showMenu(items, x, y) {
        closeMenu();
        const el = document.createElement('div');
        el.className = 'ctx-menu';
        el.setAttribute('role', 'menu');
        const buttons = [];
        items.forEach((it) => {
            if (it === 'sep') { const s = document.createElement('div'); s.className = 'ctx-sep'; el.appendChild(s); return; }
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'ctx-item' + (it.danger ? ' danger' : '');
            b.setAttribute('role', 'menuitem');
            b.disabled = !!it.disabled;
            b.innerHTML = `<span class="ctx-ico">${it.icon || ''}</span><span class="ctx-label"></span>`;
            b.querySelector('.ctx-label').textContent = it.label;
            b.addEventListener('click', () => { closeMenu(); try { it.run(); } catch (err) { console.error('[Меню]', err); } });
            el.appendChild(b);
            buttons.push(b);
        });
        // не уводим фокус/выделение из поля, по которому кликнули
        el.addEventListener('mousedown', (ev) => ev.preventDefault());
        el.addEventListener('contextmenu', (ev) => ev.preventDefault());
        document.body.appendChild(el);
        menuEl = el;

        const r = el.getBoundingClientRect();
        const left = Math.max(6, Math.min(x, window.innerWidth - r.width - 6));
        const top = Math.max(6, Math.min(y, window.innerHeight - r.height - 6));
        el.style.left = left + 'px';
        el.style.top = top + 'px';

        let idx = -1;
        const focusAt = (i) => {
            const enabled = buttons.filter((b) => !b.disabled);
            if (!enabled.length) return;
            idx = (i + enabled.length) % enabled.length;
            enabled[idx].focus({ preventScroll: true });
        };
        const onDown = (ev) => { if (menuEl && !menuEl.contains(ev.target)) closeMenu(); };
        const onKey = (ev) => {
            if (ev.key === 'Escape') { ev.preventDefault(); closeMenu(); }
            else if (ev.key === 'ArrowDown') { ev.preventDefault(); focusAt(idx + 1); }
            else if (ev.key === 'ArrowUp') { ev.preventDefault(); focusAt(idx < 0 ? -1 : idx - 1); }
        };
        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('wheel', closeMenu, { passive: true, once: true });
        window.addEventListener('resize', closeMenu, { once: true });
        window.addEventListener('blur', closeMenu, { once: true });
        cleanup = () => {
            document.removeEventListener('mousedown', onDown, true);
            document.removeEventListener('keydown', onKey, true);
            window.removeEventListener('wheel', closeMenu);
            window.removeEventListener('resize', closeMenu);
            window.removeEventListener('blur', closeMenu);
        };
    }

    document.addEventListener('contextmenu', (e) => {
        if (e.shiftKey) return;                              // Shift + ПКМ — обычное меню браузера
        const t = e.target;
        if (!t || !t.closest) return;
        if (t.closest('canvas')) return;                     // карта игры обрабатывает ПКМ сама
        e.preventDefault();
        const items = buildItems(e);
        if (!items.length) { closeMenu(); return; }
        showMenu(items, e.clientX, e.clientY);   // showMenu сам сбрасывает прошлую подсветку
        const msgPart = t.closest('.msg-part');
        if (msgPart && messagesDiv && messagesDiv.contains(msgPart)) { activePart = msgPart; msgPart.classList.add('ctx-active'); }
    });
})();


// ---------- Стеклянные блоки: высота ввода чата и левого блока для отступа ленты/списка ----------
(function initGlassDocks() {
    if (typeof ResizeObserver === 'undefined') return;
    const msgs = document.getElementById('messages');
    const bind = (el, target, varName, keepBottom) => {
        if (!el || !target) return;
        let last = -1;
        new ResizeObserver(() => {
            const h = Math.ceil(el.getBoundingClientRect().height);
            if (h === last) return;
            // если лента была прижата к низу — остаётся прижатой после смены высоты ввода
            const stick = keepBottom && msgs && (msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight <= 40);
            last = h;
            target.style.setProperty(varName, h + 'px');
            if (stick) msgs.scrollTop = msgs.scrollHeight;
        }).observe(el);
    };
    bind(document.getElementById('chat-dock'), document.getElementById('chat-panel'), '--chat-dock-h', true);
    const leftDock = document.querySelector('.left-col > .bottom-actions');
    bind(leftDock, document.getElementById('left-col'), '--left-dock-h', false);
})();
