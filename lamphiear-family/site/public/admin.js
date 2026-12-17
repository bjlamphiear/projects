// Shared helpers. The admin password is kept only for this browser tab.
// A signed-in 👑 account (ADMIN_EMAILS) is admin without the password; "Leave admin" just hides the tools.
window.Admin = {
  get pw() { return sessionStorage.getItem('adminPw') || ''; },
  get viaAccount() { return !!(window.Account && Account.me && Account.me.admin); },
  get on() { return !!this.pw || (this.viaAccount && !sessionStorage.getItem('adminHidden')); },
  async login() {
    if (this.viaAccount) { sessionStorage.removeItem('adminHidden'); return true; }
    const pw = prompt('Admin password');
    if (!pw) return false;
    const r = await fetch('/api/admin/check', { method: 'POST', headers: { 'x-admin-password': pw } });
    if (!r.ok) { alert((await r.json().catch(() => ({}))).error || 'Wrong password'); return false; }
    sessionStorage.setItem('adminPw', pw);
    return true;
  },
  logout() { sessionStorage.removeItem('adminPw'); sessionStorage.setItem('adminHidden', '1'); },
  async post(url, body) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-admin-password': this.pw },
      body: JSON.stringify(body || {}),
    });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) this.logout();
    if (!r.ok) throw new Error(data.error || `Request failed (HTTP ${r.status})`);
    return data;
  },
};
window.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
window.fmtMoney = (n) => '$' + (Number(n) || 0).toFixed(Number(n) % 1 ? 2 : 0);
// Venmo "pay" link with the amount and note filled in. On a phone it opens the Venmo app.
window.venmoUrl = (user, amount, note) =>
  'https://venmo.com/?' + new URLSearchParams({ txn: 'pay', recipients: user, amount: String(amount), note: note || '' });
// A "Buy the Girls Feed" / "Buy BL a Beer" card from config/support.json.
window.renderTip = async (el, kind, icon) => {
  const s = await (await fetch('/api/support')).json().catch(() => ({}));
  const b = s[kind];
  if (!b) { el.hidden = true; return; }
  const link = (amt) => venmoUrl(s.venmo, amt, b.note);
  el.classList.add('tipCard');
  el.innerHTML = `
    <div style="font-size: 20px; font-weight: 800;">${icon || ''} ${esc(b.title)}</div>
    ${b.text ? `<p class="muted" style="margin: 4px 0 0; font-size: 14px;">${esc(b.text)}</p>` : ''}
    <div class="amts">${b.amounts.map((a) => `<a class="btn venmo" href="${esc(link(a))}" target="_blank" rel="noopener">${fmtMoney(a)}</a>`).join('')}</div>
    <form class="amts tipOther"><input type="number" min="1" max="500" step="1" placeholder="Other $" aria-label="Other amount"><button class="venmo">Venmo it</button></form>
    <div class="muted" style="font-size: 12px; text-align: center;">Opens Venmo to pay <strong>@${esc(s.venmo)}</strong></div>`;
  el.querySelector('.tipOther').onsubmit = (e) => {
    e.preventDefault();
    const amt = Math.round(Number(e.target.querySelector('input').value) * 100) / 100;
    if (amt >= 1 && amt <= 500) window.open(link(amt), '_blank', 'noopener');
  };
};
