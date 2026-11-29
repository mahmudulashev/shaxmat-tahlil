// Baholash, g'alaba ehtimoli, yurish sifati, bosqichlar va aniqlik hisoblari.

/** Engine natijasini (yurish navbatidagi tomon nuqtai nazaridan) oq tomon nuqtai nazariga o'tkazadi. */
export function toWhite(info, turn) {
  const sign = turn === 'w' ? 1 : -1;
  return { type: info.type, score: info.score * sign };
}

/** WDL (promille, yurish navbatidagi tomon uchun) -> oq nuqtai nazaridan [oq, durang, qora]. */
export function wdlToWhite(wdl, turn) {
  if (!wdl) return null;
  return turn === 'w' ? [wdl[0], wdl[1], wdl[2]] : [wdl[2], wdl[1], wdl[0]];
}

/** Oq uchun g'alaba ehtimoli, 0..100 (Lichess formulasi). */
export function winPercent(ev) {
  if (!ev) return 50;
  if (ev.type === 'mate') {
    const s = ev.score || ev.winner || 0; // winner: mat qo'yilgan pozitsiya uchun (+1 oq, -1 qora)
    return s > 0 ? 100 : s < 0 ? 0 : 50;
  }
  const cp = Math.max(-1000, Math.min(1000, ev.score));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function formatEval(ev) {
  if (!ev) return '…';
  if (ev.type === 'mate') {
    if (ev.score === 0) return ev.winner > 0 ? '1-0' : ev.winner < 0 ? '0-1' : '#';
    return (ev.score > 0 ? '#' : '#-') + Math.abs(ev.score);
  }
  if (ev.tb) return ev.score > 0 ? 'TB+' : ev.score < 0 ? 'TB−' : '0.00'; // endshpil bazasi: yutuq, masofa noma'lum
  const v = ev.score / 100;
  return (v > 0 ? '+' : '') + v.toFixed(2);
}

const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const ICON = {
  star: svg('<path fill="currentColor" d="M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.6L12 17.5l-5.9 3.2 1.2-6.6-4.8-4.6 6.6-.9z"/>'),
  thumb: svg('<path fill="currentColor" d="M2.5 10.5h3.8v10.3H2.5zM8.2 20.8h8.9c.9 0 1.6-.6 1.8-1.4l1.8-6.9c.3-1.2-.6-2.4-1.9-2.4h-4.6l.7-3.6c.2-1.2-.7-2.3-1.9-2.3L8.2 10.5z"/>'),
  check: svg('<path fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" d="M5 12.8l4.4 4.4L19 7.6"/>'),
  book: svg('<path fill="currentColor" d="M2.8 5.6c2.6-1.4 5.8-1.3 8.2.5v13.2c-2.4-1.7-5.6-1.8-8.2-.5zM21.2 5.6c-2.6-1.4-5.8-1.3-8.2.5v13.2c2.4-1.7 5.6-1.8 8.2-.5z"/>'),
  cross: svg('<path fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" d="M7 7l10 10M17 7L7 17"/>'),
};

export const CLASSES = {
  brilliant: { label: 'Ajoyib', symbol: '!!', color: '#17b3a3', note: 'Material qurbon qilingan eng kuchli yurish.' },
  great: { label: 'Zo\'r', symbol: '!', color: '#4f8fd6', note: 'Yagona yaxshi yurish — boshqasi pozitsiyani buzardi.' },
  book: { label: 'Kitob', symbol: ICON.book, color: '#a98962', note: 'Debyut nazariyasidagi yurish.' },
  best: { label: 'Eng yaxshi', symbol: ICON.star, color: '#22a06b', note: 'Stockfish ham aynan shu yurishni tanlardi.' },
  excellent: { label: 'A\'lo', symbol: ICON.thumb, color: '#5dbb63', note: 'Eng yaxshisiga deyarli teng.' },
  good: { label: 'Yaxshi', symbol: ICON.check, color: '#7fa392', note: 'Pozitsiya biroz bo\'shashdi, lekin jiddiy emas.' },
  inaccuracy: { label: 'Noaniqlik', symbol: '?!', color: '#e9b949', note: 'Ustunlikning bir qismi boy berildi.' },
  mistake: { label: 'Xato', symbol: '?', color: '#e8833a', note: 'Pozitsiya sezilarli yomonlashdi.' },
  miss: { label: 'Boy berilgan imkon', symbol: ICON.cross, color: '#e0566b', note: 'Raqib xato qilgan edi, lekin bu imkoniyatdan foydalanilmadi.' },
  blunder: { label: 'Qo\'pol xato', symbol: '??', color: '#d9443b', note: 'Bu yurish o\'yin natijasini o\'zgartirib yuborishi mumkin.' },
  forced: { label: 'Yagona yurish', symbol: '□', color: '#7d8ba6', note: 'Boshqa qonuniy yurish yo\'q edi.' },
};

export const CLASS_ORDER = ['brilliant', 'great', 'book', 'best', 'excellent', 'good', 'inaccuracy', 'mistake', 'miss', 'blunder', 'forced'];

/**
 * Yurishni baholaydi.
 * before/after: oq nuqtai nazaridagi baholar; second: oldingi pozitsiyadagi 2-eng yaxshi variant bahosi;
 * color: yurgan tomon ('w'|'b'); book: debyut nazariyasidami; sacrifice: material qurbon qilinganmi;
 * prevCls: raqibning oldingi yurishi bahosi.
 */
export function classify({ before, after, second, color, played, best, legalCount, book, sacrifice, prevCls }) {
  const forMover = (ev) => (color === 'w' ? winPercent(ev) : 100 - winPercent(ev));
  const wb = forMover(before);
  const wa = forMover(after);
  const loss = Math.max(0, wb - wa);
  const accuracy = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));

  let cls;
  if (legalCount === 1) cls = 'forced';
  else if (book && loss < 8) cls = 'book';
  else if (loss < 2 || played === best) {
    const onlyMove = played === best && second && wb - forMover(second) >= 15 && wb < 97;
    if (sacrifice && wb < 97 && wa >= 45) cls = 'brilliant';
    else if (onlyMove) cls = 'great';
    else cls = played === best ? 'best' : 'excellent';
  } else if (loss < 5) cls = 'good';
  else if (loss < 10) cls = 'inaccuracy';
  else if (loss < 15) cls = 'mistake';
  else cls = 'blunder';

  // Raqib xato qilgandan keyin paydo bo'lgan imkoniyatni boy berish
  if (['inaccuracy', 'mistake', 'blunder'].includes(cls) && ['mistake', 'blunder', 'miss'].includes(prevCls) && wb >= 60 && loss >= 8) {
    cls = 'miss';
  }
  // Yutuqli matni o'tkazib yuborish
  if (before?.type === 'mate' && wb === 100 && after?.type !== 'mate' && ['excellent', 'good'].includes(cls)) {
    cls = wa > 90 ? 'inaccuracy' : 'miss';
  }
  return { cls, loss, accuracy };
}

/** O'yin uchun umumiy aniqlik: o'rta arifmetik va o'rta garmonik o'rtachasi. */
export function overallAccuracy(list) {
  if (!list.length) return null;
  const a = list.reduce((s, x) => s + x, 0) / list.length;
  const h = list.length / list.reduce((s, x) => s + 1 / Math.max(x, 1), 0);
  return (a + h) / 2;
}

/** Aniqlikka mos baho turi (bosqichlar jadvali uchun). */
export function accuracyClass(acc) {
  if (acc == null) return null;
  if (acc >= 92) return 'best';
  if (acc >= 82) return 'excellent';
  if (acc >= 68) return 'good';
  if (acc >= 55) return 'inaccuracy';
  if (acc >= 40) return 'mistake';
  return 'blunder';
}

/** Aniqlikdan juda taxminiy o'yin reytingi (bitta o'yin bo'yicha). */
export function ratingFromAccuracy(acc) {
  if (acc == null) return null;
  const pts = [[30, 250], [40, 450], [50, 700], [60, 1000], [70, 1300], [80, 1650], [85, 1900], [90, 2200], [95, 2600], [98, 2900], [100, 3100]];
  if (acc <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [a1, r1] = pts[i - 1];
    const [a2, r2] = pts[i];
    if (acc <= a2) return Math.round((r1 + ((acc - a1) / (a2 - a1)) * (r2 - r1)) / 50) * 50;
  }
  return 3100;
}

/** Pozitsiyadagi ot, fil, ruh va farzinlar soni (ikkala tomon). */
export function pieceCount(fen) {
  return (fen.split(' ')[0].match(/[nbrqNBRQ]/g) || []).length;
}

/** Yurish qaysi bosqichda: opening | middlegame | endgame. */
export function phaseOf(ply, fenBefore, book) {
  const pieces = pieceCount(fenBefore);
  if (pieces <= 6) return 'endgame';
  if (book || (ply < 20 && pieces > 10)) return 'opening';
  return 'middlegame';
}

export const PHASES = { opening: 'Debyut', middlegame: 'O\'rta o\'yin', endgame: 'Endshpil' };

const lerp = (pts, x) => {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i - 1];
    const [x2, y2] = pts[i];
    if (x <= x2) return y1 + ((x - x1) / (x2 - x1)) * (y2 - y1);
  }
  return pts[pts.length - 1][1];
};

/**
 * Amaliy g'alaba ehtimoli (oq / durang / qora, foizda) — odamlar o'yini uchun taxminiy model.
 * Stockfish WDL «mukammal o'yin»ni nazarda tutadi (teng pozitsiyada ~99% durang);
 * bu model esa o'yinchilar darajasini hisobga oladi: kuchli o'yinchilar ko'proq durang qiladi,
 * kuchsizroqlar ustunlikni kamroq ishonch bilan amalga oshiradi.
 * ev: oq nuqtai nazaridagi baho; rating: o'yinchilarning o'rtacha reytingi.
 */
export function practicalWdl(ev, rating = 1500) {
  if (!ev) return null;
  if (ev.type === 'mate') {
    const s = ev.score || ev.winner || 0;
    return s > 0 ? [100, 0, 0] : s < 0 ? [0, 0, 100] : [0, 100, 0];
  }
  const r = Math.max(800, Math.min(2850, rating));
  // s — ustunlik natijaga qanchalik ishonchli aylanishi (cp), k — teng pozitsiyadagi durang «kengligi»
  const s = lerp([[800, 300], [1200, 250], [2000, 130], [2750, 60], [2850, 55]], r);
  const k = lerp([[800, 0.15], [1200, 0.32], [2000, 0.85], [2750, 2.2], [2850, 2.4]], r);
  const d = s * k;
  const x = Math.max(-2000, Math.min(2000, ev.score));
  const w = Math.round(100 / (1 + Math.exp((d - x) / s)));
  const l = Math.round(100 / (1 + Math.exp((d + x) / s)));
  return [w, Math.max(0, 100 - w - l), l];
}
