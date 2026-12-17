// Chicken Chat: anyone can read; only signed-in (Google) users can post or ❤️.
// Messages are plain text (never HTML or links), kept to the last 300.
const crypto = require('crypto');

module.exports = function chat(app, { load, save, tooMany, requireAdmin, auth, coopStats }) {
  const FILE = 'chat.json';
  const data = load(FILE, { messages: [] });
  const persist = () => save(FILE, data);
  const KEEP = 300;
  const SHOW = 120;

  const cleanMsg = (s) =>
    String(s ?? '')
      .normalize('NFKC')
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);

  const isMod = (req) => !!req.user?.admin;
  auth.onDelete((uid) => {
    data.messages = data.messages.filter((m) => m.uid !== uid);
    for (const m of data.messages) m.hearts = m.hearts.filter((h) => h !== uid);
    persist();
  });

  function view(req) {
    const me = req.user?.id;
    const ranks = coopStats.monthRanks(); // { uid: 1|2|3 }
    const people = new Map();
    const person = (uid) => {
      if (!people.has(uid)) {
        const u = auth.publicUser(uid);
        people.set(uid, u ? { name: u.name, hen: u.hen, admin: u.admin, feeds: coopStats.feedsBy(uid), rank: ranks[uid] || 0 } : { name: 'Former member', hen: '🥚', feeds: 0, rank: 0 });
      }
      return people.get(uid);
    };
    return {
      messages: data.messages.slice(-SHOW).map((m) => ({
        id: m.id,
        t: m.t,
        text: m.text,
        by: m.uid,
        ...person(m.uid),
        hearts: m.hearts.length,
        hearted: !!me && m.hearts.includes(me),
        mine: m.uid === me,
      })),
      canModerate: isMod(req),
    };
  }

  // Polled every few seconds at one fixed URL. Express adds an ETag, so an
  // unchanged chat is a tiny 304 response.
  app.get('/api/chat', (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json(view(req));
  });

  app.post('/api/chat', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in to chat.' });
    const uid = req.user.id;
    if (tooMany('chat3s', uid, 1, 3000) || tooMany('chatmin', uid, 12, 60 * 1000)) {
      return res.status(429).json({ error: 'Slow down a little 🐔' });
    }
    const text = cleanMsg(req.body?.text);
    if (!text) return res.status(400).json({ error: 'Type a message first.' });
    const last = [...data.messages].reverse().find((m) => m.uid === uid);
    if (last && last.text === text && Date.now() - last.t < 60 * 1000) return res.status(409).json({ error: 'You just said that!' });
    data.messages.push({ id: crypto.randomBytes(6).toString('hex'), t: Date.now(), uid, text, hearts: [] });
    if (data.messages.length > KEEP) data.messages = data.messages.slice(-KEEP);
    persist();
    res.json(view(req));
  });

  app.post('/api/chat/:id/heart', (req, res) => {
    if (!req.user) return res.status(401).json({ error: 'Sign in to react.' });
    if (tooMany('heart', req.user.id, 30, 60 * 1000)) return res.status(429).json({ error: 'Easy on the hearts!' });
    const m = data.messages.find((x) => x.id === req.params.id);
    if (!m) return res.status(404).json({ error: 'Message is gone.' });
    const i = m.hearts.indexOf(req.user.id);
    if (i >= 0) m.hearts.splice(i, 1);
    else m.hearts.push(req.user.id);
    persist();
    res.json(view(req));
  });

  // Delete: your own message, or any message if you're a moderator (👑 account or admin password).
  const modOrOwner = (req, res, next) => {
    const m = data.messages.find((x) => x.id === req.params.id);
    if (!m) return res.status(404).json({ error: 'Message is gone.' });
    if ((req.user && m.uid === req.user.id) || isMod(req)) return next();
    return requireAdmin(req, res, next);
  };
  app.post('/api/chat/:id/delete', modOrOwner, (req, res) => {
    data.messages = data.messages.filter((x) => x.id !== req.params.id);
    persist();
    res.json(view(req));
  });

  // Ban: stops the account signing in or posting, and removes its messages.
  const modOnly = (req, res, next) => (isMod(req) ? next() : requireAdmin(req, res, next));
  app.post('/api/chat/ban/:uid', modOnly, (req, res) => {
    if (!auth.setBanned(req.params.uid, true)) return res.status(400).json({ error: "Can't ban that account." });
    data.messages = data.messages.filter((x) => x.uid !== req.params.uid);
    persist();
    res.json(view(req));
  });
};
