// chess-openings paketidagi ECO jadvalidan ixcham public/openings.json yasaydi:
// { "<FEN ning dastlabki 4 maydoni>": "B20 Sicilian Defense" }
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { eco } = require('chess-openings/dist/chess/openings/eco.js');
const out = {};
for (const [fen, e] of Object.entries(eco)) out[fen] = `${e.eco} ${e.name}`;
mkdirSync('public', { recursive: true });
writeFileSync('public/openings.json', JSON.stringify(out));
console.log(`openings.json: ${Object.keys(out).length} ta debyut pozitsiyasi`);
