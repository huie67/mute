// Экран входа и регистрации — отдельная страница. После успешного входа профиль сохраняется
// в localStorage (те же ключи, что читает основное приложение, script.js) и происходит переход в index.html.
(function () {
    'use strict';
    var PROFILE_KEY = 'voicechat_profile';
    var THEME_KEY = 'voicechat_theme';
    var DEFAULT_THEME = { accent: '#517dda', textMode: 'light', bgColor: '#181a1f' };

    var tabs = document.querySelectorAll('.auth-tab');
    var usernameInput = document.getElementById('username');
    var passwordInput = document.getElementById('password-input');
    var avatarInput = document.getElementById('avatar-input');
    var avatarGroup = document.getElementById('avatar-input-group');
    var errorEl = document.getElementById('auth-error');
    var submitBtn = document.getElementById('register-btn');
    var mode = 'login';

    // ---------- Тема (чтобы экран входа был в цветах приложения) ----------
    function hexToRgb(hex) {
        var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
        if (!m) return null;
        var n = parseInt(m[1], 16);
        return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    }
    function rgbToHex(c) {
        function h(v) { return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'); }
        return '#' + h(c.r) + h(c.g) + h(c.b);
    }
    function parseColor(raw) {
        if (typeof raw !== 'string') return null;
        var v = raw.trim();
        var p = hexToRgb(v);
        if (p) return rgbToHex(p);
        var m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/i.exec(v) || /^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/.exec(v);
        if (m && [m[1], m[2], m[3]].every(function (x) { return Number(x) <= 255; })) return rgbToHex({ r: +m[1], g: +m[2], b: +m[3] });
        return null;
    }
    function shade(hex, percent) {
        var p = hexToRgb(hex);
        if (!p) return hex;
        var t = percent < 0 ? 0 : 255, k = Math.abs(percent) / 100;
        return rgbToHex({ r: p.r + (t - p.r) * k, g: p.g + (t - p.g) * k, b: p.b + (t - p.b) * k });
    }
    function rgba(hex, a) {
        var p = hexToRgb(hex) || hexToRgb(DEFAULT_THEME.accent);
        return 'rgba(' + p.r + ', ' + p.g + ', ' + p.b + ', ' + a + ')';
    }
    function applyTheme(t) {
        var theme = { accent: DEFAULT_THEME.accent, textMode: DEFAULT_THEME.textMode, bgColor: DEFAULT_THEME.bgColor };
        if (t) {
            theme.accent = parseColor(t.accent) || theme.accent;
            theme.textMode = t.textMode === 'dark' ? 'dark' : 'light';
            theme.bgColor = parseColor(t.bgColor) || theme.bgColor;
        }
        if (String(theme.bgColor).toLowerCase() === '#0f1117') theme.bgColor = DEFAULT_THEME.bgColor;
        var root = document.documentElement.style;
        root.setProperty('--accent', theme.accent);
        root.setProperty('--accent-hover', shade(theme.accent, -15));
        root.setProperty('--accent-soft', rgba(theme.accent, 0.15));
        var dark = theme.textMode === 'dark';
        var text = dark ? '#0f1117' : '#f3f4f6';
        root.setProperty('--text', text);
        root.setProperty('--text-muted', rgba(text, 0.65));
        root.setProperty('--text-faint', rgba(text, 0.45));
        var bg = theme.bgColor, bp = hexToRgb(bg);
        var light = (bp.r * 299 + bp.g * 587 + bp.b * 114) / 1000 > 128;
        // Цвет окна — это цвет шапки. Остальные оттенки смешиваются от базы, которая темнее шапки,
        // чтобы соотношение цветов осталось таким же, как было при #0f1117.
        const toBase = (v) => Math.max(0, Math.round((v - 10.2) / 0.96)).toString(16).padStart(2, '0');
        const base = light ? bg : '#' + [bp.r, bp.g, bp.b].map(toBase).join('');
        root.setProperty('--bg-app', base);
        root.setProperty('--bg-raised', bg);
        root.setProperty('--bg-card', shade(base, light ? -7 : 7));
        root.setProperty('--bg-input', shade(base, light ? 4 : 7));
        root.setProperty('--border', shade(base, light ? -14 : 14));
        root.setProperty('--border-soft', shade(base, light ? -9 : 8));
        root.setProperty('--bg-elevated', shade(base, light ? -10 : 13));
        root.setProperty('--bg-elevated-hover', shade(base, light ? -18 : 22));
        root.setProperty('--bg-sunken', shade(base, light ? 9 : -6));
        root.setProperty('--border-strong', shade(base, light ? -30 : 28));
        return theme;
    }
    try { applyTheme(JSON.parse(localStorage.getItem(THEME_KEY) || 'null')); } catch (e) { applyTheme(null); }

    // ---------- Шапка окна (в десктопном приложении Tauri окно без системной рамки) ----------
    (function titlebar() {
        if (!window.__TAURI__ || !window.__TAURI__.window) return;   // обычный браузер — шапка скрыта через CSS
        document.documentElement.classList.add('tauri-app');
        var w = window.__TAURI__.window.getCurrentWindow();
        var on = function (id, fn) { var el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
        on('titlebar-minimize', function () { w.minimize(); });
        on('titlebar-maximize', function () { w.toggleMaximize(); });
        on('titlebar-close', function () { w.close(); });
        var bar = document.getElementById('app-titlebar');
        if (bar) bar.addEventListener('dblclick', function (e) { if (!e.target.closest('.titlebar-btn')) w.toggleMaximize(); });
    })();


    // Клик по названию/значку в шапке — перезагрузка страницы
    (function () {
        var brand = document.getElementById('titlebar-brand');
        if (!brand) return;
        brand.addEventListener('click', function () { location.reload(); });
        brand.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); location.reload(); } });
    })();

    // ---------- Форма ----------
    function showError(msg) {
        errorEl.textContent = msg || '';
        errorEl.style.display = msg ? 'block' : 'none';
    }
    function setMode(m) {
        mode = m;
        tabs.forEach(function (t) { t.classList.toggle('active', t.dataset.tab === m); });
        avatarGroup.style.display = m === 'register' ? 'block' : 'none';
        passwordInput.setAttribute('autocomplete', m === 'register' ? 'new-password' : 'current-password');
        submitBtn.textContent = m === 'register' ? 'Зарегистрироваться' : 'Войти';
        showError('');
    }
    tabs.forEach(function (t) { t.addEventListener('click', function () { setMode(t.dataset.tab); }); });

    // Основное приложение может отправить сюда с пояснением (например, «сессия истекла») и ником
    try {
        var notice = sessionStorage.getItem('mute_login_notice');
        var lastUser = sessionStorage.getItem('mute_login_user');
        if (lastUser) usernameInput.value = lastUser;
        if (notice) showError(notice);
        sessionStorage.removeItem('mute_login_notice');
        sessionStorage.removeItem('mute_login_user');
        if (lastUser) passwordInput.focus(); else usernameInput.focus();
    } catch (e) { usernameInput.focus(); }

    function saveSession(data) {
        var avatar = data.avatar || ('https://api.dicebear.com/7.x/identicon/svg?seed=' + encodeURIComponent(data.username));
        localStorage.setItem(PROFILE_KEY, JSON.stringify({
            username: data.username,
            displayName: data.displayName || '',
            banner: data.banner || '',
            avatar: avatar,
            token: data.token || null
        }));
        // Тема из аккаунта главнее локальной: так цвет совпадает на всех устройствах
        if (data.theme && (data.theme.accent || data.theme.textMode || data.theme.bgColor)) {
            var cur = {};
            try { cur = JSON.parse(localStorage.getItem(THEME_KEY) || '{}') || {}; } catch (e) { cur = {}; }
            localStorage.setItem(THEME_KEY, JSON.stringify({
                accent: parseColor(data.theme.accent) || parseColor(cur.accent) || DEFAULT_THEME.accent,
                textMode: data.theme.textMode === 'dark' ? 'dark' : (data.theme.textMode === 'light' ? 'light' : (cur.textMode === 'dark' ? 'dark' : 'light')),
                bgColor: parseColor(data.theme.bgColor) || parseColor(cur.bgColor) || DEFAULT_THEME.bgColor
            }));
        }
    }

    async function submit() {
        var username = usernameInput.value.trim();
        var password = passwordInput.value;
        showError('');
        if (!username) { showError('Введите юзернейм'); return; }
        if (!password) { showError('Введите пароль'); return; }

        submitBtn.disabled = true;
        var label = submitBtn.textContent;
        submitBtn.textContent = mode === 'register' ? 'Регистрируем...' : 'Входим...';
        var ok = false;
        try {
            var body = mode === 'register' ? { username: username, password: password, avatar: avatarInput.value.trim() } : { username: username, password: password };
            var res = await fetch(mode === 'register' ? '/auth/register' : '/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            var data = await res.json().catch(function () { return {}; });
            if (!res.ok) { showError(data.error || 'Что-то пошло не так'); return; }
            saveSession(data);
            ok = true;
            location.replace('index.html');
        } catch (e) {
            console.error('[Ошибка] Вход/регистрация:', e);
            showError('Не удалось связаться с сервером');
        } finally {
            if (!ok) { submitBtn.disabled = false; submitBtn.textContent = label; }
        }
    }
    submitBtn.addEventListener('click', submit);
    [usernameInput, passwordInput, avatarInput].forEach(function (el) {
        el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    });
})();
