/* SINGO shared utilities: state, API, icons, sheets, toasts, router helpers */
export const S = {
  token: localStorage.getItem('singo:token') || null,
  me: null, counts: null,
  socket: null,
  route: { path: '/home', query: {} },
  online: new Set(),
  unreadNotifs: 0, unreadMsgs: 0,
  theme: localStorage.getItem('singo:theme') || 'dark',
  lowData: localStorage.getItem('singo:lowData') === '1',
  reduceMotion: localStorage.getItem('singo:reduceMotion') === '1',
  activeChatId: null,
  storiesGroups: [],
};

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export async function api(path, opts = {}) {
  const { method = 'GET', body, auth = true } = opts;
  const headers = {};
  if (auth && S.token) headers.Authorization = 'Bearer ' + S.token;
  let payload;
  if (body instanceof FormData || body instanceof Blob) payload = body;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, { method, headers, body: payload }); }
  catch (e) { throw new ApiError('Network error. Check your connection and try again.', 0); }
  let data = null;
  try { data = await r.json(); } catch {}
  if (!r.ok) throw new ApiError((data && data.error) || ('Request failed (' + r.status + ')'), r.status);
  return data;
}

export function uploadFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    if (S.token) xhr.setRequestHeader('Authorization', 'Bearer ' + S.token);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round(e.loaded / e.total * 100)); };
    xhr.onload = () => {
      let d = null; try { d = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && d) resolve(d);
      else reject(new ApiError((d && d.error) || 'Upload failed', xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('Upload failed — network error', 0));
    xhr.send(fd);
  });
}

const ICONS = {
  home: '<path d="M3 11.3 12 4l9 7.3V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  reels: '<rect x="3.2" y="4" width="17.6" height="16" rx="5"/><path d="M10.2 9.3 15 12l-4.8 2.7z"/>',
  messages: '<path d="M4.5 5h15a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H9.5L4 20.5V6a1 1 0 0 1 .5-1z"/><path d="M8.5 9.5h7M8.5 12.8h4.5"/>',
  explore: '<circle cx="12" cy="12" r="9"/><path d="M15.6 8.4l-2 5.2-5.2 2 2-5.2z"/>',
  profile: '<circle cx="12" cy="8.4" r="3.7"/><path d="M4.7 20c.7-3.6 3.7-5.5 7.3-5.5s6.6 1.9 7.3 5.5"/>',
  heart: '<path d="M12 20.3S4.6 15.7 4.6 10.5A4.4 4.4 0 0 1 12 7.4a4.4 4.4 0 0 1 7.4 3.1c0 5.2-7.4 9.8-7.4 9.8z"/>',
  comment: '<path d="M4.5 5h15a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H9.5L4 20.5V6a1 1 0 0 1 .5-1z"/>',
  share: '<path d="M12 15.5V4M8 7.8 12 4l4 3.8"/><path d="M5.5 12.5V19a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6.5"/>',
  save: '<path d="M6.2 4h11.6v17l-5.8-4-5.8 4z"/>',
  more: '<circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/>',
  back: '<path d="M15 4.5 7.5 12 15 19.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
  send: '<path d="M4 12 20 4l-6.5 16-3.2-6.8z"/>',
  play: '<path d="M7 4.8 19 12 7 19.2z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.5" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.9" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.6 15.6 4.4 4.4"/>',
  bell: '<path d="M6.2 16.5V11a5.8 5.8 0 1 1 11.6 0v5.5l1.8 2H4.4z"/><path d="M10 21h4"/>',
  gift: '<rect x="3.5" y="9" width="17" height="11" rx="2"/><path d="M3.5 13h17M12 9v11M12 9c-2.8 0-4-1.2-4-2.6 0-1.6 3.4-1.9 4 2.6zM12 9c2.8 0 4-1.2 4-2.6 0-1.6-3.4-1.9-4 2.6z"/>',
  film: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M8 4.5v15M16 4.5v15M3.5 9.5h4.5M3.5 14.5h4.5M16 9.5h4.5M16 14.5h4.5"/>',
  music: '<path d="M9 18V5.5l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="m4.5 17 4.8-4.4 3.6 3.2 2.6-2.2 4 3.6"/>',
  video: '<rect x="3" y="6" width="12.5" height="12" rx="3"/><path d="m15.5 10.5 5.5-3v9l-5.5-3z"/>',
  camera: '<path d="M4 8.5h3l1.4-2.2h7.2L17 8.5h3a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.4"/>',
  edit: '<path d="M4 20h4.2L20 8.2 15.8 4 4 15.8z"/><path d="m13.5 6.3 4.2 4.2"/>',
  analytics: '<path d="M4 20V4M4 20h16"/><path d="M8.5 16v-4M12.5 16V8M16.5 16v-6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.5 12h17M12 3c2.5 2.5 3.6 5.6 3.6 9S14.5 18.5 12 21c-2.5-2.5-3.6-5.6-3.6-9S9.5 5.5 12 3z"/>',
  trash: '<path d="M4.5 7h15M9 7V4.8h6V7M6.5 7l1 13h9l1-13"/>',
  pin: '<path d="M9 4h6l-1 6 3.5 3.5H6.5L10 10z"/><path d="M12 13.5V21"/>',
  logout: '<path d="M10 4H5.5v16H10M14 8l4 4-4 4M18 12H9"/>',
  switch: '<path d="M4 8.5h14l-3.5-3.5M20 15.5H6l3.5 3.5"/>',
  users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19c.5-3 2.8-4.6 6-4.6s5.5 1.6 6 4.6"/><path d="M16 5.6a3 3 0 0 1 0 5.8M17.5 14.6c2 .5 3.2 1.9 3.5 4.4"/>',
  eye: '<path d="M2.8 12S6.5 5.8 12 5.8 21.2 12 21.2 12 17.5 18.2 12 18.2 2.8 12 2.8 12z"/><circle cx="12" cy="12" r="2.8"/>',
  block: '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>',
  reply: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 6 6v1"/>',
  spotify: '<circle cx="12" cy="12" r="9"/><path d="M7.2 9.4c3.4-1 6.8-.6 9.6 1M7.8 12.6c2.8-.8 5.5-.4 7.8 1M8.3 15.6c2.2-.6 4.3-.3 6 .8"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.2a4.4 4.4 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/>',
  sticker: '<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5l-4-4.5z"/><path d="M12 3.5V12h8.5"/>',
  bookmark: '<path d="M6.2 4h11.6v17l-5.8-4-5.8 4z"/>',
  download: '<path d="M12 4v11M8 11.5l4 4 4-4M5 19.5h14"/>',
  volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  speed: '<path d="M4.5 17.5a8.5 8.5 0 1 1 15 0"/><path d="m12 13 5-4.5"/>',
};
export function icon(name, size = 22) {
  const p = ICONS[name] || ICONS.home;
  return `<svg class="ic ic-${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}

const AV_COLORS = [['#7c5cff', '#22d3ee'], ['#ff5c8a', '#ffb35c'], ['#22d3ee', '#3b82f6'], ['#ffb35c', '#ff5c8a'], ['#34d399', '#22d3ee'], ['#a78bfa', '#ff5c8a']];
export function avatarHtml(user, size = 40, extraClass = '') {
  const name = (user && (user.fullName || user.username)) || 'S';
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || 'S';
  const colors = AV_COLORS[(user && user.id ? user.id : name.length) % AV_COLORS.length];
  const style = `width:${size}px;height:${size}px;font-size:${Math.max(10, Math.round(size * 0.36))}px;`;
  if (user && user.avatar) return `<img class="av ${extraClass}" src="${esc(user.avatar)}" alt="${esc(name)}" style="${style}" loading="lazy">`;
  return `<span class="av av-gen ${extraClass}" style="${style}background:linear-gradient(140deg,${colors[0]},${colors[1]})" aria-label="${esc(name)}"><b>${esc(initials)}</b></span>`;
}
export function timeAgo(ts) {
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60); if (m < 60) return m + 'm';
  const h = Math.floor(m / 60); if (h < 24) return h + 'h';
  const d = Math.floor(h / 24); if (d < 7) return d + 'd';
  const w = Math.floor(d / 7); if (w < 5) return w + 'w';
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export function fmtCount(n) {
  n = Number(n) || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace('.0', '') + 'M';
  if (n >= 1e4) return (n / 1e3).toFixed(1).replace('.0', '') + 'K';
  return n.toLocaleString();
}
export function fmtDur(sec) {
  sec = Math.max(0, Number(sec) || 0);
  return Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0');
}
export function linkify(text) {
  return esc(text).replace(/(^|\s)(#[\p{L}\p{N}_]+)/gu, '$1<span class="tag">$2</span>')
    .replace(/(^|\s)(@[a-zA-Z0-9._]{3,24})/g, '$1<a class="mention" href="#/u/${'$2'}">$2</a>'.replace('#/u/@', '#/u/'));
}
export function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

/* ---------------- actions registry ---------------- */
export const Actions = {};
export function onAction(name, fn) { Actions[name] = fn; }
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const fn = Actions[t.dataset.act];
  if (fn) { e.preventDefault(); fn(t, e); }
});

/* ---------------- toast ---------------- */
let toastTimer;
export function toast(msg, kind = 'ok') {
  let box = document.getElementById('toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = 'toast toast-' + kind;
  t.textContent = msg;
  box.appendChild(t);
  clearTimeout(toastTimer);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 260); }, kind === 'err' ? 3800 : 2400);
}

/* ---------------- bottom sheet ---------------- */
export function openSheet({ title = '', html = '', className = '', onMount, full = false } = {}) {
  closeSheets();
  const back = document.createElement('div');
  back.className = 'sheet-backdrop';
  back.innerHTML = `<div class="sheet ${className} ${full ? 'sheet-full' : ''}" role="dialog" aria-modal="true">
    <div class="sheet-grab"></div>
    ${title ? `<div class="sheet-head"><h3>${esc(title)}</h3><button class="icon-btn" data-sheet-close aria-label="Close">${icon('close', 20)}</button></div>` : ''}
    <div class="sheet-body">${html}</div>
  </div>`;
  document.body.appendChild(back);
  const close = () => { back.classList.add('closing'); setTimeout(() => back.remove(), 220); };
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-sheet-close]')) close(); });
  requestAnimationFrame(() => back.classList.add('open'));
  const sheet = { el: back, body: $('.sheet-body', back), close };
  if (onMount) onMount(sheet);
  return sheet;
}
export function closeSheets() { document.querySelectorAll('.sheet-backdrop').forEach((b) => b.remove()); }

export function confirmBox(message, okLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    const s = openSheet({
      html: `<p class="sheet-text">${esc(message)}</p><div class="row gap" style="margin-top:16px"><button class="btn ghost grow" data-no>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'} grow" data-yes>${esc(okLabel)}</button></div>`,
      onMount(sh) {
        $('[data-no]', sh.el).onclick = () => { sh.close(); resolve(false); };
        $('[data-yes]', sh.el).onclick = () => { sh.close(); resolve(true); };
      },
    });
    s.el.addEventListener('click', (e) => { if (e.target === s.el) resolve(false); });
  });
}

/* ---------------- router ---------------- */
let renderHandler = () => {};
export function setRenderer(fn) { renderHandler = fn; }
export function renderCurrent() { renderHandler(); }
export function navigate(path) {
  const h = '#' + path;
  if (location.hash === h) renderHandler(); else location.hash = h;
}
export function parseRoute() {
  const raw = (location.hash || '#/home').slice(1) || '/home';
  const [p, qs] = raw.split('?');
  const query = {};
  if (qs) new URLSearchParams(qs).forEach((v, k) => { query[k] = v; });
  S.route = { path: p.startsWith('/') ? p : '/' + p, query };
  return S.route;
}

export function applyTheme() {
  document.documentElement.dataset.theme = S.theme;
  document.documentElement.dataset.reduceMotion = S.reduceMotion ? '1' : '0';
  document.documentElement.dataset.lowData = S.lowData ? '1' : '0';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', S.theme === 'light' ? '#f4f6ff' : '#04050c');
}

export function setAvatarState(user) { if (user && S.me && user.id === S.me.id) S.me.avatar = user.avatar; }

export function storyRing(colors) { return colors; }
