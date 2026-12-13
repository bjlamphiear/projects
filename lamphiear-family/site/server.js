// LamphiearFamily.com — homepage, chicken coop dashboard, and Super Bowl squares.
// One small Express app; data is stored as JSON files in DATA_DIR.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const CONFIG_DIR = process.env.CONFIG_DIR || path.join(__dirname, 'config');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const COOP_API_KEY = process.env.COOP_API_KEY || '';

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- tiny JSON store ----------
function load(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  } catch {
    return fallback;
  }
}
function save(name, obj) {
  const file = path.join(DATA_DIR, name);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function requireAdmin(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'ADMIN_PASSWORD is not set on the server' });
  if (!safeEqual(req.get('x-admin-password') || '', ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Wrong admin password' });
  }
  next();
}

function requireCoopKey(req, res, next) {
  if (!COOP_API_KEY) return res.status(503).json({ error: 'COOP_API_KEY is not set on the server' });
  if (!safeEqual(req.get('x-coop-key') || '', COOP_API_KEY)) {
    return res.status(401).json({ error: 'Bad coop key' });
  }
  next();
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '100kb' }));

// ---------- homepage links ----------
app.get('/api/links', (req, res) => {
  try {
    res.json(JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'links.json'), 'utf8')));
  } catch (e) {
    res.status(500).json({ error: 'Could not read config/links.json: ' + e.message });
  }
});

app.post('/api/admin/check', requireAdmin, (req, res) => res.json({ ok: true }));

// ---------- chicken coop ----------
const COOP_FILE = 'coop.json';
const COOP_MAX_AGE_MS = 7 * 24 * 3600 * 1000; // keep a week of readings
const SNAPSHOT_FILE = path.join(DATA_DIR, 'coop-latest.jpg');
let coop = load(COOP_FILE, { readings: [] });

app.post('/api/coop/reading', requireCoopKey, (req, res) => {
  const body = req.body || {};
  const reading = { t: Date.now() };
  // Accept any flat numeric / short string / boolean fields the ESP32 sends.
  for (const [k, v] of Object.entries(body)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) reading[k] = v;
    else if (typeof v === 'boolean') reading[k] = v;
    else if (typeof v === 'string' && v.length <= 40) reading[k] = v;
  }
  const cutoff = Date.now() - COOP_MAX_AGE_MS;
  coop.readings = coop.readings.filter((r) => r.t >= cutoff);
  coop.readings.push(reading);
  save(COOP_FILE, coop);
  res.json({ ok: true });
});

app.post(
  '/api/coop/snapshot',
  requireCoopKey,
  express.raw({ type: ['image/jpeg', 'application/octet-stream'], limit: '2mb' }),
  (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) return res.status(400).json({ error: 'Send a JPEG body' });
    if (req.body[0] !== 0xff || req.body[1] !== 0xd8) return res.status(400).json({ error: 'Not a JPEG' });
    fs.writeFileSync(SNAPSHOT_FILE + '.tmp', req.body);
    fs.renameSync(SNAPSHOT_FILE + '.tmp', SNAPSHOT_FILE);
    res.json({ ok: true });
  }
);

app.get('/api/coop', (req, res) => {
  const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 168);
  const since = Date.now() - hours * 3600 * 1000;
  const history = coop.readings.filter((r) => r.t >= since);
  let snapshotAt = null;
  try {
    snapshotAt = fs.statSync(SNAPSHOT_FILE).mtimeMs;
  } catch {}
  res.json({ latest: coop.readings[coop.readings.length - 1] || null, history, snapshotAt });
});

app.get('/api/coop/snapshot.jpg', (req, res) => {
  if (!fs.existsSync(SNAPSHOT_FILE)) return res.status(404).end();
  res.set('Cache-Control', 'no-store');
  res.sendFile(SNAPSHOT_FILE);
});

// ---------- Super Bowl squares ----------
const SQUARES_FILE = 'squares.json';
let squares = load(SQUARES_FILE, { games: {} });
const QUARTERS = ['q1', 'q2', 'q3', 'q4'];

function cleanText(s, max) {
  return String(s ?? '')
    .replace(/[\u0000-\u001f]/g, '')
    .trim()
    .slice(0, max);
}
function money(n) {
  const v = Number(n);
  return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : 0;
}
function shuffledDigits() {
  const d = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (let i = d.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

// Board layout: index = row * 10 + col. Columns use the "top" team's digits,
// rows use the "side" team's digits.
function winners(game) {
  if (!game.digits) return {};
  const out = {};
  for (const q of QUARTERS) {
    const s = game.scores[q];
    if (!s) continue;
    const col = game.digits.top.indexOf(s.top % 10);
    const row = game.digits.side.indexOf(s.side % 10);
    const index = row * 10 + col;
    out[q] = { index, name: game.squares[index]?.name || null, payout: game.payouts[q] || 0 };
  }
  return out;
}

function publicGame(game) {
  return { ...game, winners: winners(game), claimed: game.squares.filter(Boolean).length };
}

function applyGameFields(game, body) {
  if (body.title !== undefined) game.title = cleanText(body.title, 80) || 'Super Bowl Squares';
  if (body.topTeam !== undefined) game.teams.top = cleanText(body.topTeam, 30) || 'Team A';
  if (body.sideTeam !== undefined) game.teams.side = cleanText(body.sideTeam, 30) || 'Team B';
  if (body.price !== undefined) game.price = money(body.price);
  if (body.maxPerPerson !== undefined) game.maxPerPerson = Math.max(0, Math.min(100, parseInt(body.maxPerPerson, 10) || 0));
  if (body.notes !== undefined) game.notes = cleanText(body.notes, 500);
  if (body.payouts) for (const q of QUARTERS) if (body.payouts[q] !== undefined) game.payouts[q] = money(body.payouts[q]);
}

app.get('/api/squares/games', (req, res) => {
  const list = Object.values(squares.games)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((g) => ({
      id: g.id,
      title: g.title,
      teams: g.teams,
      price: g.price,
      locked: g.locked,
      claimed: g.squares.filter(Boolean).length,
      createdAt: g.createdAt,
    }));
  res.json(list);
});

app.post('/api/squares/games', requireAdmin, (req, res) => {
  const id = crypto.randomBytes(5).toString('hex');
  const game = {
    id,
    title: 'Super Bowl Squares',
    teams: { top: 'AFC', side: 'NFC' },
    price: 0,
    maxPerPerson: 0,
    notes: '',
    payouts: { q1: 0, q2: 0, q3: 0, q4: 0 },
    squares: Array(100).fill(null),
    digits: null,
    locked: false,
    scores: { q1: null, q2: null, q3: null, q4: null },
    createdAt: Date.now(),
  };
  applyGameFields(game, req.body || {});
  squares.games[id] = game;
  save(SQUARES_FILE, squares);
  res.json(publicGame(game));
});

app.get('/api/squares/games/:id', (req, res) => {
  const game = squares.games[req.params.id];
  if (!game) return res.status(404).json({ error: 'Game not found' });
  res.json(publicGame(game));
});

app.post('/api/squares/games/:id/claim', (req, res) => {
  const game = squares.games[req.params.id];
  if (!game) return res.status(404).json({ error: 'Game not found' });
  if (game.locked) return res.status(409).json({ error: 'The board is locked' });
  const index = Number(req.body?.index);
  const name = cleanText(req.body?.name, 24);
  if (!Number.isInteger(index) || index < 0 || index > 99) return res.status(400).json({ error: 'Bad square' });
  if (!name) return res.status(400).json({ error: 'Enter your name' });
  if (game.squares[index]) return res.status(409).json({ error: `Already taken by ${game.squares[index].name}` });
  if (game.maxPerPerson) {
    const mine = game.squares.filter((s) => s && s.name.toLowerCase() === name.toLowerCase()).length;
    if (mine >= game.maxPerPerson) return res.status(409).json({ error: `Limit is ${game.maxPerPerson} squares per person` });
  }
  game.squares[index] = { name, at: Date.now() };
  save(SQUARES_FILE, squares);
  res.json(publicGame(game));
});

app.post('/api/squares/games/:id/admin', requireAdmin, (req, res) => {
  const game = squares.games[req.params.id];
  if (!game) return res.status(404).json({ error: 'Game not found' });
  const b = req.body || {};
  switch (b.action) {
    case 'update':
      applyGameFields(game, b);
      break;
    case 'release': {
      const i = Number(b.index);
      if (!Number.isInteger(i) || i < 0 || i > 99) return res.status(400).json({ error: 'Bad square' });
      game.squares[i] = null;
      break;
    }
    case 'assign': {
      const i = Number(b.index);
      const name = cleanText(b.name, 24);
      if (!Number.isInteger(i) || i < 0 || i > 99 || !name) return res.status(400).json({ error: 'Bad square or name' });
      game.squares[i] = { name, at: Date.now() };
      break;
    }
    case 'lock':
      // Numbers are drawn once, at lock time, so nobody can pick squares knowing the digits.
      if (!game.digits) game.digits = { top: shuffledDigits(), side: shuffledDigits() };
      game.locked = true;
      break;
    case 'unlock':
      game.locked = false;
      break;
    case 'redraw':
      game.digits = { top: shuffledDigits(), side: shuffledDigits() };
      break;
    case 'score': {
      if (!QUARTERS.includes(b.quarter)) return res.status(400).json({ error: 'Bad quarter' });
      if (b.clear) {
        game.scores[b.quarter] = null;
      } else {
        const top = parseInt(b.top, 10);
        const side = parseInt(b.side, 10);
        if (!(top >= 0 && side >= 0)) return res.status(400).json({ error: 'Enter both scores' });
        if (!game.digits) return res.status(409).json({ error: 'Lock the board (draw numbers) first' });
        game.scores[b.quarter] = { top, side };
      }
      break;
    }
    case 'delete':
      delete squares.games[game.id];
      save(SQUARES_FILE, squares);
      return res.json({ deleted: true });
    default:
      return res.status(400).json({ error: 'Unknown action' });
  }
  save(SQUARES_FILE, squares);
  res.json(publicGame(game));
});

// ---------- static pages ----------
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/healthz', (req, res) => res.send('ok'));

app.listen(PORT, () => console.log(`LamphiearFamily site listening on :${PORT}`));
