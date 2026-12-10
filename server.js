'use strict';
// The Makster Game Show: LAN server. `npm start`, then open the URLs printed below.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { createStore, ID_RE } = require('./lib/store');
const { Engine } = require('./lib/engine');

const ROOT = __dirname;
const ENV_DATA = process.env.MAKSTER_DATA ? path.resolve(process.env.MAKSTER_DATA) : null;
const QUIET = !!process.env.MAKSTER_QUIET;

// ---------- config (port, host and TV keys, data folder), created on first run ----------
// config.json lives next to server.js (or in MAKSTER_DATA, which wins). It is never committed.
const configFile = path.join(ENV_DATA || ROOT, 'config.json');
let config = {};
try { config = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch (e) { /* first run */ }
if (!config.hostKey) config.hostKey = crypto.randomBytes(3).toString('hex');
if (!config.displayKey) config.displayKey = crypto.randomBytes(3).toString('hex');
if (!config.port) config.port = 3000;
if (!config.defaultShow) config.defaultShow = 'sample-show';
try { fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n'); } catch (e) { /* read-only is fine */ }
const PORT = Number(process.env.PORT || config.port);

// Shows and saved games: "dataDir" in config.json points at a folder of your own (for example a
// private repo with your real boards) holding shows/ and runs/. Without it, this folder is used.
const DATA_DIR = ENV_DATA || (config.dataDir ? path.resolve(ROOT, config.dataDir) : ROOT);
if (!fs.existsSync(DATA_DIR)) {
  console.error(`\nThe data folder in config.json ("dataDir") does not exist:\n  ${DATA_DIR}\nFix the path, or remove "dataDir" to use the sample show.\n`);
  process.exit(1);
}

const store = createStore(DATA_DIR);
const engine = new Engine(store);
try {
  // A normal start opens a fresh run; a crash restart from the launcher (MAKSTER_RESUME=1) carries on.
  engine.loadCurrent(config.defaultShow, { resume: config.resumeOnRestart === true || process.env.MAKSTER_RESUME === '1' });
} catch (e) {
  console.error('\nCould not load a show:\n' + e.message + '\n');
  process.exit(1);
}

// ---------- network helpers ----------
function lanAddresses() {
  const bad = /vethernet|virtualbox|vmware|wsl|hyper-v|docker|vbox|loopback|tailscale|zerotier|bluetooth|npcap/i;
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal) {
        let score = 0;
        if (/^192\.168\./.test(a.address)) score += 3;
        else if (/^10\./.test(a.address)) score += 2;
        else if (/^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) score += 1;
        if (/^169\.254\./.test(a.address)) score -= 10;
        if (bad.test(name)) score -= 5;
        if (/wi-?fi|wlan|wireless/i.test(name)) score += 1;
        out.push({ name, address: a.address, score });
      }
    }
  }
  return out.sort((x, y) => y.score - x.score);
}
const LAN = lanAddresses();
const LAN_IP = (LAN[0] && LAN[0].address) || 'localhost';
const baseUrl = `http://${LAN_IP}:${PORT}`;
const displayRemoteUrl = `${baseUrl}/display?key=${config.displayKey}`;

function isLocal(req) {
  const a = (req.socket && req.socket.remoteAddress) || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}
function hostAuthorized(req, key) {
  return isLocal(req) || (key && key === config.hostKey);
}
// The TV view carries Round 2 pictures, hints and media paths, so contestants must not open it.
// The TV key only shows the display; it gives no host controls.
function displayAuthorized(req, key) {
  return hostAuthorized(req, key) || (key && key === config.displayKey);
}

// ---------- HTTP ----------
const app = express();
app.disable('x-powered-by');
app.use('/static', express.static(path.join(ROOT, 'public'), { maxAge: 0 }));
app.use('/media', express.static(path.join(ROOT, 'media'), { maxAge: '1h' }));
app.use('/showmedia/:showId', (req, res, next) => {
  if (!ID_RE.test(req.params.showId)) return res.sendStatus(404);
  // maxAge 0: browsers check back each time (a quick "not modified" on the LAN), so a replaced picture shows at once
  express.static(store.showMediaDir(req.params.showId), { maxAge: 0, fallthrough: false })(req, res, () => res.sendStatus(404));
});

const page = (f) => (req, res) => res.sendFile(path.join(ROOT, 'public', f));
app.get('/display', page('display.html'));
app.get('/host', page('host.html'));
app.get('/buzz', page('buzz.html'));
app.get('/', (req, res) => res.redirect(isLocal(req) ? '/host' : '/buzz'));

// Public join info (buzzer URL + QR) for the display's join overlay.
app.get('/api/join', async (req, res) => {
  res.json({ buzzUrl: `${baseUrl}/buzz`, qr: await QRCode.toString(`${baseUrl}/buzz`, { type: 'svg', margin: 1 }) });
});

// Everything below requires host rights: localhost, or ?key= / x-host-key header.
const hostApi = express.Router();
hostApi.use((req, res, next) => {
  if (hostAuthorized(req, req.get('x-host-key') || req.query.key)) return next();
  res.status(403).json({ error: 'Host key required' });
});
hostApi.use(express.json({ limit: '5mb' }));

hostApi.get('/info', async (req, res) => {
  const hostRemote = `${baseUrl}/host?key=${config.hostKey}`;
  res.json({
    buzzUrl: `${baseUrl}/buzz`,
    displayUrl: displayRemoteUrl,
    hostRemoteUrl: hostRemote,
    localDisplayUrl: `http://localhost:${PORT}/display`,
    addresses: LAN,
    buzzQr: await QRCode.toString(`${baseUrl}/buzz`, { type: 'svg', margin: 1 }),
    hostQr: await QRCode.toString(hostRemote, { type: 'svg', margin: 1 }),
    dataDir: DATA_DIR
  });
});

hostApi.get('/shows', (req, res) => res.json(store.listShows()));
hostApi.get('/shows/:id/content', (req, res) => {
  if (!store.showExists(req.params.id)) return res.status(404).json({ error: 'No such show' });
  res.json({ id: req.params.id, text: store.readShowText(req.params.id), folder: path.join(store.showsDir, req.params.id) });
});
hostApi.post('/shows/:id/validate', (req, res) => {
  if (!store.showExists(req.params.id)) return res.status(404).json({ error: 'No such show' });
  const r = store.validateShowText(req.params.id, String(req.body.text || ''));
  res.json({ errors: r.errors, warnings: r.warnings });
});
hostApi.put('/shows/:id/content', (req, res) => {
  const id = req.params.id;
  if (!store.showExists(id)) return res.status(404).json({ error: 'No such show' });
  const r = store.writeShowText(id, String(req.body.text || ''));
  if (r.errors.length) return res.status(400).json({ errors: r.errors, warnings: r.warnings });
  let applied = false;
  let structural = false;
  if (engine.run.showId === id && req.body.applyToCurrent !== false) {
    structural = engine.applyContent(r.content);
    applied = true;
  }
  res.json({ ok: true, warnings: r.warnings, applied, structural });
});
hostApi.post('/shows/:id/duplicate', (req, res) => {
  if (!store.showExists(req.params.id)) return res.status(404).json({ error: 'No such show' });
  const name = String(req.body.name || '').trim() || 'New Show';
  res.json({ id: store.duplicateShow(req.params.id, name) });
});

hostApi.get('/runs', (req, res) => res.json({ current: engine.run.id, runs: store.listRuns() }));
hostApi.get('/runs/:id', (req, res) => {
  if (!store.runExists(req.params.id)) return res.status(404).json({ error: 'No such run' });
  const r = store.loadRun(req.params.id);
  res.json({ id: r.id, name: r.name, showId: r.showId, createdAt: r.createdAt, updatedAt: r.updatedAt, status: r.status, contestants: r.content.contestants, scores: r.state.scores, winner: r.state.winner, log: r.log, content: r.content });
});
hostApi.post('/runs', (req, res) => {
  const showId = String(req.body.showId || '');
  if (!store.showExists(showId)) return res.status(404).json({ error: 'No such show' });
  try {
    engine.startRun(showId, { name: req.body.name ? String(req.body.name) : undefined });
    res.json({ id: engine.run.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
hostApi.post('/runs/:id/resume', (req, res) => {
  if (!store.runExists(req.params.id)) return res.status(404).json({ error: 'No such run' });
  engine.resumeRun(req.params.id);
  res.json({ id: engine.run.id });
});
// Replay = brand-new run using the exact board that run used (its frozen content snapshot).
hostApi.post('/runs/:id/replay', (req, res) => {
  if (!store.runExists(req.params.id)) return res.status(404).json({ error: 'No such run' });
  const old = store.loadRun(req.params.id);
  const fromShow = req.body.latestContent && store.showExists(old.showId);
  engine.startRun(old.showId, {
    content: fromShow ? undefined : old.content,
    name: req.body.name ? String(req.body.name) : `Replay of ${old.name}`,
    replayOf: old.id
  });
  res.json({ id: engine.run.id });
});
hostApi.patch('/runs/:id', (req, res) => {
  const id = req.params.id;
  if (!store.runExists(id)) return res.status(404).json({ error: 'No such run' });
  const name = String(req.body.name || '').trim().slice(0, 120);
  if (!name) return res.status(400).json({ error: 'Name required' });
  if (engine.run.id === id) { engine.run.name = name; engine.commit(); } else {
    const r = store.loadRun(id); r.name = name; store.saveRun(r);
  }
  res.json({ ok: true });
});
hostApi.delete('/runs/:id', (req, res) => {
  const id = req.params.id;
  if (engine.run.id === id) return res.status(400).json({ error: 'You cannot delete the run that is currently loaded.' });
  if (!store.runExists(id)) return res.status(404).json({ error: 'No such run' });
  store.deleteRun(id);
  res.json({ ok: true });
});
app.use('/api/host', hostApi);

// ---------- WebSocket ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const clients = new Set();

function send(ws, obj) { if (ws.readyState === 1) ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); }

function presence() {
  const seats = engine.c.contestants.map(() => 0);
  let displays = 0;
  for (const ws of clients) {
    if (ws.role === 'buzz' && ws.seat !== null && ws.seat < seats.length) seats[ws.seat]++;
    if (ws.role === 'display') displays++;
  }
  return { seats, displays };
}

// What one client is allowed to see. Phones get a view tailored to their own seat.
function viewFor(ws) {
  if (ws.role === 'host') return engine.hostView({ presence: presence() });
  if (ws.role === 'display') return { ...engine.publicView('display'), presence: presence() };
  return engine.publicView('buzz', ws.seat);
}
function sendState(ws) { send(ws, { type: 'state', view: viewFor(ws) }); }

function broadcastState() {
  const cache = new Map();
  for (const ws of clients) {
    const key = ws.role === 'buzz' ? `buzz:${ws.seat}` : ws.role;
    if (!cache.has(key)) cache.set(key, JSON.stringify({ type: 'state', view: viewFor(ws) }));
    send(ws, cache.get(key));
  }
}
let presenceTimer = null;
function presenceChanged() {
  clearTimeout(presenceTimer);
  presenceTimer = setTimeout(() => {
    const msg = JSON.stringify({ type: 'presence', presence: presence() });
    for (const ws of clients) if (ws.role === 'host' || ws.role === 'display') send(ws, msg);
  }, 50);
}

engine.on('change', broadcastState);
engine.on('event', (ev) => {
  const msg = JSON.stringify({ type: 'event', event: ev });
  for (const ws of clients) if (ws.role === 'display' || ws.role === 'host') send(ws, msg);
});

wss.on('connection', (ws, req) => {
  const u = new URL(req.url, 'http://x');
  const role = u.searchParams.get('role');
  if (!['host', 'display', 'buzz'].includes(role)) { ws.close(); return; }
  const authorize = { host: hostAuthorized, display: displayAuthorized }[role];
  if (authorize && !authorize(req, u.searchParams.get('key'))) {
    send(ws, { type: 'auth', ok: false });
    ws.close();
    return;
  }
  ws.role = role;
  ws.seat = null;
  ws.clientId = null;
  ws.isAlive = true;
  clients.add(ws);
  ws.on('pong', () => { ws.isAlive = true; });

  sendState(ws);
  if (role === 'display') presenceChanged();

  ws.on('message', (data) => {
    ws.isAlive = true;
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m.type !== 'string') return;
    if (m.type === 'ping') { send(ws, { type: 'pong' }); return; }

    if (role === 'host' && m.type === 'action') {
      try {
        engine.host(m.action, m.payload || {});
        send(ws, { type: 'ack', id: m.id, ok: true });
      } catch (e) {
        if (!e.userError) console.error(e);
        send(ws, { type: 'ack', id: m.id, ok: false, error: e.message });
      }
      return;
    }

    if (role === 'buzz' && m.type === 'join') {
      const seat = Number(m.seat);
      if (!(seat >= 0 && seat < engine.c.contestants.length)) { send(ws, { type: 'joined', ok: false }); return; }
      const clientId = String(m.clientId || '').slice(0, 64);
      // A different device taking the same seat replaces the old one.
      for (const other of clients) {
        if (other !== ws && other.role === 'buzz' && other.seat === seat && other.clientId !== clientId) {
          send(other, { type: 'kicked', seat });
          other.seat = null;
        }
      }
      ws.seat = seat;
      ws.clientId = clientId;
      send(ws, { type: 'joined', ok: true, seat });
      sendState(ws);
      presenceChanged();
      return;
    }
    if (role === 'buzz' && m.type === 'leave') { ws.seat = null; presenceChanged(); return; }
    if (role === 'buzz' && m.type === 'buzz') {
      if (ws.seat === null) { send(ws, { type: 'buzzResult', ok: false, reason: 'join' }); return; }
      const r = engine.buzz(ws.seat);
      send(ws, { type: 'buzzResult', ...r });
      return;
    }
    if (role === 'buzz' && (m.type === 'wager' || m.type === 'guess')) {
      try {
        if (ws.seat === null) throw Object.assign(new Error('Pick your name first.'), { userError: true });
        if (m.type === 'wager') engine.playerWager(ws.seat, Number(m.turn), m.amount);
        else engine.playerGuess(ws.seat, m.value);
        send(ws, { type: 'submitResult', kind: m.type, ok: true });
      } catch (e) {
        if (!e.userError) console.error(e);
        send(ws, { type: 'submitResult', kind: m.type, ok: false, error: e.message });
      }
      return;
    }
    if (role === 'display' && m.type === 'mediaEnded') { engine.mediaEnded(String(m.kind)); }
  });

  ws.on('close', () => {
    clients.delete(ws);
    if (ws.role === 'buzz' || ws.role === 'display') presenceChanged();
  });
  ws.on('error', () => {});
});

// Drop dead connections (phone Wi-Fi dropped) so presence stays accurate.
const heartbeat = setInterval(() => {
  for (const ws of clients) {
    if (!ws.isAlive) { ws.terminate(); clients.delete(ws); presenceChanged(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) { /* ignore */ }
  }
}, 5000);
wss.on('close', () => clearInterval(heartbeat));

// Listen on IPv6 + IPv4 ("::" is dual-stack) so "localhost" answers instantly whichever way it
// resolves. Machines with IPv6 disabled fall back to IPv4 only.
let bindHost = '::';
server.on('error', (e) => {
  if (bindHost === '::' && (e.code === 'EAFNOSUPPORT' || e.code === 'EADDRNOTAVAIL' || e.code === 'EINVAL')) {
    bindHost = '0.0.0.0';
    server.listen(PORT, bindHost);
    return;
  }
  if (e.code === 'EADDRINUSE') console.error(`\nPort ${PORT} is already in use. Is the show already running? (Or set "port" in config.json.)\n`);
  else console.error(e);
  process.exit(1);
});

// Content worth fixing before the show (e.g. no double points tile, or more than one).
function contentProblems() {
  try {
    const id = engine.run.showId;
    const file = store.validateShowText(id, store.readShowText(id));
    const list = [...file.errors, ...file.warnings];
    const hasDouble = (c) => c.categories.some((cat) => cat.tiles.some((t) => t.double));
    if (file.content && hasDouble(file.content) && !hasDouble(engine.c)) list.push('The loaded run has no double points tile (a run keeps the board it started with). Save the show in the host editor, or start a new run.');
    return list;
  } catch (e) { return [e.message]; }
}

server.listen(PORT, bindHost);
server.on('listening', async () => {
  if (QUIET) { console.log(`listening ${PORT}`); return; }
  const line = '='.repeat(64);
  console.log(`\n${line}\n  ${engine.c.show.name}  (show: ${engine.run.showId}, run: ${engine.run.name})\n${line}`);
  console.log(`  TV display : http://localhost:${PORT}/display`);
  console.log(`  Host panel : http://localhost:${PORT}/host`);
  console.log(`  Phones     : ${baseUrl}/buzz`);
  console.log(`  Host on a tablet: ${baseUrl}/host?key=${config.hostKey}`);
  console.log(`  TV on another device: ${displayRemoteUrl}`);
  if (DATA_DIR !== ROOT) console.log(`  Shows from : ${DATA_DIR}`);
  if (LAN.length > 1) console.log(`  (Other network addresses: ${LAN.slice(1).map((a) => `${a.address} [${a.name}]`).join(', ')})`);
  if (!LAN.length) console.log('  ! No Wi-Fi/LAN address found. Connect the laptop to the Wi-Fi network.');
  try {
    console.log('\n  Scan to join as a contestant:\n');
    console.log(await QRCode.toString(`${baseUrl}/buzz`, { type: 'terminal', small: true }));
  } catch (e) { /* ignore */ }
  const problems = contentProblems();
  if (problems.length) console.log(`${line}\n  PLEASE CHECK BEFORE THE SHOW:\n${problems.map((p) => `  ! ${p}`).join('\n')}`);
  console.log(`${line}\n  Press Ctrl+C to stop. Game state is saved after every action.\n${line}\n`);
});

function shutdown() {
  try { store.saveRun(engine.run); } catch (e) { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
