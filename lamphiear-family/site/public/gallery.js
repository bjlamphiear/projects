// Photo grid + full-screen viewer for an album served by album.js.
// Gallery.show('/api/album', element) resolves to the album, or null if it could not load.
window.Gallery = (() => {
    document.body.insertAdjacentHTML('beforeend', `<div class="viewer" id="viewer" hidden role="dialog" aria-modal="true" aria-label="Photo viewer">
    <div class="bar"><span id="vInfo"></span><button class="close" id="vClose" aria-label="Close">✕</button></div>
    <div class="stage" id="stage"></div>
    <button class="nav prev" id="vPrev" aria-label="Previous">‹</button>
    <button class="nav next" id="vNext" aria-label="Next">›</button>
  </div>`);
    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const monthName = (d) => new Date(d + 'T12:00:00').toLocaleDateString([], { month: 'long', year: 'numeric' });
    const dayName = (d) => new Date(d + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });
    const dur = (s) => (s ? String(s).replace(/^0:0?/, '').replace(/\.\d+$/, '') : '');
    let items = [], current = -1, api = '', box = null;

    async function load(url, el) {
      api = url; box = el;
      el.onclick = (e) => { const b = e.target.closest('.ph'); if (b) show(+b.dataset.i); };
      try {
        const r = await fetch(url);
        const d = await r.json();
        if (r.status === 401 || r.status === 403) {
          const again = r.status === 403;
          el.innerHTML = `<div class="empty"><b>🔒</b>${again ? "This Google account isn't on the family list. If you were just added, sign in again." : 'These photos are just for family.'}<p><a class="btn" href="/auth/google?next=${encodeURIComponent(location.pathname)}">${again ? 'Sign in again' : 'Family sign-in'}</a></p></div>`;
          return null;
        }
        if (!r.ok) throw new Error(d.error);
        items = d.items;
        if (!items.length) { el.innerHTML = '<div class="empty"><b>📷</b>No photos in the album yet.</div>'; return d; }
        // group by month
        const groups = [];
        items.forEach((it, i) => {
          const m = it.date.slice(0, 7);
          if (!groups.length || groups[groups.length - 1].m !== m) groups.push({ m, d: it.date, list: [] });
          groups[groups.length - 1].list.push(i);
        });
        el.innerHTML = groups.map((g) => `
          <h2 class="month">${esc(monthName(g.d))}</h2>
          <div class="grid photos">${g.list.map((i) => `
            <button class="ph" data-i="${i}" aria-label="Open ${items[i].video ? 'video' : 'photo'} from ${esc(dayName(items[i].date))}">
              <img loading="lazy" decoding="async" alt="" src="${api}/thumb/${encodeURIComponent(items[i].id)}.webp" onload="this.classList.add('in')">
              ${items[i].video ? `<span class="play">▶ ${esc(dur(items[i].duration))}</span>` : ''}
            </button>`).join('')}
          </div>`).join('');
        return d;
      } catch (e) {
        el.innerHTML = `<div class="empty"><b>☁️</b>${esc(e.message || 'Could not load the album.')}</div>`;
        return null;
      }
    }

    // ---------- viewer ----------
    function show(i) {
      current = (i + items.length) % items.length;
      const it = items[current];
      const src = encodeURIComponent(it.id);
      $('stage').innerHTML = it.video
        ? `<video src="${api}/video/${src}.mp4" poster="${api}/preview/${src}.jpg" controls autoplay playsinline></video>`
        : `<img src="${api}/preview/${src}.jpg" alt="Photo from ${esc(dayName(it.date))}">`;
      $('vInfo').textContent = `${dayName(it.date)} · ${current + 1} of ${items.length}`;
      $('viewer').hidden = false;
      document.body.style.overflow = 'hidden';
      // warm up the next photo
      const nx = items[(current + 1) % items.length];
      if (nx && !nx.video) new Image().src = `${api}/preview/${encodeURIComponent(nx.id)}.jpg`;
    }
    function close() {
      $('viewer').hidden = true;
      $('stage').innerHTML = '';
      document.body.style.overflow = '';
      box.querySelector(`.ph[data-i="${current}"]`)?.focus();
    }
    $('vPrev').onclick = () => show(current - 1);
    $('vNext').onclick = () => show(current + 1);
    $('vClose').onclick = close;
    $('viewer').addEventListener('click', (e) => { if (e.target.id === 'viewer' || e.target.id === 'stage') close(); });
    addEventListener('keydown', (e) => {
      if ($('viewer').hidden) return;
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowLeft') show(current - 1);
      if (e.key === 'ArrowRight') show(current + 1);
    });
    let sx = null;
    $('viewer').addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
    $('viewer').addEventListener('touchend', (e) => {
      if (sx === null) return;
      const dx = e.changedTouches[0].clientX - sx; sx = null;
      if (Math.abs(dx) > 50) show(current + (dx < 0 ? 1 : -1));
    });
    return { show: load };
})();
