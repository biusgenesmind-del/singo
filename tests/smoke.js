'use strict';
/* SINGO end-to-end API checks: boots the real server on a temp data dir and exercises core features. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const ROOT = path.join(__dirname, '..');
let pass = 0; const failures = [];
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ok  ' + msg); }
  else { failures.push(msg); console.log('  FAIL ' + msg + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 300) : '')); }
}
function freePort() {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'singo-test-'));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d.toString(); });
  child.stderr.on('data', (d) => { log += d.toString(); });
  const stop = () => { try { child.kill('SIGTERM'); } catch {} };
  process.on('exit', stop);

  try {
    let booted = false;
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(base + '/api/health'); if (r.ok) { booted = true; break; } } catch {}
      await sleep(250);
    }
    ok(booted, 'server boots and answers /api/health', log.slice(-500));
    if (!booted) return;

    const H = (token) => ({ 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) });
    const call = async (method, url, token, body) => {
      const r = await fetch(base + url, { method, headers: H(token), body: body === undefined ? undefined : JSON.stringify(body) });
      let json = null; try { json = await r.json(); } catch {}
      return { status: r.status, json };
    };

    /* ---------- auth ---------- */
    const u1 = 'ava' + Math.floor(Math.random() * 9000 + 1000);
    const u2 = 'leo' + Math.floor(Math.random() * 9000 + 1000);
    const bad = await call('POST', '/api/auth/register', null, { fullName: 'A', username: 'x', password: '123' });
    ok(bad.status === 400, 'register rejects weak input', bad);
    const r1 = await call('POST', '/api/auth/register', null, { fullName: 'Ava Stone', username: u1, password: 'Singo#1234', email: 'ava@example.com', ageOk: true });
    ok(r1.status === 200 && r1.json.token && r1.json.user.username === u1, 'register creates account A', r1.json);
    const dup = await call('POST', '/api/auth/register', null, { fullName: 'Dup', username: u1, password: 'Singo#1234', ageOk: true });
    ok(dup.status === 409 || dup.status === 400, 'duplicate username rejected', dup);
    const r2 = await call('POST', '/api/auth/register', null, { fullName: 'Leo Ray', username: u2, password: 'Singo#1234', ageOk: true });
    ok(r2.status === 200, 'register creates account B');
    const A = { token: r1.json.token, id: r1.json.user.id, user: r1.json.user };
    const B = { token: r2.json.token, id: r2.json.user.id, user: r2.json.user };
    const avail = await call('GET', '/api/auth/username?username=' + u1);
    ok(avail.json && avail.json.available === false, 'username availability reports taken');
    const me = await call('GET', '/api/me', A.token);
    ok(me.status === 200 && me.json.user.id === A.id && me.json.counts, 'GET /api/me returns profile + counts');
    const noAuth = await call('GET', '/api/me', null);
    ok(noAuth.status === 401, 'protected endpoint rejects missing token');
    const patched = await call('PATCH', '/api/me', A.token, { bio: 'Bubble vibes only', fullName: 'Ava Stone' });
    ok(patched.status === 200 && patched.json.user.bio === 'Bubble vibes only', 'profile update persists');

    /* ---------- upload ---------- */
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const upload = async (name, buf, type) => {
      const fd = new FormData();
      fd.append('file', new Blob([buf], { type }), name);
      const r = await fetch(base + '/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + A.token }, body: fd });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const img = await upload('bubble.png', png, 'image/png');
    ok(img.status === 200 && img.json.url.startsWith('/uploads/'), 'image upload stores file and returns URL', img);
    const fetched = await fetch(base + img.json.url);
    ok(fetched.ok && fetched.headers.get('content-type')?.startsWith('image/png'), 'uploaded media is served back');
    const wavHeader = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt ')]);
    const aud = await upload('note.wav', Buffer.concat([wavHeader, Buffer.alloc(200)]), 'audio/wav');
    ok(aud.status === 200 && aud.json.mime.startsWith('audio/'), 'audio upload accepted');

    /* ---------- posts ---------- */
    const media = [{ url: img.json.url, type: 'image', mime: 'image/png', name: 'bubble.png', size: img.json.size }];
    const p1 = await call('POST', '/api/posts', A.token, { type: 'post', media, caption: 'First bubble post #singo', visibility: 'public', location: 'Mumbai' });
    ok(p1.status === 200 && p1.json.post && p1.json.post.id, 'create image post', p1.json);
    const postId = p1.json.post.id;
    const emptyPost = await call('POST', '/api/posts', A.token, { type: 'post', media: [], caption: '' });
    ok(emptyPost.status === 400, 'empty post rejected', emptyPost);

    const like = await call('POST', `/api/posts/${postId}/like`, B.token, {});
    ok(like.status === 200 && like.json.liked === true && like.json.likeCount === 1, 'like toggles on with count', like.json);
    const save = await call('POST', `/api/posts/${postId}/save`, B.token, {});
    ok(save.status === 200 && save.json.saved === true, 'save toggles on');
    const share = await call('POST', `/api/posts/${postId}/share`, B.token, {});
    ok(share.status === 200 && share.json.ok === true, 'share recorded (feeds recommender)', share.json);
    const view = await call('POST', `/api/posts/${postId}/view`, B.token, { watchedMs: 4200, completion: 1, skip: false });
    ok(view.status === 200 && view.json.viewCount >= 1, 'view event recorded (feeds recommender)', view.json);
    const cm = await call('POST', `/api/posts/${postId}/comments`, B.token, { text: 'Love this bubble UI' });
    ok(cm.status === 200 && cm.json.ok === true && cm.json.id > 0, 'comment posted', cm.json);
    const comments = await call('GET', `/api/posts/${postId}/comments`, A.token);
    ok(comments.status === 200 && comments.json.comments.length === 1, 'comment listed', comments.json);
    const notOwner = await call('DELETE', `/api/posts/${postId}`, B.token);
    ok(notOwner.status === 403, 'delete blocked for non-owner', notOwner);
    const getPost = await call('GET', `/api/posts/${postId}`, A.token);
    ok(getPost.status === 200 && getPost.json.post.likeCount === 1 && getPost.json.post.commentCount === 1, 'post detail aggregates counters', getPost.json.post);

    /* ---------- AI analysis + reel + music ---------- */
    const signals = {
      caption: 'When my friend tells a funny joke and we all laugh 😂 #comedy #funny',
      durationMs: 12000,
      motion: [0.9, 0.95, 0.7, 0.85, 0.3, 0.4, 0.92, 0.88],
      energy: [0.25, 0.3, 0.95, 0.9, 0.2, 0.25, 0.88, 0.92],
      brightness: [0.6, 0.62, 0.55, 0.58, 0.6, 0.61, 0.59, 0.57],
      peaks: [2, 6],
      speechRatio: 0.72,
      hasAudio: true,
    };
    const ai = await call('POST', '/api/ai/analyze', A.token, signals);
    ok(ai.status === 200 && ai.json.plan, 'AI analysis returns a plan', ai.json);
    const plan = ai.json.plan;
    ok(plan && plan.category === 'comedy', 'AI classifies comedy content from signals/caption', plan && { category: plan.category, conf: plan.confidence });
    ok(plan && Array.isArray(plan.timeline) && plan.timeline.length >= 3, 'AI timeline has multiple synchronized cues', plan && plan.timeline.length);
    ok(plan && plan.timeline.some((c) => c.type === 'emoji') && plan.timeline.some((c) => c.type === 'sticker' || c.type === 'text'), 'AI timeline mixes emoji + sticker/text cues', plan && plan.timeline.slice(0, 3));
    ok(plan && plan.timeline.every((c) => c.t >= 0 && c.t <= plan.durationMs && c.enabled === true), 'AI cues are within duration and enabled by default');
    const pe = plan.timeline.find((c) => c.type === 'emoji');
    plan.timeline = plan.timeline.map((c) => (c.id === pe.id ? { ...c, enabled: false } : c));
    const aiUnauth = await call('POST', '/api/ai/analyze', null, signals);
    ok(aiUnauth.status === 401, 'AI analysis requires auth');

    const musicSearch = await call('GET', '/api/music/search?q=' + encodeURIComponent('lofi beats'), A.token);
    const tracks = (musicSearch.json && musicSearch.json.tracks) || [];
    let music = { title: 'Bubble Night', artist: 'Singo Originals', url: aud.json.url, start: 0, end: 8 };
    if (musicSearch.status === 200 && tracks.length && tracks[0].previewUrl) {
      const t = tracks[0];
      music = { title: t.title, artist: t.artist, artwork: t.artwork, url: t.previewUrl, spotifyId: t.id, embedUrl: t.embedUrl, start: 0, end: 8 };
      ok(true, 'Spotify search returned real tracks via live provider');
    } else {
      console.log('  note Spotify search response: ' + JSON.stringify(musicSearch.json).slice(0, 200));
    }

    const videoMedia = [{ url: img.json.url, type: 'video', mime: 'video/png', name: 'clip.png', size: img.json.size }];
    const reel = await call('POST', '/api/posts', A.token, {
      type: 'reel', media: videoMedia, caption: 'Funny moments 😂 #comedy', duration: 12000, music, ai: plan, visibility: 'public',
    });
    ok(reel.status === 200 && reel.json.post.aiEnabled === true && reel.json.post.music && reel.json.post.music.title === music.title, 'reel publishes with AI plan + music', reel.json);
    const reelId = reel.json.post.id;
    const disable = await call('PATCH', `/api/posts/${reelId}/ai`, A.token, { ai: { ...plan, timeline: plan.timeline.map((c) => ({ ...c, enabled: false })), disabled: true } });
    ok(disable.status === 200 && disable.json.post.aiEnabled === false, 'owner can disable AI effects', disable.json.post && disable.json.post.aiEnabled);
    const reelAfter = await call('GET', `/api/posts/${reelId}`, A.token);
    ok(reelAfter.json.post.aiEnabled === false, 'AI disabled flag persisted on the reel', reelAfter.json.post.aiEnabled);
    const reenable = await call('PATCH', `/api/posts/${reelId}/ai`, A.token, { ai: { ...plan, disabled: false } });
    ok(reenable.status === 200 && reenable.json.post.aiEnabled === true, 'owner can re-enable AI effects', reenable.json.post && reenable.json.post.aiEnabled);
    const foreignAi = await call('PATCH', `/api/posts/${reelId}/ai`, B.token, { ai: { ...plan, disabled: true } });
    ok(foreignAi.status === 403, 'AI toggle blocked for non-owner');

    /* ---------- feed / recommendations ---------- */
    const feed = await call('GET', '/api/feed?limit=10', B.token);
    const ids = feed.json && feed.json.posts ? feed.json.posts.map((p) => p.id) : [];
    ok(feed.status === 200 && ids.includes(postId) && ids.includes(reelId), 'recommendation feed serves both posts', { ids });
    ok(feed.json.posts.every((p) => p.user && p.user.username), 'feed items hydrate author');
    const feed2 = await call('GET', `/api/feed?limit=10&exclude=${ids.join(',')}`, B.token);
    ok(feed2.status === 200 && !feed2.json.posts.some((p) => ids.includes(p.id)), 'feed excludes already seen ids', feed2.json.posts.map((p) => p.id));
    const reelsOnly = await call('GET', '/api/feed?limit=10&type=reel', B.token);
    ok(reelsOnly.status === 200 && reelsOnly.json.posts.some((p) => p.id === reelId), 'reel appears in reel feed');

    /* ---------- stories ---------- */
    const story = await call('POST', '/api/stories', A.token, { type: 'image', media, text: 'Story time', music: { title: 'Singo Loop', url: aud.json.url } });
    ok(story.status === 200 && story.json.story, 'story created', story.json);
    const stories = await call('GET', '/api/stories', B.token);
    ok(stories.status === 200 && Array.isArray(stories.json.groups) && stories.json.groups.some((g) => g.user && g.user.id === A.id), 'story feed shows story group with owned story', stories.json);
    const storyLike = await call('POST', `/api/stories/${story.json.story.id}/react`, B.token, { emoji: '😂' });
    ok(storyLike.status === 200 && storyLike.json.emoji === '😂', 'story reaction recorded', storyLike.json);

    /* ---------- follow + privacy ---------- */
    const f1 = await call('POST', `/api/users/${A.id}/follow`, B.token, {});
    ok(f1.status === 200 && (f1.json.status === 'accepted' || f1.json.following === true), 'public account follow is immediate', f1.json);
    const followers = await call('GET', `/api/users/${u1}`, B.token);
    ok(followers.status === 200 && followers.json.followStatus === 'accepted', 'profile shows follow state', followers.json.followStatus);

    const priv = 'priv' + Math.floor(Math.random() * 9000 + 1000);
    const r3 = await call('POST', '/api/auth/register', null, { fullName: 'Priv User', username: priv, password: 'Singo#1234', ageOk: true });
    const C = { token: r3.json.token, id: r3.json.user.id };
    await call('PATCH', '/api/me', C.token, { isPrivate: true });
    const pReq = await call('POST', `/api/users/${A.id}/follow`, null, {});
    ok(pReq.status === 401, 'unauthenticated follow rejected', pReq);
    const reqFollow = await call('POST', `/api/users/${C.id}/follow`, B.token, {});
    ok(reqFollow.status === 200 && reqFollow.json.status === 'pending', 'private account follow becomes request', reqFollow.json);
    const reqs = await call('GET', '/api/follow-requests', C.token);
    ok(reqs.status === 200 && Array.isArray(reqs.json.requests), 'follow requests list returned', reqs.json);
    const reqItems = reqs.json.requests || [];
    if (reqItems.length) {
      ok(reqItems.some((r) => r.id === B.id), 'pending request lists requester', reqItems.map((r) => r.id));
      const accept = await call('POST', `/api/follow-requests/${B.id}/accept`, C.token, {});
      ok(accept.status === 200 && accept.json.ok === true, 'follow request accepted', accept.json);
      const nowFollow = await call('GET', `/api/users/${priv}`, B.token);
      ok(nowFollow.json.followStatus === 'accepted', 'accepted request grants follow', nowFollow.json.followStatus);
    } else {
      ok(false, 'expected a pending follow request for private account', reqs.json);
    }
    const blocked = await call('POST', `/api/users/${B.id}/block`, A.token, {});
    ok(blocked.status === 200 && blocked.json.blocked === true, 'block user works', blocked.json);
    const hidden = await call('GET', `/api/users/${u2}`, A.token);
    ok(hidden.status === 404, 'blocked user hidden from blocker', hidden);
    const unblocked = await call('POST', `/api/users/${B.id}/block`, A.token, {});
    ok(unblocked.status === 200 && unblocked.json.blocked === false, 'unblock restores visibility', unblocked.json);

    /* ---------- messaging ---------- */
    const conv = await call('POST', '/api/conversations', A.token, { userId: B.id });
    ok(conv.status === 200 && conv.json.id > 0 && conv.json.other && conv.json.other.id === B.id, 'conversation created with participant hydrated', conv.json);
    const cid = conv.json.id;
    const textMsg = await call('POST', `/api/conversations/${cid}/messages`, A.token, { kind: 'text', body: 'Hey Leo 👋' });
    ok(textMsg.status === 200 && textMsg.json.message && textMsg.json.message.kind === 'text', 'text message sent', textMsg.json);
    const voice = await call('POST', `/api/conversations/${cid}/messages`, A.token, {
      kind: 'voice', audio: { url: aud.json.url, duration: 4.2, waveform: [0.1, 0.4, 0.8, 0.6, 0.3, 0.9, 0.5, 0.2] }, body: '',
      media: { url: aud.json.url, mime: 'audio/wav', name: 'voice.webm', size: aud.json.size },
    });
    ok(voice.status === 200 && voice.json.message.kind === 'voice' && voice.json.message.media && voice.json.message.media.url && voice.json.message.audio, 'voice note stored with playable audio file + waveform', voice.json.message && voice.json.message.audio);
    ok(voice.json.message.audio.waveform.length === 8 && typeof voice.json.message.audio.duration === 'number', 'voice note keeps waveform samples and duration');
    const imgMsg = await call('POST', `/api/conversations/${cid}/messages`, B.token, { kind: 'image', media: { url: img.json.url, mime: 'image/png', name: 'bubble.png', size: img.json.size } });
    ok(imgMsg.status === 200 && imgMsg.json.message.kind === 'image', 'image message sent');
    const shared = await call('POST', `/api/conversations/${cid}/messages`, B.token, { kind: 'shared_post', postId: reelId, body: 'Watch this' });
    ok(shared.status === 200 && shared.json.message.kind === 'shared_post' && shared.json.message.postId === reelId, 'shared reel message references real post', shared.json);
    const react = await call('POST', `/api/messages/${shared.json.message.id}/reaction`, A.token, { emoji: '😂' });
    ok(react.status === 200, 'message reaction works', react.json);

    /* ---------- gifts ---------- */
    const catalog = await call('GET', '/api/gifts/catalog', A.token);
    ok(catalog.status === 200 && catalog.json.gifts.length >= 5, 'gift catalog available', catalog.json.gifts && catalog.json.gifts.length);
    const invBefore = await call('GET', '/api/gifts/inventory', A.token);
    const inv = invBefore.json.inventory || [];
    const gift = catalog.json.gifts.find((g) => inv.some((i) => i.slug === g.slug && i.count > 0)) || catalog.json.gifts[0];
    const before = (inv.find((i) => i.slug === gift.slug) || {}).count || 0;
    const sendGift = await call('POST', `/api/conversations/${cid}/messages`, A.token, { kind: 'gift', giftSlug: gift.slug, body: 'For you!' });
    ok(sendGift.status === 200 && sendGift.json.message.kind === 'gift' && sendGift.json.message.gift && sendGift.json.message.gift.slug === gift.slug, 'virtual gift sent in chat', sendGift.json);
    const invAfter = await call('GET', '/api/gifts/inventory', A.token);
    const after = ((invAfter.json.inventory || []).find((i) => i.slug === gift.slug) || {}).count || 0;
    ok(after === before - 1, 'gift inventory decremented after sending', { before, after });
    const hist = await call('GET', '/api/gifts/history', A.token);
    ok(hist.status === 200 && Array.isArray(hist.json.history) && hist.json.history.length >= 1, 'gift history recorded', hist.json);
    const noGift = await call('POST', `/api/conversations/${cid}/messages`, A.token, { kind: 'gift', giftSlug: 'does-not-exist' });
    ok(noGift.status >= 400, 'unknown gift rejected', noGift);

    const msgs = await call('GET', `/api/conversations/${cid}/messages`, B.token);
    ok(msgs.status === 200 && msgs.json.messages.length >= 5, 'receiver reads full conversation history', msgs.json.messages && msgs.json.messages.length);
    const kinds = new Set(msgs.json.messages.map((m) => m.kind));
    ok(kinds.has('text') && kinds.has('voice') && kinds.has('image') && kinds.has('shared_post') && kinds.has('gift'), 'all message kinds present in thread', [...kinds]);
    const read = await call('POST', `/api/messages/${textMsg.json.message.id}/read`, B.token, {});
    ok(read.status === 200, 'per-message read receipt works', read.json);
    const convs = await call('GET', '/api/conversations', B.token);
    ok(convs.status === 200 && convs.json.conversations.some((c) => c.id === cid), 'conversation list includes thread', convs.json.conversations && convs.json.conversations.length);

    /* ---------- notifications ---------- */
    const notifs = await call('GET', '/api/notifications', B.token);
    ok(notifs.status === 200 && Array.isArray(notifs.json.notifications) && notifs.json.notifications.length >= 2, 'notifications raised for likes/messages/gifts', notifs.json.notifications && notifs.json.notifications.length);
    const types = new Set((notifs.json.notifications || []).map((n) => n.type));
    ok(types.has('message') || types.has('gift'), 'notification types include chat + gift events', [...types]);
    ok(typeof notifs.json.unread === 'number' && notifs.json.unread >= 1, 'unread counter present', notifs.json.unread);
    const unreadNotif = (notifs.json.notifications || []).find((n) => !n.read);
    if (unreadNotif) {
      const markRead = await call('POST', '/api/notifications/read', B.token, { ids: [unreadNotif.id] });
      ok(markRead.status === 200 && markRead.json.unread === notifs.json.unread - 1, 'single notification marked read', markRead.json);
    } else ok(false, 'expected an unread notification');
    const readAll = await call('POST', '/api/notifications/read', B.token, {});
    ok(readAll.status === 200 && readAll.json.unread === 0, 'mark-all-read clears unread counter', readAll.json);

    /* ---------- explore / search / analytics ---------- */
    const trend = await call('GET', '/api/explore?tab=trending', B.token);
    ok(trend.status === 200 && Array.isArray(trend.json.posts), 'explore trending works', trend.json && trend.json.posts && trend.json.posts.length);
    const creators = await call('GET', '/api/explore?tab=creators', B.token);
    ok(creators.status === 200 && Array.isArray(creators.json.creators), 'explore creators works', creators.json);
    const search = await call('GET', '/api/search?q=bubble', B.token);
    ok(search.status === 200 && search.json.users && search.json.posts, 'search returns users+posts', search.json);
    const analytics = await call('GET', '/api/creators/analytics', A.token);
    ok(analytics.status === 200 && analytics.json.totals && Array.isArray(analytics.json.topPosts), 'creator analytics available', analytics.json);

    /* ---------- push ---------- */
    const key = await call('GET', '/api/push/key');
    ok(key.status === 200 && typeof key.json.publicKey === 'string' && key.json.publicKey.length > 40, 'VAPID public key exposed for push subscribe', key.json);
    const badSub = await call('POST', '/api/push/subscribe', A.token, { subscription: { endpoint: 'x' } });
    ok(badSub.status === 400, 'invalid push subscription rejected', badSub);
    const goodSub = await call('POST', '/api/push/subscribe', A.token, {
      subscription: { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'BOr' + 'a'.repeat(80), auth: 'b'.repeat(22) } },
    });
    ok(goodSub.status === 200 || goodSub.status === 201, 'push subscription stored', goodSub);
    const mePush = await call('GET', '/api/me', A.token);
    ok(mePush.json.hasPush === true, 'account reports push enabled');

    /* ---------- music status + movies (network dependent) ---------- */
    const mstat = await call('GET', '/api/music/status', A.token);
    ok(mstat.status === 200 && mstat.json.provider === 'spotify', 'music status reports spotify provider', mstat.json);
    ok(typeof mstat.json.configured === 'boolean', 'music status reports whether Spotify credentials configured', mstat.json);
    if (!mstat.json.configured) console.log('  note Spotify token request failed from sandbox: ' + (mstat.json.error || '').slice(0, 140));
    const movies = await call('GET', '/api/movies', null);
    if (movies.status === 200) {
      ok(Array.isArray(movies.json.movies) && movies.json.movies.length > 0 && movies.json.provider === 'internet-archive', 'movies catalog loads real public-domain films', movies.json && movies.json.movies.length);
      const mv = movies.json.movies[0];
      let detail = null;
      for (const m of movies.json.movies.slice(0, 6)) {
        const d = await call('GET', '/api/movies/' + m.id, null);
        if (d.status === 200 && d.json.source) { detail = d; break; }
      }
      ok(detail && /^https:\/\/archive\.org\/download\//.test(detail.json.source), 'movie detail returns a playable Archive.org source URL', detail && detail.json.source);
    } else {
      console.log('  note movies catalog unavailable from sandbox (network): ' + movies.status + ' ' + JSON.stringify(movies.json).slice(0, 160));
    }

    /* ---------- static assets ---------- */
    const html = await fetch(base + '/');
    const htmlText = await html.text();
    ok(html.ok && htmlText.includes('manifest.webmanifest') && htmlText.includes('/js/app.js'), 'app shell served with manifest + module entry');
    const manifest = await fetch(base + '/manifest.webmanifest');
    const man = await manifest.json();
    ok(manifest.ok && man.short_name === 'SINGO' && man.icons.length >= 3, 'manifest branded SINGO with icons', man.icons && man.icons.length);
    const iconRes = await fetch(base + '/icons/icon-192.png');
    ok(iconRes.ok && iconRes.headers.get('content-type') === 'image/png', 'launcher icon PNG served');
    const sw = await fetch(base + '/sw.js');
    const swText = await sw.text();
    ok(sw.ok && swText.includes("addEventListener('push'"), 'service worker exposes push handler');
  } catch (e) {
    failures.push('unexpected error: ' + e.message);
    console.log('  FAIL unexpected: ' + e.stack);
  } finally {
    stop();
  }
  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('Failures:\n - ' + failures.join('\n - ')); process.exitCode = 1; }
}
main();
