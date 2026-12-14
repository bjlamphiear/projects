// Shared admin helper for the squares pages. The password is kept only for this browser tab.
window.Admin = {
  get pw() { return sessionStorage.getItem('adminPw') || ''; },
  get on() { return !!this.pw; },
  async login() {
    const pw = prompt('Admin password');
    if (!pw) return false;
    const r = await fetch('/api/admin/check', { method: 'POST', headers: { 'x-admin-password': pw } });
    if (!r.ok) { alert((await r.json().catch(() => ({}))).error || 'Wrong password'); return false; }
    sessionStorage.setItem('adminPw', pw);
    return true;
  },
  logout() { sessionStorage.removeItem('adminPw'); },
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
