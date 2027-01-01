// Run: node --test test/
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import { createRequire } from 'node:module';
const { Chess } = createRequire(import.meta.url)('../vendor/chess.js');
const src = fs.readFileSync(new URL('../src/core.js', import.meta.url), 'utf8');
const C = new Function('Chess', src + ';return {readGames,playGame,winPct,material,reasons,gradeGame,explain,letter,showScore,isSacrifice,sacrificed,finalEval,exchange,ending,trends,drawbacks,samePasted,overwrite,clockAt,clockText,clkTag,clksOf}')(Chess);
const sans = t => { const g = C.readGames(t); const p = C.playGame(g[0]); return [p.moves.map(m => m.san).join(' '), p.error]; };
const same = (t, want) => assert.deepEqual(sans(t), [want, '']);
const R = 'e4 e5 Nf3 Nc6 Bb5 a6';
test('standard PGN with headers, comments, clocks, variations, NAGs', () => same('[Event "x [y]"]\n[White "A"]\n\n1. e4 {[%clk 0:03:00]} 1... e5 $1 2. Nf3! (2. f4 exf4 (2... d5 {a) b}) 3. Nf3) 2... Nc6 ; note Nf6\n3. Bb5 a6?! 1/2-1/2', R));
test('no spaces, no numbers, newlines', () => { same('1.e4 e5 2.Nf3 Nc6 3.Bb5 a6', R); same('e4 e5 Nf3 Nc6 Bb5 a6', R); same('1 e4 e5\n2 Nf3 Nc6\n3 Bb5 a6', R); });
test('coordinates, long algebraic, figurines, lower case', () => { same('e2e4 e7e5 g1f3 b8c6 f1b5 a7a6', R); same('1. e2-e4 e7-e5 2. Ng1-f3 Nb8-c6 3. Bf1-b5 a7-a6', R); same('1. e4 e5 2. ♘f3 ♞c6 3. ♗b5 a6', R); same('1. e4 e5 2. nf3 nc6 3. Bb5 a6', R); });
test('zero castling, en passant, promotion', () => {
  same('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. 0-0', 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O');
  same('1. e4 a6 2. e5 d5 3. exd6 e.p.', 'e4 a6 e5 d5 exd6');
  same('[FEN "8/P6k/8/8/8/8/8/K7 w - - 0 1"]\n1. a8=Q', 'a8=Q'); same('[FEN "8/P6k/8/8/8/8/8/K7 w - - 0 1"]\n1. a8(N)', 'a8=N');
});
test('multiple games', () => { assert.equal(C.readGames('1. e4 e5 1-0\n\n1. d4 d5 0-1').length, 2); assert.equal(C.readGames('[White "A"]\n1. e4 *\n[White "B"]\n1. d4 *').length, 2); });
test('errors name the move', () => { const [m, e] = sans('1. e4 e5 2. Nf4 Nc6'); assert.equal(m, 'e4 e5'); assert.match(e, /2\. Nf4 is not a legal move/); assert.match(sans('1. e4 e5 2. Nz5')[1], /Nz5/); });
test('junk text has no games', () => assert.equal(C.readGames('hello there').length, 0));
test('scores', () => { assert.equal(C.winPct({ cp: 0 }), 50); assert.ok(C.winPct({ mate: 0 }) < 5); assert.equal(C.showScore({ mate: 2 }, 'b'), '-M2'); assert.equal(C.showScore({ cp: 135 }, 'b'), '-1.4'); });
test('material settles after exchanges', () => { const f = '4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1'; assert.equal(C.material(f, ['e4d5', 'e8e7'], 'w').net, 1); });
test('exchange count', () => { const c = new Chess('4k3/8/2p5/3p4/4N3/8/8/4K3 w - - 0 1'); assert.equal(C.exchange(c, 'e4', 'b'), 3); });
const play = t => C.playGame(C.readGames(t)[0]).moves;
test('a recapture is not called winning material', () => { const m = play('1. e4 d5 2. exd5 Qxd5'); assert.match(C.reasons(m[3].before, { cp: 0, pv: ['d8d5', 'b1c3', 'd5a5'] }, m[2])[0], /takes back/); });
test('hanging a queen is a blunder and the comment names it', () => {
  const m = play('1. e4 e5 2. Qh5 Nc6 3. Qxh7'), ev = m.map(() => ({ lines: [{ cp: 0, pv: ['a2a3'] }] }));
  ev[4] = { lines: [{ cp: 0, pv: ['f1c4', 'g7g6'] }, { cp: -5, pv: ['b1c3'] }] }; ev.push({ lines: [{ cp: 900, pv: ['h8h7', 'g1f3'] }] });
  const r = C.gradeGame(m, ev, {}); assert.equal(r[4].grade, 'blunder'); const n = C.explain(m, ev, r, 4); assert.match(n.text.join(' '), /Rxh7, winning a queen for a pawn/); assert.equal(n.tag, 'hang');
});
test('mate cases: missed, allowed, delivered', () => {
  const m = play('1. f3 e5 2. g4 Qh4#'), ev = [{ lines: [{ cp: 0, pv: ['e2e4'] }] }, { lines: [{ cp: 0, pv: ['e7e5'] }] }, { lines: [{ cp: -50, pv: ['e2e4'] }] }, { lines: [{ mate: 1, pv: ['d8h4'] }] }, C.finalEval(m[3].after)];
  const r = C.gradeGame(m, ev, {}); assert.equal(r[2].grade, 'blunder'); assert.match(C.explain(m, ev, r, 2).text[0], /checkmate on the next move: Qh4#/); assert.match(C.explain(m, ev, r, 3).text[0], /^Checkmate/);
});
test('tricky: sound second choice that leaves one good reply', () => {
  const m = play('1. e4 e5 2. Nf3'), mk = (gap) => [{ lines: [{ cp: 20, pv: ['e2e4'] }] }, { lines: [{ cp: -20, pv: ['e7e5'] }] }, { lines: [{ cp: 60, pv: ['f1c4'] }, { cp: 40, pv: ['g1f3'] }] }, { lines: [{ cp: -30, pv: ['b8c6'] }, { cp: -30 - gap, pv: ['a7a6'] }] }];
  const r = C.gradeGame(m, mk(250), {}); assert.equal(r[2].grade, 'tricky'); assert.match(C.explain(m, mk(250), r, 2).text[0], /only one good answer, Nc6/);
  assert.notEqual(C.gradeGame(m, mk(20), {})[2].grade, 'tricky');
});
test('how the game ended', () => {
  const end = (t, x = {}) => C.ending({ ...C.playGame(C.readGames(t)[0]), ...x });
  assert.deepEqual(end('1. e4 e5 1-0'), { loser: 'b', how: 'resign' }); assert.deepEqual(end('[Result "0-1"]\n1. e4 e5'), { loser: 'w', how: 'resign' });
  assert.equal(end('[Termination "Foe won on time"]\n1. e4 e5 0-1').how, 'time'); assert.equal(end('[Termination "Foe won by resignation"]\n1. e4 e5 0-1').how, 'resign');
  for (const t of ['1. e4 e5 1/2-1/2', '1. e4 e5 *', '1. e4 e5', '1. f3 e5 2. g4 Qh4# 0-1']) assert.equal(end(t), null);
  assert.equal(end('1. e4 e5 1-0', { cut: true }), null);
});
test('trends add up across games', () => {
  const rec = (id, me, result, acc, d, tags) => ({ id, me, result, acc: [acc, acc], opening: 'C50 Italian Game: Sub', lans: ['e2e4'], headers: { UTCDate: d }, sum: { w: { phases: { opening: acc }, tags }, b: { phases: { opening: acc }, tags } } });
  const t = C.trends([rec(2, 'b', '1-0', 60, '2026.02.01', { hang: [[1, 20], [3, 10]] }), rec(1, 'w', '1-0', 80, '2026.01.01', { hang: [[4, 30]] }), rec(3, 'w', '1/2-1/2', 70, '2026.03.01', {}), rec(4, null, '1-0', 5, '2026.04.01', {})]);
  assert.equal(t.games.length, 3); assert.equal(t.acc, 70); assert.deepEqual(t.record, [1, 1, 1]); assert.equal(t.games[0].rec.id, 1);
  assert.equal(t.tags[0].count, 3); assert.equal(t.tags[0].games, 2); assert.equal(t.tags[0].spots[0].cost, 30);
  assert.deepEqual(t.openings.map(o => [o.name, o.me, o.n, o.pts]), [['Italian Game', 'w', 2, 1.5], ['Italian Game', 'b', 1, 0]]);
});
test('notes name what a quiet move does', () => {
  const why = (t, pv = []) => { const m = play(t).at(-1); return C.reasons(m.before, { cp: 0, pv: [m.lan, ...pv] }).join('; '); };
  assert.match(why('1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5'), /pins the knight on f6 to the queen/);
  assert.match(why('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3'), /backs up the pawn on e4|opens a line for the bishop on c1/);
  assert.match(why('[FEN "4k3/pp3ppp/8/8/8/8/PP3PPP/R3K3 w - - 0 1"]\n1. Rd1'), /open d-file/);
  assert.match(why('[FEN "4k3/8/8/8/8/8/6PP/r5K1 w - - 0 1"]\n1. Kf2'), /out of check/);
  const m = play('1. e4 e5 2. Nf3 Nc6 3. Nc3 Nf6 4. Be2 Bc5 5. d3 d6 6. Na4').at(-1);
  assert.ok(C.drawbacks(new Chess(m.before), new Chess(m.after), m).some(x => /edge/.test(x)));
});
test('a pasted game is matched to the Chess.com copy', () => {
  const lans = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'c2c3', 'g8f6', 'd2d3'], off = { headers: { White: 'Me', Black: 'Foe', UTCDate: '2026.12.30', UTCTime: '02:00:00', Link: 'https://www.chess.com/game/live/77' }, result: '1-0', lans };
  const rec = (h, l = lans, x = {}) => ({ src: 'pgn', headers: { White: 'me ', Black: 'FOE', Date: '2026.12.29', ...h }, lans: l, evals: [1], ...x });
  assert.equal(C.samePasted(rec({}), off), 'same'); assert.equal(C.samePasted(rec({}, lans.slice(0, 8)), off), 'part');
  assert.equal(C.samePasted(rec({}, lans.slice(0, 3)), off), ''); assert.equal(C.samePasted(rec({ Black: 'Else' }), off), ''); assert.equal(C.samePasted(rec({ Black: undefined }), off), '');
  assert.equal(C.samePasted(rec({ Date: '2026.12.20' }), off), ''); assert.equal(C.samePasted(rec({}, [...lans.slice(0, 8), 'e1g1']), off), '');
  assert.equal(C.samePasted(rec({ Link: 'https://www.chess.com/game/live/78' }), off), ''); assert.equal(C.samePasted(rec({}, lans, { src: 'chess.com' }), off), '');
  const o = C.overwrite(rec({}), off); assert.equal(o.headers.Link, off.headers.Link); assert.deepEqual(o.evals, [1]); assert.equal(o.src, 'chess.com');
});
test('clock times are read and shown per side', () => {
  const g = (tc, t = '') => C.playGame(C.readGames(`[TimeControl "${tc}"]\n[Result "1-0"]\n${t}\n1. e4 {[%clk 0:09:58.3]} 1... e5 {[%eval 0.2] [%clk 0:09:57]} 2. Nf3 (2. f4 {[%clk 0:01:00]}) {[%clk 0:00:09.4]} 2... Nc6 {no clock} 1-0`)[0]);
  const a = g('600'); assert.deepEqual(C.clksOf(a.moves), [598.3, 597, 9.4, null]);
  assert.deepEqual([0, 1, 2, 3].map(p => C.clockAt(a, p, 'w').left), [600, 598.3, 598.3, 9.4]); assert.equal(C.clockAt(a, 4, 'b').left, 597); assert.equal(C.clockAt(a, 3, 'w').low, true); assert.equal(C.clockAt(a, 2, 'w').low, false);
  assert.equal(C.clockAt(g('1/86400'), 2, 'w'), null); assert.equal(C.clockAt(play2('1. e4 e5'), 1, 'w'), null); assert.equal(C.clockAt(g('?'), 0, 'w'), null);
  const t = g('600', '[Termination "A won on time"]'); assert.equal(C.clockAt(t, 4, 'b').left, 0); assert.equal(C.clockAt(t, 3, 'b').left, 597);
  assert.deepEqual([0, 9.46, 19.99, 20, 59.9, 60, 598.3, 3600, 5405].map(C.clockText), ['0:00', '0:09.4', '0:19.9', '0:20', '0:59', '1:00', '9:58', '1:00:00', '1:30:05']);
  assert.deepEqual([598.3, 9.4, 3605, 60].map(C.clkTag), ['[%clk 0:09:58.3]', '[%clk 0:00:09.4]', '[%clk 1:00:05]', '[%clk 0:01:00]']);
});
const play2 = t => C.playGame(C.readGames(t)[0]);
/* One position, one move, with made-up engine output around it. */
const one = (fen, san, lines, after) => { const m = new Chess(fen).move(san); lines[0].pv[0] ||= m.lan; const ev = [{ lines }, { lines: after }]; const r = C.gradeGame([m], ev, {}); return [r[0].grade, you => C.explain([m], ev, r, 0, you).text.join(' '), m]; };
test('brilliant: a piece left under attack on purpose counts, one that was lost anyway does not', () => {
  const fork = 'r3kbnr/1p1q2pp/p1np1pb1/1BpN4/4P1P1/P4N1P/1PP2P2/R1BQK2R w KQkq - 0 12';
  const [g, text, m] = one(fork, 'Nb6', [{ cp: 430, pv: [] }, { cp: 210, pv: ['b5c4'] }], [{ cp: -445, pv: ['d7e7', 'b5c6', 'b7c6', 'b6a8'] }, { cp: -463, pv: ['a6b5', 'b6d7'] }]);
  assert.equal(g, 'brilliant'); assert.equal(C.sacrificed(m).square, 'b5');
  assert.match(text('w'), /^You leave the bishop on b5 to be taken, and it works\. If Black takes with axb5, Nxd7 follows/); assert.match(text('b'), /^White leaves the bishop on b5/);
  assert.equal(one(fork, 'Nb6', [{ cp: 430, pv: [] }, { cp: 420, pv: ['b5c4'] }], [{ cp: -445, pv: ['d7e7', 'b5c6'] }])[0], 'best'); // others just as good
  assert.equal(C.sacrificed(new Chess('2r2rk1/1p4pp/p2p2n1/3N1B2/3q4/6Q1/PPP3PP/R4RK1 w - - 0 21').move('Kh1')), null); // stepping out of check
  assert.equal(C.sacrificed(new Chess('8/1PK5/8/2k5/1r6/8/8/8 w - - 0 58').move('b8=Q')), null); // a pawn, not a queen
  const trade = new Chess('r2qr1k1/ppp2ppp/4Bn2/2n5/8/1PB2Q2/P1PP1PPP/R3K1NR w KQ - 1 11');
  assert.equal(C.sacrificed(trade.move('Ne2')), null);
});
test('great: a clear margin, but not for taking a free piece, taking back, or a king with hardly anywhere to go', () => {
  assert.equal(one('r1b1k1nr/ppp2ppp/2n5/8/Qb1P3q/2N1P3/PP1N2PP/R1B1KB1R w KQkq - 1 10', 'g3', [{ cp: 33, pv: [] }, { cp: -190, pv: ['e1e2'] }], [{ cp: -33, pv: [] }])[0], 'great'); // a pawn blocks the check and hits the queen
  const fen = '1r1q1rk1/pp1n1pbp/n2p2p1/2pPp3/2P1PP2/P1N1B3/1P2B1PP/2RQ1RK1 w - - 1 15', after = [{ cp: -285, pv: [] }];
  const [g, text] = one(fen, 'f5', [{ cp: 285, pv: [] }, { cp: 110, pv: ['g2g3'] }], after); assert.equal(g, 'great'); assert.match(text('w'), /^You found the strongest move by a wide margin\. The next best, g3, would have left you with a 60% winning chance instead of 74%\./);
  assert.match(one(fen, 'f5', [{ cp: 60, pv: [] }, { cp: -110, pv: ['g2g3'] }], [{ cp: -60, pv: [] }])[1]('b'), /^The one move that works\. The next best, g3, would have left White with/);
  assert.equal(one(fen, 'f5', [{ cp: 285, pv: [] }, { cp: 170, pv: ['g2g3'] }], after)[0], 'best');
  assert.equal(one('4k3/8/8/3q4/8/2N5/8/4K3 w - - 0 1', 'Nxd5', [{ cp: 600, pv: [] }, { cp: -500, pv: ['c3e2'] }], [{ cp: -600, pv: [] }])[0], 'best');
  assert.equal(one('4k3/8/8/8/8/8/1r6/6K1 w - - 0 1', 'Kf1', [{ cp: 0, pv: [] }, { cp: -500, pv: ['g1h1'] }], [{ cp: 0, pv: [] }])[0], 'best');
});

/* The openings are checked with the data that ships in the built page. */
const page = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8'), data = /const BOOK=.*?;\n/.exec(page)[0];
const O = new Function('Chess', data + src + fs.readFileSync(new URL('../src/openings.js', import.meta.url), 'utf8') + ';return {OPENINGS,openingMap,openingMoves,openingAge,isOf,playGame}')(Chess);
const at = list => { const ch = new Chess(); return list.map(s => ch.move(s)); }, op = id => O.OPENINGS.find(o => o.id === id);
test('openings: each one is reached by the computer when the other side plays along', () => {
  for (const o of O.OPENINGS) {
    const ms = [], ch = new Chess();
    for (const s of o.line) { if (ch.turn() === o.side) { const r = O.openingMoves(o, ms, 0); assert.ok(r?.go, `${o.name} before ${s}`); const m = ch.move({ from: r.go.slice(0, 2), to: r.go.slice(2, 4) }); assert.equal(m.san, s, o.name); ms.push(m); } else ms.push(ch.move(s)); }
    assert.equal(O.openingAge(o, ms), 0, o.name); assert.equal(O.openingMoves(o, ms, 0), null, o.name);
  }
});
test('openings: known moves, limits of knowledge, and games that go elsewhere', () => {
  const kid = at('d4 Nf6 c4 g6 Nc3 Bg7 e4'.split(' ')); assert.ok(O.openingMoves(op('kid'), kid, 1).pick.d7d6); assert.equal(O.openingMoves(op('kid'), kid, 0), null);
  assert.equal(O.openingMoves(op('italian'), at(['e4', 'c5']), 9), null); // no Italian against the Sicilian
  assert.deepEqual(O.openingMoves(op('kid'), at('d4 Nf6 h3 g6 a3'.split(' ')), 9), { try: 'f8g7' }); // a setup goes on against odd moves
  assert.equal(O.openingMoves(op('london'), at('d4 e5'.split(' ')), 9), null); // takes the pawn first
  assert.equal(O.openingAge(op('e5'), at(['e4'])), -1);
});
