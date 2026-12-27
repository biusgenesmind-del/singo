/* SINGO app shell: boot, auth state, tab navigation, realtime socket wiring, routing */
import { S, api, $, $$, icon, avatarHtml, esc, toast, applyTheme, parseRoute, setRenderer, renderCurrent, navigate, onAction, openSheet, closeSheets, confirmBox } from './util.js';
import * as Account from './account.js';
import { renderHome, renderActivity } from './feed.js';
import { renderReels } from './reels.js';
import { renderMessages, renderChat } from './chat.js';
import { renderExplore, renderMovies, renderMovie, renderMusic } from './explore.js';
import { renderProfile, renderSettings } from './profile.js';
import { renderCreate } from './create.js';

const TABS = [
  { id: 'home', path: '/home', icon: 'home', label: 'Home' },
  { id: 'reels', path: '/reels', icon: 'reels', label: 'Reels' },
  { id: 'messages', path: '/messages', icon: 'messages', label: 'Messages' },
  { id: 'explore', path: '/explore', icon: 'explore', label: 'Explore' },
  { id: 'profile', path: '/profile', icon: 'profile', label: 'Profile' },
];

let socketWired = false;
Account.setBoot(boot);

export function shellHtml(activeTab) {
  const me = S.me;
  return `
    <header class="topbar glass">
      <button class="brand" data-act="go-home" aria-label="SINGO home">
        <span class="brand-mark" aria-hidden="true"><i></i></span>
        <span class="brand-word">SINGO</span>
      </button>
      <div class="top-actions">
        <button class="icon-btn" data-act="open-search" aria-label="Search">${icon('search', 21)}</button>
        <button class="icon-btn has-badge" data-act="go-activity" aria-label="Activity">
          ${icon('bell', 21)}<span class="nav-badge" id="badge-notifs" ${S.unreadNotifs ? '' : 'hidden'}>${S.unreadNotifs > 99 ? '99+' : S.unreadNotifs}</span>
        </button>
        <button class="avatar-btn" data-act="open-create" aria-label="Create">${icon('plus', 20)}</button>
        <button class="avatar-btn" id="top-avatar" data-act="longpress-profile" data-longpress="open-accounts" aria-label="Accounts">${avatarHtml(me, 30)}</button>
      </div>
    </header>
    <main id="view" class="view" tabindex="-1"></main>
    <nav class="tabbar glass" aria-label="Primary navigation">
      ${TABS.map((t) => `<a class="tab ${activeTab === t.id ? 'active' : ''}" href="#${t.path}" data-tab="${t.id}">
        <span class="tab-ic">${icon(t.icon, 22)}${t.id === 'messages' ? `<span class="nav-badge" id="badge-msgs" ${S.unreadMsgs ? '' : 'hidden'}>${S.unreadMsgs > 99 ? '99+' : S.unreadMsgs}</span>` : ''}</span>
        <span class="tab-label">${t.label}</span></a>`).join('')}
    </nav>`;
}

function tabForPath(path) {
  if (path.startsWith('/home')) return 'home';
  if (path.startsWith('/reels')) return 'reels';
  if (path.startsWith('/messages') || path.startsWith('/chats')) return 'messages';
  if (path.startsWith('/explore') || path.startsWith('/movies') || path.startsWith('/music') || path.startsWith('/search')) return 'explore';
  if (path.startsWith('/profile') || path.startsWith('/u/') || path.startsWith('/settings') || path.startsWith('/activity')) return 'profile';
  return '';
}

function mountShell(activeTab) {
  const app = $('#app');
  if (!app.querySelector('.topbar')) app.innerHTML = shellHtml(activeTab);
  else {
    $$('.tab', app).forEach((t) => t.classList.toggle('active', t.dataset.tab === activeTab));
  }
  const av = $('#top-avatar');
  if (av) av.innerHTML = avatarHtml(S.me, 30);
  return $('#view');
}

function badges() {
  const nb = $('#badge-notifs'); if (nb) { nb.hidden = !S.unreadNotifs; nb.textContent = S.unreadNotifs > 99 ? '99+' : S.unreadNotifs; }
  const mb = $('#badge-msgs'); if (mb) { mb.hidden = !S.unreadMsgs; mb.textContent = S.unreadMsgs > 99 ? '99+' : S.unreadMsgs; }
}
export function setBadges({ notifs, msgs } = {}) {
  if (notifs !== undefined) S.unreadNotifs = notifs;
  if (msgs !== undefined) S.unreadMsgs = msgs;
  badges();
}

async function route() {
  parseRoute();
  const path = S.route.path;
  if (!S.me) { Account.renderAuth($('#app'), boot); return; }
  const tab = tabForPath(path);
  const view = mountShell(tab);
  view.innerHTML = '';
  window.scrollTo(0, 0);
  try {
    if (path === '/home' || path === '/') await renderHome(view);
    else if (path === '/reels') await renderReels(view);
    else if (path === '/messages') await renderMessages(view);
    else if (path.startsWith('/chats/')) await renderChat(view, Number(path.split('/')[2]));
    else if (path === '/explore') await renderExplore(view);
    else if (path === '/movies') await renderMovies(view);
    else if (path.startsWith('/movies/')) await renderMovie(view, decodeURIComponent(path.split('/')[2]));
    else if (path === '/music') await renderMusic(view);
    else if (path === '/activity') await renderActivity(view);
    else if (path === '/create') await renderCreate(view);
    else if (path === '/settings') await renderSettings(view);
    else if (path === '/profile') await renderProfile(view, S.me.username, true);
    else if (path.startsWith('/u/')) await renderProfile(view, decodeURIComponent(path.slice(3)), false);
    else if (path.startsWith('/stories/')) { navigate('/home'); return; }
    else { view.innerHTML = `<div class="empty-state"><div class="empty-orb">${icon('explore', 34)}</div><h3>Nothing here yet</h3><p>This page doesn't exist in SINGO.</p><button class="btn primary" data-act="go-home">Back to Home</button></div>`; }
  } catch (e) {
    console.error(e);
    if (e && e.status === 401) { await logout(true); return; }
    view.innerHTML = `<div class="empty-state"><div class="empty-orb">!</div><h3>Something went wrong</h3><p>${esc(e.message || 'Please try again')}</p><button class="btn primary" data-act="retry-route">Retry</button></div>`;
  }
  badges();
  document.body.classList.toggle('no-tabbar', path.startsWith('/reels') || path.startsWith('/chats/') || path.startsWith('/movies/'));
}

function wireSocket() {
  if (socketWired || !window.io) return;
  socketWired = true;
  const socket = window.io({ auth: { token: S.token }, transports: ['websocket', 'polling'] });
  S.socket = socket;
  socket.on('presence:list', (d) => { S.online = new Set(d.online || []); });
  socket.on('presence', (d) => {
    if (!d) return;
    if (d.online) S.online.add(d.userId); else S.online.delete(d.userId);
    const dot = document.querySelector(`[data-presence="${d.userId}"]`);
    if (dot) dot.classList.toggle('online', !!d.online);
  });
  socket.on('notify', (n) => {
    S.unreadNotifs += 1; badges();
    if (!['message', 'gift'].includes(n.type)) toast(n.text || 'New notification', 'info');
    window.dispatchEvent(new CustomEvent('singo:notify', { detail: n }));
  });
  socket.on('message', (m) => {
    if (!m) return;
    if (!m.mine && S.activeChatId !== m.conversationId) {
      S.unreadMsgs += 1; badges();
    }
    window.dispatchEvent(new CustomEvent('singo:message', { detail: m }));
  });
  socket.on('message:read', (d) => window.dispatchEvent(new CustomEvent('singo:message-read', { detail: d })));
  socket.on('message:update', (d) => window.dispatchEvent(new CustomEvent('singo:message-update', { detail: d })));
  socket.on('typing', (d) => window.dispatchEvent(new CustomEvent('singo:typing', { detail: d })));
  socket.on('gift:receive', (d) => {
    window.dispatchEvent(new CustomEvent('singo:gift', { detail: d }));
    if (d && d.gift) burstGift(d.gift);
  });
  socket.on('follow:update', (d) => window.dispatchEvent(new CustomEvent('singo:follow', { detail: d })));
  socket.on('post:new', (d) => window.dispatchEvent(new CustomEvent('singo:post-new', { detail: d })));
  socket.on('story:new', (d) => window.dispatchEvent(new CustomEvent('singo:story-new', { detail: d })));
  socket.on('connect', () => { socket.emit('presence:get'); });
}

export function burstGift(gift) {
  const layer = document.createElement('div');
  layer.className = 'gift-burst-layer';
  for (let i = 0; i < 14; i++) {
    const s = document.createElement('span');
    s.className = 'gift-burst-item';
    s.textContent = gift.emoji;
    s.style.left = (8 + Math.random() * 84) + '%';
    s.style.animationDelay = (i * 70) + 'ms';
    s.style.fontSize = (26 + Math.random() * 28) + 'px';
    layer.appendChild(s);
  }
  const card = document.createElement('div');
  card.className = 'gift-burst-card glass';
  card.innerHTML = `<span class="gift-emoji-xl">${esc(gift.emoji)}</span><div><b>${esc(gift.name)}</b><small>${esc(gift.rarity || '')} gift</small></div>`;
  layer.appendChild(card);
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 3200);
}

async function refreshMe() {
  const d = await api('/api/me');
  S.me = d.user; S.counts = d.counts;
  return d;
}

async function logout(silent = false) {
  try { await Account.stopPush(); } catch {}
  if (S.socket) { try { S.socket.close(); } catch {} S.socket = null; socketWired = false; }
  S.token = null; S.me = null; S.unreadMsgs = 0; S.unreadNotifs = 0;
  localStorage.removeItem('singo:token');
  document.body.classList.remove('no-tabbar');
  $('#app').innerHTML = '';
  renderCurrent();
}

async function boot() {
  applyTheme();
  setRenderer(route);
  parseRoute();
  const bootEl = $('#boot');
  if (S.token) {
    try {
      const d = await refreshMe();
      Account.rememberAccount(S.token, d.user);
      const un = await Promise.all([
        api('/api/notifications').then((r) => r.unread).catch(() => S.unreadNotifs),
        api('/api/conversations').then((r) => (r.conversations || []).reduce((a, c) => a + (c.unread || 0), 0)).catch(() => S.unreadMsgs),
      ]);
      S.unreadNotifs = un[0]; S.unreadMsgs = un[1];
      wireSocket();
    } catch (e) {
      if (e && e.status === 401) { S.token = null; localStorage.removeItem('singo:token'); }
      else if (e && e.status === 0) {
        const offline = $('#app');
        if (offline && !S.me) {
          offline.innerHTML = `<div class="empty-state"><div class="empty-orb">!</div><h3>You're offline</h3><p>SINGO couldn't reach the server. Check your connection.</p><button class="btn primary" data-act="retry-boot">Retry</button></div>`;
          bootEl?.classList.add('done');
          return;
        }
      }
    }
  }
  document.body.classList.toggle('authed', !!S.me);
  route();
  requestAnimationFrame(() => bootEl?.classList.add('done'));
}

/* ------------------------------ global actions ------------------------------ */
onAction('go-home', () => navigate('/home'));
onAction('retry-route', () => route());
onAction('retry-boot', () => { boot(); });
onAction('open-create', () => navigate('/create'));
onAction('go-activity', () => navigate('/activity'));
onAction('open-search', () => openSearchSheet());
onAction('logout', async () => { if (await confirmBox('Log out of SINGO on this device?', 'Log out', true)) logout(); });
onAction('open-settings', () => navigate('/settings'));
onAction('open-accounts', () => Account.openAccountSwitcher({ onLogout: () => logout() }));

/* long press on profile avatar → account switcher */
let pressTimer = null;
document.addEventListener('pointerdown', (e) => {
  const t = e.target.closest('[data-longpress]');
  if (!t) return;
  pressTimer = setTimeout(() => { pressTimer = null; const fn = t.dataset.longpress; const f = (window.__actions || {})[fn]; if (f) f(); Account.openAccountSwitcher({ onLogout: () => logout() }); }, 420);
});
['pointerup', 'pointercancel', 'pointermove', 'pointerleave', 'scroll'].forEach((ev) => document.addEventListener(ev, () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } }, true));
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-longpress]');
  if (t && window.__longpressFired) { e.preventDefault(); window.__longpressFired = false; }
});

/* ------------------------------ search sheet ------------------------------ */
function openSearchSheet() {
  openSheet({
    title: 'Search SINGO',
    className: 'search-sheet',
    html: `<div class="search-bar glass">${icon('search', 18)}<input id="search-input" type="search" placeholder="Search people, reels, #hashtags" autocomplete="off" enterkeyhint="search"><button class="btn small ghost" id="search-clear" hidden>Clear</button></div>
      <div id="search-results" class="search-results"><div class="hint-list"><span class="chip">#trending</span><span class="chip">#reels</span><span class="chip">#music</span><span class="chip">#comedy</span></div></div>`,
    full: true,
    onMount(sh) {
      const input = $('#search-input', sh.el);
      const out = $('#search-results', sh.el);
      const clear = $('#search-clear', sh.el);
      let timer;
      const run = async () => {
        const term = input.value.trim();
        clear.hidden = !term;
        if (!term) { out.innerHTML = `<div class="hint-list"><span class="chip">#trending</span><span class="chip">#reels</span><span class="chip">#music</span><span class="chip">#comedy</span></div>`; return; }
        out.innerHTML = `<div class="skeletons">${'<div class="sk sk-row"></div>'.repeat(3)}</div>`;
        try {
          const d = await api('/api/search?q=' + encodeURIComponent(term));
          const html = [];
          if (d.users.length) {
            html.push(`<h4 class="sec-title">People</h4><div class="list">${d.users.map((u) => `<button class="list-row" data-act="open-user" data-username="${esc(u.username)}">${avatarHtml(u, 42)}<span class="grow"><b>${esc(u.username)}</b><small>${esc(u.fullName)}</small></span>${icon('back', 18)}</button>`).join('')}</div>`);
          }
          if (d.hashtags.length) html.push(`<h4 class="sec-title">Hashtags</h4><div class="hint-list">${d.hashtags.map((h) => `<span class="chip">${esc(h.tag)} · ${h.count}</span>`).join('')}</div>`);
          if (d.reels.length) html.push(`<h4 class="sec-title">Reels</h4><div class="mini-grid">${d.reels.map(reelTile).join('')}</div>`);
          if (d.posts.length) html.push(`<h4 class="sec-title">Posts</h4><div class="mini-grid">${d.posts.map(postTile).join('')}</div>`);
          out.innerHTML = html.join('') || `<div class="empty-state small"><h3>No results</h3><p>Try another name, keyword or hashtag.</p></div>`;
        } catch (e) { out.innerHTML = `<div class="empty-state small"><h3>Search failed</h3><p>${esc(e.message)}</p></div>`; }
      };
      input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 260); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(timer); run(); } });
      clear.onclick = () => { input.value = ''; run(); input.focus(); };
      sh.el.addEventListener('click', (e) => { if (e.target.closest('[data-act="open-user"], .mini-grid [data-act]')) sh.close(); });
      setTimeout(() => input.focus(), 80);
    },
  });
}

function postTile(p) {
  const m = p.media && p.media[0];
  return `<button class="mini-tile" data-act="open-post" data-id="${p.id}">${p.type === 'reel' ? `<span class="tile-type">${icon('reels', 16)}</span>` : ''}<img src="${esc(p.thumb || (m && (m.thumb || m.url)) || '/icons/icon.svg')}" alt="${esc((p.caption || '').slice(0, 40))}" loading="lazy"></button>`;
}
function reelTile(p) {
  const m = p.media && p.media[0];
  return `<button class="mini-tile reel" data-act="open-reel" data-id="${p.id}"><img src="${esc(p.thumb || (m && (m.thumb || m.url)) || '/icons/icon.svg')}" alt="${esc((p.caption || '').slice(0, 40))}" loading="lazy"><span class="tile-meta">${icon('play', 14)} ${fmtCountShort(p.viewCount)}</span></button>`;
}
function fmtCountShort(n) { n = Number(n) || 0; return n >= 1000 ? (n / 1000).toFixed(1).replace('.0', '') + 'K' : String(n); }

/* register global window actions (used by long-press handler) */
window.__actions = window.__actions || {};
window.__actions['open-accounts'] = () => Account.openAccountSwitcher({ onLogout: () => logout() });

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
boot();
