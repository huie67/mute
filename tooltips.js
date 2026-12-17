// Свои подписи вместо стандартных браузерных всплывающих title.
// Работает автоматически для любого элемента с атрибутом title (в том числе поставленным позже из кода):
// при наведении title переносится в data-tip, а подпись рисуется в стиле приложения под элементом.
(function () {
    'use strict';
    if (window.__uiTipsInstalled) return;
    window.__uiTipsInstalled = true;
    if (window.matchMedia && !window.matchMedia('(hover: hover)').matches) return;   // на сенсорных экранах подписей нет

    var SHOW_DELAY = 350;
    var tipEl = null, current = null, showTimer = null, watchTimer = null, mouseX = 0, mouseY = 0;

    function ensureTip() {
        if (tipEl) return tipEl;
        tipEl = document.createElement('div');
        tipEl.className = 'ui-tip';
        tipEl.setAttribute('role', 'tooltip');
        document.body.appendChild(tipEl);
        // На страницах без styles.css (игры, хаб игр) стиль подписи подставляем сами — такой же, как в приложении
        if (getComputedStyle(tipEl).position !== 'fixed') {
            var st = document.createElement('style');
            st.textContent = '.ui-tip{position:fixed;z-index:2147483000;max-width:260px;padding:6px 10px;' +
                'background:var(--bg-elevated,#36383c);color:var(--text,#f3f4f6);border:1px solid var(--border,#383a3e);' +
                'border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,.35);font:500 12.5px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;' +
                'white-space:pre-line;overflow-wrap:anywhere;pointer-events:none;opacity:0;transition:opacity .12s ease-out}' +
                '.ui-tip.visible{opacity:1}';
            document.head.appendChild(st);
        }
        return tipEl;
    }

    function hide() {
        clearTimeout(showTimer); showTimer = null;
        clearInterval(watchTimer); watchTimer = null;
        if (tipEl) tipEl.classList.remove('visible');
        current = null;
    }

    function place(el) {
        var tip = ensureTip();
        var r = el.getBoundingClientRect();
        var tw = tip.offsetWidth, th = tip.offsetHeight;
        var cx, top;
        if (r.width > 240 || r.height > 80) {            // большой элемент — подпись у курсора
            cx = mouseX; top = mouseY + 20;
            if (top + th > window.innerHeight - 6) top = mouseY - th - 12;
        } else {                                          // обычная кнопка — подпись под ней, по центру
            cx = r.left + r.width / 2; top = r.bottom + 8;
            if (top + th > window.innerHeight - 6) top = r.top - th - 8;   // снизу нет места — над кнопкой
        }
        var left = Math.max(6, Math.min(cx - tw / 2, window.innerWidth - tw - 6));
        tip.style.left = left + 'px';
        tip.style.top = Math.max(6, top) + 'px';
    }

    function show(el, text) {
        var tip = ensureTip();
        tip.textContent = text;
        tip.style.left = '0px'; tip.style.top = '0px';
        place(el);
        tip.classList.add('visible');
        // Элемент мог исчезнуть (перерисовка списка) или мышь ушла без события — подпись не должна «зависнуть»
        clearInterval(watchTimer);
        watchTimer = setInterval(function () {
            if (!current || !current.isConnected || !current.matches(':hover')) hide();
        }, 200);
    }

    function textOf(el) {
        if (el.hasAttribute('title')) {
            var t = el.getAttribute('title');
            el.removeAttribute('title');                  // убираем, чтобы не появлялась обычная подпись браузера
            if (t && !el.getAttribute('aria-label') && !(el.textContent || '').trim()) el.setAttribute('aria-label', t);
            el.setAttribute('data-tip', t || '');
        }
        return el.getAttribute('data-tip') || '';
    }

    document.addEventListener('mouseover', function (e) {
        mouseX = e.clientX; mouseY = e.clientY;
        var t = e.target;
        var el = t && t.closest ? t.closest('[title], [data-tip]') : null;
        if (el === current) return;
        hide();
        if (!el) return;
        var text = textOf(el);
        if (!text) return;
        current = el;
        showTimer = setTimeout(function () { if (current === el && el.isConnected) show(el, text); }, SHOW_DELAY);
    }, true);

    document.addEventListener('mouseout', function (e) {
        if (current && !(e.relatedTarget && current.contains(e.relatedTarget))) hide();
    }, true);
    document.addEventListener('mousedown', hide, true);
    document.addEventListener('keydown', hide, true);
    window.addEventListener('wheel', hide, { passive: true });
    window.addEventListener('blur', hide);
})();
