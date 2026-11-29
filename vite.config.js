import { defineConfig } from 'vite';
import nativeEngine from './scripts/native-engine.js';

// Ko'p oqimli (multi-thread) Stockfish uchun SharedArrayBuffer kerak,
// buning uchun sahifa "cross-origin isolated" bo'lishi shart.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// GitHub Pages: sayt https://<foydalanuvchi>.github.io/shaxmat-tahlil/ manzilida turadi
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/shaxmat-tahlil/' : '/',
  plugins: [nativeEngine()],
  server: { headers: isolation, port: 5173 },
  preview: { headers: isolation, port: 4173 },
}));
