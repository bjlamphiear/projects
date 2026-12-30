// Family-only pages for the kids (/team/): profile, growth, games, live link and an
// Immich album each. The GitHub repo is public, so nothing about them lives in code or
// config: everything is typed in on the page and stored in DATA_DIR/family.json.
//
// Who can look: the 👑 account (ADMIN_EMAILS) and Google accounts whose verified email
// is on the family list. Only the 👑 account can edit; the shared admin password can't.
const crypto = require('crypto');
const { createSource, mountAlbum } = require('./album');

const LIVE_HOURS = 4; // "live" switches itself off

module.exports = function team(app, { load, save, auth }) {
  const FILE = 'family.json';
  const data = load(FILE, { emails: [], kids: [] });
  const persist = () => save(FILE, data);
  auth.setFamilyCheck((email) => data.emails.includes(email));

  const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const list = (v, n, max) => (Array.isArray(v) ? v : []).map((x) => clean(x, max)).filter(Boolean).slice(0, n);
  const pairs = (v) => (Array.isArray(v) ? v : []).map((x) => ({ label: clean(x?.label, 40), value: clean(x?.value, 60) })).filter((x) => x.label && x.value).slice(0, 30);
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s));
  const httpsUrl = (s) => { try { const u = new URL(String(s)); return u.protocol === 'https:' ? u.href.slice(0, 500) : ''; } catch { return ''; } };
  const isFamily = (u) => !!u && (u.admin || (!!u.familyEmail && data.emails.includes(u.familyEmail)));
  const kidOf = (req) => data.kids.find((k) => k.id === req.params.kid);

  // Private pages: keep them out of caches and search engines.
  app.use(['/team', '/api/team'], (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    next();
  });
  const family = (req, res, next) => (isFamily(req.user) ? next() : res.status(req.user ? 403 : 401).json({ error: 'This page is for family only.' }));
  const parent = (req, res, next) => (req.user?.admin ? next() : res.status(403).json({ error: 'Only the 👑 account can change this.' }));

  function view(k, admin) {
    const { album, watch, ...rest } = k;
    return {
      ...rest,
      hasAlbum: !!album?.share,
      watch: { url: watch?.url || '', live: !!watch?.url && (watch.liveUntil || 0) > Date.now() },
      ...(admin ? { albumShare: album?.share || '', albumHasPassword: !!album?.password } : {}),
    };
  }
  app.get('/api/team', (req, res) => {
    if (!isFamily(req.user)) return res.json({ access: req.user ? 'notlisted' : 'signin', signInEnabled: auth.enabled });
    const admin = !!req.user.admin;
    res.json({ access: 'ok', admin, kids: data.kids.map((k) => view(k, admin)), ...(admin ? { emails: data.emails } : {}) });
  });
  const done = (req, res) => { persist(); res.json({ ok: true }); };

  // ---------- family list ----------
  app.post('/api/team/family/add', parent, (req, res) => {
    const email = clean(req.body?.email, 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a full email address.' });
    if (data.emails.length >= 200) return res.status(400).json({ error: 'The family list is full.' });
    if (!data.emails.includes(email)) data.emails.push(email);
    done(req, res);
  });
  app.post('/api/team/family/remove', parent, (req, res) => {
    const email = clean(req.body?.email, 254).toLowerCase();
    data.emails = data.emails.filter((e) => e !== email);
    auth.forgetFamily(email);
    done(req, res);
  });

  // ---------- kids ----------
  app.post('/api/team/kids', parent, (req, res) => {
    const name = clean(req.body?.name, 30);
    const id = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!id) return res.status(400).json({ error: 'Enter a name.' });
    if (data.kids.some((k) => k.id === id)) return res.status(409).json({ error: 'There is already a page with that name.' });
    if (data.kids.length >= 12) return res.status(400).json({ error: 'That is a lot of kids. The limit is 12.' });
    data.kids.push({ id, name, tagline: '', emoji: '⭐', color: '#e0a030', birthday: '', sports: [], hobbies: [], facts: [], favorites: [], stats: [], growth: [], games: [], watch: {}, album: {} });
    persist();
    res.json({ ok: true, id });
  });
  const withKid = (req, res, next) => { req.kid = kidOf(req); return req.kid ? next() : res.status(404).json({ error: 'No page by that name.' }); };

  app.post('/api/team/kid/:kid', parent, withKid, (req, res) => {
    const b = req.body || {};
    const k = req.kid;
    const watchUrl = b.watchUrl ? httpsUrl(b.watchUrl) : '';
    if (b.watchUrl && !watchUrl) return res.status(400).json({ error: 'The live link must start with https://' });
    if (b.birthday && !isDate(b.birthday)) return res.status(400).json({ error: 'That birthday is not a date.' });
    k.name = clean(b.name, 30) || k.name;
    k.tagline = clean(b.tagline, 120);
    k.emoji = clean(b.emoji, 12) || '⭐';
    if (/^#[0-9a-f]{6}$/i.test(b.color || '')) k.color = b.color;
    k.birthday = b.birthday || '';
    k.sports = list(b.sports, 8, 30);
    k.hobbies = list(b.hobbies, 20, 60);
    k.facts = list(b.facts, 30, 200);
    k.favorites = pairs(b.favorites);
    k.stats = pairs(b.stats);
    k.watch = { ...k.watch, url: watchUrl };
    const share = clean(b.albumShare, 300);
    const password = b.albumPassword ? String(b.albumPassword).slice(0, 200) : share === k.album?.share ? k.album?.password || '' : '';
    if (share !== k.album?.share || password !== k.album?.password) sources.delete(k.id);
    k.album = share ? { share, password } : {};
    done(req, res);
  });
  app.post('/api/team/kid/:kid/live', parent, withKid, (req, res) => {
    if (req.body?.live && !req.kid.watch?.url) return res.status(400).json({ error: 'Add a live link in Edit page first.' });
    req.kid.watch = { ...req.kid.watch, liveUntil: req.body?.live ? Date.now() + LIVE_HOURS * 3600 * 1000 : 0 };
    done(req, res);
  });
  app.post('/api/team/kid/:kid/growth', parent, withKid, (req, res) => {
    const { date } = req.body || {};
    const num = (v, max) => (Number(v) > 0 && Number(v) <= max ? Math.round(Number(v) * 100) / 100 : null);
    const height = num(req.body?.height, 96);
    const weight = num(req.body?.weight, 500);
    if (!isDate(date)) return res.status(400).json({ error: 'Pick a date.' });
    if (!height && !weight) return res.status(400).json({ error: 'Enter a height in inches, a weight in pounds, or both.' });
    req.kid.growth = [...req.kid.growth.filter((g) => g.date !== date), { date, height, weight }].sort((a, b) => a.date.localeCompare(b.date)).slice(-200);
    done(req, res);
  });
  app.post('/api/team/kid/:kid/growth/delete', parent, withKid, (req, res) => {
    req.kid.growth = req.kid.growth.filter((g) => g.date !== req.body?.date);
    done(req, res);
  });
  app.post('/api/team/kid/:kid/games', parent, withKid, (req, res) => {
    const b = req.body || {};
    if (!isDate(b.date)) return res.status(400).json({ error: 'Pick a date.' });
    const game = {
      id: /^[0-9a-f]{12}$/.test(b.id || '') ? b.id : crypto.randomBytes(6).toString('hex'),
      date: b.date,
      time: /^([01]\d|2[0-3]):[0-5]\d$/.test(b.time || '') ? b.time : '',
      sport: clean(b.sport, 30),
      opponent: clean(b.opponent, 60),
      place: clean(b.place, 120),
      result: clean(b.result, 60),
    };
    req.kid.games = [...req.kid.games.filter((g) => g.id !== game.id), game].sort((a, b2) => (a.date + a.time).localeCompare(b2.date + b2.time)).slice(-300);
    done(req, res);
  });
  app.post('/api/team/kid/:kid/games/delete', parent, withKid, (req, res) => {
    req.kid.games = req.kid.games.filter((g) => g.id !== req.body?.id);
    done(req, res);
  });
  app.post('/api/team/kid/:kid/remove', parent, withKid, (req, res) => {
    data.kids = data.kids.filter((k) => k !== req.kid);
    sources.delete(req.kid.id);
    done(req, res);
  });

  // ---------- each kid's Immich album, passed through like the Family Album ----------
  const sources = new Map();
  mountAlbum(app, '/api/team/kid/:kid/album', {
    guard: family,
    cache: 'private, max-age=3600',
    getSource(req) {
      const k = kidOf(req);
      if (!k?.album?.share) return null;
      if (!sources.has(k.id)) sources.set(k.id, createSource(k.album));
      return sources.get(k.id);
    },
  });

  // /team/<name> is the same page; it says nothing until the visitor is let in.
  app.get('/team/:kid', (req, res, next) => (/^[a-z0-9-]+$/.test(req.params.kid) ? res.sendFile('index.html', { root: __dirname + '/public/team', cacheControl: false }) : next()));
};
