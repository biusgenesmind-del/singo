/* SINGO accounts: auth screens, multi-account storage and instant switching */
import { S, api, $, $$, icon, avatarHtml, esc, toast, openSheet, closeSheets, confirmBox, onAction } from './util.js';

const KEY = 'singo:accounts';
let bootFn = () => {};

export function setBoot(fn) { bootFn = fn; }

function readAccounts() {
  try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter((x) => x && x.token && x.user) : []; }
  catch { return []; }
}
function writeAccounts(list) { localStorage.setItem(KEY, JSON.stringify(list.slice(0, 8))); }

export function rememberAccount(token, user) {
  if (!token || !user) return;
  const list = readAccounts();
  const idx = list.findIndex((a) => a.user.id === user.id);
  const entry = { token, user: { id: user.id, username: user.username, fullName: user.fullName, avatar: user.avatar || null } };
  if (idx >= 0) list[idx] = entry; else list.unshift(entry);
  writeAccounts(list);
}
export function updateAccountMeta(user) {
  if (!user) return;
  const list = readAccounts();
  const idx = list.findIndex((a) => a.user.id === user.id);
  if (idx >= 0) { list[idx].user = { ...list[idx].user, ...user }; writeAccounts(list); }
}
export function getAccounts() { return readAccounts(); }
export function switchAccount(account) {
  if (!account) return;
  S.token = account.token;
  S.me = null;
  localStorage.setItem('singo:token', account.token);
  closeSheets();
  toast('Switched to @' + account.user.username, 'ok');
  bootFn();
}

export async function stopPush() {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) { await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
  } catch {}
}

/* ------------------------------ auth screens ------------------------------ */
export function renderAuth(el, onSuccess) {
  let mode = 'login';
  document.body.classList.remove('no-tabbar');

  const draw = () => {
    el.innerHTML = `
      <div class="auth-screen">
        <div class="auth-orb orb-1"></div><div class="auth-orb orb-2"></div>
        <div class="auth-card glass">
          <div class="auth-brand"><span class="brand-mark big" aria-hidden="true"><i></i></span><span class="brand-word big">SINGO</span></div>
          <p class="auth-tagline">Social, reels, real-time chats, voice notes, gifts &amp; AI video effects.</p>
          <div class="seg auth-seg" role="tablist">
            <button class="seg-btn ${mode === 'login' ? 'active' : ''}" data-mode="login">Log in</button>
            <button class="seg-btn ${mode === 'register' ? 'active' : ''}" data-mode="register">Create account</button>
          </div>
          <form class="auth-form" id="auth-form" novalidate>
            ${mode === 'register' ? `
              <label class="field"><span>Full name</span><input name="fullName" type="text" autocomplete="name" placeholder="e.g. Aisha Khan" required maxlength="60"></label>
              <label class="field"><span>Username</span>
                <span class="input-status"><input name="username" type="text" autocomplete="username" placeholder="yourname" required maxlength="24" pattern="[a-zA-Z0-9._]{3,24}"><small id="uname-status"></small></span>
              </label>
              <label class="field"><span>Email or phone (optional)</span><input name="email" type="text" autocomplete="email" placeholder="you@email.com" maxlength="120"></label>
              <label class="check-row"><input name="ageOk" type="checkbox"><span>I confirm I am 13 years or older</span></label>
            ` : `
              <label class="field"><span>Username</span><input name="username" type="text" autocomplete="username" placeholder="yourname" required maxlength="24"></label>
            `}
            <label class="field"><span>Password</span>
              <span class="input-status"><input name="password" type="password" autocomplete="${mode === 'register' ? 'new-password' : 'current-password'}" placeholder="${mode === 'register' ? 'At least 6 characters' : 'Your password'}" required minlength="6"><button type="button" class="link-btn" id="pw-toggle">Show</button></span>
            </label>
            <div class="auth-error" id="auth-error" role="alert" hidden></div>
            <button class="btn primary xl grow" type="submit" id="auth-submit">${mode === 'login' ? 'Log in to SINGO' : 'Create my account'}</button>
          </form>
          <div class="auth-divider"><span>saved accounts on this device</span></div>
          <div id="auth-saved" class="saved-accounts"></div>
          <p class="auth-legal">By continuing you agree to keep the community guidelines: be kind, no harassment, no stolen content.</p>
        </div>
      </div>`;

    const savedBox = $('#auth-saved', el);
    const list = readAccounts();
    savedBox.innerHTML = list.length
      ? list.map((a) => `<button class="saved-row" data-acc="${a.user.id}">${avatarHtml(a.user, 36)}<span class="grow"><b>@${esc(a.user.username)}</b><small>${esc(a.user.fullName || '')}</small></span>${icon('switch', 18)}</button>`).join('')
      : `<p class="muted small">No saved accounts yet. Log in to add this device.</p>`;
    savedBox.querySelectorAll('[data-acc]').forEach((b) => {
      b.onclick = () => { const acc = readAccounts().find((a) => String(a.user.id) === b.dataset.acc); if (acc) switchAccount(acc); };
    });

    el.querySelectorAll('.seg-btn').forEach((b) => { b.onclick = () => { mode = b.dataset.mode; draw(); }; });
    const form = $('#auth-form', el);
    const err = $('#auth-error', el);
    const submit = $('#auth-submit', el);
    $('#pw-toggle', el).onclick = () => {
      const inp = form.password; const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password'; $('#pw-toggle', el).textContent = show ? 'Hide' : 'Show';
    };
    if (mode === 'register') {
      const uinp = form.username; const st = $('#uname-status', el);
      let unTimer;
      uinp.addEventListener('input', () => {
        uinp.value = uinp.value.toLowerCase().replace(/[^a-z0-9._]/g, '').slice(0, 24);
        clearTimeout(unTimer);
        const v = uinp.value;
        if (v.length < 3) { st.textContent = ''; st.className = ''; return; }
        unTimer = setTimeout(async () => {
          try {
            const r = await api('/api/auth/username?u=' + encodeURIComponent(v), { auth: false });
            st.textContent = r.available ? 'Available' : 'Taken';
            st.className = r.available ? 'ok' : 'bad';
          } catch {}
        }, 320);
      });
    }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.hidden = true;
      const fd = new FormData(form);
      const payload = { username: String(fd.get('username') || '').trim(), password: String(fd.get('password') || '') };
      if (mode === 'register') { payload.fullName = String(fd.get('fullName') || '').trim(); payload.email = String(fd.get('email') || '').trim(); payload.ageOk = fd.get('ageOk') === 'on'; }
      if (mode === 'register' && payload.fullName.length < 2) return showErr('Please enter your full name.');
      if (mode === 'register' && !payload.ageOk) return showErr('Please confirm you are 13 years or older.');
      if (!/^[a-zA-Z0-9._]{3,24}$/.test(payload.username)) return showErr('Username must be 3–24 characters (letters, numbers, dots, underscores).');
      if (payload.password.length < 6) return showErr('Password must be at least 6 characters.');
      submit.disabled = true; submit.textContent = mode === 'login' ? 'Logging in…' : 'Creating account…';
      try {
        const d = await api('/api/auth/' + (mode === 'login' ? 'login' : 'register'), { method: 'POST', body: payload, auth: false });
        S.token = d.token; S.me = d.user;
        localStorage.setItem('singo:token', d.token);
        rememberAccount(d.token, d.user);
        toast(mode === 'login' ? 'Welcome back, ' + d.user.fullName : 'Welcome to SINGO, ' + d.user.fullName, 'ok');
        onSuccess();
      } catch (ex) {
        showErr(ex.message || 'Something went wrong');
        submit.disabled = false; submit.textContent = mode === 'login' ? 'Log in to SINGO' : 'Create my account';
      }
    });
    function showErr(msg) { err.textContent = msg; err.hidden = false; }
  };
  draw();
}

/* ------------------------------ account switcher ------------------------------ */
export function openAccountSwitcher({ onLogout } = {}) {
  const draw = () => {
    const list = readAccounts();
    const cur = S.me && list.find((a) => a.user.id === S.me.id);
    openSheet({
      title: 'Accounts',
      className: 'accounts-sheet',
      html: `
        <div class="accounts-list">
          ${list.map((a) => `<div class="acc-row ${cur && cur.user.id === a.user.id ? 'current' : ''}">
            <button class="acc-main" data-switch="${a.user.id}" ${cur && cur.user.id === a.user.id ? 'disabled' : ''}>
              ${avatarHtml(a.user, 46)}
              <span class="grow"><b>@${esc(a.user.username)}</b><small>${esc(a.user.fullName || '')}${cur && cur.user.id === a.user.id ? ' · active' : ''}</small></span>
              ${cur && cur.user.id === a.user.id ? `<span class="pill-dot">${icon('check', 16)}</span>` : icon('switch', 20)}
            </button>
            ${cur && cur.user.id === a.user.id ? '' : `<button class="icon-btn subtle" data-remove="${a.user.id}" aria-label="Remove account from device">${icon('close', 18)}</button>`}
          </div>`).join('')}
        </div>
        <div class="acc-actions">
          <button class="btn primary grow" data-act-sw="new">${icon('plus', 18)} Create new account</button>
          <button class="btn ghost grow" data-act-sw="add">${icon('users', 18)} Add existing account</button>
        </div>
        <button class="btn danger-soft full" id="acc-logout">${icon('logout', 18)} Log out of @${esc(S.me ? S.me.username : '')}</button>`,
      onMount(sh) {
        sh.el.querySelectorAll('[data-switch]').forEach((b) => {
          b.onclick = () => { const acc = readAccounts().find((a) => String(a.user.id) === b.dataset.switch); if (acc && (!S.me || acc.user.id !== S.me.id)) switchAccount(acc); };
        });
        sh.el.querySelectorAll('[data-remove]').forEach((b) => {
          b.onclick = async () => {
            if (!(await confirmBox('Remove this saved account from this device? You can log in again anytime.', 'Remove', true))) return;
            writeAccounts(readAccounts().filter((a) => String(a.user.id) !== b.dataset.remove));
            draw();
          };
        });
        $('[data-act-sw="new"]', sh.el).onclick = () => openAddAccount('register', draw);
        $('[data-act-sw="add"]', sh.el).onclick = () => openAddAccount('login', draw);
        $('#acc-logout', sh.el).onclick = async () => {
          const me = S.me;
          if (!(await confirmBox('Log out of @' + (me ? me.username : '') + ' on this device?', 'Log out', true))) return;
          if (me) writeAccounts(readAccounts().filter((a) => a.user.id !== me.id));
          sh.close();
          onLogout && onLogout();
        };
      },
    });
  };
  draw();
}

function openAddAccount(mode, onDone) {
  openSheet({
    title: mode === 'register' ? 'Create new account' : 'Add existing account',
    className: 'auth-sheet',
    html: `<form id="add-form" class="auth-form" novalidate>
      ${mode === 'register' ? `
        <label class="field"><span>Full name</span><input name="fullName" type="text" placeholder="Your name" required maxlength="60"></label>
        <label class="field"><span>Username</span><input name="username" type="text" placeholder="username" required maxlength="24"></label>
        <label class="field"><span>Email or phone (optional)</span><input name="email" type="text" placeholder="you@email.com" maxlength="120"></label>` : `
        <label class="field"><span>Username</span><input name="username" type="text" placeholder="username" required maxlength="24"></label>`}
      <label class="field"><span>Password</span><input name="password" type="password" placeholder="${mode === 'register' ? 'At least 6 characters' : 'Password'}" required minlength="6"></label>
      <label class="check-row"><input type="checkbox" name="stayCurrent" ${mode === 'register' ? 'checked' : ''}><span>Switch to this account after ${mode === 'register' ? 'creating' : 'adding'} it</span></label>
      <div class="auth-error" id="add-error" hidden></div>
      <button class="btn primary xl full" type="submit" id="add-submit">${mode === 'register' ? 'Create account' : 'Add account'}</button>
      <p class="muted small center">Every SINGO account has its own profile, followers, messages, notifications, posts, reels and settings.</p>
    </form>`,
    onMount(sh) {
      const form = $('#add-form', sh.el);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(form);
        const err = $('#add-error', sh.el); err.hidden = true;
        const payload = { username: String(fd.get('username') || '').trim().toLowerCase(), password: String(fd.get('password') || '') };
        if (mode === 'register') { payload.fullName = String(fd.get('fullName') || '').trim(); payload.email = String(fd.get('email') || '').trim(); }
        if (mode === 'register' && payload.fullName.length < 2) { err.textContent = 'Enter your full name.'; err.hidden = false; return; }
        if (!/^[a-zA-Z0-9._]{3,24}$/.test(payload.username)) { err.textContent = 'Username must be 3–24 chars.'; err.hidden = false; return; }
        if (payload.password.length < 6) { err.textContent = 'Password must be at least 6 characters.'; err.hidden = false; return; }
        const btn = $('#add-submit', sh.el); btn.disabled = true; btn.textContent = 'Please wait…';
        try {
          const d = await api('/api/auth/' + (mode === 'register' ? 'register' : 'login'), { method: 'POST', body: payload, auth: false });
          rememberAccount(d.token, d.user);
          sh.close();
          if (form.stayCurrent.checked) switchAccount({ token: d.token, user: d.user });
          else { toast('@' + d.user.username + ' saved on this device', 'ok'); onDone && onDone(); }
        } catch (ex) { err.textContent = ex.message || 'Failed'; err.hidden = false; btn.disabled = false; btn.textContent = mode === 'register' ? 'Create account' : 'Add account'; }
      });
    },
  });
}
