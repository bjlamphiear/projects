// Chicken coop: sensor readings, camera snapshot, remote feeder + lights, hen profiles and egg log.
//
// How the ESP32 talks to this:
//   POST /api/coop/reading          sensor JSON (X-Coop-Key)
//   POST /api/coop/snapshot         JPEG from an ESP32-CAM (X-Coop-Key)
//   GET  /api/coop/device/commands  poll every ~2 s for "feed" / "lights" jobs (X-Coop-Key)
//   POST /api/coop/device/ack       {id, ok} once a job has run (X-Coop-Key)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = function coop(app, { express, load, save, requireAdmin, requireCoopKey, safeEqual, DATA_DIR, CONFIG_DIR, auth }) {
  // ---------- config ----------
  const DEFAULTS = {
    name: 'The Coop',
    location: { lat: 39.74, lon: -104.99, timezone: 'America/Denver' },
    cameras: [{ id: 'coop', name: 'Coop', type: 'snapshot' }],
    feeding: { enabled: false, sunriseToSunset: true, cooldownSeconds: 60, perPersonPerDay: 2, flockPerDay: 25, familyCode: '' },
    lights: { enabled: false, seconds: 5, cooldownSeconds: 15 },
  };
  function readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, file), 'utf8'));
    } catch {
      return fallback;
    }
  }
  function config() {
    const c = readJson('coop.json', {});
    return {
      ...DEFAULTS,
      ...c,
      location: { ...DEFAULTS.location, ...c.location },
      feeding: { ...DEFAULTS.feeding, ...c.feeding },
      lights: { ...DEFAULTS.lights, ...c.lights },
    };
  }
  const hens = () => readJson('hens.json', []);

  const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
  const dayKey = (t, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
  const ipHash = (ip) => crypto.createHash('sha256').update('coop:' + ip).digest('hex').slice(0, 16);

  // ---------- sunrise / sunset (NOAA-style approximation, good to about a minute) ----------
  function sunTimes(now, lat, lon) {
    const rad = Math.PI / 180, dayMs = 864e5, J1970 = 2440588, J2000 = 2451545, J0 = 0.0009, e = rad * 23.4397;
    const toDays = (t) => t / dayMs - 0.5 + J1970 - J2000;
    const fromJulian = (j) => (j + 0.5 - J1970) * dayMs;
    const lw = rad * -lon, phi = rad * lat;
    const n = Math.round(toDays(now) - J0 - lw / (2 * Math.PI));
    const approxTransit = (Ht) => J0 + (Ht + lw) / (2 * Math.PI) + n;
    const ds = approxTransit(0);
    const M = rad * (357.5291 + 0.98560028 * ds);
    const L = M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI;
    const dec = Math.asin(Math.sin(e) * Math.sin(L));
    const transit = (a) => J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    const Jnoon = transit(ds);
    const cosW = (Math.sin(-0.833 * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
    if (cosW < -1) return { alwaysUp: true };
    if (cosW > 1) return { alwaysDown: true };
    const Jset = transit(approxTransit(Math.acos(cosW)));
    const Jrise = Jnoon - (Jset - Jnoon);
    return { sunrise: Math.round(fromJulian(Jrise)), sunset: Math.round(fromJulian(Jset)) };
  }
  function daylight(now, loc) {
    const s = sunTimes(now, loc.lat, loc.lon);
    const isDay = s.alwaysUp || (!s.alwaysDown && now >= s.sunrise && now < s.sunset);
    let nextSunrise = null;
    if (!isDay && s.sunrise) nextSunrise = now < s.sunrise ? s.sunrise : sunTimes(now + 864e5, loc.lat, loc.lon).sunrise;
    return { ...s, isDay, nextSunrise };
  }

  // ---------- sensor readings + snapshot ----------
  const COOP_FILE = 'coop.json';
  const COOP_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
  const SNAPSHOT_FILE = path.join(DATA_DIR, 'coop-latest.jpg');
  const coopData = load(COOP_FILE, { readings: [] });

  app.post('/api/coop/reading', requireCoopKey, (req, res) => {
    const reading = { t: Date.now() };
    for (const [k, v] of Object.entries(req.body || {})) {
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(k)) continue;
      if (typeof v === 'number' && Number.isFinite(v)) reading[k] = v;
      else if (typeof v === 'boolean') reading[k] = v;
      else if (typeof v === 'string' && v.length <= 40) reading[k] = v;
    }
    const cutoff = Date.now() - COOP_MAX_AGE_MS;
    coopData.readings = coopData.readings.filter((r) => r.t >= cutoff);
    coopData.readings.push(reading);
    save(COOP_FILE, coopData);
    res.json({ ok: true });
  });

  app.post(
    '/api/coop/snapshot',
    requireCoopKey,
    express.raw({ type: ['image/jpeg', 'application/octet-stream'], limit: '2mb' }),
    (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length < 100 || req.body[0] !== 0xff || req.body[1] !== 0xd8) {
        return res.status(400).json({ error: 'Send a JPEG body' });
      }
      fs.writeFileSync(SNAPSHOT_FILE + '.tmp', req.body);
      fs.renameSync(SNAPSHOT_FILE + '.tmp', SNAPSHOT_FILE);
      res.json({ ok: true });
    }
  );

  app.get('/api/coop', (req, res) => {
    const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 168);
    const since = Date.now() - hours * 3600 * 1000;
    let snapshotAt = null;
    try {
      snapshotAt = fs.statSync(SNAPSHOT_FILE).mtimeMs;
    } catch {}
    res.json({
      latest: coopData.readings[coopData.readings.length - 1] || null,
      history: coopData.readings.filter((r) => r.t >= since),
      snapshotAt,
    });
  });

  app.get('/api/coop/snapshot.jpg', (req, res) => {
    if (!fs.existsSync(SNAPSHOT_FILE)) return res.status(404).end();
    res.set('Cache-Control', 'no-store');
    res.sendFile(SNAPSHOT_FILE);
  });

  // ---------- feeder + lights ----------
  const FEEDS_FILE = 'feeds.json';
  const feeds = load(FEEDS_FILE, { total: 0, log: [], months: {}, allTime: {} });
  let commands = []; // in memory: {id, type, at, status, clientId, ip, name, seconds}
  let lastPoll = 0;
  let lastLights = 0;
  const PENDING_TTL_MS = 45 * 1000; // a job nobody picked up in 45 s is dropped
  const deviceOnline = () => Date.now() - lastPoll < 15 * 1000;

  function sweep() {
    const now = Date.now();
    for (const c of commands) if (c.status === 'pending' && now - c.at > PENDING_TTL_MS) c.status = 'expired';
    commands = commands.filter((c) => now - c.at < 10 * 60 * 1000);
  }

  // uid: the signed-in account, when Google sign-in is on.
  function feedingState(clientId, ip, uid) {
    sweep();
    const cfg = config();
    const f = cfg.feeding;
    const now = Date.now();
    const tz = cfg.location.timezone;
    const today = dayKey(now, tz);
    const sun = daylight(now, cfg.location);
    const hash = ipHash(ip);
    const todays = [
      ...feeds.log.filter((x) => dayKey(x.t, tz) === today),
      ...commands.filter((c) => c.type === 'feed' && c.status === 'pending').map((c) => ({ t: c.at, clientId: c.clientId, uid: c.uid, ip: ipHash(c.ip) })),
    ];
    const flockToday = todays.length;
    const mine = todays.filter((x) => (uid ? x.uid === uid : clientId && x.clientId === clientId)).length;
    // Everyone on one home network shares an IP, so allow several "people" per IP before blocking.
    const fromIp = todays.filter((x) => x.ip === hash).length;
    const lastFeed = Math.max(0, ...todays.map((x) => x.t));
    const nextAt = lastFeed + f.cooldownSeconds * 1000;

    let reason = null;
    let waitUntil = null;
    if (!f.enabled) reason = 'Feeding is turned off right now.';
    else if (auth.enabled && !uid) reason = 'Sign in to feed the ladies.';
    else if (!deviceOnline()) reason = 'The feeder is offline.';
    else if (f.sunriseToSunset && !sun.isDay) {
      reason = 'The ladies are asleep. Feeding opens at sunrise.';
      waitUntil = sun.nextSunrise;
    } else if (flockToday >= f.flockPerDay) reason = 'The flock has had all its treats for today.';
    else if (mine >= f.perPersonPerDay || fromIp >= f.perPersonPerDay * 4) reason = "You've used your feeds for today. Come back tomorrow!";
    else if (now < nextAt) {
      reason = 'The feeder is refilling…';
      waitUntil = nextAt;
    }
    return {
      open: !reason,
      reason,
      waitUntil,
      needsCode: !!f.familyCode,
      needsSignIn: auth.enabled,
      mineToday: mine,
      perPersonPerDay: f.perPersonPerDay,
      flockToday,
      flockPerDay: f.flockPerDay,
      enabled: f.enabled,
    };
  }

  // Ledger keys are "u:<account id>" for signed-in feeders, or a typed name.
  const who = (key) => {
    if (key && key.startsWith('u:')) {
      const u = auth.publicUser(key.slice(2));
      return u ? { name: u.name, hen: u.hen, uid: u.id } : { name: 'Former member', hen: '🥚' };
    }
    return { name: key || '', hen: '' };
  };
  const ledgerKey = (x) => (x.uid ? 'u:' + x.uid : x.name || '');
  const thisMonth = () => dayKey(Date.now(), config().location.timezone).slice(0, 7);
  const coopStats = {
    feedsBy: (uid) => feeds.allTime['u:' + uid] || 0,
    monthRanks() {
      const out = {};
      Object.entries(feeds.months[thisMonth()] || {})
        .filter(([k]) => k.startsWith('u:'))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .forEach(([k], i) => (out[k.slice(2)] = i + 1));
      return out;
    },
  };

  app.get('/api/coop/live', (req, res) => {
    const cfg = config();
    const now = Date.now();
    const tz = cfg.location.timezone;
    const month = dayKey(now, tz).slice(0, 7);
    const today = dayKey(now, tz);
    const top = (obj) =>
      Object.entries(obj || {})
        .map(([key, count]) => ({ ...who(key), count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 10);
    const last = feeds.log[feeds.log.length - 1];
    const lightsWait = lastLights + cfg.lights.cooldownSeconds * 1000;
    res.json({
      name: cfg.name,
      timezone: cfg.location.timezone,
      cameras: cfg.cameras,
      device: { online: deviceOnline(), lastSeen: lastPoll || null },
      sun: daylight(now, cfg.location),
      feeding: feedingState(cleanText(req.query.clientId, 40), req.ip, req.user?.id),
      lights: { enabled: cfg.lights.enabled, open: cfg.lights.enabled && deviceOnline() && now >= lightsWait, waitUntil: now < lightsWait ? lightsWait : null },
      totalFeeds: feeds.total,
      feedsToday: feeds.log.filter((x) => dayKey(x.t, tz) === today).length,
      lastFeeder: last ? who(ledgerKey(last)).name || null : null,
      recentFeeds: feeds.log.slice(-10).reverse().map((x) => ({ t: x.t, ...who(ledgerKey(x)), count: x.uid ? coopStats.feedsBy(x.uid) : 0 })),
      hallOfFeed: { month: top(feeds.months[month]), allTime: top(feeds.allTime) },
    });
  });

  app.post('/api/coop/feed', (req, res) => {
    const cfg = config();
    const clientId = cleanText(req.body?.clientId, 40);
    if (!clientId) return res.status(400).json({ error: 'Missing client id' });
    if (cfg.feeding.familyCode && !safeEqual(cleanText(req.body?.code, 60), cfg.feeding.familyCode)) {
      return res.status(403).json({ error: 'That family code is not right.' });
    }
    if (auth.enabled && !req.user) return res.status(401).json({ error: 'Sign in to feed the ladies.' });
    const state = feedingState(clientId, req.ip, req.user?.id);
    if (!state.open) return res.status(409).json({ error: state.reason });
    const cmd = {
      id: crypto.randomBytes(6).toString('hex'), type: 'feed', at: Date.now(), status: 'pending', clientId, ip: req.ip,
      uid: req.user?.id, name: req.user ? '' : cleanText(req.body?.name, 24),
    };
    commands.push(cmd);
    res.json({ id: cmd.id });
  });

  app.post('/api/coop/lights', (req, res) => {
    const cfg = config();
    if (!cfg.lights.enabled) return res.status(409).json({ error: 'The lights button is turned off.' });
    if (!deviceOnline()) return res.status(409).json({ error: 'The coop controller is offline.' });
    if (Date.now() < lastLights + cfg.lights.cooldownSeconds * 1000) return res.status(409).json({ error: 'Give it a few seconds…' });
    lastLights = Date.now();
    const cmd = { id: crypto.randomBytes(6).toString('hex'), type: 'lights', at: Date.now(), status: 'pending', seconds: cfg.lights.seconds };
    commands.push(cmd);
    res.json({ id: cmd.id });
  });

  app.get('/api/coop/commands/:id', (req, res) => {
    sweep();
    const c = commands.find((x) => x.id === req.params.id);
    res.json({ status: c ? c.status : 'expired' });
  });

  // The ESP32 polls this. A job is counted (and goes on the ledger) once it has been handed to the device.
  app.get('/api/coop/device/commands', requireCoopKey, (req, res) => {
    lastPoll = Date.now();
    sweep();
    const tz = config().location.timezone;
    const out = [];
    for (const c of commands) {
      if (c.status !== 'pending') continue;
      c.status = 'sent';
      out.push(c.type === 'lights' ? { id: c.id, type: 'lights', seconds: c.seconds } : { id: c.id, type: c.type });
      if (c.type === 'feed') {
        const entry = { t: c.at, name: c.name || '', uid: c.uid, clientId: c.clientId, ip: ipHash(c.ip) };
        const key = ledgerKey(entry);
        feeds.total += 1;
        feeds.log.push(entry);
        if (feeds.log.length > 3000) feeds.log = feeds.log.slice(-3000);
        if (key) {
          const month = dayKey(c.at, tz).slice(0, 7);
          feeds.months[month] ||= {};
          feeds.months[month][key] = (feeds.months[month][key] || 0) + 1;
          feeds.allTime[key] = (feeds.allTime[key] || 0) + 1;
        }
        save(FEEDS_FILE, feeds);
      }
    }
    res.json({ commands: out });
  });

  app.post('/api/coop/device/ack', requireCoopKey, (req, res) => {
    const c = commands.find((x) => x.id === req.body?.id);
    if (c) c.status = req.body?.ok === false ? 'failed' : 'done';
    res.json({ ok: true });
  });

  // ---------- hens + eggs ----------
  const EGGS_FILE = 'eggs.json';
  const eggs = load(EGGS_FILE, { log: [] });
  app.use('/hen-photos', express.static(path.join(CONFIG_DIR, 'hens')));

  app.get('/api/coop/hens', (req, res) => {
    const tz = config().location.timezone;
    const today = dayKey(Date.now(), tz);
    const month = today.slice(0, 7);
    const list = hens().map((h) => {
      const mine = eggs.log.filter((e) => e.hen === h.id);
      return {
        ...h,
        eggsMonth: mine.filter((e) => e.day.startsWith(month)).length,
        eggsTotal: mine.length,
        lastEgg: mine.length ? mine[mine.length - 1].day : null,
      };
    });
    res.json({
      hens: list,
      eggsToday: eggs.log.filter((e) => e.day === today).length,
      eggsMonth: eggs.log.filter((e) => e.day.startsWith(month)).length,
      today,
    });
  });

  app.post('/api/coop/eggs', requireAdmin, (req, res) => {
    const known = hens().map((h) => h.id);
    const hen = cleanText(req.body?.hen, 40);
    if (!known.includes(hen) && hen !== 'unknown') return res.status(400).json({ error: 'Unknown hen' });
    const day = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.day || '') ? req.body.day : dayKey(Date.now(), config().location.timezone);
    eggs.log.push({ hen, day, t: Date.now() });
    save(EGGS_FILE, eggs);
    res.json({ ok: true });
  });

  app.post('/api/coop/eggs/undo', requireAdmin, (req, res) => {
    const removed = eggs.log.pop();
    save(EGGS_FILE, eggs);
    res.json({ ok: true, removed: removed || null });
  });

  return coopStats;
};
