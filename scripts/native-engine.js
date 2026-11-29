// Mac'da o'rnatilgan (brew) Stockfish'ni brauzerga WebSocket orqali ulaydigan Vite plagini.
// Brauzerdagi WASM versiyasidan bir necha barobar tez ishlaydi -> bir xil chuqurlik kamroq protsessor vaqtida.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { WebSocketServer } from 'ws';

const WS_PATH = '/native-engine/ws';
const STATUS_PATH = '/native-engine/status';

function findStockfish() {
  for (const p of ['/opt/homebrew/bin/stockfish', '/usr/local/bin/stockfish', '/usr/bin/stockfish']) {
    if (existsSync(p)) return p;
  }
  try {
    return execFileSync('which', ['stockfish'], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

// Faqat tahlil uchun kerakli UCI buyruqlari. Fayl o'qish/yozish imkonini beruvchi
// opsiyalar (masalan, "Debug Log File", "EvalFile") ataylab ruxsat etilmagan.
const ALLOWED_OPTIONS = new Set(['Threads', 'Hash', 'MultiPV', 'UCI_LimitStrength', 'UCI_Elo', 'UCI_ShowWDL', 'Skill Level', 'Move Overhead']);
function isAllowed(cmd) {
  if (/^(uci|isready|ucinewgame|stop|ponderhit)$/.test(cmd)) return true;
  if (/^position (startpos|fen [^\n]+)( moves( [a-h][1-8][a-h][1-8][qrbn]?)+)?$/.test(cmd)) return true;
  if (/^go( (infinite|depth \d+|movetime \d+|nodes \d+))*$/.test(cmd)) return true;
  const m = cmd.match(/^setoption name (.+?) value (\S+)$/);
  return !!m && ALLOWED_OPTIONS.has(m[1]);
}

/** So'rov shu sayt sahifasidan kelganini tekshiradi (boshqa saytlar ulana olmasin). */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const o = new URL(origin);
    return o.host === req.headers.host && ['localhost', '127.0.0.1', '[::1]'].includes(o.hostname);
  } catch {
    return false;
  }
}

/** Apple Silicon: tez (performance) va tejamkor (efficiency) yadrolar soni. */
function coreCounts() {
  const read = (k) => { try { return +execFileSync('sysctl', ['-n', k], { encoding: 'utf8' }).trim() || 0; } catch { return 0; } };
  return { pcores: read('hw.perflevel0.physicalcpu'), ecores: read('hw.perflevel1.physicalcpu') };
}

function attach(server) {
  const httpServer = server.httpServer;
  if (!httpServer) return;
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith(WS_PATH)) return; // Vite HMR va boshqalarga tegmaymiz
    if (!sameOrigin(req)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const bin = findStockfish();
      if (!bin) {
        ws.close(1011, 'stockfish topilmadi');
        return;
      }
      // «Salqin» rejim: macOS jarayonni faqat tejamkor yadrolarda ishlatadi (kam quvvat, kam issiqlik)
      const cool = new URL(req.url, 'http://x').searchParams.get('mode') === 'cool';
      const proc = cool
        ? spawn('/usr/sbin/taskpolicy', ['-c', 'background', bin], { stdio: ['pipe', 'pipe', 'ignore'] })
        : spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] });
      let buf = '';
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        buf += chunk;
        const lines = buf.split('\n');
        buf = lines.pop();
        if (lines.length && ws.readyState === ws.OPEN) ws.send(lines.join('\n'));
      });
      ws.on('message', (data) => {
        const cmd = String(data).trim();
        if (isAllowed(cmd)) proc.stdin.write(cmd + '\n');
      });
      const shutdown = () => {
        try { proc.stdin.write('quit\n'); } catch {}
        setTimeout(() => proc.kill('SIGKILL'), 1000).unref();
      };
      ws.on('close', shutdown);
      proc.on('exit', () => { if (ws.readyState === ws.OPEN) ws.close(); });
    });
  });

  server.middlewares.use(STATUS_PATH, (req, res) => {
    const bin = findStockfish();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: !!bin, ...coreCounts() }));
  });
}

export default function nativeEngine() {
  return { name: 'native-stockfish', configureServer: attach, configurePreviewServer: attach };
}
