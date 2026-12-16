// Общий модуль карточных игр Mute: тема, колода, отрисовка карт, баланс фишек, выход в меню/из игры.
// Карта: { r: 6..14 (11=В, 12=Д, 13=К, 14=Т), s: 'S' | 'H' | 'D' | 'C' }
const Cards = (() => {
  const SUIT = { S: '\u2660\uFE0E', H: '\u2665\uFE0E', D: '\u2666\uFE0E', C: '\u2663\uFE0E' };
  const SUIT_NAME = { S: 'пики', H: 'червы', D: 'бубны', C: 'трефы' };
  const RANK = { 11: 'В', 12: 'Д', 13: 'К', 14: 'Т' };
  const label = (r) => RANK[r] || String(r);
  const isRed = (c) => c.s === 'H' || c.s === 'D';

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const post = (m) => { try { window.parent.postMessage(m, location.origin); } catch (e) { /* игра открыта отдельно */ } };

  // ---------- тема Mute ----------
  const VARS = ['--bg-app', '--bg-raised', '--bg-card', '--bg-input', '--border', '--bg-elevated', '--bg-elevated-hover',
    '--text', '--text-muted', '--text-faint', '--accent', '--accent-hover', '--accent-soft', '--danger', '--success', '--line', '--surface', '--surface-hover'];
  function applyTheme() {
    let src;
    try { src = getComputedStyle(window.parent.document.documentElement); } catch (e) { return; }
    VARS.forEach((n) => { const v = src.getPropertyValue(n).trim(); if (v) document.documentElement.style.setProperty(n, v); });
  }
  applyTheme();
  try { new MutationObserver(applyTheme).observe(window.parent.document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme', 'class'] }); } catch (e) { /* ignore */ }

  // ---------- игрок ----------
  function user() {
    try { return window.parent.muteGameBridge.profile(); } catch (e) { return { displayName: 'Игрок', photoURL: '' }; }
  }
  const userName = () => String(user().displayName || 'Игрок');

  // ---------- фишки (общий баланс всех карточных игр, хранится на этом устройстве) ----------
  const START_CHIPS = 1000;
  const chipKey = () => 'mute_cards_chips_v1_' + userName().toLowerCase();
  const chips = {
    get() {
      try {
        const v = localStorage.getItem(chipKey());
        if (v === null) return START_CHIPS;
        const n = parseInt(v, 10);
        return Number.isFinite(n) && n >= 0 ? n : START_CHIPS;
      } catch (e) { return START_CHIPS; }
    },
    set(n) { try { localStorage.setItem(chipKey(), String(Math.max(0, Math.round(n)))); } catch (e) { /* ignore */ } },
    add(n) { const v = chips.get() + n; chips.set(v); return Math.max(0, Math.round(v)); },
    reset() { chips.set(START_CHIPS); }
  };
  const fmt = (n) => Math.round(n).toLocaleString('ru-RU');

  // ---------- колода ----------
  function makeDeck(minRank = 2, decks = 1) {
    const d = [];
    for (let k = 0; k < decks; k++) for (const s of ['S', 'H', 'D', 'C']) for (let r = minRank; r <= 14; r++) d.push({ r, s });
    return d;
  }
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------- отрисовка карты ----------
  function el(card, opts = {}) {
    const d = document.createElement('div');
    d.className = 'card' + (opts.back || !card ? ' back' : '') + (card && isRed(card) ? ' red' : '') + (opts.still ? ' still' : '');
    if (opts.back || !card) return d;
    const corner = `<span>${label(card.r)}</span><i>${SUIT[card.s]}</i>`;
    d.innerHTML = `<div class="cn">${corner}</div><div class="cc">${SUIT[card.s]}</div><div class="cn b">${corner}</div>`;
    d.dataset.k = card.r + card.s;
    d.title = `${label(card.r)} ${SUIT_NAME[card.s]}`;
    return d;
  }

  // ---------- уведомление и окно подтверждения ----------
  let toastTimer = null;
  function toast(text, ms = 1800) {
    const t = $('toast');
    if (!t) return;
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('on'), ms);
  }
  function confirmBox(title, text, okText, onOk, danger = true) {
    if (document.querySelector('.modal')) return;
    const m = document.createElement('div');
    m.className = 'modal';
    m.innerHTML = `<div class="box"><h3></h3><p></p><div class="row"><button class="btn soft sm" data-a="no">Отмена</button><button class="btn sm ${danger ? 'bad' : ''}" data-a="ok"></button></div></div>`;
    m.querySelector('h3').textContent = title;
    m.querySelector('p').textContent = text;
    m.querySelector('[data-a=ok]').textContent = okText;
    const close = () => { m.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    m.addEventListener('click', (e) => {
      const a = e.target.dataset && e.target.dataset.a;
      if (a === 'no' || e.target === m) close();
      else if (a === 'ok') { close(); onOk(); }
    });
    (document.getElementById('app') || document.body).appendChild(m);
  }

  // ---------- баланс в шапке ----------
  const COIN = '<svg class="coin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#f5b942"/><circle cx="12" cy="12" r="7" fill="none" stroke="#b9801a" stroke-width="1.6"/><path d="M12 8v8M9.8 10c.4-1 1.3-1.4 2.2-1.4 1.1 0 2 .5 2 1.4s-.9 1.2-2 1.4-2 .5-2 1.5.9 1.4 2 1.4c.9 0 1.8-.4 2.2-1.4" fill="none" stroke="#b9801a" stroke-width="1.3" stroke-linecap="round"/></svg>';
  function renderBank(value) {
    const b = $('bank');
    if (!b) return;
    const v = value === undefined ? chips.get() : value;
    b.innerHTML = COIN + '<span>' + fmt(v) + '</span>';
    b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump');
  }

  // ---------- выход: в меню игр или из игры совсем ----------
  // opts.inProgress() — идёт ли раздача (тогда спрашиваем подтверждение), opts.onLeave() — сохранить/вернуть ставки
  function init(opts = {}) {
    const inProgress = opts.inProgress || (() => false);
    const leave = (kind) => { try { if (opts.onLeave) opts.onLeave(); } catch (e) { /* ignore */ } post({ type: kind }); };
    const ask = (kind) => {
      if (!inProgress()) { leave(kind); return; }
      confirmBox('Выйти из игры?', opts.leaveText || 'Текущая раздача будет засчитана как проигрыш.', 'Выйти', () => leave(kind));
    };
    const back = $('backBtn');
    if (back) back.addEventListener('click', () => ask('mute-game-menu'));
    // Закрывают игру снаружи (иконка/кнопка Mute)
    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin || !e.data || e.data.type !== 'mute-game-close') return;
      if (!inProgress()) { leave('mute-game-closed'); return; }
      post({ type: 'mute-game-close-pending' });
      ask('mute-game-closed');
    });
    renderBank();
  }

  return { SUIT, SUIT_NAME, label, isRed, $, sleep, post, user, userName, chips, fmt, makeDeck, shuffle, el, toast, confirmBox, renderBank, init, COIN };
})();
