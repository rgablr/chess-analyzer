/* Chess logic: reading notation, grading moves, and explaining them. No DOM in here. */
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PNAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const SIDE = { w: 'White', b: 'Black' };
const other = c => (c === 'w' ? 'b' : 'w');

/* Badge symbols, drawn as shapes on a 24 by 24 grid so they sit exactly in the middle (fonts do not guarantee that). */
const ICON = (() => {
  /* dx, dy: measured correction that puts the middle of the shape on the middle of the circle */
  const wrap = (x, dx = 0, dy = 0) => `<svg viewBox="0 0 24 24" aria-hidden="true"><g transform="translate(${dx} ${dy})">${x}</g></svg>`;
  const ex = x => `<path d="M${x - 1.7} 5.500h3.400l-.500 8h-2.400z"/><circle cx="${x}" cy="16.800" r="1.700"/>`;
  const q = x => `<path d="M${x - 2.6} 9.300a2.600 2.600 0 1 1 4.070 2.150c-1 .700-1.470 1.150-1.470 2.250" fill="none" stroke="currentColor" stroke-width="2.400"/><circle cx="${x}" cy="16.900" r="1.600"/>`;
  return {
    brilliant: wrap(ex(9) + ex(15)), great: wrap(ex(12)), tricky: wrap(ex(7.600) + q(14.700), -.2), inaccuracy: wrap(q(9.300) + ex(16.400), .2),
    mistake: wrap(q(12)), blunder: wrap(q(7.700) + q(16.300)),
    best: wrap('<path d="M12 4.500l2.200 4.900 5.300.600-3.950 3.600 1.100 5.250L12 16.200l-4.650 2.650 1.100-5.250L4.500 10l5.300-.600z"/>', 0, .32),
    excellent: wrap('<path d="M5 11h2.800v7.500H5zM9 18.200V11l3.200-6c1.300 0 2.100 1 1.850 2.300L13.500 10h4c1.100 0 1.800.950 1.550 2l-1.250 5c-.250.900-1 1.500-1.900 1.500h-5c-.700 0-1.300-.100-1.900-.300z"/>', -.05, .25),
    good: wrap('<path d="M6 12.300l4 4 8-8.600" fill="none" stroke="currentColor" stroke-width="2.800"/>', 0, -.53),
    book: wrap('<path d="M11.300 7.700C9.700 6.500 7.500 6.100 5 6.200v10.300c2.500-.100 4.700.300 6.300 1.500zM12.700 7.700c1.600-1.200 3.800-1.600 6.300-1.500v10.300c-2.500-.100-4.700.300-6.300 1.500z"/>', 0, -.1),
    forced: wrap('<path d="M5 10.300h7V6.500l7 5.500-7 5.500v-3.800H5z"/>'),
    miss: wrap('<path d="M7 7l10 10M17 7L7 17" fill="none" stroke="currentColor" stroke-width="3"/>'),
  };
})();
const GRADES = {
  brilliant:  { name: 'Brilliant',  nag: 3 },
  great:      { name: 'Great',      nag: 1 },
  best:       { name: 'Best' },
  excellent:  { name: 'Excellent' },
  tricky:     { name: 'Tricky',     nag: 5 },
  good:       { name: 'Good' },
  book:       { name: 'Book' },
  forced:     { name: 'Forced' },
  inaccuracy: { name: 'Inaccuracy', nag: 6 },
  miss:       { name: 'Missed chance', nag: 2 },
  mistake:    { name: 'Mistake',    nag: 2 },
  blunder:    { name: 'Blunder',    nag: 4 },
};
const BAD = new Set(['inaccuracy', 'miss', 'mistake', 'blunder']);
const SERIOUS = new Set(['miss', 'mistake', 'blunder']);
const PRAISE = new Set(['great', 'brilliant']);

/* ---------- Reading notation ---------- */

const FIGURINE = { '♔': 'K', '♕': 'Q', '♖': 'R', '♗': 'B', '♘': 'N', '♙': '', '♚': 'K', '♛': 'Q', '♜': 'R', '♝': 'B', '♞': 'N', '♟': '' };

/* Splits pasted text into games: [{headers, tokens, result}] */
function readGames(text) {
  text = text.replace(/[\u200b\ufeff\ufe0e\ufe0f]/g, '').replace(/[‐‑–—−]/g, '-');
  const games = [];
  let g = null, ended = false;
  const fresh = () => { g = { headers: {}, tokens: [], result: '' }; games.push(g); ended = false; };
  fresh();
  let i = 0;
  while (i < text.length) {
    const c = text[i], rest = text.slice(i, i + 400);
    let m;
    if (/\s/.test(c)) { i++; continue; }
    if (c === '{') {
      const e = text.indexOf('}', i), end = e < 0 ? text.length : e + 1, k = /\[%clk\s+(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s*\]/.exec(text.slice(i, end)), last = g.tokens.at(-1);
      if (k && last) last.clk ??= +(k[1] || 0) * 3600 + +k[2] * 60 + +k[3]; // seconds the mover had left
      i = end; continue;
    }
    if (c === ';' || (c === '%' && (i === 0 || text[i - 1] === '\n'))) { const e = text.indexOf('\n', i); i = e < 0 ? text.length : e; continue; }
    if (c === '(') {
      let d = 0;
      for (; i < text.length; i++) {
        if (text[i] === '{') { const e = text.indexOf('}', i); if (e < 0) { i = text.length; break; } i = e; }
        else if (text[i] === '(') d++;
        else if (text[i] === ')' && --d === 0) { i++; break; }
      }
      continue;
    }
    if (c === '[' && (m = /^\[\s*(\w+)\s+"((?:[^"\\]|\\.)*)"\s*\]/.exec(rest))) {
      if (g.tokens.length || ended) fresh();
      g.headers[m[1]] = m[2].replace(/\\(.)/g, '$1'); i += m[0].length; continue;
    }
    if ((m = /^(1-0|0-1|1\/2-1\/2|½-½|\*)(?![-\w])/.exec(rest))) {
      g.result = m[1] === '½-½' ? '1/2-1/2' : m[1]; ended = true; i += m[0].length; continue;
    }
    if ((m = /^(\d+)\s*(\.+|…)\s*/.exec(rest)) && !/^\d+\.\d/.test(rest)) {
      if (m[1] === '1' && m[2] === '.' && g.tokens.length) fresh();
      i += m[0].length; continue;
    }
    if ((m = /^\d+(?=\s)/.exec(rest)) || (m = /^\$\d+/.exec(rest))) { i += m[0].length; continue; }
    m = /^[a-h]\S{0,5}[18]\([QRBN]\)|^[a-h][18]\([QRBN]\)|^[^\s{}();\[\]]+/.exec(rest);
    if (!m) { i++; continue; }
    i += m[0].length;
    const t = cleanToken(m[0]);
    if (!t) continue;
    if (ended && looksLikeMove(t)) fresh();
    if (looksLikeMove(t)) g.tokens.push({ raw: m[0], t });
    /* Near-misses such as "Nz5" are reported; ordinary words and clock times are skipped. */
    else if (g.tokens.length && /^[KQRBNa-h]/.test(t) && /\d/.test(t)) g.tokens.push({ raw: m[0], t });
  }
  return games.filter(x => x.tokens.length || x.headers.FEN);
}
function cleanToken(s) {
  s = s.replace(/[♔-♟]/g, ch => FIGURINE[ch]).replace(/^\.+/, '').replace(/[,.]+$/, '');
  s = s.replace(/e\.?p\.?$/i, '').replace(/[+#!?‼⁇⁉⁈†‡=]+$/g, '').replace(/:/g, 'x').replace(/=?\(?([QRBN])\)?$/, m => m.replace(/[()]/g, ''));
  if (/^[0Oo]-?[0Oo]-?[0Oo]$/.test(s)) return 'O-O-O';
  if (/^[0Oo]-?[0Oo]$/.test(s)) return 'O-O';
  return s.replace(/^([KQRBN]?[a-h][1-8])-([a-h][1-8])/, '$1$2');
}
const looksLikeMove = t => /^(O-O(-O)?|[KQRBNkqrn]?[a-h]?[1-8]?x?[a-h][1-8](=?[QRBNqrbn])?)$/.test(t);

function tryMove(ch, t) {
  const forms = [t];
  if (/^[kqrnb]/.test(t)) forms.push(t[0].toUpperCase() + t.slice(1));
  const lan = /^([a-h][1-8])x?([a-h][1-8])=?([qrbn])?$/i.exec(t);
  for (const f of forms) { try { return ch.move(f); } catch {} }
  if (lan) { try { return ch.move({ from: lan[1], to: lan[2], promotion: (lan[3] || 'q').toLowerCase() }); } catch {} }
  try { return ch.move(t, { strict: false }); } catch {}
  return null;
}

/* Plays the tokens out. Returns the legal moves plus a description of the first problem, if any. */
function playGame(g) {
  let ch;
  try { ch = g.headers.FEN ? new Chess(g.headers.FEN) : new Chess(); }
  catch { return { moves: [], startFen: '', error: 'The starting position (FEN) in this game is not valid.' }; }
  const startFen = ch.fen(), moves = [];
  let error = '';
  for (const tok of g.tokens) {
    const no = ch.moveNumber() + (ch.turn() === 'w' ? '.' : '...');
    const m = tryMove(ch, tok.t);
    if (!m) {
      const dest = /([a-h][1-8])(?!.*[a-h][1-8])/.exec(tok.t)?.[1];
      const alt = dest ? [...new Set(ch.moves({ verbose: true }).filter(x => x.to === dest).map(x => x.san))].slice(0, 4) : [];
      error = ch.isGameOver() ? `The game is already over before ${no} ${tok.raw}.`
        : `${no} ${tok.raw} is not a legal move here.` + (alt.length ? ` Legal moves to ${dest}: ${alt.join(', ')}.` : ' Check the moves just before it for a typo.');
      break;
    }
    moves.push({ san: m.san, lan: m.lan, color: m.color, piece: m.piece, captured: m.captured, promotion: m.promotion, from: m.from, to: m.to, before: m.before, after: m.after, ...(Number.isFinite(tok.clk) ? { clk: tok.clk } : {}) });
  }
  return { moves, startFen, error, headers: g.headers, result: g.result || g.headers.Result || '' };
}
const moveNo = m => { const n = m.before.split(' ')[5]; return n + (m.color === 'w' ? '.' : '...'); };
const label = m => moveNo(m) + ' ' + m.san;

/* How a decided game ended when the board does not show it. A loss without checkmate counts as a
   resignation unless the PGN says otherwise. Returns {loser, how: 'resign'|'time'|'left'} or null. */
function ending(game) {
  const loser = { '1-0': 'b', '0-1': 'w' }[game.result];
  if (!loser || game.cut || !game.moves.length || finalEval(game.moves.at(-1).after)) return null;
  const t = game.headers?.Termination || '';
  return { loser, how: /\btime\b/i.test(t) ? 'time' : /abandon/i.test(t) ? 'left' : 'resign' };
}
const endText = e => (e ? `${SIDE[e.loser]} ${{ resign: 'resigned', time: 'ran out of time', left: 'left the game' }[e.how]}.` : '');

/* ---------- Clocks ---------- */
const clksOf = moves => (moves.some(m => m.clk != null) ? moves.map(m => m.clk ?? null) : undefined);
/* What `color`'s clock showed after `ply` moves: {left, low} in seconds, or null when the game has no usable clock.
   Daily games ("1/86400") count days per move, so they have none. */
function clockAt(game, ply, color) {
  const tc = game?.headers?.TimeControl || '';
  if (!game?.moves?.some(m => m.clk != null) || tc.includes('/')) return null;
  const base = /^\d+(\+\d+)?$/.test(tc) ? parseInt(tc, 10) : null;
  let left = base;
  for (let i = Math.min(ply, game.moves.length) - 1; i >= 0; i--) if (game.moves[i].color === color && game.moves[i].clk != null) { left = game.moves[i].clk; break; }
  const e = ply >= game.moves.length ? ending(game) : null; if (e?.how === 'time' && e.loser === color) left = 0;
  return left == null ? null : { left, low: left < Math.max(10, (base || 0) * .1) };
}
function clockText(s) {
  const two = n => String(n).padStart(2, '0'), H = Math.floor(s / 3600), M = Math.floor(s / 60) % 60;
  if (s > 0 && s < 20) return `0:${(Math.floor(s * 10) / 10).toFixed(1).padStart(4, '0')}`; // tenths matter here
  return (H ? `${H}:${two(M)}` : M) + ':' + two(Math.floor(s % 60));
}
const clkTag = s => `[%clk ${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(+(s % 60).toFixed(1)).replace(/^(\d)(\.|$)/, '0$1$2')}]`;

/* ---------- Scores ---------- */
/* A line is {cp|mate, pv:[lan]} from the side to move. */
const lineCp = l => (l.mate != null ? (l.mate > 0 ? 1000 : -1000) : Math.max(-1000, Math.min(1000, l.cp)));
const winPct = l => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * lineCp(l))) - 1);
function showScore(l, turn) {
  const s = turn === 'w' ? 1 : -1;
  if (l.mate != null) return l.mate === 0 ? '#' : (l.mate * s > 0 ? '' : '-') + 'M' + Math.abs(l.mate);
  const v = l.cp * s / 100;
  return (v > 0 ? '+' : v < 0 ? '-' : '') + Math.abs(v).toFixed(Math.abs(v) >= 10 ? 0 : 1);
}
function finalEval(fen) {
  const ch = new Chess(fen);
  if (ch.isCheckmate()) return { depth: 0, lines: [{ mate: 0, pv: [] }] };
  if (ch.isStalemate() || ch.isInsufficientMaterial()) return { depth: 0, lines: [{ cp: 0, pv: [] }] };
  return null;
}
const moveAccuracy = loss => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669 + (loss > 0 ? 1 : 0)));

/* ---------- Board tactics helpers ---------- */
const pieces = (ch, color) => ch.board().flat().filter(p => p && (!color || p.color === color));
const lanMove = lan => ({ from: lan.slice(0, 2), to: lan.slice(2, 4), promotion: lan[4] });

/* Net material `by` gains if it starts capturing on `sq` (simple exchange count). */
function exchange(ch, sq, by) {
  const t = ch.get(sq); if (!t) return 0;
  const vals = c => ch.attackers(sq, c).map(s => ch.get(s).type).map(x => (x === 'k' ? 100 : VAL[x])).sort((a, b) => a - b);
  const A = vals(by), D = vals(other(by));
  if (!A.length || (A[0] === 100 && D.length)) return 0;
  const rec = (onSq, at, df) => {
    if (!at.length || (at[0] === 100 && df.length)) return 0;
    return Math.max(0, onSq - rec(at[0], df, at.slice(1)));
  };
  return VAL[t.type] - rec(A[0], D, A.slice(1));
}
/* Pieces of `color` that the other side can win right now. */
function hanging(ch, color) {
  return pieces(ch, color).filter(p => p.type !== 'k' && exchange(ch, p.square, other(color)) >= (p.type === 'p' ? 1 : 2))
    .sort((a, b) => VAL[b.type] - VAL[a.type]);
}
/* What a move by the piece now on `sq` attacks that really matters. */
function threatsFrom(ch, sq) {
  const me = ch.get(sq); if (!me) return [];
  return pieces(ch, other(me.color)).filter(p => ch.attackers(p.square, me.color).includes(sq)
    && (p.type === 'k' || VAL[p.type] > VAL[me.type] || (p.type !== 'p' && !ch.attackers(p.square, p.color).length)));
}
/* Follows a line and reports the material change for `me` once captures settle. */
function material(fen, lans, me, max = 9) {
  const ch = new Chess(fen), log = [];
  for (const l of lans.slice(0, max + 1)) { try { log.push(ch.move(lanMove(l))); } catch { break; } }
  const over = ch.isGameOver();
  let end = 0;
  for (let k = Math.min(max, log.length); k > 0; k--) {
    const next = log[k], loud = m => m && (m.captured || m.promotion);
    if (next ? !loud(next) : (over || !loud(log[k - 1]))) { end = k; break; }
  }
  const won = [], lost = []; let net = 0;
  for (const m of log.slice(0, end)) {
    const s = m.color === me ? 1 : -1;
    if (m.captured) { net += s * VAL[m.captured]; (s > 0 ? won : lost).push(m.captured); }
    if (m.promotion) net += s * (VAL[m.promotion] - 1);
  }
  const promo = log.slice(0, end).find(m => m.promotion);
  for (const same of [t => [t], t => (t === 'n' ? ['b'] : t === 'b' ? ['n'] : [])])
    for (let i = won.length - 1; i >= 0; i--) { const j = lost.findIndex(x => same(won[i]).includes(x)); if (j >= 0) { won.splice(i, 1); lost.splice(j, 1); } }
  return { net, won, lost, promo, sans: log.map(m => m.san) };
}
function listPieces(a) {
  const n = {}; for (const t of a) n[t] = (n[t] || 0) + 1;
  const words = ['q', 'r', 'b', 'n', 'p'].filter(t => n[t]).map(t => (n[t] === 1 ? 'a ' : ['', '', 'two ', 'three ', 'four '][n[t]] || n[t] + ' ') + PNAME[t] + (n[t] > 1 ? 's' : ''));
  return words.length > 1 ? words.slice(0, -1).join(', ') + ' and ' + words.at(-1) : words[0] || '';
}
/* "a knight for a pawn", from the point of view of whoever gains. */
function gainText(won, lost) {
  if (won.length === 1 && won[0] === 'r' && lost.length === 1 && 'bn'.includes(lost[0])) return `the exchange (a rook for a ${PNAME[lost[0]]})`;
  return listPieces(won) + (lost.length ? ' for ' + listPieces(lost) : '');
}
/* Two reasons become two short sentences. */
const sayWhy = a => cap(a[0]) + '.' + (a[1] ? ' It also ' + a[1].replace(/^it /, '') + '.' : '');
const joinAnd = a => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' + a.at(-1) : a[0] || '');

/* Turns a list of LAN moves into numbered notation. */
function lineSan(fen, lans, max = 8) {
  const ch = new Chess(fen), out = [];
  for (const l of lans.slice(0, max)) {
    const w = ch.turn() === 'w', n = ch.moveNumber();
    let m; try { m = ch.move(lanMove(l)); } catch { break; }
    out.push((w ? n + '. ' : out.length ? '' : n + '... ') + m.san);
  }
  return out.join(' ');
}

/* ---------- Quieter features of a position ---------- */
const DIRS = { b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]] }; DIRS.q = [...DIRS.b, ...DIRS.r];
const sqAt = (f, r) => (f >= 0 && f < 8 && r >= 1 && r <= 8 ? 'abcdefgh'[f] + r : null);
/* Squares a long-range piece can go to, not counting its own side's pieces. */
function reach(ch, p) {
  let n = 0; const f = p.square.charCodeAt(0) - 97, r = +p.square[1];
  for (const [a, b] of DIRS[p.type]) for (let k = 1; ; k++) { const s = sqAt(f + a * k, r + b * k), x = s && ch.get(s); if (!s || x?.color === p.color) break; n++; if (x) break; }
  return n;
}
/* An enemy piece on `sq`'s line that cannot move without exposing something bigger behind it. */
function pinFrom(ch, sq) {
  const p = ch.get(sq); if (!p || !DIRS[p.type]) return null;
  const f = sq.charCodeAt(0) - 97, r = +sq[1];
  for (const [a, b] of DIRS[p.type]) {
    let first = null;
    for (let k = 1; ; k++) {
      const s = sqAt(f + a * k, r + b * k); if (!s) break; const x = ch.get(s); if (!x) continue;
      if (x.color === p.color) break;
      if (!first) { if (x.type === 'k' || x.type === 'p') break; first = { type: x.type, square: s }; continue; }
      if (x.type === 'k' || (x.type === 'q' && first.type !== 'q' && p.type !== 'q')) return { ...first, to: x.type };
      break;
    }
  }
  return null;
}
const pawnsOn = (ch, c, file) => pieces(ch, c).filter(p => p.type === 'p' && p.square[0] === file).length;
/* Good things a move does that are visible on the board, strongest first. */
function merits(b, a, m) {
  const me = m.color, out = [], long = pieces(b, me).filter(p => DIRS[p.type] && p.square !== m.from);
  const pin = pinFrom(a, m.to); if (pin && exchange(a, m.to, other(me)) <= 0) out.push(`it pins the ${PNAME[pin.type]} on ${pin.square} to the ${PNAME[pin.to]}`);
  if (b.inCheck()) out.push(m.captured ? 'it removes the piece giving check' : m.piece === 'k' ? 'it steps out of check' : 'it blocks the check');
  if (m.piece === 'r') {
    if (m.to[1] === (me === 'w' ? '7' : '2')) out.push('it brings the rook to the seventh rank, behind the enemy pawns');
    else if (!pawnsOn(a, me, m.to[0]) && pawnsOn(a, other(me), m.to[0]) && m.from[0] !== m.to[0]) out.push(`it puts the rook on the half-open ${m.to[0]}-file, bearing down on the pawn there`);
  }
  const freed = long.map(p => ({ p, d: reach(a, p) - reach(b, p) })).filter(x => x.d >= 3).sort((x, y) => y.d - x.d)[0];
  if (freed) out.push(`it opens a line for the ${PNAME[freed.p.type]} on ${freed.p.square}`);
  if (m.piece === 'p') {
    const f = m.to.charCodeAt(0) - 97, r = +m.to[1] + (me === 'w' ? 1 : -1);
    const held = [sqAt(f - 1, r), sqAt(f + 1, r)].filter(s => s && 'de'.includes(s[0]) && '45'.includes(s[1]) && a.get(s)?.color === me && a.get(s).type === 'p')[0];
    if (held) out.push(`it backs up the pawn on ${held}`);
  }
  if (DIRS[m.piece]) { const d = reach(a, { ...a.get(m.to), square: m.to }) - reach(b, { ...b.get(m.from), square: m.from }); if (d >= 3) out.push(`it gives the ${PNAME[m.piece]} more squares to work with`); }
  if (m.piece === 'n' && 'cdef'.includes(m.to[0]) && '3456'.includes(m.to[1]) && !('cdef'.includes(m.from[0]) && '3456'.includes(m.from[1]))) out.push('it brings the knight toward the center');
  return out;
}
/* Drawbacks that are visible on the board. */
function drawbacks(b, a, m) {
  const me = m.color, out = [], f = m.to[0];
  const shut = pieces(b, me).filter(p => DIRS[p.type] && p.square !== m.from).map(p => ({ p, d: reach(b, p) - reach(a, p) })).filter(x => x.d >= 3).sort((x, y) => y.d - x.d)[0];
  if (shut) out.push(`it gets in the way of the ${PNAME[shut.p.type]} on ${shut.p.square}`);
  if (m.piece === 'p' && m.captured && pawnsOn(a, me, f) > 1 && pawnsOn(b, me, f) < pawnsOn(a, me, f)) out.push(`it leaves doubled pawns on the ${f}-file`);
  if (m.piece === 'n' && 'ah'.includes(f)) out.push('it puts the knight on the edge, where it controls few squares');
  if (DIRS[m.piece] && !m.captured) { const d = reach(b, { ...b.get(m.from), square: m.from }) - reach(a, { ...a.get(m.to), square: m.to }); if (d >= 4) out.push(`it leaves the ${PNAME[m.piece]} with fewer squares`); }
  const loose = pieces(a, me).find(p => p.type !== 'k' && p.type !== 'p' && p.square !== m.to && !a.attackers(p.square, me).length && b.attackers(p.square, me).includes(m.from));
  if (loose) out.push(`it leaves the ${PNAME[loose.type]} on ${loose.square} without a defender`);
  return out;
}

/* ---------- Why a move is good ---------- */
/* `prev` is the move just played, so a recapture is not described as winning material. */
function reasons(fen, line, prev) {
  const lan = line.pv[0], out = [];
  const b = new Chess(fen), a = new Chess(fen);
  const m = a.move(lanMove(lan)), me = m.color, them = other(me);
  if (a.isCheckmate()) return ['it is checkmate'];
  if (line.mate > 0) return [`it forces checkmate in ${line.mate}`];
  const mat = material(fen, line.pv, me, 5);
  const back = prev?.captured && m.captured && prev.to === m.to;
  if (m.promotion) out.push(`it promotes to a ${PNAME[m.promotion]}`);
  else if (back) out.push(`it takes back on ${m.to}`);
  else if (mat.net - (prev?.captured ? VAL[prev.captured] : 0) >= 1 && mat.won.length) out.push(`it wins ${gainText(mat.won, mat.lost)}`);
  else if (mat.promo?.color === me) out.push('it clears the way for a pawn to promote');
  const safe = exchange(a, m.to, them) <= 0;
  const th = safe ? threatsFrom(a, m.to) : [];
  if (th.length >= 2) out.push(`it attacks the ${joinAnd(th.map(p => PNAME[p.type]))} at the same time`);
  else if (a.inCheck()) out.push('it gives check and keeps the initiative');
  else if (th.length === 1) out.push(`it attacks the ${PNAME[th[0].type]} on ${th[0].square}`);
  const wasH = hanging(b, me), nowH = hanging(a, me);
  if (wasH.some(p => p.square === m.from) && safe && !m.captured) out.push(`it moves the ${PNAME[m.piece]} out of danger`);
  else { const s = wasH.find(p => p.square !== m.from && !nowH.some(q => q.square === p.square)); if (s) out.push(`it protects the ${PNAME[s.type]} on ${s.square}`); }
  if (m.isKingsideCastle() || m.isQueensideCastle()) out.push('it gets the king to safety and brings a rook into play');
  const move = b.moveNumber(), home = me === 'w' ? '1' : '8';
  if (move <= 15 && 'nb'.includes(m.piece) && m.from[1] === home) out.push(`it develops the ${PNAME[m.piece]}`);
  if (m.captured && !out.length) out.push(mat.net === 0 ? `it trades off the ${PNAME[m.captured]}` : `it takes the ${PNAME[m.captured]}`);
  if (m.piece === 'p') {
    if (move <= 12 && 'de'.includes(m.to[0]) && '45'.includes(m.to[1])) out.push('it claims space in the center');
    else if (isPassed(a, m.to, me)) out.push('it pushes a passed pawn');
  }
  if (m.piece === 'r') {
    const col = pieces(a).filter(p => p.type === 'p' && p.square[0] === m.to[0]);
    if (!col.length && m.from[0] !== m.to[0]) out.push(`it puts the rook on the open ${m.to[0]}-file`);
  }
  if (m.piece === 'k' && phaseOf(fen, 99) === 'endgame' && !b.inCheck()) out.push('it activates the king, which matters in an endgame');
  const developed = out.some(x => x.startsWith('it develops'));
  if (out.length < 2) for (const x of merits(b, a, m)) if (!(developed && /toward the center|more squares/.test(x)) && !(back && x.includes('giving check')) && !(x.startsWith('it pins') && th.length)) out.push(x);
  /* Still nothing to say: name the follow-up the engine has in mind. */
  if (!out.length && line.pv[2]) { const next = material(fen, line.pv.slice(0, 3), me).sans[2]; if (next) {
      /* "Prepares" only when the follow-up was not already possible. */
      let could = true; try { new Chess(b.fen()).move(lanMove(line.pv[2])); } catch { could = false; }
      out.push(could ? `it improves the position, with ${next} likely next` : `it prepares ${next}`);
    } }
  return out.slice(0, 2);
}
function isPassed(ch, sq, c) {
  const f = sq.charCodeAt(0), r = +sq[1];
  return !pieces(ch, other(c)).some(p => p.type === 'p' && Math.abs(p.square.charCodeAt(0) - f) <= 1 && (c === 'w' ? +p.square[1] > r : +p.square[1] < r));
}
function phaseOf(fen, ply) {
  const heavy = [...fen.split(' ')[0]].reduce((s, c) => s + (/[nbrq]/i.test(c) ? VAL[c.toLowerCase()] : 0), 0);
  return heavy <= 26 ? 'endgame' : ply < 20 ? 'opening' : 'middlegame';
}

/* ---------- Grading ---------- */
/* The piece a move gives up, or null: one put where it can be taken, or one left under attack that could have been saved. */
function sacrificed(m) {
  const a = new Chess(m.after), b = new Chess(m.before), me = m.color, them = other(me), got = m.captured ? VAL[m.captured] : 0;
  const legal = new Set(a.moves({ verbose: true }).filter(x => x.captured).map(x => x.to));
  const before = new Set(hanging(b, me).map(p => p.square));
  const given = hanging(a, me).filter(p => p.type !== 'p' && !(m.promotion && p.square === m.to) /* only a pawn's worth */ && legal.has(p.square) && exchange(a, p.square, them) - got >= 2);
  const saved = p => b.moves({ verbose: true }).some(x => { const c = new Chess(x.after), at = x.from === p.square ? x.to : p.square; return !hanging(c, me).some(q => q.square === at); });
  const put = given.find(p => p.square === m.to); if (put) return put;
  if (b.inCheck()) return null; // answering a check, not offering anything
  const opened = given.find(p => !before.has(p.square)); if (opened) return opened;
  const left = given.find(saved); return left ? { ...left, left: true } : null;
}
/* Leaving a piece under attack is easy to do without noticing, so it also has to be the best move, with the others clearly worse. */
const isSacrifice = (m, isBest, gap) => { const p = sacrificed(m); return !!p && (!p.left || (isBest && gap >= 5)); };
/* Great: the one good move, by a clear margin, and not one that plays itself. The margin of 12 was picked on real rated
   games: down to 12 the extra moves still changed who was better, below that they were mostly wins getting bigger. */
const GREAT_GAP = 12;
function isGreat(m, last, legal, wBest, wNext) {
  if (wBest < 40 || wBest - wNext < GREAT_GAP || (legal <= 3 && m.piece === 'k') /* a king with hardly anywhere to go */ || m.san.endsWith('#')) return false;
  if (m.captured && last?.captured && last.to === m.to) return false; // taking back
  return !(m.captured && exchange(new Chess(m.before), m.to, m.color) >= 2); // taking something that was simply free
}
/* Not the engine's choice, but sound, and the opponent has exactly one good answer to find. */
function isTricky(m, loss, after) {
  const [a, b] = after.lines;
  if (loss >= 5 || !a?.pv.length || !b) return false;
  if (m.captured && a.pv[0].slice(2, 4) === m.to) return false; // an obvious recapture is no trap
  return winPct(a) - winPct(b) >= 15 && winPct(b) <= 45;
}
/* evals[i] is the engine's view of the position before move i; evals[n] is the final position. */
function gradeGame(moves, evals, book) {
  const out = []; let inBook = true;
  moves.forEach((m, i) => {
    const ev = evals[i], L = ev.lines, best = L[0], after = evals[i + 1].lines[0];
    const isBest = m.lan === best.pv[0], wBest = winPct(best);
    const wAfter = isBest ? Math.max(wBest, 100 - winPct(after)) : 100 - winPct(after);
    const loss = isBest ? 0 : Math.max(0, wBest - wAfter);
    const name = book[bookKey(m.after)];
    inBook = inBook && name !== undefined;
    const prev = out[i - 1], legal = new Chess(m.before).moves().length;
    let g;
    if (inBook && loss < 10) g = 'book';
    else if (legal === 1) g = 'forced';
    else if (loss >= 10 && prev && SERIOUS.has(prev.grade) && wBest >= 65 && wAfter >= 40) g = 'miss';
    else if (loss >= 20) g = 'blunder';
    else if (loss >= 10) g = 'mistake';
    else if (loss >= 5) g = 'inaccuracy';
    else if (loss < 2 && wAfter >= 50 && L[1] && winPct(L[1]) < 90 && isSacrifice(m, isBest, wBest - winPct(L[1]))) g = 'brilliant';
    else if (isBest && L[1] && isGreat(m, moves[i - 1], legal, wBest, winPct(L[1]))) g = 'great';
    else if (isBest) g = 'best';
    else if (isTricky(m, loss, evals[i + 1])) g = 'tricky';
    else if (loss < 2) g = 'excellent';
    else g = 'good';
    out.push({ grade: g, loss, isBest, acc: moveAccuracy(loss), wBest, wAfter, phase: phaseOf(m.before, i) });
  });
  return out;
}
const bookKey = fen => fen.split(' ').slice(0, 3).join(' ');
function openingName(moves, book) {
  let n = null;
  for (const m of moves) { const b = book[bookKey(m.after)]; if (b === undefined) break; if (b) n = b; }
  return n;
}

function standing(w) { /* w = win % for the mover */
  return w >= 90 ? 'winning' : w >= 70 ? 'clearly better' : w >= 57 ? 'slightly better' : w > 43 ? 'about equal' : w > 30 ? 'slightly worse' : w > 10 ? 'clearly worse' : 'losing';
}

/* What was given up, and what the engine saw happening when it is taken. Says only what those lines show. */
function praiseSacrifice(m, replies, r, you) {
  const me = m.color, mine = you === me, p = sacrificed(m), Them = SIDE[other(me)], what = PNAME[p.type], own = mine ? 'you' : SIDE[me];
  const open = `${mine ? 'You' : SIDE[me]} ${p.square === m.to ? `offer${mine ? '' : 's'} the ${what}` : `leave${mine ? '' : 's'} the ${what} on ${p.square} to be taken`}, and it works.`;
  const take = replies.find(l => l.pv[0]?.slice(2, 4) === p.square);
  const still = `${mine ? 'you are' : SIDE[me] + ' is'} ${standing(r.wAfter)}`;
  if (!take) return `${open} ${replies.length > 1 ? `None of ${Them}'s best replies take it` : `${Them}'s best reply does not take it`}, and ${still}.`;
  const line = material(m.after, take.pv, me), first = line.sans[0], after = 100 - winPct(take);
  if (take.mate != null && take.mate < 0) return `${open} If ${Them} takes with ${first}, ${own} can force checkmate in ${-take.mate}.`;
  const gain = line.net > 0 && line.won.length ? `, and ${own} come${mine ? '' : 's'} out ahead with ${gainText(line.won, line.lost)}` : '';
  return `${open} If ${Them} takes with ${first}, ${line.sans[1] ? `${line.sans[1]} follows${gain}` : 'the attack goes on'}. ${mine ? 'You are' : SIDE[me] + ' is'} then ${standing(after)}.`;
}

/* Builds the coach's comment for move i. */
function explain(moves, evals, review, i, you) {
  const m = moves[i], r = review[i], me = m.color, them = other(me), Me = SIDE[me], Them = SIDE[them];
  const best = evals[i].lines[0], next = evals[i + 1].lines[0], prev = review[i - 1];
  const bestSan = best.pv.length ? material(m.before, best.pv.slice(0, 1), me).sans[0] : '';
  const text = []; let tip = '', tag = '';
  const before = moves[i - 1];
  const bestWhy = best.pv.length && !r.isBest ? reasons(m.before, best, before) : [];
  const res = { text, bestSan, bestWhy, bestLine: lineSan(m.before, best.pv), replyLine: next.pv.length ? lineSan(m.after, next.pv) : '' };
  const mateBefore = best.mate > 0, mateNow = next.mate != null && next.mate <= 0;

  if (!BAD.has(r.grade)) {
    const why = r.isBest ? reasons(m.before, best, before) : reasons(m.before, { pv: [m.lan, ...next.pv], cp: 0 }, before);
    const because = why.length ? sayWhy(why) : '';
    if (new Chess(m.after).isCheckmate()) text.push('Checkmate. Nothing beats that.');
    else if (r.grade === 'book') text.push('A known opening move.' + (because ? ' ' + because : ''));
    else if (r.grade === 'forced') text.push('The only legal move.');
    else {
      if (r.grade === 'brilliant') text.push(praiseSacrifice(m, evals[i + 1].lines, r, you));
      if (r.grade === 'great') {
        const alt = evals[i].lines[1], san = material(m.before, alt.pv.slice(0, 1), me).sans[0], pct = x => Math.round(x) + '%';
        text.push(`${you === me ? 'You found the' : 'The'} ${winPct(alt) < 50 ? 'one move that works' : 'strongest move by a wide margin'}. The next best, ${san}, would have left ${you === me ? 'you' : Me} with a ${pct(winPct(alt))} winning chance instead of ${pct(r.wBest)}.`);
      }
      if (prev && SERIOUS.has(prev.grade) && r.isBest) text.push(`This makes the most of ${label(moves[i - 1])}.`);
      if (r.grade === 'tricky') text.push(`A trap: ${Them} has only one good answer, ${material(m.after, next.pv.slice(0, 1), me).sans[0]}. Anything else gives ${Me} the better game.`);
      if (because) text.push(because);
      if (r.grade === 'good') { const flaw = drawbacks(new Chess(m.before), new Chess(m.after), m)[0]; text.push(flaw ? `The small drawback: ${flaw}.` : 'There was a slightly stronger move.'); }
      if (!text.length) text.push(r.isBest ? 'The strongest move here.' : 'As good as the strongest move, for practical purposes.');
    }
    if (mateBefore && !mateNow) { text.push(`It does miss a forced mate in ${best.mate}, starting with ${bestSan}.`); tag = 'mateMissed'; }
    return Object.assign(res, { tip, tag });
  }

  const played = material(m.before, [m.lan, ...next.pv], me, 7), ideal = material(m.before, best.pv, me, 7);
  const reply = played.sans[1], a = new Chess(m.after), b = new Chess(m.before);
  if (next.mate > 0) {
    text.push(next.mate === 1 ? `This allows checkmate on the next move: ${reply}.` : `This allows a forced checkmate in ${next.mate}, starting with ${reply}.`);
    tip = 'Before you commit, look at every check your opponent will have. Checks are the quickest way a game ends.'; tag = 'mateAllowed';
  } else if (mateBefore && !mateNow) {
    text.push(`There was a forced checkmate in ${best.mate}, starting with ${bestSan}.`);
    tip = 'When the enemy king is exposed, work through every check first, even the ones that look wild.'; tag = 'mateMissed';
  } else if (played.net <= -1 && played.net < ideal.net && played.lost.length) {
    const rm = next.pv[0] && lanMove(next.pv[0]), target = rm && a.get(rm.to);
    const win = gainText(played.lost, played.won);
    if (target && target.color === me) {
      const atk = b.get(rm.to)?.color === me && b.attackers(rm.to, them).includes(rm.from), def = a.attackers(rm.to, me).length;
      text.push(`${Them} can answer with ${reply}, winning ${win}.`);
      if (rm.to === m.to) text.push(`The ${PNAME[target.type]} is not safe on ${m.to}.`);
      else if (atk && b.attackers(rm.to, me).includes(m.from) && !a.attackers(rm.to, me).includes(m.to)) text.push(`The ${PNAME[m.piece]} was guarding ${rm.to}, and moving it left the ${PNAME[target.type]} there short of protection.`);
      else if (atk) text.push(`The ${PNAME[target.type]} on ${rm.to} was already under attack, and this move does not deal with it.`);
      else if (!def) text.push(`The ${PNAME[target.type]} on ${rm.to} has no defender.`);
      tip = 'After choosing a move, ask what your opponent can capture. Check every piece, not just the one you moved.'; tag = 'hang';
    } else {
      const c = new Chess(m.after); try { c.move(rm); } catch {}
      const th = rm ? threatsFrom(c, rm.to) : [];
      text.push(`${Them} has ${reply}` + (th.length >= 2 ? `, hitting the ${joinAnd(th.map(p => PNAME[p.type]))} at once` : '') + `. It ends up winning ${win}.`);
      tip = 'Look one step past captures: which enemy moves would attack two things, or trap a piece?'; tag = 'tactic';
    }
  } else if (ideal.net >= 1 && ideal.net > played.net && ideal.won.length) {
    text.push(`This passes up ${bestSan}, which wins ${gainText(ideal.won, ideal.lost)}.`);
    tip = 'On every turn, scan for checks, captures and threats before settling on a quiet move.'; tag = 'missed';
  } else {
    const castled = f => f.split(' ')[2], K = me === 'w' ? /[KQ]/ : /[kq]/;
    if (m.piece === 'k' && K.test(castled(m.before)) && !/^O-O/.test(m.san)) {
      text.push('Moving the king gives up the right to castle and leaves it in the center.'); tip = 'Castle early. An uncastled king is a target for the rest of the game.'; tag = 'king';
    } else if (/^O-O/.test(bestSan)) {
      text.push('The king is still in the center, and this was the moment to castle.'); tip = 'If you can castle and nothing urgent is happening, it is usually right.'; tag = 'king';
    } else if (r.phase === 'opening' && m.piece === 'q' && +m.before.split(' ')[5] <= 8) {
      text.push('The queen comes out early, where it can be chased around while the other side develops.'); tip = 'Bring out knights and bishops before the queen.'; tag = 'opening';
    } else if (r.phase === 'opening' && 'nb'.includes(m.piece) && moves.slice(0, i).some(x => x.color === me && x.to === m.from)) {
      text.push(`This moves the same ${PNAME[m.piece]} again while other pieces wait at home.`); tip = 'In the opening, try to move each piece once before moving any piece twice.'; tag = 'opening';
    } else if (m.piece === 'p' && r.phase !== 'endgame' && shieldPawn(b, m)) {
      text.push('This loosens the pawns in front of the king and gives attackers a way in.'); tip = 'Pawns in front of your king cannot move back. Push them only when you must.'; tag = 'king';
    } else {
      /* Say what the reply does, and what is visibly wrong with the move itself. */
      const why = reply ? reasons(m.after, next, m) : [], flaw = drawbacks(b, a, m)[0];
      text.push(!reply ? 'Nothing is lost right away, but it lets the advantage slip.' : `No piece is lost right away, but ${Them} has a strong answer in ${reply}` + (why.length ? `. ${sayWhy(why)}` : '.'));
      if (flaw) text.push(`${m.san} has its own problem: ${flaw}.`);
      tip = r.phase === 'endgame' ? 'In endgames, activate your king and count pawn races before moving.' : 'When no tactic is available, improve your least active piece.'; tag = r.phase === 'endgame' ? 'endgame' : r.phase === 'opening' ? 'opening' : 'plan';
    }
  }
  const s0 = standing(r.wBest), s1 = standing(r.wAfter);
  if (s0 === s1 && s0 === 'losing' || (r.grade === 'inaccuracy' && r.wBest <= 15)) text.push(`${Me} was already losing, so this changes little and the grade is mild.`);
  else if (s0 !== s1) text.push(`${Me} goes from ${s0} to ${s1}.`);
  return Object.assign(res, { tip, tag });
}
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
function shieldPawn(b, m) {
  const k = pieces(b, m.color).find(p => p.type === 'k').square, home = m.color === 'w' ? '1' : '8';
  return k[1] === home && !'de'.includes(k[0]) && Math.abs(k.charCodeAt(0) - m.from.charCodeAt(0)) <= 1 && m.from[1] === (home === '1' ? '2' : '7');
}

/* ---------- Report ---------- */
function gameAccuracy(evals, review, moves) {
  const w = evals.map((e, i) => { const p = winPct(e.lines[0]); const t = i < moves.length ? moves[i].color : other(moves[i - 1].color); return t === 'w' ? p : 100 - p; });
  const n = moves.length, size = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const sd = a => { const u = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - u) ** 2, 0) / a.length); };
  const weight = moves.map((_, i) => { const s = Math.max(0, Math.min(i + 2 - size, w.length - size)); return Math.max(0.5, Math.min(12, sd(w.slice(s, s + size)))); });
  const calc = f => {
    const ix = moves.map((_, i) => i).filter(f); if (!ix.length) return null;
    const W = ix.reduce((s, i) => s + weight[i], 0);
    const mean = ix.reduce((s, i) => s + review[i].acc * weight[i], 0) / W;
    const harm = ix.length / ix.reduce((s, i) => s + 1 / Math.max(1, review[i].acc), 0);
    return (mean + harm) / 2;
  };
  const side = c => ({ all: calc(i => moves[i].color === c), phases: Object.fromEntries(['opening', 'middlegame', 'endgame'].map(p => [p, calc(i => moves[i].color === c && review[i].phase === p)])) });
  return { w: side('w'), b: side('b') };
}
function letter(a) {
  if (a == null) return '-';
  for (const [min, l] of [[95, 'A+'], [90, 'A'], [85, 'A-'], [80, 'B+'], [75, 'B'], [70, 'B-'], [65, 'C+'], [60, 'C'], [55, 'C-'], [45, 'D']]) if (a >= min) return l;
  return 'F';
}
const LESSONS = {
  hang: ['Protect your pieces', 'Before each move, check every piece you own: is it attacked, and is it defended?'],
  tactic: ['Watch for two-step tactics', 'Look for enemy moves that attack two things at once. Forks and pins decide most club games.'],
  missed: ['Take what is offered', 'You left material on the board. Run through checks, captures and threats on every turn.'],
  mateAllowed: ['Guard your king', 'You allowed a forced mate. List your opponent\'s checks before you commit to a move.'],
  mateMissed: ['Finish the game', 'You had a forced mate. When the enemy king is open, calculate checks first.'],
  king: ['King safety', 'Castle early, and leave the pawns in front of your king alone.'],
  opening: ['Opening habits', 'Develop each piece once, fight for the center, castle, then attack.'],
  endgame: ['Endgame technique', 'Bring the king forward, push passed pawns, and put rooks behind them.'],
  plan: ['Finding a plan', 'When nothing is forced, find your worst-placed piece and give it a better square.'],
};
function lessons(moves, review, notes, color) {
  const by = {};
  moves.forEach((m, i) => { const t = notes[i].tag; if (t && (!color || m.color === color) && (BAD.has(review[i].grade) || t === 'mateMissed')) { (by[t] ||= { tag: t, plies: [], cost: 0 }); by[t].plies.push(i); by[t].cost += review[i].loss; } });
  return Object.values(by).sort((a, b) => b.cost - a.cost).slice(0, 3);
}

/* ---------- Trends over many games ---------- */
/* The part of an analysis that trends need, kept with each saved game: per side, tag -> [[ply, cost]]. */
function summarize(moves, review, notes, acc) {
  const side = c => {
    const tags = {};
    moves.forEach((m, i) => { const t = notes[i].tag; if (m.color === c && t && (BAD.has(review[i].grade) || t === 'mateMissed')) (tags[t] ||= []).push([i, Math.round(review[i].loss)]); });
    return { phases: acc[c].phases, tags };
  };
  return { w: side('w'), b: side('b') };
}
function playedAt(rec) {
  const H = rec.headers || {}, d = /^(\d{4})\.(\d\d)\.(\d\d)$/.exec(H.UTCDate || H.Date || ''), t = /^(\d\d):(\d\d):(\d\d)/.exec(H.UTCTime || '') || [0, 12, 0, 0];
  return d ? Date.UTC(+d[1], d[2] - 1, +d[3], +t[1], +t[2], +t[3]) : rec.id;
}
const gameKey = r => r.headers?.Link || [r.headers?.White, r.headers?.Black, r.headers?.UTCDate || r.headers?.Date, r.lans.join(' ')].join('|');
const outcome = r => (r.result === '1/2-1/2' ? 'draw' : r.result === '1-0' ? (r.me === 'w' ? 'win' : 'loss') : r.result === '0-1' ? (r.me === 'b' ? 'win' : 'loss') : '');
function trends(records) {
  const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const games = records.filter(r => r.me && r.sum && r.acc[r.me === 'w' ? 0 : 1] != null).map(r => ({ rec: r, at: playedAt(r), acc: r.acc[r.me === 'w' ? 0 : 1], out: outcome(r), side: r.sum[r.me] })).sort((a, b) => a.at - b.at);
  const tags = {}, openings = {};
  for (const g of games) {
    for (const [t, list] of Object.entries(g.side.tags)) { if (!LESSONS[t]) continue; const x = (tags[t] ||= { tag: t, count: 0, cost: 0, games: 0, spots: [] }); x.games++; for (const [i, cost] of list) { x.count++; x.cost += cost; x.spots.push({ rec: g.rec, i, cost }); } }
    const name = (g.rec.opening || '').slice(4).split(':')[0] || 'Unnamed opening', o = (openings[g.rec.me + name] ||= { name, me: g.rec.me, n: 0, accs: [], pts: 0, decided: 0 });
    o.n++; o.accs.push(g.acc); if (g.out) { o.decided++; o.pts += { win: 1, draw: .5, loss: 0 }[g.out]; }
  }
  const phases = Object.fromEntries(['opening', 'middlegame', 'endgame'].map(p => { const a = games.map(g => g.side.phases[p]).filter(x => x != null); return [p, { acc: mean(a), n: a.length }]; }));
  const half = Math.floor(games.length / 2);
  return {
    games, acc: mean(games.map(g => g.acc)), phases,
    record: ['win', 'draw', 'loss'].map(k => games.filter(g => g.out === k).length),
    change: games.length >= 8 ? mean(games.slice(-half).map(g => g.acc)) - mean(games.slice(0, half).map(g => g.acc)) : null, half,
    tags: Object.values(tags).map(t => ({ ...t, spots: t.spots.sort((a, b) => b.cost - a.cost) })).sort((a, b) => b.cost - a.cost),
    openings: Object.values(openings).map(o => ({ ...o, acc: mean(o.accs) })).sort((a, b) => b.n - a.n || b.acc - a.acc),
  };
}

/* ---------- Pasted games and Chess.com's own copy ---------- */
const linkNo = H => /(\d+)\/?$/.exec(H?.Link || '')?.[1] || '';
/* Is `rec`, a saved game that was pasted in, the same game as Chess.com's `off` ({headers, lans})?
   'same' = every move matches, 'part' = the pasted one stops early, '' = a different game. */
function samePasted(rec, off) {
  if (rec.src === 'chess.com' || (!rec.src && linkNo(rec.headers))) return '';
  const nm = H => [H?.White, H?.Black].map(x => (x || '').trim().toLowerCase()), [a, b] = nm(rec.headers), [c, d] = nm(off.headers);
  if (!a || !b || a !== c || b !== d) return '';
  const n = linkNo(rec.headers); if (n && linkNo(off.headers) && n !== linkNo(off.headers)) return '';
  const day = H => H?.UTCDate || H?.Date, dated = x => /^\d{4}\.\d\d\.\d\d$/.test(x || '');
  /* a day and a half of slack, because a pasted date may be local time */
  if (dated(day(rec.headers)) && dated(day(off.headers)) && Math.abs(playedAt({ headers: rec.headers }) - playedAt({ headers: off.headers })) > 36 * 3600000) return '';
  if (rec.lans.length > off.lans.length || !rec.lans.every((l, i) => l === off.lans[i])) return '';
  return rec.lans.length === off.lans.length ? 'same' : rec.lans.length >= 8 ? 'part' : '';
}
/* Chess.com's details replace the pasted ones. The moves are identical, so the analysis stays valid. */
const overwrite = (rec, off) => ({ ...rec, headers: { ...off.headers }, result: off.result, cut: false, src: 'chess.com', clks: off.clks || rec.clks });

/* ---------- Export ---------- */
function annotatedPgn(game) {
  const h = { ...game.headers, Annotator: 'Chess Analyzer (Stockfish 19 lite)' };
  if (!h.Result) h.Result = game.result || '*';
  let s = Object.entries(h).map(([k, v]) => `[${k} "${String(v).replace(/(["\\])/g, '\\$1')}"]`).join('\n') + '\n\n';
  game.moves.forEach((m, i) => {
    const r = game.review[i], n = game.notes[i], e = game.evals[i + 1].lines[0];
    s += `${moveNo(m)} ${m.san}` + (GRADES[r.grade].nag ? ` $${GRADES[r.grade].nag}` : '');
    const ev = e.mate === 0 ? '' : `[%eval ${showScore(e, other(m.color)).replace('M', '#').replace('+', '')}] `;
    s += ` { ${ev}${m.clk != null ? clkTag(m.clk) + ' ' : ''}${GRADES[r.grade].name}.${BAD.has(r.grade) ? ' ' + n.text.join(' ') : ''} } `;
    if (BAD.has(r.grade) && n.bestLine) s += `( ${n.bestLine} ) `;
  });
  return s + h.Result + '\n';
}
