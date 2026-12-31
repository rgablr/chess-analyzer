// Run: node --test test/
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import { createRequire } from 'node:module';
const { Chess } = createRequire(import.meta.url)('../vendor/chess.js');
const src = fs.readFileSync(new URL('../src/core.js', import.meta.url), 'utf8');
const C = new Function('Chess', src + ';return {readGames,playGame,winPct,material,reasons,gradeGame,explain,letter,showScore,isSacrifice,finalEval,exchange,ending,trends,drawbacks,samePasted,overwrite,clockAt,clockText,clkTag,clksOf}')(Chess);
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
