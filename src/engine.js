// Stockfish bilan UCI protokoli orqali ishlovchi yupqa qatlam.
// Ikki xil ulanish: brauzer ichidagi WASM (Web Worker) yoki Mac'dagi native Stockfish (WebSocket ko'prigi).

// Sayt GitHub Pages kabi ichki papkada joylashsa ham fayllar topilsin
const BASE = import.meta.env.BASE_URL;

export const ENGINES = {
  'native-cool': { short: 'Mac salqin', label: 'Mac — salqin (tejamkor yadrolar)', native: true, cool: true, threaded: true },
  native: { short: 'Mac tez', label: 'Mac — tez', native: true, threaded: true },
  full: { short: 'Brauzer', label: 'Brauzer — to\'liq (~94MB)', file: `${BASE}engine/stockfish-19.js`, threaded: true },
  lite: { short: 'Lite', label: 'Brauzer — Lite (~1.6MB)', file: `${BASE}engine/stockfish-19-lite.js`, threaded: true },
  'lite-single': { short: 'Lite 1', label: 'Brauzer — Lite, 1 oqim', file: `${BASE}engine/stockfish-19-lite-single.js`, threaded: false },
};

export const canUseThreads = () => typeof SharedArrayBuffer !== 'undefined' && self.crossOriginIsolated;

export function parseInfo(line) {
  if (!line.startsWith('info ') || !line.includes(' pv ')) return null;
  if (line.includes(' lowerbound') || line.includes(' upperbound')) return null;
  const t = line.split(' ');
  const out = { multipv: 1 };
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth': out.depth = +t[++i]; break;
      case 'seldepth': out.seldepth = +t[++i]; break;
      case 'multipv': out.multipv = +t[++i]; break;
      case 'nodes': out.nodes = +t[++i]; break;
      case 'nps': out.nps = +t[++i]; break;
      case 'time': out.time = +t[++i]; break;
      case 'wdl': out.wdl = [+t[++i], +t[++i], +t[++i]]; break;
      case 'score':
        out.type = t[++i]; // cp | mate
        out.score = +t[++i];
        break;
      case 'pv': out.pv = t.slice(i + 1); i = t.length; break;
    }
  }
  return out.pv && out.type ? out : null;
}

export class Engine {
  constructor(key, threads = 2) {
    this.key = key;
    this.wantThreads = threads;
    this.listeners = new Set();
    this.current = null; // { resolve, onInfo }
    this.ready = this._boot(ENGINES[key]);
  }

  async _boot(cfg) {
    if (cfg.native) {
      await this._connectNative(cfg.cool);
    } else {
      this.worker = new Worker(cfg.file);
      this.worker.onmessage = (e) => this._onLine(String(e.data));
      this.worker.onerror = (e) => console.error('Engine xatosi', e);
    }
    this.send('uci');
    await this._waitFor('uciok');
    this.name = this._name || 'Stockfish';
    if (cfg.native || (cfg.threaded && canUseThreads())) {
      this.threaded = true;
      this.setThreads(this.wantThreads);
    } else {
      this.threads = 1;
    }
    // Mac'da xotira ko'p: katta hash chuqur qidiruvda takroriy hisobni kamaytiradi (issiqlikka ta'sir qilmaydi)
    this.send(`setoption name Hash value ${cfg.native ? 512 : 64}`);
    this.send('setoption name UCI_ShowWDL value true');
    this.send('isready');
    await this._waitFor('readyok');
  }

  /** Mac'dagi Stockfish'ga lokal WebSocket orqali ulanadi. */
  _connectNative(cool) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/native-engine/ws${cool ? '?mode=cool' : ''}`);
      const queue = [];
      let open = false;
      ws.onopen = () => { open = true; queue.splice(0).forEach((c) => ws.send(c)); resolve(); };
      ws.onmessage = (e) => String(e.data).split('\n').forEach((l) => l && this._onLine(l.trim()));
      ws.onerror = () => { if (!open) reject(new Error('Mac engine\'ga ulanib bo\'lmadi')); };
      ws.onclose = () => {
        this.dead = true;
        if (!open) reject(new Error('Mac engine topilmadi'));
        const cur = this.current;
        this.current = null;
        cur?.resolve(null);
        this.onDisconnect?.();
      };
      this.worker = {
        postMessage: (c) => (open && ws.readyState === 1 ? ws.send(c) : queue.push(c)),
        terminate: () => { this.onDisconnect = null; ws.close(); },
      };
    });
  }

  send(cmd) { this.worker.postMessage(cmd); }

  /** Oqimlar sonini o'zgartiradi (qidiruv ketmayotganda chaqiring). */
  setThreads(n) {
    if (!this.threaded) { this.threads = 1; return; }
    const max = navigator.hardwareConcurrency || 4;
    this.threads = Math.max(1, Math.min(n, max));
    this.send(`setoption name Threads value ${this.threads}`);
  }

  _waitFor(token) {
    return new Promise((res) => {
      const fn = (line) => { if (line.startsWith(token)) { this.listeners.delete(fn); res(line); } };
      this.listeners.add(fn);
    });
  }

  _onLine(line) {
    if (line.startsWith('id name ')) this._name = line.slice(8);
    for (const fn of [...this.listeners]) fn(line);
    const cur = this.current;
    if (!cur) return;
    if (line.startsWith('info ')) {
      const info = parseInfo(line);
      if (info) cur.onInfo?.(info);
    } else if (line.startsWith('bestmove')) {
      this.current = null;
      cur.resolve(line.split(' ')[1]);
    }
  }

  /** Joriy qidiruvni to'xtatadi va tugashini kutadi. */
  async stop() {
    if (!this.current) return;
    const p = this.current.promise;
    this.send('stop');
    await p;
  }

  /**
   * Pozitsiyani tahlil qiladi.
   * opts: { multipv, depth, movetime, infinite, onInfo, elo }
   * Natija: bestmove (uci)
   */
  async go(fen, opts = {}) {
    const token = (this.seq = (this.seq || 0) + 1);
    await this.ready;
    if (this.dead) return null;
    await this.stop();
    // Agar shu orada yangi so'rov kelgan bo'lsa, eskisini bekor qilamiz
    if (token !== this.seq) return null;
    const { multipv = 1, depth, movetime, infinite, onInfo, elo } = opts;
    this.send(`setoption name MultiPV value ${multipv}`);
    if (elo) {
      this.send('setoption name UCI_LimitStrength value true');
      this.send(`setoption name UCI_Elo value ${elo}`);
    } else {
      this.send('setoption name UCI_LimitStrength value false');
    }
    this.send(`position fen ${fen}`);
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    this.current = { resolve, onInfo, promise };
    // Qo'riqchi: vaqt chegarasi o'tib ketsa ham javob bo'lmasa — to'xtatamiz, baribir javob bermasa
    // engine'ni o'lik deb hisoblab, kutayotgan so'rovni bo'shatamiz (tahlil qotib qolmasin).
    const limit = infinite ? 0 : movetime || (depth ? 0 : 1000);
    if (limit) {
      const t1 = setTimeout(() => { if (this.current?.promise === promise) this.send('stop'); }, limit + 5000);
      const t2 = setTimeout(() => {
        if (this.current?.promise !== promise) return;
        this.current = null;
        this.dead = true;
        resolve(null);
        const cb = this.onHang;
        this.terminate();
        cb?.();
      }, limit + 15000);
      promise.then(() => { clearTimeout(t1); clearTimeout(t2); });
    }
    if (infinite) this.send('go infinite');
    else if (depth) this.send(`go depth ${depth}${movetime ? ` movetime ${movetime}` : ''}`);
    else this.send(`go movetime ${movetime || 1000}`);
    return promise;
  }

  newGame() { this.send('ucinewgame'); }

  terminate() { this.worker?.terminate(); }
}
