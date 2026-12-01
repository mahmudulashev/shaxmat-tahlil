import { Chess } from 'chess.js';
import { Chessground } from 'chessground';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.cburnett.css';
import '@fontsource-variable/archivo/wdth.css';
import './style.css';

import { Engine, ENGINES, canUseThreads } from './engine.js';
import {
  toWhite, wdlToWhite, winPercent, practicalWdl, formatEval, classify, overallAccuracy, CLASSES, CLASS_ORDER,
  accuracyClass, ratingFromAccuracy, phaseOf, PHASES,
} from './analysis.js';

const START = new Chess().fen();
const VERIFY_MS = 25000; // shubhali yurishni qayta tekshirishga eng ko'p vaqt
const BROWSER_VERIFY_MS = 6000; // brauzer engine'ida — kompyuter qizimasin
const BROWSER_REVIEW_MS = 5000; // to'liq tahlilda brauzer engine'i bitta pozitsiyaga ko'pi bilan shuncha vaqt
const DECISIVE_DEPTH = 14; // natija hal bo'lgan pozitsiyalarda (±5 yoki mat) yetarli chuqurlik
const MAX_MS = 15000; // bitta pozitsiyaga eng ko'p vaqt (chuqurlikka yetmasa ham to'xtaydi)
const PLAY_MS = 3000; // kompyuter raqibning o'ylash vaqti
const PLAY_EVAL_DEPTH = 16; // o'yin davomida baholash chuqurligi (to'liq tahlil o'yindan keyin) — kompyuter qizimasin
const $ = (id) => document.getElementById(id);
const LS = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// ---------------- Holat ----------------
const state = {
  startFen: START,
  moves: [], // { san, lan, from, to, color, before, after, promotion, live }
  marks: [], // har bir yurish bahosi
  ply: 0,
  headers: {},
  orientation: 'white',
  mode: 'analysis', // analysis | play
  playerColor: 'w',
  gameOn: false, // «O'yinni boshlash» bosilgan va o'yin tugamagan
  resigned: false,
  flagged: null, // vaqti tugagan tomon ('w' | 'b')
  clock: null, // { base, inc, label, w, b, side, since, paused }
  tc: LS.get('chess-tc', '600+0'), // vaqt nazorati: 'none' yoki 'soniya+qo'shimcha'
  gameId: null,
  gameSaved: false,
  elo: 1800,
  live: LS.get('chess-live', true), // engine variantlarini ko'rsatish
  coach: LS.get('chess-coach', true), // har yurishni baholash
  arrows: LS.get('chess-arrows', true), // doskadagi strelkalar
  focus: LS.get('chess-focus', false), // tahlilsiz rejim: baho, engine strelkalari va engine yashirin
  depth: LS.get('chess-depth', 22), // tahlil shu chuqurlikka yetganda to'xtaydi
  threads: LS.get('chess-threads', 2),
  coolThreads: LS.get('chess-cool-threads', null), // salqin rejimdagi tejamkor yadrolar soni
  fastReview: LS.get('chess-fast-review', true),
  deepIdle: LS.get('chess-deep-idle', true), // bo'sh turganda joriy pozitsiyani chuqurlashtirish
  wdlMode: LS.get('chess-wdl-mode', 'practical'), // 'practical' | 'engine'
  level: LS.get('chess-level', 'auto'),
  cloud: LS.get('chess-cloud', true),
  review: null, // { evals, best, ms }
  reviewing: false,
};

let engine = null;
let engineReady = false;
let cg;

/**
 * Engine natijalari keshi: fen -> { ev, best, depth, ms, multipv, lines }
 * Har bir pozitsiya bir marta hisoblanadi — orqaga qaytilganda qayta hisoblanmaydi.
 */
const cache = new Map();

/** Engine'da hozir ketayotgan yagona ish: { kind: 'eval'|'move', fen, ms, multipv, lines, start, aborted } */
let job = null;
let provisional = null; // taxminiy baho: { i, fen, mark }
// Har bir hali aniq baholanmagan yurish uchun taxminiy baho (kalit: oldingi|keyingi FEN)
const provMarks = new Map();
const moveKey = (m) => m.before + '|' + m.after;
const PROVISIONAL_DEPTH = 14;
const DEEP_IDLE = 30;

// Debyut jadvali (public/openings.json): FEN ning 4 maydoni -> "ECO nom"
let openings = null;
fetch(`${import.meta.env.BASE_URL}openings.json`).then((r) => r.json()).then((o) => { openings = o; computeMarks(); renderMoves(); renderVerdict(); }).catch(() => {});
function bookName(fen) {
  if (!openings) return null;
  const k = fen.split(' ').slice(0, 4).join(' ');
  return openings[k] || openings[k.replace(/ \S+$/, ' -')] || null;
}

const fenAt = (ply) => (ply === 0 ? state.startFen : state.moves[ply - 1].after);
const curFen = () => fenAt(state.ply);
const endFen = () => fenAt(state.moves.length);
const atEnd = () => state.ply === state.moves.length;
const engineMoving = () => job?.kind === 'move';
const showLines = () => state.live && state.mode === 'analysis' && !state.reviewing;

// ---------------- Doska ----------------
function dests(chess) {
  const m = new Map();
  for (const mv of chess.moves({ verbose: true })) {
    if (!m.has(mv.from)) m.set(mv.from, []);
    m.get(mv.from).push(mv.to);
  }
  return m;
}

function movableColor(chess) {
  if (state.reviewing) return undefined;
  if (state.mode === 'play') {
    if (!state.gameOn || state.resigned || state.flagged || !atEnd() || engineMoving() || chess.isGameOver()) return undefined;
    return chess.turn() === state.playerColor ? (state.playerColor === 'w' ? 'white' : 'black') : undefined;
  }
  return chess.turn() === 'w' ? 'white' : 'black';
}

function syncBoard() {
  const chess = new Chess(curFen());
  const last = state.ply > 0 ? state.moves[state.ply - 1] : null;
  const color = movableColor(chess);
  cg.set({
    fen: chess.fen(),
    orientation: state.orientation,
    turnColor: chess.turn() === 'w' ? 'white' : 'black',
    check: chess.inCheck(),
    lastMove: last ? [last.from, last.to] : undefined,
    movable: { free: false, color, dests: color ? dests(chess) : new Map() },
  });
  renderMark();
  drawArrows();
}

function initBoard() {
  cg = Chessground($('board'), {
    fen: START,
    coordinates: true,
    animation: { enabled: true, duration: 240 },
    highlight: { lastMove: true, check: true },
    premovable: { enabled: false },
    draggable: { showGhost: true },
    movable: { free: false, showDests: true },
    drawable: { enabled: true, visible: true, defaultSnapToValidMove: true },
    events: { move: onBoardMove },
  });
  cg.state.drawable.brushes.turq = { key: 'tq', color: '#1d4ed8', opacity: 0.75, lineWidth: 10 };
  cg.state.drawable.brushes.turqPale = { key: 'tqp', color: '#1d4ed8', opacity: 0.35, lineWidth: 7 };
  cg.state.drawable.brushes.best = { key: 'bst', color: '#22a06b', opacity: 0.85, lineWidth: 10 };
  window.addEventListener('resize', () => { cg.redrawAll(); renderMark(); });
  // Chessground strelkalarni doim to'g'ri chiziq qiladi — ot yurishini «Г» shaklida chizamiz
  new MutationObserver(() => {
    for (const line of document.querySelectorAll('#board svg.cg-shapes line')) knightArrow(line);
  }).observe($('board'), { childList: true, subtree: true });
}

/** Ot yurishiga mos to'g'ri strelkani (svg line) «Г» shaklidagi yo'lga almashtiradi. */
function knightArrow(line) {
  const n = (a) => +line.getAttribute(a);
  const x1 = n('x1'), y1 = n('y1'), dx = n('x2') - x1, dy = n('y2') - y1;
  const len = Math.hypot(dx, dy);
  if (!len) return;
  // Chessground strelka uchini nishon kvadrat markazidan biroz qisqartiradi — asl siljishni tiklaymiz
  const full = Math.sqrt(5);
  const k = full / len;
  const fx = Math.round(dx * k), fy = Math.round(dy * k);
  if (!((Math.abs(fx) === 1 && Math.abs(fy) === 2) || (Math.abs(fx) === 2 && Math.abs(fy) === 1))) return;
  if (Math.abs(len * k - full) > 0.35) return; // ot yurishi emas
  const margin = full - len;
  // Avval uzun tomon bo'ylab 2 katak, so'ng 1 katak burilib
  const cx = Math.abs(fx) === 2 ? x1 + fx : x1;
  const cy = Math.abs(fy) === 2 ? y1 + fy : y1;
  const ex = x1 + fx - Math.sign(x1 + fx - cx) * margin;
  const ey = y1 + fy - Math.sign(y1 + fy - cy) * margin;
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const a of line.getAttributeNames()) if (!/^[xy][12]$/.test(a)) path.setAttribute(a, line.getAttribute(a));
  path.setAttribute('d', `M${x1},${y1} L${cx},${cy} L${ex},${ey}`);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke-linejoin', 'round');
  line.replaceWith(path);
}

function onBoardMove(from, to) {
  const chess = new Chess(curFen());
  const piece = chess.get(from);
  const isPromo = piece?.type === 'p' && (to[1] === '8' || to[1] === '1');
  if (isPromo) askPromotion(piece.color, to).then((p) => (p ? playMove({ from, to, promotion: p }) : syncBoard()));
  else playMove({ from, to });
}

/** Kvadratning doskadagi chap-yuqori burchagi (foizda). */
function squarePos(sq) {
  const f = sq.charCodeAt(0) - 97;
  const r = +sq[1];
  const white = state.orientation === 'white';
  return { left: (white ? f : 7 - f) * 12.5, top: (white ? 8 - r : r - 1) * 12.5 };
}

function askPromotion(color, square) {
  return new Promise((resolve) => {
    const box = $('promo');
    const names = { q: 'queen', n: 'knight', r: 'rook', b: 'bishop' };
    const fromTop = (square[1] === '8') === (state.orientation === 'white');
    box.innerHTML = '';
    box.style.left = squarePos(square).left + '%';
    box.style.top = fromTop ? '0' : 'auto';
    box.style.bottom = fromTop ? 'auto' : '0';
    box.style.flexDirection = fromTop ? 'column' : 'column-reverse';
    for (const p of ['q', 'n', 'r', 'b']) {
      const b = document.createElement('button');
      b.innerHTML = `<piece class="${color === 'w' ? 'white' : 'black'} ${names[p]}"></piece>`;
      b.onclick = () => done(p);
      box.appendChild(b);
    }
    const cancel = document.createElement('button');
    cancel.className = 'promo-x';
    cancel.textContent = '✕';
    cancel.onclick = () => done(null);
    box.appendChild(cancel);
    box.classList.remove('hidden');
    function done(p) { box.classList.add('hidden'); resolve(p); }
  });
}

// ---------------- Yurishlar ----------------
function playMove(m) {
  const chess = new Chess(curFen());
  let mv;
  try { mv = chess.move(m); } catch { syncBoard(); return false; }
  const next = state.moves[state.ply];
  if (next && next.lan === mv.lan) {
    state.ply++;
  } else {
    if (state.ply < state.moves.length) {
      state.moves.length = state.ply;
      state.marks.length = Math.min(state.marks.length, state.ply);
      state.review = null;
      hideReview();
    }
    state.moves.push({ san: mv.san, lan: mv.lan, from: mv.from, to: mv.to, color: mv.color, before: mv.before, after: mv.after, promotion: mv.promotion, captured: mv.captured, live: true });
    state.ply++;
    if (state.mode === 'play' && state.gameOn) clockOnMove(mv.color);
    computeMarks();
  }
  onPositionChange();
  save();
  return true;
}

function goTo(ply) {
  ply = Math.max(0, Math.min(state.moves.length, ply));
  if (ply === state.ply) return;
  // Bir nechta yurishga sakrashda donalar uchib yurmasin — faqat bitta yurish animatsiya qilinadi
  const jump = Math.abs(ply - state.ply) > 1;
  state.ply = ply;
  if (jump) cg.set({ animation: { enabled: false } });
  onPositionChange();
  if (jump) cg.set({ animation: { enabled: true } });
}

function onPositionChange() {
  syncBoard();
  renderMoves();
  renderPlayers();
  renderVerdict();
  renderEngine();
  updateGraphCursor();
  checkGameEnd();
  updatePlayStatus();
  // Kompyuter navbati kelganda baholash kutib turadi — soat kompyuterniki ham yuradi
  if (job && job.kind === 'eval' && botToMove()) abortJob();
  // Eski pozitsiya hisobini to'xtatamiz — yangi pozitsiya muhimroq
  if (job && job.kind === 'eval' && job.fen !== curFen() && curNeedsEval()) abortJob();
  schedule();
}

// ---------------- Engine navbati ----------------
// Engine faqat kerak bo'lganda ishlaydi: har bir pozitsiya `state.depth` chuqurlikkacha bir marta
// hisoblanadi, natija keshga yoziladi, so'ng engine dam oladi (protsessor sovuydi).

function terminalEval(chess) {
  if (chess.isCheckmate()) return { type: 'mate', score: 0, winner: chess.turn() === 'w' ? -1 : 1 };
  return { type: 'cp', score: 0 };
}

function isValid(entry, multipv = 1) {
  if (!entry) return false;
  if (entry.multipv < multipv) return false;
  // Kerakli chuqurlikka yetgan, mat topilgan yoki vaqt chegarasigacha to'liq hisoblangan
  const d = targetDepth();
  return entry.depth >= d || entry.ev.type === 'mate' || (entry.capped && entry.target >= d);
}

// 2 ta variant: ko'rsatish uchun ham, «Zo'r» (yagona yaxshi yurish)ni aniqlash uchun ham yetadi.
// 3-variant hisobni ~30% sekinlashtiradi, shuning uchun ishlatilmaydi.
function wantedMultipv() { return 2; }

function curNeedsEval() {
  const fen = curFen();
  if (new Chess(fen).isGameOver()) return false;
  const wanted = state.mode === 'analysis' ? state.live || state.coach : state.coach;
  return wanted && !isValid(cache.get(fen), wantedMultipv());
}

/** O'yin tugaganmi: mat/pat/durang, taslim yoki vaqt tugashi. */
const gameEnded = () => state.resigned || !!state.flagged || new Chess(endFen()).isGameOver();

/** Hozir kompyuter yurishi kerakmi. */
function botToMove() {
  if (state.mode !== 'play' || !state.gameOn || gameEnded()) return false;
  return new Chess(endFen()).turn() !== state.playerColor;
}

/** Kompyuterning o'ylash vaqti: soatli o'yinda qolgan vaqtiga qarab qisqaradi. */
function botMs() {
  const c = state.clock;
  if (!c) return PLAY_MS;
  const bot = state.playerColor === 'w' ? 'b' : 'w';
  return Math.round(Math.max(150, Math.min(PLAY_MS, clockLeft(bot) / 40 + c.inc * 0.6)));
}

/** O'yin ketayotganda pozitsiyalar yengilroq baholanadi; o'yin tugagach — tanlangan chuqurlikda. */
const targetDepth = () => (state.mode === 'play' && state.gameOn && !gameEnded() ? Math.min(state.depth, PLAY_EVAL_DEPTH) : state.depth);

/**
 * Kuchi cheklangan Stockfish yurishni «Skill Level + 1» chuqurlikda tanlaydi — undan chuqur qidirish
 * faqat protsessorni qizdiradi. 1320 Elo ≈ 0-daraja, 3190 ≈ 20-daraja.
 */
function botDepth(elo) {
  if (elo >= 3190) return undefined; // to'liq kuch: 3 soniya o'ylaydi
  const level = Math.max(0, (Math.max(1320, elo) - 1320) / (3190 - 1320) * 20);
  return Math.max(6, Math.ceil(level) + 3);
}

/** Keyingi ishni tanlaydi. Bir vaqtda faqat bitta ish ketadi. */
function schedule() {
  if (job || state.reviewing || !engineReady || document.hidden) return;
  // Avval kompyuterning yurishi — u baholash tugashini kutmaydi
  if (botToMove()) {
    // Stockfish'ning eng past darajasi 1320. Undan pastida eng yaxshi 5 yurishni hisoblab,
    // darajaga qarab kuchsizrog'ini tanlaymiz — odamga o'xshab xato qiladi, lekin donani bekorga bermaydi
    if (state.elo < 1320) return runJob({ kind: 'move', fen: endFen(), depth: 10, ms: botMs(), multipv: 5, elo: null, weak: state.elo });
    return runJob({ kind: 'move', fen: endFen(), depth: botDepth(state.elo), ms: botMs(), multipv: 1, elo: state.elo >= 3190 ? null : state.elo });
  }
  // Tahlilsiz rejimda engine faqat kompyuter yurishi uchun ishlaydi (protsessor dam oladi)
  if (state.focus) return;
  // 0) Oldingi pozitsiyani tezkor (14-chuqurlik) tahlil — taxminiy baho darhol chiqishi uchun
  const quick = prevNeedsQuick();
  if (quick) return runJob({ kind: 'eval', fen: quick, depth: PROVISIONAL_DEPTH, ms: MAX_MS, multipv: 2, quick: true });
  // 1) Joriy pozitsiya
  if (curNeedsEval()) return runJob({ kind: 'eval', fen: curFen(), depth: targetDepth(), ms: MAX_MS, multipv: wantedMultipv() });
  // 3) Baholanmagan yurishlar: avval hozir ko'rib turilgan yurish, so'ng o'ynalgan yurishlar
  if (state.coach) {
    const order = [];
    if (state.ply > 0) order.push(state.ply - 1);
    for (let i = 0; i < state.moves.length; i++) order.push(i);
    // 3a) Avval hamma yurishga tezkor (14-chuqurlik) taxminiy baho
    for (const i of order) {
      const m = state.moves[i];
      if (state.marks[i]) continue;
      for (const fen of [m.before, m.after]) {
        if (!new Chess(fen).isGameOver() && !anyEval(fen)) {
          return runJob({ kind: 'eval', fen, depth: PROVISIONAL_DEPTH, ms: MAX_MS, multipv: 2, quick: true });
        }
      }
    }
    // 3b) So'ng tanlangan chuqurlikda aniq baho
    for (const i of order) {
      const m = state.moves[i];
      if (state.marks[i]) continue;
      for (const fen of [m.after, m.before]) {
        if (!new Chess(fen).isGameOver() && !isValid(cache.get(fen), 2)) {
          return runJob({ kind: 'eval', fen, depth: targetDepth(), ms: MAX_MS, multipv: 2 });
        }
      }
    }
  }
  // 4) Bo'sh vaqt: joriy pozitsiyani tejamkor yadrolarda 30-chuqurlikgacha chuqurlashtirish (≤1 daqiqa)
  if (state.deepIdle && engine?.cool && state.mode === 'analysis' && (state.live || state.coach)) {
    const fen = curFen();
    const e = cache.get(fen);
    if (e && !e.tb && e.ev.type !== 'mate' && e.depth < DEEP_IDLE && (e.target || 0) < DEEP_IDLE && !new Chess(fen).isGameOver()) {
      return runJob({ kind: 'eval', fen, depth: DEEP_IDLE, ms: 60000, multipv: 2, idle: true });
    }
  }
  renderEngine();
}

let ticker = null;

// ---------------- Lichess bulut bahosi ----------------
// lichess.org millionlab mashhur pozitsiyalar uchun kuchli serverlarda hisoblangan chuqur tahlilni saqlaydi.
// Pozitsiya bazada bo'lsa — baho ~0.1 s da, 30–60 chuqurlikda va noutbukni qizdirmasdan keladi.
const cloudMiss = new Set(); // bulutda yo'q yoki allaqachon so'ralgan pozitsiyalar (qayta so'ralmaydi)
let cloudPausedUntil = 0;

function cloudUsable(fen) {
  return state.cloud && !cloudMiss.has(fen) && Date.now() >= cloudPausedUntil && navigator.onLine !== false;
}

async function cloudEval(fen) {
  if (!cloudUsable(fen)) return null;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(`https://lichess.org/api/cloud-eval?fen=${encodeURIComponent(fen)}&multiPv=2`, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    clearTimeout(t);
    if (r.status === 429) { cloudPausedUntil = Date.now() + 60000; return null; } // juda ko'p so'rov — 1 daqiqa kutamiz
    if (!r.ok) { cloudMiss.add(fen); return null; }
    const data = await r.json();
    cloudMiss.add(fen); // natija keshga yoziladi — qayta so'rash shart emas
    const lines = (data.pvs || []).map((pv, i) => {
      const ev = pv.mate != null ? { type: 'mate', score: pv.mate } : { type: 'cp', score: pv.cp };
      return { multipv: i + 1, depth: data.depth, pv: pv.moves.split(' '), type: ev.type, score: ev.score, ev, cloud: true };
    });
    if (!lines.length) { cloudMiss.add(fen); return null; }
    if (lines.length < 2 && new Chess(fen).moves().length > 1) { cloudMiss.add(fen); return null; }
    return {
      ev: lines[0].ev, best: lines[0].pv[0], depth: data.depth, ms: 0, multipv: Math.max(2, lines.length), lines,
      nps: 0, knodes: data.knodes, target: data.depth, capped: false, cloud: true,
    };
  } catch {
    cloudPausedUntil = Date.now() + 30000; // tarmoq xatosi — biroz kutamiz
    return null;
  }
}

// ---------------- Endshpil bazasi (Syzygy, ≤7 dona) ----------------
// 7 va undan kam donali pozitsiyalar uchun mukammal natija: har bir yurishning haqiqiy oqibati ma'lum.
const tbMiss = new Set();
const pieceTotal = (fen) => (fen.split(' ')[0].match(/[a-z]/gi) || []).length;

/** Yurish navbatidagi tomon uchun baza natijasini baho ko'rinishiga o'tkazadi. */
function tbScore(category, dtm, dtz) {
  if (category === 'win') return dtm ? { type: 'mate', score: Math.ceil(Math.abs(dtm) / 2) } : { type: 'cp', score: 20000 - Math.min(Math.abs(dtz || 0), 999), tb: true };
  if (category === 'loss') return dtm ? { type: 'mate', score: -Math.ceil(Math.abs(dtm) / 2) } : { type: 'cp', score: -20000 + Math.min(Math.abs(dtz || 0), 999), tb: true };
  if (category === 'draw' || category === 'cursed-win' || category === 'blessed-loss') return { type: 'cp', score: 0, tb: true };
  return null; // maybe-win / unknown — ishonchsiz
}

async function tablebaseEval(fen) {
  if (!state.cloud || tbMiss.has(fen) || Date.now() < cloudPausedUntil) return null;
  const parts = fen.split(' ');
  if (pieceTotal(fen) > 7 || parts[2] !== '-') return null; // rokirovka huquqi bo'lsa baza ishlamaydi
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(`https://tablebase.lichess.ovh/standard?fen=${encodeURIComponent(fen)}`, { signal: ctrl.signal });
    clearTimeout(t);
    if (r.status === 429) { cloudPausedUntil = Date.now() + 60000; return null; }
    if (!r.ok) { tbMiss.add(fen); return null; }
    const d = await r.json();
    const turn = parts[1];
    const own = tbScore(d.category, d.dtm, d.dtz);
    if (!own || !d.moves?.length) { tbMiss.add(fen); return null; }
    // Har bir yurish natijasi raqib nuqtai nazaridan berilgan — teskarisiga aylantiramiz
    const flip = { win: 'loss', loss: 'win', draw: 'draw', 'cursed-win': 'blessed-loss', 'blessed-loss': 'cursed-win' };
    const lines = [];
    for (const mv of d.moves.slice(0, 2)) {
      let ev = tbScore(flip[mv.category] || 'unknown', mv.dtm != null ? -mv.dtm : null, mv.dtz);
      if (!ev) continue;
      if (ev.type === 'mate' && ev.score > 0 && mv.dtm != null) ev = { type: 'mate', score: Math.ceil((Math.abs(mv.dtm) + 1) / 2) };
      if (mv.checkmate) ev = { type: 'mate', score: 1 };
      const w = toWhite(ev, turn);
      lines.push({ multipv: lines.length + 1, depth: 99, pv: [mv.uci], type: w.type, score: w.score, ev: { ...w, tb: ev.tb }, tb: true });
    }
    if (!lines.length) { tbMiss.add(fen); return null; }
    const w = toWhite(own, turn);
    return { ev: { ...w, tb: own.tb }, best: lines[0].pv[0], depth: 99, ms: 0, multipv: 2, lines, nps: 0, target: 99, capped: false, tb: true };
  } catch {
    cloudPausedUntil = Date.now() + 30000;
    return null;
  }
}

/** Avval endshpil bazasi (≤7 dona), so'ng Lichess bulut bahosi. */
async function remoteEval(fen) {
  if (pieceTotal(fen) <= 7 && fen.split(' ')[2] === '-') {
    const tb = await tablebaseEval(fen);
    if (tb) return tb;
  }
  return cloudEval(fen);
}

/** Bulut bahosini keshga yozadi; tanlangan chuqurlikka yetgan bo'lsa true. */
function storeCloud(fen, entry, wantDepth) {
  if (!entry || entry.depth < PROVISIONAL_DEPTH) return false;
  const prev = cache.get(fen);
  if (!prev || entry.depth > prev.depth) cache.set(fen, entry);
  return entry.depth >= wantDepth;
}

async function runJob(j) {
  job = j;
  j.lines = [];
  j.turn = new Chess(j.fen).turn();
  j.start = performance.now();
  if (j.kind === 'move') { syncBoard(); updatePlayStatus(); }
  renderEngine();
  if (j.kind === 'eval' && (cloudUsable(j.fen) || (state.cloud && pieceTotal(j.fen) <= 7 && !tbMiss.has(j.fen)))) {
    const entry = await remoteEval(j.fen);
    if (storeCloud(j.fen, entry, j.depth || 0) || j.aborted) {
      if (job === j) job = null;
      j.done?.();
      computeMarks();
      renderEngine();
      renderVerdict();
      schedule();
      return;
    }
  }
  clearInterval(ticker);
  ticker = setInterval(tick, 150);
  const bm = await engine.go(j.fen, {
    depth: j.depth,
    movetime: j.ms,
    multipv: j.multipv,
    elo: j.elo,
    onInfo: (info) => {
      if (j.aborted) return;
      j.lines[info.multipv - 1] = { ...info, ev: toWhite(info, j.turn) };
      if (j.kind === 'eval' && j.fen === curFen()) {
        scheduleRender();
        if (info.multipv === 1 && info.depth !== j.lastDepth) { j.lastDepth = info.depth; updateProvisional(j); }
      }
    },
  });
  clearInterval(ticker);
  const elapsed = performance.now() - j.start;
  // Juda tez javob g'alati ko'rinadi — kompyuter kamida ~0.7 s «o'ylaydi»
  const minMs = Math.min(700, j.ms / 3);
  if (j.kind === 'move' && !j.aborted && elapsed < minMs) await new Promise((r) => setTimeout(r, minMs - elapsed));
  if (job === j) job = null;
  j.done?.();

  if (j.kind === 'move') {
    if (!j.aborted && bm && bm !== '(none)' && state.mode === 'play' && endFen() === j.fen) {
      if (!atEnd()) state.ply = state.moves.length;
      const mv = j.weak ? weakMove(bm, j.weak, j.lines) : { from: bm.slice(0, 2), to: bm.slice(2, 4), promotion: bm[4] };
      playMove(mv);
    } else {
      syncBoard();
      updatePlayStatus();
    }
  } else if (bm && bm !== '(none)' && j.lines[0]) {
    const lines = j.lines.filter(Boolean);
    const prev = cache.get(j.fen);
    const depth = lines[0].depth;
    const entry = {
      ev: lines[0].ev, best: bm, depth, ms: elapsed, multipv: j.multipv, lines, nps: lines[0].nps,
      target: j.depth, capped: !j.quick && !j.aborted && depth < j.depth, // vaqt chegarasiga yetib to'xtagan
    };
    if (!prev || depth >= prev.depth || (j.multipv > prev.multipv && isValid(entry))) cache.set(j.fen, entry);
    computeMarks();
    const cur = cache.get(curFen());
    if (cur?.lines?.length) updateProvisional({ fen: curFen(), lines: cur.lines });
  }
  renderEngine();
  renderVerdict();
  schedule();
}

/**
 * 1320 Elo'dan past daraja. Engine'ning eng yaxshi 5 yurishidan biri tanlanadi: daraja past bo'lgan
 * sari kuchsizroq yurishlar ko'proq tanlanadi (800 da ko'pincha 1–2 piyodalik xato), lekin
 * yo'qotish chegarasidan katta xato juda kam — odamlar ham donani har yurishda bekorga bermaydi.
 */
function weakMove(bm, elo, lines) {
  const toMove = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
  const cands = lines.filter((l) => l?.pv?.[0]).map((l) => ({
    uci: l.pv[0],
    // Yuruvchi tomon nuqtai nazaridan baho; mat — juda katta son
    cp: l.type === 'mate' ? (l.score > 0 ? 10000 - l.score * 10 : -10000 - l.score * 10) : l.score,
  }));
  if (cands.length < 2) return toMove(bm);
  const weak = Math.min(1, Math.max(0, (1320 - elo) / 520)); // 0 (1320) … 1 (800)
  const top = Math.max(...cands.map((c) => c.cp));
  const temp = 35 + weak * 75; // «ehtiyotsizlik»: 1320 da 35, 800 da 110 santipiyoda
  const cap = Math.random() < weak * 0.08 ? Infinity : 160 + weak * 240; // ba'zan katta xato ham
  const pool = cands.filter((c) => top - c.cp <= cap);
  const w = pool.map((c) => Math.exp(-(top - c.cp) / temp));
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < pool.length; i++) { r -= w[i]; if (r <= 0) return toMove(pool[i].uci); }
  return toMove(bm);
}

function abortJob() {
  if (!job) return Promise.resolve();
  const j = job;
  j.aborted = true;
  const p = new Promise((r) => (j.done = r));
  engine.stop();
  return p;
}

function tick() {
  if (!job) return;
  const d = job.lines[0]?.depth || 0;
  const t = job.depth ? Math.min(1, d / job.depth) : Math.min(1, (performance.now() - job.start) / job.ms);
  const bar = $('thinkBar');
  if (job.fen === curFen()) {
    $('think').classList.remove('idle');
    bar.style.width = t * 100 + '%';
  }
  renderVerdict(true);
}

// ---------------- Har yurish bahosi ----------------
function evalFor(fen) {
  const c = new Chess(fen);
  if (c.isGameOver()) return { ev: terminalEval(c), best: null, lines: [] };
  const e = cache.get(fen);
  return isValid(e, 2) ? e : null;
}

function computeMarks() {
  if (!state.coach) return;
  let newest = -1;
  let upgraded = false;
  state.moves.forEach((m, i) => {
    const cur = state.marks[i];
    if (cur && (cur.review || cur.cls === 'book')) return;
    // Debyut kitobidagi yurish — engine'ni kutmasdan darhol «Kitob»
    if (!cur && bookName(m.after)) {
      state.marks[i] = { cls: 'book', loss: 0, accuracy: 100, best: null, bestSan: null, evBefore: null, evAfter: null, instant: true };
      newest = i;
      return;
    }
    const b = evalFor(m.before);
    const a = evalFor(m.after);
    if (!b || !a || !b.best) return;
    const depth = Math.min(b.depth ?? 99, a.depth ?? 99);
    // Baho bor — faqat ancha chuqurroq tahlil (bulut, bo'sh turganda chuqurlashtirish) kelsa qayta baholaymiz
    if (cur && depth < (cur.depth ?? 0) + 4) return;
    const mk = { ...markFor(m, b.ev, a.ev, b.best, b.lines?.[1]?.ev, state.marks[i - 1]?.cls), depth };
    if (!cur) { state.marks[i] = mk; newest = i; return; }
    if (mk.cls !== cur.cls || Math.abs(mk.accuracy - cur.accuracy) > 0.5) { state.marks[i] = mk; upgraded = true; }
    else cur.depth = depth;
  });
  if (upgraded && newest < 0) { renderMoves(); renderPlayers(); renderVerdict(); renderMark(); }
  if (provisional && state.marks[provisional.i]) provisional = null;
  // Aniq bahosi yo'q yurishlar: qisqa yoki to'xtatilgan (≥14-chuqurlik) tahlildan taxminiy baho
  let provChanged = false;
  state.moves.forEach((m, i) => {
    const k = moveKey(m);
    if (state.marks[i]) { if (provMarks.delete(k)) provChanged = true; return; }
    const b = anyEval(m.before);
    const a = anyEval(m.after);
    if (!b || !a || !b.best) return;
    const prevCls = (state.marks[i - 1] || provMarks.get(state.moves[i - 1] && moveKey(state.moves[i - 1])))?.cls;
    const mk = { ...markFor(m, b.ev, a.ev, b.best, b.lines?.[1]?.ev, prevCls), provisional: true, depth: Math.min(b.depth ?? 99, a.depth ?? 99) };
    const old = provMarks.get(k);
    if (!old || old.cls !== mk.cls || old.depth !== mk.depth) { provMarks.set(k, mk); provChanged = true; }
  });
  if (provChanged) { renderMoves(); renderPlayers(); if (newest < 0) { renderVerdict(); renderMark(); } }
  if (newest >= 0) renderPlayers();
  if (newest >= 0) {
    renderMoves();
    renderVerdict();
    renderMark(newest + 1 === state.ply);
  }
}

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/** Yurishdan keyin raqib kamida 2 ochko material yutib olishi mumkinmi (qurbon). */
function isSacrifice(m) {
  const pos = new Chess(m.after);
  let worst = 0;
  for (const cap of pos.moves({ verbose: true })) {
    if (!cap.captured || VALUE[cap.captured] < 3) continue;
    const next = new Chess(m.after);
    next.move(cap);
    const recapture = next.moves({ verbose: true }).some((x) => x.to === cap.to);
    worst = Math.max(worst, recapture ? VALUE[cap.captured] - VALUE[cap.piece] : VALUE[cap.captured]);
  }
  return worst - (m.captured ? VALUE[m.captured] : 0) >= 2;
}

function markFor(m, evBefore, evAfter, best, second, prevCls) {
  const legalCount = new Chess(m.before).moves().length;
  const book = !!bookName(m.after);
  const r = classify({
    before: evBefore, after: evAfter, second, color: m.color, played: m.lan, best, legalCount,
    book, sacrifice: !book && isSacrifice(m), prevCls,
  });
  let bestSan = null;
  if (best && best !== m.lan) {
    try { bestSan = new Chess(m.before).move({ from: best.slice(0, 2), to: best.slice(2, 4), promotion: best[4] }).san; } catch {}
  }
  return { ...r, best, bestSan, evBefore, evAfter };
}

// ---------------- Engine paneli ----------------
let rafPending = false;
function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; renderEngine(); });
}

const moveNo = (fen) => fen.split(' ')[5];

function pvToSan(fen, pv, max = 12) {
  const chess = new Chess(fen);
  const out = [];
  for (const u of pv.slice(0, max)) {
    try {
      const mv = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
      const n = mv.color === 'w' ? `${moveNo(mv.before)}.` : out.length === 0 ? `${moveNo(mv.before)}…` : '';
      out.push((n ? n + ' ' : '') + mv.san);
    } catch { break; }
  }
  return out;
}

/** Joriy pozitsiya uchun ko'rsatiladigan variantlar: ketayotgan hisob yoki keshdan. */
function currentLines() {
  const fen = curFen();
  if (job && job.kind === 'eval' && job.fen === fen && job.lines.filter(Boolean).length) return { lines: job.lines.filter(Boolean), running: true };
  const c = cache.get(fen);
  if (c) return { lines: c.lines, running: false, entry: c };
  return { lines: [], running: !!(job && job.fen === fen) };
}

function knownEval() {
  const fen = curFen();
  const chess = new Chess(fen);
  if (chess.isGameOver()) return terminalEval(chess);
  const { lines } = currentLines();
  if (lines[0]) return lines[0].ev;
  if (state.review) return state.review.evals[state.ply];
  return state.marks[state.ply - 1]?.evAfter ?? null;
}

function renderEngine() {
  const box = $('lines');
  const fen = curFen();
  const chess = new Chess(fen);
  const ev = knownEval();
  setEval(ev);
  $('bigEval').textContent = ev ? formatEval(ev) : '—';
  const { lines, running, entry } = currentLines();
  const onCur = job && job.fen === fen && job.kind === 'eval';
  $('think').classList.toggle('idle', !onCur);
  if (!onCur) $('thinkBar').style.width = '0';
  $('deepBtn').disabled = !engineReady || state.reviewing || chess.isGameOver() || state.mode === 'play';

  const top = lines[0];
  renderWdl(chess, top);
  if (onCur && top) $('engineInfo').textContent = `O'ylayapti… ${top.depth}-chuqurlik, ${engine.threads} yadro`;
  else if (entry?.tb && top) $('engineInfo').textContent = 'Endshpil bazasi (Syzygy): mukammal natija';
  else if (entry?.cloud && top) $('engineInfo').textContent = `Lichess bulut: ${top.depth}-chuqurlik, ${entry.knodes >= 1e6 ? (entry.knodes / 1e6).toFixed(1) + ' mlrd' : Math.round(entry.knodes / 1e3) + ' mln'} pozitsiya`;
  else if (entry && top) $('engineInfo').textContent = `${top.depth}-chuqurlik, ${(entry.ms / 1000).toFixed(1)} s, ${fmtNps(entry.nps)}`;
  else if (engineMoving()) $('engineInfo').textContent = 'Kompyuter yurish tanlayapti…';
  else $('engineInfo').textContent = engineReady ? 'Dam olmoqda' : '';

  if (chess.isGameOver()) {
    box.innerHTML = `<p class="empty">${gameOverText(chess)}</p>`;
  } else if (!showLines()) {
    box.innerHTML = `<p class="empty">${state.reviewing ? 'O\'yin tahlil qilinmoqda…' : state.mode === 'play' ? 'O\'yin davomida engine variantlari yashirin.' : 'Variantlar yashirin. Ko\'rsatish uchun tepadagi tugmani yoqing.'}</p>`;
  } else if (!lines.length) {
    box.innerHTML = `<p class="empty">${running ? 'Hisoblanmoqda…' : 'Engine navbatda…'}</p>`;
  } else {
    box.innerHTML = '';
    for (const l of lines) {
      const row = document.createElement('div');
      row.className = 'line';
      const side = l.ev.type === 'mate' ? (l.ev.score > 0 ? 'w' : 'b') : l.ev.score >= 0 ? 'w' : 'b';
      row.innerHTML = `<button class="ev ${side}" title="Birinchi yurishni o'ynash">${formatEval(l.ev)}</button><span class="pv">${pvToSan(fen, l.pv).map((s, i) => `<span data-i="${i}">${s}</span>`).join(' ')}</span>`;
      row.querySelectorAll('.pv span').forEach((sp) => (sp.onclick = () => playPv(fen, l.pv, +sp.dataset.i + 1)));
      row.querySelector('.ev').onclick = () => playPv(fen, l.pv, 1);
      box.appendChild(row);
    }
  }
  drawArrows();
}

/** O'yinchilar darajasi: PGN'dagi reytinglar, kompyuterga qarshi o'yinda bot kuchi, aks holda 1500. */
function playerLevel() {
  if (state.level !== 'auto') return +state.level;
  const elos = ['WhiteElo', 'BlackElo'].map((k) => parseInt(state.headers[k], 10)).filter((x) => x > 0);
  if (elos.length) return Math.round(elos.reduce((a, b) => a + b, 0) / elos.length);
  if (state.mode === 'play') return state.elo;
  return 1500;
}

function renderWdl(chess, top) {
  const el = $('wdl');
  if (chess.isGameOver() || !showLines()) { el.classList.add('hidden'); return; }
  const practical = state.wdlMode === 'practical';
  let pct = null;
  if (practical) pct = practicalWdl(knownEval(), playerLevel());
  else if (top?.wdl) pct = wdlToWhite(top.wdl, chess.turn()).map((x) => Math.round(x / 10));
  let fallback = false;
  if (!pct && !practical && top?.cloud) { pct = practicalWdl(knownEval(), playerLevel()); fallback = true; }
  if (!pct) { el.classList.add('hidden'); return; }
  const white = state.headers.White && state.headers.White !== '?' ? state.headers.White : 'Oq';
  const black = state.headers.Black && state.headers.Black !== '?' ? state.headers.Black : 'Qora';
  const caption = practical || fallback ? `~${playerLevel()} darajadagi o'yinchilar uchun` : 'Stockfish: ikkala tomon mukammal o\'ynasa';
  el.classList.remove('hidden');
  el.innerHTML = `
    <div class="wdl-top" title="${caption}">
      <div class="wdl-mode" role="group" aria-label="Ehtimol turi">
        <button data-m="practical" class="${practical ? 'on' : ''}" title="O'yinchilar darajasini hisobga oluvchi amaliy imkoniyat">Amaliy</button>
        <button data-m="engine" class="${practical ? '' : 'on'}" title="Stockfish'ning o'z WDL bahosi">Engine</button>
      </div>
    </div>
    <div class="wdl-nums">
      <div><b>${pct[0]}<small>%</small></b><span><i class="dot w"></i>${esc(white)}</span></div>
      <div class="draw"><b>${pct[1]}<small>%</small></b><span>Durang</span></div>
      <div class="right"><b>${pct[2]}<small>%</small></b><span>${esc(black)}<i class="dot b"></i></span></div>
    </div>
    <div class="wdl-bar"><i class="w" style="width:${pct[0]}%"></i><i class="d" style="width:${pct[1]}%"></i><i class="b" style="width:${pct[2]}%"></i></div>`;
  el.querySelectorAll('.wdl-mode button').forEach((b) => (b.onclick = () => {
    state.wdlMode = b.dataset.m;
    LS.set('chess-wdl-mode', state.wdlMode);
    renderEngine();
  }));
}

function playPv(fen, pv, n) {
  if (curFen() !== fen) return;
  for (const u of pv.slice(0, n)) {
    if (!playMove({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] })) break;
  }
}

const fmtNps = (n) => (!n ? '' : n > 1e6 ? (n / 1e6).toFixed(1) + 'M poz/s' : Math.round(n / 1e3) + 'k poz/s');

function gameOverText(chess) {
  if (chess.isCheckmate()) return `Mat. ${chess.turn() === 'w' ? 'Qora' : 'Oq'} g'alaba qozondi.`;
  if (chess.isStalemate()) return 'Pat — durang.';
  if (chess.isInsufficientMaterial()) return 'Mat qo\'yishga kuch yetmaydi — durang.';
  if (chess.isThreefoldRepetition()) return 'Pozitsiya uch marta takrorlandi — durang.';
  if (chess.isDraw()) return '50 yurish qoidasi — durang.';
  return 'O\'yin tugadi.';
}

let showBestFor = null;

/** Ko'rsatiladigan baho: «Yurish bahosi» o'chiq bo'lsa faqat to'liq tahlil natijalari. */
function shownMark(i) {
  const m = state.marks[i];
  if (m) return state.coach || m.review ? m : null;
  // Hali aniq baho yo'q — engine hisoblayotgan taxminiy baho
  if (!state.coach || !state.moves[i]) return null;
  if (provisional && provisional.i === i && state.moves[i].after === provisional.fen) return provisional.mark;
  return provMarks.get(moveKey(state.moves[i])) || null;
}

/** To'liq yoki taxminiy baho uchun yetarli tahlil (o'yin tugagan pozitsiya ham). */
function anyEval(fen) {
  return evalFor(fen) || quickEval(fen);
}

/**
 * Taxminiy baho: engine 14-chuqurlikka yetishi bilan (≈1 soniya) ko'rsatiladi,
 * tanlangan chuqurlikka yetganda aniq baho bilan almashtiriladi.
 */

/** Taxminiy baho uchun yetarli (to'liq bo'lmasa ham) tahlil. */
function quickEval(fen) {
  const e = cache.get(fen);
  return e && e.best && (e.multipv || 1) >= 2 && e.depth >= PROVISIONAL_DEPTH ? e : null;
}

/** Ko'rib turilgan yurishdan oldingi pozitsiya hali umuman tahlil qilinmaganmi? */
function prevNeedsQuick() {
  const i = state.ply - 1;
  if (i < 0 || !state.coach || state.marks[i]) return null;
  const fen = state.moves[i].before;
  if (new Chess(fen).isGameOver() || evalFor(fen) || quickEval(fen)) return null;
  return fen;
}

function updateProvisional(j) {
  const i = state.ply - 1;
  if (i < 0 || !state.coach || state.marks[i]) return;
  const m = state.moves[i];
  const line = j.lines[0];
  if (m.after !== j.fen || !line || line.depth < PROVISIONAL_DEPTH) return;
  const b = evalFor(m.before) || quickEval(m.before);
  if (!b || !b.best) return;
  const mark = { ...markFor(m, b.ev, line.ev, b.best, b.lines?.[1]?.ev, state.marks[i - 1]?.cls), provisional: true, depth: line.depth };
  const changed = !provisional || provisional.i !== i || provisional.fen !== j.fen || provisional.mark.cls !== mark.cls;
  provisional = { i, fen: j.fen, mark };
  renderVerdict();
  if (changed) { renderMark(true); renderMoves(); }
}

function drawArrows() {
  const shapes = [];
  if (state.focus) { cg?.setAutoShapes(shapes); return; } // o'zingiz chizgan strelkalar qoladi
  if (showLines() && state.arrows) {
    currentLines().lines.slice(0, 3).forEach((l, i) => {
      const u = l.pv[0];
      if (u) shapes.push({ orig: u.slice(0, 2), dest: u.slice(2, 4), brush: i === 0 ? 'turq' : 'turqPale' });
    });
  }
  const m = shownMark(state.ply - 1);
  if (m && m.best && m.bestSan && (showBestFor === state.ply || (state.arrows && ['mistake', 'blunder'].includes(m.cls)))) {
    shapes.push({ orig: m.best.slice(0, 2), dest: m.best.slice(2, 4), brush: 'best' });
  }
  cg?.setAutoShapes(shapes);
}

function setEval(ev) {
  const w = winPercent(ev);
  $('evalbar').classList.toggle('flipped', state.orientation === 'black');
  $('evalWhite').style.height = w + '%';
  const t = $('evalText');
  t.textContent = ev ? formatEval(ev).replace('+', '') : '';
  t.classList.toggle('on-white', w >= 50);
}

// ---------------- Doskadagi baho belgisi ----------------
function renderMark(animate = false) {
  const layer = $('markLayer');
  const wrap = $('boardWrap');
  const m = shownMark(state.ply - 1);
  const mv = state.moves[state.ply - 1];
  if (!m || !mv) {
    layer.innerHTML = '';
    layer.dataset.key = '';
    wrap.style.removeProperty('--lm');
    return;
  }
  const c = CLASSES[m.cls];
  const { left, top } = squarePos(mv.to);
  wrap.style.setProperty('--lm', c.color + '88');
  const key = `${state.ply}-${m.cls}-${state.orientation}`;
  if (layer.dataset.key === key && !animate) return;
  layer.dataset.key = key;
  layer.innerHTML = `<span class="mark ${animate ? 'pop' : ''}" style="left:${left + 12.5}%;top:${top}%;background:${c.color}" title="${c.label}">${c.symbol}</span>`;
}

// ---------------- Hukm bloki ----------------
function renderVerdict(onlyTimer = false) {
  const el = $('verdict');
  const i = state.ply - 1;
  const m = shownMark(i);
  const mv = state.moves[i];
  const waiting = mv && !m && state.coach;
  if (onlyTimer) {
    const t = $('verdictTimer');
    if (t && job) t.textContent = `${((performance.now() - job.start) / 1000).toFixed(1)} s`;
    return;
  }
  if (!mv) {
    el.innerHTML = `<p class="empty">${state.coach ? 'Doskada yuring — har bir yurish shu yerda baholanadi.' : 'Yurish bahosi o\'chiq.'}</p>`;
    return;
  }
  if (!m && !state.coach) {
    el.innerHTML = '<p class="empty">Yurish bahosi o\'chiq. Yoqish uchun tepadagi tugmani bosing.</p>';
    return;
  }
  if (!m) {
    el.innerHTML = waiting
      ? `<div class="verdict-row"><span class="mark-big spin"></span><div><b>${num(mv)}${mv.san}</b><div class="muted">Stockfish baholamoqda… <span id="verdictTimer"></span></div></div></div>`
      : '<p class="empty">Yurish bahosi o\'chiq.</p>';
    return;
  }
  const c = CLASSES[m.cls];
  const evAfter = m.evAfter || evalFor(mv.after)?.ev || (state.ply - 1 === i ? knownEval() : null);
  // «Yaxshiroq edi» faqat haqiqatan bo'shashgan yurishlarda (a'lo yurishda bahosi farqi chuqurlik shovqini)
  const better = m.bestSan && ['good', 'inaccuracy', 'mistake', 'miss', 'blunder'].includes(m.cls)
    ? `<button class="better" id="showBest">Yaxshiroq edi: <b>${m.bestSan}</b> <span class="muted">${formatEval(m.evBefore)}</span></button>`
    : '';
  el.innerHTML = `
    <div class="verdict-row ${m.provisional ? 'provisional' : ''}" style="--c:${c.color}">
      <span class="mark-big">${c.symbol}</span>
      <div class="verdict-text">
        <div class="verdict-title"><b>${num(mv)}${mv.san}</b> <span style="color:${c.color}">${c.label.toLowerCase()}</span></div>
        <div class="muted small">${m.provisional ? `Taxminiy (${m.depth}-chuqurlik), aniqlanmoqda… <span id="verdictTimer"></span>` : m.cls === 'book' && bookName(mv.after) ? esc(bookName(mv.after)) : c.note}</div>
      </div>
      <div class="verdict-eval">${evAfter ? formatEval(evAfter) : ''}</div>
    </div>
    ${better}`;
  const sb = $('showBest');
  if (sb) sb.onclick = () => { showBestFor = state.ply; drawArrows(); };
}

const num = (mv) => `${moveNo(mv.before)}.${mv.color === 'b' ? '..' : ''} `;

// ---------------- Kompyuterga qarshi ----------------
function updatePlayStatus() {
  const el = $('playStatus');
  $('playSetup').classList.toggle('hidden', state.gameOn);
  $('playGame').classList.toggle('hidden', !state.gameOn);
  if (state.mode !== 'play') { el.textContent = ''; return; }
  if (!state.gameOn) { el.textContent = 'Kuch, rang va vaqtni tanlang, so\'ng «O\'yinni boshlash»ni bosing.'; return; }
  const chess = new Chess(endFen());
  const st = $('pgStatus');
  const over = gameEnded();
  let text, cls;
  if (state.resigned) { text = 'Siz taslim bo\'ldingiz.'; cls = 'over'; }
  else if (state.flagged) { text = flagText(); cls = 'over'; }
  else if (chess.isGameOver()) { text = gameOverText(chess); cls = 'over'; }
  else if (!atEnd()) { text = 'Siz oldingi yurishni ko\'ryapsiz — davom etish uchun ⏭ ni bosing.'; cls = 'wait'; }
  else if (chess.turn() === state.playerColor) { text = 'Sizning navbatingiz'; cls = 'you'; }
  else { text = 'Kompyuter o\'ylayapti…'; cls = 'bot'; }
  st.textContent = text;
  st.className = `pg-status ${cls}`;
  $('resignBtn').classList.toggle('hidden', over);
  $('reviewGameBtn').classList.toggle('hidden', !over);
  const bot = state.elo >= 3190 ? 'Stockfish (maks)' : `Stockfish ${state.elo}`;
  $('pgMeta').textContent = `${state.playerColor === 'w' ? 'Oq' : 'Qora'} bilan · ${bot}${state.clock ? ` · ${state.clock.label}` : ''}`;
  document.querySelector('.pg-live').textContent = over ? 'O\'yin tugadi' : 'O\'yin ketmoqda';
}

function resign() {
  if (!state.gameOn || state.resigned) return;
  state.resigned = true;
  state.headers.Result = state.playerColor === 'w' ? '0-1' : '1-0';
  state.headers.Termination = 'Taslim';
  abortJob();
  onPositionChange();
}

function newGameSetup() {
  abortJob();
  state.gameOn = false;
  state.resigned = false;
  resetGame(START);
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
  $('playPanel').classList.toggle('hidden', mode !== 'play');
  $('enginePanel').classList.toggle('dim', mode === 'play');
  if (engineMoving()) abortJob();
  clockSyncPause();
  onPositionChange();
}

function startPlay() {
  let c = document.querySelector('input[name=color]:checked').value;
  if (c === 'r') c = Math.random() < 0.5 ? 'w' : 'b';
  state.playerColor = c;
  state.orientation = c === 'w' ? 'white' : 'black';
  const bot = state.elo >= 3190 ? 'Stockfish (maks)' : `Stockfish (${state.elo})`;
  state.headers = { White: c === 'w' ? 'Siz' : bot, Black: c === 'b' ? 'Siz' : bot };
  state.gameOn = true;
  state.resigned = false;
  state.gameSaved = false;
  state.gameId = Date.now().toString(36);
  abortJob();
  engine?.newGame();
  resetGame(START);
  clockStart();
  toast(c === 'w' ? 'O\'yin boshlandi — siz oq bilan, birinchi yurish sizniki.' : 'O\'yin boshlandi — siz qora bilan, kompyuter birinchi yuradi.');
}

// ---------------- Soat ----------------
function parseTc(v) {
  if (!v || v === 'none') return null;
  const [b, i] = v.split('+').map(Number);
  return { base: b * 1000, inc: i * 1000, label: `${b / 60}+${i}` };
}

function clockStart() {
  const tc = parseTc(state.tc);
  // Soat oqning birinchi yurishidan keyin yura boshlaydi
  state.clock = tc ? { ...tc, w: tc.base, b: tc.base, side: null, since: 0, paused: false } : null;
  clockSyncPause();
  renderPlayers();
  updatePlayStatus();
}

function clockLeft(color) {
  const c = state.clock;
  if (!c) return 0;
  const t = c.side === color && !c.paused ? c[color] - (performance.now() - c.since) : c[color];
  return Math.max(0, t);
}

function clockCommit() {
  const c = state.clock;
  if (!c?.side || c.paused) return;
  c[c.side] = clockLeft(c.side);
  c.since = performance.now();
}

function clockOnMove(color) {
  const c = state.clock;
  if (!c || state.flagged) return;
  clockCommit();
  if (c.side === color) c[color] += c.inc;
  c.side = color === 'w' ? 'b' : 'w';
  c.since = performance.now();
}

function clockStop() {
  const c = state.clock;
  if (!c) return;
  clockCommit();
  c.side = null;
}

/** Vkladka yashirin yoki «Tahlil» ochiq bo'lsa, soat to'xtab turadi (kompyuter ham shu payt yurmaydi). */
function clockSyncPause() {
  const c = state.clock;
  if (!c) return;
  const pause = document.hidden || state.mode !== 'play';
  if (pause && !c.paused) { clockCommit(); c.paused = true; }
  else if (!pause && c.paused) { c.paused = false; c.since = performance.now(); }
}

function fmtClock(ms) {
  if (ms < 10000) return `0:0${Math.floor(ms / 1000)}.${Math.floor((ms % 1000) / 100)}`;
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function clockRender() {
  const c = state.clock;
  if (!c) return;
  for (const el of document.querySelectorAll('.clock[data-c]')) {
    const col = el.dataset.c;
    const ms = clockLeft(col);
    el.textContent = fmtClock(ms);
    el.classList.toggle('run', c.side === col && !c.paused);
    el.classList.toggle('low', ms < 20000);
  }
}

function clockTick() {
  const c = state.clock;
  if (!c) return;
  clockRender();
  if (c.side && !c.paused && state.gameOn && clockLeft(c.side) <= 0) flag(c.side);
}

/** Mat qo'yishga kuchi bormi (vaqt tugaganda raqibda faqat shoh yoki bitta yengil dona bo'lsa — durang). */
function canMate(fen, color) {
  const pcs = fen.split(' ')[0].replace(/[\d/]/g, '').split('')
    .filter((ch) => (color === 'w' ? ch === ch.toUpperCase() : ch === ch.toLowerCase()) && !/k/i.test(ch));
  return pcs.some((p) => /[pqr]/i.test(p)) || pcs.length >= 2;
}

function flag(color) {
  clockStop();
  state.clock[color] = 0;
  state.flagged = color;
  const opp = color === 'w' ? 'b' : 'w';
  state.headers.Result = !canMate(endFen(), opp) ? '1/2-1/2' : color === 'w' ? '0-1' : '1-0';
  state.headers.Termination = 'Vaqt tugadi';
  abortJob();
  onPositionChange();
}

function flagText() {
  const draw = state.headers.Result === '1/2-1/2';
  if (state.flagged === state.playerColor) return draw ? 'Vaqtingiz tugadi, lekin kompyuterda mat uchun kuch yetmaydi — durang.' : 'Vaqtingiz tugadi — kompyuter yutdi.';
  return draw ? 'Kompyuterning vaqti tugadi, lekin sizda mat uchun kuch yetmaydi — durang.' : 'Kompyuterning vaqti tugadi — siz yutdingiz!';
}

// ---------------- O'ynalgan o'yinlar ----------------
const GAMES_KEY = 'chess-games';
const RESULT_UZ = { win: 'G\'alaba', loss: 'Mag\'lubiyat', draw: 'Durang' };
const MONTHS = ['yan', 'fev', 'mar', 'apr', 'may', 'iyn', 'iyl', 'avg', 'sen', 'okt', 'noy', 'dek'];

/** O'yin tugaganini aniqlaydi: soatni to'xtatadi va o'yinni ro'yxatga saqlaydi (bir marta). */
function checkGameEnd() {
  if (state.mode !== 'play' || !state.gameOn || state.gameSaved || !gameEnded()) return;
  clockStop();
  const chess = new Chess(endFen());
  if (!state.resigned && !state.flagged) {
    state.headers.Result = chess.isCheckmate() ? (chess.turn() === 'w' ? '0-1' : '1-0') : '1/2-1/2';
    state.headers.Termination = chess.isCheckmate() ? 'Mat' : chess.isStalemate() ? 'Pat' : 'Durang';
  }
  state.gameSaved = true;
  saveGameRecord();
}

function saveGameRecord() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  state.headers = {
    Event: 'Shaxmat Tahlil — kompyuterga qarshi',
    Date: `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`,
    ...state.headers,
    ...(state.clock ? { TimeControl: `${state.clock.base / 1000}+${state.clock.inc / 1000}` } : {}),
  };
  const res = state.headers.Result;
  const result = res === '1/2-1/2' ? 'draw' : (res === '1-0') === (state.playerColor === 'w') ? 'win' : 'loss';
  const rec = {
    id: state.gameId, ts: Date.now(), pgn: exportPgn(), result, color: state.playerColor, elo: state.elo,
    tc: state.clock?.label || null, moves: Math.ceil(state.moves.length / 2), reason: state.headers.Termination || '',
  };
  const list = LS.get(GAMES_KEY, []).filter((g) => g.id !== rec.id);
  list.unshift(rec);
  LS.set(GAMES_KEY, list.slice(0, 200));
  save();
  renderGames();
}

function fmtDate(ts) {
  const d = new Date(ts);
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const today = new Date().toDateString() === d.toDateString();
  return today ? `Bugun, ${time}` : `${d.getDate()}-${MONTHS[d.getMonth()]}, ${time}`;
}

function renderGames() {
  const list = LS.get(GAMES_KEY, []);
  $('gamesBlock').classList.toggle('hidden', !list.length);
  const wins = list.filter((g) => g.result === 'win').length;
  $('gamesCount').textContent = list.length ? `${list.length} ta o'yin, ${wins} g'alaba` : '';
  $('gamesList').innerHTML = list.map((g) => `
    <li>
      <button class="game-row" data-id="${esc(g.id)}" title="Ochish va tahlil qilish">
        <span class="g-res ${g.result}">${RESULT_UZ[g.result]}</span>
        <span class="g-main">
          <b>Stockfish ${g.elo >= 3190 ? 'maks' : g.elo}</b>
          <small>${g.color === 'w' ? 'Oq' : 'Qora'} bilan · ${g.tc || 'soatsiz'} · ${g.moves} yurish${g.reason ? ` · ${esc(g.reason)}` : ''}</small>
        </span>
        <span class="g-date">${fmtDate(g.ts)}</span>
      </button>
      <button class="g-del" data-del="${esc(g.id)}" title="O'chirish" aria-label="O'yinni o'chirish">×</button>
    </li>`).join('');
}

function openGame(id) {
  const g = LS.get(GAMES_KEY, []).find((x) => x.id === id);
  if (!g) return;
  state.orientation = g.color === 'w' ? 'white' : 'black';
  try { importText(g.pgn); } catch { toast('O\'yinni ochib bo\'lmadi.'); return; }
  toast('O\'yin ochildi. To\'liq tahlil uchun «O\'yinni to\'liq tahlil qilish»ni bosing.');
  if (matchMedia('(max-width: 1020px)').matches) window.scrollTo({ top: 0, behavior: 'smooth' });
}

function deleteGame(id) {
  if (!confirm('Bu o\'yin ro\'yxatdan o\'chirilsinmi?')) return;
  LS.set(GAMES_KEY, LS.get(GAMES_KEY, []).filter((g) => g.id !== id));
  renderGames();
}

// ---------------- O'yinni to'liq tahlil qilish ----------------
let cancelReview = false;
let reviewEngine = null; // to'liq tahlil uchun vaqtinchalik engine (tez yadrolar)

/** Tahlil jarayonida joriy pozitsiyaning chuqurligi va vaqti — «qotib qoldi» degan taassurot bo'lmasin. */
let progInfo = null; // { prog, base, depth, target, label, start }
function drawProg() {
  if (!progInfo) return;
  const { prog, base, depth, target, label, start } = progInfo;
  const sec = Math.floor((performance.now() - start) / 1000);
  prog.querySelector('span').textContent = `${base}, ${depth || '…'}/${target}-chuqurlik · ${sec} s${label}`;
}
function startProg(prog, base, target, label) {
  progInfo = { prog, base, depth: 0, target, label, start: performance.now() };
  drawProg();
}
function liveProg(prog, base, info, target, label) {
  if (info.multipv && info.multipv !== 1) return;
  if (!progInfo || progInfo.base !== base) startProg(prog, base, target, label);
  progInfo.depth = info.depth;
  drawProg();
}

async function runReview() {
  if (state.reviewing) { cancelReview = true; (reviewEngine || engine)?.stop(); return; }
  if (!state.moves.length) { toast('Avval yurishlar qiling yoki PGN yuklang.'); return; }
  if (!engineReady) { toast('Engine hali yuklanmoqda.'); return; }
  if (state.mode === 'play') setMode('analysis');
  const rd = +$('reviewDepth').value;
  state.reviewing = true;
  cancelReview = false;
  await abortJob();
  $('reviewBtn').textContent = 'To\'xtatish';
  const prog = $('reviewProgress');
  prog.classList.remove('hidden');
  hideReview();
  syncBoard();
  renderEngine();

  const n = state.moves.length;
  const evals = new Array(n + 1);
  const best = new Array(n + 1);
  const second = new Array(n + 1);
  // Debyut kitobidagi yurishlar engine'siz «Kitob» bo'ladi — ular atrofidagi pozitsiyalarni
  // to'liq chuqurlikda hisoblash shart emas (grafik uchun qisqa baho yetarli).
  const isBook = state.moves.map((m) => !!bookName(m.after));
  const need = Array.from({ length: n + 1 }, (_, i) => (i < n && !isBook[i]) || (i > 0 && !isBook[i - 1]));
  const total = need.filter(Boolean).length;

  // Salqin rejimda to'liq tahlil vaqtincha tez yadrolardagi alohida engine'da bajariladi
  let rev = engine;
  if (engine.cool && nativeInfo.ok && state.fastReview) {
    try {
      const e = new Engine('native', nativeInfo.pcores || 4);
      await e.ready;
      rev = e;
    } catch {}
  }
  reviewEngine = rev;
  const label = rev === engine ? '' : ', tez yadrolar';
  // Brauzer engine'i (WASM) Mac engine'idan ancha sekin — vaqt chegaralari qisqaroq
  const browser = !ENGINES[rev.key]?.native;
  const posMs = browser ? BROWSER_REVIEW_MS : MAX_MS;
  // Natija hal bo'lgan pozitsiyada (kimdir +5 dan ko'p yutib turibdi yoki mat) chuqur hisob baholarni o'zgartirmaydi
  const decisive = (ev) => ev && (ev.type === 'mate' || Math.abs(ev.score) >= 500);
  const progTimer = setInterval(drawProg, 1000);
  let done = 0;

  for (let i = 0; i <= n; i++) {
    if (cancelReview) break;
    const fen = fenAt(i);
    const chess = new Chess(fen);
    prog.querySelector('div').style.width = `${(done / Math.max(1, total)) * 100}%`;
    prog.querySelector('span').textContent = `${done} / ${total} pozitsiya, ${rd}-chuqurlik${label}`;
    if (chess.isGameOver()) { evals[i] = terminalEval(chess); if (need[i]) done++; continue; }
    const cached = cache.get(fen);
    const d = decisive(evals[i - 1]) ? Math.min(rd, DECISIVE_DEPTH) : rd;
    if (!cached || cached.depth < d) {
      const ce = await remoteEval(fen);
      if (storeCloud(fen, ce, rd)) {
        const e = cache.get(fen);
        evals[i] = e.ev; best[i] = e.best; second[i] = e.lines[1]?.ev;
        if (need[i]) done++;
        continue;
      }
    }
    if (!need[i]) {
      // Faqat grafik uchun: keshdagi yoki juda qisqa (12-chuqurlik) baho
      if (cached) { evals[i] = cached.ev; best[i] = cached.best; continue; }
      const got = [];
      const bm = await rev.go(fen, { depth: 12, multipv: 1, onInfo: (info) => { got[0] = toWhite(info, chess.turn()); } });
      evals[i] = got[0] || { type: 'cp', score: 0 };
      best[i] = bm;
      continue;
    }
    done++;
    if (cached && (cached.depth >= d || cached.ev.type === 'mate') && cached.multipv >= 2) { evals[i] = cached.ev; best[i] = cached.best; second[i] = cached.lines[1]?.ev; continue; }
    const got = [];
    const base = `${done} / ${total} pozitsiya`;
    startProg(prog, base, d, label);
    const bm = await rev.go(fen, { depth: d, movetime: posMs, multipv: 2, onInfo: (info) => { got[info.multipv - 1] = { ...info, ev: toWhite(info, chess.turn()) }; liveProg(prog, base, info, d, label); } });
    if (cancelReview) break;
    best[i] = bm;
    evals[i] = got[0] ? got[0].ev : { type: 'cp', score: 0 };
    second[i] = got[1]?.ev;
    if (got[0] && (!cached || cached.depth < got[0].depth)) {
      cache.set(fen, { ev: evals[i], best: bm, depth: got[0].depth, ms: got[0].time || 0, multipv: 2, lines: got.filter(Boolean), nps: got[0].nps, target: d, capped: got[0].depth < d });
    }
  }
  // 2-bosqich: shubhali yurishlar (xato, noaniqlik, «Zo'r», «Ajoyib») chuqurroq qayta tekshiriladi,
  // toki qisqa tahlilda ko'rinmagan taktika tufayli noto'g'ri belgi qo'yilmasin.
  // Brauzer engine'i (WASM) Mac engine'idan ancha sekin: tekshiruv yengilroq, aks holda
  // 15+ yurish bir necha daqiqa davom etib, kompyuterni qizdiradi
  const vd = browser ? rd + 2 : Math.min(rd + 4, 26);
  // Salqin rejimdagi sekin engine'da har bir tekshiruv ko'pi bilan oddiy pozitsiyacha vaqt oladi
  const verifyMs = browser ? BROWSER_VERIFY_MS : rev.cool ? MAX_MS : VERIFY_MS;
  if (!cancelReview) {
    const CHECK = new Set(['brilliant', 'great', 'mistake', 'miss', 'blunder', ...(browser ? [] : ['inaccuracy'])]);
    const pos = new Set();
    let prev = null;
    state.moves.forEach((m, i) => {
      if (isBook[i] || !evals[i] || !evals[i + 1]) { prev = isBook[i] ? 'book' : null; return; }
      const cls = markFor(m, evals[i], evals[i + 1], best[i], second[i], prev).cls;
      prev = cls;
      if (CHECK.has(cls)) { pos.add(i); pos.add(i + 1); }
    });
    const todo = [...pos].sort((x, y) => x - y).filter((i) => {
      const fen = fenAt(i);
      if (new Chess(fen).isGameOver()) return false;
      if (decisive(evals[i])) return false; // natija hal bo'lgan — chuqurroq hisob belgini o'zgartirmaydi
      const e = cache.get(fen);
      return !(e && (e.depth >= vd || e.ev.type === 'mate') && e.multipv >= 2);
    });
    for (let k = 0; k < todo.length && !cancelReview; k++) {
      const i = todo[k];
      const fen = fenAt(i);
      const chess = new Chess(fen);
      prog.querySelector('div').style.width = `${(k / todo.length) * 100}%`;
      prog.querySelector('span').textContent = `Xatolarni tekshirish: ${k + 1} / ${todo.length}, ${vd}-chuqurlik${label}`;
      const got = [];
      const base = `Xatolarni tekshirish: ${k + 1} / ${todo.length}`;
      startProg(prog, base, vd, label);
      const bm = await rev.go(fen, { depth: vd, movetime: verifyMs, multipv: 2, onInfo: (info) => { got[info.multipv - 1] = { ...info, ev: toWhite(info, chess.turn()) }; liveProg(prog, base, info, vd, label); } });
      if (cancelReview || !got[0] || !bm) break;
      const old = cache.get(fen);
      if (old && old.depth >= got[0].depth) continue;
      best[i] = bm;
      evals[i] = got[0].ev;
      second[i] = got[1]?.ev;
      cache.set(fen, { ev: evals[i], best: bm, depth: got[0].depth, ms: got[0].time || 0, multipv: 2, lines: got.filter(Boolean), nps: got[0].nps, target: vd, capped: got[0].depth < vd });
    }
  }
  clearInterval(progTimer);
  progInfo = null;
  const hung = rev.dead && !cancelReview;
  if (hung) cancelReview = true;
  if (rev !== engine) rev.terminate();
  reviewEngine = null;
  state.reviewing = false;
  $('reviewBtn').textContent = 'O\'yinni to\'liq tahlil qilish';
  prog.classList.add('hidden');
  if (cancelReview) { toast(hung ? 'Engine javob bermadi — tahlil to\'xtatildi. Qaytadan bosing.' : 'Tahlil to\'xtatildi.'); onPositionChange(); return; }

  state.marks = [];
  state.moves.forEach((m, i) => {
    state.marks[i] = isBook[i]
      ? { cls: 'book', loss: 0, accuracy: 100, best: null, bestSan: null, evBefore: evals[i], evAfter: evals[i + 1], review: true }
      : { ...markFor(m, evals[i], evals[i + 1], best[i], second[i], state.marks[i - 1]?.cls), review: true };
  });
  state.review = { evals, best, depth: rd };
  showReview();
  onPositionChange();
}

function hideReview() { $('reviewResult').classList.add('hidden'); }

function showReview() {
  $('reviewResult').classList.remove('hidden');
  drawGraph();
  const acc = { w: [], b: [] };
  const counts = { w: {}, b: {} };
  const phase = { w: {}, b: {} };
  state.moves.forEach((m, i) => {
    const x = state.marks[i];
    counts[m.color][x.cls] = (counts[m.color][x.cls] || 0) + 1;
    if (x.cls === 'forced') return;
    acc[m.color].push(x.accuracy);
    const ph = phaseOf(i, m.before, x.cls === 'book');
    (phase[m.color][ph] ||= []).push(x.accuracy);
  });
  const accW = overallAccuracy(acc.w);
  const accB = overallAccuracy(acc.b);
  const name = (c) => {
    const n = state.headers[c === 'w' ? 'White' : 'Black'];
    return n && n !== '?' ? n : c === 'w' ? 'Oq' : 'Qora';
  };
  const fmt = (a) => (a == null ? '—' : a.toFixed(1));
  const rating = (a) => (a == null ? '—' : ratingFromAccuracy(a));
  const badge = (k) => `<span class="badge" style="background:${CLASSES[k].color}">${CLASSES[k].symbol}</span>`;
  const phaseCell = (c, ph) => {
    const a = phase[c][ph] ? overallAccuracy(phase[c][ph]) : null;
    if (a == null) return '<td class="muted">—</td>';
    return `<td>${badge(accuracyClass(a))}<span>${a.toFixed(0)}</span></td>`;
  };
  const shown = CLASS_ORDER.filter((k) => k !== 'forced' || counts.w[k] || counts.b[k]);
  $('summary').innerHTML = `
    <table class="sheet">
      <thead><tr><th></th><th><span class="dot w"></span>${esc(name('w'))}</th><th><span class="dot b"></span>${esc(name('b'))}</th></tr></thead>
      <tbody>
        <tr class="big"><td>Aniqlik</td><td><b>${fmt(accW)}</b><small class="muted">/100</small></td><td><b>${fmt(accB)}</b><small class="muted">/100</small></td></tr>
        <tr class="big"><td>O'yin reytingi <small class="muted">(taxminiy)</small></td><td><b>${rating(accW)}</b></td><td><b>${rating(accB)}</b></td></tr>
      </tbody>
    </table>
    <table class="counts">
      ${shown.map((k) => `<tr data-cls="${k}" title="Keyingi «${CLASSES[k].label.toLowerCase()}» yurishga o'tish"><td style="color:${counts.w[k] ? CLASSES[k].color : ''}">${counts.w[k] || 0}</td><td>${badge(k)}${CLASSES[k].label}</td><td style="color:${counts.b[k] ? CLASSES[k].color : ''}">${counts.b[k] || 0}</td></tr>`).join('')}
    </table>
    <div class="phase-title">O'yin bosqichlari bo'yicha</div>
    <table class="phases">
      ${Object.entries(PHASES).map(([ph, label]) => `<tr><td>${label}</td>${phaseCell('w', ph)}${phaseCell('b', ph)}</tr>`).join('')}
    </table>`;
  $('summary').querySelectorAll('tr[data-cls]').forEach((tr) => (tr.onclick = () => jumpToNext(tr.dataset.cls)));
}

function jumpToNext(cls) {
  const ms = state.marks;
  for (let k = 1; k <= ms.length; k++) {
    const i = (state.ply - 1 + k) % ms.length;
    if (ms[i]?.cls === cls) { goTo(i + 1); return; }
  }
}

function drawGraph() {
  const svg = $('graph');
  const r = state.review;
  const W = 600, H = 120;
  const n = r.evals.length - 1;
  const x = (i) => (n === 0 ? 0 : (i / n) * W);
  const y = (ev) => H - (winPercent(ev) / 100) * H;
  let d = `M0,${H} `;
  r.evals.forEach((ev, i) => (d += `L${x(i).toFixed(1)},${y(ev).toFixed(1)} `));
  d += `L${W},${H} Z`;
  const dots = state.marks
    .map((m, i) => (['mistake', 'blunder', 'inaccuracy', 'miss', 'brilliant', 'great'].includes(m.cls) ? `<circle cx="${x(i + 1)}" cy="${y(r.evals[i + 1])}" r="4.5" fill="${CLASSES[m.cls].color}" stroke="#ffffff" stroke-width="1.5" />` : ''))
    .join('');
  svg.innerHTML = `
    <rect class="g-bg" width="${W}" height="${H}" />
    <path class="g-area" d="${d}" />
    <path class="g-line" d="${r.evals.map((ev, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(ev).toFixed(1)}`).join(' ')}" />
    <line class="g-mid" x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke-dasharray="3 5" stroke-width="1" />
    ${dots}
    <line id="graphCursor" class="g-cur" x1="0" x2="0" y1="0" y2="${H}" stroke-width="2" />`;
  svg.onclick = (e) => {
    const rect = svg.getBoundingClientRect();
    goTo(Math.round(((e.clientX - rect.left) / rect.width) * n));
  };
  updateGraphCursor();
}

function updateGraphCursor() {
  const c = document.getElementById('graphCursor');
  if (!c || !state.review) return;
  const n = state.review.evals.length - 1;
  const xx = n === 0 ? 0 : (state.ply / n) * 600;
  c.setAttribute('x1', xx);
  c.setAttribute('x2', xx);
}

// ---------------- Ko'rinish ----------------
function renderMoves() {
  const box = $('moveList');
  let html = '';
  const blackFirst = state.startFen.split(' ')[1] === 'b';
  state.moves.forEach((m, i) => {
    if (m.color === 'w' || i === 0) html += `<span class="no">${moveNo(m.before)}</span>`;
    if (i === 0 && blackFirst) html += `<span class="mv empty-cell">…</span>`;
    const mk = shownMark(i);
    const badge = mk ? `<i class="badge ${mk.provisional ? 'prov' : ''}" style="background:${CLASSES[mk.cls].color}" title="${CLASSES[mk.cls].label}${mk.provisional ? ' (taxminiy)' : ''}">${CLASSES[mk.cls].symbol}</i>` : '';
    html += `<button class="mv ${i + 1 === state.ply ? 'cur' : ''}" data-ply="${i + 1}">${m.san}${badge}</button>`;
  });
  box.innerHTML = html || '<p class="empty">Hali yurish yo\'q. Doskada yuring yoki PGN yuklang.</p>';
  box.querySelectorAll('.mv[data-ply]').forEach((el) => (el.onclick = () => goTo(+el.dataset.ply)));
  // Faqat ro'yxatning o'zini aylantiramiz (butun panel sakramasin)
  const cur = box.querySelector('.cur');
  if (cur) {
    const top = cur.offsetTop; // .movelist position: relative
    if (top < box.scrollTop) box.scrollTop = top - 4;
    else if (top + cur.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + cur.offsetHeight - box.clientHeight + 4;
  }
  let opening = '';
  for (let k = state.ply; k > 0 && !opening; k--) opening = bookName(fenAt(k)) || '';
  $('opening').textContent = opening;
  $('opening').title = opening;
}

/** O'yinchining aniqligi va o'yin reytingi — baholangan yurishlari bo'yicha. */
function playerStats(color) {
  const list = [];
  let total = 0;
  let engineRated = 0;
  let prov = 0;
  state.moves.forEach((m, i) => {
    if (m.color !== color) return;
    total++;
    const x = state.marks[i] || (state.coach ? provMarks.get(moveKey(m)) : null);
    if (x?.provisional) prov++;
    if (x && x.cls !== 'forced') list.push(x.accuracy);
    if (x && x.cls !== 'book') engineRated++;
  });
  const acc = overallAccuracy(list);
  return acc == null || !engineRated ? null : { acc, rating: ratingFromAccuracy(acc), rated: list.length, total, prov, full: !!state.review };
}

function statsHtml(c) {
  if (!state.coach && !state.review) return '';
  const s = playerStats(c);
  if (!s) {
    if (!state.moves.some((m) => m.color === c)) return '';
    // Hali faqat debyut (kitob) yurishlari bor — raqamlar debyutdan keyin chiqadi
    return `<span class="pstats partial" title="Aniqlik va o'yin reytingi debyutdan keyingi birinchi yurish baholangach chiqadi.">
      <span class="pstat"><b>—</b><small>aniqlik</small></span>
      <span class="pstat"><b>—</b><small>reyting</small></span>
    </span>`;
  }
  const partial = !s.full && (s.rated < s.total || s.prov > 0);
  const title = `${s.rated} ta yurish bo'yicha${s.full ? ' (to\'liq tahlil)' : ''}. Reyting — bitta o'yin bo'yicha taxminiy.`;
  return `<span class="pstats ${partial ? 'partial' : ''}" title="${title}">
    <span class="pstat" style="--c:${CLASSES[accuracyClass(s.acc)].color}"><b>${s.acc.toFixed(1)}</b><small>aniqlik</small></span>
    <span class="pstat"><b>${s.rating}</b><small>reyting</small></span>
  </span>`;
}

const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const START_COUNT = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const PIECE_NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen' };
const PIECE_UZ = { p: 'piyoda', n: 'ot', b: 'fil', r: 'ruh', q: 'farzin' };

/** Doskadagi donalardan: kim nimani olgan va material farqi (oq nuqtai nazaridan). */
function materialInfo(fen) {
  const count = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const ch of fen.split(' ')[0]) {
    const t = ch.toLowerCase();
    if (!(t in PIECE_VALUE)) continue;
    count[ch === t ? 'b' : 'w'][t]++;
  }
  const score = (c) => Object.keys(PIECE_VALUE).reduce((a, t) => a + count[c][t] * PIECE_VALUE[t], 0);
  // captured[c] — c tomon olgan (raqib yo'qotgan) donalar
  const captured = { w: {}, b: {} };
  for (const c of ['w', 'b']) {
    const opp = c === 'w' ? 'b' : 'w';
    for (const t of Object.keys(PIECE_VALUE)) captured[c][t] = Math.max(0, START_COUNT[t] - count[opp][t]);
  }
  return { captured, diff: score('w') - score('b') };
}

function capturedHtml(c, info) {
  const opp = c === 'w' ? 'black' : 'white';
  const groups = ['q', 'r', 'b', 'n', 'p']
    .filter((t) => info.captured[c][t] > 0)
    .map((t) => `<span class="cap-group" title="${info.captured[c][t]} ta ${PIECE_UZ[t]}">${`<piece class="${PIECE_NAME[t]} ${opp}"></piece>`.repeat(info.captured[c][t])}</span>`)
    .join('');
  const adv = c === 'w' ? info.diff : -info.diff;
  if (!groups && adv <= 0) return '';
  return `<span class="captured cg-wrap">${groups}${adv > 0 ? `<b class="adv" title="Material ustunligi">+${adv}</b>` : ''}</span>`;
}

function renderPlayers() {
  const h = (k) => (state.headers[k] && state.headers[k] !== '?' ? state.headers[k] : null);
  const name = { w: h('White') || 'Oq', b: h('Black') || 'Qora' };
  const elo = { w: h('WhiteElo'), b: h('BlackElo') };
  const mat = materialInfo(curFen());
  const tag = (c) => `<span class="dot ${c}"></span><span class="pname">${esc(name[c])}</span>${elo[c] ? `<span class="pelo">${esc(elo[c])}</span>` : ''}${capturedHtml(c, mat)}${statsHtml(c)}`;
  const top = state.orientation === 'white' ? 'b' : 'w';
  const bottom = top === 'w' ? 'b' : 'w';
  const chess = new Chess(curFen());
  const turn = chess.isGameOver() ? null : chess.turn();
  const clock = (c) => (state.clock ? `<span class="clock" data-c="${c}"></span>` : '');
  $('topPlayer').innerHTML = tag(top) + clock(top);
  $('bottomPlayer').innerHTML = tag(bottom) + clock(bottom);
  clockRender();
  $('topPlayer').classList.toggle('to-move', turn === top);
  $('bottomPlayer').classList.toggle('to-move', turn === bottom);
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

// ---------------- Import / eksport ----------------
function resetGame(fen, moves = [], headers) {
  state.clock = null;
  state.flagged = null;
  state.startFen = fen;
  state.moves = moves;
  state.marks = [];
  provisional = null;
  state.ply = 0;
  state.review = null;
  showBestFor = null;
  if (headers) state.headers = headers;
  hideReview();
  onPositionChange();
  save();
}

const isFen = (t) => !t.includes('\n') && /^[rnbqkpRNBQKP1-8]+(\/[rnbqkpRNBQKP1-8]+){7} [wb]\b/.test(t.trim());

/**
 * Lichess/Chess.com PGN'idan izohlar ({…}, ;…), variantlar ((…), ichma-ich ham) va NAG'larni ($1) olib tashlaydi.
 * chess.js ketma-ket ikki izohni yoki variant ichidagi izohlarni o'qiy olmaydi.
 */
function cleanPgn(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const head = [];
  let i = 0;
  for (; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^\[.*\]$/.test(l)) head.push(l);
    else if (l) break;
  }
  const body = lines.slice(i).join('\n');
  let out = '';
  let depth = 0;
  for (let k = 0; k < body.length; k++) {
    const ch = body[k];
    if (ch === '{') { const e = body.indexOf('}', k); k = e < 0 ? body.length : e; out += ' '; continue; }
    if (ch === ';') { const e = body.indexOf('\n', k); k = e < 0 ? body.length : e; out += ' '; continue; }
    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); out += ' '; continue; }
    if (depth === 0) out += ch;
  }
  out = out.replace(/\$\d+/g, ' ').replace(/\s+/g, ' ').trim();
  return (head.length ? head.join('\n') + '\n\n' : '') + out;
}

function importText(text) {
  text = text.trim();
  if (!text) throw new Error('matn bo\'sh');
  if (isFen(text)) {
    const c = new Chess(text);
    resetGame(c.fen(), [], {});
    return 'FEN yuklandi.';
  }
  const chess = new Chess();
  chess.loadPgn(cleanPgn(text));
  const hist = chess.history({ verbose: true });
  const headers = chess.getHeaders();
  const startFen = hist.length ? hist[0].before : chess.fen();
  const moves = hist.map((mv) => ({ san: mv.san, lan: mv.lan, from: mv.from, to: mv.to, color: mv.color, before: mv.before, after: mv.after, promotion: mv.promotion, captured: mv.captured }));
  state.mode = 'analysis';
  state.gameOn = false;
  state.resigned = false;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === 'analysis'));
  $('playPanel').classList.add('hidden');
  $('enginePanel').classList.remove('dim');
  abortJob();
  resetGame(startFen, moves, headers);
  goTo(moves.length);
  return `${moves.length} ta yurish yuklandi.`;
}

function exportPgn() {
  const chess = new Chess(state.startFen);
  for (const [k, v] of Object.entries(state.headers)) if (v != null) chess.setHeader(k, v);
  if (state.startFen !== START) { chess.setHeader('SetUp', '1'); chess.setHeader('FEN', state.startFen); }
  for (const m of state.moves) chess.move(m.promotion ? { from: m.from, to: m.to, promotion: m.promotion } : { from: m.from, to: m.to });
  return chess.pgn();
}

function save() { LS.set('chess-analiz', { pgn: exportPgn(), ply: state.ply }); }

function restore() {
  const s = LS.get('chess-analiz', null);
  if (!s?.pgn?.trim()) return;
  try { importText(s.pgn); goTo(s.ply ?? state.moves.length); } catch {}
}

// ---------------- Engine tanlash ----------------
// Mac'dagi Stockfish holati (lokal ko'prik orqali): { ok, pcores, ecores }
let nativeInfo = { ok: false };
// Mac ko'prigi faqat lokal `npm run dev` serverida bor; internetdagi nusxada so'ramaymiz
const nativeReady = import.meta.env.DEV
  ? fetch('/native-engine/status').then((r) => r.json()).then((x) => (nativeInfo = x)).catch(() => nativeInfo)
  : Promise.resolve(nativeInfo);

let nativeRetries = 0;

/** persist=false — vaqtinchalik zaxira (masalan, Mac engine uzilganda): tanlov eslab qolinmaydi. */
async function loadEngine(key, persist = true) {
  await nativeReady;
  if (ENGINES[key].native && !nativeInfo.ok) {
    toast('Mac\'da Stockfish topilmadi — brauzer versiyasi ishlatiladi. O\'rnatish: brew install stockfish');
    key = canUseThreads() ? 'full' : 'lite-single';
    $('engineSel').value = key;
  }
  engineReady = false;
  state.reviewing = false;
  cancelReview = true;
  job = null;
  clearInterval(ticker);
  cache.clear();
  if (engine) engine.terminate();
  if (ENGINES[key].threaded && !ENGINES[key].native && !canUseThreads()) {
    toast('Brauzer ko\'p oqimni ruxsat bermadi — 1 oqimli Lite engine ishlatiladi.');
    key = 'lite-single';
    $('engineSel').value = key;
  }
  const st = $('engineStatus');
  st.textContent = key === 'full' ? 'Yuklanmoqda, ~94MB…' : 'Yuklanmoqda…';
  st.className = 'status loading';
  // Engine avval saqlangan bo'lsa — internetdan yuklanmaydi, faqat brauzer uni ishga tayyorlaydi
  if (!ENGINES[key].native && self.caches) {
    caches.match(new URL(ENGINES[key].file.replace(/\.js$/, '.wasm'), location.href).href)
      .then((hit) => { if (hit && !engineReady && engine?.key === key) st.textContent = 'Xotiradan ishga tushmoqda…'; })
      .catch(() => {});
  }
  // Salqin rejimda barcha tejamkor yadrolar ishlatiladi (ular kam quvvat sarflaydi)
  const cool = !!ENGINES[key].cool;
  engine = new Engine(key, cool ? coolThreads() : state.threads);
  engine.cool = cool;
  fillThreadSel(cool);
  $('fastReviewWrap').classList.toggle('hidden', !cool);
  // Engine javob bermay qolsa — o'sha engine'ni qayta ishga tushiramiz
  engine.onHang = () => { if (engine?.key === key) { toast('Engine javob bermadi — qayta ishga tushirilmoqda.'); loadEngine(key); } };
  engine.onDisconnect = () => {
    if (engine?.key !== key) return;
    // Avval Mac engine'ga qayta ulanib ko'ramiz; ikki marta uddalanmasa — vaqtincha brauzer versiyasi
    if (nativeRetries < 2) {
      nativeRetries++;
      toast('Mac engine bilan aloqa uzildi — qayta ulanmoqda…');
      setTimeout(() => { if (engine?.key === key) loadEngine(key, persist); }, 1500);
      return;
    }
    toast('Mac engine\'ga ulanib bo\'lmadi — vaqtincha brauzer versiyasi. Sahifani yangilasangiz, yana Mac engine sinab ko\'riladi.');
    $('engineSel').value = 'full';
    loadEngine('full', false);
  };
  try {
    // Brauzer engine'i juda uzoq ishga tushmasa (masalan, eski brauzer), cheksiz kutmaymiz
    const limit = ENGINES[key].native ? 0 : 150000; // sekin internetda 79MB yuklanishiga ham vaqt qoldiramiz
    await (limit ? Promise.race([engine.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), limit))]) : engine.ready);
  } catch (e) {
    if (!ENGINES[key].native && key === 'full' && engine?.key === key) {
      toast('To\'liq engine ishga tushmadi — yengil Lite versiyasi ishlatiladi.');
      const lite = canUseThreads() ? 'lite' : 'lite-single';
      $('engineSel').value = lite;
      return loadEngine(lite, false);
    }
    if (ENGINES[key].native) {
      toast('Mac engine\'ga ulanib bo\'lmadi — vaqtincha brauzer versiyasi ishlatiladi.');
      $('engineSel').value = 'full';
      return loadEngine('full', false);
    }
    st.textContent = 'Engine yuklanmadi';
    st.className = 'status err';
    throw e;
  }
  engineReady = true;
  updateEngineStatus();
  $('engineName').textContent = engine.name.replace(' WASM', '').replace('Multithreaded', '').trim();
  if (ENGINES[key].native) nativeRetries = 0;
  if (persist) LS.set('chess-engine', key);
  onPositionChange();
}

function coolThreads() {
  const max = nativeInfo.ecores || 4;
  return Math.min(state.coolThreads || max, max);
}

/** Yadrolar ro'yxati: salqin rejimda tejamkor yadrolar, aks holda oddiy oqimlar. */
function fillThreadSel(cool) {
  const sel = $('threadSel');
  const max = cool ? nativeInfo.ecores || 4 : navigator.hardwareConcurrency || 4;
  const opts = [...new Set([1, 2, 4, max].filter((n) => n <= max))].sort((a, b) => a - b);
  sel.innerHTML = '';
  for (const n of opts) {
    const note = n === 1 ? ' — eng salqin' : n === max ? ' — eng tez' : cool ? '' : n === 2 ? ' — tejamkor' : n === 4 ? ' — tezroq' : '';
    const o = new Option(`${n}${cool ? ' tejamkor' : ''}${note}`, n);
    o.dataset.short = n;
    sel.add(o);
  }
  const cur = cool ? coolThreads() : Math.min(state.threads, max);
  sel.value = String(opts.includes(cur) ? cur : opts.find((n) => n >= cur) || max);
}

function updateEngineStatus() {
  const st = $('engineStatus');
  st.textContent = engine.cool ? `Tayyor, ${engine.threads} tejamkor yadro` : `Tayyor, ${engine.threads} yadro`;
  st.className = 'status ok';
  updateSettingsHint();
}

/** «Sozlamalar» qatorida joriy holat: engine, chuqurlik, yadrolar. */
function renderSegs() {
  document.querySelectorAll('.seg[data-for]').forEach((box) => {
    const s = $(box.dataset.for);
    const html = [...s.options].filter((o) => !o.hidden)
      .map((o) => `<button type="button" data-v="${o.value}" class="${o.value === s.value ? 'on' : ''}" title="${esc(o.text)}">${esc(o.dataset.short || o.text)}</button>`).join('');
    if (box.innerHTML !== html) box.innerHTML = html;
  });
}

function updateSettingsHint() {
  renderSegs();
  const sel = $('engineSel');
  const name = sel.selectedOptions[0]?.dataset.short || '';
  const cores = engine ? `${engine.threads} ${engine.cool ? 'tejamkor ' : ''}yadro` : '';
  $('settingsHint').textContent = [name, `${$('depthSel').value}-chuqurlik`, cores].filter(Boolean).join(', ');
}

// ---------------- Ishga tushirish ----------------
function bindUi() {
  const sel = $('engineSel');
  for (const [k, v] of Object.entries(ENGINES)) {
    const o = new Option(v.label, k);
    o.dataset.short = v.short;
    sel.add(o);
  }
  // Segment tugmalar yashirin <select>larni boshqaradi (mavjud mantiq o'zgarmaydi)
  document.querySelectorAll('.seg[data-for]').forEach((box) => {
    const s = $(box.dataset.for);
    box.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled || s.value === b.dataset.v) return;
      s.value = b.dataset.v;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      renderSegs();
    };
    new MutationObserver(renderSegs).observe(s, { childList: true });
  });
  renderSegs();
  sel.onchange = () => loadEngine(sel.value);

  document.querySelectorAll('[data-nav]').forEach((b) => {
    b.onclick = () => {
      const a = b.dataset.nav;
      goTo(a === 'first' ? 0 : a === 'prev' ? state.ply - 1 : a === 'next' ? state.ply + 1 : state.moves.length);
    };
  });
  $('flipBtn').onclick = flip;
  $('arrowsBtn').onclick = toggleArrows;
  $('focusToggle').onchange = (e) => setFocus(e.target.checked);
  document.body.classList.toggle('focus', state.focus);
  $('focusToggle').checked = state.focus;
  $('arrowsBtn').setAttribute('aria-pressed', String(state.arrows));
  $('undoBtn').onclick = () => {
    if (!state.moves.length || state.reviewing) return;
    if (state.mode === 'play' && state.gameOn && (state.clock || gameEnded())) {
      toast(state.clock ? 'Soatli o\'yinda yurishni qaytarib bo\'lmaydi.' : 'O\'yin tugagan — yurishni qaytarib bo\'lmaydi.');
      return;
    }
    const k = state.mode === 'play' && state.moves.length >= 2 ? 2 : 1;
    if (engineMoving()) abortJob();
    state.moves.length -= k;
    state.marks.length = Math.min(state.marks.length, state.moves.length);
    state.ply = Math.min(state.ply, state.moves.length);
    state.review = null;
    hideReview();
    onPositionChange();
    save();
  };

  $('liveToggle').checked = state.live;
  $('coachToggle').checked = state.coach;
  $('depthSel').value = String(state.depth);
  $('themeBtn').onclick = () => {
    const dark = getComputedStyle(document.documentElement).colorScheme.includes('dark');
    const next = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    LS.set('chess-theme', next);
  };
  $('levelSel').value = String(state.level);
  $('levelSel').onchange = (e) => { state.level = e.target.value; LS.set('chess-level', state.level); renderEngine(); };
  $('deepIdleToggle').checked = state.deepIdle;
  $('deepIdleToggle').onchange = (e) => { state.deepIdle = e.target.checked; LS.set('chess-deep-idle', state.deepIdle); if (!state.deepIdle && job?.idle) abortJob(); else schedule(); };
  $('cloudToggle').checked = state.cloud;
  $('cloudToggle').onchange = (e) => { state.cloud = e.target.checked; LS.set('chess-cloud', state.cloud); schedule(); };
  $('fastReview').checked = state.fastReview;
  $('fastReview').onchange = (e) => { state.fastReview = e.target.checked; LS.set('chess-fast-review', state.fastReview); };
  $('liveToggle').onchange = (e) => { state.live = e.target.checked; LS.set('chess-live', state.live); onPositionChange(); };
  $('coachToggle').onchange = (e) => {
    state.coach = e.target.checked;
    LS.set('chess-coach', state.coach);
    if (state.coach) computeMarks();
    renderMark();
    renderMoves();
    onPositionChange();
  };
  $('depthSel').onchange = (e) => { state.depth = +e.target.value; LS.set('chess-depth', state.depth); onPositionChange(); };
  $('threadSel').onchange = async (e) => {
    const n = +e.target.value;
    if (engine?.cool) { state.coolThreads = n; LS.set('chess-cool-threads', n); }
    else { state.threads = n; LS.set('chess-threads', n); }
    if (!engine || state.reviewing) return;
    await abortJob();
    engine.setThreads(n);
    updateEngineStatus();
    schedule();
  };
  $('deepBtn').onclick = async () => {
    if (!engineReady || state.reviewing) return;
    const fen = curFen();
    await abortJob();
    if (curFen() !== fen || job) return;
    runJob({ kind: 'eval', fen, depth: state.depth + 4, ms: MAX_MS * 2, multipv: wantedMultipv() });
  };

  document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => setMode(t.dataset.mode)));
  $('eloRange').oninput = (e) => {
    state.elo = +e.target.value;
    $('eloVal').textContent = state.elo >= 3190 ? 'Maksimal' : state.elo + ' Elo';
  };
  $('eloVal').textContent = state.elo + ' Elo';
  for (const r of document.querySelectorAll('input[name=tc]')) {
    r.checked = r.value === state.tc;
    r.onchange = () => { state.tc = r.value; LS.set('chess-tc', state.tc); };
  }
  $('gamesList').onclick = (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { deleteGame(del.dataset.del); return; }
    const row = e.target.closest('[data-id]');
    if (row) openGame(row.dataset.id);
  };
  renderGames();
  setInterval(clockTick, 100);
  $('startPlayBtn').onclick = startPlay;
  $('resignBtn').onclick = resign;
  $('newGameBtn').onclick = newGameSetup;
  $('reviewGameBtn').onclick = () => { setMode('analysis'); runReview(); };
  $('reviewBtn').onclick = runReview;
  $('newBtn').onclick = () => { abortJob(); state.headers = {}; state.gameOn = false; state.resigned = false; resetGame(START); };
  $('copyPgnBtn').onclick = async () => {
    try { await navigator.clipboard.writeText(exportPgn()); toast('PGN nusxalandi.'); } catch { toast('Brauzer buferga yozishga ruxsat bermadi.'); }
  };
  const dlg = $('importDlg');
  const openImport = () => { $('importErr').textContent = ''; dlg.showModal(); $('importText').focus(); };
  $('importBtn').onclick = openImport;
  $('settingsBtn').onclick = openSettings;
  document.querySelector('.engine-opts').addEventListener('change', () => setTimeout(updateSettingsHint));
  $('engineStatus').onclick = openSettings;
  $('importFile').onchange = async (e) => {
    const f = e.target.files?.[0];
    if (f) $('importText').value = await f.text();
    e.target.value = '';
  };
  const quickImport = (text) => {
    try { toast(importText(text) + ' Endi «O\'yinni to\'liq tahlil qilish»ni bosing.'); } catch (err) { toast('PGN/FEN o\'qilmadi: ' + (err?.message || err)); }
  };
  // Sahifaga to'g'ridan-to'g'ri ⌘V bilan PGN yoki FEN qo'yish
  document.addEventListener('paste', (e) => {
    if (dlg.open || e.target.closest?.('input, textarea, select')) return;
    const text = e.clipboardData?.getData('text')?.trim();
    if (!text || !(isFen(text) || /\d+\.\s*\S/.test(text) || text.startsWith('['))) return;
    e.preventDefault();
    quickImport(text);
  });
  // .pgn faylni sahifaga tashlash
  document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', async (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    e.preventDefault();
    quickImport(await f.text());
  });
  $('importOk').onclick = (e) => {
    e.preventDefault();
    try {
      const msg = importText($('importText').value);
      dlg.close();
      $('importText').value = '';
      toast(msg + ' Endi «O\'yinni to\'liq tahlil qilish»ni bosing.');
    } catch (err) {
      $('importErr').textContent = 'PGN o\'qilmadi: ' + (err?.message || err) + '. Matnni to\'liq nusxalaganingizni tekshiring.';
    }
  };

  document.addEventListener('keydown', (e) => {
    if (e.target.closest('textarea, input, select, dialog')) return;
    if (e.key === 'ArrowLeft') goTo(state.ply - 1);
    else if (e.key === 'ArrowRight') goTo(state.ply + 1);
    else if (e.key === 'Home') goTo(0);
    else if (e.key === 'End') goTo(state.moves.length);
    else if (e.key === 'f' || e.key === 'F') flip();
    else if (e.key === 'a' || e.key === 'A') toggleArrows();
    else if (e.key === 'h' || e.key === 'H') setFocus(!state.focus);
    else return;
    e.preventDefault();
  });

  // Vkladka yashirin bo'lsa engine ishlamaydi
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (job && job.kind === 'eval') abortJob(); }
    else schedule();
    clockSyncPause();
  });
}

/** Service worker engine faylini internetdan yuklayotganda haqiqiy hisobni ko'rsatamiz. */
navigator.serviceWorker?.addEventListener('message', (e) => {
  const d = e.data;
  if (d?.type !== 'engine-progress' || engineReady || !/\.wasm$/.test(d.file)) return;
  const st = $('engineStatus');
  if (!st.classList.contains('loading')) return;
  const mb = Math.round(d.loaded / 1048576);
  st.textContent = d.done ? 'Ishga tushmoqda…' : `Yuklanmoqda: ${mb}${d.file === 'stockfish-19.wasm' ? ' / ~94' : ''} MB`;
});

function openSettings() {
  const d = $('settings');
  d.open = true;
  d.scrollIntoView({ block: 'center', behavior: 'smooth' });
  d.classList.add('flash');
  setTimeout(() => d.classList.remove('flash'), 1200);
}

function setFocus(on) {
  state.focus = on;
  LS.set('chess-focus', on);
  document.body.classList.toggle('focus', on);
  $('focusToggle').checked = on;
  if (on && job?.kind === 'eval') abortJob();
  onPositionChange();
}

function toggleArrows() {
  state.arrows = !state.arrows;
  LS.set('chess-arrows', state.arrows);
  $('arrowsBtn').setAttribute('aria-pressed', String(state.arrows));
  if (!state.arrows) showBestFor = null;
  drawArrows();
}

function flip() {
  state.orientation = state.orientation === 'white' ? 'black' : 'white';
  syncBoard();
  renderPlayers();
  renderEngine();
}

initBoard();
bindUi();
restore();
onPositionChange();
(async () => {
  await nativeReady;
  let initial = LS.get('chess-engine', null);
  // Mac versiyasi mavjud bo'lsa, birinchi marta salqin rejimga o'tkazamiz
  if (nativeInfo.ok && !LS.get('chess-native-offered', false)) { initial = 'native-cool'; LS.set('chess-native-offered', true); }
  // Ilgari Mac engine uzilganda brauzer versiyasi eslab qolinardi — bir marta Mac'ga qaytaramiz
  if (nativeInfo.ok && initial === 'full' && !LS.get('chess-native-restored', false)) { initial = 'native-cool'; LS.set('chess-native-restored', true); }
  if (initial && ENGINES[initial]?.native && !nativeInfo.ok) initial = null;
  // Telefon/planshetda 94MB yuklamaymiz — Lite yetarli (Lichess bulut ham yordam beradi)
  const touch = matchMedia('(pointer: coarse)').matches;
  if (!initial || !ENGINES[initial]) initial = nativeInfo.ok ? 'native-cool' : !canUseThreads() ? 'lite-single' : touch ? 'lite' : 'full';
  if (nativeInfo.ok) for (const o of $('engineSel').options) o.hidden = o.value === 'lite' || o.value === 'lite-single';
  else for (const o of $('engineSel').options) o.hidden = !!ENGINES[o.value].native;
  $('engineSel').value = initial;
  renderSegs();
  loadEngine(initial);
})();
