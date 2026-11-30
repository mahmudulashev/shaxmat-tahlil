// GitHub Pages "Cross-Origin-Opener/Embedder-Policy" sarlavhalarini bera olmaydi.
// Bu service worker ularni sayt fayllariga qo'shadi — shunda ko'p oqimli Stockfish
// (SharedArrayBuffer) ishlaydi. Faqat shu saytning o'z fayllariga tegadi.
//
// Qo'shimcha: Stockfish fayllari (to'liq versiya ~94MB) doimiy xotiraga saqlanadi va
// faqat bir marta yuklanadi. Engine yangilansa, ENGINE_CACHE nomidagi versiyani oshiring —
// eski nusxa avtomatik o'chiriladi.
const ENGINE_CACHE = 'stockfish-19-v2';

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

async function engineFile(e) {
  const req = e.request;
  let cache = null;
  try {
    cache = await caches.open(ENGINE_CACHE);
    const hit = await cache.match(req.url);
    if (hit) return isolate(hit);
  } catch {} // xotira mavjud emas (masalan, maxfiy oyna) — oddiy yuklash
  const res = await fetch(req);
  // Saqlash orqa fonda: sahifa engine'ni kutib qolmaydi; joy yetmasa — shunchaki saqlanmaydi
  if (cache && res.ok && res.status === 200) e.waitUntil(cache.put(req.url, res.clone()).catch(() => {}));
  return isolate(res);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // tashqi so'rovlar (Lichess) — o'zgarishsiz
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  if (req.method === 'GET' && isEngineFile(url)) { e.respondWith(engineFile(e)); return; }
  e.respondWith(fetch(req).then(isolate));
});
