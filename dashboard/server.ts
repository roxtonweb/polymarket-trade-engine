import { readFileSync, readdirSync, statSync, watchFile } from "fs";
import { join } from "path";
import type { PersistentState } from "../engine/state.ts";

const PORT = 4242;
const STATE_PATH = join(import.meta.dir, "../state/early-bird.json");
const LOGS_DIR = join(import.meta.dir, "../logs");

function loadState(): PersistentState | null {
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as PersistentState;
  } catch {
    return null;
  }
}

function latestLogLines(n = 120): string[] {
  try {
    const files = readdirSync(LOGS_DIR)
      .filter((f) => f.endsWith(".log"))
      .map((f) => ({ name: f, mtime: statSync(join(LOGS_DIR, f)).mtime }))
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
    if (!files[0]) return [];
    const raw = readFileSync(join(LOGS_DIR, files[0].name), "utf8");
    const lines = raw.trim().split("\n");
    return lines.slice(-n);
  } catch {
    return [];
  }
}

// SSE clients waiting for state pushes
const sseClients = new Set<(data: string) => void>();

function pushUpdate() {
  const state = loadState();
  const logs = latestLogLines();
  const payload = JSON.stringify({ state, logs });
  for (const send of sseClients) {
    try { send(payload); } catch { sseClients.delete(send); }
  }
}

// Watch state file and push on change
watchFile(STATE_PATH, { interval: 500 }, pushUpdate);

const HTML = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Polymarket Engine</title>
<style>
  :root {
    --bg: #0d0f14; --surface: #13161e; --border: #1e2330;
    --text: #e2e8f0; --dim: #64748b; --green: #22c55e;
    --red: #ef4444; --yellow: #f59e0b; --cyan: #38bdf8;
    --purple: #a78bfa; --font: 'JetBrains Mono', 'Fira Code', monospace;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: var(--bg); color: var(--text); font-family: var(--font); font-size: 13px; height: 100vh; display: flex; flex-direction: column; }
  header { padding: 12px 20px; border-bottom: 1px solid var(--border); display: flex; align-items: center; gap: 16px; flex-shrink: 0; }
  header h1 { font-size: 15px; font-weight: 600; color: var(--cyan); }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dim); transition: background 0.3s; }
  .dot.live { background: var(--green); box-shadow: 0 0 6px var(--green); }
  .status-line { margin-left: auto; color: var(--dim); font-size: 12px; }
  main { flex: 1; display: grid; grid-template-columns: 280px 1fr; grid-template-rows: auto 1fr; min-height: 0; }
  .stats { grid-column: 1; grid-row: 1; padding: 14px 16px; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 10px; }
  .stat { display: flex; flex-direction: column; gap: 2px; }
  .stat-label { color: var(--dim); font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; }
  .stat-value { font-size: 20px; font-weight: 700; }
  .stat-value.green { color: var(--green); }
  .stat-value.red { color: var(--red); }
  .stat-value.dim { color: var(--dim); }
  .markets { grid-column: 1; grid-row: 2; padding: 14px 16px; border-right: 1px solid var(--border); overflow-y: auto; }
  .markets h2 { font-size: 11px; color: var(--dim); text-transform: uppercase; letter-spacing: 0.08em; margin-bottom: 10px; }
  .market-row { padding: 8px 10px; border-radius: 6px; background: var(--surface); margin-bottom: 6px; border: 1px solid var(--border); }
  .market-row.win { border-color: #166534; }
  .market-row.loss { border-color: #7f1d1d; }
  .market-slug { color: var(--dim); font-size: 11px; margin-bottom: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .market-pnl { font-size: 14px; font-weight: 700; }
  .market-pnl.win { color: var(--green); }
  .market-pnl.loss { color: var(--red); }
  .market-pnl.none { color: var(--dim); }
  .market-orders { font-size: 11px; color: var(--dim); margin-top: 2px; }
  .logs-panel { grid-column: 2; grid-row: 1 / 3; display: flex; flex-direction: column; min-height: 0; }
  .logs-header { padding: 10px 16px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; }
  .logs-header span { font-size: 11px; color: var(--dim); text-transform: uppercase; letter-spacing: 0.08em; }
  .logs { flex: 1; overflow-y: auto; padding: 12px 16px; font-size: 12px; line-height: 1.7; }
  .log-line { white-space: pre-wrap; word-break: break-all; }
  .log-line.green { color: var(--green); }
  .log-line.red { color: var(--red); }
  .log-line.yellow { color: var(--yellow); }
  .log-line.cyan { color: var(--cyan); }
  .log-line.dim { color: var(--dim); }
  .pnl-chart { padding: 14px 16px; border-bottom: 1px solid var(--border); flex-shrink: 0; }
  .pnl-chart h2 { font-size: 11px; color: var(--dim); text-transform: uppercase; letter-spacing: 0.08em; margin-bottom: 8px; }
  canvas#pnl { width: 100%; height: 60px; display: block; }
  ::-webkit-scrollbar { width: 4px; height: 4px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 2px; }
</style>
</head>
<body>
<header>
  <div class="dot" id="dot"></div>
  <h1>Polymarket Engine</h1>
  <span class="status-line" id="status">connecting...</span>
</header>
<main>
  <div class="stats">
    <div class="stat">
      <span class="stat-label">Session P&L</span>
      <span class="stat-value dim" id="sessionPnl">—</span>
    </div>
    <div class="stat">
      <span class="stat-label">Win Rate</span>
      <span class="stat-value dim" id="winRate">—</span>
    </div>
    <div class="stat">
      <span class="stat-label">Trades</span>
      <span class="stat-value dim" id="tradeCount">—</span>
    </div>
    <div class="stat">
      <span class="stat-label">Avg P&L / Trade</span>
      <span class="stat-value dim" id="avgPnl">—</span>
    </div>
    <div class="pnl-chart">
      <h2>P&L History</h2>
      <canvas id="pnl"></canvas>
    </div>
  </div>
  <div class="markets">
    <h2>Recent Markets</h2>
    <div id="marketList"></div>
  </div>
  <div class="logs-panel">
    <div class="logs-header">
      <span>Live Log</span>
      <span id="logCount"></span>
    </div>
    <div class="logs" id="logsEl"></div>
  </div>
</main>

<script>
const $ = id => document.getElementById(id);
let pnlHistory = [];

function colorClass(line) {
  if (/\[green\]|\+\$|wins|filled|Session PnL.*\+/.test(line)) return 'green';
  if (/\[red\]|error|Error|STOP|loss|Session PnL.*-/.test(line)) return 'red';
  if (/\[yellow\]|warn|shutdown|WARN/.test(line)) return 'yellow';
  if (/\[cyan\]|startup|ticker|ready/.test(line)) return 'cyan';
  if (/\[dim\]|wallet\]/.test(line)) return 'dim';
  return '';
}

function fmt(n, sign = true) {
  const s = Math.abs(n).toFixed(2);
  if (!sign) return s;
  return (n >= 0 ? '+$' : '-$') + s;
}

function render({ state, logs }) {
  // Stats
  if (state) {
    const completed = state.completedMarkets || [];
    const pnl = state.sessionPnl ?? 0;
    const traded = completed.filter(m => m.orderHistory?.length > 0);
    const wins = traded.filter(m => m.pnl > 0).length;
    const winRate = traded.length ? Math.round(wins / traded.length * 100) : null;

    $('sessionPnl').textContent = fmt(pnl);
    $('sessionPnl').className = 'stat-value ' + (pnl > 0 ? 'green' : pnl < 0 ? 'red' : 'dim');
    $('winRate').textContent = winRate !== null ? winRate + '%' : '—';
    $('winRate').className = 'stat-value ' + (winRate >= 50 ? 'green' : winRate < 50 ? 'red' : 'dim');
    $('tradeCount').textContent = traded.length + ' / ' + completed.length;
    $('tradeCount').className = 'stat-value ' + (traded.length > 0 ? 'cyan' : 'dim');
    const avg = traded.length ? traded.reduce((s, m) => s + m.pnl, 0) / traded.length : null;
    $('avgPnl').textContent = avg !== null ? fmt(avg) : '—';
    $('avgPnl').className = 'stat-value ' + (avg > 0 ? 'green' : avg < 0 ? 'red' : 'dim');

    // Market list (most recent 30, newest first)
    const recent = [...completed].reverse().slice(0, 30);
    $('marketList').innerHTML = recent.map(m => {
      const hasTrades = m.orderHistory?.length > 0;
      const cls = !hasTrades ? '' : m.pnl > 0 ? 'win' : 'loss';
      const pnlCls = !hasTrades ? 'none' : m.pnl > 0 ? 'win' : 'loss';
      const pnlTxt = !hasTrades ? 'no entry' : fmt(m.pnl);
      const parts = m.slug?.split('-') ?? [];
      const shortSlug = parts.slice(-3).join('-');
      const orders = m.orderHistory?.length ?? 0;
      return '<div class="market-row ' + cls + '">' +
        '<div class="market-slug">' + shortSlug + '</div>' +
        '<div class="market-pnl ' + pnlCls + '">' + pnlTxt + '</div>' +
        (orders ? '<div class="market-orders">' + orders + ' order' + (orders !== 1 ? 's' : '') + '</div>' : '') +
        '</div>';
    }).join('');

    // P&L chart
    const newHistory = completed.map((_, i) =>
      completed.slice(0, i + 1).reduce((s, m) => s + m.pnl, 0)
    );
    if (newHistory.length !== pnlHistory.length) {
      pnlHistory = newHistory;
      drawChart();
    }
  }

  // Logs
  if (logs?.length) {
    const el = $('logsEl');
    const wasBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    el.innerHTML = logs.map(l => {
      const cls = colorClass(l);
      return '<div class="log-line ' + cls + '">' + l.replace(/</g, '&lt;') + '</div>';
    }).join('');
    $('logCount').textContent = logs.length + ' lines';
    if (wasBottom) el.scrollTop = el.scrollHeight;
  }
}

function drawChart() {
  const canvas = $('pnl');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.offsetWidth; const h = 60;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  if (pnlHistory.length < 2) return;
  const min = Math.min(0, ...pnlHistory);
  const max = Math.max(0, ...pnlHistory);
  const range = max - min || 1;
  const xStep = w / (pnlHistory.length - 1);
  const yOf = v => h - 4 - ((v - min) / range) * (h - 8);
  const zeroY = yOf(0);

  // Zero line
  ctx.strokeStyle = '#1e2330'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, zeroY); ctx.lineTo(w, zeroY); ctx.stroke();

  // Area fill
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  const last = pnlHistory[pnlHistory.length - 1] ?? 0;
  const isUp = last >= 0;
  grad.addColorStop(0, isUp ? 'rgba(34,197,94,0.3)' : 'rgba(239,68,68,0.3)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.beginPath();
  ctx.moveTo(0, zeroY);
  pnlHistory.forEach((v, i) => ctx.lineTo(i * xStep, yOf(v)));
  ctx.lineTo((pnlHistory.length - 1) * xStep, zeroY);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Line
  ctx.beginPath();
  ctx.strokeStyle = isUp ? '#22c55e' : '#ef4444'; ctx.lineWidth = 1.5;
  pnlHistory.forEach((v, i) => i === 0 ? ctx.moveTo(0, yOf(v)) : ctx.lineTo(i * xStep, yOf(v)));
  ctx.stroke();
}

// SSE connection
function connect() {
  const es = new EventSource('/events');
  $('dot').className = 'dot';

  es.onopen = () => {
    $('dot').className = 'dot live';
    $('status').textContent = 'live';
  };
  es.onmessage = e => {
    try { render(JSON.parse(e.data)); } catch {}
  };
  es.onerror = () => {
    $('dot').className = 'dot';
    $('status').textContent = 'reconnecting...';
    es.close();
    setTimeout(connect, 2000);
  };
}

// Initial load
fetch('/data').then(r => r.json()).then(render).catch(() => {});
connect();
window.addEventListener('resize', drawChart);
</script>
</body>
</html>`;

const server = Bun.serve({
  port: PORT,
  fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === "/") {
      return new Response(HTML, { headers: { "Content-Type": "text/html" } });
    }

    if (url.pathname === "/data") {
      return Response.json({ state: loadState(), logs: latestLogLines() });
    }

    if (url.pathname === "/events") {
      let send: (data: string) => void;
      const stream = new ReadableStream({
        start(controller) {
          send = (data: string) => {
            controller.enqueue(new TextEncoder().encode(`data: ${data}\n\n`));
          };
          sseClients.add(send);
          // Send current state immediately on connect
          send(JSON.stringify({ state: loadState(), logs: latestLogLines() }));
        },
        cancel() {
          sseClients.delete(send);
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    }

    return new Response("Not found", { status: 404 });
  },
});

console.log(`Dashboard: http://localhost:${PORT}`);
