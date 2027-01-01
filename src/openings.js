/* Openings the computer can be asked to play. No DOM in here.
   names: how the opening's positions are called in the Lichess list. line: the usual way there.
   plan: for setups that work against almost anything, the computer's own moves in order. */
const OPENINGS = [
  ['w', 'Starts with 1. e4', [
    ['italian', 'Italian Game', 'e4 e5 Nf3 Nc6 Bc4'], ['ruy', 'Ruy Lopez', 'e4 e5 Nf3 Nc6 Bb5'], ['scotch', 'Scotch Game', 'e4 e5 Nf3 Nc6 d4'],
    ['evans', 'Evans Gambit', 'e4 e5 Nf3 Nc6 Bc4 Bc5 b4', ['Italian Game: Evans Gambit']], ['kinggambit', "King's Gambit", 'e4 e5 f4'],
    ['vienna', 'Vienna Game', 'e4 e5 Nc3', ['Vienna']], ['danish', 'Danish Gambit', 'e4 e5 d4 exd4 c3'], ['bishop', "Bishop's Opening", 'e4 e5 Bc4'], ['ponziani', 'Ponziani Opening', 'e4 e5 Nf3 Nc6 c3']]],
  ['w', 'Starts with 1. d4', [
    ['queengambit', "Queen's Gambit", 'd4 d5 c4'], ['london', 'London System', 'd4 d5 Bf4', ["Queen's Pawn Game: Accelerated London", "Queen's Pawn Game: London", 'Indian Defense: Accelerated London', 'Indian Defense: London', "East Indian Defense: London"], 'd4 Bf4 e3 Nf3 c3 Bd3 Nbd2 O-O'],
    ['catalan', 'Catalan Opening', 'd4 Nf6 c4 e6 g3'], ['colle', 'Colle System', 'd4 d5 Nf3 Nf6 e3', ["Queen's Pawn Game: Colle"], 'd4 Nf3 e3 Bd3 c3 Nbd2 O-O'],
    ['trompowsky', 'Trompowsky Attack', 'd4 Nf6 Bg5'], ['blackmar', 'Blackmar-Diemer Gambit', 'd4 d5 e4']]],
  ['w', 'Other first moves', [
    ['english', 'English Opening', 'c4'], ['reti', 'Réti Opening', 'Nf3 d5 c4'], ['kia', "King's Indian Attack", 'Nf3 d5 g3', null, 'Nf3 g3 Bg2 O-O d3 Nbd2 e4'],
    ['bird', 'Bird Opening', 'f4'], ['larsen', 'Nimzo-Larsen Attack', 'b3', null, 'b3 Bb2 e3 Nf3 Be2 O-O']]],
  ['b', 'Against 1. e4', [
    ['sicilian', 'Sicilian Defense', 'e4 c5'], ['najdorf', 'Sicilian Defense, Najdorf', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6', ['Sicilian Defense: Najdorf']], ['dragon', 'Sicilian Defense, Dragon', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6', ['Sicilian Defense: Dragon']],
    ['french', 'French Defense', 'e4 e6'], ['caro', 'Caro-Kann Defense', 'e4 c6'], ['e5', 'Classical 1... e5', 'e4 e5', ["King's Pawn Game"]], ['scandinavian', 'Scandinavian Defense', 'e4 d5'],
    ['pirc', 'Pirc Defense', 'e4 d6 d4 Nf6 Nc3 g6', null, 'd6 Nf6 g6 Bg7 O-O'], ['alekhine', 'Alekhine Defense', 'e4 Nf6'], ['petrov', "Petrov's Defense", 'e4 e5 Nf3 Nf6'], ['philidor', 'Philidor Defense', 'e4 e5 Nf3 d6']]],
  ['b', 'Against 1. d4', [
    ['kid', "King's Indian Defense", 'd4 Nf6 c4 g6 Nc3 Bg7', null, 'Nf6 g6 Bg7 O-O d6'], ['nimzo', 'Nimzo-Indian Defense', 'd4 Nf6 c4 e6 Nc3 Bb4'], ['qgd', "Queen's Gambit Declined", 'd4 d5 c4 e6'], ['qga', "Queen's Gambit Accepted", 'd4 d5 c4 dxc4'],
    ['slav', 'Slav Defense', 'd4 d5 c4 c6'], ['grunfeld', 'Grünfeld Defense', 'd4 Nf6 c4 g6 Nc3 d5'], ['queenindian', "Queen's Indian Defense", 'd4 Nf6 c4 e6 Nf3 b6'], ['dutch', 'Dutch Defense', 'd4 f5'],
    ['benoni', 'Benoni Defense', 'd4 Nf6 c4 c5 d5 e6'], ['benko', 'Benko Gambit', 'd4 Nf6 c4 c5 d5 b5'], ['budapest', 'Budapest Gambit', 'd4 Nf6 c4 e5', ['Indian Defense: Budapest']]]],
  ['b', 'Against almost anything', [['modern', 'Modern Defense', 'e4 g6', null, 'g6 Bg7 d6 Nf6 O-O']]],
].flatMap(([side, group, list]) => list.map(([id, name, line, names, plan]) => ({ id, name, side, group, line: line.split(' '), names: names || [name], plan: plan?.split(' '),
  need: Math[side === 'w' ? 'ceil' : 'floor'](line.split(' ').length / 2) }))); // need: the computer's moves it takes to get there

/* LINES and LINES_OF come from build.mjs: every listed line that passes through the opening. */
const isOf = (op, name) => !!name && op.names.some(n => name.slice(4).startsWith(n));
const opMaps = {};
/* position -> the computer's listed moves there, with how many listed lines go that way */
function openingMap(op) {
  if (opMaps[op.id]) return opMaps[op.id];
  const map = new Map(), path = []; // path: the line being replayed, so lines that start alike share the work
  const walk = (lans, weight) => {
    let k = 0; while (k < path.length && k < lans.length && path[k].lan === lans[k]) k++;
    path.length = k;
    for (; k < lans.length; k++) { const was = path[k - 1], ch = new Chess(was?.fen); const key = bookKey(ch.fen()), m = ch.move(lanMove(lans[k])), fen = ch.fen(); path.push({ lan: lans[k], key, fen, mine: m.color === op.side, own: (was?.own || 0) + (m.color === op.side), named: isOf(op, BOOK[bookKey(fen)]) || !!was?.named, in: !!was?.named && was.own >= op.need }); }
    for (const p of path) if (p.mine) { let e = map.get(p.key); if (!e) map.set(p.key, e = { in: false, moves: {} }); e.in ||= p.in; e.moves[p.lan] = (e.moves[p.lan] || 0) + weight; }
  };
  const ch = new Chess(); walk(op.line.map(s => ch.move(s).lan), 1000); // the usual way there comes first
  for (const i of LINES_OF[op.id]) walk(LINES[i].split(' '), 1);
  return (opMaps[op.id] = map);
}
/* On the board means: named so in the list, and the computer has made the moves that define it. Gives how many of its moves ago that was, or -1. */
function openingAge(op, moves) {
  let own = 0, named = false, at = moves.findIndex(m => { own += m.color === op.side; named ||= isOf(op, BOOK[bookKey(m.after)]); return named && own >= op.need; });
  if (op.plan) { const left = new Set(op.plan.slice(0, op.need)), i = moves.findIndex(m => m.color === op.side && left.delete(m.san.replace(/[+#]/, '')) && !left.size); if (i >= 0 && (at < 0 || i < at)) at = i; }
  return at < 0 ? -1 : moves.slice(at + 1).filter(m => m.color === op.side).length;
}
/* What the opening suggests here. go: play it, this is the way in. pick: known moves to choose from. try: a setup move that still has to be checked. */
function openingMoves(op, moves, known) {
  const fen = moves.at(-1)?.after || new Chess().fen(), age = openingAge(op, moves), e = openingMap(op).get(bookKey(fen));
  if (age >= known) return null;
  if (e && age < 0 && !e.in) return { go: Object.entries(e.moves).sort((a, b) => b[1] - a[1])[0][0] };
  if (e && age >= 0) return { pick: e.moves };
  if (!op.plan) return null;
  const ch = new Chess(fen), me = op.side, done = new Set(moves.filter(m => m.color === me).map(m => m.san.replace(/[+#]/, '')));
  if (ch.inCheck() || hanging(ch, me).length || hanging(ch, other(me)).length) return null; // something more urgent is going on
  const legal = ch.moves({ verbose: true });
  for (const s of op.plan) { const m = !done.has(s) && legal.find(x => x.san === s); if (m && !hanging(new Chess(m.after), me).length) return { try: m.lan }; }
  return null;
}
