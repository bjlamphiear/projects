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

// ---------- simple in-memory rate limits (per client IP) ----------
const hits = new Map();
function tooMany(bucket, ip, max, windowMs) {
  const key = bucket + '|' + ip;
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of hits) if (!list.some((t) => now - t < 3600 * 1000)) hits.delete(k);
}, 10 * 60 * 1000).unref();
function rateLimit(bucket, max, windowMs) {
  return (req, res, next) =>
    tooMany(bucket, req.ip, max, windowMs) ? res.status(429).json({ error: 'Too many tries. Wait a few minutes and try again.' }) : next();
}

function requireAdmin(req, res, next) {
  // A signed-in 👑 account (ADMIN_EMAILS) counts as admin too.
  if (req.user?.admin) return next();
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'ADMIN_PASSWORD is not set on the server' });
  // Wrong passwords are limited to 10 per 15 minutes per IP.
  const failKey = 'adminfail|' + req.ip;
  const fails = (hits.get(failKey) || []).filter((t) => Date.now() - t < 15 * 60 * 1000);
  if (fails.length >= 10) return res.status(429).json({ error: 'Too many wrong passwords. Wait 15 minutes.' });
  if (!safeEqual(req.get('x-admin-password') || '', ADMIN_PASSWORD)) {
    tooMany('adminfail', req.ip, 10, 15 * 60 * 1000);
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
// Exactly one proxy (Caddy) sits in front of the app. Trusting only that hop stops
// visitors from faking their IP with their own X-Forwarded-For header.
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));
app.use(express.json({ limit: '100kb' }));

// One address for everyone: www.<domain> redirects to <domain> (PUBLIC_URL), so the
// sign-in cookie and Google's return address always match.
const PUBLIC_HOST = (() => { try { return new URL(process.env.PUBLIC_URL).host; } catch { return ''; } })();
app.use((req, res, next) => (PUBLIC_HOST && req.headers.host === 'www.' + PUBLIC_HOST ? res.redirect(301, process.env.PUBLIC_URL.replace(/\/+$/, '') + req.originalUrl) : next()));
app.use('/api', (req, res, next) => (req.method === 'GET' ? next() : rateLimit('post', 60, 60 * 1000)(req, res, next)));

// ---------- Google sign-in + accounts (see auth.js) ----------
const auth = require('./auth')(app, { load, save, tooMany });

function readConfig(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), 'utf8'));
  } catch {
    return fallback;
  }
}

// ---------- homepage links ----------
// A tile with a "fallbackUrl" uses it until its main url answers. This keeps the
// Movies button working on Jellyfin until Moonfin's web app is installed.
const linkUp = new Map(); // url -> { ok, at }
async function checkLink(url) {
  const seen = linkUp.get(url);
  if (seen && Date.now() - seen.at < 5 * 60 * 1000) return seen.ok;
  if (seen) {
    // Answer with the last result right away and refresh it in the background.
    seen.at = Date.now();
    probeLink(url, seen);
    return seen.ok;
  }
  return probeLink(url, null);
}
async function probeLink(url, seen) {
  let ok = false;
  let why = '';
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
    r.body?.cancel().catch(() => {});
    ok = r.ok;
    why = 'HTTP ' + r.status;
  } catch (e) {
    why = e.cause?.code || e.message;
  }
  if (!seen || seen.ok !== ok) console.log(`Link check: ${url} is ${ok ? 'up' : `down (${why}), using its fallback`}`);
  linkUp.set(url, { ok, at: Date.now() });
  return ok;
}
app.get('/api/links', async (req, res) => {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'links.json'), 'utf8'));
    await Promise.all((cfg.tiles || []).map(async (t) => {
      if (t.fallbackUrl && /^https?:/.test(t.url || '') && !(await checkLink(t.url))) t.url = t.fallbackUrl;
      delete t.fallbackUrl;
    }));
    res.json(cfg);
  } catch (e) {
    res.status(500).json({ error: 'Could not read config/links.json: ' + e.message });
  }
});

app.post('/api/admin/check', requireAdmin, (req, res) => res.json({ ok: true }));

// ---------- chicken coop (see coop.js) ----------
const coopStats = require('./coop')(app, { express, load, save, requireAdmin, requireCoopKey, safeEqual, DATA_DIR, CONFIG_DIR, auth });

// ---------- Chicken Chat (see chat.js) ----------
require('./chat')(app, { load, save, tooMany, requireAdmin, auth, coopStats });

// ---------- Venmo buttons (config/support.json) ----------
// The site never touches money: buttons open Venmo with the amount and a note filled in.
const cleanVenmo = (v) => (/^[A-Za-z0-9_-]{5,30}$/.test(v || '') ? v : null);
const venmoUser = () => cleanVenmo(readConfig('support.json', {}).venmo);
app.get('/api/support', (req, res) => {
  const c = readConfig('support.json', {});
  const venmo = cleanVenmo(c.venmo);
  const button = (b) =>
    b && b.enabled !== false && venmo
      ? {
          title: String(b.title || ''),
          text: String(b.text || ''),
          note: String(b.note || '').slice(0, 120),
          amounts: (Array.isArray(b.amounts) ? b.amounts : []).map(Number).filter((n) => n > 0 && n <= 500).slice(0, 4),
        }
      : null;
  res.json({ venmo, feed: button(c.feed), beer: button(c.beer) });
});

// ---------- Co-Pilot of the Month (config/spotlight.json + photos in config/spotlight/) ----------
app.use('/spotlight-images', express.static(path.join(CONFIG_DIR, 'spotlight'), { maxAge: '1h' }));
app.get('/api/spotlight', (req, res) => {
  const c = readConfig('spotlight.json', {});
  if (!c.enabled) return res.json({ enabled: false });
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: c.timezone || 'America/Los_Angeles', year: 'numeric', month: '2-digit' }).format(new Date());
  // This month's person, or the most recent one if nobody is set yet. Future months stay hidden.
  const p = (c.people || [])
    .filter((x) => x && x.name && /^\d{4}-\d{2}$/.test(x.month || '') && x.month <= month)
    .sort((a, b) => b.month.localeCompare(a.month))[0];
  if (!p) return res.json({ enabled: false });
  res.json({
    enabled: true,
    afterTile: Number.isInteger(c.afterTile) ? c.afterTile : 4,
    label: String(c.label || 'Co-Pilot of the Month'),
    month: p.month === month ? p.month : null,
    name: String(p.name),
    role: String(p.role || ''),
    bio: String(p.bio || '').slice(0, 600),
    emoji: String(p.emoji || '🧑‍✈️').slice(0, 12),
    photo: /^[\w.-]+$/.test(p.photo || '') ? '/spotlight-images/' + p.photo : null,
    venmo: cleanVenmo(p.venmo),
    treats: (Array.isArray(c.treats) ? c.treats : [])
      .map((t) => ({ icon: String(t.icon || '').slice(0, 8), name: String(t.name || ''), amount: Number(t.amount) }))
      .filter((t) => t.name && t.amount > 0 && t.amount <= 500)
      .slice(0, 4),
  });
});

// ---------- Shop (see shop.js) ----------
require('./shop')(app, { express, load, save, rateLimit, requireAdmin, readConfig, venmoUser, CONFIG_DIR });

// ---------- BL's projects (config/projects.json + images in config/projects/) ----------
app.use('/project-images', express.static(path.join(CONFIG_DIR, 'projects'), { maxAge: '1h' }));
app.get('/api/projects', (req, res) => {
  const c = readConfig('projects.json', { projects: [] });
  const safeUrl = (u) => (/^(https:\/\/|\/(?!\/))/.test(u || '') ? u : null);
  res.json({
    title: String(c.title || 'Projects'),
    intro: String(c.intro || ''),
    projects: (c.projects || []).map((p) => ({
      title: String(p.title || ''),
      category: String(p.category || ''),
      status: ['idea', 'building', 'done', 'paused'].includes(p.status) ? p.status : 'building',
      date: /^\d{4}-\d{2}(-\d{2})?$/.test(p.date || '') ? p.date : null,
      excerpt: String(p.excerpt || ''),
      icon: String(p.icon || '🛠️').slice(0, 8),
      color: /^#[0-9a-f]{3,8}$/i.test(p.color || '') ? p.color : '#4fd1e8',
      image: /^[\w.-]+$/.test(p.image || '') ? '/project-images/' + p.image : null,
      url: safeUrl(p.url),
      tags: (p.tags || []).map(String).slice(0, 5),
      featured: !!p.featured,
    })),
  });
});

// ---------- homepage promo (config/promo.json + files in config/promo/) ----------
app.use('/promo-media', express.static(path.join(CONFIG_DIR, 'promo'), { maxAge: '1h' }));
app.get('/api/promo', (req, res) => {
  let p;
  try {
    p = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'promo.json'), 'utf8'));
  } catch {
    return res.json({ enabled: false });
  }
  if (!p.enabled) return res.json({ enabled: false });
  const safeUrl = (u) => (/^https:\/\//.test(u || '') ? u : null);
  res.json({
    enabled: true,
    afterTile: Number.isInteger(p.afterTile) ? p.afterTile : 2,
    label: String(p.label || ''),
    title: String(p.title || ''),
    text: String(p.text || ''),
    color: /^#[0-9a-f]{3,8}$/i.test(p.color || '') ? p.color : '#4fd1e8',
    button: p.button && safeUrl(p.button.url) ? { text: String(p.button.text || 'Learn more'), url: p.button.url } : null,
    media: (p.media || [])
      .filter((m) => m && /^[\w.-]+$/.test(m.file || '') && ['image', 'video'].includes(m.type))
      .map((m) => ({
        type: m.type,
        src: '/promo-media/' + m.file,
        poster: /^[\w.-]+$/.test(m.poster || '') ? '/promo-media/' + m.poster : null,
        alt: String(m.alt || ''),
      })),
  });
});

// ---------- the family's pages and albums (see team.js, album.js) ----------
require('./team')(app, { load, save, auth, readConfig, DATA_DIR });

// ---------- live Voron (see voron.js) ----------
require('./voron')(app);

// ---------- fantasy football (config/fantasy.json) ----------
app.get('/api/fantasy', (req, res) => {
  const c = readConfig('fantasy.json', {});
  const p = c.payment || {};
  const min = Math.max(1, Number(p.min) || 1);
  const max = Math.min(1000, Number(p.max) || 500);
  res.json({
    title: String(c.title || 'Fantasy Football'),
    season: String(c.season || ''),
    intro: String(c.intro || ''),
    leagueUrl: /^https:\/\/([a-z0-9-]+\.)*yahoo\.com\//.test(c.leagueUrl || '') ? c.leagueUrl : null,
    commissioner: { name: String(c.commissioner?.name || 'the commissioner'), venmo: cleanVenmo(c.commissioner?.venmo) },
    payment: { text: String(p.text || ''), min, max, amounts: (p.amounts || []).map(Number).filter((n) => n >= min && n <= max).slice(0, 5) },
  });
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

app.post('/api/squares/games/:id/claim', rateLimit('claim', 20, 60 * 1000), (req, res) => {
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
    case 'paid': {
      const i = Number(b.index);
      if (!Number.isInteger(i) || i < 0 || i > 99 || !game.squares[i]) return res.status(400).json({ error: 'Bad square' });
      game.squares[i].paid = !!b.paid;
      break;
    }
    case 'paidAll': {
      const name = cleanText(b.name, 24).toLowerCase();
      for (const sq of game.squares) if (sq && sq.name.toLowerCase() === name) sq.paid = !!b.paid;
      break;
    }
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

// Any unexpected error comes back as JSON, so the page can show what went wrong.
app.use((err, req, res, next) => {
  console.error(err);
  const hint = err.code === 'EACCES' ? ` (can't write to ${DATA_DIR}; check its owner)` : '';
  res.status(err.status || 500).json({ error: `Server error: ${err.code || err.message}${hint}` });
});

// Fail loudly at startup if the data folder isn't writable.
try {
  fs.accessSync(DATA_DIR, fs.constants.W_OK);
} catch {
  console.error(`WARNING: ${DATA_DIR} is not writable. Saving boards, eggs and coop data will fail.`);
}

app.listen(PORT, () => console.log(`LamphiearFamily site listening on :${PORT}`));
