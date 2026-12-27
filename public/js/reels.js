/* SINGO Reels: full-screen vertical player with AI effects, music and realtime metrics */
import { S, api, $, $$, icon, avatarHtml, esc, timeAgo, fmtCount, fmtDur, linkify, onAction, toast, openSheet, closeSheets, navigate } from './util.js';
import { POSTS, wirePosts, openComments } from './feed.js';
import { bindVideoFx } from './effects.js';

let state = { off: 0, hasMore: true, loading: false, exclude: [], io: null };

export async function renderReels(view, query = {}) {
  S.activeChatId = null;
  state = { off: 0, hasMore: true, loading: false, exclude: [], io: null };
  view.innerHTML = `<div class="reels-wrap">
    <div class="reel-scroll" id="reel-scroll" tabindex="0">
      <div class="reel-loading glass"><div class="skel skel-media tall"></div></div>
    </div>
  </div>`;
  const scroll = $('#reel-scroll', view);
  await loadReels(true);
  if (query.id) {
    const target = $(`.reel[data-post="${query.id}"]`, scroll);
    if (target) setTimeout(() => target.scrollIntoView({ block: 'start' }), 60);
  }
  // deep-link post that is not in the reel feed
  if (query.id && !$(`.reel[data-post="${query.id}"]`, scroll)) {
    try {
      const p = await api(`/api/posts/${query.id}`);
      if (p && p.type) appendReels([p]);
    } catch { /* ignore */ }
  }
  scroll.addEventListener('scroll', () => { if (scroll.scrollTop + scroll.clientHeight * 3 > scroll.scrollHeight) loadReels(false); }, { passive: true });
}

async function loadReels(reset) {
  if (state.loading || (!reset && !state.hasMore)) return;
  state.loading = true;
  const scroll = $('#reel-scroll');
  if (!scroll) return;
  try {
    const params = new URLSearchParams({ type: 'reel', limit: '6', offset: String(state.off) });
    if (state.exclude.length) params.set('exclude', state.exclude.join(','));
    const data = await api('/api/feed?' + params.toString());
    let posts = (data.posts || []).filter((p) => p.type === 'reel');
    if (reset) { scroll.innerHTML = ''; }
    if (!posts.length && reset) {
      try {
        const ex = await api('/api/explore');
        posts = (ex.reels || ex.posts || []).filter((p) => p && p.type === 'reel');
      } catch { /* ignore */ }
    }
    if (!posts.length && reset) {
      scroll.innerHTML = `<div class="reel-empty glass"><div class="empty-art">🎥</div><b>No reels yet</b>
        <p class="muted small">Record or upload your first reel with AI effects and music.</p>
        <button class="btn primary" data-act="go-create-reel">Create a reel</button></div>`;
      state.loading = false; state.hasMore = false;
      return;
    }
    appendReels(posts);
    state.off += posts.length;
    state.exclude.push(...posts.map((p) => p.id));
    state.hasMore = !!data.hasMore && posts.length > 0;
    if (data.reason === 'single_creator') state.hasMore = state.hasMore;
  } catch (e) {
    if ($('#reel-scroll')) $('#reel-scroll').innerHTML = `<div class="reel-empty glass"><b>Could not load reels</b><p class="muted small">${esc(e.message || '')}</p><button class="btn" data-act="goto-reels">Retry</button></div>`;
  }
  state.loading = false;
}

onAction('goto-reels', () => navigate('/reels'));
onAction('go-create-reel', () => navigate('/create?type=reel'));

function appendReels(posts) {
  const scroll = $('#reel-scroll');
  if (!scroll) return;
  scroll.insertAdjacentHTML('beforeend', posts.map(reelHtml).join(''));
  wireReels();
}

/* Realtime update of a reel that is already rendered */
export function refreshReels() {
  for (const el of $$('.reel')) {
    const id = Number(el.dataset.post);
    const p = POSTS.get(id);
    if (!p) continue;
    const likeBtn = $('[data-act="toggle-like"]', el);
    if (likeBtn) likeBtn.classList.toggle('on', !!p.liked);
    const lc = $('[data-reel-likes]', el); if (lc) lc.textContent = fmtCount(p.likeCount || 0);
    const cc = $('[data-reel-comments]', el); if (cc) cc.textContent = fmtCount(p.commentCount || 0);
    const sc = $('[data-act="toggle-save"]', el); if (sc) sc.classList.toggle('on', !!p.saved);
    const sv = $('[data-reel-saves]', el); if (sv) sv.textContent = fmtCount(p.saveCount || 0);
  }
}

function reelHtml(p) {
  POSTS.set(p.id, p);
  const u = p.user || { id: p.userId, username: 'singo', fullName: 'SINGO' };
  const media = (p.media && p.media[0]) || null;
  const isVideo = media && (!media.mime || media.mime.startsWith('video'));
  const useFx = p.ai && p.aiEnabled !== false && p.ai.timeline && p.ai.timeline.length;
  return `<section class="reel" data-post="${p.id}" data-post-id="${p.id}">
    <div class="reel-media">
      ${isVideo ? `<video class="reel-video" data-video="${p.id}" src="${esc(media.url)}" poster="${esc(p.thumb || '')}" loop playsinline muted preload="metadata"></video>`
        : `<img class="reel-video reel-img" src="${esc(media ? media.url : '')}" alt="">`}
      ${useFx ? '<div class="fx-host" data-fx-host></div>' : ''}
      <div class="reel-tap" data-reel-dbl="${p.id}"></div>
      <span class="ai-chip reel-chip">AI ✨ ${esc((p.ai.label || p.ai.category) || 'effects')}</span>
      ${p.music ? `<div class="reel-music">
          <button class="disc" data-act="reel-disc" aria-label="Music">${p.music.artwork ? `<img src="${esc(p.music.artwork)}" alt="">` : icon('music', 18)}</button>
          <span class="marquee"><b>${esc(p.music.title || 'Original audio')}</b>${p.music.artist ? `<span class="muted"> · ${esc(p.music.artist)}</span>` : ''}</span>
          ${p.music.spotifyId ? `<a class="chip tiny" href="${esc(p.music.url && p.music.url.startsWith('http') ? p.music.url : 'https://open.spotify.com/track/' + p.music.spotifyId)}" target="_blank" rel="noopener">${icon('spotify', 14)} Spotify</a>` : ''}
        </div>` : ''}
      <div class="reel-progress"><i></i></div>
    </div>
    <div class="reel-actions">
      <button class="reel-act ${p.liked ? 'on' : ''}" data-act="toggle-like" data-post="${p.id}" aria-label="Like">${icon('heart', 28)}<b data-reel-likes="${p.id}" data-reel-likes-val>${fmtCount(p.likeCount || 0)}</b></button>
      <button class="reel-act" data-act="open-comments" data-post="${p.id}" aria-label="Comment">${icon('comment', 28)}<b data-reel-comments>${fmtCount(p.commentCount || 0)}</b></button>
      <button class="reel-act" data-act="share-post" data-post="${p.id}" aria-label="Share">${icon('send', 28)}<b>Share</b></button>
      <button class="reel-act ${p.saved ? 'on' : ''}" data-act="toggle-save" data-post="${p.id}" aria-label="Save">${icon('bookmark', 28)}<b data-reel-saves>${fmtCount(p.saveCount || 0)}</b></button>
      <button class="reel-act" data-act="gift-reel" data-post="${p.id}" data-user="${p.userId}" aria-label="Send gift">${icon('gift', 28)}<b>Gift</b></button>
      <button class="reel-act" data-act="post-menu" data-post="${p.id}" aria-label="More">${icon('more', 28)}</button>
    </div>
    <div class="reel-foot">
      <div class="row gap">
        <a href="#/u/${esc(u.username)}" data-act="open-user" data-username="${esc(u.username)}" class="row gap">${avatarHtml(u, 40)}<b>@${esc(u.username)}</b></a>
        ${p.userId !== S.me.id ? `<button class="btn tiny primary follow-reel-btn" data-act="follow-user" data-user="${p.userId}" data-username="${esc(u.username)}">${p.following ? 'Following' : 'Follow'}</button>` : ''}
      </div>
      ${p.caption ? `<p class="reel-cap">${linkify(p.caption)}</p>` : ''}
      <div class="row gap tiny muted"><span>${timeAgo(p.createdAt)}</span><span>·</span><span>${fmtCount(p.viewCount || 0)} views</span>${p.category ? `<span>· ${esc(p.category)}</span>` : ''}</div>
    </div>
    <button class="icon-btn reel-mute" data-act="reel-mute" aria-label="Mute">${icon('volumeOn', 20)}</button>
  </section>`;
}

function wireReels() {
  const scroll = $('#reel-scroll');
  if (!scroll) return;
  const reels = $$('.reel', scroll);
  if (state.io) state.io.disconnect();
  state.io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const sec = e.target;
      const video = $('video.reel-video', sec);
      const prog = $('.reel-progress i', sec);
      if (e.isIntersecting && e.intersectionRatio > 0.6) {
        sec.classList.add('active');
        if (video) { video.muted = S.mutedReels !== false; video.play().then(() => startReel(video, sec)).catch(() => {}); }
      } else {
        sec.classList.remove('active');
        if (video && !video.paused) video.pause();
        if (prog) prog.style.width = '0%';
      }
    }
  }, { root: scroll, threshold: [0, 0.6, 0.95] });
  for (const sec of reels) {
    if (sec._wired) continue;
    sec._wired = true;
    state.io.observe(sec);
    const video = $('video.reel-video', sec);
    const prog = $('.reel-progress i', sec);
    const p = POSTS.get(Number(sec.dataset.post));
    if (video && p) {
      if (p.ai && p.aiEnabled !== false && p.ai.timeline && p.ai.timeline.length) {
        bindVideoFx(video, $('[data-fx-host]', sec) || $('.reel-media', sec), p.ai);
      }
      video.addEventListener('timeupdate', () => { if (prog && video.duration) prog.style.width = (video.currentTime / video.duration * 100).toFixed(2) + '%'; });
      video.addEventListener('play', () => startReel(video, sec));
      video.addEventListener('pause', () => endReel(video, p));
      video.addEventListener('ended', () => endReel(video, p, true));
      const tap = $('[data-reel-dbl]', sec);
      let last = 0;
      tap.addEventListener('click', () => {
        const now = Date.now();
        if (now - last < 320) {
          const btn = $('[data-act="toggle-like"]', sec);
          if (btn && !btn.classList.contains('on')) btn.click();
          const h = document.createElement('span'); h.className = 'big-heart'; h.textContent = '❤️';
          $('.reel-media', sec).appendChild(h); setTimeout(() => h.remove(), 900);
        } else {
          // single tap toggles play/pause
          if (video) { if (video.paused) video.play().catch(() => {}); else video.pause(); }
        }
        last = now;
      });
    }
    if (p && p.type) trackReelView(sec, p);
  }
}

let viewTick = new Map();
function trackReelView(sec, p) {
  if (viewTick.has(p.id)) return;
  viewTick.set(p.id, true);
  const t = setTimeout(() => {
    api(`/api/posts/${p.id}/view`, { method: 'POST', body: { watchMs: 1500, durationMs: p.duration || 15000, completed: false } }).catch(() => {});
  }, 1800);
  sec._viewTimer = t;
}

function startReel(video, sec) {
  const p = POSTS.get(Number(sec.dataset.post));
  video._w = Date.now();
  if (p && !viewTick.has('w' + p.id)) { viewTick.set('w' + p.id, true); }
  if (p) { clearTimeout(sec._viewTimer); sec._viewTimer = setTimeout(() => api(`/api/posts/${p.id}/view`, { method: 'POST', body: { watchMs: Date.now() - video._w, durationMs: p.duration || 15000, completed: false } }).catch(() => {}), 2500); }
}
function endReel(video, p, completed) {
  if (!video._w || !p) return;
  const ms = Date.now() - video._w;
  video._w = 0;
  clearTimeout(undefined);
  if (completed || ms > 700) api(`/api/posts/${p.id}/view`, { method: 'POST', body: { watchMs: ms, durationMs: p.duration || 15000, completed: !!completed } }).catch(() => {});
}

onAction('reel-mute', (btn) => {
  const sec = btn.closest('.reel');
  const video = sec && $('video.reel-video', sec);
  if (!video) return;
  S.mutedReels = !video.muted ? false : true;
  video.muted = !video.muted;
  btn.innerHTML = icon(video.muted ? 'volume' : 'volumeOn', 20);
  for (const sec2 of $$('.reel')) { const v2 = $('video.reel-video', sec2); if (v2 && v2 !== video) { v2.muted = true; const mb = $('.reel-mute', sec2); if (mb) mb.innerHTML = icon('volume', 20); } }
});

onAction('reel-disc', (btn) => {
  const sec = btn.closest('.reel');
  const p = POSTS.get(Number(sec.dataset.post));
  if (!p) return;
  openSheet({
    title: 'Audio',
    html: `<div class="picked-music glass">
      ${p.music.artwork ? `<img src="${esc(p.music.artwork)}" alt="">` : `<div class="disc big">${icon('music', 28)}</div>`}
      <div class="col grow"><b>${esc(p.music.title || 'Original audio')}</b><span class="muted small">${esc(p.music.artist || 'SINGO creator')}</span>
      ${p.music.spotifyId ? `<a class="btn tiny" href="https://open.spotify.com/track/${esc(p.music.spotifyId)}" target="_blank" rel="noopener">${icon('spotify', 16)} Open in Spotify</a>` : ''}</div></div>
      <p class="muted small pad-t">Tap ❤️ to like this music and discover similar tracks in Explore → Music.</p>`,
  });
});

onAction('gift-reel', async (btn) => {
  const userId = Number(btn.dataset.user);
  try {
    const { conversations } = await api('/api/conversations');
    await api('/api/conversations', { method: 'POST', body: { userId } }).catch(() => {});
    const fresh = await api('/api/conversations');
    const conv = fresh.conversations.find((c) => c.other.id === userId) || conversations.find((c) => c.other.id === userId);
    if (!conv) return toast('Open a chat to send gifts', 'err');
    const { openChatWith, openGiftPicker } = await import('./chat.js');
    openChatWith(conv.id, { gift: true });
  } catch (e) { toast(e.message || 'Could not open chat', 'err'); }
});

onAction('follow-user', async (btn) => {
  const targetId = Number(btn.dataset.user);
  try {
    const r = await api(`/api/users/${targetId}/follow`, { method: 'POST' });
    for (const b of $$(`[data-act="follow-user"][data-user="${targetId}"]`)) {
      b.textContent = r.following ? (r.status === 'pending' ? 'Requested' : 'Following') : (b.classList.contains('prof-follow') ? 'Follow' : 'Follow');
      b.classList.toggle('primary', !r.following);
    }
    toast(r.following ? (r.status === 'pending' ? 'Follow request sent' : 'Following') : 'Unfollowed');
  } catch (e) { toast(e.message || 'Failed', 'err'); }
});
