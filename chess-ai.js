// Обёртка над Stockfish.js (WASM, lite, один поток) для игры «Шахматы» в Mute.
// Движок живёт в Web Worker, общается по протоколу UCI. Файлы лежат в папке /stockfish.
// Лицензия Stockfish — GPL v3 (см. stockfish/COPYING.txt).
(function (root) {
    'use strict';

    const ENGINE_URL = 'stockfish/stockfish-19-lite-single.js';

    // Уровни бота. Для «слабых» используется Skill Level, для средних и сильных — ограничение по Elo.
    const LEVELS = [
        { id: 1, name: 'Новичок',  hint: '~800',   opts: { UCI_LimitStrength: false, 'Skill Level': 0 },                 go: 'go depth 1' },
        { id: 2, name: 'Любитель', hint: '~1100',  opts: { UCI_LimitStrength: false, 'Skill Level': 6 },                 go: 'go movetime 120' },
        { id: 3, name: 'Средний',  hint: '~1400',  opts: { UCI_LimitStrength: true, UCI_Elo: 1400, 'Skill Level': 20 },  go: 'go movetime 250' },
        { id: 4, name: 'Клубный',  hint: '~1700',  opts: { UCI_LimitStrength: true, UCI_Elo: 1700, 'Skill Level': 20 },  go: 'go movetime 400' },
        { id: 5, name: 'Сильный',  hint: '~2100',  opts: { UCI_LimitStrength: true, UCI_Elo: 2100, 'Skill Level': 20 },  go: 'go movetime 600' },
        { id: 6, name: 'Мастер',   hint: '~2600',  opts: { UCI_LimitStrength: true, UCI_Elo: 2600, 'Skill Level': 20 },  go: 'go movetime 900' },
        { id: 7, name: 'Максимум', hint: 'без ограничений', opts: { UCI_LimitStrength: false, 'Skill Level': 20 },       go: 'go movetime 1500' },
    ];

    class Engine {
        constructor() {
            this.worker = null;
            this.task = null;       // выполняющийся поиск
            this.pending = null;    // следующий поиск (если пришёл новый, пока шёл старый)
            this._wait = null;
            this.dead = false;
            this.ready = new Promise((resolve, reject) => {
                const t = setTimeout(() => reject(new Error('Движок не ответил')), 20000);
                try {
                    this.worker = new Worker(ENGINE_URL);
                } catch (e) { clearTimeout(t); return reject(e); }
                this.worker.onerror = (e) => { clearTimeout(t); reject(new Error('Не удалось загрузить Stockfish')); };
                this.worker.onmessage = (e) => this._line(String(e.data));
                this._wait = { re: /^uciok/, cb: () => { this._send('isready'); this._wait = { re: /^readyok/, cb: () => { clearTimeout(t); resolve(); } }; } };
                this._send('uci');
            });
            this.ready.catch(() => {});
        }

        _send(s) { if (this.worker) this.worker.postMessage(s); }

        _line(line) {
            if (this._wait && this._wait.re.test(line)) { const w = this._wait; this._wait = null; w.cb(); return; }
            const t = this.task;
            if (!t) return;
            if (line.startsWith('info') && line.includes(' score ')) {
                const sc = line.match(/score (cp|mate) (-?\d+)/);
                if (!sc) return;
                const info = {
                    depth: Number((line.match(/ depth (\d+)/) || [])[1]) || 0,
                    cp: sc[1] === 'cp' ? Number(sc[2]) : null,
                    mate: sc[1] === 'mate' ? Number(sc[2]) : null,
                    pv: ((line.match(/ pv (.+)$/) || [])[1] || '').trim().split(' ').filter(Boolean),
                };
                if (/ (lowerbound|upperbound)/.test(line)) return;
                t.info = info;
                if (t.onInfo && !t.cancelled) t.onInfo(info);
            } else if (line.startsWith('bestmove')) {
                const best = line.split(' ')[1];
                this.task = null;
                t.resolve({ best: best && best !== '(none)' ? best : null, info: t.info, cancelled: t.cancelled });
                if (this.pending) { const p = this.pending; this.pending = null; this._start(p); }
            }
        }

        setOptions(opts) {
            for (const [k, v] of Object.entries(opts || {})) this._send(`setoption name ${k} value ${v}`);
        }
        newGame() { this._send('ucinewgame'); }

        _start(t) { this.task = t; this._send('position fen ' + t.fen); this._send(t.go); }

        // Запускает поиск. Новый запрос отменяет текущий и ещё не начатый.
        async go(fen, goCmd, onInfo) {
            await this.ready;
            if (this.dead) return { best: null, info: null, cancelled: true };
            return new Promise((resolve) => {
                const t = { fen, go: goCmd, resolve, onInfo, info: null, cancelled: false };
                if (this.task) {
                    this.task.cancelled = true;
                    if (this.pending) { this.pending.cancelled = true; this.pending.resolve({ best: null, info: null, cancelled: true }); }
                    this.pending = t;
                    this._send('stop');
                } else this._start(t);
            });
        }

        stop() {
            if (this.pending) { this.pending.cancelled = true; this.pending.resolve({ best: null, info: null, cancelled: true }); this.pending = null; }
            if (this.task) { this.task.cancelled = true; this._send('stop'); }
        }

        terminate() {
            this.dead = true;
            this.stop();
            try { if (this.worker) this.worker.terminate(); } catch (e) {}
            this.worker = null;
        }
    }

    // ---------- Оценка позиции ----------
    // cp/mate приходят с точки зрения стороны, которая ходит. Переводим «с точки зрения белых».
    function whiteEval(info, sideToMove) {
        if (!info) return null;
        const sign = sideToMove === 'w' ? 1 : -1;
        if (info.mate !== null) return { mate: info.mate * sign, cp: sign * (info.mate > 0 ? 10000 - info.mate : -10000 - info.mate) };
        return { mate: null, cp: info.cp * sign };
    }
    // Вероятность победы белых в процентах (формула Lichess)
    function winPct(cp) {
        const c = Math.max(-1000, Math.min(1000, cp));
        return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
    }
    function evalText(ev) {
        if (!ev) return '…';
        if (ev.mate !== null) return (ev.mate > 0 ? '+' : '−') + 'M' + Math.abs(ev.mate);
        const v = ev.cp / 100;
        return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1);
    }
    // Точность хода (в %) по падению шансов — формула Lichess
    function moveAccuracy(winBefore, winAfter) {
        const d = Math.max(0, winBefore - winAfter);
        return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * d) - 3.1669));
    }
    // Оценка ошибки по падению шансов (в процентных пунктах)
    function classify(drop) {
        if (drop >= 30) return 'blunder';
        if (drop >= 20) return 'mistake';
        if (drop >= 10) return 'inaccuracy';
        return null;
    }

    root.ChessAI = { Engine, LEVELS, whiteEval, winPct, evalText, moveAccuracy, classify };
})(window);
