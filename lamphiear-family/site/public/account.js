// Google sign-in state for any page. Put <span id="acct"></span> where the
// "Sign in" / name pill should go, then use Account.ready (a promise of /api/me).
window.Account = {
  me: null,
  hens: [],
  enabled: false,
  signInUrl: () => '/auth/google?next=' + encodeURIComponent(location.pathname + location.search),
  ready: null,
  listeners: [],
  onChange(fn) { this.listeners.push(fn); },
  async refresh() {
    const d = await (await fetch('/api/me', { cache: 'no-store' })).json();
    this.me = d.user; this.hens = d.hens || []; this.enabled = d.signInEnabled;
    this.render();
    this.listeners.forEach((fn) => fn(this.me));
    return this.me;
  },
  render() {
    const el = document.getElementById('acct');
    if (!el) return;
    if (this.me) el.innerHTML = `<button class="secondary acctBtn" id="acctBtn">${esc(this.me.hen)} ${esc(this.me.name)}${this.me.admin ? ' 👑' : ''}</button>`;
    else if (this.enabled) el.innerHTML = `<a class="btn acctBtn" href="${this.signInUrl()}">Sign in</a>`;
    else el.innerHTML = '';
    const b = document.getElementById('acctBtn');
    if (b) b.onclick = () => this.openProfile();
  },
  openProfile() {
    let dlg = document.getElementById('profileDlg');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'profileDlg';
      document.body.appendChild(dlg);
    }
    const me = this.me;
    dlg.innerHTML = `
      <form method="dialog" id="profileForm">
        <strong>Your chicken profile</strong>
        <label style="margin-top: 12px;">Display name<input name="name" maxlength="20" required value="${esc(me.name)}"></label>
        <div class="muted" style="font-size: 14px;">Your bird</div>
        <div class="henPick">${this.hens.map((h) => `<button type="button" class="secondary${h === me.hen ? ' on' : ''}" data-hen="${h}">${h}</button>`).join('')}</div>
        <p class="error" id="profileErr"></p>
        <div class="row"><button type="button" class="danger" id="signOut">Sign out</button><button value="cancel" class="secondary" formnovalidate>Cancel</button><button value="ok">Save</button></div>
        <p style="font-size: 12px; margin: 12px 0 0; text-align: center;"><a href="/privacy">Privacy</a> · <a href="#" id="deleteMe" style="color: var(--warn);">Delete my account</a></p>
      </form>`;
    let hen = me.hen;
    dlg.querySelector('.henPick').onclick = (e) => {
      const b = e.target.closest('[data-hen]');
      if (!b) return;
      hen = b.dataset.hen;
      dlg.querySelectorAll('.henPick button').forEach((x) => x.classList.toggle('on', x === b));
    };
    dlg.querySelector('#signOut').onclick = async () => {
      await fetch('/auth/logout', { method: 'POST' });
      dlg.close();
      this.refresh();
    };
    dlg.querySelector('#deleteMe').onclick = async (e) => {
      e.preventDefault();
      if (!confirm('Delete your account and your chat messages? Your feeds stay on the ledger as "Former member".')) return;
      await fetch('/api/me/delete', { method: 'POST' });
      dlg.close();
      this.refresh();
    };
    dlg.querySelector('#profileForm').onsubmit = async (e) => {
      if (e.submitter?.value !== 'ok') return;
      e.preventDefault();
      const r = await fetch('/api/me', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: dlg.querySelector('[name=name]').value, hen }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { dlg.querySelector('#profileErr').textContent = d.error || 'Could not save.'; return; }
      dlg.close();
      this.refresh();
    };
    dlg.showModal();
  },
};
Account.ready = Account.refresh().catch(() => null);
// After a failed Google sign-in, say why.
(() => {
  const why = new URLSearchParams(location.search).get('signin');
  const msg = { banned: 'That account is blocked from signing in.', failed: 'Google sign-in failed. Please try again.', expired: 'Sign-in timed out. Please try again.', off: 'Sign-in is not set up yet.' }[why];
  if (msg) setTimeout(() => alert(msg), 50);
})();
