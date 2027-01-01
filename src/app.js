/* Interface. */
const $ = id => document.getElementById(id);
const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const badge = g => `<span class="badge ${g}" role="img" style="background:var(--${g})" title="${GRADES[g].name}" aria-label="${GRADES[g].name}">${ICON[g]}</span>`;
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('chess.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('chess.' + k, JSON.stringify(v)); return true; } catch { return false; } },
};
const PV = 10;

/* ---------- Engine: Stockfish in a background worker, loaded from this file ---------- */
let workerUrl;
function engineUrl() {
  /* The engine normally downloads its .wasm; here "fetch" hands it the copy embedded in this page. */
  return workerUrl ||= URL.createObjectURL(new Blob([
    `{const s=atob("${$('engine-wasm').textContent}"),b=new Uint8Array(s.length);for(let i=0;i<s.length;i++)b[i]=s.charCodeAt(i);self.fetch=()=>Promise.resolve(new Response(b,{headers:{"Content-Type":"application/wasm"}}));}\n`,
    $('engine-js').textContent], { type: 'text/javascript' }));
}
class Engine {
  constructor() {
    this.w = new Worker(engineUrl()); this.job = null; this.lines = [];
    this.ready = new Promise((ok, no) => { this.ok = ok; this.no = no; });
    this.ready.catch(() => {});
    this.w.onerror = e => { const err = new Error('The chess engine could not start. ' + (e.message || '')); this.no(err); this.job?.no(err); this.job = null; };
    this.w.onmessage = e => { if (typeof e.data === 'string') for (const l of e.data.split('\n')) this.read(l); };
    for (const c of ['uci', 'setoption name MultiPV value 3', 'setoption name Hash value 32', 'isready']) this.w.postMessage(c);
  }
  read(l) {
    if (l === 'readyok') return this.ok();
    const j = this.job; if (!j) return;
    if (l.startsWith('bestmove')) { this.job = null; this.best = l.split(' ')[1]; // at reduced strength this is not always the top line
      j.ok({ depth: this.depth, lines: this.lines.filter(Boolean) }); return; }
    const m = /^info depth (\d+) .*?multipv (\d+) score (cp|mate) (-?\d+)( \w+bound)?.*? pv (.+)/.exec(l);
    if (!m || m[5]) return;
    if (m[2] === '1') this.depth = +m[1];
    this.lines[m[2] - 1] = { [m[3]]: +m[4], pv: m[6].trim().split(' ').slice(0, PV) };
    j.info?.({ depth: this.depth, lines: this.lines.filter(Boolean) });
  }
  async run(position, depth, ms, info, only) {
    await this.ready; if (this.gone) throw new Error('cancelled');
    this.lines = []; this.depth = 0;
    return new Promise((ok, no) => { this.job = { ok, no, info }; this.w.postMessage(position); this.w.postMessage(`go depth ${depth} movetime ${ms}${only ? ' searchmoves ' + only.join(' ') : ''}`); });
  }
  /* Also lets go of anyone still waiting for the engine to start. */
  quit() { const e = new Error('cancelled'); this.gone = true; this.w.terminate(); this.no(e); this.job?.no(e); this.job = null; }
}
const posCmd = (startFen, lans) => `position fen ${startFen}${lans.length ? ' moves ' + lans.join(' ') : ''}`;

/* Positions are independent, so several engines share the work. */
let pool = [];
async function analyze(game, depth, onProgress) {
  const n = game.moves.length, evals = Array(n + 1), lans = game.moves.map(m => m.lan);
  let next = 0, done = 0;
  pool = Array.from({ length: Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1, n + 1)) }, () => new Engine());
  const mine = pool;
  try {
    await Promise.all(mine.map(async e => {
      while (next <= n) {
        const i = next++, fen = i < n ? game.moves[i].before : game.moves[n - 1].after;
        const r = finalEval(fen) || await e.run(posCmd(game.startFen, lans.slice(0, i)), depth, { 12: 1500, 16: 5000, 20: 20000 }[depth] || 5000);
        /* A draw by repetition can leave the engine with nothing to say. */
        if (!r.lines.length) r.lines = [{ cp: 0, pv: i < n ? [lans[i]] : [] }];
        evals[i] = r; onProgress(++done, n + 1, evals);
      }
    }));
  } finally { mine.forEach(e => e.quit()); }
  return evals;
}

/* While the engine works, the board plays the game: each move appears once its position is analyzed. */
let runner = null; // {game, evals, at, ready, step, over, done}
const RUN_MS = 140;
function runStart(game, me) {
  runStop(); runner = { game, evals: [], at: 0, ready: -1, step: RUN_MS, over: false }; flip = me === 'b'; drawBoard();
  const r = runner; r.timer = setTimeout(function tick() {
    if (runner !== r) return;
    if (r.at < r.ready) { r.at++; drawBoard(); if (!batch) runBar(); }
    if (r.over && (r.at >= r.game.moves.length || document.hidden)) return r.done();
    r.timer = setTimeout(tick, r.step);
  }, r.step);
}
/* The bar and its text follow the move on the board, not the engine, which works on several positions at once. */
function runBar() {
  const { game, at } = runner, n = game.moves.length, no = i => +game.moves[i].before.split(' ')[5];
  $('bar').value = at / n; $('busytxt').textContent = `Move ${no(at - 1)} of ${no(n - 1)}: ${label(game.moves[at - 1])}`;
}
function runProgress(evals) { const r = runner; if (!r) return; r.evals = evals; while (r.ready < r.game.moves.length && evals[r.ready + 1]) r.ready++; }
/* The engine is done: show whatever moves are left within about a second and a half. */
function runFinish() {
  const r = runner; if (!r || document.hidden) return Promise.resolve();
  return new Promise(ok => { r.done = ok; r.over = true; r.step = Math.min(RUN_MS, 1500 / Math.max(1, r.game.moves.length - r.at)); });
}
function runStop() { if (runner) { clearTimeout(runner.timer); runner.done?.(); } runner = null; }

/* ---------- State ---------- */
let games = [], parsed = null;          // home screen
let G = null, ply = 0, flip = false;
let line = null;                        // {moves:[]} when exploring away from the game
let drill = null;                       // practice session
let sel = null, live = null, liveEng = null, liveSeq = 0, view = 'home';

function finish(game, evals, me) {
  G = { ...game, evals, me, cut: !!game.error };
  derive(); G.id = Date.now();
}
function derive() {
  G.review = gradeGame(G.moves, G.evals, BOOK);
  G.notes = G.moves.map((_, i) => explain(G.moves, G.evals, G.review, i, G.me));
  G.acc = gameAccuracy(G.evals, G.review, G.moves);
  G.opening = openingName(G.moves, BOOK) || '';
}
const fenAt = p => (p === 0 ? G.startFen : G.moves[p - 1].after);
const curFen = () => {
  if (runner) return runner.at ? runner.game.moves[runner.at - 1].after : runner.game.startFen;
  if (view === 'match') return P?.moves.at(-1)?.after || DEFAULT_FEN;
  if (view !== 'game') return parsed?.moves.at(-1)?.after || parsed?.startFen || DEFAULT_FEN;
  if (line?.moves.length) return line.moves.at(-1).after;
  return fenAt(ply);
};
const DEFAULT_FEN = new Chess().fen();
const turnOf = fen => fen.split(' ')[1];
const curEval = () => (line ? live : G.evals[ply]);

/* Marks the loser's king: a white flag for resigning, a clock for running out of time. */
const FLAG = e => `<svg class="flag" viewBox="0 0 24 24" role="img" aria-label="${endText(e)}"><title>${endText(e)}</title><circle cx="12" cy="12" r="11.500" fill="#231a14" stroke="#fff"/>${e.how === 'time'
  ? '<path d="M12 6.500V12l3.500 2.500" fill="none" stroke="#fff" stroke-width="2.200" stroke-linecap="round"/><circle cx="12" cy="12" r="8" fill="none" stroke="#fff" stroke-width="1.800"/>'
  : '<path d="M8 6c3.500-1.600 6 1.600 10.500 0v7.500c-4.500 1.600-7-1.600-10.500 0z" fill="#fff"/><path d="M8 5v14.500" stroke="#fff" stroke-width="2" stroke-linecap="round"/>'}</svg>`;

/* ---------- Board ---------- */
const MOVE_MS = 240, SPEEDS = { slow: 3000, normal: 600, fast: 250, ultra: 90 }; // time per move in Play; slow leaves time to read each note
let speed = SPEEDS[store.get('speed', 'normal')] ? store.get('speed', 'normal') : 'normal';
let prevFen = '', prevLast = null, lastHtml = '';
function drawBoard() {
  const fen = curFen(), ch = new Chess(fen), grid = ch.board(), inGame = view === 'game', playing = view === 'match' && P;
  const lastM = runner ? runner.game.moves[runner.at - 1] : line ? line.moves.at(-1) : inGame && ply ? G.moves[ply - 1] : playing ? P.moves.at(-1) : null;
  const showLast = lastM && !(drill && !line);
  const targets = sel ? new Set(ch.moves({ square: sel, verbose: true }).map(m => m.to)) : new Set();
  const end = inGame && !line && !drill && ply === G.moves.length ? ending(G) : playing && P.over ? ending(P) : null;
  let out = '';
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const R = flip ? 7 - r : r, C = flip ? 7 - c : c, p = grid[R][C], sq = 'abcdefgh'[C] + (8 - R);
    const cls = ['sq', (R + C) % 2 ? 'd' : 'l'];
    if (showLast && (sq === lastM.from || sq === lastM.to)) cls.push('last');
    if (sq === sel) cls.push('sel');
    if (drill?.hint === sq) cls.push('hint');
    if (targets.has(sq)) cls.push('dot', p ? 'has' : 'no');
    if (r === 0 || c === 7) cls.push('edge');
    const b = showLast && inGame && !line && sq === lastM.to ? badge(G.review[ply - 1].grade) : '';
    out += `<div class="${cls.join(' ')}" data-sq="${sq}">${c === 0 ? `<i class="n">${8 - R}</i>` : ''}${r === 7 ? `<i class="f">${'abcdefgh'[C]}</i>` : ''}${p ? `<div class="pc ${p.color}${p.type}${canMove() && p.color === ch.turn() ? ' mine' : ''}"></div>` : ''}${b}${end && p?.type === 'k' && p.color === end.loser ? FLAG(end) : ''}</div>`;
  }
  if (out !== lastHtml) $('board').innerHTML = lastHtml = out; // an unchanged board keeps its running animation
  $('board').setAttribute('aria-label', 'Position: ' + fen.split(' ')[0]);
  /* A move forward or back slides the pieces and clicks as they land. */
  if ((inGame || runner || playing) && lastM && prevFen === lastM.before) slide(lastM, false);
  else if ((inGame || playing) && prevLast && prevFen === prevLast.after && fen === prevLast.before) slide(prevLast, true);
  prevLast = lastM || null;
  dragged = false; prevFen = fen;
  drawArrows(); drawEval(); drawPlayers();
}
function slide(m, back) {
  const ms = runner ? Math.min(MOVE_MS, runner.step * .85) : tour && !tour.paused ? ({ fast: 180, ultra: 75 }[speed] || MOVE_MS) : MOVE_MS;
  const still = dragged; // always animated: Windows with "Animation effects" off reports reduced motion, and the slide is wanted there too
  /* Your own great and brilliant moves get a flourish; with no side chosen, both players' do. */
  const g = view === 'game' && !runner && !line && !drill && !back && G.moves[ply - 1] === m && (!G.me || G.me === m.color) ? G.review[ply - 1].grade : '', star = PRAISE.has(g) ? g : '';
  knock(back ? 'move' : /[+#]$/.test(m.san) ? 'check' : m.captured ? 'capture' : 'move', still ? 0 : ms * .8, star);
  if (star) cheer(m.to, still ? 0 : ms);
  if (still) return;
  const at = sq => document.querySelector(`[data-sq=${sq}]`), k = flip ? -1 : 1;
  const run = (from, to) => {
    const el = at(to)?.querySelector('.pc'); if (!el) return;
    const dx = (from.charCodeAt(0) - to.charCodeAt(0)) * k * 100, dy = (to[1] - from[1]) * k * 100;
    el.style.zIndex = 5;
    el.animate([{ transform: `translate(${dx}%,${dy}%)` }, { transform: `translate(${dx / 2}%,${dy / 2}%) scale(1.12)` }, { transform: 'none' }], { duration: ms, easing: 'ease-in-out' }).onfinish = () => { el.style.zIndex = ''; };
  };
  back ? run(m.to, m.from) : run(m.from, m.to);
  if (/^O-O/.test(m.san)) { const r = m.from[1], q = /^O-O-O/.test(m.san), a = (q ? 'a' : 'h') + r, b = (q ? 'd' : 'f') + r; back ? run(b, a) : run(a, b); }
  if (back) return;
  if (m.captured) { /* the taken piece stays until the other one lands on it */
    const ep = m.piece === 'p' && !new Chess(m.before).get(m.to), g = document.createElement('div');
    g.className = `pc ghost ${other(m.color)}${m.captured}`; g.style.zIndex = 0;
    at(ep ? m.to[0] + m.from[1] : m.to)?.append(g); setTimeout(() => g.remove(), ms * .9);
  }
  if (!star) at(m.to)?.querySelector('.badge')?.animate([{ opacity: 0, transform: 'scale(.4)' }, { opacity: 1, transform: 'none' }], { duration: 160, delay: ms, fill: 'backwards' });
}

/* The icon pops in larger, settles, and sends out one ring in its own color. */
function cheer(sq, delay) {
  const el = document.querySelector(`[data-sq=${sq}] .badge`); if (!el) return;
  const c = getComputedStyle(el).backgroundColor, w = el.offsetWidth;
  el.animate([{ opacity: 0, transform: 'scale(.3)' }, { opacity: 1, transform: 'scale(1.6)', offset: .45 }, { transform: 'scale(.92)', offset: .75 }, { opacity: 1, transform: 'none' }], { duration: 420, delay, easing: 'ease-out', fill: 'backwards' });
  el.animate([{ boxShadow: `0 0 0 0 ${c}` }, { boxShadow: `0 0 0 ${w * .9}px transparent` }], { duration: 600, delay: delay + 180, easing: 'ease-out' });
}

/* ---------- Sound: a wooden knock made on the spot, so there is no audio file ---------- */
let audio = null, knockTimer = 0, soundOn = store.get('sound', true);
/* Wood rings at a few unrelated pitches that die almost at once, the higher ones first, after a soft tap. */
function synthKnock(ctx, t, kind, star) {
  const hit = (at, pitch, loud) => {
    pitch *= .96 + Math.random() * .08; // no two knocks are quite the same
    for (const [ratio, level, decay] of [[1, .6, .05], [2.3, .36, .028], [3.9, .16, .015], [5.8, .07, .008]]) {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = pitch * ratio;
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(loud * level, at + .0015); g.gain.exponentialRampToValueAtTime(.0005, at + decay);
      o.connect(g).connect(ctx.destination); o.start(at); o.stop(at + decay + .01);
    }
    const n = Math.floor(ctx.sampleRate * .012), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / n * 6);
    const src = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = buf; lp.type = 'lowpass'; lp.frequency.value = 4200; g.gain.value = loud * .5;
    src.connect(lp).connect(g).connect(ctx.destination); src.start(at);
  };
  /* One family of taps: a move is one, a capture is a tight high-low clack, a check is two spaced taps going up. */
  if (kind === 'check') { hit(t, 640, .75); hit(t + .075, 930, .9); }
  else if (kind === 'capture') { hit(t, 930, .8); hit(t + .028, 640, .85); }
  else hit(t, 640, .85);
  /* Then, a beat later, light taps climbing: two for a great move, three for a brilliant one. */
  const up = { great: [960, 1280], brilliant: [960, 1280, 1600] }[star] || [];
  up.forEach((f, i) => hit(t + (kind === 'check' ? .24 : .18) + i * .085, f, .6));
}
function knock(kind, delay, star) {
  if (!soundOn) return;
  clearTimeout(knockTimer);
  knockTimer = setTimeout(() => { try { audio ||= new AudioContext(); audio.resume(); synthKnock(audio, audio.currentTime + .005, kind, star); } catch {} }, delay);
}
function drawSound() { $('btn-sound').textContent = soundOn ? 'Sound on' : 'Sound off'; $('btn-sound').setAttribute('aria-pressed', soundOn); }
$('btn-sound').onclick = () => { soundOn = !soundOn; store.set('sound', soundOn); drawSound(); knock('move', 0); };
drawSound();

function drawArrows() {
  const a = [];
  if (view === 'game') {
    if (line) { if (live?.lines[0]?.pv[0]) a.push([live.lines[0].pv[0], '#36803a']); }
    else if (drill) { if (drill.reveal) a.push([G.evals[ply].lines[0].pv[0], '#36803a']); }
    else if (ply && BAD.has(G.review[ply - 1].grade)) { const e = G.evals[ply - 1].lines[0].pv[0]; if (e) a.push([e, '#36803a']); }
  }
  const xy = s => { const x = s.charCodeAt(0) - 97, y = 8 - s[1]; return flip ? [7.5 - x, 7.5 - y] : [x + .5, y + .5]; };
  $('arrows').innerHTML = a.map(([m, c]) => {
    const [x1, y1] = xy(m.slice(0, 2)), [x2, y2] = xy(m.slice(2, 4)), L = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L;
    const bx = x2 - ux * .42, by = y2 - uy * .42;
    return `<g fill="${c}" stroke="${c}" opacity=".85"><line x1="${x1 + ux * .25}" y1="${y1 + uy * .25}" x2="${bx}" y2="${by}" stroke-width=".16"/><path stroke="none" d="M${x2 - ux * .05} ${y2 - uy * .05}L${bx - uy * .24} ${by + ux * .24}L${bx + uy * .24} ${by - ux * .24}Z"/></g>`;
  }).join('');
}
function drawEval() {
  const e = runner ? runner.evals[runner.at] : view === 'game' && !(drill && !line) ? curEval() : null, l = e?.lines[0], t = turnOf(curFen());
  const w = l ? (t === 'w' ? winPct(l) : 100 - winPct(l)) : 50;
  $('evalbar').classList.toggle('flip', flip); $('evalfill').style.height = w + '%';
  const el = $('evaltxt'), whiteUp = w >= 50;
  el.textContent = l ? showScore(l, t).replace(/^[+-]/, '') : '';
  el.className = (whiteUp ? '' : 'up') + (whiteUp === flip ? ' top' : '');
  $('evalbar').setAttribute('aria-label', l ? `Evaluation ${showScore(l, t)}` : 'No evaluation');
}
function drawPlayers() {
  const src = runner ? runner.game : view === 'game' ? G : view === 'match' ? P : parsed, H = src?.headers || {}, at = runner ? runner.at : view === 'game' ? ply : src?.moves.length || 0;
  const turn = (at ? src.moves[at - 1].after : src?.startFen || DEFAULT_FEN).split(' ')[1];
  const clock = c => { const k = clockAt(src, at, c); return k ? `<span class="clock${turn === c ? ' on' : ''}${k.low ? ' low' : ''}" role="timer" aria-live="off" aria-label="${SIDE[c]}'s clock" title="Time left">${clockText(k.left)}</span>` : ''; };
  const tag = c => { const n = H[c === 'w' ? 'White' : 'Black'], el = H[c === 'w' ? 'WhiteElo' : 'BlackElo']; return `<span>${h(n && n !== '?' ? n : SIDE[c])}${el && el !== '?' ? ` (${h(el)})` : ''}</span>${clock(c)}`; };
  $('p-top').innerHTML = tag(flip ? 'w' : 'b'); $('p-bot').innerHTML = tag(flip ? 'b' : 'w');
}
const fmt = a => (a == null ? '–' : a.toFixed(0) + '%');

/* Click-click on any device; drag with a mouse or pen. */
let drag = null, dragged = false;
const canMove = () => (view === 'game' ? !(drill && drill.done) : view === 'match' && !!P && !P.over && (P.mode === 'local' || turnOf(curFen()) === P.me));
$('board').addEventListener('pointerdown', e => {
  const s = e.target.closest('.sq')?.dataset.sq; if (!s || !canMove() || e.button) return;
  const ch = new Chess(curFen()), p = ch.get(s);
  if (sel && sel !== s && ch.moves({ square: sel, verbose: true }).some(m => m.to === s)) return userMove(sel, s);
  if (!p || p.color !== ch.turn()) { sel = null; return drawBoard(); }
  const again = sel === s; sel = s; drawBoard();
  if (e.pointerType === 'touch') { if (again) { sel = null; drawBoard(); } return; }
  e.preventDefault();
  drag = { from: s, el: document.querySelector(`[data-sq=${s}] .pc`), x: e.clientX, y: e.clientY, again };
});
addEventListener('pointermove', e => { if (!drag) return; drag.moved ||= Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 5; if (drag.moved) { drag.el.classList.add('drag'); drag.el.style.transform = `translate(${e.clientX - drag.x}px,${e.clientY - drag.y}px)`; } });
addEventListener('pointerup', e => {
  if (!drag) return; const d = drag; drag = null;
  if (d.moved) lastHtml = ''; // the dragged piece has to be put back
  if (!d.moved) { if (d.again) { sel = null; drawBoard(); } return; }
  const to = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.sq')?.dataset.sq;
  if (to && to !== d.from && new Chess(curFen()).moves({ square: d.from, verbose: true }).some(m => m.to === to)) { dragged = true; userMove(d.from, to); }
  else drawBoard();
});
function userMove(from, to, promotion) {
  const fen = curFen(), ch = new Chess(fen), opts = ch.moves({ square: from, verbose: true }).filter(m => m.to === to);
  if (opts[0].promotion && !promotion) {
    $('promo').innerHTML = ['q', 'r', 'b', 'n'].map(t => `<button class="${ch.turn()}${t}" data-p="${t}" aria-label="${PNAME[t]}"></button>`).join('');
    $('promo').hidden = false;
    $('promo').onclick = e => { $('promo').hidden = true; if (e.target.dataset.p) userMove(from, to, e.target.dataset.p); else { sel = null; drawBoard(); } };
    return;
  }
  const m = ch.move({ from, to, promotion }); sel = null;
  if (view === 'match') return matchMove(m);
  if (drill) return drillMove(m);
  if (!line && G.moves[ply]?.lan === m.lan) return go(ply + 1);
  if (tour) { clearTimeout(tour.timer); if (!tour.paused) tour.at = ply; tour.paused = true; }
  line ||= { moves: [] }; line.moves.push(m); refreshLine();
}

/* ---------- Exploring your own ideas ---------- */
async function refreshLine() {
  live = null; draw();
  const seq = ++liveSeq, fen = curFen(), pre = G.moves.slice(0, ply).map(m => m.lan);
  const over = finalEval(fen); if (over) { live = over; return draw(); }
  const r = await ask(posCmd(G.startFen, [...pre, ...line.moves.map(m => m.lan)]), 18, 2500, x => { if (seq === liveSeq && line && x.depth >= 8) { live = x; drawArrows(); drawEval(); drawCoach(); } }, () => seq === liveSeq);
  if (r && seq === liveSeq && line) { live = r; draw(); }
}
/* One engine for on-the-spot questions; a newer question replaces the older one. */
let asking = Promise.resolve();
function ask(pos, depth, ms, info, wanted = () => true) {
  liveEng?.w.postMessage('stop');
  return (asking = asking.catch(() => {}).then(() => { if (!wanted()) return null; liveEng ||= new Engine(); return liveEng.run(pos, depth, ms, info); })
    .catch(e => { liveEng?.quit(); liveEng = null; throw e; }));
}
function playLine(lans, base = ply) {
  leaveLine(); ply = base; const ch = new Chess(fenAt(base)); line = { moves: [] }; prevFen = fenAt(base);
  for (const l of lans) line.moves.push(ch.move(lanMove(l)));
  refreshLine();
}
function leaveLine() { line = null; live = null; liveSeq++; }

/* ---------- Moving through the game ---------- */
function go(p, touring) { if (!touring) stopTour(); leaveLine(); sel = null; ply = Math.max(0, Math.min(G.moves.length, p)); draw(); }
/* ---------- Play: runs through the game and stops at the moments that matter ---------- */
let tour = null; // {timer, paused, at, over}
function important(i) {
  const g = G.review[i].grade, mine = !G.me || G.moves[i].color === G.me;
  return SERIOUS.has(g) || g === 'brilliant' || g === 'tricky' || (g === 'great' && mine) || G.notes[i].tag === 'mateMissed' || i === G.moves.length - 1;
}
function stopTour() { if (tour) clearTimeout(tour.timer); tour = null; drawPlay(); }
function drawPlay() {
  $('btn-play').textContent = !tour || tour.over ? 'Replay' : tour.paused ? 'Continue' : 'Pause';
  document.body.classList.toggle('tour', !!tour);
}
function togglePlay() {
  if (view !== 'game' || drill) return;
  if (tour && !tour.over) { if (tour.paused) return tourOn(); stopTour(); return draw(); }
  const from = line || ply < G.moves.length ? ply : 0;
  tour = { paused: false }; go(from, true); drawPlay(); tour.timer = setTimeout(tourStep, Math.min(300, SPEEDS[speed]));
}
function tourOn() { const at = tour.at ?? ply; tour.paused = false; go(at, true); drawPlay(); tour.timer = setTimeout(tourStep, Math.min(200, SPEEDS[speed])); }
function tourStep() {
  if (!tour) return;
  if (ply >= G.moves.length) return stopTour();
  tour.paused = important(ply); tour.at = ply + 1; tour.over = ply + 1 === G.moves.length;
  go(ply + 1, true); drawPlay();
  if (tour.paused) $('coach').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  else tour.timer = setTimeout(tourStep, SPEEDS[speed]);
}
$('btn-play').onclick = togglePlay;
$('speed').value = speed;
$('speed').onchange = e => {
  speed = e.target.value; store.set('speed', speed); e.target.blur();
  if (tour && !tour.paused) { clearTimeout(tour.timer); tour.timer = setTimeout(tourStep, SPEEDS[speed]); }
};

/* The text box shown at each stop. */
function drawStop() {
  const i = ply - 1, m = G.moves[i], r = G.review[i], n = G.notes[i], bad = BAD.has(r.grade), theirs = G.me && G.me !== m.color;
  const ev = G.evals[i + 1].lines[0], reply = theirs && bad && ev.pv.length ? { san: lineSan(m.after, ev.pv, 1), why: reasons(m.after, ev, m) } : null;
  const w = [whiteShare(i), whiteShare(i + 1)].map(x => Math.round(m.color === 'w' ? x : 100 - x));
  const who = G.me ? (theirs ? 'your opponent' : 'you') : SIDE[m.color];
  const title = theirs && bad ? 'Your opponent slipped' : bad ? 'Key moment' : tour.over ? 'End of the game' : 'Strong play';
  $('coach').innerHTML = `<h2>${badge(r.grade)} ${h(label(m))} <small>${title}: ${GRADES[r.grade].name.toLowerCase()}</small></h2>
    <h3>What happened</h3><p>${h(n.text.join(' '))}${bad && w[0] - w[1] >= 5 ? ` Winning chances for ${h(who)}: ${w[0]}% before, ${w[1]}% after.` : ''}</p>
    ${bad && !theirs && n.bestSan ? `<h3>${G.me ? 'What you could have done' : 'What was better'}</h3><p><b>${h(n.bestSan)}.</b> ${n.bestWhy.length ? h(sayWhy(n.bestWhy)) + ' ' : ''}Play could continue ${h(n.bestLine)}.</p>` : ''}
    ${reply ? `<h3>How to take advantage</h3><p><b>${h(reply.san)}.</b> ${reply.why.length ? h(sayWhy(reply.why)) : ''}</p>` : ''}
    ${n.tip && !theirs ? `<h3>Remember</h3><p>${h(n.tip)}</p>` : ''}
    ${tour.over ? `<p class="tipline">${G.result && G.result !== '*' ? `Result: ${h(G.result)}. ` : ''}${endText(ending(G))} White ${letter(G.acc.w.all)} (${fmt(G.acc.w.all)}), Black ${letter(G.acc.b.all)} (${fmt(G.acc.b.all)}).</p>` : ''}
    <div class="row">${tour.over ? '<button class="primary" data-act="t-end">See the report</button><button data-act="t-again">Play again</button>' : '<button class="primary" data-act="t-on">Continue</button>'}${bad && !theirs && n.bestSan ? '<button data-act="best">Show me on the board</button>' : ''}${reply ? '<button data-act="reply">Show me on the board</button>' : ''}</div>`;
}
function nav(k) {
  if (k === 'flip') { flip = !flip; return drawBoard(); }
  if (view !== 'game' || drill) return;
  if (line) {
    if (k === 'prev') { line.moves.pop(); if (!line.moves.length) return go(ply); return refreshLine(); }
    if (k !== 'next') leaveLine(); else return;
  }
  if (k === 'first') go(0); if (k === 'prev') go(ply - 1); if (k === 'next') go(ply + 1); if (k === 'last') go(G.moves.length);
  if (k === 'bad') {
    const bad = i => SERIOUS.has(G.review[i].grade) && (!G.me || G.moves[i].color === G.me), all = G.moves.map((_, i) => i).filter(bad);
    const n = all.find(i => i + 1 > ply) ?? all[0]; if (n !== undefined) go(n + 1);
  }
}
$('controls').onclick = e => { const b = e.target.closest('[data-nav]'); if (b) nav(b.dataset.nav); };
addEventListener('keydown', e => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey || view !== 'game') return;
  if (e.key === ' ' && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'SUMMARY') { e.preventDefault(); return togglePlay(); }
  const k = { ArrowLeft: 'prev', ArrowRight: 'next', ArrowUp: 'first', ArrowDown: 'last', f: 'flip', n: 'bad' }[e.key];
  if (k) { e.preventDefault(); nav(k); }
});

/* ---------- Drawing the review ---------- */
function show(v) {
  view = v; document.body.className = v;
  $('home').hidden = v !== 'home'; $('busy').hidden = v !== 'busy'; $('review').hidden = v !== 'game'; $('trends').hidden = v !== 'trends'; $('match').hidden = v !== 'match'; $('btn-match').hidden = v === 'busy'; $('btn-trends').hidden = $('btn-user').hidden = v === 'busy' || v === 'welcome'; $('btn-new').hidden = v === 'welcome'; $('welcome').hidden = v !== 'welcome';
  $('graph').hidden = $('btn-export').hidden = $('controls').hidden = v !== 'game'; $('btn-sound').hidden = v !== 'game' && v !== 'match';
  if (v !== 'match') foeStop();
}
function draw() {
  drawBoard(); if (view !== 'game') return;
  drawCoach(); drawGraph(); drawKeys();
  $('controls').querySelectorAll('button,select').forEach(b => { b.disabled = !!drill && b.dataset.nav !== 'flip'; });
}
function linesHtml(ev, fen) {
  return ev.lines.map((l, i) => l.pv.length ? `<button class="ln" data-line="${i}"><b>${showScore(l, turnOf(fen))}</b><span>${h(lineSan(fen, l.pv))}</span></button>` : '').join('');
}
function drawCoach() {
  const c = $('coach');
  c.classList.toggle('stop', !!tour?.paused);
  if (drill) return drawDrill();
  if (tour?.paused && !line) return drawStop();
  if (line) {
    const from = ply ? label(G.moves[ply - 1]) : 'the start', fen = curFen();
    const over = finalEval(fen), before = G.evals[ply].lines[0];
    let verdict = 'Thinking…';
    if (over) verdict = over.lines[0].mate === 0 ? 'Checkmate.' : 'The game would be drawn here.';
    else if (live) {
      const me = line.moves[0].color, w = turnOf(fen) === me ? winPct(live.lines[0]) : 100 - winPct(live.lines[0]);
      verdict = `${SIDE[me]} is ${standing(w)} here, compared with ${standing(winPct(before))} with best play before trying this.`;
    }
    c.innerHTML = `<h2>${line.shown ? 'What could have happened' : 'Your idea'}</h2><p>After ${h(from)}: <b>${h(lineSan(fenAt(ply), line.moves.map(m => m.lan), 40))}</b></p><p>${verdict}</p>${live && !over ? linesHtml(live, fen) : ''}<div class="row">${tour ? '<button class="primary" data-act="t-on">Continue the game</button><button data-act="t-note">Back to the note</button>' : '<button class="primary" data-act="back">Back to the game</button>'}<button data-act="undo">Undo move</button></div>`;
    return;
  }
  if (!ply) {
    c.innerHTML = `<h2>${h(G.opening ? G.opening.slice(4) : 'Starting position')}</h2><p>Step through with the arrow keys, or click any move. Drag a piece at any point to test your own idea.</p><div class="row">${drillList(G.me).length ? '<button class="primary" data-act="drill">Practice the mistakes</button>' : ''}<button data-act="next">First move</button></div>`;
    return;
  }
  const i = ply - 1, m = G.moves[i], r = G.review[i], n = G.notes[i], bad = BAD.has(r.grade);
  const mine = !G.me || G.me === m.color;
  c.innerHTML = `<h2>${badge(r.grade)} ${h(label(m))} <small>${GRADES[r.grade].name}</small></h2>
    <p>${h(n.text.join(' '))}</p>
    ${ply === G.moves.length && ending(G) ? `<p><b>${endText(ending(G))}</b></p>` : ''}
    ${!r.isBest && n.bestSan && r.grade !== 'book' ? `<p><b>Best was ${h(n.bestSan)}.</b> ${n.bestWhy.length ? h(sayWhy(n.bestWhy)) : 'Play could continue ' + h(n.bestLine) + '.'}</p>` : ''}
    ${n.tip && mine ? `<p class="tipline">${h(n.tip)}</p>` : ''}
    ${tour ? '' : `<div class="row">${!r.isBest && n.bestSan ? '<button data-act="best">Show the best line</button>' : ''}${bad && n.replyLine ? '<button data-act="reply">Show what goes wrong</button>' : ''}</div>`}
    <details ${store.get('lines', false) ? 'open' : ''}><summary>Top choices instead of ${h(m.san)}</summary>${linesHtml(G.evals[i], m.before)}</details>`;
  if (c.querySelector('details')) c.querySelector('details').ontoggle = e => store.set('lines', e.target.open);
}
$('coach').onclick = e => {
  const l = e.target.closest('[data-line]'), a = e.target.closest('[data-act]')?.dataset.act;
  if (l) {
    if (line) { const ch = new Chess(curFen()), mv = live?.lines[l.dataset.line]?.pv[0]; if (mv) { line.moves.push(ch.move(lanMove(mv))); refreshLine(); } }
    else playLine(G.evals[ply - 1].lines[l.dataset.line].pv.slice(0, 1), ply - 1);
  }
  if (a === 'back') go(ply);
  if (a === 'undo') nav('prev');
  if (a === 'next') go(ply + 1);
  if (a === 'best') stepLine(G.evals[ply - 1].lines[0].pv.slice(0, 6), ply - 1);
  if (a === 'reply') stepLine(G.evals[ply].lines[0].pv.slice(0, 6), ply);
  if (a === 'drill') startDrill();
  if (a === 't-on') tourOn();
  if (a === 't-note') { go(tour.at, true); }
  if (a === 't-again') { go(0); togglePlay(); }
  if (a === 't-end') { go(ply); $('report').scrollIntoView({ block: 'nearest' }); }
  if (a?.startsWith('d-')) drillAct(a.slice(2));
};
/* Plays a short line out on the board, one move at a time. */
function stepLine(lans, base) {
  let k = 1; playLine(lans.slice(0, k), base); line.shown = true; drawCoach();
  const t = setInterval(() => { if (!line || line.moves.length !== k || ply !== base || k >= lans.length) return clearInterval(t); line.moves.push(new Chess(curFen()).move(lanMove(lans[k++]))); if (k === lans.length) refreshLine(); else { live = null; liveSeq++; drawBoard(); drawCoach(); } }, 1000);
}
/* Every move as a scoresheet; only the ones that stand out carry a badge. */
function drawKeys() {
  const key = i => { const g = G.review[i]?.grade; return BAD.has(g) || ['brilliant', 'great', 'tricky'].includes(g) || G.notes[i]?.tag === 'mateMissed'; };
  const cell = i => { const m = G.moves[i]; return m ? `<button data-ply="${i + 1}" class="${key(i) ? '' : 'plain'}" ${i + 1 === ply && !line ? 'aria-current="true"' : ''}>${key(i) ? badge(G.review[i].grade) : ''}${h(m.san)}</button>` : '<span></span>'; };
  let out = '';
  for (let i = G.moves[0].color === 'w' ? 0 : -1; i < G.moves.length; i += 2)
    out += `<div class="krow"><span>${(G.moves[i] || G.moves[i + 1]).before.split(' ')[5]}.</span>${cell(i)}${cell(i + 1)}</div>`;
  const top = $('keylist')?.scrollTop || 0;
  $('keys').innerHTML = `<h3>Moves</h3><div id="keylist">${out}</div>`;
  /* Keep the current move visible by scrolling the list only, never the page. */
  const box = $('keylist'), row = box.querySelector('[aria-current]')?.closest('.krow'); box.scrollTop = ply ? top : 0;
  if (row) { const y = row.getBoundingClientRect().top - box.getBoundingClientRect().top; if (y < 0 || y > box.clientHeight - row.offsetHeight) box.scrollTop += y - box.clientHeight / 2; }
}
$('right').addEventListener('click', e => { const b = e.target.closest('[data-ply]'); if (b && !drill) go(+b.dataset.ply); });
function chip(i) { return `<button data-ply="${i + 1}">${badge(G.review[i].grade)}${h(label(G.moves[i]))}</button>`; }
function drawReport() {
  const count = (c, g) => G.moves.filter((m, i) => m.color === c && G.review[i].grade === g).length;
  const name = c => { const n = G.headers?.[c === 'w' ? 'White' : 'Black']; return n && n !== '?' ? n : SIDE[c]; };
  const card = c => `<div class="score ${G.me === c ? 'you' : ''}">${h(name(c))}${G.me === c ? ' (you)' : ''}<strong>${letter(G.acc[c].all)}</strong><span>${G.acc[c].all == null ? '' : G.acc[c].all.toFixed(1) + '% accuracy'}</span></div>`;
  const ls = lessons(G.moves, G.review, G.notes, G.me);
  const turning = G.moves.map((_, i) => i).filter(i => G.review[i].loss >= 10).sort((a, b) => G.review[b].loss - G.review[a].loss).slice(0, 4).sort((a, b) => a - b);
  const nd = drillList(G.me).length;
  $('report').innerHTML = `<div class="scores">${card('w')}${card('b')}</div>
    ${turning.length ? `<h3>Turning points</h3><div class="chips" style="margin-bottom:22px">${turning.map(chip).join('')}</div>` : ''}
    <h3>What to work on${G.me ? '' : ' (both sides)'}</h3>
    ${ls.length ? ls.map(l => `<div class="lesson"><h4>${LESSONS[l.tag][0]}</h4><p>${LESSONS[l.tag][1]}</p><div class="chips">${l.plies.slice(0, 5).map(chip).join('')}</div></div>`).join('') : '<p>No clear errors here. Try the Deep setting, or a game against a stronger opponent.</p>'}
    ${nd ? `<p><button class="primary" id="drillbtn">Practice ${nd === 1 ? 'this mistake' : `these ${nd} mistakes`}</button></p>` : ''}
    <h3 style="margin-top:22px">Move grades</h3>
    <table><thead><tr><th></th><th>White</th><th>Black</th></tr></thead><tbody>${Object.keys(GRADES).filter(g => count('w', g) + count('b', g)).map(g => `<tr><td>${badge(g)}${GRADES[g].name}</td><td>${count('w', g)}</td><td>${count('b', g)}</td></tr>`).join('')}</tbody></table>
    <h3>Accuracy by phase</h3>
    <table><thead><tr><th></th><th>White</th><th>Black</th></tr></thead><tbody>${['opening', 'middlegame', 'endgame'].filter(p => G.acc.w.phases[p] != null || G.acc.b.phases[p] != null).map(p => `<tr><td>${cap(p)}</td><td>${fmt(G.acc.w.phases[p])}</td><td>${fmt(G.acc.b.phases[p])}</td></tr>`).join('')}</tbody></table>
    <label class="note">Give advice for <select id="mesel" style="width:auto"><option value="">both sides</option><option value="w">White</option><option value="b">Black</option></select></label>`;
  $('mesel').value = G.me || '';
  $('mesel').onchange = e => { G.me = e.target.value || null; if (G.me) flip = G.me === 'b'; derive(); save(); drawReport(); draw(); };
  if (nd) $('drillbtn').onclick = startDrill;
}

/* ---------- Winning-chances graph ---------- */
function whiteShare(i) { const t = i < G.moves.length ? G.moves[i].color : other(G.moves[i - 1].color), p = winPct(G.evals[i].lines[0]); return t === 'w' ? p : 100 - p; }
function drawGraph() {
  const svg = $('graphsvg'), W = svg.clientWidth || 600, H = 92, n = G.moves.length;
  const X = i => i / n * (W - 12) + 6, Y = i => H - 5 - whiteShare(i) / 100 * (H - 10);
  const pts = Array.from({ length: n + 1 }, (_, i) => `${X(i).toFixed(1)} ${Y(i).toFixed(1)}`).join('L');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<path d="M6 ${H}L${pts}L${W - 6} ${H}Z" fill="#f1e7da"/><line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#9a8570" stroke-width="1"/>`
    + `<line x1="${X(ply)}" x2="${X(ply)}" y1="0" y2="${H}" stroke="#2f69ad" stroke-width="2"/>`
    + G.review.map((r, i) => SERIOUS.has(r.grade) || PRAISE.has(r.grade) ? `<circle cx="${X(i + 1)}" cy="${Y(i + 1)}" r="4.5" fill="var(--${r.grade})" stroke="#fff" stroke-width="2"/>` : '').join('')
    + `<line id="cross" y1="0" y2="${H}" stroke="#9a8570" stroke-dasharray="3 3" visibility="hidden"/>`;
  svg.X = X;
}
const graphPly = e => { const b = $('graphsvg').getBoundingClientRect(); return Math.max(0, Math.min(G.moves.length, Math.round((e.clientX - b.left - 6) / (b.width - 12) * G.moves.length))); };
$('graphsvg').addEventListener('pointermove', e => {
  if (drill) return; const p = graphPly(e), x = $('graphsvg').X(p), t = $('tip'), c = $('cross'), W = $('graphsvg').clientWidth;
  c.setAttribute('x1', x); c.setAttribute('x2', x); c.setAttribute('visibility', 'visible');
  t.textContent = (p ? `${label(G.moves[p - 1])}, ${GRADES[G.review[p - 1].grade].name.toLowerCase()}` : 'Start') + `: White ${whiteShare(p).toFixed(0)}%`;
  t.hidden = false; const half = t.offsetWidth / 2; t.style.left = Math.max(half, Math.min(W - half, x)) + 'px';
});
$('graphsvg').addEventListener('pointerleave', () => { $('tip').hidden = true; $('cross')?.setAttribute('visibility', 'hidden'); });
$('graphsvg').addEventListener('click', e => { if (!drill) go(graphPly(e)); });
const resized = new ResizeObserver(() => { if (view === 'game') drawGraph(); }); resized.observe($('graph'));

/* ---------- Practice ---------- */
const drillList = me => G.moves.map((_, i) => i).filter(i => SERIOUS.has(G.review[i].grade) && (!me || G.moves[i].color === me));
function startDrill() { stopTour(); drill = { list: drillList(G.me), at: 0, solved: 0 }; loadDrill(); $('coach').scrollIntoView({ block: 'nearest' }); }
function loadDrill() {
  leaveLine(); sel = null; const i = drill.list[drill.at];
  Object.assign(drill, { hint: null, reveal: false, done: false, missed: false, msg: '' });
  ply = i; flip = G.moves[i].color === 'b'; draw();
}
function drawDrill() {
  const d = drill, c = $('coach');
  if (d.over) { c.innerHTML = `<h2>Practice finished</h2><p>You found ${d.solved} of ${d.list.length} without help.</p><div class="row"><button class="primary" data-act="d-exit">Back to the report</button><button data-act="d-again">Practice again</button></div>`; return; }
  const m = G.moves[d.list[d.at]];
  c.innerHTML = `<h2>Find a better move <small>${d.at + 1} of ${d.list.length}</small></h2><p>${SIDE[m.color]} to move. In the game, ${h(label(m))} was a ${GRADES[G.review[d.list[d.at]].grade].name.toLowerCase()}. Play something stronger on the board.</p>
    ${d.msg ? `<p><b>${h(d.msg)}</b></p>` : ''}<div class="row">${d.done ? `<button class="primary" data-act="d-next">${d.at + 1 < d.list.length ? 'Next position' : 'Finish'}</button>` : '<button data-act="d-hint">Hint</button><button data-act="d-show">Show answer</button>'}<button data-act="d-exit">Stop practice</button></div>`;
}
async function drillMove(m) {
  const d = drill, i = d.list[d.at], best = G.evals[i].lines[0], n = G.notes[i];
  const why = n.bestWhy.length ? ' ' + sayWhy(n.bestWhy) : '';
  line = { moves: [m] }; live = null; d.busy = true; d.done = true; d.msg = 'Checking…'; draw();
  const win = t => { if (!d.missed) d.solved++; d.msg = t; d.done = true; };
  if (m.lan === best.pv[0]) win(`${m.san} is the best move.${why}`);
  else {
    let r; try { r = finalEval(m.after) || await ask(posCmd(G.startFen, [...G.moves.slice(0, i).map(x => x.lan), m.lan]), 16, 2500); } catch { r = null; }
    if (drill !== d || d.list[d.at] !== i || !line) return;
    const loss = r?.lines[0] ? winPct(best) - (100 - winPct(r.lines[0])) : 100;
    if (loss < 5) win(`${m.san} is strong too. The engine slightly prefers ${n.bestSan}.`);
    else { const re = r?.lines[0]?.pv.length ? lineSan(m.after, r.lines[0].pv, 1) : ''; d.missed = true; d.done = false; d.msg = `Not ${m.san}${re ? `, because of ${re}` : ''}. Try again.`; leaveLine(); }
  }
  draw();
}
function drillAct(a) {
  const d = drill, best = G.evals[ply].lines[0].pv[0];
  if (a === 'hint') { d.hint = best.slice(0, 2); d.missed = true; d.msg = 'Look at the highlighted piece.'; draw(); }
  if (a === 'show') { const n = G.notes[d.list[d.at]]; d.reveal = d.done = d.missed = true; d.msg = `The best move is ${n.bestSan}. ${n.bestWhy.length ? sayWhy(n.bestWhy) : ''}`; draw(); }
  if (a === 'next') { if (++d.at < d.list.length) loadDrill(); else { d.over = d.done = true; leaveLine(); draw(); } }
  if (a === 'again') startDrill();
  if (a === 'exit') { drill = null; flip = G.me === 'b'; go(0); }
}

/* ---------- Playing a game: against the engine, or two people on one screen ---------- */
/* The engine's own weakest setting still beats most beginners, so the first levels also play some moves at random.
   Ratings are approximate, on Stockfish's own scale: 1500 to 2500 are its UCI_Elo setting, the first three were
   measured with a few hundred quick games between neighboring levels, tied to its 1320 setting.
   known: how many of its own moves it knows by heart once the chosen opening is on the board.
   slack: how much worse than the best known move, in points of winning chance, it may choose. */
const LEVELS = [
  { name: 'Beginner', rating: '400', about: 'Many mistakes', random: .4, skill: 0, depth: 1, known: 0, slack: 10 },
  { name: 'Easy', rating: '700', about: 'Frequent mistakes', random: .2, skill: 0, depth: 2, known: 1, slack: 10 },
  { name: 'Casual', rating: '1150', about: 'Some mistakes', random: .07, skill: 1, depth: 4, known: 2, slack: 8 },
  { name: 'Medium', rating: '1500', about: 'Plays sensibly', elo: 1500, depth: 12, ms: 400, known: 4, slack: 6 },
  { name: 'Hard', rating: '1950', about: 'Strong club player', elo: 1950, depth: 16, ms: 600, known: 7, slack: 4 },
  { name: 'Expert', rating: '2500', about: 'Rarely slips', elo: 2500, depth: 20, ms: 900, known: 12, slack: 2.5 },
  { name: 'Maximum', rating: '3000+', about: 'Full strength', depth: 40, ms: 1500, known: 99, slack: 1.5 },
];
let P = null;    // {mode, level, me, op, off, headers, startFen, moves, result, over, how, turn}
let foe = null, foeSeq = 0, matchTimer = 0;
$('m-levels').innerHTML = LEVELS.map((l, i) => `<label><input type="radio" name="level" value="${i}"><span>${l.name} <b>${l.rating}</b><small>${l.about}</small></span></label>`).join('');
function foeStop() { foeSeq++; foe?.quit(); foe = null; clearTimeout(matchTimer); }
const foeSet = (k, v) => foe.w.postMessage(`setoption name ${k} value ${v}`);
function foeWake(L) {
  if (foe) return; foe = new Engine();
  foeSet('MultiPV', 1); if (L.skill != null) foeSet('Skill Level', L.skill); if (L.elo) { foeSet('UCI_LimitStrength', true); foeSet('UCI_Elo', L.elo); }
}
/* The chosen opening's move here, or nothing when it has none worth playing. */
async function bookMove(L, moves, op) {
  const o = openingMoves(op, moves, L.known); if (!o) return null;
  if (o.go) return o.go;
  foeWake(L); const e = foe, pos = posCmd(DEFAULT_FEN, moves.map(m => m.lan)), list = o.try ? [o.try] : Object.keys(o.pick);
  const top = (await e.run(pos, 12, 250)).lines[0]; foeSet('MultiPV', Math.min(5, list.length));
  const seen = (await e.run(pos, 12, 250, null, list)).lines.map(l => [l.pv[0], winPct(l)]).sort((a, b) => b[1] - a[1]); foeSet('MultiPV', 1);
  if (!top || !seen.length || winPct(top) - seen[0][1] > 8) return null; // there is something clearly better to do
  const ok = seen.filter(x => seen[0][1] - x[1] <= L.slack).map(([m]) => [m, o.pick ? Math.sqrt(o.pick[m]) : 1]);
  let r = Math.random() * ok.reduce((s, x) => s + x[1], 0); return (ok.find(x => (r -= x[1]) < 0) || ok[0])[0];
}
async function foeMove(level, moves, op) {
  const L = LEVELS[level], fen = moves.at(-1)?.after || DEFAULT_FEN, legal = new Chess(fen).moves({ verbose: true });
  const known = op && await bookMove(L, moves, op); if (known) return known;
  if (L.random && Math.random() < L.random) return legal[Math.floor(Math.random() * legal.length)].lan;
  foeWake(L); const e = foe; await e.run(posCmd(DEFAULT_FEN, moves.map(m => m.lan)), L.depth, L.ms || 300);
  return legal.some(m => m.lan === e.best) ? e.best : legal[0].lan;
}
function matchStart(e) {
  e.preventDefault(); const mode = radio('mode'), level = +radio('level'), side = radio('side'), me = mode === 'local' ? null : side === 'r' ? 'wb'[Math.floor(Math.random() * 2)] : side;
  const foeName = `Computer, ${LEVELS[level].name}`, mine = user || 'You', d = new Date(), two = n => String(n).padStart(2, '0');
  store.set('play', { mode, level, side, turn: $('m-turn').checked, white: $('m-white').value.trim(), black: $('m-black').value.trim(), opw: $('m-opwsel').value, opb: $('m-opbsel').value });
  const [White, Black] = mode === 'local' ? [$('m-white').value.trim() || 'White', $('m-black').value.trim() || 'Black'] : me === 'w' ? [mine, foeName] : [foeName, mine];
  P = { mode, level, me, op: !me ? '' : $(me === 'w' ? 'm-opbsel' : 'm-opwsel').value, off: null, turn: mode === 'local' && $('m-turn').checked, startFen: DEFAULT_FEN, moves: [], result: '*', over: false, how: '', headers: { Event: mode === 'local' ? 'Two players' : 'Game against the computer', Date: `${d.getFullYear()}.${two(d.getMonth() + 1)}.${two(d.getDate())}`, White, Black } };
  if (me) P.headers[me === 'w' ? 'BlackElo' : 'WhiteElo'] = LEVELS[level].rating;
  openMatch();
}
$('m-setup').onsubmit = matchStart;
$('m-setup').onchange = () => { const local = radio('mode') === 'local'; $('m-engine').hidden = local; $('m-local').hidden = !local; drawOps(); if (!P) { flip = !local && radio('side') === 'b'; drawBoard(); } };
/* Openings to choose from depend on which side the computer gets. */
const opOf = id => OPENINGS.find(o => o.id === id);
for (const c of 'wb') {
  const list = OPENINGS.filter(o => o.side === c);
  $(`m-op${c}sel`).innerHTML = '<option value="">Any opening</option>' + [...new Set(list.map(o => o.group))].map(g => `<optgroup label="${g}">${list.filter(o => o.group === g).map(o => `<option value="${o.id}">${h(o.name)}</option>`).join('')}</optgroup>`).join('');
}
function drawOps() {
  const side = radio('side'); $('m-opw').hidden = side === 'w'; $('m-opb').hidden = side === 'b';
  const on = [side !== 'w' && opOf($('m-opwsel').value), side !== 'b' && opOf($('m-opbsel').value)].filter(Boolean);
  const num = l => l.map((s, i) => (i % 2 ? '' : `${i / 2 + 1}. `) + s).join(' ');
  $('m-opnote').textContent = on.length ? on.map(o => `${o.name}: ${num(o.line)}.`).join(' ') + ' The difficulty sets how well it knows the opening. If your moves lead somewhere else, it plays on without it.' : 'Pick one to practice against it.';
}
$('btn-match').onclick = () => { if (view !== 'match') openMatch(); };
function openMatch() {
  stopTour(); drill = null; leaveLine(); sel = null; $('promo').hidden = true; prevFen = ''; prevLast = null;
  P ||= matchLoad(); show('match');
  $('btn-user').textContent ||= 'Choose username'; // when coming straight from the start page
  if (!P) {
    const s = store.get('play', {}); setRadio('mode', s.mode || 'engine'); setRadio('level', LEVELS[s.level] ? s.level : 2); setRadio('side', s.side || 'w'); $('m-turn').checked = !!s.turn; $('m-white').value = s.white || ''; $('m-black').value = s.black || ''; for (const c of 'wb') $(`m-op${c}sel`).value = opOf(s['op' + c])?.id || '';
    $('m-setup').onchange();
  } else flip = P.mode === 'engine' ? P.me === 'b' : P.turn && turnOf(curFen()) === 'b';
  drawMatch(); scrollTo(0, 0); foeTurn();
}
/* An unfinished game survives closing the page. */
function matchSave() { store.set('match', P && !P.over ? { mode: P.mode, level: P.level, me: P.me, op: P.op, off: P.off, turn: P.turn, headers: P.headers, lans: P.moves.map(m => m.lan) } : null); }
function matchLoad() {
  const s = store.get('match', null); if (!s?.lans || !LEVELS[s.level]) return null;
  const p = playGame({ headers: s.headers, tokens: s.lans.map(t => ({ raw: t, t })), result: '*' }); if (p.error) return null;
  return { mode: s.mode, level: s.level, me: s.me, op: opOf(s.op) ? s.op : '', off: s.off ?? null, turn: s.turn, headers: s.headers, startFen: DEFAULT_FEN, moves: p.moves, result: '*', over: false, how: '' };
}
function matchMove(m) {
  P.moves.push({ san: m.san, lan: m.lan, color: m.color, piece: m.piece, captured: m.captured, promotion: m.promotion, from: m.from, to: m.to, before: m.before, after: m.after });
  const ch = new Chess(); for (const x of P.moves) ch.move(lanMove(x.lan)); // the whole game, so repetition is seen
  if (ch.isCheckmate()) matchEnd(m.color === 'w' ? '1-0' : '0-1', 'by checkmate');
  else if (ch.isStalemate()) matchEnd('1/2-1/2', 'by stalemate');
  else if (ch.isInsufficientMaterial()) matchEnd('1/2-1/2', 'because neither side can checkmate');
  else if (ch.isThreefoldRepetition()) matchEnd('1/2-1/2', 'because the position came up three times');
  else if (ch.isDraw()) matchEnd('1/2-1/2', 'after 50 moves without a capture or pawn move');
  matchSave(); drawMatch(); if (P.over) return;
  if (P.turn) { clearTimeout(matchTimer); matchTimer = setTimeout(() => { if (view === 'match' && P?.turn && !P.over) { sel = null; flip = turnOf(curFen()) === 'b'; drawBoard(); } }, 550); }
  foeTurn();
}
function matchEnd(result, how) { Object.assign(P, { result, how, over: true }); P.headers.Result = result; foeStop(); matchSave(); }
async function foeTurn() {
  if (!P || P.over || P.mode !== 'engine' || turnOf(curFen()) === P.me) return;
  const p = P, seq = ++foeSeq, wait = new Promise(r => setTimeout(r, 550)); // lets your own move land first
  try {
    const op = opOf(p.op), lan = await foeMove(p.level, p.moves, op); await wait;
    if (P !== p || seq !== foeSeq || view !== 'match') return;
    /* Before the opening is reached, having no move for it means the game went another way. */
    if (op) p.off = openingAge(op, p.moves) < 0 && !openingMoves(op, p.moves, 1) ? p.off ?? p.moves.length : null;
    matchMove(new Chess(curFen()).move(lanMove(lan)));
  } catch (e) { if (e.message !== 'cancelled' && P === p && seq === foeSeq) { foe = null; $('m-status').innerHTML = `<h2>The computer could not move</h2><p>${h(e.message)}</p>`; } }
}
function opLine() {
  const op = P.mode === 'engine' && opOf(P.op); if (!op) return '';
  const name = openingName(P.moves, BOOK), in_ = openingAge(op, P.moves) >= 0;
  return `<p class="note">${in_ ? `Opening: ${h(isOf(op, name) ? name.slice(4) : op.name)}.` : P.off != null ? `The game went away from the ${h(op.name)}, so the computer is choosing its own moves.` : `The computer is heading for the ${h(op.name)}.`}</p>`;
}
function drawMatch() {
  document.body.classList.toggle('setup', !P); $('m-setup').hidden = !!P; $('m-game').hidden = !P; drawBoard(); if (!P) return;
  const t = turnOf(curFen()), mine = P.mode === 'local' || t === P.me, name = c => P.headers[c === 'w' ? 'White' : 'Black'], check = new Chess(curFen()).isCheck();
  const win = P.result === '1-0' ? 'w' : P.result === '0-1' ? 'b' : null, side = c => (name(c) === SIDE[c] ? SIDE[c] : `${name(c)} (${SIDE[c]})`);
  const title = !P.over ? (P.mode === 'local' ? `${side(t)} to move` : mine ? 'Your move' : 'Computer is thinking…') : !win ? 'Draw' : P.mode === 'local' ? `${side(win)} wins` : win === P.me ? 'You win' : 'Computer wins';
  $('m-status').innerHTML = `<h2>${h(title)}</h2><p>${P.over ? `The game ended ${h(P.how)}.` : check ? 'Check!' : P.mode === 'engine' ? `You have ${SIDE[P.me]}, against ${LEVELS[P.level].name} (rated about ${LEVELS[P.level].rating}).` : ''}</p>${P.over ? '' : opLine()}`;
  const back = P.mode === 'local' ? P.moves.length : P.moves.some(m => m.color === P.me);
  $('m-acts').innerHTML = P.over ? `${P.moves.length ? '<button class="primary" data-m="analyze">Analyze this game</button>' : ''}<button data-m="again">Play again</button><button data-m="new">Change settings</button>`
    : `<button data-m="back"${back ? '' : ' disabled'}>Take back</button><button data-m="flip">Flip</button>${P.mode === 'local' ? '<button data-m="draw">Agree to a draw</button>' : ''}<button data-m="resign">Resign</button>`;
  let out = ''; for (let i = 0; i < P.moves.length; i += 2) out += `<div><i>${i / 2 + 1}.</i><span>${h(P.moves[i].san)}</span><span>${h(P.moves[i + 1]?.san || '')}</span></div>`;
  $('m-moves').innerHTML = out || '<p class="note">No moves yet.</p>'; $('m-moves').scrollTop = 1e6;
}
$('m-acts').onclick = async e => {
  const b = e.target.closest('[data-m]'), a = b?.dataset.m; if (!a) return;
  if (a === 'flip') { flip = !flip; drawBoard(); }
  if (a === 'back') { foeStop(); sel = null; $('promo').hidden = true; P.moves.pop(); if (P.mode === 'engine') { while (turnOf(curFen()) !== P.me) P.moves.pop(); if (P.off >= P.moves.length) P.off = null; } if (P.turn) flip = turnOf(curFen()) === 'b'; matchSave(); drawMatch(); }
  if (a === 'draw' || a === 'resign') { /* asks once more, so a stray click does not end the game */
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = a === 'draw' ? 'Yes, draw' : 'Yes, resign'; b.classList.add('primary'); return; }
    const loser = P.mode === 'engine' ? P.me : turnOf(curFen()); sel = null; $('promo').hidden = true;
    if (a === 'draw') matchEnd('1/2-1/2', 'by agreement'); else { P.headers.Termination = `${P.headers[loser === 'w' ? 'Black' : 'White']} won by resignation`; matchEnd(loser === 'w' ? '0-1' : '1-0', 'by resignation'); }
    drawMatch();
  }
  if (a === 'new') { P = null; openMatch(); }
  if (a === 'again') { const p = P, H = { ...p.headers }; delete H.Result; delete H.Termination; P = { ...p, headers: H, moves: [], result: '*', over: false, how: '', off: null }; openMatch(); }
  if (a === 'analyze') { const p = P; await start({ moves: p.moves, startFen: p.startFen, error: '', headers: p.headers, result: p.result, src: 'pgn' }, p.me || whoAmI(p.headers) || null, +radio('depth')); if (view === 'game' && P === p) P = null; }
};

/* ---------- Home: reading a game ---------- */
const radio = n => document.querySelector(`input[name=${n}]:checked`).value;
const setRadio = (n, v) => { const el = document.querySelector(`input[name=${n}][value="${v}"]`); if (el) el.checked = true; };
const HELP = $('status').textContent;
function readInput() {
  games = readGames($('pgn').value);
  $('pickwrap').hidden = games.length < 2;
  if (games.length > 1) $('pick').innerHTML = games.map((g, i) => `<option value="${i}">${h(gameTitle(g.headers) || 'Game ' + (i + 1))}${g.headers.Date || g.headers.UTCDate ? ', ' + h(g.headers.Date || g.headers.UTCDate) : ''}</option>`).join('');
  choose(0);
}
const gameTitle = H => (H?.White && H.White !== '?' ? `${H.White} vs ${H.Black || '?'}` : '');
function choose(i) {
  parsed = games[i] ? playGame(games[i]) : null; if (parsed) parsed.src = 'pgn';
  const s = $('status'), n = parsed?.moves.length || 0;
  s.className = parsed?.error || ($('pgn').value.trim() && !n) ? 'bad' : '';
  if (!$('pgn').value.trim()) s.textContent = HELP;
  else if (!n) s.textContent = parsed?.error || 'No chess moves found in that text.';
  else if (parsed.error) s.textContent = `${parsed.error} You can fix it above, or analyze the ${n} moves before it.`.replace('the 1 moves', 'the 1 move');
  else { const f = Math.ceil(n / 2), op = openingName(parsed.moves, BOOK); s.textContent = `Read ${f} move${f > 1 ? 's' : ''}${op ? ': ' + op.slice(4) : ''}. Press Enter to analyze.`; }
  $('go').disabled = !n; $('go').textContent = parsed?.error && n ? 'Analyze up to the error' : 'Analyze game';
  if (n) { const me = whoAmI(parsed.headers); if (me) setRadio('me', me); }
  fillDetails(); flip = radio('me') === 'b'; drawBoard();
}
/* Who played, ratings, date and result: filled in from the PGN, and editable when it lacks them. */
const D = { 'd-white': 'White', 'd-black': 'Black', 'd-welo': 'WhiteElo', 'd-belo': 'BlackElo' };
const real = v => (v && !/^[?.\-]+$/.test(v) ? v : '');
function fillDetails() {
  const on = !!parsed?.moves.length; $('details').hidden = !on; $('home').classList.toggle('filling', on); if (!on) return;
  const H = parsed.headers; for (const [id, k] of Object.entries(D)) $(id).value = real(H[k]);
  const d = H.UTCDate || H.Date || ''; $('d-date').value = /^\d{4}\.\d\d\.\d\d$/.test(d) ? d.replace(/\./g, '-') : '';
  $('d-result').value = ['1-0', '0-1', '1/2-1/2'].includes(parsed.result) ? parsed.result : '*'; detailNote();
}
function detailNote() {
  const me = whoAmI(parsed.headers), other = known().find(n => !sameName(n, user) && [parsed.headers.White, parsed.headers.Black].some(x => x && sameName(x, n)));
  $('d-note').textContent = me ? `You are ${SIDE[me]} here. This will be saved to ${user}.` : user && other ? `This looks like a game by ${other}, so it will be saved there.` : user ? `${user} is not one of the players, so it is saved without an account.` : '';
}
$('details').onchange = e => {
  const id = e.target.id, H = parsed.headers, v = e.target.value.trim();
  if (D[id]) { if (v) H[D[id]] = v; else delete H[D[id]]; }
  if (id === 'd-date') { delete H.UTCDate; delete H.UTCTime; if (v) H.Date = v.replace(/-/g, '.'); else delete H.Date; }
  if (id === 'd-result') { parsed.result = v; H.Result = v; }
  const me = whoAmI(H); if (me && (id === 'd-white' || id === 'd-black')) { setRadio('me', me); flip = me === 'b'; }
  detailNote(); drawBoard();
};
function whoAmI(H) { const u = user.toLowerCase(); return !u || !H ? '' : H.White?.toLowerCase() === u ? 'w' : H.Black?.toLowerCase() === u ? 'b' : ''; }
$('pgn').oninput = readInput;
/* Enter analyzes, from the game box or any detail box. Shift+Enter still makes a new line. */
$('pastebox').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !e.target.matches('#pgn, #details input')) return;
  e.preventDefault(); if (e.repeat || $('go').disabled) return;
  e.target.blur(); // so a detail that was just typed is taken in first
  $('go').click();
});
$('pick').onchange = e => choose(+e.target.value);
$('seg-me').onchange = () => { flip = radio('me') === 'b'; drawBoard(); };
$('seg-depth').onchange = () => store.set('depth', radio('depth'));
$('btn-file').onclick = () => $('file').click();
$('file').onchange = e => { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ''; };
async function loadFile(f) { if (/\.json$/i.test(f.name)) { toHome(); return restore(f); } const t = await f.text(); toHome(); $('pgn').value = t; readInput(); }
addEventListener('dragover', e => { e.preventDefault(); if (e.dataTransfer.types.includes('Files')) document.body.classList.add('dropping'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', e => { document.body.classList.remove('dropping'); const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); if (view !== 'busy') loadFile(f); } });
$('btn-sample').onclick = () => {
  $('pgn').value = '[White "Sample player"]\n[Black "Opponent"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 d5 5. exd5 Nxd5 6. d3 Be7 7. Nxf7 Kxf7 8. Qf3+ Ke6 9. Nc3 Ncb4 10. O-O c6 11. d4 Kd7 12. dxe5 Kc7 13. Rd1 Be6 14. Nxd5+ Nxd5 15. Bxd5 cxd5 16. Bg5 Bxg5 17. c4 d4 18. Qxb7+ Kxb7 0-1';
  setRadio('me', 'w'); readInput();
};
$('go').onclick = () => start(parsed, radio('me') || null, +radio('depth'));
async function start(game, me, depth) {
  if (view === 'busy') return;
  show('busy'); runStart(game, me); $('bar').value = 0; $('busytxt').textContent = 'Starting the engine…'; scrollTo(0, 0);
  try {
    const evals = await analyze(game, depth, (d, n, ev) => runProgress(ev));
    await runFinish(); runStop();
    finish(game, evals, me); save(); open(); if (document.hidden) document.title = 'Analysis ready - Chess Analyzer';
  } catch (e) {
    runStop(); toHome(); if (e.message !== 'cancelled') { $('status').className = 'bad'; $('status').textContent = e.message; }
  }
}
$('cancel').onclick = () => { if (runner?.over) return runner.done(); if (batch) batch.stop = true; pool.forEach(e => e.quit()); };
function open() { stopTour(); drill = null; leaveLine(); sel = null; flip = G.me === 'b'; ply = 0; show('game'); drawReport(); draw(); scrollTo(0, 0); }
function toHome() { stopTour(); drill = null; leaveLine(); sel = null; show('home'); drawSaved(); drawBoard(); if (cc?.stale) drawGames(); }
$('btn-new').onclick = () => { if (view === 'busy') return $('cancel').click(); $('pgn').value = ''; setRadio('me', ''); toHome(); readInput(); $('pgn').focus(); };
$('btn-export').onclick = () => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([annotatedPgn(G)], { type: 'application/x-chess-pgn' }));
  a.download = (gameTitle(G.headers) || 'analyzed game').replace(/[^\w .-]+/g, '_') + '.pgn'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

/* ---------- Saved analyses (kept in this browser only) ---------- */
function save() {
  const rec = { id: G.id, me: G.me, headers: G.headers, result: G.result, src: G.src, cut: G.cut, startFen: G.startFen, lans: G.moves.map(m => m.lan), clks: clksOf(G.moves), evals: G.evals, acc: [G.acc.w.all, G.acc.b.all], opening: G.opening, sum: summarize(G.moves, G.review, G.notes, G.acc) };
  /* Chess.com's version of a game also replaces a pasted copy of it. */
  keep([rec, ...store.get('games', []).filter(x => x.id !== G.id && gameKey(x) !== gameKey(rec) && !(rec.src === 'chess.com' && samePasted(x, rec)))]);
}
function keep(list) {
  /* The newest games keep the engine's full output. Older ones keep everything but that, which is most of the size:
     they still count in the trends, and opening one analyzes it again. */
  let full = 100, all = list.slice(0, 3000).map((g, i) => (i < full ? g : light(g)));
  while (!store.set('games', all) && all.length > 1) {
    if (full > 5) { full = Math.floor(full * .7); all = all.map((g, i) => (i < full ? g : light(g))); }
    else all = all.slice(0, Math.ceil(all.length * .8) - (all.length < 5 ? 1 : 0));
  }
  return all.length;
}
function light(g) { if (!g.evals) return g; try { const { evals, ...rest } = g.sum ? g : summed(g); return rest; } catch { return g; } }
/* Each account sees its own games, plus those that belong to nobody on the list. */
function mineToSee(g) {
  const plays = n => [g.headers?.White, g.headers?.Black].some(x => x && sameName(x, n));
  return !user || plays(user) || !known().some(plays);
}
/* Swaps pasted games for Chess.com's version once it shows up. Returns nothing; saves only if something changed. */
function adopt(list) {
  let all = store.get('games', []), changed = false;
  const timeless = new Map(all.filter(g => !g.clks && g.src !== 'pgn' && linkNo(g.headers)).map(g => [linkNo(g.headers), g])); // saved before clocks were kept
  if (!timeless.size && !all.some(g => g.src === 'pgn' || (!g.src && !linkNo(g.headers)))) return;
  for (const g of c960(list)) {
    const old0 = timeless.get(gameNo(g.url || pgnTag(g.pgn, 'Link')));
    if (old0 && g.pgn.includes('[%clk')) {
      const ms = playGame(readGames(g.pgn)[0]).moves.slice(0, old0.lans.length); if (ms.length !== old0.lans.length || !ms.every((m, i) => m.lan === old0.lans[i])) continue;
      old0.clks = clksOf(ms); changed = true;
      if (G?.id === old0.id) { G.moves.forEach((m, i) => { if (ms[i].clk != null) m.clk = ms[i].clk; }); G.headers.TimeControl ??= pgnTag(g.pgn, 'TimeControl'); if (view === 'game') drawPlayers(); }
      continue;
    }
    const w = pgnTag(g.pgn, 'White').toLowerCase(), b = pgnTag(g.pgn, 'Black').toLowerCase();
    if (!all.some(x => x.src !== 'chess.com' && (x.headers?.White || '').trim().toLowerCase() === w && (x.headers?.Black || '').trim().toLowerCase() === b)) continue;
    const p = playGame(readGames(g.pgn)[0]); if (p.error) continue;
    const off = { headers: p.headers, result: p.result, lans: p.moves.map(m => m.lan), clks: clksOf(p.moves) }, i = all.findIndex(x => samePasted(x, off) === 'same'); if (i < 0) continue;
    const no = linkNo(off.headers), dup = no && all.some((x, k) => k !== i && x.src !== 'pgn' && linkNo(x.headers) === no), old = all[i];
    changed = true;
    if (dup) { all = all.filter((_, k) => k !== i); continue; }
    all[i] = overwrite(old, off);
    if (G?.id === old.id) { G.headers = off.headers; G.result = off.result; G.cut = false; G.src = 'chess.com'; G.moves.forEach((m, i) => { if (off.clks?.[i] != null) m.clk = off.clks[i]; }); if (view === 'game' && !drill) { drawReport(); draw(); } }
  }
  if (changed) { keep(all); if (view === 'home') drawSaved(); }
}
function drawSaved() {
  const every = store.get('games', []), all = every.filter(mineToSee); $('btn-backup').hidden = !every.length;
  $('saved').innerHTML = !all.length ? '<p class="note">Games you analyze are kept here.</p>' : all.map(g => {
    const a = g.me === 'b' ? g.acc[1] : g.me === 'w' ? g.acc[0] : null;
    return `<div class="item"><button data-open="${g.id}"><span><b>${h(gameTitle(g.headers) || g.opening.slice(4) || 'Game')}</b><small>${day(playedAt(g))}, ${Math.ceil(g.lans.length / 2)} moves</small></span><span class="r">${a == null ? `<small>${fmt(g.acc[0])} / ${fmt(g.acc[1])}</small>` : `<b>${letter(a)}</b><small>${fmt(a)}</small>`}</span></button><button class="del" data-del="${g.id}" aria-label="Delete this analysis">✕</button></div>`;
  }).join('');
}
$('saved').onclick = e => {
  const o = e.target.closest('[data-open]')?.dataset.open, d = e.target.closest('[data-del]')?.dataset.del, all = store.get('games', []);
  if (d) { store.set('games', all.filter(g => g.id != d)); drawSaved(); }
  if (o) openSaved(o);
};
const day = t => new Date(t).toLocaleDateString();
function unpack(g) {
  const p = playGame({ headers: { ...g.headers, ...(g.startFen !== DEFAULT_FEN ? { FEN: g.startFen } : {}) }, tokens: g.lans.map((t, i) => ({ raw: t, t, clk: g.clks?.[i] ?? undefined })), result: g.result });
  return { ...p, evals: g.evals, me: g.me, id: g.id, cut: g.cut, src: g.src };
}
/* A game saved before clocks were kept: its month is asked for once, and `adopt` fills the times in. */
const askedMonths = new Set();
async function fetchClock(g) {
  const H = g.headers || {}, d = /^(\d{4})\.(\d\d)/.exec(H.EndDate || H.UTCDate || H.Date || ''), who = [H.White, H.Black].find(n => n && sameName(n, user)) || H.White;
  if (g.clks || !d || !who || !/chess\.com\//.test(H.Link || '') || (H.TimeControl || '').includes('/') || !navigator.onLine) return;
  const url = `https://api.chess.com/pub/player/${encodeURIComponent(who.toLowerCase())}/games/${d[1]}/${d[2]}`; if (askedMonths.has(url)) return; askedMonths.add(url);
  try { adopt((await ccGet(url)).games || []); } catch {}
}
function openSaved(id, at) {
  const g = store.get('games', []).find(x => x.id == id); if (!g) return;
  if (!g.evals) return start({ ...unpack(g), error: g.cut ? 'cut' : '' }, g.me, +radio('depth')).then(() => { if (view === 'game' && at != null) go(at); });
  G = unpack(g); derive(); open(); if (at != null) go(at);
  fetchClock(g);
}

/* ---------- Backup ---------- */
$('btn-backup').onclick = () => {
  const all = store.get('games', []), a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'chess-analyzer', version: 1, games: all })], { type: 'application/json' }));
  const d = new Date(); a.download = `chess-analyzer-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  $('backuptxt').textContent = `Saved ${all.length} game${all.length > 1 ? 's' : ''} to your Downloads folder.`;
};
$('btn-restore').onclick = () => $('restorefile').click();
$('restorefile').onchange = e => { if (e.target.files[0]) restore(e.target.files[0]); e.target.value = ''; };
/* Accepts only records that really are complete analyses, and rebuilds them field by field. */
function checkRecord(g) {
  if (g && !g.evals && g.sum) return checkLight(g);
  if (!g || !Array.isArray(g.lans) || !g.lans.length || !Array.isArray(g.evals) || g.evals.length !== g.lans.length + 1 || !Number.isFinite(g.id)) return null;
  const num = x => Number.isFinite(x), line = l => l && (num(l.cp) || num(l.mate)) && Array.isArray(l.pv) && l.pv.every(x => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(x));
  if (!g.evals.every(e => Array.isArray(e?.lines) && e.lines.length && e.lines.every(line))) return null;
  const rec = { id: g.id, me: g.me === 'w' || g.me === 'b' ? g.me : null, headers: Object.fromEntries(Object.entries(g.headers || {}).map(([k, v]) => [k, String(v)])), result: String(g.result || ''), ...(g.src === 'pgn' || g.src === 'chess.com' ? { src: g.src } : {}), cut: !!g.cut, startFen: String(g.startFen), lans: g.lans.map(String), ...(Array.isArray(g.clks) && g.clks.length === g.lans.length ? { clks: g.clks.map(x => (num(x) && x >= 0 ? x : null)) } : {}), evals: g.evals };
  try { return unpack(rec).moves.length === rec.lans.length ? summed(rec) : null; } catch { return null; }
}
function checkLight(g) {
  try {
    const pct = x => (Number.isFinite(x) && x >= 0 && x <= 100 ? x : null), n = g.lans.length;
    const side = s => ({ phases: Object.fromEntries(['opening', 'middlegame', 'endgame'].map(p => [p, pct(s.phases?.[p])])), tags: Object.fromEntries(Object.entries(s.tags || {}).filter(([t, l]) => LESSONS[t] && Array.isArray(l)).map(([t, l]) => [t, l.filter(x => Number.isInteger(x?.[0]) && x[0] >= 0 && x[0] < n && Number.isFinite(x[1])).map(x => [x[0], x[1]])])) });
    const rec = { id: g.id, me: g.me === 'w' || g.me === 'b' ? g.me : null, headers: Object.fromEntries(Object.entries(g.headers || {}).map(([k, v]) => [k, String(v)])), result: String(g.result || ''), ...(g.src === 'pgn' || g.src === 'chess.com' ? { src: g.src } : {}), cut: !!g.cut, startFen: String(g.startFen), lans: g.lans.map(String), ...(Array.isArray(g.clks) && g.clks.length === n ? { clks: g.clks.map(x => (Number.isFinite(x) && x >= 0 ? x : null)) } : {}), acc: [pct(g.acc?.[0]), pct(g.acc?.[1])], opening: String(g.opening || ''), sum: { w: side(g.sum.w), b: side(g.sum.b) } };
    return n && Number.isFinite(g.id) && unpack(rec).moves.length === n ? rec : null;
  } catch { return null; }
}
/* Fills in what can be recomputed (also for games saved before trends existed). */
function summed(rec) {
  const g = unpack(rec), was = G; G = g; try { derive(); } finally { G = was; }
  return { ...rec, acc: [g.acc.w.all, g.acc.b.all], opening: g.opening, sum: summarize(g.moves, g.review, g.notes, g.acc) };
}
async function restore(file) {
  const say = t => { $('backuptxt').textContent = t; }; let data;
  try { data = JSON.parse(await file.text()); } catch {}
  if (data?.app !== 'chess-analyzer' || !Array.isArray(data.games)) return say('That file is not a Chess Analyzer backup.');
  const now = store.get('games', []), have = new Set(now.map(gameKey)), add = []; let bad = 0;
  for (const [i, x] of data.games.entries()) { say(`Restoring ${i + 1} of ${data.games.length}…`); await new Promise(r => setTimeout(r)); const g = checkRecord(x); if (!g) bad++; else if (!have.has(gameKey(g))) { have.add(gameKey(g)); add.push(g); } }
  const total = now.length + add.length, kept = keep([...now, ...add].sort((a, b) => b.id - a.id));
  drawSaved(); say(`Restored ${add.length} game${add.length === 1 ? '' : 's'}.${total > kept ? ` Storage is full, so the ${total - kept} oldest were left out.` : ''}${bad ? ` ${bad} could not be read.` : ''}${data.games.length - bad - add.length ? ' The rest were already here.' : ''}`);
}

/* ---------- Chess.com (public games only; the single feature that goes online) ---------- */
let cc = null;
const ccGet = async url => (await ccFetch(url)).json();
async function ccFetch(url) {
  let r; try { r = await fetch(url, { cache: 'no-cache' }); } catch { throw new Error(navigator.onLine ? 'blocked' : 'offline'); }
  if (r.status === 404) throw new Error('nouser'); if (r.status === 429) throw new Error('busy'); if (!r.ok) throw new Error('blocked');
  return r;
}
function ccFail(e, user) {
  const s = $('ccstatus');
  s.textContent = { offline: 'You are offline. Pasting a game still works.', nouser: `Chess.com has no player called "${user}".`, busy: 'Chess.com asked us to slow down. Try again in a minute.' }[e.message] || '';
  if (s.textContent) return;
  const d = new Date(), a = document.createElement('a');
  a.href = `https://api.chess.com/pub/player/${encodeURIComponent(user.toLowerCase())}/games/${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/pgn`; a.target = '_blank'; a.rel = 'noreferrer'; a.textContent = 'Download this month\'s games';
  s.append('Chess.com did not answer the app directly. ', a, ' and drop the file here instead.');
}
/* ---------- Start page: choosing who you are ---------- */
let user = '';                          // the name in use; '' means no username
const known = () => store.get('users', store.get('user', '') ? [store.get('user', '')] : []);
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
function toWelcome() {
  user = ''; cc = null; clearTimeout(watchTimer); waiting = null; $('news').hidden = true; stopTour(); drill = null; leaveLine(); sel = null; flip = false;
  $('pgn').value = ''; readInput(); show('welcome'); drawUsers(); drawBoard(); $('whostatus').textContent = ''; $('ccuser').value = '';
}
function drawUsers() { $('users').innerHTML = known().map((n, i) => `<div class="item"><button data-user="${i}">${h(n)}</button><button class="del" data-forget="${i}" aria-label="Remove ${h(n)} from this list">✕</button></div>`).join(''); }
$('users').onclick = e => {
  const u = e.target.closest('[data-user]')?.dataset.user, f = e.target.closest('[data-forget]')?.dataset.forget;
  if (f !== undefined) { store.set('users', known().filter((_, i) => i !== +f)); drawUsers(); }
  if (u !== undefined) pickUser(known()[u]);
};
$('ccform').onsubmit = async e => {
  e.preventDefault(); const name = $('ccuser').value.trim(); if (!name) return $('ccuser').focus();
  $('whostatus').textContent = 'Looking up this player…'; $('ccadd').disabled = true;
  /* Only a clear "no such player" stops you; offline, the name is still useful for telling which side is yours. */
  try { await ccGet(ccArchives(name)); } catch (x) { if (x.message === 'nouser') { $('whostatus').textContent = `Chess.com has no player called "${name}". Check the spelling.`; return; } } finally { $('ccadd').disabled = false; }
  if (view === 'welcome') pickUser(name);
};
$('guest').onclick = () => pickUser('');
$('btn-user').onclick = toWelcome;
function pickUser(name) {
  user = name; setRadio('me', '');
  if (name) { store.set('users', [name, ...known().filter(n => !sameName(n, name))].slice(0, 8)); store.set('user', name); }
  copies.clear();
  $('btn-user').textContent = name ? `${name} (switch)` : 'Choose username';
  $('cclist').innerHTML = ''; $('ccperiodbox').hidden = true; $('watchrow').hidden = !name; $('watchtxt').textContent = '';
  $('ccget').textContent = name ? 'Refresh' : 'Choose a username';
  $('ccstatus').textContent = name ? '' : 'Choose a username to load your games here. Everything else works without one.';
  toHome(); if (name) getGames();
}
$('ccget').onclick = () => (user ? getGames() : toWelcome());
const ccArchives = name => `https://api.chess.com/pub/player/${encodeURIComponent(name.toLowerCase())}/games/archives`;
async function getGames() {
  const name = user, mine = cc = { user: name, games: [], months: [] }; let ready; mine.ready = new Promise(ok => { ready = ok; }); $('ccnote').textContent = '';
  $('ccstatus').textContent = 'Getting your games…'; $('cclist').innerHTML = ''; $('ccperiodbox').hidden = true;
  try {
    const months = (await ccGet(ccArchives(name))).archives || [];
    if (cc !== mine) return; cc.months = months;
    if (!months.length) { $('ccstatus').textContent = 'This player has no finished games yet.'; return watchSoon(); }
    await ccMonth(); if (cc !== mine) return;
    considerNew(name, cc.latest.map(fromJson)); if (cc === mine && view !== 'busy') checkNew(true); else watchSoon();
  } catch (x) { if (cc === mine) { ccFail(x, name); watchSoon(); } } finally { ready(); }
}
/* One month at a time, because the list, the period picker and the rating graph can all ask. */
let ccQueue = Promise.resolve();
const ccMonth = () => (ccQueue = ccQueue.catch(() => {}).then(ccMonthNow));
/* Loads older months until everything since `from` is here. */
async function ccBack(from) {
  const c = cc; await c.ready;
  const ends = url => { const m = /(\d{4})\/(\d\d)$/.exec(url); return m ? Date.UTC(+m[1], +m[2], 2) : 0; }; // a day over, for time zones
  while (cc === c && c.months.length && ends(c.months.at(-1)) > from) await ccMonth();
}
async function ccMonthNow() {
  const c = cc; if (!c.months.length) return; const url = c.months.at(-1); if (!url?.startsWith('https://api.chess.com/')) throw new Error('blocked');
  const got = (await ccGet(url)).games || []; if (cc !== c) return; c.months.pop(); c.latest ||= got;
  adopt(got);
  c.games.push(...got.filter(g => g.pgn && (!g.rules || g.rules === 'chess')).reverse());
  drawGames();
}
function drawGames() {
  const c = cc; c.stale = view !== 'home'; if (c.stale) return; // drawn when the list is next on screen
  $('ccstatus').textContent = `${c.games.length} games loaded. Pick one to analyze it.`;
  $('cclist').innerHTML = c.games.map((g, i) => {
    const H = readGames(g.pgn.split('\n\n')[0] + '\n\n1. e4')[0].headers, b = H.Black?.toLowerCase() === c.user.toLowerCase();
    const res = H.Result === '1/2-1/2' ? 'Draw' : (H.Result === '1-0') !== b ? 'Won' : 'Lost';
    return `<div class="item"><button data-cc="${i}"><span><b>${h(b ? H.White : H.Black)} (${h(b ? H.WhiteElo : H.BlackElo)})</b><small>${h((H.UTCDate || H.Date || '').replace(/\./g, '-'))}${g.time_class ? ', ' + h(g.time_class) : ''}, you had ${b ? 'Black' : 'White'}</small></span><span class="r"><b>${res}</b></span></button></div>`;
  }).join('') + (c.months.length ? '<button id="ccmore">Load older games</button>' : '');
  $('ccperiodbox').hidden = !c.games.length;
  if (c.months.length) $('ccmore').onclick = async e => { e.target.disabled = true; try { await ccMonth(); } catch (x) { ccFail(x, c.user); e.target.disabled = false; } };
}
$('cclist').onclick = e => {
  const i = e.target.closest('[data-cc]')?.dataset.cc; if (i === undefined) return;
  $('pgn').value = cc.games[i].pgn; readInput(); if (parsed) parsed.src = 'chess.com'; if (!$('go').disabled) $('go').click();
};

/* ---------- New games open by themselves ---------- */
/* Chess.com hands out saved copies of a player's month, and its two versions (the game list and the PGN download)
   are renewed at different moments. So: one request a minute, alternating between them, and an unchanged copy is
   not read again. Asking more often would only return the same copies. */
const WATCH_MS = 60000;
let watchTimer = 0, checking = false, lastCheck = 0, waiting = null, turn = 0, pgnFails = 0;
const copies = new Map(); // address -> Last-Modified of the copy already read
const c960 = list => list.filter(g => g.pgn && (!g.rules || g.rules === 'chess'));
const gameNo = link => /(\d+)\/?$/.exec(link || '')?.[1] || '';
const pgnTag = (pgn, k) => new RegExp(`\\[${k} "([^"]*)"\\]`).exec(pgn || '')?.[1] || '';
const startOf = pgn => playedAt({ headers: { UTCDate: pgnTag(pgn, 'UTCDate'), UTCTime: pgnTag(pgn, 'UTCTime') }, id: 0 });
const fromJson = g => ({ key: gameNo(g.url || pgnTag(g.pgn, 'Link')), time: g.end_time ? g.end_time * 1000 : startOf(g.pgn), ok: c960([g]).length > 0, game: g });
const fromPgn = pgn => ({ key: gameNo(pgnTag(pgn, 'Link')), time: startOf(pgn), ok: !pgnTag(pgn, 'Variant'), game: { url: pgnTag(pgn, 'Link'), pgn } });
/* What has been seen: everything up to `since`, plus the numbered games after it. */
function seenFor(name) {
  const s = store.get('seen', null); if (s?.user !== name.toLowerCase()) return null;
  return s.after ? s : { user: s.user, since: (s.end || 0) * 1000, after: [[gameNo(s.key), (s.end || 0) * 1000]] }; // saved by an earlier version
}
function considerNew(name, list) {
  list = list.filter(g => g.key); adopt(list.map(g => g.game));
  const s = seenFor(name);
  if (!s) return store.set('seen', { user: name.toLowerCase(), since: Math.max(0, ...list.map(g => g.time)), after: list.map(g => [g.key, g.time]).sort((a, b) => b[1] - a[1]).slice(0, 200) });
  const known = new Set(s.after.map(x => x[0])), fresh = list.filter(g => g.time > s.since && !known.has(g.key)).sort((a, b) => a.time - b.time);
  if (!fresh.length) return;
  let after = [...s.after, ...fresh.map(g => [g.key, g.time])].sort((a, b) => a[1] - b[1]), since = s.since;
  if (after.length > 200) { since = after.at(-101)[1]; after = after.slice(-100); }
  store.set('seen', { user: s.user, since, after });
  const good = fresh.filter(g => g.ok).map(g => g.game); if (!good.length) return;
  if (cc?.user === name && cc.games.length) { const have = new Set(cc.games.map(g => gameNo(g.url || pgnTag(g.pgn, 'Link')))); for (const g of good) if (!have.has(gameNo(g.url))) cc.games.unshift(g); drawGames(); }
  /* A game that is already analyzed, for example because it was pasted, need not open again. */
  const done = new Set(store.get('games', []).map(g => linkNo(g.headers))), next = good.filter(g => !done.has(gameNo(g.url || pgnTag(g.pgn, 'Link')))).at(-1);
  if (next) arrived(next);
}
const watching = () => store.get('watch', true) && !!user;
function watchSoon(ms = WATCH_MS) { clearTimeout(watchTimer); if (watching()) watchTimer = setTimeout(checkNew, ms); }
function watchList(name) {
  const now = new Date(), url = back => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)); return `https://api.chess.com/pub/player/${encodeURIComponent(name.toLowerCase())}/games/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
  const list = [url(0)]; if (pgnFails < 2) list.push(url(0) + '/pgn');
  if (now.getUTCDate() === 1) list.push(url(1)); // a game can still land in the month that just ended
  return list;
}
/* `all`: ask every version once, for when somebody is waiting; otherwise just the next one in turn. */
async function checkNew(all) {
  if (!watching() || checking) return;
  checking = true; lastCheck = Date.now(); clearTimeout(watchTimer);
  const name = user, time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), list = watchList(name); let wait = WATCH_MS;
  try {
    for (const url of all === true ? list : [list[turn++ % list.length]]) {
      const isPgn = url.endsWith('/pgn'); let r;
      try { r = await ccFetch(url); } catch (e) { if (e.message === 'nouser') continue; /* no games this month yet */ if (isPgn && e.message === 'blocked') { pgnFails++; continue; } throw e; }
      if (isPgn) pgnFails = 0;
      const stamp = r.headers.get('last-modified'); if (stamp && copies.get(url) === stamp) continue;
      const found = isPgn ? (await r.text()).split(/\n\s*\n(?=\[Event )/).filter(x => x.includes('[Link ')).map(fromPgn) : ((await r.json()).games || []).map(fromJson);
      if (user !== name || !watching()) return;
      if (stamp) copies.set(url, stamp);
      considerNew(name, found);
    }
    $('watchtxt').textContent = `Works while this page is open. Last checked ${time}.`;
  } catch (e) {
    wait = e.message === 'busy' ? 300000 : 120000;
    $('watchtxt').textContent = e.message === 'offline' ? 'Offline right now. It will try again by itself.' : `Chess.com did not answer at ${time}. It will try again by itself.`;
  } finally { checking = false; watchSoon(wait); }
}
function arrived(g) {
  const p = playGame(readGames(g.pgn)[0] || { headers: {}, tokens: [] }); if (!p.moves.length) return;
  waiting = g.pgn;
  /* Never pull someone away from something they are in the middle of. */
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && document.activeElement.type !== 'checkbox' && document.hasFocus();
  const free = view === 'trends' || (view === 'home' && !$('pgn').value.trim() && !typing) || (view === 'game' && !drill && !line && !tour);
  if (free) return openWaiting();
  const foe = whoAmI(p.headers) === 'b' ? p.headers.White : p.headers.Black;
  $('newstxt').textContent = `Your game against ${foe || 'your opponent'} just finished.`; $('news').hidden = false;
}
function openWaiting() {
  if (!waiting || view === 'busy') return;
  const pgn = waiting; waiting = null; $('news').hidden = true;
  toHome(); $('pgn').value = pgn; readInput(); parsed.src = 'chess.com'; start(parsed, whoAmI(parsed.headers) || null, +radio('depth'));
}
$('news-go').onclick = () => { if (view === 'busy') { $('newstxt').textContent = 'It can start as soon as the current analysis is done.'; return; } openWaiting(); };
$('news-no').onclick = () => { waiting = null; $('news').hidden = true; };
$('ccwatch').onchange = e => { store.set('watch', e.target.checked); $('watchtxt').textContent = ''; if (e.target.checked) checkNew(true); else clearTimeout(watchTimer); };
document.addEventListener('visibilitychange', () => { if (document.hidden) return; document.title = 'Chess Analyzer'; if (Date.now() - lastCheck > 20000) checkNew(true); });

/* ---------- Many games at once ---------- */
let batch = null, batchTodo = null;
const DAY = 86400000;
const span = ms => { const m = ms / 60000; return m < 1 ? 'less than a minute' : m < 1.5 ? 'about a minute' : m < 90 ? `about ${Math.round(m)} minutes` : `about ${Math.round(m / 6) / 10} hours`; };
const roughPlies = pgn => 2 * (+[...pgn.slice(pgn.lastIndexOf(']\n') + 1).matchAll(/(\d+)\.+\s/g)].at(-1)?.[1] || 40);
const timeOf = g => fromJson(g).time;
function period() {
  const v = $('ccperiod').value, today = new Date(); today.setHours(0, 0, 0, 0);
  if (v === 'n20') return { n: 20 };
  if (v !== 'dates') return { from: v === 'd0' ? +today : Date.now() - v.slice(1) * DAY, to: Infinity };
  const [a, b] = ['ccfrom', 'ccto'].map(id => ($(id).value ? new Date($(id).value + 'T00:00:00') : null)); if (!a || !b || a > b) return null;
  b.setDate(b.getDate() + 1); return { from: +a, to: +b - 1 };
}
$('ccperiod').onchange = () => { $('ccdates').hidden = $('ccperiod').value !== 'dates'; $('ccnote').textContent = $('ccperiod').value === 'n20' ? '' : SLOW; batchTodo = null; };
const SLOW = 'Many games can take a while, and longer on a slower device. Keep this page open while it works.';
$('ccbatch').onclick = async () => {
  const c = cc, P1 = period(), note = $('ccnote'); batchTodo = null;
  if (!P1) { note.textContent = 'Pick a start date and an end date that comes after it.'; return; }
  $('ccbatch').disabled = true; note.textContent = 'Finding your games…'; let late = false;
  try { if (P1.n) { while (c.games.length < P1.n && c.months.length && cc === c) await ccMonth(); } else await ccBack(P1.from); } catch (x) { late = true; if (!c.games.length) ccFail(x, c.user); }
  $('ccbatch').disabled = false; note.textContent = ''; if (cc !== c || view !== 'home') return;
  const list = P1.n ? c.games.slice(0, P1.n) : c.games.filter(g => { const t = timeOf(g); return t >= P1.from && t <= P1.to; });
  const have = new Set(store.get('games', []).filter(g => g.me).map(gameKey)), read = g => ({ ...playGame(readGames(g.pgn)[0]), src: 'chess.com' });
  const key = g => { const p = read(g); return gameKey({ headers: p.headers, lans: p.moves.map(m => m.lan) }); };
  const todo = list.filter(g => !have.has(pgnTag(g.pgn, 'Link') || key(g))).reverse(), missing = late ? 'Chess.com did not send every month, so some games may be missing. ' : '';
  if (!list.length) { note.textContent = missing + 'No games found in that period.'; return; }
  if (!todo.length) return openTrends(missing + (P1.n ? '' : `All ${list.length} games from that period were already analyzed.`));
  const depth = +radio('depth'), pace = store.get('pace', {})[depth], plies = todo.reduce((n, g) => n + roughPlies(g.pgn), 0);
  if (todo.length <= 20) return batchRun(todo, read, depth);
  batchTodo = () => batchRun(todo, read, depth);
  note.innerHTML = `${missing}<b>${todo.length} games to analyze${list.length > todo.length ? `, ${list.length - todo.length} already done` : ''}.</b> ${pace ? `On this device that should take ${span(pace * plies)}. ` : ''}It can take longer on a slower device${depth > 12 ? ', and the Quick depth is faster' : ''}. Keep this page open. If you stop early, finished games are kept.<span class="row"><button class="primary" data-b="go">Start</button><button data-b="no">Not now</button></span>`;
};
$('ccnote').onclick = e => { const a = e.target.dataset?.b, run = batchTodo; if (!a) return; batchTodo = null; $('ccnote').textContent = ''; if (a === 'go') run?.(); };
async function batchRun(todo, read, depth) {
  const job = batch = { stop: false }, size = todo.map(g => roughPlies(g.pgn)), all = size.reduce((a, b) => a + b, 0); let failed = '', done = 0, spent = 0, awake = null;
  show('busy'); scrollTo(0, 0); $('bar').value = 0;
  try { awake = await navigator.wakeLock?.request('screen'); } catch {} // keeps the screen from sleeping, where the browser allows it
  for (const [k, g] of todo.entries()) {
    if (job.stop) break;
    const p = read(g); if (!p.moves.length) { done += size[k]; continue; }
    $('busytxt').textContent = `Game ${k + 1} of ${todo.length}: ${gameTitle(p.headers)}${spent ? `. Time left: ${span(spent / done * (all - done))}` : ''}`;
    runStart(p, whoAmI(p.headers)); const t = performance.now();
    try { finish(p, await analyze(p, depth, (d, n, ev) => { runProgress(ev); $('bar').value = (done + size[k] * d / n) / all; }), whoAmI(p.headers) || null); save(); }
    catch (e) { if (e.message !== 'cancelled') failed = e.message; break; }
    spent += performance.now() - t; done += size[k]; store.set('pace', { ...store.get('pace', {}), [depth]: spent / done });
  }
  awake?.release?.().catch(() => {}); batch = null; runStop(); openTrends(failed || (job.stop ? 'Stopped early. The games finished so far are included.' : ''));
}

/* ---------- Rating graph: from the Chess.com list, analyzed or not ---------- */
const MODES = { bullet: 'Bullet', blitz: 'Blitz', rapid: 'Rapid', daily: 'Daily' };
const modeOf = tc => { if (/\//.test(tc || '')) return 'daily'; const m = /^(\d+)(?:\+(\d+))?$/.exec(tc || ''); if (!m) return ''; const s = +m[1] + 40 * (m[2] || 0); return s < 180 ? 'bullet' : s < 600 ? 'blitz' : 'rapid'; };
let elo = { days: 90, mode: '', busy: false, note: '' }, eloPts = [];
function ratings(from) {
  const by = new Map(), add = (key, at, mode, H) => { const w = H('White'), b = H('Black'), me = sameName(w || '', user) ? 'White' : sameName(b || '', user) ? 'Black' : '', r = +H(me + 'Elo'); if (me && MODES[mode] && r > 0 && at >= from) by.set(key, { at, mode, r, foe: me === 'White' ? b : w }); };
  for (const g of store.get('games', [])) if (linkNo(g.headers)) add(linkNo(g.headers), playedAt(g), modeOf(g.headers.TimeControl), k => g.headers[k]);
  if (cc && sameName(cc.user, user)) for (const g of cc.games) if (g.rated === false) by.delete(gameNo(g.url)); /* a saved copy does not say it was unrated */ else add(gameNo(g.url || pgnTag(g.pgn, 'Link')), timeOf(g), g.time_class || modeOf(pgnTag(g.pgn, 'TimeControl')), k => pgnTag(g.pgn, k));
  return [...by.values()].sort((a, b) => a.at - b.at);
}
async function openElo() {
  if (!user || !$('elobox')) return;
  elo.busy = !!cc; elo.note = ''; drawElo(); if (!cc) return; const c = cc, run = (elo.run = {});
  try { await ccBack(Date.now() - elo.days * DAY); } catch { elo.note = 'Chess.com did not send every month, so some games may be missing.'; }
  if (cc !== c || elo.run !== run) return; elo.busy = false; if (view === 'trends' && $('elobox')) drawElo();
}
function drawElo() {
  const box = $('elobox'), all = ratings(Date.now() - elo.days * DAY), count = {}; for (const x of all) count[x.mode] = (count[x.mode] || 0) + 1;
  const modes = Object.keys(count).sort((a, b) => count[b] - count[a]), mode = count[elo.mode] ? elo.mode : modes[0], pts = eloPts = all.filter(x => x.mode === mode);
  const top = pts.reduce((a, b) => (b.r > (a?.r ?? 0) ? b : a), null), diff = pts.length > 1 ? pts.at(-1).r - pts[0].r : 0;
  box.innerHTML = `<h3>Chess.com rating</h3><div class="row">${modes.length ? `<select id="e-mode" aria-label="Game mode">${modes.map((m, i) => `<option value="${m}"${m === mode ? ' selected' : ''}>${MODES[m]}, ${count[m]} game${count[m] > 1 ? 's' : ''}${i ? '' : ' (most played)'}</option>`).join('')}</select>` : ''}<select id="e-days" aria-label="Period">${[[30, 'Last 30 days'], [90, 'Last 3 months'], [365, 'Last 12 months']].map(([d, t]) => `<option value="${d}"${d === elo.days ? ' selected' : ''}>${t}</option>`).join('')}</select>${elo.busy ? '<span class="note">Loading older games…</span>' : ''}</div>
    ${pts.length > 1 ? `<p><b>${pts.at(-1).r}</b> now, ${diff ? `${diff > 0 ? 'up' : 'down'} ${Math.abs(diff)}` : 'no change'} since ${day(pts[0].at)}. Highest: ${top.r} on ${day(top.at)}.</p><div id="elograph"><svg id="esvg" role="img" aria-label="${MODES[mode]} rating from ${pts[0].r} to ${pts.at(-1).r} over ${pts.length} games"></svg><div id="etip" class="tipbox" hidden></div></div>` : elo.busy ? '' : '<p>Not enough rated games in this period to draw a graph.</p>'}${elo.note ? `<p class="note">${elo.note}</p>` : ''}`;
  if ($('e-mode')) $('e-mode').onchange = e => { elo.mode = e.target.value; drawElo(); }; $('e-days').onchange = e => { elo.days = +e.target.value; openElo(); };
  if (pts.length > 1) { drawEloLine(); eloSize.disconnect(); eloSize.observe($('elograph')); }
}
const eloSize = new ResizeObserver(() => { if (view === 'trends' && $('esvg')) drawEloLine(); });
function drawEloLine() {
  const svg = $('esvg'), g = eloPts, W = svg.clientWidth || 600, H = 240, rs = g.map(x => x.r), step = [10, 20, 25, 50, 100, 200, 250, 500].find(s => (Math.max(...rs) - Math.min(...rs)) / s <= 4) || 1000;
  const lo = Math.floor(Math.min(...rs) / step) * step, hi = Math.max(lo + step, Math.ceil(Math.max(...rs) / step) * step), t0 = g[0].at, t1 = Math.max(g.at(-1).at, t0 + 1);
  const X = t => 48 + (t - t0) / (t1 - t0) * (W - 64), Y = v => 12 + (hi - v) / (hi - lo) * (H - 44), ticks = []; for (let v = lo; v <= hi; v += step) ticks.push(v);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = ticks.map(v => `<line x1="48" x2="${W - 8}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="40" y="${Y(v) + 4}" text-anchor="end">${v}</text>`).join('')
    + `<path d="M${g.map(x => `${X(x.at).toFixed(1)} ${Y(x.r).toFixed(1)}`).join('L')}" fill="none" stroke="var(--wood)" stroke-width="2" stroke-linejoin="round"/>`
    + (g.length <= 40 ? g : [g.at(-1)]).map(x => `<circle cx="${X(x.at)}" cy="${Y(x.r)}" r="4" fill="var(--wood)" stroke="var(--bg)" stroke-width="2"/>`).join('') + '<circle id="edot" r="6" fill="var(--wood)" stroke="var(--bg)" stroke-width="2" visibility="hidden"/>'
    + `<text x="48" y="${H - 6}">${day(t0)}</text><text x="${W - 8}" y="${H - 6}" text-anchor="end">${day(g.at(-1).at)}</text>`;
  const tip = $('etip');
  svg.onpointermove = e => {
    const x = e.clientX - svg.getBoundingClientRect().left, n = g.reduce((a, b) => (Math.abs(X(b.at) - x) < Math.abs(X(a.at) - x) ? b : a)), dot = $('edot');
    dot.setAttribute('cx', X(n.at)); dot.setAttribute('cy', Y(n.r)); dot.setAttribute('visibility', 'visible'); tip.textContent = `${n.r} on ${day(n.at)}, vs ${n.foe || 'opponent'}`; tip.hidden = false;
    const half = tip.offsetWidth / 2; tip.style.left = Math.max(half, Math.min(W - half, X(n.at))) + 'px'; tip.style.top = Math.max(28, Y(n.r) - 10) + 'px';
  };
  svg.onpointerleave = () => { tip.hidden = true; $('edot').setAttribute('visibility', 'hidden'); };
}

/* ---------- Trends page ---------- */
let TR = null, trendRun = 0;
$('btn-trends').onclick = () => openTrends();
async function openTrends(note = '') {
  stopTour(); drill = null; leaveLine(); sel = null; show('trends'); scrollTo(0, 0);
  const run = ++trendRun, all = store.get('games', []), old = all.filter(g => !g.sum && g.evals);
  for (const [i, g] of old.entries()) { $('trends').innerHTML = `<p>Preparing game ${i + 1} of ${old.length}…</p>`; await new Promise(r => setTimeout(r)); if (run !== trendRun || view !== 'trends') return; try { all[all.indexOf(g)] = summed(g); } catch {} }
  if (old.length) keep(all);
  const others = known().filter(n => !sameName(n, user)), someoneElse = g => user && g.me && others.some(n => sameName(n, g.headers?.[g.me === 'w' ? 'White' : 'Black'] || ''));
  const mine = all.filter(g => mineToSee(g) && !someoneElse(g));
  TR = trends(mine); drawTrends(note, mine.filter(g => !g.me).length);
}
function drawTrends(note, unsided) {
  const t = TR, n = t.games.length, box = $('trends');
  if (!n) { box.innerHTML = `<h2>Your trends</h2><section id="elobox"></section><p>${note ? h(note) + ' ' : ''}No analyzed games yet. Use "Analyze many games at once" next to your Chess.com games, or analyze a few games with your color selected.</p><button class="primary" id="t-home">Go to my games</button>`; $('t-home').onclick = toHome; openElo(); return; }
  const top = t.tags[0], [w, d, l] = t.record, ph = Object.entries(t.phases).filter(([, p]) => p.acc != null), weak = ph.length > 1 ? ph.reduce((a, b) => (b[1].acc < a[1].acc ? b : a))[0] : '';
  const spot = s => `<button data-game="${h(s.rec.id)}" data-at="${s.i + 1}">vs ${h((s.rec.me === 'w' ? s.rec.headers.Black : s.rec.headers.White) || 'opponent')}, move ${Math.floor((s.i + (s.rec.startFen.split(' ')[1] === 'b' ? 1 : 0)) / 2) + +s.rec.startFen.split(' ')[5]}</button>`;
  box.innerHTML = `<h2>Your trends</h2><p>${note ? `<b>${h(note)}</b> ` : ''}${n} game${n > 1 ? 's' : ''}, ${day(t.games[0].at)} to ${day(t.games[n - 1].at)}.${n < 10 ? ' With this few games, treat these as first hints.' : ''}</p>
    <div class="stats"><div class="score">Average accuracy<strong>${t.acc.toFixed(0)}%</strong><span>Grade ${letter(t.acc)}</span></div>
      <div class="score">Results<strong>${w}<small> won</small></strong><span>${d} drawn, ${l} lost</span></div>
      ${t.change != null ? `<div class="score">Recent form<strong>${t.change >= 0 ? '+' : '-'}${Math.abs(t.change).toFixed(1)}</strong><span>accuracy points, last ${t.half} games against the first ${t.half}</span></div>` : ''}</div>
    <section id="elobox"></section>
    ${n > 1 ? '<section><h3>Accuracy, game by game</h3><div id="tgraph"><svg id="tsvg" role="img" aria-label="Your accuracy in each game, oldest to newest"></svg><div id="ttip" hidden></div></div></section>' : ''}
    <section><h3>What costs you the most</h3>${top ? `<div class="duo">${t.tags.slice(0, 4).map(x => `<div class="lesson"><h4>${LESSONS[x.tag][0]}</h4><p>${x.count} time${x.count > 1 ? 's' : ''}, in ${x.games} of ${n} games. ${LESSONS[x.tag][1]}</p><div class="chips">${x.spots.slice(0, 3).map(spot).join('')}</div></div>`).join('')}</div>` : '<p>No repeated errors found.</p>'}</section>
    <div class="duo"><section><h3>Accuracy by phase</h3>${ph.map(([p, x]) => `<div class="hb"><span>${cap(p)}</span><div><i style="width:${x.acc}%"></i></div><b>${x.acc.toFixed(0)}%</b></div>`).join('')}${weak ? `<p>Your ${weak} is the weakest part.</p>` : ''}</section>
    <section><h3>Openings</h3><div class="scroll"><table><thead><tr><th>Opening</th><th>Games</th><th>Score</th><th>Accuracy</th></tr></thead><tbody>${t.openings.slice(0, 10).map(o => `<tr><td>${h(o.name)} <span class="note">as ${SIDE[o.me]}</span></td><td>${o.n}</td><td>${o.decided ? Math.round(o.pts / o.decided * 100) + '%' : '-'}</td><td>${o.acc.toFixed(0)}%</td></tr>`).join('')}</tbody></table></div></section></div>
    ${unsided ? `<p class="note">${unsided} saved game${unsided > 1 ? 's are' : ' is'} left out because no color was chosen. Open the game and set "Give advice for" to include it.</p>` : ''}`;
  openElo();
  if (n > 1) { drawTrendLine(); trendSize.disconnect(); trendSize.observe($('tgraph')); }
}
const trendSize = new ResizeObserver(() => { if (view === 'trends' && $('tsvg')) drawTrendLine(); });
function drawTrendLine() {
  const svg = $('tsvg'), g = TR.games, W = svg.clientWidth || 600, H = 220, lo = Math.min(50, Math.floor(Math.min(...g.map(x => x.acc)) / 10) * 10);
  const X = i => 44 + i / (g.length - 1) * (W - 60), Y = a => 12 + (100 - a) / (100 - lo) * (H - 44);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = [lo, (lo + 100) / 2, 100].map(a => `<line x1="44" x2="${W - 8}" y1="${Y(a)}" y2="${Y(a)}" stroke="var(--line)"/><text x="36" y="${Y(a) + 4}" text-anchor="end">${a}%</text>`).join('')
    + `<path d="M${g.map((x, i) => `${X(i).toFixed(1)} ${Y(x.acc).toFixed(1)}`).join('L')}" fill="none" stroke="var(--wood)" stroke-width="2" stroke-linejoin="round"/>`
    + g.map((x, i) => `<circle cx="${X(i)}" cy="${Y(x.acc)}" r="${g.length > 60 ? 3 : 5}" fill="var(--wood)" stroke="var(--bg)" stroke-width="2"/>`).join('')
    + `<text x="44" y="${H - 6}">${day(g[0].at)}</text><text x="${W - 8}" y="${H - 6}" text-anchor="end">${day(g.at(-1).at)}</text>`;
  const near = e => { const b = svg.getBoundingClientRect(); return Math.max(0, Math.min(g.length - 1, Math.round((e.clientX - b.left - 44) / (W - 60) * (g.length - 1)))); }, tip = $('ttip');
  svg.onpointermove = e => { const i = near(e), x = g[i]; tip.textContent = `${gameTitle(x.rec.headers) || 'Game'}: ${x.acc.toFixed(0)}%${x.out ? ', ' + x.out : ''}`; tip.hidden = false; const half = tip.offsetWidth / 2; tip.style.left = Math.max(half, Math.min(W - half, X(i))) + 'px'; tip.style.top = Math.max(28, Y(x.acc) - 10) + 'px'; };
  svg.onpointerleave = () => { tip.hidden = true; }; svg.onclick = e => openSaved(g[near(e)].rec.id);
}
$('trends').addEventListener('click', e => { const b = e.target.closest('[data-game]'); if (b) openSaved(b.dataset.game, +b.dataset.at); });

/* ---------- Start ---------- */
setRadio('depth', store.get('depth', '16'));
$('ccwatch').checked = store.get('watch', true);
toWelcome();
