// "Continue with Google" sign-in, user accounts and sessions.
//
// Anyone with a Google account can sign in (no approval needed). We keep only a
// display name, a hen emoji and Google's account id: no photo, and no email unless it
// is on the family list (see team.js).
// Sessions are a random token in an HttpOnly cookie; only its hash is stored.
//
// .env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, PUBLIC_URL (https://lamphiearfamily.com)
//       ADMIN_EMAILS (comma list: these accounts get the 👑 badge and can moderate chat)
const crypto = require('crypto');

const HENS = ['🐔', '🐓', '🐣', '🐥', '🐤', '🦆', '🦃', '🦚', '🦜', '🪿', '🐧', '🦉'];
const SESSION_DAYS = 30;
const COOKIE = 'lf_session';

module.exports = function auth(app, { load, save, tooMany }) {
  const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
  const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
  const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  const enabled = !!(CLIENT_ID && CLIENT_SECRET && PUBLIC_URL);
  const REDIRECT_URI = PUBLIC_URL + '/auth/google/callback';
  const SECURE = PUBLIC_URL.startsWith('https://');
  if (!enabled) console.log('Google sign-in is off (set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and PUBLIC_URL to turn it on).');

  // users.json: { [googleSub]: { id, name, hen, admin, banned, createdAt, lastSeen } }
  // `id` is a random public id used everywhere else, so Google's id never leaves the server.
  const USERS_FILE = 'users.json';
  const SESSIONS_FILE = 'sessions.json';
  const users = load(USERS_FILE, {});
  const sessions = load(SESSIONS_FILE, {});
  const byId = new Map(Object.values(users).map((u) => [u.id, u]));
  const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
  const saveUsers = () => save(USERS_FILE, users);
  const saveSessions = () => save(SESSIONS_FILE, sessions);

  function pruneSessions() {
    const now = Date.now();
    let changed = false;
    for (const [k, s] of Object.entries(sessions)) if (s.exp < now) { delete sessions[k]; changed = true; }
    if (changed) saveSessions();
  }
  pruneSessions();
  setInterval(pruneSessions, 6 * 3600 * 1000).unref();

  function cookies(req) {
    const out = {};
    for (const part of (req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }
  function setCookie(res, name, value, maxAgeSec) {
    const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (SECURE) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  // ---------- display names ----------
  const RESERVED = /^(admin|administrator|moderator|mod|bl|brian|lamphiear|system|staff|owner)$/i;
  function cleanName(s) {
    return String(s ?? '').normalize('NFKC').replace(/[^\p{L}\p{N} .'_-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 20);
  }
  function nameTaken(name, exceptId) {
    const n = name.toLowerCase();
    return Object.values(users).some((u) => u.id !== exceptId && u.name.toLowerCase() === n);
  }
  function uniqueName(base, exceptId) {
    let name = cleanName(base) || 'Chicken Friend';
    if (name.length < 2 || RESERVED.test(name)) name = 'Chicken Friend';
    if (!nameTaken(name, exceptId)) return name;
    for (let i = 2; ; i++) {
      const n = name.slice(0, 17) + ' ' + i;
      if (!nameTaken(n, exceptId)) return n;
    }
  }

  // ---------- family list (set by team.js) ----------
  let onFamilyList = () => false;
  function forgetFamily(email) {
    for (const u of Object.values(users)) if (u.familyEmail === email) delete u.familyEmail;
    saveUsers();
  }

  // ---------- who is this request? ----------
  app.use((req, res, next) => {
    const tok = cookies(req)[COOKIE];
    if (tok) {
      const s = sessions[hash(tok)];
      const u = s && s.exp > Date.now() && byId.get(s.uid);
      if (u && !u.banned) req.user = u;
    }
    next();
  });

  const publicUser = (id) => {
    const u = byId.get(id);
    return u ? { id: u.id, name: u.name, hen: u.hen, admin: !!u.admin } : null;
  };

  // ---------- Google OAuth (authorization code + PKCE) ----------
  const pending = new Map(); // state -> { verifier, returnTo, exp }
  const b64url = (buf) => buf.toString('base64url');
  const safeReturn = (p) => (typeof p === 'string' && /^\/(?![\/\\])[\w\-./?=&%#]*$/.test(p) ? p : '/chickens/');

  app.get('/auth/google', (req, res) => {
    if (!enabled) return res.status(503).send('Google sign-in is not set up yet.');
    if (tooMany('signin', req.ip, 20, 10 * 60 * 1000)) return res.status(429).send('Too many sign-in attempts. Try again in a few minutes.');
    const now = Date.now();
    for (const [k, v] of pending) if (v.exp < now) pending.delete(k);
    const state = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(32));
    pending.set(state, { verifier, returnTo: safeReturn(req.query.next), exp: now + 10 * 60 * 1000 });
    setCookie(res, 'lf_oauth', state, 600); // ties the callback to this browser
    const q = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q);
  });

  app.get('/auth/google/callback', async (req, res) => {
    const fail = (why) => res.redirect('/chickens/?signin=' + why);
    if (!enabled) return fail('off');
    const state = String(req.query.state || '');
    const p = pending.get(state);
    pending.delete(state);
    setCookie(res, 'lf_oauth', '', 0);
    if (!p || p.exp < Date.now() || cookies(req).lf_oauth !== state) return fail('expired');
    if (req.query.error || !req.query.code) return res.redirect(p.returnTo);
    try {
      // The ID token comes straight from Google over TLS, so (per OpenID Connect) its
      // claims can be trusted without checking the signature; we still check them.
      const r = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(req.query.code),
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
          redirect_uri: REDIRECT_URI,
          grant_type: 'authorization_code',
          code_verifier: p.verifier,
        }),
      });
      const tok = await r.json();
      if (!r.ok || !tok.id_token) throw new Error('token exchange failed: ' + (tok.error || r.status));
      const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString('utf8'));
      if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)) throw new Error('bad issuer');
      if (claims.aud !== CLIENT_ID) throw new Error('bad audience');
      if (!(claims.exp * 1000 > Date.now())) throw new Error('expired token');
      if (!claims.sub) throw new Error('no subject');

      const email = String(claims.email || '').toLowerCase();
      const isAdmin = !!email && claims.email_verified !== false && ADMIN_EMAILS.includes(email);
      let u = users[claims.sub];
      if (!u) {
        // Default name: first name + last initial ("Sarah L."), which the person can change.
        const first = claims.given_name || String(claims.name || '').split(' ')[0];
        const last = claims.family_name ? ' ' + claims.family_name[0] + '.' : '';
        let id;
        do id = crypto.randomBytes(6).toString('hex'); while (byId.has(id));
        u = { id, name: '', hen: HENS[crypto.randomInt(HENS.length)], admin: false, banned: false, createdAt: Date.now() };
        u.name = uniqueName(first + last, id);
        users[claims.sub] = u;
        byId.set(id, u);
      }
      u.admin = isAdmin;
      if (isAdmin && u.name === 'Chicken Friend') u.name = uniqueName('BL', u.id);
      if (email && claims.email_verified === true && onFamilyList(email)) u.familyEmail = email;
      else delete u.familyEmail;
      u.lastSeen = Date.now();
      saveUsers();
      if (u.banned) return fail('banned');

      const token = b64url(crypto.randomBytes(32));
      sessions[hash(token)] = { uid: u.id, exp: Date.now() + SESSION_DAYS * 864e5 };
      saveSessions();
      setCookie(res, COOKIE, token, SESSION_DAYS * 86400);
      res.redirect(p.returnTo);
    } catch (e) {
      console.error('Google sign-in:', e.message);
      fail('failed');
    }
  });

  app.post('/auth/logout', (req, res) => {
    const tok = cookies(req)[COOKIE];
    if (tok && sessions[hash(tok)]) { delete sessions[hash(tok)]; saveSessions(); }
    setCookie(res, COOKIE, '', 0);
    res.json({ ok: true });
  });

  // ---------- my account ----------
  app.get('/api/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ signInEnabled: enabled, hens: HENS, user: req.user ? publicUser(req.user.id) : null });
  });

  app.post('/api/me', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in first.' });
    if (tooMany('rename', req.user.id, 10, 3600 * 1000)) return res.status(429).json({ error: 'Too many changes. Try again later.' });
    const u = req.user;
    if (req.body?.name !== undefined) {
      const name = cleanName(req.body.name);
      if (name.length < 2) return res.status(400).json({ error: 'Names need at least 2 letters or numbers.' });
      if (RESERVED.test(name) && !u.admin) return res.status(400).json({ error: 'That name is reserved. Pick another.' });
      if (nameTaken(name, u.id)) return res.status(409).json({ error: 'Someone already has that name.' });
      u.name = name;
    }
    if (req.body?.hen !== undefined) {
      if (!HENS.includes(req.body.hen)) return res.status(400).json({ error: 'Pick one of the birds.' });
      u.hen = req.body.hen;
    }
    saveUsers();
    res.json({ user: publicUser(u.id) });
  });

  // Delete my account: removes the account, its sessions and (via onDelete hooks) its chat messages.
  const deleteHooks = [];
  app.post('/api/me/delete', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in first.' });
    const u = req.user;
    const sub = Object.keys(users).find((k) => users[k] === u);
    if (u.banned) return res.status(403).json({ error: 'Not allowed.' });
    delete users[sub];
    byId.delete(u.id);
    for (const [k, s] of Object.entries(sessions)) if (s.uid === u.id) delete sessions[k];
    saveUsers();
    saveSessions();
    deleteHooks.forEach((fn) => fn(u.id));
    setCookie(res, COOKIE, '', 0);
    res.json({ ok: true });
  });

  function setBanned(id, banned) {
    const u = byId.get(id);
    if (!u || u.admin) return false;
    u.banned = !!banned;
    saveUsers();
    if (banned) {
      for (const [k, s] of Object.entries(sessions)) if (s.uid === id) delete sessions[k];
      saveSessions();
    }
    return true;
  }

  return { enabled, publicUser, setBanned, forgetFamily, setFamilyCheck: (fn) => (onFamilyList = fn), onDelete: (fn) => deleteHooks.push(fn) };
};
