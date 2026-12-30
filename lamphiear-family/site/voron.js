// Live Voron: progress and camera from the printer's Pi (Mainsail or Fluidd).
// Visitors never reach the Pi. The site fetches two fixed, read-only addresses at most
// every couple of seconds, and only while someone is watching.
//
// .env: VORON_URL=http://192.168.1.x     the address you open Mainsail/Fluidd at
//       VORON_CAM_PATH                   default /webcam/?action=snapshot
//       VORON_CAM_ALWAYS=1               show the camera when it isn't printing, too
module.exports = function voron(app) {
  const BASE = (process.env.VORON_URL || '').replace(/\/+$/, '');
  const CAM = process.env.VORON_CAM_PATH || '/webcam/?action=snapshot';
  const ALWAYS = process.env.VORON_CAM_ALWAYS === '1';
  const QUERY = '/printer/objects/query?print_stats=state,print_duration&virtual_sdcard=progress&extruder=temperature&heater_bed=temperature';
  const MAX_IMAGE = 4 * 1024 * 1024;

  // Everyone shares one answer, refreshed at most every `ms`.
  function shared(ms, get) {
    let at = 0, last = null, busy = null;
    return () => {
      if (Date.now() - at < ms) return Promise.resolve(last);
      busy ||= get().catch(() => null).then((v) => { last = v; at = Date.now(); busy = null; return v; });
      return busy;
    };
  }
  const status = shared(3000, async () => {
    const r = await fetch(BASE + QUERY, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const s = (await r.json()).result.status;
    const state = String(s.print_stats?.state || 'standby');
    const progress = Math.min(1, Math.max(0, Number(s.virtual_sdcard?.progress) || 0));
    const spent = Number(s.print_stats?.print_duration) || 0;
    const temp = (o) => (Number.isFinite(o?.temperature) ? Math.round(o.temperature) : null);
    return {
      state,
      printing: state === 'printing' || state === 'paused',
      percent: Math.round(progress * 100),
      minutesLeft: state === 'printing' && progress > 0.02 ? Math.round((spent / progress - spent) / 60) : null,
      nozzle: temp(s.extruder),
      bed: temp(s.heater_bed),
    };
  });
  const picture = shared(1500, async () => {
    const r = await fetch(BASE + CAM, { signal: AbortSignal.timeout(5000) });
    if (!r.ok || !/^image\/jpeg/.test(r.headers.get('content-type') || '')) throw new Error('no picture');
    if (Number(r.headers.get('content-length')) > MAX_IMAGE) throw new Error('too big');
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length <= MAX_IMAGE ? buf : null;
  });
  const showCam = (s) => !!s && (s.printing || ALWAYS);

  app.get('/api/voron', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!BASE) return res.json({ configured: false });
    const s = await status();
    res.json(s ? { configured: true, online: true, camera: showCam(s), ...s } : { configured: true, online: false });
  });
  app.get('/api/voron/cam.jpg', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const img = BASE && showCam(await status()) ? await picture() : null;
    if (!img) return res.status(404).end();
    res.type('jpeg').send(img);
  });
};
