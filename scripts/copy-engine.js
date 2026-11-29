// Stockfish fayllarini node_modules dan public/engine ga ko'chiradi
import { cpSync, mkdirSync, existsSync } from 'node:fs';
const src = 'node_modules/stockfish/bin';
const dst = 'public/engine';
mkdirSync(dst, { recursive: true });
for (const f of ['stockfish-19.js', 'stockfish-19.wasm', 'stockfish-19-lite.js', 'stockfish-19-lite.wasm',
  'stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm']) {
  if (existsSync(`${src}/${f}`)) cpSync(`${src}/${f}`, `${dst}/${f}`);
}
console.log('Stockfish engine fayllari public/engine ga ko\'chirildi');
