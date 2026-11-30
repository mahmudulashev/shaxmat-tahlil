// GitHub Pages "Cross-Origin-Opener/Embedder-Policy" sarlavhalarini bera olmaydi.
// Bu service worker ularni sayt fayllariga qo'shadi — shunda ko'p oqimli Stockfish
// (SharedArrayBuffer) ishlaydi. Faqat shu saytning o'z fayllariga tegadi.
//
// Qo'shimcha: Stockfish fayllari (to'liq versiya ~94MB) doimiy xotiraga saqlanadi va
// faqat bir marta yuklanadi. Engine yangilansa, ENGINE_CACHE nomidagi versiyani oshiring —
// eski nusxa avtomatik o'chiriladi.
const ENGINE_CACHE = 'stockfish-19-v3';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) =>
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('stockfish-') && k !== ENGINE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  ),
);

const isEngineFile = (url) => /\/engine\/stockfish-[\w.-]+\.(wasm|js)$/.test(url.pathname);

function isolate(res) {
  if (!res || res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// Sahifaga yuklash jarayonini xabar qiladi: «Yuklanmoqda: 34 / ~94 MB»
async function notify(msg) {
  for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage(msg);
}

async function readWithProgress(res, url) {
  const file = url.split('/').pop();
  if (!res.body) return res.blob();
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  let last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    const now = Date.now();
    if (now - last > 300) { last = now; notify({ type: 'engine-progress', file, loaded }); }
  }
  notify({ type: 'engine-progress', file, loaded, done: true });
  return new Blob(chunks, { type: res.headers.get('content-type') || '' });
}

// Bir vaqtda kelgan so'rovlar bitta yuklashni bo'lishadi (fayl bir marta yuklanadi)
const inflight = new Map();

// Faylni to'liq yuklab, xotiraga saqlaydi va { blob, headers } qaytaradi.
// Oqimni ikkiga bo'lmaymiz (res.clone) — Safari'da bu katta fayllarda muammo beradi.
function download(url) {
  let p = inflight.get(url);
  if (p) return p;
  p = (async () => {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await readWithProgress(res, url);
    const headers = new Headers(res.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    try {
      const cache = await caches.open(ENGINE_CACHE);
      await cache.put(url, new Response(blob, { status: 200, headers }));
    } catch {} // joy yetmasa yoki maxfiy oyna — shunchaki saqlanmaydi
    return { blob, headers };
  })().finally(() => inflight.delete(url));
  inflight.set(url, p);
  return p;
}

async function engineFile(req) {
  try {
    const cache = await caches.open(ENGINE_CACHE);
    const hit = await cache.match(req.url);
    if (hit) return isolate(hit);
  } catch {} // xotira mavjud emas — to'g'ridan-to'g'ri yuklaymiz
  try {
    const { blob, headers } = await download(req.url);
    return isolate(new Response(blob, { status: 200, headers }));
  } catch {
    return isolate(await fetch(req)); // oxirgi chora: oddiy yuklash
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // tashqi so'rovlar (Lichess) — o'zgarishsiz
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  if (req.method === 'GET' && isEngineFile(url)) { e.respondWith(engineFile(req)); return; }
  e.respondWith(fetch(req).then(isolate));
});
