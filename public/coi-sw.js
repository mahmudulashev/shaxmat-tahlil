// GitHub Pages "Cross-Origin-Opener/Embedder-Policy" sarlavhalarini bera olmaydi.
// Bu service worker ularni sayt fayllariga qo'shadi — shunda ko'p oqimli Stockfish
// (SharedArrayBuffer) ishlaydi. Faqat shu saytning o'z fayllariga tegadi.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (new URL(req.url).origin !== self.location.origin) return; // tashqi so'rovlar (Lichess) — o'zgarishsiz
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  e.respondWith(
    fetch(req).then((res) => {
      if (!res || res.status === 0) return res;
      const headers = new Headers(res.headers);
      headers.set('Cross-Origin-Opener-Policy', 'same-origin');
      headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
      headers.set('Cross-Origin-Resource-Policy', 'same-origin');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }),
  );
});
