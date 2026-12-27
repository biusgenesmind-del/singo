/* SINGO feed: stories bar + story viewer, post cards with AI effects, comments, activity */
import { S, api, $, $$, icon, avatarHtml, esc, timeAgo, fmtCount, fmtDur, linkify, debounce, onAction, toast, openSheet, closeSheets, confirmBox, navigate } from './util.js';
import { bindVideoFx, createFxLayer, fxSummary } from './effects.js';

export const POSTS = new Map();
const wired = new WeakSet();
let feedState = { offset: 0, exclude: [], hasMore: true, loading: false, seenOrder: new Map() };

/* --------------------------- media with AI overlay --------------------------- */
export function mediaHtml(p) {
  const media = p.media && p.media.length ? p.media : [];
  if (!media.length) return '<div class="post-media ph-empty"></div>';
  const useFx = p.ai && p.aiEnabled !== false && p.ai.timeline && p.ai.timeline.length;
  if (media[0].mime && media[0].mime.startsWith('video')) {
    return `<div class="post-media pm-video" data-post-media>
      <video class="pm-video-el" data-video="${p.id}" playsinline muted loop preload="metadata"
        poster="${esc(p.thumb || '')}" src="${esc(media[0].url)}"></video>
      ${useFx ? '<div class="fx-host" data-fx-host></div>' : ''}
      <button class="pm-sound icon-btn" data-act="toggle-sound" data-post="${p.id}" aria-label="Toggle sound">${icon('volume', 18)}</button>
      ${useFx ? `<span class="ai-chip">AI ✨ ${esc(fxSummary(p.ai))}</span>` : ''}
      ${p.music ? `<span class="music-pill">${icon('music', 14)} ${esc(p.music.title || 'Original audio')}${p.music.artist ? ' · ' + esc(p.music.artist) : ''}</span>` : ''}
    </div>`;
  }
  return `<div class="post-media" data-post-media>
    <img class="pm-img" src="${esc(media[0].url)}" alt="${esc(p.caption || 'SINGO post')}" loading="lazy" decoding="async">
    ${media.length > 1 ? media.map((m, i) => i > 0 ? `<img class="pm-img pm-extra hidden" data-extra="${i}" src="${esc(m.url)}" alt="">` : '').join('') + `<span class="carousel-dot">${icon('images', 14)} ${media.length}</span>` : ''}
    ${useFx ? '<div class="fx-host" data-fx-host></div>' : ''}
    ${useFx ? `<span class="ai-chip">AI ✨ ${esc(fxSummary(p.ai))}</span>` : ''}
    ${p.music ? `<span class="music-pill">${icon('music', 14)} ${esc(p.music.title || 'Original audio')}${p.music.artist ? ' · ' + esc(p.music.artist) : ''}</span>` : ''}
  </div>`;
}

export function postCard(p) {
  POSTS.set(p.id, p);
  const u = p.user || { id: p.userId, username: 'singo', fullName: 'SINGO' };
  return `<article class="post glass" data-post="${p.id}">
    <header class="post-head">
      <a class="row" href="#/u/${esc(u.username)}" data-act="open-user" data-username="${esc(u.username)}">
        <span class="av-ring">${avatarHtml(u, 42)}</span>
        <span class="col">
          <b class="post-user">${esc(u.username)}${u.verified ? ' <span class="verif">' + icon('verified', 14) + '</span>' : ''}</b>
          <span class="muted tiny">${p.location ? esc(p.location) + ' · ' : ''}${timeAgo(p.createdAt)}</span>
        </span>
      </a>
      <div class="top-actions">
        ${p.mine ? `<button class="icon-btn" data-act="post-menu" data-post="${p.id}" aria-label="Post options">${icon('more', 20)}</button>` : `<button class="icon-btn" data-act="post-menu" data-post="${p.id}" aria-label="Post options">${icon('more', 20)}</button>`}
      </div>
    </header>
    <div class="pm-wrap" data-dbl-like="${p.id}">${mediaHtml(p)}</div>
    <div class="post-actions">
      <button class="act-btn ${p.liked ? 'on' : ''}" data-act="toggle-like" data-post="${p.id}" aria-label="Like">${icon('heart', 24)}</button>
      <button class="act-btn" data-act="open-comments" data-post="${p.id}" aria-label="Comments">${icon('comment', 24)}</button>
      <button class="act-btn" data-act="share-post" data-post="${p.id}" aria-label="Share">${icon('send', 24)}</button>
      <span class="grow"></span>
      <button class="act-btn ${p.saved ? 'on' : ''}" data-act="toggle-save" data-post="${p.id}" aria-label="Save">${icon('bookmark', 24)}</button>
    </div>
    <div class="post-body">
      <div class="row between">
        <b class="like-count" data-likes="${p.id}">${fmtCount(p.likeCount || 0)} likes</b>
        <span class="muted tiny">${fmtCount(p.viewCount || 0)} views${p.category ? ' · ' + esc(p.category) : ''}</span>
      </div>
      ${p.caption ? `<p class="post-cap">${linkify(p.caption)}</p>` : ''}
      ${(p.collabs && p.collabs.length) ? `<div class="chip-row">${p.collabs.map((c) => `<span class="chip">👥 ${esc(c.username || c.fullName || 'creator')}</span>`).join('')}</div>` : ''}
      <button class="link see-comments" data-act="open-comments" data-post="${p.id}">${p.commentCount ? `View all ${p.commentCount} comments` : 'Add a comment…'}</button>
    </div>
  </article>`;
}

/* Wire videos + AI effect timeline after the card is in the DOM */
export function wirePosts(root) {
  for (const el of $$('[data-post-media]', root)) {
    if (wired.has(el)) continue;
    wired.add(el);
    const card = el.closest('[data-post]');
    if (!card) continue;
    const p = POSTS.get(Number(card.dataset.post));
    if (!p) continue;
    const video = $('video.pm-video-el', el);
    if (video) {
      const host = $('[data-fx-host]', el);
      const fx = p.ai && p.aiEnabled !== false && p.ai.timeline && p.ai.timeline.length ? bindVideoFx(video, host || el, p.ai) : null;
      el._fx = fx;
      const io = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio > 0.6) {
            if (S.lowData) { video.preload = 'none'; continue; }
            video.play().then(() => startWatch(video, p)).catch(() => {});
          } else {
            if (!video.paused) video.pause();
            endWatch(video, p);
          }
        }
      }, { threshold: [0, 0.6, 0.9] });
      io.observe(el);
      video.addEventListener('play', () => startWatch(video, p));
      video.addEventListener('pause', () => endWatch(video, p));
      el._io = io;
    }
  }
  for (const wrap of $$('[data-dbl-like]', root)) {
    if (wired.has(wrap)) continue;
    wired.add(wrap);
    let lastTap = 0;
    wrap.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const now = Date.now();
      if (now - lastTap < 320) {
        const id = Number(wrap.dataset.dblLike);
        const card = wrap.closest('[data-post]');
        const btn = card && $('[data-act="toggle-like"]', card);
        if (btn && !btn.classList.contains('on')) btn.click();
        heartBurst(wrap);
      }
      lastTap = now;
    });
  }
}

function heartBurst(host) {
  const h = document.createElement('span');
  h.className = 'big-heart';
  h.textContent = '❤️';
  host.appendChild(h);
  setTimeout(() => h.remove(), 900);
}

/* --------------------------- watch-time analytics --------------------------- */
function startWatch(video, p) {
  video._watchStart = Date.now();
}
function endWatch(video, p) {
  if (!video._watchStart) return;
  const ms = Date.now() - video._watchStart;
  video._watchStart = 0;
  if (ms < 400) return;
  const dur = Math.round((video.duration || p.duration || 1) * 1000);
  api(`/api/posts/${p.id}/view`, {
    method: 'POST', body: { watchMs: Math.min(ms, dur || ms), durationMs: dur, completed: video.currentTime >= (video.duration || 1) - 0.3 }
  }).catch(() => {});
}

/* --------------------------- actions --------------------------- */
onAction('toggle-like', async (btn) => {
  const id = Number(btn.dataset.post);
  const on = btn.classList.toggle('on');
  const card = btn.closest('.post, .reel, .pcard');
  try {
    const r = await api(`/api/posts/${id}/like`, { method: 'POST' });
    btn.classList.toggle('on', !!r.liked);
    const p = POSTS.get(id);
    if (p) { p.liked = !!r.liked; p.likeCount = r.likeCount; }
    for (const el of $$(`[data-likes="${id}"]`)) el.textContent = `${fmtCount(r.likeCount)} likes`;
    for (const el of $$(`[data-reel-likes="${id}"]`)) el.textContent = fmtCount(r.likeCount);
    const reelLike = $('.reel-actions [data-act="toggle-like"]');
    if (card && card.classList.contains('reel')) { if (r.liked) heartBurst($('.reel-media', card) || card); }
  } catch (e) {
    btn.classList.toggle('on', !on);
    toast(e.message || 'Could not like', 'err');
  }
});

onAction('toggle-save', async (btn) => {
  const id = Number(btn.dataset.post);
  try {
    const r = await api(`/api/posts/${id}/save`, { method: 'POST' });
    btn.classList.toggle('on', !!r.saved);
    const p = POSTS.get(id); if (p) p.saved = !!r.saved;
    toast(r.saved ? 'Saved to your collection' : 'Removed from saved');
  } catch (e) { toast(e.message || 'Could not save', 'err'); }
});

onAction('toggle-sound', (btn) => {
  const host = btn.closest('[data-post-media]');
  const video = host && $('video', host);
  if (!video) return;
  video.muted = !video.muted;
  btn.innerHTML = icon(video.muted ? 'volume' : 'volumeOn', 18);
  btn.classList.toggle('on', !video.muted);
});

onAction('share-post', async (btn) => {
  const id = Number(btn.dataset.post);
  const p = POSTS.get(id);
  const url = `${location.origin}/#/?post=${id}`;
  const u = p && p.user ? p.user : null;
  api(`/api/posts/${id}/share`, { method: 'POST' }).catch(() => {});
  const shareData = { title: 'SINGO', text: p ? `${u ? '@' + u.username + ' on ' : ''}SINGO` : 'Watch on SINGO', url };
  if (navigator.share && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try { await navigator.share(shareData); return; } catch { /* fall back to sheet */ }
  }
  openSheet({
    title: 'Share post',
    html: `<div class="row gap"><button class="btn grow" data-act="copy-link" data-url="${esc(url)}">${icon('link', 18)} Copy link</button>
      <button class="btn grow" data-act="share-to-chat" data-post="${id}">${icon('send', 18)} Send in chat</button></div>
      <p class="muted small pad-t">Anyone with the link can open this ${p && p.type === 'reel' ? 'reel' : 'post'} on SINGO.</p>`,
  });
});

onAction('copy-link', async (btn) => {
  try { await navigator.clipboard.writeText(btn.dataset.url); toast('Link copied'); }
  catch { toast('Copy failed — long-press the link instead', 'err'); }
  closeSheets();
});

onAction('share-to-chat', async (btn) => {
  const id = Number(btn.dataset.post);
  closeSheets();
  const { openChatWith } = await import('./chat.js');
  const { conversations } = await api('/api/conversations');
  const items = conversations.map((c) => `<button class="acct-row" data-act="pick-chat-share" data-conv="${c.id}" data-post="${id}">
      ${avatarHtml(c.other, 44)}<span class="col"><b>${esc(c.other.fullName || c.other.username)}</b><span class="muted small">@${esc(c.other.username)}</span></span></button>`).join('');
  openSheet({ title: 'Send to…', html: items ? `<div class="msg-list">${items}</div>` : '<p class="empty">Start a conversation first — open someone\'s profile and tap Message.</p>', full: true });
});

onAction('pick-chat-share', async (btn) => {
  const convId = Number(btn.dataset.conv), postId = Number(btn.dataset.post);
  try {
    await api(`/api/conversations/${convId}/messages`, { method: 'POST', body: { kind: 'shared', postId } });
    closeSheets();
    toast('Sent');
    const { openChatWith } = await import('./chat.js');
    openChatWith(convId);
  } catch (e) { toast(e.message || 'Could not send', 'err'); }
});

onAction('post-menu', (btn) => {
  const id = Number(btn.dataset.post);
  const p = POSTS.get(id) || {};
  const rows = [];
  if (p.mine) {
    rows.push(`<button class="set-row" data-act="delete-post" data-post="${id}">${icon('trash', 20)} Delete</button>`);
    if (p.type === 'post') rows.push(`<button class="set-row" data-act="pin-post" data-post="${id}">${icon('pin', 20)} ${p.pinned ? 'Unpin from profile' : 'Pin to profile'}</button>`);
  } else if (p.user) {
    rows.push(`<button class="set-row" data-act="open-user" data-username="${esc(p.user.username)}">${icon('user', 20)} View @${esc(p.user.username)}</button>`);
    rows.push(`<button class="set-row" data-act="report-post" data-post="${id}">${icon('flag', 20)} Report</button>`);
  }
  rows.push(`<button class="set-row" data-act="copy-link" data-url="${esc(location.origin + '/#/?post=' + id)}">${icon('link', 20)} Copy link</button>`);
  openSheet({ title: 'Post options', html: `<div class="set-list">${rows.join('')}</div>` });
});

onAction('delete-post', async (btn) => {
  const id = Number(btn.dataset.post);
  if (!confirmBox('Delete this post permanently?')) return;
  try {
    await api(`/api/posts/${id}`, { method: 'DELETE' });
    closeSheets();
    $$(`[data-post="${id}"]`).forEach((el) => el.closest('.post, .reel, .grid-cell')?.remove());
    POSTS.delete(id);
    toast('Post deleted');
  } catch (e) { toast(e.message || 'Delete failed', 'err'); }
});

onAction('pin-post', async (btn) => {
  const id = Number(btn.dataset.post);
  try { await api(`/api/posts/${id}/pin`, { method: 'POST' }); closeSheets(); toast('Profile order updated'); }
  catch (e) { toast(e.message || 'Could not pin', 'err'); }
});

onAction('report-post', async (btn) => {
  const id = Number(btn.dataset.post);
  try { await api(`/api/posts/${id}/report`, { method: 'POST', body: { reason: 'user_report' } }); toast('Report submitted'); }
  catch (e) { toast(e.message || 'Report failed', 'err'); }
  closeSheets();
});

/* --------------------------- comments --------------------------- */
export async function openComments(postId) {
  let data;
  try { data = await api(`/api/posts/${postId}/comments`); } catch (e) { return toast(e.message || 'Could not load comments', 'err'); }
  const render = () => {
    const list = data.comments || [];
    const top = list.filter((c) => !c.parentId);
    const row = (c, isReply) => `<div class="comment-item ${isReply ? 'reply' : ''}" data-comment="${c.id}">
        ${avatarHtml({ id: c.userId, username: c.username, fullName: c.fullName, avatar: c.avatar }, isReply ? 28 : 34)}
        <div class="col grow">
          <div class="row gap"><b>${esc(c.username)}</b>${c.pinned ? '<span class="pinned-tag">Pinned</span>' : ''}<span class="muted tiny">${timeAgo(c.createdAt)}</span></div>
          <p class="sheet-text">${linkify(c.text)}</p>
          <div class="row gap small">
            <button class="link" data-act="reply-comment" data-post="${postId}" data-comment="${c.id}" data-username="${esc(c.username)}">Reply</button>
            ${c.mine || (POSTS.get(postId) || {}).mine ? `<button class="link" data-act="comment-pin" data-comment="${c.id}">${c.pinned ? 'Unpin' : 'Pin'}</button>` : ''}
            ${c.mine || (POSTS.get(postId) || {}).mine ? `<button class="link danger" data-act="comment-delete" data-comment="${c.id}" data-post="${postId}">Delete</button>` : ''}
          </div>
        </div>
        <button class="icon-btn ${c.liked ? 'on' : ''}" data-act="comment-like" data-comment="${c.id}">${icon('heart', 18)}<b class="tiny">${c.likeCount || ''}</b></button>
      </div>`;
    const html = top.map((c) => row(c, false) + (list.filter((r) => r.parentId === c.id).map((r) => row(r, true)).join(''))).join('');
    return html || '<p class="empty">No comments yet. Be the first to say something ✨</p>';
  };
  openSheet({
    title: 'Comments',
    className: 'comments-sheet',
    full: true,
    html: `<div class="msg-list comments-list" id="comments-list">${render()}</div>
      <div class="reply-banner hidden" id="reply-banner"><span></span><button class="link" data-act="cancel-reply">Cancel</button></div>
      <form class="comment-input-row" id="comment-form" data-post="${postId}">
        ${avatarHtml(S.me, 34)}
        <input class="input grow" id="comment-input" placeholder="Add a comment…" maxlength="500" autocomplete="off">
        <button class="btn primary" type="submit">Post</button>
      </form>`,
    onMount(sheet) {
      const form = $('#comment-form', sheet);
      const input = $('#comment-input', sheet);
      let parentId = null;
      const banner = $('#reply-banner', sheet);
      onAction('reply-comment', (btn) => {
        parentId = Number(btn.dataset.comment);
        banner.classList.remove('hidden');
        $('span', banner).textContent = `Replying to @${btn.dataset.username}`;
        input.placeholder = `Reply to @${btn.dataset.username}…`;
        input.focus();
      });
      onAction('cancel-reply', () => { parentId = null; banner.classList.add('hidden'); input.placeholder = 'Add a comment…'; });
      onAction('comment-like', async (btn) => {
        try {
          const r = await api(`/api/comments/${btn.dataset.comment}/like`, { method: 'POST' });
          btn.classList.toggle('on', r.liked);
          const c = data.comments.find((x) => x.id === Number(btn.dataset.comment));
          if (c) { c.liked = r.liked; c.likeCount = r.likeCount; }
          $('b', btn).textContent = c && c.likeCount ? c.likeCount : '';
        } catch (e) { toast(e.message || 'Failed', 'err'); }
      });
      onAction('comment-pin', async (btn) => {
        try { await api(`/api/comments/${btn.dataset.comment}/pin`, { method: 'POST' }); data = await api(`/api/posts/${postId}/comments`); $('#comments-list', sheet).innerHTML = render(); }
        catch (e) { toast(e.message || 'Failed', 'err'); }
      });
      onAction('comment-delete', async (btn) => {
        try { await api(`/api/comments/${btn.dataset.comment}`, { method: 'DELETE' }); data = await api(`/api/posts/${postId}/comments`); $('#comments-list', sheet).innerHTML = render(); $('#comments-list', sheet).insertAdjacentHTML('afterend', ''); $('#comment-form', sheet).remove(); sheet.appendChild($('#comment-form') || document.createElement('div')); }
        catch (e) { toast(e.message || 'Failed', 'err'); }
      });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        input.disabled = true;
        try {
          await api(`/api/posts/${postId}/comments`, { method: 'POST', body: { text, parentId } });
          input.value = '';
          data = await api(`/api/posts/${postId}/comments`);
          $('#comments-list', sheet).innerHTML = render();
          const p = POSTS.get(postId); if (p) { p.commentCount = (data.comments || []).length; $$(`[data-post="${postId}"] .see-comments`).forEach((b) => { b.textContent = `View all ${p.commentCount} comments`; }); }
        } catch (err) { toast(err.message || 'Could not comment', 'err'); }
        input.disabled = false;
        input.focus();
      });
    }
  });
}
onAction('open-comments', (btn) => openComments(Number(btn.dataset.post)));

export async function openPostSheet(id) {
  const p = POSTS.get(id) || await api(`/api/posts/${id}`).catch(() => null);
  if (!p) return toast('Post unavailable', 'err');
  const post = p.post || p;
  POSTS.set(post.id, post);
  openSheet({
    title: '', className: 'post-sheet', full: true,
    html: `<div class="feed feed-modal">${postCard(post)}</div>`,
    onMount(sheet) { wirePosts(sheet); }
  });
  const card = $(`[data-post="${post.id}"]`);
  const v = card && $('video', card);
  if (v) { v.muted = false; v.play().catch(() => {}); }
}
onAction('open-post', (btn) => openPostSheet(Number(btn.dataset.post)));

/* --------------------------- stories --------------------------- */
let storyTimer = null;
export function storyRingClass(viewed) { return 'av-ring' + (viewed ? ' viewed' : ''); }

export async function loadStories(view) {
  const bar = $('#story-bar', view);
  if (!bar) return;
  try {
    const { groups } = await api('/api/stories');
    S.storiesGroups = groups || [];
    const mine = groups.find((g) => g.mine) || groups.find((g) => g.userId === S.me.id);
    bar.innerHTML = `<button class="story-add" data-act="add-story" aria-label="Add story">
        <span class="story-item"><span class="av-ring"><span class="av av-gen add">${icon('plus', 22)}</span></span><span class="tiny">Your story</span></span>
      </button>` +
      groups.filter((g) => !(g.mine || g.userId === S.me.id)).map((g) => {
        const u = g.user || g.owner || { id: g.userId, username: 'singo' };
        return `<button class="story-item ${g.allViewed ? 'viewed' : ''}" data-act="open-story" data-user="${g.userId}" aria-label="${esc(u.username)} story">
          <span class="av-ring ${g.allViewed ? 'viewed' : ''}">${avatarHtml(u, 56)}</span>
          <span class="tiny">${esc(u.username)}</span>
        </button>`;
      }).join('');
  } catch (e) {
    bar.innerHTML = '';
  }
}

onAction('add-story', () => navigate('/create?type=story'));

onAction('open-story', (btn) => openStoryViewer(Number(btn.dataset.user)));

export function openStoryViewer(startUserId) {
  let groups = S.storiesGroups.slice();
  const order = groups.filter((g) => g.userId !== startUserId).slice();
  const mineGroup = groups.filter((g) => g.userId === startUserId);
  const queue = mineGroup.concat(order);
  let gi = 0, si = 0;
  const existing = $('#story-viewer-root');
  if (existing) existing.remove();
  const root = document.createElement('div');
  root.id = 'story-viewer-root';
  root.className = 'story-viewer';
  document.body.appendChild(root);

  const close = () => { clearTimeout(storyTimer); root.remove(); document.removeEventListener('keydown', keyHandler); };
  const keyHandler = (e) => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowRight') next(); else if (e.key === 'ArrowLeft') prev(); };
  document.addEventListener('keydown', keyHandler);

  function next() {
    const g = queue[gi];
    if (!g) return close();
    if (si + 1 < g.stories.length) { si++; return show(); }
    gi++; si = 0;
    if (gi >= queue.length) return close();
    show();
  }
  function prev() {
    const g = queue[gi];
    if (g && si > 0) { si--; return show(); }
    gi--; if (gi < 0) { gi = 0; si = 0; return show(); }
    si = queue[gi].stories.length - 1; show();
  }

  async function show() {
    clearTimeout(storyTimer);
    const g = queue[gi];
    if (!g) return close();
    const s = g.stories && g.stories[si];
    if (!s) return next();
    const u = g.user || g.owner || { id: g.userId, username: 'singo' };
    const own = s.userId === S.me.id;
    if (s.locked) {
      root.innerHTML = `<div class="story-stage glass"><div class="center col gap pad"><b>@${esc(u.username)} is private</b><p class="muted small">Follow this account to view their story.</p><button class="btn primary" data-act="close-story">Close</button></div></div>`;
      onAction('close-story', close);
      return;
    }
    api(`/api/stories/${s.id}/view`, { method: 'POST' }).catch(() => {});
    const media = (s.media && s.media[0]) || null;
    const isVideo = media && media.mime && media.mime.startsWith('video');
    const bars = g.stories.map((_, i) => `<span class="sbar"><i style="width:${i < si ? 100 : i === si ? 0 : 0}%"></i></span>`).join('');
    root.innerHTML = `<div class="story-stage" data-story="${s.id}">
      <div class="story-progress">${bars}</div>
      <div class="story-head"><span class="row gap">${avatarHtml(u, 36)}<span class="col"><b>${esc(u.username)}</b><span class="tiny muted">${timeAgo(s.createdAt)}</span></span></span>
        <button class="icon-btn" data-act="close-story">${icon('close', 22)}</button></div>
      <div class="story-body">
        ${media ? (isVideo ? `<video class="story-media" src="${esc(media.url)}" playsinline autoplay muted></video>` : `<img class="story-media" src="${esc(media.url)}" alt="">`) : ''}
        ${s.text ? `<div class="story-text ${media ? 'over' : ''}">${esc(s.text)}</div>` : ''}
        ${s.music ? `<span class="music-pill story-music">${icon('music', 14)} ${esc(s.music.title || 'Audio')}</span>` : ''}
      </div>
      <div class="story-zones"><button class="zone left" data-act="story-prev" aria-label="Previous"></button><button class="zone right" data-act="story-next" aria-label="Next"></button></div>
      <div class="story-foot">
        ${own ? `<span class="muted small">${icon('eye', 14)} ${s.viewCount} views</span><button class="link danger" data-act="story-delete" data-story="${s.id}">Delete</button>` :
        `<div class="story-replies"><input class="input grow" id="story-reply" placeholder="Reply to @${esc(u.username)}…" maxlength="300"><button class="icon-btn" data-act="story-react" data-story="${s.id}" data-emoji="❤️">${icon('heart', 20)}</button><button class="icon-btn" data-act="story-react" data-story="${s.id}" data-emoji="🔥">🔥</button></div>`}
      </div>
    </div>`;
    const mediaEl = $('.story-media', root);
    if (mediaEl && !isVideo) storyTimer = setTimeout(next, 5000);
    else if (mediaEl) {
      mediaEl.addEventListener('ended', next);
      mediaEl.addEventListener('loadedmetadata', () => { const ms = Math.min(30000, Math.max(2000, mediaEl.duration * 1000)); clearTimeout(storyTimer); storyTimer = setTimeout(next, ms + 400); });
      mediaEl.play().catch(() => { storyTimer = setTimeout(next, 4000); });
    } else storyTimer = setTimeout(next, 4000);

    onAction('story-next', next);
    onAction('story-prev', prev);
    onAction('close-story', close);
    onAction('story-delete', async (btn) => {
      try { await api(`/api/stories/${btn.dataset.story}`, { method: 'DELETE' }); toast('Story deleted'); const grp = queue[gi]; grp.stories.splice(si, 1); if (!grp.stories.length) { queue.splice(gi, 1); si = 0; } show(); }
      catch (e) { toast(e.message || 'Failed', 'err'); }
    });
    onAction('story-react', async (btn) => {
      try { const r = await api(`/api/stories/${btn.dataset.story}/react`, { method: 'POST', body: { emoji: btn.dataset.emoji } }); toast(r.liked ? `Reacted ${btn.dataset.emoji}` : 'Reaction removed'); }
      catch (e) { toast(e.message || 'Failed', 'err'); }
    });
    const reply = $('#story-reply', root);
    if (reply) reply.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return;
      const text = reply.value.trim(); if (!text) return;
      reply.value = '';
      try { await api(`/api/stories/${s.id}/reply`, { method: 'POST', body: { text } }); toast('Reply sent'); } catch (err) { toast(err.message || 'Reply failed', 'err'); }
    });
    root.addEventListener('touchstart', (e) => { const t = e.touches[0]; root._sx = t.clientX; root._sy = t.clientY; root._st = Date.now(); }, { passive: true });
    root.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - (root._sx || 0), dy = e.changedTouches[0].clientY - (root._sy || 0);
      if (root._st && Date.now() - root._st < 600 && dy > 80 && Math.abs(dx) < 60) close();
    }, { passive: true });
  }
  show();
}

/* --------------------------- home feed --------------------------- */
export async function renderHome(view) {
  S.activeChatId = null;
  feedState = { offset: 0, exclude: [], hasMore: true, loading: false, seenOrder: new Map() };
  view.innerHTML = `<div class="feed" id="feed">
      <div class="story-bar" id="story-bar"></div>
      <div id="feed-posts">${Array(3).fill('<div class="skel-card glass"><div class="skel skel-head"></div><div class="skel skel-media"></div><div class="skel skel-line"></div></div>').join('')}</div>
      <div class="feed-end" id="feed-end"></div>
    </div>`;
  loadStories(view);
  await loadFeedPage(true);
  const sentinel = $('#feed-end', view);
  if (sentinel && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) loadFeedPage(false); }, { rootMargin: '700px' });
    io.observe(sentinel);
    view._io = io;
  }
}

async function loadFeedPage(reset) {
  if (feedState.loading || (!reset && !feedState.hasMore)) return;
  feedState.loading = true;
  const box = $('#feed-posts');
  const end = $('#feed-end');
  try {
    const params = new URLSearchParams({ limit: '8', offset: String(feedState.offset) });
    if (feedState.exclude.length) params.set('exclude', feedState.exclude.slice(-60).join(','));
    const data = await api('/api/feed?' + params.toString());
    const posts = (data.posts || []);
    if (reset) box.innerHTML = '';
    if (!posts.length && reset) {
      box.innerHTML = `<div class="empty glass"><div class="empty-art">🎬</div><b>Your feed is warming up</b>
        <p class="muted small">Follow creators or post your first reel to start your personalised SINGO feed.</p>
        <button class="btn primary" data-act="go-explore">Discover creators</button></div>`;
    } else {
      box.insertAdjacentHTML('beforeend', posts.map(postCard).join(''));
      wirePosts(box);
    }
    feedState.offset += posts.length;
    feedState.exclude.push(...posts.map((p) => p.id));
    feedState.hasMore = !!data.hasMore && posts.length > 0;
    if (end) end.textContent = feedState.hasMore ? '' : (posts.length ? 'You\'re all caught up ✨' : '');
    if (data.reason) feedState.reason = data.reason;
  } catch (e) {
    if (reset) box.innerHTML = `<div class="empty glass"><b>Could not load feed</b><p class="muted small">${esc(e.message || 'Network error')}</p><button class="btn" data-act="reload-feed">Try again</button></div>`;
  }
  feedState.loading = false;
}
onAction('reload-feed', () => loadFeedPage(true));
onAction('go-explore', () => navigate('/explore'));

/* --------------------------- activity / notifications --------------------------- */
const NOTIF_ICON = { like: 'heart', comment: 'comment', reply: 'comment', follow: 'user', follow_request: 'user', follow_accept: 'user', message: 'chat', voice: 'mic', gift: 'gift', mention: 'at', tag: 'tag', collab: 'users', story: 'play', system: 'bell' };

export async function renderActivity(view) {
  S.activeChatId = null;
  view.innerHTML = `<div class="feed"><div class="sec-title">Activity</div><div id="notif-list">${Array(4).fill('<div class="skel skel-line"></div>').join('')}</div></div>`;
  await loadNotifications(view);
}

export async function loadNotifications(view) {
  const box = $('#notif-list', view || document);
  try {
    const { notifications, unread } = await api('/api/notifications');
    S.unreadNotifs = 0;
    if (window.__singoBadges) window.__singoBadges();
    if (!notifications.length) {
      box.innerHTML = `<div class="empty glass"><div class="empty-art">🔔</div><b>No activity yet</b><p class="muted small">Likes, comments, follows and gifts will show up here in real time.</p></div>`;
      return;
    }
    box.innerHTML = notifications.map((n) => `<button class="notif-row glass ${n.read ? '' : 'unread'}" data-act="open-notif" data-id="${n.id}" data-entity="${esc(JSON.stringify(n.entity || {}))}">
        ${avatarHtml(n.actor || { username: 'SINGO' }, 44)}
        <span class="col grow"><span class="sheet-text">${esc(n.text || '')}</span><span class="muted tiny">${timeAgo(n.createdAt)}</span></span>
        <span class="notif-ic">${icon(NOTIF_ICON[n.type] || 'bell', 18)}</span>
      </button>`).join('');
    if (unread) api('/api/notifications/read', { method: 'POST', body: { all: true } }).catch(() => {});
  } catch (e) {
    box.innerHTML = `<div class="empty glass"><b>Could not load activity</b><p class="muted small">${esc(e.message || '')}</p></div>`;
  }
}

onAction('open-notif', async (btn) => {
  let entity = {};
  try { entity = JSON.parse(btn.dataset.entity || '{}'); } catch {}
  const id = Number(btn.dataset.id);
  btn.classList.remove('unread');
  api(`/api/notifications/${id}/read`, { method: 'POST' }).catch(() => {});
  if (entity.postId) {
    const p = POSTS.get(entity.postId);
    if (p && p.type === 'reel') return navigate('/reels?id=' + entity.postId);
    return openPostSheet(entity.postId);
  }
  if (entity.username) return navigate('/u/' + entity.username);
  if (entity.conversationId) { const { openChatWith } = await import('./chat.js'); return openChatWith(entity.conversationId); }
  if (entity.storyId) return navigate('/home');
  if (btn.dataset.rawRoute) return navigate(btn.dataset.rawRoute);
  closeSheets();
});

/* --------------------------- realtime hook --------------------------- */
export function prependPost(p) {
  if (!p || POSTS.has(p.id)) return;
  POSTS.set(p.id, p);
  const box = $('#feed-posts');
  if (!box) return;
  box.insertAdjacentHTML('afterbegin', postCard(p));
  wirePosts(box);
  feedState.exclude.push(p.id);
}

export function recountAll() {
  for (const el of $$('[data-act="toggle-like"]')) {
    const id = Number(el.dataset.post);
    const p = POSTS.get(id);
    if (p) el.classList.toggle('on', !!p.liked);
  }
  for (const el of $$('[data-act="toggle-save"]')) {
    const id = Number(el.dataset.post);
    const p = POSTS.get(id);
    if (p) el.classList.toggle('on', !!p.saved);
  }
}
