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
                const mpv = Number((line.match(/ multipv (\d+)/) || [])[1]) || 1;
                const info = {
                    depth: Number((line.match(/ depth (\d+)/) || [])[1]) || 0,
                    cp: sc[1] === 'cp' ? Number(sc[2]) : null,
                    mate: sc[1] === 'mate' ? Number(sc[2]) : null,
                    pv: ((line.match(/ pv (.+)$/) || [])[1] || '').trim().split(' ').filter(Boolean),
                };
                if (/ (lowerbound|upperbound)/.test(line)) return;
                (t.infos = t.infos || {})[mpv] = info;   // все линии MultiPV (1 — лучшая, 2 — вторая)
                if (mpv !== 1) return;
                t.info = info;
                if (t.onInfo && !t.cancelled) t.onInfo(info);
            } else if (line.startsWith('bestmove')) {
                const best = line.split(' ')[1];
                this.task = null;
                t.resolve({ best: best && best !== '(none)' ? best : null, info: t.info, infos: t.infos || {}, cancelled: t.cancelled });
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

    // ---------- Оценка ходов как на chess.com ----------
    // brilliant «!!» · great «!» · best ★ · excellent 👍 · good ✓ · book 📖 · inaccuracy «?!» · mistake «?» · miss ✕ · blunder «??»
    const VAL = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 0 };

    // Небольшая книга популярных дебютных линий (SAN без + и #). Ход считается «теорией», пока партия идёт по ней.
    const BOOK_LINES = [
        'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3',
        'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Nxe4 d4 b5 Bb3 d5 dxe5 Be6',
        'e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4 Nd6 Bxc6 dxc6 dxe5 Nf5 Qxd8 Kxd8',
        'e4 e5 Nf3 Nc6 Bb5 f5 Nc3 fxe4 Nxe4 d5',
        'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d4 exd4 cxd4 Bb4 Nc3 Nxe4 O-O Bxc3 d5',
        'e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4 exd4 O-O',
        'e4 e5 Nf3 Nc6 Bc4 Nf6 d4 exd4 O-O Nxe4 Re1 d5 Bxd5 Qxd5 Nc3 Qa5',
        'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5 c6 dxc6 bxc6 Be2 h6',
        'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nxc6 bxc6 e5 Qe7 Qe2 Nd5 c4 Ba6',
        'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Bc5 Be3 Qf6 c3 Nge7 Bc4 O-O',
        'e4 e5 Nf3 Nc6 Nc3 Nf6 d4 exd4 Nxd4 Bb4 Nxc6 bxc6 Bd3 d5 exd5 cxd5',
        'e4 e5 Nf3 Nc6 Nc3 Nf6 Bb5 Bb4 O-O O-O d3 d6 Bg5 Bxc3 bxc3 Qe7',
        'e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5 Bd3 Nc6 O-O Be7 c4 Nb4',
        'e4 e5 Nf3 Nf6 d4 Nxe4 Bd3 d5 Nxe5 Nd7 Nxd7 Bxd7 Qe2 Qe7 O-O O-O-O',
        'e4 e5 Nc3 Nf6 f4 d5 fxe5 Nxe4 Nf3 Be7 Qe2 Bg4',
        'e4 e5 f4 exf4 Nf3 g5 h4 g4 Ne5 Nf6 Bc4 d5 exd5 Bd6',
        'e4 e5 Bc4 Nf6 d3 c6 Nf3 d5 Bb3 Bd6 Nc3 O-O',
        'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3 Be7 Qd2 O-O O-O-O',
        'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Bg5 e6 f4 Be7 Qf3 Qc7 O-O-O Nbd7',
        'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3 O-O Qd2 Nc6 Bc4 Bd7 O-O-O',
        'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 Nc6 Bg5 e6 Qd2 a6 O-O-O Bd7 f4 Be7',
        'e4 c5 Nf3 d6 Bb5 Bd7 Bxd7 Qxd7 c4 Nc6 Nc3 Nf6 O-O g6 d4 cxd4 Nxd4 Bg7',
        'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 d6 Bg5 Bd7 Qd2 Rc8 O-O-O Nxd4 Qxd4 Qa5',
        'e4 c5 Nf3 Nc6 Bb5 g6 O-O Bg7 Re1 Nf6 c3 O-O d4 cxd4 cxd4 d5',
        'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 Nc3 Qc7 Be3 a6 Be2 Nf6 O-O Be7 f4 d6',
        'e4 c5 Nf3 e6 d4 cxd4 Nxd4 a6 Bd3 Bc5 Nb3 Ba7 Qe2 Nc6 Be3 Nge7 Nc3 d6',
        'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nf6 Nc3 d6 Be2 Be7 O-O O-O f4 Nc6 Be3 Bd7',
        'e4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7 d3 d6 Be3 e5 Qd2 Nge7 Nge2 O-O',
        'e4 c5 c3 Nf6 e5 Nd5 d4 cxd4 Nf3 Nc6 cxd4 d6 Bc4 Nb6 Bb3 dxe5 Nxe5 Nxe5 dxe5 Qxd1',
        'e4 c5 c3 d5 exd5 Qxd5 d4 Nf6 Nf3 e6 Be2 cxd4 cxd4 Nc6 Nc3 Qd6',
        'e4 c5 d4 cxd4 c3 dxc3 Nxc3 Nc6 Nf3 d6 Bc4 e6 O-O Nf6 Qe2 Be7',
        'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4 h6 Nf3 Nd7 h5 Bh7 Bd3 Bxd3 Qxd3 e6',
        'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nf6 Nxf6 exf6 c3 Bd6 Bd3 O-O Qc2 Re8 Ne2 Nd7',
        'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5 Be3 Nd7 O-O Ne7 c3 h6',
        'e4 c6 d4 d5 exd5 cxd5 c4 Nf6 Nc3 e6 Nf3 Be7 cxd5 Nxd5 Bd3 Nc6 O-O O-O',
        'e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7 e5 Nfd7 Bxe7 Qxe7 f4 O-O Nf3 c5 dxc5 Nc6',
        'e4 e6 d4 d5 Nc3 Bb4 e5 c5 a3 Bxc3 bxc3 Ne7 Qg4 Qc7 Qxg7 Rg8 Qxh7 cxd4',
        'e4 e6 d4 d5 Nd2 Nf6 e5 Nfd7 Bd3 c5 c3 Nc6 Ne2 cxd4 cxd4 f6 exf6 Nxf6 Nf3 Bd6',
        'e4 e6 d4 d5 Nd2 c5 exd5 exd5 Ngf3 Nc6 Bb5 Bd6 dxc5 Bxc5 O-O Nge7',
        'e4 e6 d4 d5 exd5 exd5 Nf3 Nf6 Bd3 Bd6 O-O O-O Bg5 Bg4 Nbd2 Nbd7 c3 c6',
        'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 c6 Nf3 Nf6 Bc4 Bf5 Bd2 e6 Nd5 Qd8',
        'e4 d5 exd5 Nf6 d4 Nxd5 Nf3 g6 Be2 Bg7 O-O O-O c4 Nb6 Nc3 Nc6',
        'e4 d6 d4 Nf6 Nc3 g6 f4 Bg7 Nf3 O-O Bd3 Na6 O-O c5 d5 Bg4',
        'e4 d6 d4 Nf6 Nc3 g6 Be3 Bg7 Qd2 c6 f3 b5 Bd3 Nbd7 Nge2 e5',
        'e4 g6 d4 Bg7 Nc3 d6 Nf3 Nf6 Be2 O-O O-O Bg4 Be3 Nc6 Qd2 e5',
        'e4 Nf6 e5 Nd5 d4 d6 Nf3 Bg4 Be2 e6 O-O Be7 c4 Nb6 Nc3 O-O',
        'e4 Nf6 e5 Nd5 c4 Nb6 d4 d6 exd6 cxd6 Nc3 g6 Be3 Bg7 Rc1 O-O',
        'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6 cxd5 exd5 Bd3 Bb7 O-O Nbd7',
        'd4 d5 c4 e6 Nc3 Nf6 Nf3 Be7 Bf4 O-O e3 c5 dxc5 Bxc5 a3 Nc6 Qc2 Qa5',
        'd4 d5 c4 e6 Nc3 c6 e3 Nf6 Nf3 Nbd7 Bd3 dxc4 Bxc4 b5 Bd3 a6 e4 c5',
        'd4 d5 c4 e6 Nc3 c5 cxd5 exd5 Nf3 Nc6 g3 Nf6 Bg2 Be7 O-O O-O',
        'd4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5 e3 e6 Bxc4 Bb4 O-O Nbd7 Qe2 Bg6',
        'd4 d5 c4 c6 Nf3 Nf6 Nc3 e6 e3 Nbd7 Bd3 dxc4 Bxc4 b5 Bd3 Bb7 O-O a6 e4 c5',
        'd4 d5 c4 c6 Nf3 Nf6 e3 Bf5 Nc3 e6 Nh4 Bg6 Nxg6 hxg6 Bd3 Bb4',
        'd4 d5 c4 dxc4 Nf3 Nf6 e3 e6 Bxc4 c5 O-O a6 Bb3 cxd4 exd4 Nc6 Nc3 Be7',
        'd4 d5 c4 dxc4 e3 Nf6 Bxc4 e6 Nf3 c5 O-O a6 Qe2 b5 Bb3 Bb7 Rd1 Nbd7',
        'd4 d5 Nf3 Nf6 c4 e6 Nc3 Be7 Bg5 h6 Bh4 O-O e3 Ne4 Bxe7 Qxe7 Rc1 c6',
        'd4 d5 Nf3 Nf6 Bf4 e6 e3 Bd6 Bg3 O-O Nbd2 c5 c3 Nc6 Bd3 b6',
        'd4 d5 Nf3 Nf6 Bf4 c5 e3 Nc6 c3 Qb6 Qb3 c4 Qxb6 axb6 Nbd2 Bf5',
        'd4 d5 Bf4 Nf6 e3 e6 Nf3 Bd6 Bg3 O-O Nbd2 c5 c3 Nc6 Bd3 b6',
        'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5 Nf3 c5 O-O Nc6 a3 Bxc3 bxc3 dxc4 Bxc4 Qc7',
        'd4 Nf6 c4 e6 Nc3 Bb4 Qc2 O-O a3 Bxc3 Qxc3 b6 Bg5 Bb7 e3 d6 f3 Nbd7',
        'd4 Nf6 c4 e6 Nf3 b6 g3 Bb7 Bg2 Be7 O-O O-O Nc3 Ne4 Qc2 Nxc3 Qxc3 c5',
        'd4 Nf6 c4 e6 Nf3 d5 Nc3 Be7 Bg5 O-O e3 h6 Bh4 b6 Bd3 Bb7 O-O Nbd7',
        'd4 Nf6 c4 e6 g3 d5 Bg2 Be7 Nf3 O-O O-O dxc4 Qc2 a6 Qxc4 b5 Qc2 Bb7',
        'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5 O-O Nc6 d5 Ne7 Ne1 Nd7 Be3 f5',
        'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 f3 O-O Be3 e5 d5 Nh5 Qd2 f5 O-O-O Na6',
        'd4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5 e4 Nxc3 bxc3 Bg7 Nf3 c5 Rb1 O-O Be2 cxd4 cxd4 Qa5',
        'd4 Nf6 c4 g6 Nc3 d5 Nf3 Bg7 Qb3 dxc4 Qxc4 O-O e4 Bg4 Be3 Nfd7',
        'd4 Nf6 Nf3 g6 g3 Bg7 Bg2 O-O O-O d6 c4 Nbd7 Nc3 e5 e4 c6 h3 Qb6',
        'd4 Nf6 Bg5 Ne4 Bf4 c5 f3 Qa5 c3 Nf6 d5 Qb6 Qc2 e6 e4 exd5 exd5 d6',
        'd4 Nf6 Nf3 e6 Bg5 c5 e3 Be7 Nbd2 b6 Bd3 Bb7 O-O cxd4 exd4 d6',
        'd4 Nf6 Nf3 e6 e3 b6 Bd3 Bb7 O-O Be7 c4 O-O Nc3 d5 cxd5 exd5',
        'd4 f5 g3 Nf6 Bg2 g6 Nf3 Bg7 O-O O-O c4 d6 Nc3 Qe8',
        'd4 e6 e4 d5 Nc3 Nf6 Bg5 Be7 e5 Nfd7 Bxe7 Qxe7 f4 O-O Nf3 c5',
        'c4 e5 Nc3 Nf6 Nf3 Nc6 g3 d5 cxd5 Nxd5 Bg2 Nb6 O-O Be7 a3 O-O b4 f6',
        'c4 e5 Nc3 Nc6 g3 g6 Bg2 Bg7 d3 d6 Rb1 f5 b4 Nf6 Nf3 O-O O-O Be6',
        'c4 e5 g3 Nf6 Bg2 d5 cxd5 Nxd5 Nc3 Nb6 Nf3 Nc6 O-O Be7 d3 O-O',
        'c4 c5 Nf3 Nf6 Nc3 Nc6 g3 g6 Bg2 Bg7 O-O O-O d4 cxd4 Nxd4 Nxd4 Qxd4 d6',
        'c4 c5 Nf3 Nf6 Nc3 e6 g3 b6 Bg2 Bb7 O-O Be7 d4 cxd4 Qxd4 d6',
        'c4 Nf6 Nc3 e6 e4 d5 e5 d4 exf6 dxc3 bxc3 Qxf6 d4 c5 Nf3 Nc6',
        'c4 Nf6 Nc3 g6 e4 d6 d4 Bg7 Nf3 O-O Be2 e5 O-O Nc6 d5 Ne7',
        'c4 e6 Nc3 d5 d4 Nf6 Nf3 Be7 Bg5 O-O e3 h6 Bh4 b6',
        'Nf3 d5 g3 Nf6 Bg2 e6 O-O Be7 d3 O-O Nbd2 c5 e4 Nc6 Re1 b5',
        'Nf3 d5 d4 Nf6 c4 e6 Nc3 Be7 Bg5 h6 Bh4 O-O e3 Ne4',
        'Nf3 d5 c4 d4 b4 c5 Bb2 cxb4 Bxd4 Nf6 Qa4 Bd7',
        'Nf3 d5 c4 e6 g3 Nf6 Bg2 Be7 O-O O-O d4 dxc4 Qc2 a6 Qxc4 b5 Qc2 Bb7',
        'Nf3 Nf6 c4 g6 Nc3 Bg7 e4 d6 d4 O-O Be2 e5 O-O Nc6 d5 Ne7',
        'Nf3 Nf6 g3 g6 Bg2 Bg7 O-O O-O d3 d6 c4 Nc6 Nc3 a6',
        'Nf3 c5 c4 Nc6 Nc3 e5 g3 g6 Bg2 Bg7 O-O Nge7 d3 O-O Nd2 d6',
        'Nf3 g6 e4 Bg7 d4 d6 Nc3 Nf6 Be2 O-O O-O Bg4',
        'f4 d5 Nf3 Nf6 e3 g6 Be2 Bg7 O-O O-O d3 c5 Qe1 Nc6',
        'b3 e5 Bb2 Nc6 e3 d5 Bb5 Bd6 f4 Qh4 g3 Qe7 Nf3 f6',
        'b3 d5 Bb2 Nf6 e3 e6 Nf3 Bd6 c4 O-O Be2 Nbd7 O-O c6',
        'g3 d5 Bg2 e5 d3 Nf6 Nf3 Nc6 O-O Be7 Nbd2 O-O e4 dxe4',
        'g3 e5 Bg2 d5 d3 Nf6 Nf3 Nc6 O-O Be7 Nbd2 O-O e4 dxe4',
        'e3 e5 c4 d6 Nc3 Nf6 a3 g6 b4 Bg7 Bb2 O-O d3 Re8',
    ];
    const BOOK = new Set();
    for (const line of BOOK_LINES) { const t = line.split(' '); for (let i = 1; i <= t.length; i++) BOOK.add(t.slice(0, i).join(' ')); }
    // sans — массив SAN-записей ходов с начала партии
    function inBook(sans) { return BOOK.has(sans.map((x) => x.replace(/[+#]/g, '')).join(' ')); }

    // Жертва фигуры: ход ставит фигуру (конь/слон/ладья/ферзь) под бой так, что при лучшей игре соперника
    // она проигрывает по материалу минимум две пешки, а сама фигура до хода под боем не была.
    function isSacrifice(E, st, m) {
        const piece = st.b[m.from];
        if (!piece || m.promo || m.castle) return false;
        const v = VAL[piece.toUpperCase()];
        if (v < 3) return false;
        const me = E.colorOf(piece), foe = E.other(me);
        if (E.attacked(st.b, m.from, foe)) return false;
        const gain = m.cap ? (m.ep ? 1 : VAL[st.b[m.to].toUpperCase()]) : 0;
        const after = E.makeMove(st, m);
        const takes = E.legalMoves(after).filter((x) => x.to === m.to && x.cap);
        if (!takes.length) return false;
        let worst = Infinity;
        for (const x of takes) {
            const ca = VAL[after.b[x.from].toUpperCase()];
            const back = E.legalMoves(E.makeMove(after, x)).some((y) => y.to === m.to && y.cap);
            worst = Math.min(worst, gain - v + (back ? ca : 0));
        }
        return worst <= -2;
    }

    // c: { E, st, move, book, isBest, loss, wb, wa, w2, nLegal, prevBad }
    //  loss — потеря шансов (в п.п.), wb/wa — шансы ходившего до/после хода, w2 — шансы после второго лучшего хода.
    function gradeMove(c) {
        if (c.nLegal <= 1) return null;                    // единственный ход — не оцениваем
        const loss = c.loss;
        if (c.book && loss < 10) return 'book';
        let bad = null;
        if (loss >= 25) bad = 'blunder'; else if (loss >= 15) bad = 'mistake'; else if (loss >= 8) bad = 'inaccuracy';
        if (bad) return bad !== 'blunder' && c.prevBad && c.wb >= 60 ? 'miss' : bad;   // соперник ошибся, а вы не воспользовались
        if (loss <= 2 && c.wa >= 45 && c.wb <= 92 && isSacrifice(c.E, c.st, c.move)) return 'brilliant';
        if ((c.isBest || loss <= 0.5) && c.w2 != null && c.wb - c.w2 >= 15 && c.wa >= 30 && c.wb <= 95) return 'great';   // «единственный» ход
        if (c.isBest) return 'best';
        return loss <= 2 ? 'excellent' : 'good';
    }

    root.ChessAI = { Engine, LEVELS, whiteEval, winPct, evalText, moveAccuracy, classify, inBook, isSacrifice, gradeMove };
})(window);
