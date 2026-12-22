// Единый стиль всех уведомлений и подтверждений: та же карточка, что и у приглашения в игру
// (скруглённая, с цветной полоской слева, иконкой, заголовком и подписью, такими же кнопками).
// Подключается и в самом приложении, и в играх (они живут во фреймах), поэтому стиль зашит сюда.
//   MuteUI.toast('Текст')  или  MuteUI.toast({ title, text, type: 'info|ok|warn|error', ms, icon, color })
//   MuteUI.confirm({ title, text, preview, yes, no, danger, hideCancel }) -> Promise<boolean>
//   MuteUI.card({ title, text, type, icon, color }) -> { el, head, buttons(), show(), remove() }  (для приглашений и т.п.)
(function () {
    'use strict';
    if (window.MuteUI) return;

    var CSS = [
        '#un-stack{position:fixed;right:16px;bottom:16px;z-index:2147483000;display:flex;flex-direction:column;gap:10px;pointer-events:none;align-items:flex-end}',
        '.un-card{--un-c:var(--accent,#517dda);pointer-events:auto;width:340px;max-width:calc(100vw - 32px);box-sizing:border-box;position:relative;overflow:hidden;',
        'background:var(--glass-bg,var(--bg-card,#1f2126));-webkit-backdrop-filter:blur(var(--glass-blur,calc(16px * var(--blur-k,1))));backdrop-filter:blur(var(--glass-blur,calc(16px * var(--blur-k,1))));',
        'color:var(--text,#f3f4f6);border:1px solid var(--border,#303137);border-radius:18px;padding:18px 20px;',
        'box-shadow:0 20px 45px rgba(0,0,0,.45);display:flex;flex-direction:column;gap:14px;font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;',
        'animation:un-in .3s cubic-bezier(.2,.8,.2,1)}',
        '.un-card::before{content:none}',
        '.un-card.un-info{--un-c:var(--accent,#517dda)}.un-card.un-ok{--un-c:#22c55e}.un-card.un-warn{--un-c:#f59e0b}.un-card.un-error{--un-c:#ef4444}',
        '.un-card.un-out{opacity:0;transform:translateX(24px) scale(.97);transition:opacity .25s,transform .25s}',
        '@keyframes un-in{from{opacity:0;transform:translateX(24px) scale(.97)}to{opacity:1;transform:none}}',
        '.un-head{display:flex;align-items:center;gap:12px}',
        '.un-icon{width:42px;height:42px;flex-shrink:0;border-radius:13px;display:flex;align-items:center;justify-content:center;',
        'background:color-mix(in srgb,var(--un-c) 16%,transparent);color:var(--un-c)}',
        '.un-icon svg{width:22px;height:22px}',
        '.un-body{min-width:0;flex:1}',
        '.un-title{font-size:15px;font-weight:700;line-height:1.25;color:var(--text,#f3f4f6);overflow-wrap:anywhere}',
        '.un-sub{margin-top:2px;font-size:13px;line-height:1.35;color:var(--text-muted,#9ca3af);overflow-wrap:anywhere;white-space:pre-line}',
        '.un-sub b{color:var(--text,#f3f4f6);font-weight:600}',
        '.un-preview{margin:0;padding:8px 12px;border-left:3px solid var(--border,#303137);border-radius:8px;background:var(--bg-elevated,#2d2f34);',
        'color:var(--text-muted,#9ca3af);font-size:13px;max-height:90px;overflow:auto;overflow-wrap:anywhere;white-space:pre-wrap}',
        '.un-btns{display:flex;gap:8px}',
        '.un-btn{flex:1;padding:10px 0;border:0;border-radius:10px;font:inherit;font-size:14px;font-weight:600;cursor:pointer;',
        'transition:background .2s,transform .1s;color:var(--text,#f3f4f6);background:var(--bg-elevated,#2d2f34)}',
        '.un-btn:hover{background:var(--bg-elevated-hover,#434549)}.un-btn:active{transform:scale(.97)}',
        '.un-btn:disabled{opacity:.5;cursor:default;transform:none}',
        '.un-btn.un-yes{background:var(--accent,#517dda);color:#fff}.un-btn.un-yes:hover{background:var(--accent-hover,#456ab9)}',
        '.un-btn.un-danger{background:#ef4444;color:#fff}.un-btn.un-danger:hover{background:#dc2626}',
        '.un-btn:focus-visible{outline:2px solid var(--un-c);outline-offset:2px}',
        '.un-overlay{position:fixed;inset:0;z-index:2147483100;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.4);animation:un-ov-in .15s ease}',
         /* окно подтверждения — матовое стекло; радиус блюра окна задаёт ползунок в настройках (--confirm-blur), фон за окном он не трогает */
         '.un-overlay .un-dialog{background:color-mix(in srgb,var(--bg-card,#1f2126) var(--confirm-mix,50%),transparent);-webkit-backdrop-filter:blur(var(--confirm-blur,16px));backdrop-filter:blur(var(--confirm-blur,16px));animation:un-dlg-in .15s ease}',
         'html.light-ui .un-overlay .un-dialog{background:var(--bg-card,#1f2126);-webkit-backdrop-filter:none;backdrop-filter:none}',
         /* появление: блюр окна нарастает от 0 (без opacity у самой карточки — с ней стекло «мигает»), содержимое проявляется */
         '@keyframes un-ov-in{from{background-color:rgba(0,0,0,0)}}',
         '@keyframes un-dlg-in{from{-webkit-backdrop-filter:blur(0);backdrop-filter:blur(0);background-color:transparent;border-color:transparent;box-shadow:none;transform:scale(.97)}}',
         '@keyframes un-dlg-child-in{from{opacity:0}}',
         '.un-overlay .un-dialog>*{animation:un-dlg-child-in .15s ease}',
         /* уход: тот же путь в обратную сторону (класс un-closing ставит MuteUI.closeOverlay) */
         '.un-overlay.un-closing{background-color:rgba(0,0,0,0);pointer-events:none;transition:background-color .15s ease}',
         '.un-overlay.un-closing .un-dialog{-webkit-backdrop-filter:blur(0);backdrop-filter:blur(0);background-color:transparent;border-color:transparent;box-shadow:none;transform:scale(.97);',
         'transition:backdrop-filter .15s ease,-webkit-backdrop-filter .15s ease,background-color .15s ease,border-color .15s ease,box-shadow .15s ease,transform .15s ease;animation:none}',
         '.un-overlay.un-closing .un-dialog>*{opacity:0;transition:opacity .15s ease;animation:none}',
         'html.light-ui .un-overlay,html.light-ui .un-overlay .un-dialog,html.light-ui .un-overlay .un-dialog>*{animation:none;transition:none}',
        '.un-dialog{width:380px;max-width:100%;gap:16px;padding:22px 24px}',
        '.un-field{position:relative}',
        '.un-input{width:100%;box-sizing:border-box;padding:11px 54px 11px 14px;border:1px solid var(--border,#303137);border-radius:10px;',
        'background:var(--bg-elevated,#2d2f34);color:var(--text,#f3f4f6);font:inherit;font-size:14px;outline:none;transition:border-color .15s}',
        '.un-input::placeholder{color:var(--text-muted,#9ca3af);opacity:.7}.un-input:focus{border-color:var(--accent,#517dda)}',
        '.un-overlay.has-error .un-input{border-color:#ef4444}',
        '.un-count{position:absolute;right:12px;top:50%;transform:translateY(-50%);font-size:11px;color:var(--text-muted,#9ca3af);pointer-events:none}',
        '.un-error{min-height:0;margin-top:-6px;font-size:12.5px;color:#ef4444}.un-error:empty{display:none}',
        '#un-stack{gap:8px}',
        '#un-stack .un-card{width:300px;padding:10px 14px;gap:8px;border-radius:14px;border:1px solid rgba(255,255,255,.08);',
        'background:rgba(0,0,0,.45);-webkit-backdrop-filter:blur(calc(16px * var(--blur-k,1)));backdrop-filter:blur(calc(16px * var(--blur-k,1)));box-shadow:0 10px 28px rgba(0,0,0,.35)}',
        '#un-stack .un-head{gap:10px}',
        '#un-stack .un-icon{width:32px;height:32px;border-radius:10px}#un-stack .un-icon svg{width:18px;height:18px}',
        '#un-stack .un-title{font-size:14px}#un-stack .un-sub{font-size:12.5px;margin-top:1px}',
        '#un-stack .un-preview{padding:6px 10px;font-size:12.5px;max-height:70px}',
        '#un-stack .un-btns{gap:6px}#un-stack .un-btn{padding:7px 0;font-size:13px;border-radius:9px}',
        '@media (prefers-reduced-motion:reduce){.un-card{animation:none}}'
    ].join('');

    var ICONS = {
        info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/></svg>',
        ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16 9.5"/></svg>',
        warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 2.8 19.5h18.4z"/><path d="M12 10v4.5"/><path d="M12 17.2h.01"/></svg>',
        error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/></svg>',
        exit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>',
        trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
        ask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5"/><path d="M12 16.6h.01"/></svg>'
    };

    function ensureStyle() {
        if (document.getElementById('un-style')) return;
        var st = document.createElement('style');
        st.id = 'un-style';
        st.textContent = CSS;
        (document.head || document.documentElement).appendChild(st);
    }

    function stack() {
        ensureStyle();
        var box = document.getElementById('un-stack');
        if (!box) {
            box = document.createElement('div');
            box.id = 'un-stack';
            document.body.appendChild(box);
        }
        return box;
    }

    function guessType(text) {
        var t = String(text || '');
        if (/не удалось|ошибк|не получилось|нельзя|недоступн|не может|отклон|слишком|неверн|запрещ/i.test(t)) return 'error';
        if (/скопирован|сохранен|сохранён|готово|успешн|добавлен|создан|отправлен|обновлен|обновлён/i.test(t)) return 'ok';
        return 'info';
    }

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }

    // Базовая карточка: иконка + заголовок + подпись. Кнопки/содержимое добавляет вызывающий.
    function card(o) {
        ensureStyle();
        o = o || {};
        var type = o.type || 'info';
        var c = el('div', 'un-card un-' + type + (o.className ? ' ' + o.className : ''));
        if (o.color) c.style.setProperty('--un-c', o.color);
        var head = el('div', 'un-head');
        var iconHtml = o.icon && ICONS[o.icon] ? ICONS[o.icon] : (o.icon !== undefined && o.icon !== '' ? o.icon : (ICONS[type] || ICONS.info));
        var icon = el('div', 'un-icon');
        icon.innerHTML = iconHtml;
        var body = el('div', 'un-body');
        if (o.title) body.appendChild(el('div', 'un-title', o.title));
        var sub = null;
        if (o.text) { sub = el('div', 'un-sub', o.text); body.appendChild(sub); }
        head.appendChild(icon);
        head.appendChild(body);
        c.appendChild(head);
        return {
            el: c, head: head, body: body, sub: sub, title: body.querySelector('.un-title'),
            show: function () { stack().appendChild(c); return c; },
            remove: function () {
                if (!c.parentNode) return;
                c.classList.add('un-out');
                setTimeout(function () { c.remove(); }, 260);
            }
        };
    }

    // Всплывающее уведомление (само исчезает, по клику закрывается)
    function toast(opts, ms) {
        if (typeof opts === 'string' || typeof opts === 'number') opts = { title: String(opts) };
        opts = opts || {};
        var o = {
            type: opts.type || guessType((opts.title || '') + ' ' + (opts.text || '')),
            title: opts.title, text: opts.text, icon: opts.icon, color: opts.color, className: 'un-toast'
        };
        var c = card(o);
        c.el.style.cursor = 'pointer';
        c.el.style.paddingTop = o.text ? '' : '14px';
        c.el.style.paddingBottom = o.text ? '' : '14px';
        c.show();
        var timer = setTimeout(c.remove, ms || opts.ms || 4500);
        c.el.addEventListener('click', function () { clearTimeout(timer); c.remove(); });
        return c;
    }

    // Закрыть окно-подложку с анимацией (блюр и фон плавно уходят за 0,15 с), затем убрать из DOM.
    function closeOverlay(ov) {
        if (!ov || !ov.parentNode || ov.classList.contains('un-closing')) return;
        if (document.documentElement.classList.contains('light-ui')) { ov.remove(); return; }
        ov.classList.add('un-closing');
        setTimeout(function () { ov.remove(); }, 170);
    }

    // Подтверждение: Promise<true|false>. Enter — подтвердить, Esc / клик мимо — отмена.
    function confirmDialog(o) {
        o = o || {};
        ensureStyle();
        return new Promise(function (resolve) {
            var prevFocus = document.activeElement;
            var overlay = el('div', 'un-overlay');
            var c = card({ type: o.danger ? 'error' : 'ask', title: o.title || 'Подтвердите действие', text: o.text, icon: o.icon, className: 'un-dialog' });
            c.el.setAttribute('role', 'alertdialog');
            c.el.setAttribute('aria-modal', 'true');
            if (o.preview) c.el.insertBefore(el('blockquote', 'un-preview', o.preview), null);
            var btns = el('div', 'un-btns');
            var no = null;
            if (!o.hideCancel) { no = el('button', 'un-btn un-no', o.no || 'Отмена'); no.type = 'button'; btns.appendChild(no); }
            var yes = el('button', 'un-btn ' + (o.danger ? 'un-danger' : 'un-yes'), o.yes || 'Подтвердить');
            yes.type = 'button';
            btns.appendChild(yes);
            c.el.appendChild(btns);
            overlay.appendChild(c.el);

            function done(v) {
                document.removeEventListener('keydown', onKey, true);
                closeOverlay(overlay);
                try { if (prevFocus && prevFocus.focus) prevFocus.focus(); } catch (e) { /* ignore */ }
                resolve(v);
            }
            function onKey(e) {
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
                else if (e.key === 'Enter' && !(no && e.target === no)) { e.preventDefault(); e.stopPropagation(); done(true); }
            }
            overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) done(false); });
            yes.addEventListener('click', function () { done(true); });
            if (no) no.addEventListener('click', function () { done(false); });
            document.addEventListener('keydown', onKey, true);
            document.body.appendChild(overlay);
            yes.focus();
        });
    }

    window.MuteUI = { toast: toast, confirm: confirmDialog, closeOverlay: closeOverlay, card: card, stack: stack, icons: ICONS, ensureStyle: ensureStyle };
})();

// ---- Размытие окна подтверждения (ползунок в настройках) -> --confirm-blur ----
// Работает и в играх (iframe того же origin): значение берётся из localStorage и обновляется событием storage.
(function () {
    // Ползунок в процентах: 0 % — окно непрозрачное и без блюра, 25 % ≈ 16 px, 100 % = 64 px и максимум прозрачности.
    // Логика живёт здесь (а не в script.js), чтобы работала и в играх, и независимо от кэша script.js.
    var KEY = 'mute_confirm_blur_pct', DEF = 25, root = document.documentElement;
    function clamp(n) { n = Math.round(+n); return isFinite(n) ? Math.max(0, Math.min(100, n)) : DEF; }
    function read() {
        try { var raw = localStorage.getItem(KEY); if (raw !== null && raw !== '') return clamp(raw); } catch (e) { /* ignore */ }
        return DEF;
    }
    function apply(p) {
        root.style.setProperty('--confirm-blur', (Math.round(p * 0.64 * 10) / 10) + 'px');
        // общий масштаб для ВСЕХ окон, меню, панелей и чата: 25 % = как раньше, 0 % = без блюра и непрозрачные, 100 % = в 4 раза сильнее и прозрачнее
        root.style.setProperty('--blur-k', String(Math.round(p / 25 * 100) / 100));
        root.style.setProperty('--glass-open', String(Math.round(Math.max(0, 1 - p / 25) * 1000) / 1000));
        root.style.setProperty('--glass-clear', String(Math.round(Math.max(0, (p - 25) / 75) * 1000) / 1000));
        root.style.setProperty('--confirm-mix', (p <= 0 ? 100 : Math.max(45, 100 - 2 * p)) + '%');
    }
    function sync(p) {
        var r = document.getElementById('confirm-blur-range'), l = document.getElementById('confirm-blur-value');
        if (r && +r.value !== p) r.value = String(p);
        if (l) l.textContent = String(p);
    }
    function set(p, save) {
        p = clamp(p); apply(p); sync(p);
        if (save) { try { localStorage.setItem(KEY, String(p)); } catch (e) { /* ignore */ } }
    }
    apply(read());
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { sync(read()); });
    else sync(read());
    // делегирование: работает, даже если панель настроек перерисуется
    document.addEventListener('input', function (e) {
        if (e.target && e.target.id === 'confirm-blur-range') set(e.target.value, true);
    }, true);
    document.addEventListener('click', function (e) {
        var b = e.target && e.target.closest ? e.target.closest('#confirm-blur-reset-btn') : null;
        if (b) set(DEF, true);
    }, true);
    window.addEventListener('storage', function (e) { if (e.key === KEY || e.key === null) { var p = read(); apply(p); sync(p); } });
})();

// ---- Полное отключение системных подсказок ----
// Любой title (в разметке, через .title = / setAttribute, в innerHTML, <title> внутри svg) сразу переносится в
// data-mute-tip, поэтому системная подсказка браузера не успевает появиться — остаются только свои (ниже).
(function () {
    if (window.__muteNoNativeTips) return;
    window.__muteNoNativeTips = true;
    var setAttr = Element.prototype.setAttribute, rmAttr = Element.prototype.removeAttribute;
    function setTip(el, v) {
        v = v == null ? '' : String(v);
        if (v) {
            setAttr.call(el, 'data-mute-tip', v);
            if (!el.getAttribute('aria-label') && !(el.textContent || '').trim()) setAttr.call(el, 'aria-label', v);
        } else {
            rmAttr.call(el, 'data-mute-tip');
        }
        rmAttr.call(el, 'title');
    }
    try {
        Object.defineProperty(HTMLElement.prototype, 'title', {
            configurable: true,
            get: function () { return this.getAttribute('data-mute-tip') || ''; },
            set: function (v) { setTip(this, v); }
        });
        Element.prototype.setAttribute = function (n, v) {
            if (typeof n === 'string' && n.toLowerCase() === 'title' && this instanceof HTMLElement) { setTip(this, v); return; }
            return setAttr.apply(this, arguments);
        };
        Element.prototype.removeAttribute = function (n) {
            if (typeof n === 'string' && n.toLowerCase() === 'title' && this instanceof HTMLElement) rmAttr.call(this, 'data-mute-tip');
            return rmAttr.apply(this, arguments);
        };
    } catch (e) { /* без перехвата — остаётся наблюдатель ниже */ }
    function take(el) {
        if (!el || el.nodeType !== 1) return;
        var t = el.getAttribute('title');
        if (t !== null) setTip(el, t);
        if (el.localName === 'title' && el.parentNode && el.parentNode.namespaceURI === 'http://www.w3.org/2000/svg') {
            var p = el.parentNode;
            if (el.textContent) setTip(p, el.textContent);
            el.remove();
        }
    }
    function sweep(root) {
        if (!root || root.nodeType !== 1) return;
        take(root);
        var list = root.querySelectorAll('[title],svg title');
        for (var i = 0; i < list.length; i++) take(list[i]);
    }
    function start() {
        sweep(document.documentElement);
        new MutationObserver(function (ms) {
            for (var i = 0; i < ms.length; i++) {
                var m = ms[i];
                if (m.type === 'attributes') take(m.target);
                else for (var j = 0; j < m.addedNodes.length; j++) sweep(m.addedNodes[j]);
            }
        }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
    }
    start();
})();

// ---- Свои подсказки вместо системных (title) ----
// Системная подсказка браузера серая и не меняется по теме. Берём любой title, переносим его в data-mute-tip
// (так системная не появляется) и показываем карточку в стиле остальных уведомлений.
(function () {
    var tip = null, cur = null, timer = null;
    function ensure() {
        if (tip) return tip;
        var st = document.createElement('style');
        st.textContent = '.mute-tip{position:fixed;z-index:2147483000;max-width:260px;padding:7px 11px;border-radius:10px;pointer-events:none;' +
            'background:var(--bg-card,#1f2126);color:var(--text,#f3f4f6);border:1px solid var(--border,rgba(255,255,255,.1));' +
            'box-shadow:0 8px 24px rgba(0,0,0,.35);font-size:12.5px;line-height:1.35;font-family:inherit;opacity:0;transition:opacity .12s;overflow-wrap:anywhere;white-space:pre-line}' +
            '.mute-tip.on{opacity:1}';
        document.head.appendChild(st);
        tip = document.createElement('div');
        tip.className = 'mute-tip';
        tip.setAttribute('role', 'tooltip');
        document.body.appendChild(tip);
        return tip;
    }
    function hide() {
        clearTimeout(timer); timer = null; cur = null;
        if (tip) tip.classList.remove('on');
    }
    function show(el, text) {
        var t = ensure();
        t.textContent = text;
        t.style.left = '0px'; t.style.top = '0px';
        var r = el.getBoundingClientRect(), w = t.offsetWidth, h = t.offsetHeight, m = 8;
        var x = Math.min(Math.max(m, r.left + r.width / 2 - w / 2), window.innerWidth - w - m);
        var y = r.bottom + 8;
        if (y + h > window.innerHeight - m) y = Math.max(m, r.top - h - 8);
        t.style.left = Math.round(x) + 'px';
        t.style.top = Math.round(y) + 'px';
        t.classList.add('on');
    }
    document.addEventListener('mouseover', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[title],[data-mute-tip]') : null;
        if (!el) { if (cur) hide(); return; }
        if (el === cur) return;
        hide();
        var title = el.getAttribute('title');
        if (title) {
            el.setAttribute('data-mute-tip', title);
            if (!el.getAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', title);
            el.removeAttribute('title'); // иначе поверх нашей появится системная
        }
        var text = el.getAttribute('data-mute-tip');
        if (!text) return;
        cur = el;
        timer = setTimeout(function () { if (cur === el && document.body.contains(el)) show(el, text); }, 350);
    }, true);
    document.addEventListener('mouseout', function (e) {
        if (cur && !(e.relatedTarget && cur.contains(e.relatedTarget))) hide();
    }, true);
    ['mousedown', 'keydown', 'wheel', 'scroll', 'blur'].forEach(function (ev) { window.addEventListener(ev, hide, true); });
})();

/* Размытие фона под окнами внутри игр (шахматы, гео и т.д.). Как и в основном приложении, размывается
   сама страница под окном (слабо, на 2px) и анимируется за 0,15 с — как при открытии настроек в игре.
   backdrop-filter в WebView2 такое размытие надёжно не даёт, поэтому размываем сами элементы страницы.
   Само окно (карточка) остаётся резким стеклом с блюром 16px. Основное приложение (index.html) сюда не
   попадает: у него своя подложка. */
(function () {
    if (document.getElementById('game-overlay')) return;
    var OVERLAYS = '.un-overlay, .modal, #end, #multiWinScreen, [data-bg-overlay]';
    var KEEP = ':not(.un-overlay):not(.modal):not(#end):not(#multiWinScreen):not([data-bg-overlay]):not(#un-stack):not(.ui-tip)';
    var st = document.createElement('style');
    st.textContent =
        'body>*{transition:filter .15s}' +
        'html.mute-bg-blur body>*' + KEEP + '{filter:blur(2px)}' +
        'html.light-ui.mute-bg-blur body>*{filter:none!important}';
    (document.head || document.documentElement).appendChild(st);
    function shown(el) {
        var cs = getComputedStyle(el);
        if (el.classList && el.classList.contains('un-closing')) return false;
        return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0 && el.getClientRects().length > 0;
    }
    var raf = 0;
    function update() {
        raf = 0;
        var open = false, list = document.querySelectorAll(OVERLAYS);
        for (var i = 0; i < list.length && !open; i++) open = shown(list[i]);
        document.documentElement.classList.toggle('mute-bg-blur', open);
    }
    function schedule() { if (!raf) raf = requestAnimationFrame(update); }
    function start() {
        new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
        schedule();
    }
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
