// The family's own pages. Grown-ups' pages (/bl, /lindz) are public and start from
// config/people.json; their albums are family only.
//
// Family-only pages for the kids (/team/): profile, growth, games, live link and an
// Immich album each. The GitHub repo is public, so nothing about them lives in code or
// config: everything is typed in on the page and stored in DATA_DIR/family.json.
//
// Who can look: the 👑 account (ADMIN_EMAILS) and Google accounts whose verified email
// is on the family list. Only the 👑 account can edit; the shared admin password can't.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { createSource, mountAlbum } = require('./album');

const LIVE_HOURS = 4; // "live" switches itself off

module.exports = function team(app, { load, save, auth, readConfig, DATA_DIR }) {
  const FILE = 'family.json';
  const data = load(FILE, { emails: [], kids: [] });
  data.adults ||= {}; // edits made on the grown-ups' pages, by id
  const persist = () => save(FILE, data);
  const PHOTOS = path.join(DATA_DIR, 'people');
  fs.mkdirSync(PHOTOS, { recursive: true });
  auth.setFamilyCheck((email) => data.emails.includes(email));

  const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const list = (v, n, max) => (Array.isArray(v) ? v : []).map((x) => clean(x, max)).filter(Boolean).slice(0, n);
  const pairs = (v, max) => (Array.isArray(v) ? v : []).map((x) => ({ label: clean(x?.label, 60), value: clean(x?.value, max || 60) })).filter((x) => x.label && (max || x.value)).slice(0, 30);
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s));
  const httpsUrl = (s) => { try { const u = new URL(String(s)); return u.protocol === 'https:' ? u.href.slice(0, 500) : ''; } catch { return ''; } };
  const isFamily = (u) => !!u && (u.admin || (!!u.familyEmail && data.emails.includes(u.familyEmail)));
  const kidOf = (req) => data.kids.find((k) => k.id === req.params.kid);

  // Private pages: keep them out of caches and search engines.
  app.use(['/team', '/api/team', '/api/people', '/api/person', '/api/album'], (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    next();
  });
  const family = (req, res, next) => (isFamily(req.user) ? next() : res.status(req.user ? 403 : 401).json({ error: 'This page is for family only.' }));
  const parent = (req, res, next) => (req.user?.admin ? next() : res.status(403).json({ error: 'Only the 👑 account can change this.' }));

  // ---------- grown-ups (config/people.json + edits) ----------
  const venmoOk = (v) => (/^[A-Za-z0-9_-]{5,30}$/.test(v || '') ? v : null);
  const linkOk = (u) => /^(https:\/\/|\/(?!\/))/.test(u || '');
  const links = (l) => (Array.isArray(l) ? l : []).filter((x) => x?.name && linkOk(x.url)).map((x) => ({ name: String(x.name), description: String(x.description || ''), url: x.url, icon: String(x.icon || '🔗') }));
  const people = () => readConfig('people.json', { adults: [] });
  const treats = () => (people().treats || []).map((t) => ({ icon: String(t.icon || ''), name: String(t.name || ''), amount: Number(t.amount) })).filter((t) => t.name && t.amount > 0 && t.amount <= 500).slice(0, 4);
  const adults = () => (people().adults || []).filter((a) => /^[a-z0-9-]{1,30}$/.test(a?.id || '') && a.name).map((a) => ({ ...a, ...(data.adults[a.id] || {}) }));
  const adultById = (id) => adults().find((a) => a.id === id);
  const color = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#e0a030');
  const photoUrl = (kind, p) => (p.photo ? `/api/people/photo/${kind}-${p.id}-${p.photo.v}.${p.photo.ext}` : null);

  // The planes on the homepage. A kid's name and photo show only to signed-in family,
  // unless "Show on the homepage" is ticked on their page.
  app.get('/api/people', (req, res) => {
    const fam = isFamily(req.user);
    const kids = data.kids.map((k) => (fam || k.publicHome
      ? { name: k.name, emoji: k.emoji, color: color(k.color), photo: photoUrl('k', k), url: '/team/' + (fam ? k.id : '') }
      : { name: 'Junior Co-Pilot', emoji: '🧒', color: color(k.color), photo: null, url: '/team/' }));
    const want = Math.min(6, Number(people().juniorPilots) || 0);
    while (kids.length < want) kids.push({ name: 'Junior Co-Pilot', emoji: '🧒', color: kids.length % 2 ? '#8a5cc7' : '#2f9e6e', photo: null, url: '/team/' });
    res.json({ family: fam, people: [...adults().map((a) => ({ name: a.name, emoji: a.emoji || '🧑', color: color(a.color), photo: photoUrl('a', a), url: '/' + a.id })), ...kids] });
  });

  app.get('/api/person/:adult', (req, res) => {
    const a = adultById(req.params.adult);
    if (!a) return res.status(404).json({ error: 'No page by that name.' });
    const b = a.business;
    const fam = isFamily(req.user);
    res.json({
      id: a.id, name: String(a.name), tagline: String(a.tagline || ''), emoji: a.emoji || '🧑', color: color(a.color), photo: photoUrl('a', a),
      links: links(a.links), voron: !!a.voron, blog: !!a.blog, projects: a.projects || [],
      business: b ? { title: String(b.title || ''), motto: String(b.motto || ''), text: String(b.text || ''), facts: (b.facts || []).map(String), links: links(b.links) } : null,
      venmo: venmoOk(a.venmo), treats: treats(), family: fam, signedIn: !!req.user, hasAlbum: !!a.album?.share,
      ...(req.user?.admin ? { admin: true, albumShare: a.album?.share || '', albumHasPassword: !!a.album?.password } : {}),
    });
  });

  function view(k, admin) {
    const { album, watch, photo, ...rest } = k;
    const p = adultById(k.treat);
    return {
      projects: [], projectsTitle: '', treat: '', publicHome: false,
      ...rest,
      photo: photoUrl('k', k),
      parent: p && venmoOk(p.venmo) ? { name: String(p.kidsCall || p.name), venmo: p.venmo } : null,
      hasAlbum: !!album?.share,
      watch: { url: watch?.url || '', live: !!watch?.url && (watch.liveUntil || 0) > Date.now() },
      ...(admin ? { albumShare: album?.share || '', albumHasPassword: !!album?.password } : {}),
    };
  }
  app.get('/api/team', (req, res) => {
    if (!isFamily(req.user)) return res.json({ access: req.user ? 'notlisted' : 'signin', signInEnabled: auth.enabled });
    const admin = !!req.user.admin;
    res.json({ access: 'ok', admin, treats: treats(), kids: data.kids.map((k) => view(k, admin)), ...(admin ? { emails: data.emails, parents: adults().map((a) => ({ id: a.id, name: String(a.kidsCall || a.name) })) } : {}) });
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
    k.projects = pairs(b.projects, 200);
    k.projectsTitle = clean(b.projectsTitle, 50);
    k.treat = adultById(b.treat) ? b.treat : '';
    k.publicHome = b.publicHome === true;
    k.watch = { ...k.watch, url: watchUrl };
    setAlbum(k, 'k-' + k.id, b);
    done(req, res);
  });

  // Used by both kinds of page: a new share link drops the old password.
  function setAlbum(k, key, b) {
    const share = clean(b.albumShare, 300);
    const password = b.albumPassword ? String(b.albumPassword).slice(0, 200) : share === k.album?.share ? k.album?.password || '' : '';
    if (share !== k.album?.share || password !== k.album?.password) sources.delete(key);
    k.album = share ? { share, password } : {};
  }

  // ---------- editing a grown-up's page ----------
  const withAdult = (req, res, next) => (adultById(req.params.adult) ? ((req.adult = data.adults[req.params.adult] ||= {}), next()) : res.status(404).json({ error: 'No page by that name.' }));
  app.post('/api/team/adult/:adult', parent, withAdult, (req, res) => {
    const b = req.body || {};
    const a = req.adult;
    a.tagline = clean(b.tagline, 120);
    a.emoji = clean(b.emoji, 12) || '🧑';
    if (/^#[0-9a-f]{6}$/i.test(b.color || '')) a.color = b.color;
    a.projects = pairs(b.projects, 200);
    setAlbum(a, 'a-' + req.params.adult, b);
    done(req, res);
  });

  // ---------- photos (stored in DATA_DIR/people, never in the repo) ----------
  const raw = express.raw({ type: ['image/webp', 'image/png', 'image/jpeg'], limit: '2mb' });
  // Go by the file's own first bytes, not by what the browser calls it.
  const kindOf = (b) => (!Buffer.isBuffer(b) || b.length < 12 ? null : b.readUInt32BE(0) === 0x89504e47 ? 'png' : b.readUInt16BE(0) === 0xffd8 ? 'jpg' : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : null);
  const photoFile = (key, p) => path.join(PHOTOS, `${key}.${p.ext}`);
  function dropPhoto(p, key) {
    if (p.photo) fs.rmSync(photoFile(key, p.photo), { force: true });
    delete p.photo;
  }
  const savePhoto = (keyOf) => (req, res) => {
    const ext = kindOf(req.body);
    if (!ext) return res.status(400).json({ error: 'That file is not a photo we can use. Try a JPG or PNG.' });
    const [p, key] = keyOf(req);
    dropPhoto(p, key);
    p.photo = { ext, v: crypto.randomBytes(4).toString('hex') };
    fs.writeFileSync(photoFile(key, p.photo), req.body);
    done(req, res);
  };
  app.post('/api/team/adult/:adult/photo', parent, withAdult, raw, savePhoto((req) => [req.adult, 'a-' + req.params.adult]));
  app.post('/api/team/kid/:kid/photo', parent, withKid, raw, savePhoto((req) => [req.kid, 'k-' + req.kid.id]));
  app.get('/api/people/photo/:file', (req, res) => {
    const m = /^([ak])-([a-z0-9-]+)-([0-9a-f]{8})\.(webp|png|jpg)$/.exec(req.params.file);
    const p = m && (m[1] === 'a' ? data.adults[m[2]] : data.kids.find((k) => k.id === m[2]));
    if (!p?.photo || p.photo.v !== m[3] || p.photo.ext !== m[4]) return res.status(404).end();
    if (m[1] === 'k' && !p.publicHome && !isFamily(req.user)) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=3600');
    res.sendFile(photoFile(`${m[1]}-${m[2]}`, p.photo), { cacheControl: false });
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
    sources.delete('k-' + req.kid.id);
    dropPhoto(req.kid, 'k-' + req.kid.id);
    done(req, res);
  });

  // ---------- each person's Immich album, passed through like the Family Album ----------
  const sources = new Map();
  const albumAt = (prefix, find) =>
    mountAlbum(app, prefix, {
      guard: family,
      cache: 'private, max-age=3600',
      getSource(req) {
        const [key, album] = find(req);
        if (!album?.share) return null;
        if (!sources.has(key)) sources.set(key, createSource(album));
        return sources.get(key);
      },
    });
  albumAt('/api/team/kid/:kid/album', (req) => ['k-' + req.params.kid, kidOf(req)?.album]);
  albumAt('/api/team/adult/:adult/album', (req) => ['a-' + req.params.adult, adultById(req.params.adult)?.album]);
  // The whole family's album (IMMICH_SHARE in .env).
  albumAt('/api/album', () => ['family', { share: process.env.IMMICH_SHARE, password: process.env.IMMICH_SHARE_PASSWORD }]);

  app.get('/:adult', (req, res, next) => (adultById(req.params.adult) ? res.sendFile('person.html', { root: __dirname + '/public', cacheControl: false }) : next()));

  // /team/<name> is the same page; it says nothing until the visitor is let in.
  app.get('/team/:kid', (req, res, next) => (/^[a-z0-9-]+$/.test(req.params.kid) ? res.sendFile('index.html', { root: __dirname + '/public/team', cacheControl: false }) : next()));
};
