// Шахматные правила для игры «Шахматы» в Mute: ходы, шах/мат/пат, рокировка, взятие на проходе,
// превращение пешки, ничьи (50 ходов, повторение, недостаток материала) и запись ходов (SAN).
// Работает и в браузере (window.ChessEngine), и в Node (для тестов).
(function (root) {
    'use strict';

    const FILES = 'abcdefgh';
    const sqName = (i) => FILES[i & 7] + (8 - (i >> 3));
    const nameSq = (n) => (8 - Number(n[1])) * 8 + FILES.indexOf(n[0]);
    const isWhite = (p) => p !== '' && p === p.toUpperCase();
    const colorOf = (p) => (p === '' ? null : isWhite(p) ? 'w' : 'b');

    const KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
    const KING = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
    const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    const ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];

    function fromFen(fen) {
        const [placement, turn, castling, ep, hm, fm] = fen.split(' ');
        const b = [];
        for (const ch of placement) {
            if (ch === '/') continue;
            if (/\d/.test(ch)) for (let i = 0; i < Number(ch); i++) b.push('');
            else b.push(ch);
        }
        return {
            b, t: turn || 'w',
            c: { K: (castling || '').includes('K'), Q: (castling || '').includes('Q'), k: (castling || '').includes('k'), q: (castling || '').includes('q') },
            ep: ep && ep !== '-' ? nameSq(ep) : -1,
            hm: Number(hm) || 0, fm: Number(fm) || 1,
        };
    }

    function toFen(s) {
        let out = '';
        for (let r = 0; r < 8; r++) {
            let e = 0;
            for (let c = 0; c < 8; c++) {
                const p = s.b[r * 8 + c];
                if (!p) e++; else { if (e) { out += e; e = 0; } out += p; }
            }
            if (e) out += e;
            if (r < 7) out += '/';
        }
        const cs = (s.c.K ? 'K' : '') + (s.c.Q ? 'Q' : '') + (s.c.k ? 'k' : '') + (s.c.q ? 'q' : '');
        return `${out} ${s.t} ${cs || '-'} ${s.ep >= 0 ? sqName(s.ep) : '-'} ${s.hm} ${s.fm}`;
    }

    const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const initialState = () => fromFen(START_FEN);

    // Бьёт ли сторона `by` поле sq
    function attacked(b, sq, by) {
        const r = sq >> 3, c = sq & 7;
        const pr = by === 'w' ? r + 1 : r - 1;
        const pawn = by === 'w' ? 'P' : 'p';
        if (pr >= 0 && pr < 8) {
            for (const dc of [-1, 1]) {
                const cc = c + dc;
                if (cc >= 0 && cc < 8 && b[pr * 8 + cc] === pawn) return true;
            }
        }
        const kn = by === 'w' ? 'N' : 'n';
        for (const [dr, dc] of KNIGHT) {
            const rr = r + dr, cc = c + dc;
            if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && b[rr * 8 + cc] === kn) return true;
        }
        const kg = by === 'w' ? 'K' : 'k';
        for (const [dr, dc] of KING) {
            const rr = r + dr, cc = c + dc;
            if (rr >= 0 && rr < 8 && cc >= 0 && cc < 8 && b[rr * 8 + cc] === kg) return true;
        }
        const q = by === 'w' ? 'Q' : 'q', rk = by === 'w' ? 'R' : 'r', bs = by === 'w' ? 'B' : 'b';
        for (const [dr, dc] of ORTHO) {
            let rr = r + dr, cc = c + dc;
            while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
                const p = b[rr * 8 + cc];
                if (p) { if (p === q || p === rk) return true; break; }
                rr += dr; cc += dc;
            }
        }
        for (const [dr, dc] of DIAG) {
            let rr = r + dr, cc = c + dc;
            while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
                const p = b[rr * 8 + cc];
                if (p) { if (p === q || p === bs) return true; break; }
                rr += dr; cc += dc;
            }
        }
        return false;
    }

    const findKing = (b, color) => b.indexOf(color === 'w' ? 'K' : 'k');
    const other = (c) => (c === 'w' ? 'b' : 'w');
    const inCheck = (s, color = s.t) => {
        const k = findKing(s.b, color);
        return k >= 0 && attacked(s.b, k, other(color));
    };

    function pseudoMoves(s) {
        const { b, t } = s;
        const me = t, foe = other(t);
        const out = [];
        const push = (from, to, extra) => out.push(Object.assign({ from, to, cap: false }, extra));
        for (let from = 0; from < 64; from++) {
            const p = b[from];
            if (!p || colorOf(p) !== me) continue;
            const type = p.toUpperCase();
            const r = from >> 3, c = from & 7;
            if (type === 'P') {
                const dir = me === 'w' ? -1 : 1;
                const startRow = me === 'w' ? 6 : 1;
                const promoRow = me === 'w' ? 0 : 7;
                const addPawn = (to, cap, extra) => {
                    if ((to >> 3) === promoRow) for (const pr of ['q', 'r', 'b', 'n']) push(from, to, Object.assign({ cap, promo: pr }, extra));
                    else push(from, to, Object.assign({ cap }, extra));
                };
                const one = from + dir * 8;
                if (one >= 0 && one < 64 && !b[one]) {
                    addPawn(one, false);
                    const two = from + dir * 16;
                    if (r === startRow && !b[two]) push(from, two, { dbl: true });
                }
                for (const dc of [-1, 1]) {
                    const cc = c + dc, rr = r + dir;
                    if (cc < 0 || cc > 7 || rr < 0 || rr > 7) continue;
                    const to = rr * 8 + cc;
                    if (b[to] && colorOf(b[to]) === foe) addPawn(to, true);
                    else if (to === s.ep) push(from, to, { cap: true, ep: true });
                }
            } else if (type === 'N' || type === 'K') {
                for (const [dr, dc] of type === 'N' ? KNIGHT : KING) {
                    const rr = r + dr, cc = c + dc;
                    if (rr < 0 || rr > 7 || cc < 0 || cc > 7) continue;
                    const to = rr * 8 + cc;
                    if (!b[to]) push(from, to);
                    else if (colorOf(b[to]) === foe) push(from, to, { cap: true });
                }
                if (type === 'K') {
                    // рокировка
                    const home = me === 'w' ? 60 : 4;
                    if (from === home && !attacked(b, home, foe)) {
                        const rook = me === 'w' ? 'R' : 'r';
                        if ((me === 'w' ? s.c.K : s.c.k) && b[home + 3] === rook && !b[home + 1] && !b[home + 2]
                            && !attacked(b, home + 1, foe) && !attacked(b, home + 2, foe)) push(from, home + 2, { castle: 'K' });
                        if ((me === 'w' ? s.c.Q : s.c.q) && b[home - 4] === rook && !b[home - 1] && !b[home - 2] && !b[home - 3]
                            && !attacked(b, home - 1, foe) && !attacked(b, home - 2, foe)) push(from, home - 2, { castle: 'Q' });
                    }
                }
            } else {
                const dirs = type === 'R' ? ORTHO : type === 'B' ? DIAG : ORTHO.concat(DIAG);
                for (const [dr, dc] of dirs) {
                    let rr = r + dr, cc = c + dc;
                    while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
                        const to = rr * 8 + cc;
                        if (!b[to]) push(from, to);
                        else { if (colorOf(b[to]) === foe) push(from, to, { cap: true }); break; }
                        rr += dr; cc += dc;
                    }
                }
            }
        }
        return out;
    }

    function makeMove(s, m) {
        const b = s.b.slice();
        const piece = b[m.from];
        const me = colorOf(piece);
        const captured = m.ep ? b[m.to + (me === 'w' ? 8 : -8)] : b[m.to];
        b[m.from] = '';
        if (m.ep) b[m.to + (me === 'w' ? 8 : -8)] = '';
        b[m.to] = m.promo ? (me === 'w' ? m.promo.toUpperCase() : m.promo) : piece;
        if (m.castle === 'K') { b[m.to - 1] = b[m.to + 1]; b[m.to + 1] = ''; }
        if (m.castle === 'Q') { b[m.to + 1] = b[m.to - 2]; b[m.to - 2] = ''; }
        const c = Object.assign({}, s.c);
        if (piece === 'K') { c.K = false; c.Q = false; }
        if (piece === 'k') { c.k = false; c.q = false; }
        for (const sq of [m.from, m.to]) {
            if (sq === 63) c.K = false;
            if (sq === 56) c.Q = false;
            if (sq === 7) c.k = false;
            if (sq === 0) c.q = false;
        }
        const pawn = piece.toUpperCase() === 'P';
        return {
            b, t: other(s.t), c,
            ep: m.dbl ? (m.from + m.to) / 2 : -1,
            hm: pawn || captured ? 0 : s.hm + 1,
            fm: s.fm + (s.t === 'b' ? 1 : 0),
        };
    }

    function legalMoves(s) {
        const me = s.t;
        return pseudoMoves(s).filter((m) => {
            const n = makeMove(s, m);
            const k = findKing(n.b, me);
            return k < 0 || !attacked(n.b, k, other(me));
        });
    }

    // Запись хода в алгебраической нотации (SAN)
    function san(s, m, legal) {
        legal = legal || legalMoves(s);
        const p = s.b[m.from];
        const type = p.toUpperCase();
        let out;
        if (m.castle) out = m.castle === 'K' ? 'O-O' : 'O-O-O';
        else if (type === 'P') {
            out = (m.cap ? FILES[m.from & 7] + 'x' : '') + sqName(m.to) + (m.promo ? '=' + m.promo.toUpperCase() : '');
        } else {
            out = type;
            const rivals = legal.filter((x) => x !== m && s.b[x.from] === p && x.to === m.to);
            if (rivals.length) {
                const sameFile = rivals.some((x) => (x.from & 7) === (m.from & 7));
                const sameRank = rivals.some((x) => (x.from >> 3) === (m.from >> 3));
                if (!sameFile) out += FILES[m.from & 7];
                else if (!sameRank) out += 8 - (m.from >> 3);
                else out += sqName(m.from);
            }
            out += (m.cap ? 'x' : '') + sqName(m.to);
        }
        const n = makeMove(s, m);
        if (inCheck(n)) out += legalMoves(n).length ? '+' : '#';
        return out;
    }

    const moveStr = (m) => sqName(m.from) + sqName(m.to) + (m.promo || '');
    function parseMove(s, str, legal) {
        legal = legal || legalMoves(s);
        return legal.find((m) => moveStr(m) === str) || null;
    }

    function insufficient(b) {
        const rest = [];
        for (let i = 0; i < 64; i++) {
            const p = b[i];
            if (p && p.toUpperCase() !== 'K') rest.push({ t: p.toUpperCase(), sq: i });
        }
        if (!rest.length) return true;
        if (rest.some((x) => x.t === 'P' || x.t === 'R' || x.t === 'Q')) return false;
        if (rest.length === 1) return true; // конь или слон против голого короля
        if (rest.every((x) => x.t === 'B')) {
            const col = (sq) => ((sq >> 3) + (sq & 7)) & 1;
            return rest.every((x) => col(x.sq) === col(rest[0].sq)); // слоны одного цвета
        }
        return false;
    }

    const posKey = (s) => s.b.map((p) => p || '.').join('') + s.t + (s.c.K ? 'K' : '') + (s.c.Q ? 'Q' : '') + (s.c.k ? 'k' : '') + (s.c.q ? 'q' : '') + s.ep;

    // Воспроизводит партию: states[i] — позиция после i ходов
    function replay(moveStrs) {
        const states = [initialState()];
        const moves = [], sans = [];
        for (const str of moveStrs || []) {
            const s = states[states.length - 1];
            const legal = legalMoves(s);
            const m = parseMove(s, str, legal);
            if (!m) break;
            sans.push(san(s, m, legal));
            moves.push(m);
            states.push(makeMove(s, m));
        }
        return { states, moves, sans };
    }

    // Итог по позиции: null, если партия продолжается
    function outcome(states) {
        const s = states[states.length - 1];
        const legal = legalMoves(s);
        if (!legal.length) return inCheck(s) ? { winner: other(s.t), reason: 'checkmate' } : { winner: 'draw', reason: 'stalemate' };
        if (insufficient(s.b)) return { winner: 'draw', reason: 'material' };
        if (s.hm >= 100) return { winner: 'draw', reason: 'fifty' };
        const key = posKey(s);
        let n = 0;
        for (const x of states) if (posKey(x) === key) n++;
        if (n >= 3) return { winner: 'draw', reason: 'repetition' };
        return null;
    }

    function perft(s, depth) {
        if (depth === 0) return 1;
        let n = 0;
        for (const m of legalMoves(s)) n += depth === 1 ? 1 : perft(makeMove(s, m), depth - 1);
        return n;
    }

    const api = { FILES, sqName, nameSq, colorOf, other, fromFen, toFen, START_FEN, initialState, attacked, inCheck, findKing,
        legalMoves, makeMove, san, moveStr, parseMove, replay, outcome, insufficient, perft };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ChessEngine = api;
})(typeof window !== 'undefined' ? window : this);
