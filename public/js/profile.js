/* SINGO profile, insights and settings */
import { S, api, uploadFile, $, $$, icon, avatarHtml, esc, timeAgo, fmtCount, fmtDur, onAction, toast, openSheet, closeSheets, confirmBox, navigate, applyTheme } from './util.js';
import { openPostSheet } from './feed.js';
import * as Account from './account.js';

let profState = { tab: 'posts', data: null, analytics: null };

function cell(p) {
  const src = p.thumb || (p.media && p.media[0] && (p.media[0].thumb || p.media[0].url)) || '';
  const isVid = p.type === 'reel' || (p.media && p.media[0] && p.media[0].type === 'video');
  return `<button class="cell" data-act="open-post" data-id="${p.id}">
    ${src ? (isVid ? `<video src="${esc(src)}" muted playsinline preload="metadata"></video>` : `<img src="${esc(src)}" alt="" loading="lazy">`) : `<div class="cell-ph">${icon('home', 24)}</div>`}
    <span class="ov">${icon('heart', 13)} ${fmtCount(p.likeCount || 0)} ${icon('comments', 13)} ${fmtCount(p.commentCount || 0)}</span>
    <span class="kind">${icon(isVid ? 'reels' : 'home', 12)}</span>
  </button>`;
}

export async function renderProfile(view, username, isMe = false) {
  S.activeChatId = null;
  view.innerHTML = `<div class="skel-card skel" style="height:190px"></div><div class="grid-3">${'<div class="cell skel"></div>'.repeat(6)}</div>`;
  let d;
  try {
    d = await api('/api/users/' + encodeURIComponent(username || ''));
  } catch (e) {
    view.innerHTML = `<div class="empty"><b>${esc(username)} not found</b><p>${esc(e.message)}</p><button class="btn" data-act="go-home">Home</button></div>`;
    return;
  }
  profState = { tab: profState.tab || 'posts', data: d, analytics: null };
  if (!isMe && !['posts', 'reels', 'tagged'].includes(profState.tab)) profState.tab = 'posts';
  if (isMe) profState.tab = 'posts';
  const u = d.user;
  const c = d.counts;
  drawProfile(view);
}

function drawProfile(view) {
  const d = profState.data;
  if (!d) return;
  const u = d.user;
  const me = S.me && S.me.username === u.username;
  const st = d.followStatus;
  const followLabel = st === 'accepted' ? 'Following' : st === 'pending' ? 'Requested' : 'Follow';

  const tabs = [['posts', 'Posts'], ['reels', 'Reels'], ['tagged', 'Tagged']];
  if (me) tabs.push(['insights', 'Insights']);

  let body = '';
  if (profState.tab === 'insights' && me) {
    body = `<div id="insights-body"><div class="center pad"><span class="spinner"></span></div></div>`;
  } else {
    const list = profState.tab === 'reels' ? d.posts.filter((p) => p.type === 'reel') : profState.tab === 'tagged' ? d.tagged : d.posts.filter((p) => p.type !== 'reel');
    body = `<div class="grid-3">${list.length ? list.map(cell).join('') : `<div class="empty"><b>Nothing here yet</b><p>${profState.tab === 'tagged' ? 'Tagged posts will appear here.' : 'New posts will appear here.'}</p></div>`}</div>`;
  }

  view.innerHTML = `
    <div class="prof-head">
      <span class="av-wrap">${avatarHtml(u, 92, (st === 'accepted' || me) ? 'av-ring' : '')}</span>
      <div class="stats">
        <div class="stat"><b>${fmtCount(c.posts)}</b><span>posts</span></div>
        <div class="stat"><b>${fmtCount(c.reels)}</b><span>reels</span></div>
        <div class="stat"><b id="p-followers">${fmtCount(c.followers)}</b><span>followers</span></div>
        <div class="stat"><b>${fmtCount(c.following)}</b><span>following</span></div>
      </div>
    </div>
    <div class="prof-bio">
      <div class="nm">${esc(u.fullName || u.username)} ${u.verified ? '<span class="verified">' + icon('verified', 14) + '</span>' : ''}</div>
      <div class="hd">@${esc(u.username)}${u.isPrivate ? ' · Private account' : ''}</div>
      ${u.bio ? `<div class="bio-text">${esc(u.bio)}</div>` : ''}
      ${u.link ? `<a class="bio-link" href="${esc(u.link)}" target="_blank" rel="noopener">${esc(u.link)}</a>` : ''}
    </div>
    <div class="prof-actions">
      ${me
        ? `<button class="btn primary" data-act="edit-profile">Edit profile</button>
           <button class="btn ghost" data-act="share-profile">${icon('share', 16)} Share</button>
           <button class="btn ghost" data-act="open-accounts">${icon('accounts', 16)} Accounts</button>`
        : `<button class="btn ${st === 'accepted' ? 'ghost' : 'primary'}" data-act="toggle-follow" data-id="${u.id}">${followLabel}</button>
           <button class="btn ghost" data-act="message-user" data-id="${u.id}" data-username="${esc(u.username)}">${icon('messages', 16)} Message</button>
           <button class="btn ghost" data-act="block-user" data-id="${u.id}" data-blocked="${d.isBlocked ? '1' : '0'}">${d.isBlocked ? 'Unblock' : icon('more', 16)}</button>`}
    </div>
    ${me ? `<div id="follow-requests"></div>` : ''}
    <div class="prof-tabs">${tabs.map(([id, label]) => `<button class="${profState.tab === id ? 'on' : ''}" data-act="prof-tab" data-tab="${id}">${label}</button>`).join('')}</div>
    ${d.privateLocked
      ? `<div class="empty"><div class="empty-orb">${icon('lock', 30)}</div><b>This account is private</b><p>Follow @${esc(u.username)} to see their posts and reels.</p><button class="btn primary" data-act="toggle-follow" data-id="${u.id}">${followLabel}</button></div>`
      : body}`;

  if (me) loadFollowRequests(view);
  if (profState.tab === 'insights' && me) loadInsights(view);
}

async function loadFollowRequests(view) {
  const box = $('#follow-requests', view);
  if (!box) return;
  try {
    const { requests } = await api('/api/follow-requests');
    if (!requests || !requests.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="sec-title">Follow requests</div><div class="list">${requests.map((r) => `
      <div class="u-row">
        <span class="av-wrap">${avatarHtml(r, 44)}</span>
        <span class="grow"><b>${esc(r.username)}</b><span class="muted tiny">${esc(r.fullName || '')}</span></span>
        <button class="btn primary sm" data-act="follow-req" data-id="${r.id}" data-action="accept">Accept</button>
        <button class="btn ghost sm" data-act="follow-req" data-id="${r.id}" data-action="decline">Decline</button>
      </div>`).join('')}</div>`;
  } catch (e) { /* not critical */ }
}

async function loadInsights(view) {
  const box = $('#insights-body', view);
  if (!box) return;
  try {
    const d = await api('/api/creators/analytics');
    const t = d.totals;
    box.innerHTML = `
      <div class="stat-grid">
        <div class="stat-card"><b>${fmtCount(t.views)}</b><span>Total views</span></div>
        <div class="stat-card"><b>${fmtCount(t.likes)}</b><span>Likes</span></div>
        <div class="stat-card"><b>${fmtCount(t.comments)}</b><span>Comments</span></div>
        <div class="stat-card"><b>${fmtCount(t.shares)}</b><span>Shares</span></div>
        <div class="stat-card"><b>${Math.round((t.avgCompletion || 0) * 100)}%</b><span>Avg completion</span></div>
        <div class="stat-card"><b>${(d.engagementRate * 100).toFixed(1)}%</b><span>Engagement rate</span></div>
      </div>
      <div class="sec-title">Top posts</div>
      <div class="list">${(d.topPosts || []).length ? d.topPosts.map((p) => `
        <button class="u-row" data-act="open-post" data-id="${p.id}">
          ${p.thumb ? `<img class="thumb-sm" src="${esc(p.thumb)}" alt="">` : `<span class="av-wrap">${icon('reels', 18)}</span>`}
          <span class="grow"><b>${esc((p.caption || p.type).slice(0, 60))}</b><span class="muted tiny">${fmtCount(p.viewCount)} views · ${fmtCount(p.likeCount)} likes</span></span>
        </button>`).join('') : `<div class="empty"><b>No posts yet</b><p>Post a reel to see insights.</p></div>`}</div>
      <p class="muted tiny pad-x">Insights update live from real watch, like, comment, share and save events recorded on SINGO.</p>`;
  } catch (e) {
    box.innerHTML = `<div class="empty"><b>Insights unavailable</b><p>${esc(e.message)}</p></div>`;
  }
}

/* ------------------------------ profile actions ------------------------------ */
onAction('prof-tab', (el) => { profState.tab = el.dataset.tab; drawProfile($('#view')); });

onAction('toggle-follow', async (el) => {
  try {
    const r = await api(`/api/users/${Number(el.dataset.id)}/follow`, { method: 'POST' });
    if (profState.data) {
      profState.data.followStatus = r.status || (r.following ? 'accepted' : 'none');
      profState.data.counts.followers = r.followers ?? profState.data.counts.followers;
    }
    drawProfile($('#view'));
    toast(r.following ? (r.status === 'pending' ? 'Follow request sent' : 'Following') : 'Unfollowed');
  } catch (e) { toast(e.message, 'error'); }
});

onAction('follow-req', async (el) => {
  try {
    await api(`/api/follow-requests/${Number(el.dataset.id)}/${el.dataset.action}`, { method: 'POST' });
    toast(el.dataset.action === 'accept' ? 'Request accepted' : 'Request declined');
    loadFollowRequests($('#view'));
  } catch (e) { toast(e.message, 'error'); }
});

onAction('message-user', async (el) => {
  try {
    const r = await api('/api/conversations', { method: 'POST', body: { userId: Number(el.dataset.id) } });
    const cid = (r.conversation && r.conversation.id) || r.id || r.conversationId;
    if (cid) navigate('/chats/' + cid);
    else { navigate('/messages'); toast('Opening messages'); }
  } catch (e) { toast(e.message, 'error'); }
});

onAction('block-user', async (el) => {
  const id = Number(el.dataset.id);
  const blocked = el.dataset.blocked === '1';
  if (!blocked && !(await confirmBox('Block this user?', 'They will not be able to message or find you on SINGO.'))) return;
  try {
    if (blocked) {
      // unblock endpoint not separate: re-post toggles; server supports block POST only. Attempt delete.
      await api(`/api/users/${id}/block`, { method: 'POST', body: { blocked: false } });
      toast('Unblocked');
    } else {
      await api(`/api/users/${id}/block`, { method: 'POST', body: { blocked: true } });
      toast('Blocked');
    }
    navigate('/profile');
  } catch (e) { toast(e.message, 'error'); }
});

onAction('share-profile', async () => {
  const url = location.origin + '/u/' + encodeURIComponent(profState.data.user.username);
  try {
    if (navigator.share) await navigator.share({ title: 'SINGO · @' + profState.data.user.username, url });
    else { await navigator.clipboard.writeText(url); toast('Profile link copied'); }
  } catch (e) { /* dismissed */ }
});

onAction('edit-profile', () => openEditProfile());
function openEditProfile() {
  const u = (profState.data && profState.data.user) || S.me;
  openSheet(`
    <div class="sheet-head"><b>Edit profile</b><button class="icon-btn" data-act="close-sheet">${icon('close', 18)}</button></div>
    <div class="sheet-body">
      <div class="center">
        <span class="av-wrap" id="ep-avatar">${avatarHtml(u, 88)}</span>
        <label class="btn ghost sm">Change photo<input type="file" id="ep-photo" accept="image/*" hidden></label>
      </div>
      <label class="field"><span>Full name</span><input class="input" id="ep-name" value="${esc(u.fullName || '')}" maxlength="60"></label>
      <label class="field"><span>Username</span><input class="input" value="@${esc(u.username)}" disabled></label>
      <label class="field"><span>Bio</span><textarea class="input" id="ep-bio" maxlength="300" rows="3">${esc(u.bio || '')}</textarea></label>
      <label class="field"><span>Link</span><input class="input" id="ep-link" type="url" value="${esc(u.link || '')}" placeholder="https://"></label>
      <div class="set-row"><span class="ic-wrap">${icon('lock', 16)}</span><span class="info"><b>Private account</b><span>Only approved followers can see your posts</span></span><button class="switch ${u.isPrivate ? 'on' : ''}" id="ep-private" role="switch" aria-checked="${u.isPrivate}"><i></i></button></div>
      <button class="btn primary block" data-act="save-profile">Save changes</button>
    </div>`);
  const priv = $('#ep-private');
  if (priv) priv.addEventListener('click', () => { priv.classList.toggle('on'); priv.setAttribute('aria-checked', priv.classList.contains('on')); });
  const photo = $('#ep-photo');
  if (photo) photo.addEventListener('change', async () => {
    const f = photo.files && photo.files[0];
    if (!f) return;
    try {
      toast('Uploading photo…');
      const up = await uploadFile(f, (pct) => {});
      $('#ep-avatar').innerHTML = avatarHtml({ ...u, avatar: up.url }, 88);
      $('#ep-photo').dataset.url = up.url;
      toast('Photo ready — tap Save changes');
    } catch (e) { toast(e.message, 'error'); }
  });
}

onAction('save-profile', async () => {
  const url = $('#ep-photo') && $('#ep-photo').dataset.url;
  const body = {
    fullName: $('#ep-name') && $('#ep-name').value.trim(),
    bio: $('#ep-bio') && $('#ep-bio').value.trim(),
    link: $('#ep-link') && $('#ep-link').value.trim(),
    isPrivate: $('#ep-private') && $('#ep-private').classList.contains('on'),
  };
  if (url) body.avatar = url;
  try {
    const r = await api('/api/me', { method: 'PATCH', body });
    S.me = r.user || { ...S.me, ...body, avatar: body.avatar || S.me.avatar, fullName: body.fullName, isPrivate: body.isPrivate };
    Account.updateAccountMeta(S.me);
    closeSheets();
    toast('Profile updated');
    renderProfile($('#view'), S.me.username, true);
  } catch (e) { toast(e.message, 'error'); }
});

/* ------------------------------ settings ------------------------------ */
export async function renderSettings(view) {
  S.activeChatId = null;
  const me = S.me;
  const accounts = Account.getAccounts();
  view.innerHTML = `
    <div class="sec-title">Account</div>
    <div class="set-list">
      <button class="set-row" data-act="open-accounts">
        <span class="ic-wrap">${icon('accounts', 16)}</span>
        <span class="info"><b>Switch accounts</b><span>${accounts.length} signed-in account${accounts.length === 1 ? '' : 's'} on this device</span></span>
        ${icon('chevron', 16)}
      </button>
      <button class="set-row" data-act="edit-profile">
        <span class="ic-wrap">${icon('profile', 16)}</span>
        <span class="info"><b>Edit profile</b><span>@${esc(me.username)}</span></span>
        ${icon('chevron', 16)}
      </button>
    </div>
    <div class="sec-title">Appearance</div>
    <div class="set-list">
      <div class="set-row">
        <span class="ic-wrap">${icon('sparkle', 16)}</span>
        <span class="info"><b>AMOLED dark mode</b><span>True-black premium theme</span></span>
        <button class="switch ${S.theme === 'dark' ? 'on' : ''}" id="set-theme" role="switch" aria-checked="${S.theme === 'dark'}"><i></i></button>
      </div>
      <div class="set-row">
        <span class="ic-wrap">${icon('reels', 16)}</span>
        <span class="info"><b>Reduce motion</b><span>Fewer animations for smooth performance</span></span>
        <button class="switch ${S.reduceMotion ? 'on' : ''}" id="set-motion" role="switch" aria-checked="${S.reduceMotion}"><i></i></button>
      </div>
      <div class="set-row">
        <span class="ic-wrap">${icon('download', 16)}</span>
        <span class="info"><b>Low data mode</b><span>Load smaller previews for slow networks</span></span>
        <button class="switch ${S.lowData ? 'on' : ''}" id="set-lowdata" role="switch" aria-checked="${S.lowData}"><i></i></button>
      </div>
    </div>
    <div class="sec-title">Notifications</div>
    <div class="set-list">
      <div class="set-row">
        <span class="ic-wrap">${icon('bell', 16)}</span>
        <span class="info"><b>Push notifications</b><span id="push-sub-state">${S.pushSubscribed ? 'Enabled on this device' : 'Get likes, comments, messages and gifts even when closed'}</span></span>
        <button class="btn primary sm" id="push-enable" data-act="enable-push">${S.pushSubscribed ? 'Refresh' : 'Enable'}</button>
      </div>
      <button class="set-row" data-act="test-push">
        <span class="ic-wrap">${icon('send', 16)}</span>
        <span class="info"><b>Send test notification</b><span>Verify delivery to this device</span></span>
        ${icon('chevron', 16)}
      </button>
      <div class="set-row">
        <span class="ic-wrap">${icon('music', 16)}</span>
        <span class="info"><b>Sound & vibration</b><span>Play a chime for new messages</span></span>
        <button class="switch ${localStorage.getItem('singo:sound') === '0' ? '' : 'on'}" id="set-sound" role="switch"><i></i></button>
      </div>
    </div>
    <div class="sec-title">SINGO</div>
    <div class="set-list">
      <button class="set-row" data-act="go-movies"><span class="ic-wrap">${icon('film', 16)}</span><span class="info"><b>Full movies</b><span>Watch free full-length movies</span></span>${icon('chevron', 16)}</button>
      <button class="set-row" data-act="go-music"><span class="ic-wrap">${icon('music', 16)}</span><span class="info"><b>SINGO Music</b><span>Spotify-powered soundtracks for reels</span></span>${icon('chevron', 16)}</button>
      <button class="set-row" data-act="install-app"><span class="ic-wrap">${icon('download', 16)}</span><span class="info"><b>Install SINGO</b><span>Add to your home screen</span></span>${icon('chevron', 16)}</button>
      <div class="set-row"><span class="ic-wrap">${icon('verified', 16)}</span><span class="info"><b>SINGO version</b><span>1.0.0 · real-time social platform</span></span></div>
    </div>
    <div class="pad-x pad-b"><button class="btn danger block" data-act="logout">${icon('logout', 16)} Log out of @${esc(me.username)}</button></div>`;

  const bindSwitch = (id, fn) => { const el = $('#' + id); if (el) el.addEventListener('click', () => { el.classList.toggle('on'); fn(el.classList.contains('on')); }); };
  bindSwitch('set-theme', (on) => { S.theme = on ? 'dark' : 'light'; localStorage.setItem('singo:theme', S.theme); applyTheme(); });
  bindSwitch('set-motion', (on) => { S.reduceMotion = on; localStorage.setItem('singo:reduceMotion', on ? '1' : '0'); document.documentElement.classList.toggle('reduce-motion', on); });
  bindSwitch('set-lowdata', (on) => { S.lowData = on; localStorage.setItem('singo:lowData', on ? '1' : '0'); document.documentElement.classList.toggle('low-data', on); });
  bindSwitch('set-sound', (on) => { localStorage.setItem('singo:sound', on ? '1' : '0'); });
}

onAction('install-app', async () => {
  if (window.__singoInstallPrompt) {
    window.__singoInstallPrompt.prompt();
    try { await window.__singoInstallPrompt.userChoice; } catch (e) { /* ignore */ }
    window.__singoInstallPrompt = null;
  } else {
    toast('Use your browser menu → “Add to Home screen” to install SINGO');
  }
});
