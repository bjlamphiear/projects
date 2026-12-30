// Family Album: shows ONE Immich shared album inside lamphiearfamily.com.
//
// The site talks to Immich on the home network and passes photos through, so guests
// never reach Immich itself. Only assets that are in the shared album can be fetched,
// and only Immich's generated thumbnails/previews are served (they carry no EXIF/GPS).
//
// .env:
//   IMMICH_URL=http://192.168.1.81:2283                                  (Immich on the LAN)
//   IMMICH_SHARE=https://photos.lamphiearfamily.com/s/lamphiearfamilyphotos  (or just the slug)
//   IMMICH_SHARE_PASSWORD=                                               (only if the link has one)
const { Readable } = require('stream');

// One shared album in Immich. `share` is a share link, slug or key.
function createSource({ share, password }) {
  const BASE = (process.env.IMMICH_URL || '').replace(/\/+$/, '');
  const SHARE = (share || '').trim();
  const PASSWORD = password || '';
  const CACHE_MS = 5 * 60 * 1000;

  // Accept a full share URL (/s/<slug> or /share/<key>) or a bare slug/key.
  let shareParam = null;
  if (SHARE) {
    const m = SHARE.match(/\/(s|share)\/([^/?#]+)/);
    if (m) shareParam = m[1] === 's' ? { slug: m[2] } : { key: m[2] };
    else shareParam = SHARE.length > 40 ? { key: SHARE } : { slug: SHARE };
  }
  const configured = !!(BASE && shareParam);

  let cookie = '';
  let cache = null; // { at, data, ids:Set, videos:Set }
  let loading = null;

  function url(path, params = {}) {
    const u = new URL(BASE + path);
    for (const [k, v] of Object.entries({ ...params, ...shareParam })) u.searchParams.set(k, v);
    return u;
  }

  async function login() {
    const r = await fetch(url('/api/shared-links/login'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: PASSWORD }),
    });
    if (!r.ok) throw new Error(`Immich share login failed (HTTP ${r.status})`);
    cookie = (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
  }

  async function immich(path, params, init = {}) {
    const go = () => fetch(url(path, params), { ...init, headers: { ...(init.headers || {}), ...(cookie ? { cookie } : {}) } });
    let r = await go();
    if (r.status === 401 && PASSWORD) {
      await login();
      r = await go();
    }
    return r;
  }

  async function getJson(path, params) {
    const r = await immich(path, params);
    if (!r.ok) throw new Error(`Immich ${path} answered HTTP ${r.status}`);
    return r.json();
  }

  async function loadAlbum() {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache;
    if (loading) return loading;
    loading = (async () => {
      if (PASSWORD && !cookie) await login();
      const link = await getJson('/api/shared-links/me');
      if (!link.album) throw new Error('This Immich share link is not an album link.');
      const albumId = link.album.id;
      const buckets = await getJson('/api/timeline/buckets', { albumId, order: 'desc' });
      const items = [];
      for (const b of buckets) {
        const col = await getJson('/api/timeline/bucket', { albumId, timeBucket: b.timeBucket, order: 'desc' });
        for (let i = 0; i < (col.id || []).length; i++) {
          if (col.isTrashed?.[i]) continue;
          items.push({
            id: col.id[i],
            video: col.isImage ? !col.isImage[i] : false,
            ratio: col.ratio?.[i] || 1,
            duration: col.duration?.[i] || null,
            // date only (no time) is plenty for a family album
            date: String(col.fileCreatedAt?.[i] || '').slice(0, 10),
          });
        }
      }
      items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      cache = {
        at: Date.now(),
        data: { title: link.album.albumName || 'Family Album', description: link.album.description || '', count: items.length, items },
        ids: new Set(items.map((x) => x.id)),
        videos: new Set(items.filter((x) => x.video).map((x) => x.id)),
      };
      return cache;
    })();
    try {
      return await loading;
    } finally {
      loading = null;
    }
  }

  return { configured, loadAlbum, immich };
}

// Serves an album at `prefix`. getSource(req) picks the album; guard decides who may look.
function mountAlbum(app, prefix, { getSource, guard = (req, res, next) => next(), cache }) {
  app.get(prefix, guard, async (req, res) => {
    const src = getSource(req);
    if (!src?.configured) return res.status(503).json({ error: 'This album is not set up yet.' });
    try {
      const c = await src.loadAlbum();
      if (!res.get('Cache-Control')) res.set('Cache-Control', 'no-cache');
      res.json(c.data);
    } catch (e) {
      console.error('album:', e.message);
      res.status(502).json({ error: 'Could not reach the photo library right now.' });
    }
  });

  // Pass a response from Immich straight through, keeping only safe headers.
  async function pipe(res, r, cacheControl) {
    res.status(r.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = r.headers.get(h);
      if (v) res.set(h, v);
    }
    res.set('Cache-Control', cacheControl);
    if (!r.body) return res.end();
    Readable.fromWeb(r.body).on('error', () => res.destroy()).pipe(res);
  }

  // Media URLs end in a file extension (and carry no query string) so that
  // the edge proxy's CrowdSec counts them as static files. Without it, paging
  // through the album looks like a crawler and gets the visitor banned.
  const image = (size) => async (req, res) => {
    const src = getSource(req);
    if (!src?.configured) return res.status(404).end();
    try {
      const c = await src.loadAlbum();
      if (!c.ids.has(req.params.asset)) return res.status(404).end();
      const r = await src.immich(`/api/assets/${req.params.asset}/thumbnail`, { size });
      if (!r.ok) return res.status(r.status === 404 ? 404 : 502).end();
      await pipe(res, r, cache || 'public, max-age=86400');
    } catch (e) {
      console.error('album image:', e.message);
      if (!res.headersSent) res.status(502).end();
    }
  };
  app.get(prefix + '/thumb/:asset.webp', guard, image('thumbnail'));
  app.get(prefix + '/preview/:asset.jpg', guard, image('preview'));

  app.get(prefix + '/video/:asset.mp4', guard, async (req, res) => {
    const src = getSource(req);
    if (!src?.configured) return res.status(404).end();
    try {
      const c = await src.loadAlbum();
      if (!c.videos.has(req.params.asset)) return res.status(404).end();
      const headers = req.get('range') ? { range: req.get('range') } : {};
      const r = await src.immich(`/api/assets/${req.params.asset}/video/playback`, {}, { headers });
      if (!r.ok && r.status !== 206) return res.status(r.status === 404 ? 404 : 502).end();
      await pipe(res, r, cache || 'public, max-age=3600');
    } catch (e) {
      console.error('album video:', e.message);
      if (!res.headersSent) res.status(502).end();
    }
  });
}

module.exports = function album(app) {
  const src = createSource({ share: process.env.IMMICH_SHARE, password: process.env.IMMICH_SHARE_PASSWORD });
  mountAlbum(app, '/api/album', { getSource: () => src });
};
Object.assign(module.exports, { createSource, mountAlbum });
