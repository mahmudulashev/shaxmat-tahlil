# Shaxmat Tahlil — Stockfish 19

Brauzerda ishlaydigan shaxmat tahlil sayti. Engine — **Stockfish 19** (WASM, to'liq NNUE, ko'p oqimli).

## Internetdagi nusxa

https://mahmudulashev.github.io/shaxmat-tahlil/ — brauzer engine'i (Stockfish 19 WASM) va Lichess bulut bahosi bilan ishlaydi.
Engine fayllari birinchi kirishda bir marta yuklanadi va service worker xotirasida saqlanadi (`public/coi-sw.js`, `ENGINE_CACHE`).
Mac'dagi tez/salqin Stockfish faqat lokal `npm run dev` bilan ishga tushirilganda mavjud.

Yangilash: `npm run build`, so'ng `dist/` ichidagi fayllarni `gh-pages` shoxiga joylang.

## Ishga tushirish

```bash
npm install
npm run dev
```

So'ng brauzerda http://localhost:5173 ni oching.

## Imkoniyatlar

- **Jonli tahlil** — 3 ta eng yaxshi variant (MultiPV), baho paneli, doskada strelkalar. Variantdagi yurishni bossangiz, o'sha yurish o'ynaladi.
- **O'yinni to'liq tahlil qilish** — har bir yurish baholanadi: ★ eng yaxshi, ! a'lo, ✓ yaxshi, ?! noaniqlik, ? xato, ?? qo'pol xato. Har ikki o'yinchining aniqligi (%), baho grafigi va xato yurishlar uchun eng yaxshi muqobil yurish ko'rsatiladi.
- **PGN / FEN yuklash** — Chess.com yoki Lichess'dan o'yinni nusxalab qo'ying.
- **Kompyuterga qarshi o'ynash** — 1320 dan 3190 gacha Elo. O'yin tugagach, uni to'liq tahlil qilasiz.
- **Olingan donalar** — har bir o'yinchi yonida u olgan donalar va material ustunligi (masalan, +5).
- Doska ostidagi tugmalar: yurishlar bo'ylab yurish, strelkalar, aylantirish, oxirgi yurishni o'chirish, PGN nusxalash, yangi doska (sichqonchani ustiga olib borsangiz nomi chiqadi).
- Klaviatura: ← → (yurishlar), Home/End, F (doskani aylantirish), A (strelkalar).

## Mac versiyasi (tavsiya etiladi)

```bash
brew install stockfish
```

O'rnatilgan bo'lsa, sayt uni `npm run dev` serveri orqali avtomatik topadi. Ikki rejim bor:

- **Salqin rejim** — Stockfish faqat M-protsessorning tejamkor yadrolarida ishlaydi. Noutbuk deyarli qizimaydi, lekin bir pozitsiya 2–15 soniya hisoblanadi.
- **Tez rejim** — oddiy yadrolarda, 2–4 barobar tezroq, lekin issiqroq.

Ikkala rejimda ham tahlil tanlangan chuqurlikka (20/22/24) yetishi bilan to'xtaydi, ya'ni kuchi bir xil — faqat tezligi farq qiladi.

Salqin rejimda «Yadrolar» ro'yxatidan nechta tejamkor yadro ishlatilishini tanlash mumkin (1–6).
«Sozlamalar → To'liq tahlil tez yadrolarda» belgilansa, faqat to'liq tahlil vaqtida alohida tez engine ishga tushadi (≈2 barobar tez), tugagach yopiladi.
To'liq tahlil ikki bosqichli: avval hamma yurishlar tanlangan chuqurlikda, so'ng shubhali yurishlar (noaniqlik, xato, qo'pol xato, «Zo'r», «Ajoyib») yana 4 chuqurlik chuqurroq qayta tekshiriladi — qisqa tahlilda ko'rinmagan taktika sabab noto'g'ri belgi qo'yilmaydi.
Mac engine 512 MB hash bilan ishlaydi (faqat xotira, issiqlikka ta'sir qilmaydi).
Debyut kitobidagi yurishlar to'liq tahlilda engine'siz «Kitob» deb belgilanadi — shu sabab tahlil qilinadigan pozitsiyalar soni kamayadi.

## Lichess bulut bahosi

«Sozlamalar → Lichess bulut va endshpil bazasi» yoqilgan bo'lsa, har bir pozitsiya avval lichess.org'ning bulut bazasidan so'raladi.
Mashhur pozitsiyalar (debyut va undan keyingi ko'p uchraydigan holatlar) uchun u yerda kuchli serverlarda
30–60 chuqurlikda hisoblangan tahlil bor — baho bir zumda keladi va noutbuk umuman ishlamaydi.
Pozitsiya bazada bo'lmasa, Mac'dagi Stockfish hisoblaydi. Lichess'ga faqat pozitsiya (FEN) yuboriladi.

## G'alaba ehtimoli

- **Amaliy** (standart) — o'yinchilar darajasini hisobga oladi (PGN'dagi reyting yoki «O'yinchilar darajasi» sozlamasi).
  Efirdagi kabi: elita darajasida teng pozitsiya ~10% / 80% / 10%.
- **Engine** — Stockfish'ning o'z WDL bahosi: ikkala tomon mukammal o'ynaydi deb hisoblaydi, shuning uchun teng pozitsiyada ~99% durang.

## O'yin yuklash

- «Yuklash» tugmasi (Yurishlar bo'limida).
- Sahifaning istalgan joyida ⌘V — nusxalangan PGN yoki FEN darhol yuklanadi.
- `.pgn` faylni sahifaga sudrab tashlash yoki dialogdagi «Fayldan tanlash».

## Engine variantlari

| Variant | Hajm | Izoh |
| --- | --- | --- |
| Stockfish 19 to'liq NNUE | ~94MB | Eng kuchlisi, ko'p oqim (standart) |
| Stockfish 19 Lite | ~1.6MB | Tez yuklanadi, biroz kuchsizroq |
| Lite, 1 oqim | ~1.7MB | Maxsus server sarlavhalarisiz ham ishlaydi |

Ko'p oqimli engine uchun server `Cross-Origin-Opener-Policy: same-origin` va
`Cross-Origin-Embedder-Policy: require-corp` sarlavhalarini yuborishi kerak — `vite.config.js` buni qiladi.
Saytni boshqa hostingga qo'ysangiz, shu sarlavhalarni u yerda ham sozlang.

## Mualliflik

- Donalar: «cburnett» to'plami (chessground bilan keladi).
- Debyut nomlari: `chess-openings` (WTFPL). Engine: Stockfish 19 (GPLv3).
