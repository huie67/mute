// Свои выпадающие списки и выбор цвета в стиле остального интерфейса (стекло с размытием).
// Системные <select> и <input type="color"> нельзя размыть, поэтому они заменяются на лету:
// сам элемент остаётся в DOM (скрытый), так что весь остальной код с .value / 'change' / 'input' работает как раньше.
// Чтобы оставить системный вариант для конкретного элемента, добавьте ему атрибут data-native.
(function () {
    'use strict';
    if (window.__mutePickers) return;
    window.__mutePickers = true;

    var ARROW = '<svg class="us-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
    var openMenu = null; // { close() }

    function closeOpen() { if (openMenu) { openMenu.close(); openMenu = null; } }

    function place(pop, anchor, preferWidth) {
        var r = anchor.getBoundingClientRect();
        var vw = window.innerWidth, vh = window.innerHeight;
        if (preferWidth) pop.style.width = Math.max(r.width, preferWidth) + 'px';
        pop.style.maxHeight = '';
        var ph = pop.offsetHeight, pw = pop.offsetWidth;
        var below = vh - r.bottom - 8, above = r.top - 8;
        var openUp = ph > below && above > below;
        var maxH = Math.max(120, openUp ? above : below);
        if (ph > maxH) { pop.style.maxHeight = maxH + 'px'; ph = maxH; }
        var top = openUp ? r.top - ph - 4 : r.bottom + 4;
        var left = Math.min(Math.max(8, r.left), Math.max(8, vw - pw - 8));
        pop.style.top = Math.max(8, top) + 'px';
        pop.style.left = left + 'px';
    }

    /* ------------------------------ Выпадающие списки ------------------------------ */
    function enhanceSelect(sel) {
        if (sel.__us || sel.multiple || sel.size > 1 || sel.hasAttribute('data-native')) return;
        sel.__us = true;

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'us-btn';
        btn.innerHTML = '<span class="us-label"></span>' + ARROW;
        if (sel.id) btn.setAttribute('data-for', sel.id);
        if (sel.style.width) btn.style.width = sel.style.width;
        if (sel.style.flex) btn.style.flex = sel.style.flex;
        if (sel.title) btn.title = sel.title;
        sel.classList.add('us-native');
        sel.tabIndex = -1;
        sel.parentNode.insertBefore(btn, sel.nextSibling);
        var label = btn.firstChild;

        function refresh() {
            var o = sel.options[sel.selectedIndex];
            label.textContent = o ? o.textContent : '';
            btn.disabled = sel.disabled;
            var hidden = sel.hidden || sel.style.display === 'none' || (sel.getAttribute('data-us-hide') === '1');
            btn.style.display = hidden ? 'none' : '';
        }

        // Программная смена value / selectedIndex не шлёт события — перехватываем сами
        ['value', 'selectedIndex'].forEach(function (prop) {
            var d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
            if (!d || !d.set) return;
            Object.defineProperty(sel, prop, {
                configurable: true,
                get: function () { return d.get.call(sel); },
                set: function (v) { d.set.call(sel, v); refresh(); }
            });
        });
        new MutationObserver(refresh).observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'style', 'label'] });
        sel.addEventListener('change', refresh);
        refresh();

        function open() {
            if (btn.disabled) return;
            closeOpen();
            var menu = document.createElement('div');
            menu.className = 'us-menu';
            menu.setAttribute('role', 'listbox');
            var items = [];
            function addOpt(o, parent) {
                var it = document.createElement('div');
                it.className = 'us-opt' + (o.index === sel.selectedIndex ? ' sel' : '') + (o.disabled ? ' dis' : '');
                it.textContent = o.textContent;
                it.setAttribute('role', 'option');
                if (!o.disabled) {
                    it.addEventListener('mousedown', function (e) { e.preventDefault(); });
                    it.addEventListener('click', function () {
                        var changed = sel.selectedIndex !== o.index;
                        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex').set.call(sel, o.index);
                        close();
                        refresh();
                        if (changed) {
                            sel.dispatchEvent(new Event('input', { bubbles: true }));
                            sel.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                    });
                    items.push(it);
                }
                parent.appendChild(it);
            }
            Array.prototype.forEach.call(sel.children, function (ch) {
                if (ch.tagName === 'OPTGROUP') {
                    var g = document.createElement('div'); g.className = 'us-group'; g.textContent = ch.label; menu.appendChild(g);
                    Array.prototype.forEach.call(ch.children, function (o) { addOpt(o, menu); });
                } else if (ch.tagName === 'OPTION') addOpt(ch, menu);
            });
            document.body.appendChild(menu);
            btn.classList.add('open');
            place(menu, btn, 0);
            var cur = menu.querySelector('.sel');
            if (cur) cur.scrollIntoView({ block: 'nearest' });

            var hl = items.indexOf(cur);
            function setHl(i) {
                if (!items.length) return;
                hl = (i + items.length) % items.length;
                items.forEach(function (x, k) { x.classList.toggle('hl', k === hl); });
                items[hl].scrollIntoView({ block: 'nearest' });
            }
            function onKey(e) {
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); btn.focus(); }
                else if (e.key === 'ArrowDown') { e.preventDefault(); setHl(hl + 1); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); setHl(hl - 1); }
                else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (items[hl]) items[hl].click(); else close(); }
            }
            function onDown(e) { if (!menu.contains(e.target) && !btn.contains(e.target)) close(); }
            function onScroll(e) { if (!menu.contains(e.target)) close(); }
            document.addEventListener('keydown', onKey, true);
            document.addEventListener('mousedown', onDown, true);
            window.addEventListener('scroll', onScroll, true);
            window.addEventListener('resize', close);
            function close() {
                document.removeEventListener('keydown', onKey, true);
                document.removeEventListener('mousedown', onDown, true);
                window.removeEventListener('scroll', onScroll, true);
                window.removeEventListener('resize', close);
                btn.classList.remove('open');
                menu.remove();
                if (openMenu && openMenu.menu === menu) openMenu = null;
            }
            openMenu = { menu: menu, close: close };
        }
        btn.addEventListener('click', function () {
            if (btn.classList.contains('open')) closeOpen(); else open();
        });
    }

    /* ------------------------------ Выбор цвета ------------------------------ */
    function hsv2rgb(h, s, v) {
        var f = function (n) { var k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
        return [Math.round(f(5) * 255), Math.round(f(3) * 255), Math.round(f(1) * 255)];
    }
    function rgb2hsv(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, h = 0;
        if (d) {
            if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
            h *= 60; if (h < 0) h += 360;
        }
        return [h, mx ? d / mx : 0, mx];
    }
    function toHex(rgb) { return '#' + rgb.map(function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }
    function parseHex(v) {
        v = String(v || '').trim().replace(/^#/, '');
        if (/^[0-9a-f]{3}$/i.test(v)) v = v.replace(/./g, '$&$&');
        if (!/^[0-9a-f]{6}$/i.test(v)) return null;
        return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
    }

    var PRESETS = ['#517dda', '#7c5cff', '#e5484d', '#f76b15', '#f5c518', '#30a46c', '#12a594', '#0090ff', '#e93d82', '#ffffff', '#8b8d98', '#181a1f'];

    function openColor(input) {
        closeOpen();
        var rgb = parseHex(input.value) || [81, 125, 218];
        var hsv = rgb2hsv(rgb[0], rgb[1], rgb[2]);

        var pop = document.createElement('div');
        pop.className = 'uc-pop';
        pop.innerHTML = '<div class="uc-sv"><div class="uc-knob"></div></div>' +
            '<div class="uc-hue"><div class="uc-knob"></div></div>' +
            '<div class="uc-row"><div class="uc-prev"></div><input class="uc-hex" maxlength="7" spellcheck="false"></div>' +
            '<div class="uc-sw"></div>';
        var sv = pop.querySelector('.uc-sv'), hue = pop.querySelector('.uc-hue');
        var svK = sv.firstChild, hueK = hue.firstChild;
        var prev = pop.querySelector('.uc-prev'), hex = pop.querySelector('.uc-hex'), sw = pop.querySelector('.uc-sw');
        PRESETS.forEach(function (c) {
            var b = document.createElement('button'); b.type = 'button'; b.style.background = c; b.title = c;
            b.addEventListener('click', function () {
                var p = parseHex(c); hsv = rgb2hsv(p[0], p[1], p[2]); sync(true);
            });
            sw.appendChild(b);
        });
        document.body.appendChild(pop);
        place(pop, input.closest('label') || input, 232);
        pop.style.width = '232px';

        var last = '';
        function sync(fire, skipHex) {
            var c = toHex(hsv2rgb(hsv[0], hsv[1], hsv[2]));
            sv.style.backgroundColor = toHex(hsv2rgb(hsv[0], 1, 1));
            svK.style.left = (hsv[1] * 100) + '%'; svK.style.top = ((1 - hsv[2]) * 100) + '%';
            hueK.style.left = (hsv[0] / 360 * 100) + '%';
            prev.style.background = c;
            if (!skipHex) hex.value = c;
            if (fire && c !== last) {
                last = c;
                input.value = c;
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }
        function drag(el, fn) {
            el.addEventListener('pointerdown', function (e) {
                e.preventDefault(); el.setPointerCapture(e.pointerId);
                var mv = function (ev) { var r = el.getBoundingClientRect(); fn(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))); sync(true); };
                mv(e);
                el.addEventListener('pointermove', mv);
                var up = function () { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
                el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
            });
        }
        drag(sv, function (x, y) { hsv[1] = x; hsv[2] = 1 - y; });
        drag(hue, function (x) { hsv[0] = x * 359.999; });
        hex.addEventListener('input', function () {
            var p = parseHex(hex.value);
            if (p) { hsv = rgb2hsv(p[0], p[1], p[2]); sync(true, true); }
        });
        last = toHex(rgb);
        sync(false);

        function onDown(e) { if (!pop.contains(e.target) && !input.contains(e.target) && !(input.closest('label') || input).contains(e.target)) close(); }
        function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'Enter') close(); }
        function onScroll(e) { if (!pop.contains(e.target)) close(); }
        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', close);
        function close() {
            document.removeEventListener('mousedown', onDown, true);
            document.removeEventListener('keydown', onKey, true);
            window.removeEventListener('scroll', onScroll, true);
            window.removeEventListener('resize', close);
            pop.remove();
            if (openMenu && openMenu.menu === pop) openMenu = null;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }
        openMenu = { menu: pop, close: close };
        hex.focus({ preventScroll: true });
        hex.select();
    }

    // Клик по любому input[type=color] (в том числе созданному позже) открывает свой выбор вместо системного окна
    document.addEventListener('click', function (e) {
        var t = e.target;
        if (!(t instanceof HTMLInputElement) || t.type !== 'color' || t.hasAttribute('data-native')) return;
        e.preventDefault();
        if (openMenu && openMenu.menu && openMenu.menu.classList.contains('uc-pop')) { closeOpen(); return; }
        openColor(t);
    }, true);
    document.addEventListener('keydown', function (e) {
        var t = e.target;
        if ((e.key === 'Enter' || e.key === ' ') && t instanceof HTMLInputElement && t.type === 'color' && !t.hasAttribute('data-native')) {
            e.preventDefault(); openColor(t);
        }
    }, true);

    /* ------------------------------ Запуск ------------------------------ */
    function scan(root) {
        if (root.nodeType !== 1) return;
        if (root.tagName === 'SELECT') enhanceSelect(root);
        if (root.querySelectorAll) Array.prototype.forEach.call(root.querySelectorAll('select'), enhanceSelect);
    }
    function start() {
        scan(document.body);
        new MutationObserver(function (list) {
            list.forEach(function (m) { Array.prototype.forEach.call(m.addedNodes, scan); });
        }).observe(document.body, { childList: true, subtree: true });
    }
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
