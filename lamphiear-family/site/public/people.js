// Shared by the family's pages: drink buttons, photo upload and edit dialogs. Needs admin.js.
window.People = {
  lines: (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean),
  toPairs: (s) => People.lines(s).map((l) => { const i = l.indexOf(':'); return { label: i < 0 ? l : l.slice(0, i), value: i < 0 ? '' : l.slice(i + 1) }; }),
  fromPairs: (l) => esc((l || []).map((p) => p.label + (p.value ? ': ' + p.value : '')).join('\n')),
  area: (n, l, v, ph) => `<label>${l}<textarea name="${n}" rows="3" placeholder="${esc(ph || '')}">${v}</textarea></label>`,
  face: (p) => (p.photo ? `<img src="${esc(p.photo)}" alt="${esc(p.name)}">` : esc(p.emoji)),
  projects: (l) => `<div class="projs">${l.map((p) => `<div><strong>${esc(p.label)}</strong>${p.value ? `<span class="muted">${esc(p.value)}</span>` : ''}</div>`).join('')}</div>`,
  treats(who, venmo, treats, from) {
    if (!venmo || !treats.length) return '';
    return `<section class="card treatCard"><h2>Buy ${esc(who)} a drink</h2><div class="treats">${treats.map((t) => `<a href="${esc(venmoUrl(venmo, t.amount, `${t.icon} ${t.name} for ${who}${from ? ', from ' + from + "'s page" : ''}`))}" target="_blank" rel="noopener"><span>${esc(t.icon)}</span>${esc(t.name)}<br>${fmtMoney(t.amount)}</a>`).join('')}</div>
      <p class="muted" style="font-size:12px;margin:10px 0 0;text-align:center">Opens Venmo to pay @${esc(venmo)}</p></section>`;
  },
  async post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'That did not save. Try again.');
    return d;
  },
  form(title, fields, onSave, onDelete, after) {
    let d = document.getElementById('peopleDlg');
    if (!d) { d = document.createElement('dialog'); d.id = 'peopleDlg'; document.body.appendChild(d); }
    d.innerHTML = `<form><h2>${esc(title)}</h2>${fields}<p class="error" role="alert"></p><div class="row"><button type="button" class="secondary" data-x>Cancel</button>${onDelete ? '<button type="button" class="danger" data-del>Delete</button>' : ''}<button>Save</button></div></form>`;
    const run = async (fn) => { try { await fn(); d.close(); await after?.(); } catch (e) { d.querySelector('.error').textContent = e.message; } };
    d.querySelector('[data-x]').onclick = () => d.close();
    if (onDelete) d.querySelector('[data-del]').onclick = () => confirm('Delete this for good?') && run(onDelete);
    d.querySelector('form').onsubmit = (e) => { e.preventDefault(); run(() => onSave(new FormData(e.target))); };
    d.showModal();
  },
  albumFields: (p) => `<label>Immich album share link<input name="albumShare" maxlength="300" value="${esc(p.albumShare)}"></label><label>Album link password${p.albumHasPassword ? ' (saved; leave blank to keep)' : ' (if it has one)'}<input name="albumPassword" type="password" autocomplete="new-password"></label>`,
  // Shrinks the photo here first, which also strips its location data. Transparency is kept.
  pickPhoto(url, after) {
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
    inp.onchange = async () => {
      try {
        const img = new Image();
        img.src = URL.createObjectURL(inp.files[0]);
        await img.decode().catch(() => { throw new Error('This browser cannot open that photo. Try a JPG or PNG.'); });
        const side = Math.min(img.naturalWidth, img.naturalHeight), size = Math.min(480, side);
        const c = Object.assign(document.createElement('canvas'), { width: size, height: size });
        // Square crop; tall photos keep the top, where the face usually is.
        c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) * 0.15, side, side, 0, 0, size, size);
        URL.revokeObjectURL(img.src);
        const blob = await new Promise((ok) => c.toBlob(ok, 'image/webp', 0.88));
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The photo did not upload.');
        await after();
      } catch (e) { alert(e.message); }
    };
    inp.click();
  },
};
