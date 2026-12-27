'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { Server } = require('socket.io');
const webpush = require('web-push');
const cfg = require('./config');
const db = require('./db');
const { q, get, run, insert } = db;

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '8mb' }));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e6 });
const online = new Set();
const socketsByUser = new Map();

/* ------------------------------ helpers ------------------------------ */
const now = () => Date.now();
const J = (s, f) => { try { return JSON.parse(s); } catch { return f; } };
const clean = (s, n = 500) => String(s == null ? '' : s).trim().slice(0, n);
const USERNAME_RE = /^[a-z0-9._]{3,24}$/;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return salt + ':' + h;
}
function checkPassword(pw, stored) {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const calc = crypto.scryptSync(String(pw), salt, 32);
  const want = Buffer.from(h, 'hex');
  return calc.length === want.length && crypto.timingSafeEqual(calc, want);
}
function signToken(userId) {
  const body = Buffer.from(JSON.stringify({ uid: userId, iat: now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', cfg.AUTH_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const want = crypto.createHmac('sha256', cfg.AUTH_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const p = J(Buffer.from(body, 'base64url').toString(), null);
  return p && p.uid ? p.uid : null;
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, fullName: u.full_name, avatar: u.avatar || null,
    bio: u.bio || '', link: u.link || '', isPrivate: !!u.is_private, createdAt: u.created_at,
    online: online.has(u.id), lastSeen: u.last_seen || 0,
  };
}
function getUserRow(id) { return get('SELECT * FROM users WHERE id=?', [id]); }
function countsFor(userId) {
  return {
    posts: get("SELECT COUNT(*) c FROM posts WHERE user_id=? AND type='post'", [userId]).c,
    reels: get("SELECT COUNT(*) c FROM posts WHERE user_id=? AND type='reel'", [userId]).c,
    followers: get("SELECT COUNT(*) c FROM follows WHERE following_id=? AND status='accepted'", [userId]).c,
    following: get("SELECT COUNT(*) c FROM follows WHERE follower_id=? AND status='accepted'", [userId]).c,
  };
}
function followStatus(viewerId, targetId) {
  if (viewerId === targetId) return 'self';
  const r = get('SELECT status FROM follows WHERE follower_id=? AND following_id=?', [viewerId, targetId]);
  return r ? r.status : 'none';
}
function isBlockedEither(a, b) {
  return !!get('SELECT 1 x FROM blocks WHERE (user_id=? AND blocked_id=?) OR (user_id=? AND blocked_id=?)', [a, b, b, a]);
}

function parsePostRow(row, viewerId) {
  if (!row) return null;
  const user = getUserRow(row.user_id);
  const collabs = q("SELECT pc.user_id, pc.status, u.username, u.full_name, u.avatar FROM post_collabs pc JOIN users u ON u.id=pc.user_id WHERE pc.post_id=?", [row.id])
    .map((c) => ({ userId: c.user_id, status: c.status, username: c.username, fullName: c.full_name, avatar: c.avatar }));
  const tags = q('SELECT pt.user_id, pt.x, pt.y, u.username FROM post_tags pt JOIN users u ON u.id=pt.user_id WHERE pt.post_id=?', [row.id]);
  const liked = viewerId ? !!get('SELECT 1 x FROM likes WHERE user_id=? AND post_id=?', [viewerId, row.id]) : false;
  const saved = viewerId ? !!get('SELECT 1 x FROM saves WHERE user_id=? AND post_id=?', [viewerId, row.id]) : false;
  return {
    id: row.id, userId: row.user_id, type: row.type, caption: row.caption || '',
    media: J(row.media, []), thumb: row.thumb || null, duration: row.duration || 0,
    music: J(row.music, null), ai: J(row.ai, null), aiEnabled: !!row.ai_enabled,
    location: row.location || '', visibility: row.visibility || 'public', category: row.category || 'general',
    viewCount: row.view_count || 0,
    likeCount: get('SELECT COUNT(*) c FROM likes WHERE post_id=?', [row.id]).c,
    commentCount: get('SELECT COUNT(*) c FROM comments WHERE post_id=?', [row.id]).c,
    saveCount: get('SELECT COUNT(*) c FROM saves WHERE post_id=?', [row.id]).c,
    liked, saved, createdAt: row.created_at,
    user: publicUser(user), collabs, tags,
    mine: viewerId === row.user_id,
    canView: canViewPost(row, viewerId),
  };
}
function canViewPost(row, viewerId) {
  if (viewerId === row.user_id) return true;
  if (row.visibility === 'private') return false;
  const owner = getUserRow(row.user_id);
  if (!owner) return false;
  if (owner.is_private) {
    const st = followStatus(viewerId, owner.id);
    if (st !== 'accepted') {
      const collab = viewerId ? get('SELECT 1 x FROM post_collabs WHERE post_id=? AND user_id=? AND status=?', [row.id, viewerId, 'accepted']) : null;
      if (!collab) return false;
    }
  }
  return true;
}

/* ------------------------------ push ------------------------------ */
let vapid = null;
function initPush() {
  let pub = get("SELECT value FROM settings WHERE key='vapid_pub'");
  let priv = get("SELECT value FROM settings WHERE key='vapid_priv'");
  if (!pub || !priv) {
    const keys = webpush.generateVAPIDKeys();
    run("INSERT OR REPLACE INTO settings (key,value) VALUES ('vapid_pub',?)", [keys.publicKey]);
    run("INSERT OR REPLACE INTO settings (key,value) VALUES ('vapid_priv',?)", [keys.privateKey]);
    pub = { value: keys.publicKey }; priv = { value: keys.privateKey };
  }
  vapid = { publicKey: pub.value, privateKey: priv.value };
  webpush.setVapidDetails('mailto:admin@singo.app', vapid.publicKey, vapid.privateKey);
}
async function sendPush(userId, payload) {
  const subs = q('SELECT * FROM push_subscriptions WHERE user_id=?', [userId]);
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600 });
    } catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) run('DELETE FROM push_subscriptions WHERE id=?', [s.id]);
    }
  }));
}
function notify(userId, actorId, type, text, entity, pushUrl) {
  if (!userId || userId === actorId) return null;
  const id = insert('INSERT INTO notifications (user_id,actor_id,type,text,entity,created_at) VALUES (?,?,?,?,?,?)', [userId, actorId || null, type, text, JSON.stringify(entity || {}), now()]);
  const row = get('SELECT * FROM notifications WHERE id=?', [id]);
  const payload = {
    id: row.id, type: row.type, text: row.text, entity: J(row.entity, {}), read: false,
    createdAt: row.created_at, actor: actorId ? publicUser(getUserRow(actorId)) : null,
  };
  emitToUser(userId, 'notify', payload);
  sendPush(userId, { title: 'SINGO', body: text, url: pushUrl || '/', tag: type + '-' + row.id, icon: '/icons/icon-192.png', badge: '/icons/badge.png' }).catch(() => {});
  return payload;
}

function emitToUser(userId, event, data) {
  if (!userId) return;
  const set = socketsByUser.get(Number(userId));
  if (!set) return;
  for (const sid of set) { const s = io.sockets.sockets.get(sid); if (s) s.emit(event, data); }
}
function broadcastPost(postId) {
  const row = get('SELECT * FROM posts WHERE id=?', [postId]);
  if (!row) return;
  io.emit('post:update', {
    postId,
    likeCount: get('SELECT COUNT(*) c FROM likes WHERE post_id=?', [postId]).c,
    commentCount: get('SELECT COUNT(*) c FROM comments WHERE post_id=?', [postId]).c,
    saveCount: get('SELECT COUNT(*) c FROM saves WHERE post_id=?', [postId]).c,
    viewCount: row.view_count || 0,
  });
}
function notifyMentions(text, actorId, entity, url) {
  const usernames = [...new Set((String(text).match(/@([a-zA-Z0-9._]{3,24})/g) || []).map((m) => m.slice(1).toLowerCase()))];
  for (const uname of usernames) {
    const u = get('SELECT id FROM users WHERE username=?', [uname]);
    if (u && u.id !== actorId) notify(u.id, actorId, 'mention', `${getUserRow(actorId).username} mentioned you`, entity, url);
  }
}

/* ------------------------------ auth middleware ------------------------------ */
function auth(required = true) {
  return (req, res, next) => {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : (req.query.token || null);
    const uid = verifyToken(token);
    req.user = uid ? getUserRow(uid) : null;
    if (required && !req.user) return res.status(401).json({ error: 'Authentication required' });
    next();
  };
}

/* ------------------------------ uploads ------------------------------ */
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, cfg.UPLOAD_DIR),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').slice(0, 10).replace(/[^a-zA-Z0-9.]/g, '') || '.bin';
      cb(null, crypto.randomUUID() + ext);
    },
  }),
  limits: { fileSize: cfg.MAX_UPLOAD_MB * 1024 * 1024 },
});
app.use('/uploads', express.static(cfg.UPLOAD_DIR, { maxAge: '7d', fallthrough: true }));
app.use(express.static(path.join(cfg.ROOT, 'public'), { maxAge: '1h', index: false }));

/* ------------------------------ health & auth routes ------------------------------ */
const GIFTS = [
  { slug: 'rose', name: 'Bubble Rose', emoji: '🌹', rarity: 'common', animation: 'float', tier: 1, value: 1 },
  { slug: 'heart', name: 'Heart Pop', emoji: '💖', rarity: 'common', animation: 'pulse', tier: 1, value: 2 },
  { slug: 'laugh', name: 'Laugh Burst', emoji: '😂', rarity: 'common', animation: 'bounce', tier: 1, value: 2 },
  { slug: 'star', name: 'Golden Star', emoji: '⭐', rarity: 'rare', animation: 'twinkle', tier: 2, value: 5 },
  { slug: 'crown', name: 'Singo Crown', emoji: '👑', rarity: 'rare', animation: 'flip', tier: 2, value: 8 },
  { slug: 'rocket', name: 'Reel Rocket', emoji: '🚀', rarity: 'epic', animation: 'launch', tier: 3, value: 15 },
  { slug: 'diamond', name: 'Diamond Glow', emoji: '💎', rarity: 'epic', animation: 'shine', tier: 3, value: 25 },
  { slug: 'galaxy', name: 'Galaxy Bubble', emoji: '🌌', rarity: 'legendary', animation: 'orbit', tier: 4, value: 50 },
];
function seedGifts() {
  for (const g of GIFTS) {
    run('INSERT OR IGNORE INTO gifts (slug,name,emoji,rarity,animation,tier,value) VALUES (?,?,?,?,?,?,?)', [g.slug, g.name, g.emoji, g.rarity, g.animation, g.tier, g.value]);
  }
}
function grantStarterGifts(userId) {
  for (const slug of ['rose', 'heart', 'laugh', 'star', 'crown', 'rocket']) {
    run('UPDATE gift_inventory SET count=count+3 WHERE user_id=? AND gift_slug=?', [userId, slug]);
    if (!get('SELECT 1 x FROM gift_inventory WHERE user_id=? AND gift_slug=?', [userId, slug])) {
      run('INSERT INTO gift_inventory (user_id,gift_slug,count) VALUES (?,?,3)', [userId, slug]);
    }
  }
}

app.get('/api/health', (req, res) => res.json({ ok: true, name: 'SINGO', time: now() }));

app.get('/api/auth/username', (req, res) => {
  const u = clean(req.query.u, 30).toLowerCase();
  const valid = USERNAME_RE.test(u);
  const taken = valid ? !!get('SELECT 1 x FROM users WHERE username=?', [u]) : false;
  const suggestions = [];
  const base = (u.replace(/[^a-z0-9._]/g, '') || 'singo').slice(0, 16);
  for (const suffix of [Math.floor(Math.random() * 90 + 10), Math.floor(Math.random() * 900 + 100), '_singo']) {
    const cand = (base + suffix).slice(0, 24);
    if (USERNAME_RE.test(cand) && !get('SELECT 1 x FROM users WHERE username=?', [cand])) suggestions.push(cand);
    if (suggestions.length >= 3) break;
  }
  res.json({ available: valid && !taken, valid, suggestions });
});

app.post('/api/auth/register', (req, res) => {
  const b = req.body || {};
  const fullName = clean(b.fullName, 60);
  const username = clean(b.username, 30).toLowerCase();
  const password = String(b.password || '');
  if (!fullName) return res.status(400).json({ error: 'Full name is required' });
  if (!USERNAME_RE.test(username)) return res.status(400).json({ error: 'Username must be 3-24 letters, numbers, dot or underscore' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (!b.ageOk) return res.status(400).json({ error: 'You must confirm you are 13 years or older' });
  if (get('SELECT 1 x FROM users WHERE username=?', [username])) return res.status(409).json({ error: 'Username already taken' });
  const id = insert('INSERT INTO users (full_name,username,email,phone,country_code,password_hash,avatar,bio,created_at,last_seen) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [fullName, username, clean(b.email, 120) || null, clean(b.phone, 20) || null, clean(b.countryCode, 6) || null, hashPassword(password), clean(b.avatar, 500) || null, '', now(), now()]);
  grantStarterGifts(id);
  const token = signToken(id);
  res.json({ token, user: publicUser(getUserRow(id)) });
});

app.post('/api/auth/login', (req, res) => {
  const username = clean(req.body && req.body.username, 30).toLowerCase();
  const password = String((req.body && req.body.password) || '');
  const u = get('SELECT * FROM users WHERE username=?', [username]);
  if (!u || !checkPassword(password, u.password_hash)) return res.status(401).json({ error: 'Invalid username or password' });
  run('UPDATE users SET last_seen=? WHERE id=?', [now(), u.id]);
  res.json({ token: signToken(u.id), user: publicUser(u) });
});

/* ------------------------------ profile / social ------------------------------ */
app.get('/api/me', auth(), (req, res) => {
  res.json({ user: publicUser(req.user), counts: countsFor(req.user.id), hasPush: get('SELECT COUNT(*) c FROM push_subscriptions WHERE user_id=?', [req.user.id]).c > 0 });
});

app.patch('/api/me', auth(), (req, res) => {
  const b = req.body || {};
  run('UPDATE users SET full_name=?, bio=?, link=?, is_private=?, avatar=? WHERE id=?', [
    clean(b.fullName ?? req.user.full_name, 60) || req.user.full_name,
    clean(b.bio ?? req.user.bio, 300), clean(b.link ?? req.user.link, 200),
    b.isPrivate !== undefined ? (b.isPrivate ? 1 : 0) : req.user.is_private,
    b.avatar !== undefined ? (clean(b.avatar, 500) || null) : req.user.avatar,
    req.user.id,
  ]);
  res.json({ user: publicUser(getUserRow(req.user.id)) });
});

app.get('/api/users/suggestions', auth(), (req, res) => {
  const rows = q(`SELECT u.*, (SELECT COUNT(*) FROM follows f WHERE f.following_id=u.id AND f.status='accepted') followers
    FROM users u WHERE u.id != ? AND u.id NOT IN (SELECT following_id FROM follows WHERE follower_id=?)
    AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE user_id=?) ORDER BY followers DESC, u.created_at DESC LIMIT 12`, [req.user.id, req.user.id, req.user.id]);
  res.json({ users: rows.map(publicUser) });
});

app.get('/api/users/:username', auth(false), (req, res) => {
  const u = get('SELECT * FROM users WHERE username=?', [String(req.params.username).toLowerCase()]);
  if (!u) return res.status(404).json({ error: 'User not found' });
  const viewer = req.user ? req.user.id : null;
  if (viewer && isBlockedEither(viewer, u.id)) return res.status(404).json({ error: 'User not found' });
  const st = viewer ? followStatus(viewer, u.id) : 'none';
  let posts = [];
  if (canViewPost({ user_id: u.id, visibility: 'public' }, viewer) || st === 'accepted' || viewer === u.id) {
    posts = q('SELECT * FROM posts WHERE user_id=? AND (visibility != ? OR user_id=?) ORDER BY created_at DESC LIMIT 60', [u.id, 'private', viewer || 0])
      .map((r) => parsePostRow(r, viewer));
    posts = posts.filter((p) => p.canView);
  }
  const tagged = viewer ? q('SELECT p.* FROM posts p JOIN post_tags pt ON pt.post_id=p.id WHERE pt.user_id=? ORDER BY p.created_at DESC LIMIT 30', [u.id]).map((r) => parsePostRow(r, viewer)).filter((p) => p && p.canView) : [];
  res.json({
    user: publicUser(u), counts: countsFor(u.id), followStatus: st,
    isBlocked: viewer ? !!get('SELECT 1 x FROM blocks WHERE user_id=? AND blocked_id=?', [viewer, u.id]) : false,
    privateLocked: u.is_private && st !== 'accepted' && viewer !== u.id,
    posts, tagged,
  });
});

app.post('/api/users/:id/follow', auth(), (req, res) => {
  const targetId = Number(req.params.id);
  const target = getUserRow(targetId);
  if (!target || targetId === req.user.id) return res.status(400).json({ error: 'Cannot follow this user' });
  const existing = get('SELECT * FROM follows WHERE follower_id=? AND following_id=?', [req.user.id, targetId]);
  if (existing) {
    run('DELETE FROM follows WHERE follower_id=? AND following_id=?', [req.user.id, targetId]);
    return res.json({ following: false, status: 'none', followers: countsFor(targetId).followers });
  }
  const status = target.is_private ? 'pending' : 'accepted';
  run('INSERT INTO follows (follower_id,following_id,status,created_at) VALUES (?,?,?,?)', [req.user.id, targetId, status, now()]);
  if (status === 'accepted') {
    notify(targetId, req.user.id, 'follow', `${req.user.username} started following you`, { userId: req.user.id }, '/u/' + req.user.username);
  } else {
    notify(targetId, req.user.id, 'follow_request', `${req.user.username} requested to follow you`, { userId: req.user.id }, '/activity');
  }
  emitToUser(targetId, 'follow:update', { userId: req.user.id, status, followers: countsFor(targetId).followers });
  res.json({ following: true, status, followers: countsFor(targetId).followers });
});

app.get('/api/follow-requests', auth(), (req, res) => {
  const rows = q("SELECT u.*, f.created_at req_at FROM follows f JOIN users u ON u.id=f.follower_id WHERE f.following_id=? AND f.status='pending' ORDER BY f.created_at DESC", [req.user.id]);
  res.json({ requests: rows.map((r) => ({ ...publicUser(r), requestedAt: r.req_at })) });
});

app.post('/api/follow-requests/:followerId/:action', auth(), (req, res) => {
  const fid = Number(req.params.followerId);
  const action = req.params.action;
  const row = get("SELECT * FROM follows WHERE follower_id=? AND following_id=? AND status='pending'", [fid, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Request not found' });
  if (action === 'accept') {
    run("UPDATE follows SET status='accepted' WHERE follower_id=? AND following_id=?", [fid, req.user.id]);
    notify(fid, req.user.id, 'follow', `${req.user.username} accepted your follow request`, { userId: req.user.id }, '/u/' + req.user.username);
  } else {
    run('DELETE FROM follows WHERE follower_id=? AND following_id=?', [fid, req.user.id]);
  }
  res.json({ ok: true });
});

app.delete('/api/users/:id/follower', auth(), (req, res) => {
  run('DELETE FROM follows WHERE follower_id=? AND following_id=?', [Number(req.params.id), req.user.id]);
  res.json({ ok: true });
});

app.post('/api/users/:id/block', auth(), (req, res) => {
  const targetId = Number(req.params.id);
  if (targetId === req.user.id) return res.status(400).json({ error: 'Cannot block yourself' });
  if (get('SELECT 1 x FROM blocks WHERE user_id=? AND blocked_id=?', [req.user.id, targetId])) {
    run('DELETE FROM blocks WHERE user_id=? AND blocked_id=?', [req.user.id, targetId]);
    return res.json({ blocked: false });
  }
  run('INSERT INTO blocks (user_id,blocked_id,created_at) VALUES (?,?,?)', [req.user.id, targetId, now()]);
  run('DELETE FROM follows WHERE (follower_id=? AND following_id=?) OR (follower_id=? AND following_id=?)', [req.user.id, targetId, targetId, req.user.id]);
  res.json({ blocked: true });
});

app.get('/api/users/:id/:list', auth(), (req, res) => {
  const id = Number(req.params.id);
  const list = req.params.list;
  if (!['followers', 'following'].includes(list)) return res.status(404).json({ error: 'Not found' });
  const rows = list === 'followers'
    ? q("SELECT u.* FROM follows f JOIN users u ON u.id=f.follower_id WHERE f.following_id=? AND f.status='accepted' ORDER BY f.created_at DESC", [id])
    : q("SELECT u.* FROM follows f JOIN users u ON u.id=f.following_id WHERE f.follower_id=? AND f.status='accepted' ORDER BY f.created_at DESC", [id]);
  res.json({ users: rows.map((u) => ({ ...publicUser(u), followStatus: followStatus(req.user.id, u.id) })) });
});

/* ------------------------------ uploads route ------------------------------ */
app.post('/api/upload', auth(), upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  res.json({
    url: '/uploads/' + req.file.filename, name: clean(req.file.originalname, 120),
    size: req.file.size, mime: req.file.mimetype,
  });
});
app.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `File exceeds ${cfg.MAX_UPLOAD_MB}MB` });
  if (err) return res.status(400).json({ error: err.message || 'Upload error' });
  next();
});

/* ------------------------------ posts & reels ------------------------------ */
function mediaTypeFromMime(mime) {
  if (/^image\//.test(mime)) return 'image';
  if (/^video\//.test(mime)) return 'video';
  if (/^audio\//.test(mime)) return 'audio';
  return 'file';
}
function validateMedia(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, 10).map((m) => ({
    url: clean(m && m.url, 400), type: m && m.type ? clean(m.type, 10) : mediaTypeFromMime(m && m.mime || ''),
    width: Number(m && m.width) || 0, height: Number(m && m.height) || 0,
    thumb: clean(m && m.thumb, 400) || null, alt: clean(m && m.alt, 160),
  })).filter((m) => m.url && m.url.startsWith('/uploads/'));
}

app.post('/api/posts', auth(), (req, res) => {
  const b = req.body || {};
  const type = b.type === 'reel' ? 'reel' : 'post';
  const media = validateMedia(b.media);
  if (!media.length) return res.status(400).json({ error: 'At least one media file is required' });
  const caption = clean(b.caption, 2200);
  const music = b.music && b.music.url ? {
    url: clean(b.music.url, 500), title: clean(b.music.title, 120), artist: clean(b.music.artist, 120),
    artwork: clean(b.music.artwork, 400) || null, start: Math.max(0, Number(b.music.start) || 0),
    end: Number(b.music.end) || 0, spotifyId: clean(b.music.spotifyId, 80) || null,
  } : null;
  const ai = b.ai && typeof b.ai === 'object' ? b.ai : null;
  const category = ai && ai.category ? clean(ai.category, 30) : 'general';
  const visibility = b.visibility === 'private' ? 'private' : 'public';
  const id = insert('INSERT INTO posts (user_id,type,caption,media,thumb,duration,music,ai,ai_enabled,location,visibility,category,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [req.user.id, type, caption, JSON.stringify(media), media[0].thumb || null, Number(b.duration) || 0,
      music ? JSON.stringify(music) : null, ai ? JSON.stringify(ai) : null, ai && ai.disabled ? 0 : 1,
      clean(b.location, 120) || null, visibility, category, now()]);
  for (const uid of (Array.isArray(b.collabs) ? b.collabs : []).slice(0, 5)) {
    const cid = Number(uid);
    if (cid && cid !== req.user.id && getUserRow(cid) && !get('SELECT 1 x FROM post_collabs WHERE post_id=? AND user_id=?', [id, cid])) {
      run('INSERT INTO post_collabs (post_id,user_id,status,created_at) VALUES (?,?,?,?)', [id, cid, 'pending', now()]);
      notify(cid, req.user.id, 'collab', `${req.user.username} invited you to collaborate on a ${type}`, { postId: id }, '/reels?id=' + id);
    }
  }
  for (const t of (Array.isArray(b.tags) ? b.tags : []).slice(0, 10)) {
    const tid = Number(t && t.userId);
    if (tid && getUserRow(tid)) {
      run('INSERT OR IGNORE INTO post_tags (post_id,user_id,x,y) VALUES (?,?,?,?)', [id, tid, Number(t.x) || 0.5, Number(t.y) || 0.5]);
      notify(tid, req.user.id, 'tag', `${req.user.username} tagged you in a ${type}`, { postId: id }, '/?post=' + id);
    }
  }
  if (caption) notifyMentions(caption, req.user.id, { postId: id }, '/?post=' + id);
  const row = get('SELECT * FROM posts WHERE id=?', [id]);
  io.emit('post:new', { postId: id, type, userId: req.user.id });
  res.json({ post: parsePostRow(row, req.user.id) });
});

app.get('/api/posts/:id', auth(false), (req, res) => {
  const row = get('SELECT * FROM posts WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const viewer = req.user ? req.user.id : null;
  if (viewer && isBlockedEither(viewer, row.user_id)) return res.status(404).json({ error: 'Not found' });
  const p = parsePostRow(row, viewer);
  if (!p.canView) return res.status(403).json({ error: 'Private account' });
  res.json({ post: p });
});

app.delete('/api/posts/:id', auth(), (req, res) => {
  const row = get('SELECT * FROM posts WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: 'Not allowed' });
  for (const t of ['likes', 'saves', 'comments', 'post_collabs', 'post_tags', 'post_views', 'watch_events']) run(`DELETE FROM ${t} WHERE post_id=?`, [row.id]);
  run('DELETE FROM posts WHERE id=?', [row.id]);
  io.emit('post:delete', { postId: row.id });
  res.json({ ok: true });
});

app.post('/api/posts/:id/like', auth(), (req, res) => {
  const row = get('SELECT * FROM posts WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const p = parsePostRow(row, req.user.id);
  if (!p.canView) return res.status(403).json({ error: 'Private account' });
  const ex = get('SELECT 1 x FROM likes WHERE user_id=? AND post_id=?', [req.user.id, row.id]);
  if (ex) run('DELETE FROM likes WHERE user_id=? AND post_id=?', [req.user.id, row.id]);
  else {
    run('INSERT INTO likes (user_id,post_id,created_at) VALUES (?,?,?)', [req.user.id, row.id, now()]);
    insert('INSERT INTO watch_events (user_id,post_id,liked,shared,saved,category,created_at) VALUES (?,?,1,0,0,?,?)', [req.user.id, row.id, row.category, now()]);
    notify(row.user_id, req.user.id, 'like', `${req.user.username} liked your ${row.type}`, { postId: row.id }, (row.type === 'reel' ? '/reels?id=' : '/?post=') + row.id);
  }
  broadcastPost(row.id);
  const likeCount = get('SELECT COUNT(*) c FROM likes WHERE post_id=?', [row.id]).c;
  res.json({ liked: !ex, likeCount });
});

app.post('/api/posts/:id/save', auth(), (req, res) => {
  const row = get('SELECT * FROM posts WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const p = parsePostRow(row, req.user.id);
  if (!p.canView) return res.status(403).json({ error: 'Private account' });
  const ex = get('SELECT 1 x FROM saves WHERE user_id=? AND post_id=?', [req.user.id, row.id]);
  if (ex) run('DELETE FROM saves WHERE user_id=? AND post_id=?', [req.user.id, row.id]);
  else {
    run('INSERT INTO saves (user_id,post_id,created_at) VALUES (?,?,?)', [req.user.id, row.id, now()]);
    insert('INSERT INTO watch_events (user_id,post_id,liked,shared,saved,category,created_at) VALUES (?,?,0,0,1,?,?)', [req.user.id, row.id, row.category, now()]);
  }
  broadcastPost(row.id);
  res.json({ saved: !ex, saveCount: get('SELECT COUNT(*) c FROM saves WHERE post_id=?', [row.id]).c });
});

app.post('/api/posts/:id/share', auth(), (req, res) => {
  const row = get('SELECT * FROM posts WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  insert('INSERT INTO watch_events (user_id,post_id,liked,shared,saved,category,created_at) VALUES (?,?,0,1,0,?,?)', [req.user.id, row.id, row.category, now()]);
  res.json({ ok: true });
});

app.post('/api/posts/:id/view', auth(false), (req, res) => {
  const row = get('SELECT * FROM posts WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const viewer = req.user ? req.user.id : null;
  if (!canViewPost(row, viewer)) return res.status(403).json({ error: 'Private account' });
  const watchMs = Math.max(0, Number(req.body && req.body.watchMs) || 0);
  const durationMs = Math.max(0, Number(req.body && req.body.durationMs) || 0);
  const completed = req.body && req.body.completed ? 1 : 0;
  const skipped = req.body && req.body.skipped ? 1 : 0;
  if (viewer) {
    const wasNew = !get('SELECT 1 x FROM post_views WHERE post_id=? AND user_id=?', [row.id, viewer]);
    run('INSERT OR IGNORE INTO post_views (post_id,user_id,created_at) VALUES (?,?,?)', [row.id, viewer, now()]);
    if (wasNew) run('UPDATE posts SET view_count=view_count+1 WHERE id=?', [row.id]);
    insert('INSERT INTO watch_events (user_id,post_id,watch_ms,duration_ms,completed,skipped,category,created_at) VALUES (?,?,?,?,?,?,?,?)', [viewer, row.id, watchMs, durationMs, completed, skipped, row.category, now()]);
    if (skipped) run('INSERT OR IGNORE INTO watch_events (user_id,post_id,skipped,category,created_at) VALUES (?,?,1,?,?)', [viewer, row.id, row.category, now()]);
  } else {
    run('UPDATE posts SET view_count=view_count+1 WHERE id=?', [row.id]);
  }
  res.json({ viewCount: get('SELECT view_count FROM posts WHERE id=?', [row.id]).view_count });
});

app.patch('/api/posts/:id/ai', auth(), (req, res) => {
  const row = get('SELECT * FROM posts WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: 'Not allowed' });
  const b = req.body || {};
  run('UPDATE posts SET ai=?, ai_enabled=? WHERE id=?', [b.ai ? JSON.stringify(b.ai) : row.ai, b.ai && b.ai.disabled ? 0 : 1, row.id]);
  res.json({ post: parsePostRow(get('SELECT * FROM posts WHERE id=?', [row.id]), req.user.id) });
});

/* comments */
app.get('/api/posts/:id/comments', auth(false), (req, res) => {
  const post = get('SELECT * FROM posts WHERE id=?', [Number(req.params.id)]);
  if (!post) return res.status(404).json({ error: 'Not found' });
  if (!canViewPost(post, req.user ? req.user.id : null)) return res.status(403).json({ error: 'Private account' });
  const viewer = req.user ? req.user.id : null;
  const rows = q('SELECT c.*, u.username, u.full_name, u.avatar FROM comments c JOIN users u ON u.id=c.user_id WHERE c.post_id=? ORDER BY c.pinned DESC, c.created_at ASC', [post.id]);
  const comments = rows.map((c) => ({
    id: c.id, postId: c.post_id, userId: c.user_id, username: c.username, fullName: c.full_name, avatar: c.avatar,
    parentId: c.parent_id, text: c.text, pinned: !!c.pinned, createdAt: c.created_at,
    likeCount: get('SELECT COUNT(*) c FROM comment_likes WHERE comment_id=?', [c.id]).c,
    liked: viewer ? !!get('SELECT 1 x FROM comment_likes WHERE user_id=? AND comment_id=?', [viewer, c.id]) : false,
    mine: viewer === c.user_id,
  }));
  res.json({ comments });
});

app.post('/api/posts/:id/comments', auth(), (req, res) => {
  const post = get('SELECT * FROM posts WHERE id=?', [Number(req.params.id)]);
  if (!post) return res.status(404).json({ error: 'Not found' });
  if (!canViewPost(post, req.user.id)) return res.status(403).json({ error: 'Private account' });
  const text = clean(req.body && req.body.text, 1000);
  if (!text) return res.status(400).json({ error: 'Comment cannot be empty' });
  const parentId = req.body.parentId ? Number(req.body.parentId) : null;
  const id = insert('INSERT INTO comments (post_id,user_id,parent_id,text,created_at) VALUES (?,?,?,?,?)', [post.id, req.user.id, parentId, text, now()]);
  if (parentId) {
    const parent = get('SELECT * FROM comments WHERE id=?', [parentId]);
    if (parent && parent.user_id !== req.user.id) {
      notify(parent.user_id, req.user.id, 'reply', `${req.user.username} replied to your comment`, { postId: post.id, commentId: id }, (post.type === 'reel' ? '/reels?id=' : '/?post=') + post.id);
    }
  }
  notify(post.user_id, req.user.id, 'comment', `${req.user.username} commented on your ${post.type}`, { postId: post.id, commentId: id }, (post.type === 'reel' ? '/reels?id=' : '/?post=') + post.id);
  notifyMentions(text, req.user.id, { postId: post.id, commentId: id }, '/?post=' + post.id);
  broadcastPost(post.id);
  res.json({ ok: true, id });
});

app.post('/api/comments/:id/like', auth(), (req, res) => {
  const id = Number(req.params.id);
  const ex = get('SELECT 1 x FROM comment_likes WHERE user_id=? AND comment_id=?', [req.user.id, id]);
  if (ex) run('DELETE FROM comment_likes WHERE user_id=? AND comment_id=?', [req.user.id, id]);
  else run('INSERT INTO comment_likes (user_id,comment_id) VALUES (?,?)', [req.user.id, id]);
  const c = get('SELECT * FROM comments WHERE id=?', [id]);
  if (c) broadcastPost(c.post_id);
  res.json({ liked: !ex, likeCount: get('SELECT COUNT(*) c FROM comment_likes WHERE comment_id=?', [id]).c });
});

app.delete('/api/comments/:id', auth(), (req, res) => {
  const c = get('SELECT * FROM comments WHERE id=?', [Number(req.params.id)]);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const post = get('SELECT user_id FROM posts WHERE id=?', [c.post_id]);
  if (c.user_id !== req.user.id && (!post || post.user_id !== req.user.id)) return res.status(403).json({ error: 'Not allowed' });
  run('DELETE FROM comment_likes WHERE comment_id=?', [c.id]);
  run('DELETE FROM comments WHERE id=? OR parent_id=?', [c.id, c.id]);
  broadcastPost(c.post_id);
  res.json({ ok: true });
});

app.post('/api/comments/:id/pin', auth(), (req, res) => {
  const c = get('SELECT * FROM comments WHERE id=?', [Number(req.params.id)]);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const post = get('SELECT user_id FROM posts WHERE id=?', [c.post_id]);
  if (!post || post.user_id !== req.user.id) return res.status(403).json({ error: 'Only the creator can pin' });
  const pin = c.pinned ? 0 : 1;
  if (pin) run('UPDATE comments SET pinned=0 WHERE post_id=?', [c.post_id]);
  run('UPDATE comments SET pinned=? WHERE id=?', [pin, c.id]);
  res.json({ pinned: !!pin });
});

/* collabs */
app.post('/api/collabs/:postId/:action', auth(), (req, res) => {
  const postId = Number(req.params.postId);
  const row = get('SELECT * FROM post_collabs WHERE post_id=? AND user_id=?', [postId, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Invite not found' });
  if (req.params.action === 'accept') {
    run("UPDATE post_collabs SET status='accepted' WHERE post_id=? AND user_id=?", [postId, req.user.id]);
    const post = get('SELECT * FROM posts WHERE id=?', [postId]);
    if (post) notify(post.user_id, req.user.id, 'collab', `${req.user.username} joined your collab`, { postId }, '/reels?id=' + postId);
  } else {
    run('DELETE FROM post_collabs WHERE post_id=? AND user_id=?', [postId, req.user.id]);
  }
  res.json({ ok: true });
});

/* ------------------------------ feed & recommendations ------------------------------ */
function userAffinity(userId) {
  const rows = q('SELECT category, AVG(CASE WHEN duration_ms>0 THEN MIN(CAST(watch_ms AS REAL)/duration_ms,1.0) ELSE 0 END) avg_watch, SUM(completed) comp, SUM(skipped) skip, SUM(liked) likes, SUM(saved) saves, COUNT(*) n FROM watch_events WHERE user_id=? AND created_at>? GROUP BY category', [userId, now() - 30 * 864e5]);
  const aff = {};
  let total = 0;
  for (const r of rows) {
    const s = (r.avg_watch || 0) * 1.2 + (r.comp || 0) * 0.5 + (r.likes || 0) * 1.5 + (r.saves || 0) * 2 - (r.skip || 0) * 0.8;
    const v = Math.max(0, s) / Math.max(1, r.n);
    aff[r.category || 'general'] = v; total += v;
  }
  for (const k of Object.keys(aff)) aff[k] = total > 0 ? aff[k] / total : 0;
  return aff;
}

app.get('/api/feed', auth(false), (req, res) => {
  const viewer = req.user ? req.user.id : null;
  const limit = Math.min(40, Math.max(1, Number(req.query.limit) || 10));
  const exclude = new Set(String(req.query.exclude || '').split(',').map(Number).filter(Boolean));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const touched = q('SELECT post_id, MAX(created_at) t FROM post_views WHERE user_id=? GROUP BY post_id', [viewer || 0]);
  const seenMap = new Map(touched.map((r) => [r.post_id, r.t]));
  const rows = q("SELECT * FROM posts WHERE visibility='public' ORDER BY created_at DESC LIMIT 400");
  const following = new Set(viewer ? q("SELECT following_id FROM follows WHERE follower_id=? AND status='accepted'", [viewer]).map((r) => r.following_id) : []);
  const aff = viewer ? userAffinity(viewer) : {};
  const authorCounts = new Map();
  const authorSkip = new Map();
  if (viewer) {
    for (const r of q('SELECT p.user_id, COUNT(*) c FROM watch_events w JOIN posts p ON p.id=w.post_id WHERE w.user_id=? AND w.skipped=1 GROUP BY p.user_id', [viewer])) authorSkip.set(r.user_id, r.c);
  }
  const scored = [];
  for (const row of rows) {
    if (viewer && isBlockedEither(viewer, row.user_id)) continue;
    if (exclude.has(row.id)) continue;
    if (row.visibility === 'private' && row.user_id !== viewer) continue;
    if (!authorCounts.has(row.user_id)) authorCounts.set(row.user_id, get('SELECT COUNT(*) c FROM posts WHERE user_id=?', [row.user_id]).c);
    const liked = viewer ? !!get('SELECT 1 x FROM likes WHERE user_id=? AND post_id=?', [viewer, row.id]) : false;
    const saved = viewer ? !!get('SELECT 1 x FROM saves WHERE user_id=? AND post_id=?', [viewer, row.id]) : false;
    const likeCount = get('SELECT COUNT(*) c FROM likes WHERE post_id=?', [row.id]).c;
    const commentCount = get('SELECT COUNT(*) c FROM comments WHERE post_id=?', [row.id]).c;
    const hours = (now() - row.created_at) / 36e5;
    let score = 0;
    score += (following.has(row.user_id) || row.user_id === viewer ? 22 : 0);
    score += Math.exp(-hours / 72) * 26; // recency
    const rate = (likeCount * 2 + commentCount * 3) / Math.max(12, row.view_count || 0);
    score += Math.min(18, rate * 30);
    score += (aff[row.category] || 0) * 24;
    score += aff[row.category] ? 0 : 4; // discovery of untried categories
    if (authorCounts.get(row.user_id) < 3) score += 14; // new creator boost
    score -= Math.min(12, (authorSkip.get(row.user_id) || 0) * 1.5);
    if (viewer && seenMap.has(row.id)) score -= 18; // don't repeat watched content
    if (liked || saved) score -= 40;
    if (row.type === 'reel' && req.query.type === 'reel') score += 6;
    if (req.query.type === 'post' && row.type !== 'post') score -= 40;
    score += Math.random() * 5; // controlled exploration
    scored.push({ row, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const page = scored.slice(offset, offset + limit);
  // simple diversity: avoid three in a row from same author
  const out = [];
  let runAuthor = null, runLen = 0;
  for (const s of page) {
    if (s.row.user_id === runAuthor && runLen >= 2) continue;
    if (s.row.user_id === runAuthor) runLen++; else { runAuthor = s.row.user_id; runLen = 1; }
    out.push(parsePostRow(s.row, viewer));
  }
  res.json({ posts: out, hasMore: scored.length > offset + limit, nextOffset: offset + out.length });
});

app.get('/api/users/:id/posts/:kind', auth(), (req, res) => {
  const id = Number(req.params.id);
  const kind = req.params.kind;
  let rows;
  if (kind === 'reel') rows = q("SELECT * FROM posts WHERE user_id=? AND type='reel' ORDER BY created_at DESC LIMIT 60", [id]);
  else if (kind === 'post') rows = q("SELECT * FROM posts WHERE user_id=? AND type='post' ORDER BY created_at DESC LIMIT 60", [id]);
  else if (kind === 'tagged') rows = q('SELECT p.* FROM posts p JOIN post_tags pt ON pt.post_id=p.id WHERE pt.user_id=? ORDER BY p.created_at DESC LIMIT 60', [id]);
  else if (kind === 'saved') rows = q('SELECT p.* FROM posts p JOIN saves s ON s.post_id=p.id WHERE s.user_id=? ORDER BY s.created_at DESC LIMIT 60', [id]);
  else return res.status(400).json({ error: 'Invalid kind' });
  res.json({ posts: rows.map((r) => parsePostRow(r, req.user.id)).filter((p) => p && p.canView) });
});

app.get('/api/creators/analytics', auth(), (req, res) => {
  const uid = req.user.id;
  const totalViews = get('SELECT COALESCE(SUM(view_count),0) v FROM posts WHERE user_id=?', [uid]).v;
  const likes = get('SELECT COUNT(*) c FROM likes l JOIN posts p ON p.id=l.post_id WHERE p.user_id=?', [uid]).c;
  const comments = get('SELECT COUNT(*) c FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.user_id=?', [uid]).c;
  const shares = get('SELECT COUNT(*) c FROM watch_events w JOIN posts p ON p.id=w.post_id WHERE p.user_id=? AND w.shared=1', [uid]).c;
  const saves = get('SELECT COUNT(*) c FROM saves s JOIN posts p ON p.id=s.post_id WHERE p.user_id=?', [uid]).c;
  const avgCompletion = get('SELECT COALESCE(AVG(CASE WHEN duration_ms>0 THEN MIN(CAST(watch_ms AS REAL)/duration_ms,1.0) ELSE 0 END),0) a FROM watch_events w JOIN posts p ON p.id=w.post_id WHERE p.user_id=?', [uid]).a;
  const top = q('SELECT * FROM posts WHERE user_id=? ORDER BY view_count DESC LIMIT 5', [uid]).map((r) => parsePostRow(r, uid));
  const daily = q("SELECT CAST((created_at/86400000) AS INTEGER) d, COUNT(*) c FROM watch_events GROUP BY d ORDER BY d DESC LIMIT 7");
  res.json({
    totals: { views: totalViews, likes, comments, shares, saves, followers: countsFor(uid).followers, avgCompletion },
    engagementRate: totalViews > 0 ? (likes + comments + saves) / totalViews : 0,
    topPosts: top, daily,
  });
});

/* ------------------------------ stories ------------------------------ */
app.post('/api/stories', auth(), (req, res) => {
  const b = req.body || {};
  const media = validateMedia(b.media);
  const type = ['image', 'video', 'text'].includes(b.type) ? b.type : (media[0] ? media[0].type : 'text');
  const text = clean(b.text, 300);
  if (!media.length && !text) return res.status(400).json({ error: 'Add media or text to your story' });
  const music = b.music && b.music.url ? { url: clean(b.music.url, 500), title: clean(b.music.title, 120), artist: clean(b.music.artist, 120), artwork: clean(b.music.artwork, 400) || null, start: Number(b.music.start) || 0 } : null;
  const id = insert('INSERT INTO stories (user_id,type,media,text,music,expires_at,created_at) VALUES (?,?,?,?,?,?,?)',
    [req.user.id, type, JSON.stringify(media), text, music ? JSON.stringify(music) : null, now() + 24 * 3600 * 1000, now()]);
  const followers = q("SELECT follower_id FROM follows WHERE following_id=? AND status='accepted'", [req.user.id]);
  for (const f of followers) emitToUser(f.follower_id, 'story:new', { storyId: id, userId: req.user.id });
  res.json({ story: storyView(get('SELECT * FROM stories WHERE id=?', [id]), req.user.id, true) });
});

function storyView(row, viewerId, own) {
  const unlocked = own || followStatus(viewerId, row.user_id) === 'accepted' || !getUserRow(row.user_id).is_private;
  return {
    id: row.id, userId: row.user_id, type: row.type, media: J(row.media, []), text: row.text || '',
    music: J(row.music, null), createdAt: row.created_at, expiresAt: row.expires_at,
    liked: viewerId ? !!get('SELECT 1 x FROM story_likes WHERE story_id=? AND user_id=?', [row.id, viewerId]) : false,
    likeCount: get('SELECT COUNT(*) c FROM story_likes WHERE story_id=?', [row.id]).c,
    likeEmoji: (viewerId && (get('SELECT emoji FROM story_likes WHERE story_id=? AND user_id=?', [row.id, viewerId]) || {}).emoji) || null,
    viewCount: get('SELECT COUNT(*) c FROM story_views WHERE story_id=?', [row.id]).c,
    viewed: viewerId ? !!get('SELECT 1 x FROM story_views WHERE story_id=? AND user_id=?', [row.id, viewerId]) : false,
    locked: !unlocked,
  };
}

app.get('/api/stories', auth(), (req, res) => {
  const uid = req.user.id;
  const rows = q('SELECT * FROM stories WHERE expires_at>? ORDER BY created_at DESC LIMIT 200', [now()]);
  const byUser = new Map();
  for (const row of rows) {
    if (row.user_id !== uid && isBlockedEither(uid, row.user_id)) continue;
    if (row.user_id !== uid) {
      const st = followStatus(uid, row.user_id);
      const owner = getUserRow(row.user_id);
      if (owner.is_private && st !== 'accepted') continue;
    }
    const sv = storyView(row, uid, row.user_id === uid);
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, { user: publicUser(getUserRow(row.user_id)), stories: [], mine: row.user_id === uid });
    byUser.get(row.user_id).stories.push(sv);
  }
  const groups = [...byUser.values()].map((g) => ({ ...g, stories: g.stories.reverse(), allViewed: g.stories.every((s) => s.viewed || s.userId === uid) }));
  groups.sort((a, b) => (b.mine ? 1 : 0) - (a.mine ? 1 : 0) || (Number(a.allViewed) - Number(b.allViewed)));
  res.json({ groups });
});

app.post('/api/stories/:id/view', auth(), (req, res) => {
  const row = get('SELECT * FROM stories WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Story expired' });
  run('INSERT OR IGNORE INTO story_views (story_id,user_id,created_at) VALUES (?,?,?)', [row.id, req.user.id, now()]);
  res.json({ viewCount: get('SELECT COUNT(*) c FROM story_views WHERE story_id=?', [row.id]).c });
});

app.get('/api/stories/:id/viewers', auth(), (req, res) => {
  const row = get('SELECT * FROM stories WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: 'Not allowed' });
  const viewers = q('SELECT u.*, sv.created_at viewed_at FROM story_views sv JOIN users u ON u.id=sv.user_id WHERE sv.story_id=? ORDER BY sv.created_at DESC', [row.id]);
  res.json({ viewers: viewers.map((v) => ({ ...publicUser(v), viewedAt: v.viewed_at })) });
});

app.post('/api/stories/:id/react', auth(), (req, res) => {
  const row = get('SELECT * FROM stories WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Story expired' });
  const emoji = clean((req.body && req.body.emoji) || '❤️', 8);
  const ex = get('SELECT emoji FROM story_likes WHERE story_id=? AND user_id=?', [row.id, req.user.id]);
  if (ex && ex.emoji === emoji) run('DELETE FROM story_likes WHERE story_id=? AND user_id=?', [row.id, req.user.id]);
  else run('INSERT OR REPLACE INTO story_likes (story_id,user_id,emoji) VALUES (?,?,?)', [row.id, req.user.id, emoji]);
  notify(row.user_id, req.user.id, 'story_like', `${req.user.username} reacted ${emoji} to your story`, { storyId: row.id }, '/stories/' + row.id);
  res.json({ ok: true, emoji: ex && ex.emoji === emoji ? null : emoji });
});

app.post('/api/stories/:id/reply', auth(), (req, res) => {
  const row = get('SELECT * FROM stories WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Story expired' });
  const text = clean(req.body && req.body.text, 500);
  if (!text) return res.status(400).json({ error: 'Reply is empty' });
  if (row.user_id === req.user.id) return res.status(400).json({ error: 'Cannot reply to your own story' });
  const conv = ensureConversation(req.user.id, row.user_id);
  const msg = createMessage(conv, req.user, { kind: 'text', body: `Story reply: ${text}`, postId: row.id });
  notify(row.user_id, req.user.id, 'story_reply', `${req.user.username} replied to your story`, { storyId: row.id, conversationId: conv.id }, '/chats/' + conv.id);
  res.json({ ok: true, message: msg });
});

app.delete('/api/stories/:id', auth(), (req, res) => {
  const row = get('SELECT * FROM stories WHERE id=?', [Number(req.params.id)]);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: 'Not allowed' });
  run('DELETE FROM stories WHERE id=?', [row.id]);
  res.json({ ok: true });
});

/* ------------------------------ messaging ------------------------------ */
function ensureConversation(a, b) {
  const [u1, u2] = a < b ? [a, b] : [b, a];
  let conv = get('SELECT * FROM conversations WHERE u1=? AND u2=?', [u1, u2]);
  if (!conv) {
    const id = insert('INSERT INTO conversations (u1,u2,created_at,last_at) VALUES (?,?,?,?)', [u1, u2, now(), now()]);
    conv = get('SELECT * FROM conversations WHERE id=?', [id]);
  }
  return conv;
}
function messageView(m, viewerId) {
  const gift = m.gift_slug ? get('SELECT * FROM gifts WHERE slug=?', [m.gift_slug]) : null;
  return {
    id: m.id, conversationId: m.conversation_id, senderId: m.sender_id, kind: m.kind,
    body: m.deleted ? '' : m.body || '', media: m.deleted ? null : J(m.media, null),
    audio: m.deleted ? null : J(m.audio, null), gift: gift ? { ...gift } : null,
    postId: m.post_id || null, replyTo: m.reply_to || null, reaction: m.reaction || null,
    readAt: m.read_at || null, deliveredAt: m.delivered_at || null, editedAt: m.edited_at || null,
    deleted: !!m.deleted, createdAt: m.created_at, mine: m.sender_id === viewerId,
  };
}
function createMessage(conv, sender, data) {
  const kind = ['text', 'voice', 'image', 'video', 'gift', 'shared_post', 'sticker', 'gif', 'audio', 'file'].includes(data.kind) ? data.kind : 'text';
  const media = data.media ? JSON.stringify(data.media) : null;
  const audio = data.audio ? JSON.stringify({ duration: Number(data.audio.duration) || 0, waveform: Array.isArray(data.audio.waveform) ? data.audio.waveform.slice(0, 96).map(Number) : [] }) : null;
  const id = insert('INSERT INTO messages (conversation_id,sender_id,kind,body,media,audio,gift_slug,post_id,reply_to,delivered_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [conv.id, sender.id, kind, clean(data.body, 4000), media, audio, data.giftSlug || null, data.postId || null, data.replyTo || null, now(), now()]);
  run('UPDATE conversations SET last_at=? WHERE id=?', [now(), conv.id]);
  const msg = messageView(get('SELECT * FROM messages WHERE id=?', [id]), sender.id);
  emitToUser(conv.u1, 'message', msg);
  emitToUser(conv.u2, 'message', msg);
  return msg;
}

app.get('/api/conversations', auth(), (req, res) => {
  const rows = q('SELECT * FROM conversations WHERE u1=? OR u2=? ORDER BY last_at DESC', [req.user.id, req.user.id]);
  const convs = rows.map((c) => {
    const otherId = c.u1 === req.user.id ? c.u2 : c.u1;
    const other = getUserRow(otherId);
    const last = get('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at DESC, id DESC LIMIT 1', [c.id]);
    return {
      id: c.id, other: publicUser(other), lastMessage: last ? messageView(last, req.user.id) : null,
      unread: get('SELECT COUNT(*) c FROM messages WHERE conversation_id=? AND sender_id!=? AND read_at IS NULL AND deleted=0', [c.id, req.user.id]).c,
      lastAt: c.last_at,
    };
  });
  res.json({ conversations: convs });
});

app.post('/api/conversations', auth(), (req, res) => {
  const otherId = Number(req.body && req.body.userId);
  if (!getUserRow(otherId) || otherId === req.user.id) return res.status(400).json({ error: 'Invalid user' });
  if (isBlockedEither(req.user.id, otherId)) return res.status(403).json({ error: 'User unavailable' });
  const conv = ensureConversation(req.user.id, otherId);
  res.json({ id: conv.id, other: publicUser(getUserRow(otherId)) });
});

app.get('/api/conversations/:id/messages', auth(), (req, res) => {
  const conv = get('SELECT * FROM conversations WHERE id=?', [Number(req.params.id)]);
  if (!conv) return res.status(404).json({ error: 'Conversation not found' });
  if (conv.u1 !== req.user.id && conv.u2 !== req.user.id) return res.status(403).json({ error: 'Not allowed' });
  const rows = q('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at ASC, id ASC LIMIT 300', [conv.id]);
  const otherId = conv.u1 === req.user.id ? conv.u2 : conv.u1;
  // mark their messages as read
  run('UPDATE messages SET read_at=? WHERE conversation_id=? AND sender_id!=? AND read_at IS NULL', [now(), conv.id, req.user.id]);
  emitToUser(otherId, 'message:read', { conversationId: conv.id, readerId: req.user.id, readAt: now() });
  res.json({ messages: rows.map((m) => messageView(m, req.user.id)), other: publicUser(getUserRow(otherId)), conversation: { id: conv.id } });
});

app.post('/api/conversations/:id/messages', auth(), (req, res) => {
  const conv = get('SELECT * FROM conversations WHERE id=?', [Number(req.params.id)]);
  if (!conv) return res.status(404).json({ error: 'Conversation not found' });
  if (conv.u1 !== req.user.id && conv.u2 !== req.user.id) return res.status(403).json({ error: 'Not allowed' });
  const otherId = conv.u1 === req.user.id ? conv.u2 : conv.u1;
  if (isBlockedEither(req.user.id, otherId)) return res.status(403).json({ error: 'User unavailable' });
  const b = req.body || {};
  let kind = b.kind || 'text';
  const data = { kind: b.kind || 'text', body: b.body, media: b.media, audio: b.audio, replyTo: b.replyTo ? Number(b.replyTo) : null, postId: b.postId ? Number(b.postId) : null };

  if (kind === 'gift') {
    const slug = clean(b.giftSlug, 40);
    const gift = get('SELECT * FROM gifts WHERE slug=?', [slug]);
    if (!gift) return res.status(400).json({ error: 'Gift not found' });
    const inv = get('SELECT count FROM gift_inventory WHERE user_id=? AND gift_slug=?', [req.user.id, slug]);
    if (!inv || inv.count < 1) return res.status(400).json({ error: 'You have no ' + gift.name + ' left in your inventory' });
    run('UPDATE gift_inventory SET count=count-1 WHERE user_id=? AND gift_slug=?', [req.user.id, slug]);
    run('INSERT INTO gift_inventory (user_id,gift_slug,count) VALUES (?,?,1) ON CONFLICT(user_id,gift_slug) DO UPDATE SET count=count+1', [otherId, slug]);
    data.kind = 'gift'; data.giftSlug = slug; data.body = gift.emoji + ' ' + gift.name;
    const msg = createMessage(conv, req.user, data);
    run('INSERT INTO gift_history (sender_id,recipient_id,gift_slug,conversation_id,message_id,created_at) VALUES (?,?,?,?,?,?)', [req.user.id, otherId, slug, conv.id, msg.id, now()]);
    notify(otherId, req.user.id, 'gift', `${req.user.username} sent you ${gift.emoji} ${gift.name}`, { giftSlug: slug, conversationId: conv.id, messageId: msg.id }, '/chats/' + conv.id);
    emitToUser(otherId, 'gift:receive', { gift, message: msg });
    return res.json({ message: msg });
  }
  if (kind === 'shared_post') {
    if (!data.postId) return res.status(400).json({ error: 'postId required' });
    const post = get('SELECT * FROM posts WHERE id=?', [data.postId]);
    if (!post) return res.status(404).json({ error: 'Post not found' });
    data.kind = 'shared_post';
    data.media = post.thumb || (J(post.media, [])[0] || {}).url ? { thumb: post.thumb || (J(post.media, [])[0] || {}).url, type: post.type } : null;
    data.body = data.body || '';
  }
  if (['voice', 'image', 'video', 'audio', 'file', 'gif', 'sticker'].includes(kind)) {
    if (!data.media && !data.audio) return res.status(400).json({ error: 'Media is required for this message type' });
  }
  if (kind === 'text' && !clean(data.body, 4000).length) return res.status(400).json({ error: 'Message is empty' });
  const msg = createMessage(conv, req.user, data);
  const preview = msg.kind === 'text' ? msg.body : msg.kind === 'voice' ? '🎤 Voice message' : msg.kind === 'shared_post' ? '📎 Shared a ' + ((msg.media || {}).type || 'post') : msg.kind === 'gift' ? '🎁 ' + msg.body : msg.kind === 'sticker' ? '✨ Sticker' : '📷 ' + msg.kind;
  notify(otherId, req.user.id, 'message', `${req.user.username}: ${preview.slice(0, 90)}`, { conversationId: conv.id, messageId: msg.id }, '/chats/' + conv.id);
  if (msg.kind === 'text' || msg.kind === 'shared_post') notifyMentions(msg.body, req.user.id, { conversationId: conv.id }, '/chats/' + conv.id);
  res.json({ message: msg });
});

app.post('/api/messages/:id/read', auth(), (req, res) => {
  const m = get('SELECT m.*, c.u1, c.u2 FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?', [Number(req.params.id)]);
  if (!m || (m.u1 !== req.user.id && m.u2 !== req.user.id)) return res.status(404).json({ error: 'Not found' });
  if (m.sender_id !== req.user.id) {
    run('UPDATE messages SET read_at=? WHERE id=? AND read_at IS NULL', [now(), m.id]);
    emitToUser(m.sender_id, 'message:read', { conversationId: m.conversation_id, messageId: m.id, readerId: req.user.id, readAt: now() });
  }
  res.json({ ok: true });
});

app.post('/api/messages/:id/reaction', auth(), (req, res) => {
  const m = get('SELECT m.*, c.u1, c.u2 FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?', [Number(req.params.id)]);
  if (!m || (m.u1 !== req.user.id && m.u2 !== req.user.id)) return res.status(404).json({ error: 'Not found' });
  const emoji = clean(req.body && req.body.emoji, 8) || null;
  const next = emoji && emoji !== m.reaction ? emoji : null;
  run('UPDATE messages SET reaction=? WHERE id=?', [next, m.id]);
  const otherId = m.u1 === req.user.id ? m.u2 : m.u1;
  const payload = { conversationId: m.conversation_id, messageId: m.id, reaction: next };
  emitToUser(m.u1, 'message:update', payload); emitToUser(m.u2, 'message:update', payload);
  if (next) notify(m.sender_id, req.user.id, 'reaction', `${req.user.username} reacted ${next} to your message`, { conversationId: m.conversation_id }, '/chats/' + m.conversation_id);
  res.json({ reaction: next });
});

app.patch('/api/messages/:id', auth(), (req, res) => {
  const m = get('SELECT m.*, c.u1, c.u2 FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?', [Number(req.params.id)]);
  if (!m) return res.status(404).json({ error: 'Not found' });
  if (m.sender_id !== req.user.id || m.kind !== 'text') return res.status(403).json({ error: 'Not allowed' });
  const body = clean(req.body && req.body.body, 4000);
  if (!body) return res.status(400).json({ error: 'Message is empty' });
  run('UPDATE messages SET body=?, edited_at=? WHERE id=?', [body, now(), m.id]);
  const payload = { conversationId: m.conversation_id, messageId: m.id, body, editedAt: now() };
  emitToUser(m.u1, 'message:update', payload); emitToUser(m.u2, 'message:update', payload);
  res.json({ ok: true });
});

app.delete('/api/messages/:id', auth(), (req, res) => {
  const m = get('SELECT m.*, c.u1, c.u2 FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?', [Number(req.params.id)]);
  if (!m) return res.status(404).json({ error: 'Not found' });
  if (m.sender_id !== req.user.id) return res.status(403).json({ error: 'Not allowed' });
  run('UPDATE messages SET deleted=1, body=?, media=NULL, audio=NULL WHERE id=?', ['', m.id]);
  const payload = { conversationId: m.conversation_id, messageId: m.id, deleted: true };
  emitToUser(m.u1, 'message:update', payload); emitToUser(m.u2, 'message:update', payload);
  res.json({ ok: true });
});

/* ------------------------------ gifts ------------------------------ */
app.get('/api/gifts/catalog', auth(), (req, res) => {
  res.json({ gifts: q('SELECT * FROM gifts ORDER BY tier ASC, value ASC') });
});
app.get('/api/gifts/inventory', auth(), (req, res) => {
  const inv = q('SELECT g.*, gi.count FROM gift_inventory gi JOIN gifts g ON g.slug=gi.gift_slug WHERE gi.user_id=? ORDER BY g.tier', [req.user.id]);
  res.json({ inventory: inv });
});
app.get('/api/gifts/history', auth(), (req, res) => {
  const sent = q('SELECT gh.*, g.name, g.emoji, g.rarity, u.username recipient_username, u.avatar recipient_avatar FROM gift_history gh JOIN gifts g ON g.slug=gh.gift_slug JOIN users u ON u.id=gh.recipient_id WHERE gh.sender_id=? ORDER BY gh.created_at DESC LIMIT 60', [req.user.id])
    .map((r) => ({ id: r.id, direction: 'sent', giftSlug: r.gift_slug, name: r.name, emoji: r.emoji, rarity: r.rarity, other: { username: r.recipient_username, avatar: r.recipient_avatar }, conversationId: r.conversation_id, createdAt: r.created_at }));
  const received = q('SELECT gh.*, g.name, g.emoji, g.rarity, u.username sender_username, u.avatar sender_avatar FROM gift_history gh JOIN gifts g ON g.slug=gh.gift_slug JOIN users u ON u.id=gh.sender_id WHERE gh.recipient_id=? ORDER BY gh.created_at DESC LIMIT 60', [req.user.id])
    .map((r) => ({ id: r.id, direction: 'received', giftSlug: r.gift_slug, name: r.name, emoji: r.emoji, rarity: r.rarity, other: { username: r.sender_username, avatar: r.sender_avatar }, conversationId: r.conversation_id, createdAt: r.created_at }));
  res.json({ history: [...sent, ...received].sort((a, b) => b.createdAt - a.createdAt) });
});

/* ------------------------------ notifications ------------------------------ */
function notificationView(n) {
  const actor = n.actor_id ? getUserRow(n.actor_id) : null;
  return { id: n.id, type: n.type, text: n.text, entity: J(n.entity, {}), read: !!n.read, createdAt: n.created_at, actor: publicUser(actor) };
}
app.get('/api/notifications', auth(), (req, res) => {
  const rows = q('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100', [req.user.id]);
  res.json({ notifications: rows.map(notificationView), unread: get('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read=0', [req.user.id]).c });
});
app.post('/api/notifications/read', auth(), (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number).filter(Boolean) : null;
  if (ids && ids.length) {
    const stmt = ids.map(() => '?').join(',');
    run(`UPDATE notifications SET read=1 WHERE user_id=? AND id IN (${stmt})`, [req.user.id, ...ids]);
  } else {
    run('UPDATE notifications SET read=1 WHERE user_id=?', [req.user.id]);
  }
  res.json({ unread: get('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read=0', [req.user.id]).c });
});

/* ------------------------------ push ------------------------------ */
app.get('/api/push/key', (req, res) => res.json({ publicKey: vapid.publicKey }));
app.post('/api/push/subscribe', auth(), (req, res) => {
  const s = req.body && req.body.subscription;
  if (!s || !s.endpoint || !s.keys || !s.keys.p256dh || !s.keys.auth) return res.status(400).json({ error: 'Invalid subscription' });
  run('INSERT OR REPLACE INTO push_subscriptions (user_id,endpoint,p256dh,auth,created_at) VALUES (?,?,?,?,?)', [req.user.id, clean(s.endpoint, 600), clean(s.keys.p256dh, 300), clean(s.keys.auth, 300), now()]);
  res.json({ ok: true });
});
app.post('/api/push/unsubscribe', auth(), (req, res) => {
  if (req.body && req.body.endpoint) run('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?', [req.user.id, clean(req.body.endpoint, 600)]);
  res.json({ ok: true });
});
app.post('/api/push/test', auth(), (req, res) => {
  if (!get('SELECT 1 x FROM push_subscriptions WHERE user_id=?', [req.user.id])) return res.status(400).json({ error: 'Enable notifications on this device first' });
  sendPush(req.user.id, { title: 'SINGO', body: 'Push notifications are working 🎉', url: '/activity', tag: 'test-' + now(), icon: '/icons/icon-192.png' });
  res.json({ ok: true });
});

/* ------------------------------ Spotify ------------------------------ */
let spotifyCache = { token: null, expiresAt: 0 };
async function spotifyToken() {
  if (spotifyCache.token && Date.now() < spotifyCache.expiresAt - 60000) return spotifyCache.token;
  const basic = Buffer.from(`${cfg.SPOTIFY_CLIENT_ID}:${cfg.SPOTIFY_CLIENT_SECRET}`).toString('base64');
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials', signal: AbortSignal.timeout(10000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error(data.error_description || data.error || 'Spotify authentication failed');
  spotifyCache = { token: data.access_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000 };
  return spotifyCache.token;
}
function mapTrack(t) {
  return {
    id: t.id, name: t.name, uri: t.uri, durationMs: t.duration_ms, previewUrl: t.preview_url || null,
    artists: (t.artists || []).map((a) => a.name).join(', '),
    album: (t.album && t.album.name) || '', artwork: (t.album && t.album.images && (t.album.images[1] || t.album.images[0]) || {}).url || null,
    embedUrl: 'https://open.spotify.com/embed/track/' + t.id, externalUrl: (t.external_urls && t.external_urls.spotify) || ('https://open.spotify.com/track/' + t.id),
    previewAvailable: !!t.preview_url,
  };
}
app.get('/api/music/search', async (req, res) => {
  const query = clean(req.query.q, 100);
  if (!query) return res.status(400).json({ error: 'Search query required' });
  try {
    const token = await spotifyToken();
    const r = await fetch(`https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track&limit=20`, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10000) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(502).json({ error: (data.error && data.error.message) || 'Spotify search failed' });
    res.json({ provider: 'spotify', tracks: (data.tracks && data.tracks.items || []).map(mapTrack) });
  } catch (e) {
    res.status(502).json({ error: 'Spotify request failed: ' + e.message });
  }
});
app.get('/api/music/track/:id', async (req, res) => {
  try {
    const token = await spotifyToken();
    const r = await fetch('https://api.spotify.com/v1/tracks/' + encodeURIComponent(req.params.id), { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10000) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(502).json({ error: (data.error && data.error.message) || 'Track lookup failed' });
    res.json({ provider: 'spotify', track: mapTrack(data) });
  } catch (e) {
    res.status(502).json({ error: 'Spotify request failed: ' + e.message });
  }
});
app.get('/api/music/status', async (req, res) => {
  try { await spotifyToken(); res.json({ provider: 'spotify', configured: true }); }
  catch (e) { res.json({ provider: 'spotify', configured: false, error: e.message }); }
});

/* ------------------------------ Movies (Internet Archive public domain films) ------------------------------ */
const movieCache = new Map();
async function archiveJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'SINGO/1.0 (movie browser)' }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error('Archive request failed (' + r.status + ')');
  return r.json();
}
app.get('/api/movies', async (req, res) => {
  const query = clean(req.query.q, 80);
  const page = Math.max(1, Number(req.query.page) || 1);
  const rows = 18;
  const qstr = query ? `(${query}) AND mediatype:movies` : 'collection:(feature_films OR short_films OR classic_cartoons OR sci-fi_horror) AND mediatype:movies';
  const url = 'https://archive.org/advancedsearch.php?q=' + encodeURIComponent(qstr) +
    '&fl[]=identifier&fl[]=title&fl[]=description&fl[]=year&fl[]=downloads&fl[]=licenseurl&sort[]=downloads+desc&rows=' + rows + '&page=' + page + '&output=json';
  try {
    const data = await archiveJson(url);
    const docs = (data.response && data.response.docs) || [];
    res.json({
      provider: 'internet-archive',
      total: (data.response && data.response.numFound) || docs.length,
      page,
      movies: docs.map((d) => ({
        id: d.identifier, title: String(Array.isArray(d.title) ? d.title[0] : d.title || d.identifier),
        description: String(Array.isArray(d.description) ? d.description[0] : d.description || '').replace(/<[^>]+>/g, '').slice(0, 400),
        year: d.year || null, downloads: d.downloads || 0,
        poster: 'https://archive.org/services/img/' + d.identifier,
        license: d.licenseurl || 'Public domain / Archive.org collection',
      })),
    });
  } catch (e) {
    res.status(502).json({ error: 'Movie catalog unavailable: ' + e.message });
  }
});
app.get('/api/movies/:id', async (req, res) => {
  const id = clean(req.params.id, 120);
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return res.status(400).json({ error: 'Invalid movie id' });
  if (movieCache.has(id)) return res.json(movieCache.get(id));
  try {
    const meta = await archiveJson('https://archive.org/metadata/' + encodeURIComponent(id));
    const files = (meta.files || []).filter((f) => /\.(mp4|ogv|webm|m4v)$/i.test(f.name) && f.name.indexOf('_sample') === -1 && f.name.indexOf('thumb') === -1);
    const score = (f) => (/512kb|h\.264|mobile|720p/i.test(f.name) ? 3 : 0) + (f.size ? Math.min(2, Number(f.size) / 5e8) : 0);
    files.sort((a, b) => score(b) - score(a));
    const best = files[0];
    if (!best) return res.status(404).json({ error: 'No playable video file for this title' });
    const movie = {
      provider: 'internet-archive', id,
      title: String(Array.isArray(meta.metadata && meta.metadata.title) ? meta.metadata.title[0] : meta.metadata && meta.metadata.title || id),
      description: String(meta.metadata && meta.metadata.description || '').replace(/<[^>]+>/g, '').slice(0, 1200),
      year: (meta.metadata && meta.metadata.year) || (meta.metadata && meta.metadata.date) || null,
      poster: 'https://archive.org/services/img/' + id,
      source: `https://archive.org/download/${encodeURIComponent(id)}/${encodeURIComponent(best.name).replace(/%2F/g, '/')}`,
      fileName: best.name, size: Number(best.size) || 0,
      license: 'Public domain / Archive.org',
      fileCount: files.length,
    };
    movieCache.set(id, movie);
    res.json(movie);
  } catch (e) {
    res.status(502).json({ error: 'Movie unavailable: ' + e.message });
  }
});
/* ------------------------------ AI content analysis ------------------------------ */
/*
 * Real, deterministic analysis pipeline:
 *  1) the client samples the uploaded video/audio (frame motion, brightness, colourfulness,
 *     audio RMS energy, beat peaks, silences) and sends those signals plus caption/hashtags;
 *  2) this endpoint classifies the content theme, scores confidence and builds an
 *     animation timeline (emoji / sticker / text / visual fx) synced to the real signal peaks.
 */
const AI_THEMES = [
  { key: 'comedy', label: 'Comedy & funny', words: ['funny', 'comedy', 'lol', 'lmao', 'joke', 'meme', 'prank', 'hilarious', 'haha', 'comedy', 'fails', 'comedy'], fx: ['😂', '🤣', '😆', '🤭', '😹'], texts: ['LOL', 'HAHA', '😆', 'Nailed it', 'OMG'], motion: 'bounce', accent: '#ffd23f' },
  { key: 'romantic', label: 'Romantic & emotional', words: ['love', 'romantic', 'couple', 'date', 'crush', 'heart', 'wedding', 'kiss', 'valentine', 'pyaar', 'ishq'], fx: ['❤️', '💕', '💖', '🥰', '😘'], texts: ['💖', 'Forever', 'My person', '❤️'], motion: 'float', accent: '#ff5c8a' },
  { key: 'action', label: 'Action & cinematic', words: ['action', 'fight', 'gym', 'workout', 'stunt', 'bike', 'car', 'speed', 'cinematic', 'battle', 'war', 'power', 'beast', 'charged'], fx: ['💥', '🔥', '⚡', '🚀', '💯'], texts: ['BOOM', '💥', 'Let’s go', 'UNREAL', '🔥🔥'], motion: 'shake', accent: '#ff7a3d' },
  { key: 'gaming', label: 'Gaming & entertainment', words: ['game', 'gaming', 'gamer', 'fps', 'pubg', 'bgmi', 'fortnite', 'minecraft', 'stream', 'clutch', 'win', 'rank', 'level'], fx: ['🎮', '🕹️', '🏆', '👾', '⚔️'], texts: ['GG', 'Clutch!', 'Victory', 'Level up', '🎮'], motion: 'pop', accent: '#22d3ee' },
  { key: 'music', label: 'Music & dance', words: ['song', 'music', 'dance', 'beat', 'sing', 'singer', 'dj', 'remix', 'rap', 'concert', 'cover'], fx: ['🎵', '🎶', '💃', '🕺', '✨'], texts: ['🎵', 'On beat', 'Vibe', '🎶'], motion: 'bounce', accent: '#a78bfa' },
  { key: 'emotional', label: 'Emotional & inspiring', words: ['motivation', 'inspire', 'story', 'life', 'sad', 'tears', 'hope', 'dream', 'emotional', 'journey', 'faith', 'believe'], fx: ['🥺', '✨', '💫', '🙏', '💭'], texts: ['This is for you', 'Keep going', '💫', 'Real talk'], motion: 'float', accent: '#c65cff' },
  { key: 'food', label: 'Food & cooking', words: ['food', 'recipe', 'cook', 'cooking', 'eat', 'foodie', 'snack', 'streetfood', 'kitchen', 'spicy', 'dessert'], fx: ['😋', '🤤', '🍕', '🍜', '🔥'], texts: ['Yummy', 'So good', '🤤', 'Recipe below'], motion: 'pop', accent: '#ffb35c' },
  { key: 'travel', label: 'Travel & nature', words: ['travel', 'trip', 'beach', 'mountain', 'sunset', 'nature', 'explore', 'wander', 'adventure', 'vlog'], fx: ['🌅', '✈️', '🌍', '📍', '🌊'], texts: ['Wanderlust', 'Take me there', '📍'], motion: 'float', accent: '#34d399' },
  { key: 'pets', label: 'Pets & animals', words: ['dog', 'cat', 'puppy', 'kitten', 'pet', 'animal', 'cute', 'cute', 'bird', 'cow', 'monkey'], fx: ['🐶', '🐱', '🐾', '🥹', '❤️'], texts: ['So cute', '🐾', 'Awww'], motion: 'bounce', accent: '#34d399' },
  { key: 'sports', label: 'Sports & fitness', words: ['cricket', 'football', 'soccer', 'match', 'goal', 'fitness', 'fitness', 'run', 'training', 'win', 'sports', 'sixer'], fx: ['🏏', '⚽', '🏆', '💪', '🥇'], texts: ['What a shot!', '🔥', 'Champions'], motion: 'shake', accent: '#3b82f6' },
  { key: 'fashion', label: 'Fashion & style', words: ['fashion', 'outfit', 'style', 'look', 'makeup', 'grwm', 'ootd', 'haul', 'beauty'], fx: ['👑', '💅', '✨', '🕶️', '💄'], texts: ['OOTD', 'Serving looks', '✨'], motion: 'pop', accent: '#ff5c8a' },
];
function clamp01(v) { return Math.max(0, Math.min(1, Number(v) || 0)); }
function analyzeContentSignals(input) {
  const caption = clean(input && input.caption, 2200).toLowerCase();
  const durationMs = Math.max(1, Math.min(600000, Number(input && input.durationMs) || 5000));
  const motion = Array.isArray(input && input.motion) ? input.motion.slice(0, 400) : [];
  const energy = Array.isArray(input && input.energy) ? input.energy.slice(0, 400) : [];
  const brightness = Array.isArray(input && input.brightness) ? input.brightness.slice(0, 400) : [];
  const peaks = Array.isArray(input && input.peaks) ? input.peaks.slice(0, 60).map(Number).filter((n) => n >= 0 && n <= durationMs).sort((a, b) => a - b) : [];
  const speech = clamp01(input && input.speechRatio);

  // ---- text signal (keywords/hashtags in caption + detected speech cues sent by client)
  const words = caption.replace(/[^\p{L}\p{N}\s#]/gu, ' ').split(/\s+/).filter(Boolean);
  const scores = {};
  const matched = [];
  for (const theme of AI_THEMES) {
    let s = 0;
    for (const w of theme.words) {
      if (caption.includes(w)) { s += w.length > 5 ? 2.2 : 1.4; matched.push(w); }
    }
    if (s > 0) scores[theme.key] = s;
  }
  // ---- signal signal: motion / audio / brightness features
  const avg = (arr) => arr.length ? arr.reduce((a, b) => a + (Number(b) || 0), 0) / arr.length : 0;
  const max = (arr) => arr.length ? Math.max(...arr.map((v) => Number(v) || 0)) : 0;
  const variance = (arr) => { const m = avg(arr); return arr.length ? arr.reduce((a, b) => a + Math.pow((Number(b) || 0) - m, 2), 0) / arr.length : 0; };
  const avgMotion = clamp01(avg(motion)), maxMotion = clamp01(max(motion)), motionVar = clamp01(variance(motion) * 8);
  const avgEnergy = clamp01(avg(energy)), maxEnergy = clamp01(max(energy)), energyVar = clamp01(variance(energy) * 8);
  const avgBright = clamp01(avg(brightness));
  const hasAudio = input && input.hasAudio !== false && (avgEnergy > 0.01 || speech > 0.05);
  const cut = (k, v) => { scores[k] = (scores[k] || 0) + v; };
  if (hasAudio && energyVar > 0.5 && maxEnergy > 0.8) cut('comedy', 1.2);
  if (avgMotion > 0.35 && hasAudio && avgEnergy > 0.3) cut('action', 1.6); else if (avgMotion > 0.3) cut('gaming', 0.9);
  if (avgMotion < 0.12 && speech > 0.35) cut('emotional', 1.0);
  if (!hasAudio && avgMotion < 0.08 && avgBright > 0.4) cut('romantic', 0.6);
  if (speech > 0.5 && energyVar > 0.35) cut('comedy', 0.5);
  if (hasAudio && energyVar < 0.2 && avgEnergy > 0.25) cut('music', 1.0);
  if (avgBright > 0.62 && avgMotion < 0.2) cut('fashion', 0.6);
  if (energy.length && peaks.length >= Math.max(3, Math.floor(durationMs / 4000)) && hasAudio) cut('music', 0.8);

  let ranked = Object.entries(scores).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const total = ranked.reduce((a, [, v]) => a + v, 0);
  let category = 'general', confidence = 0;
  if (ranked.length) {
    category = ranked[0][0];
    const second = ranked[1] ? ranked[1][1] : ranked[0][1] * 0.35;
    confidence = clamp01((ranked[0][1] / Math.max(1, total)) * 0.75 + clamp01((ranked[0][1] - second) / (ranked[0][1] + 1)) * 0.25);
  } else {
    // no textual cue -> purely signal driven fallback
    if (avgMotion > 0.32) category = 'action';
    else if (avgMotion > 0.16) category = 'comedy';
    else if (hasAudio && avgEnergy > 0.22) category = 'music';
    else if (speech > 0.2) category = 'emotional';
    confidence = 0.42;
  }
  const theme = AI_THEMES.find((t) => t.key === category) || { key: 'general', label: 'General', fx: ['✨', '🌟', '👏', '💫', '⭐'], texts: ['✨', 'Nice!', '🔥', 'Vibe'], motion: 'pop', accent: '#7c5cff' };

  // ---- choose moments: audio peaks, motion spikes, evenly spaced beats
  const step = Math.max(600, Math.min(2500, durationMs / 8));
  const scoreAt = (t) => {
    const near = (arr) => { let bestV = 0; for (const p of arr) { const pt = p.t !== undefined ? p.t : p; const v = p.v !== undefined ? p.v : 1; const d = Math.abs(pt - t); if (d <= step * 0.9) bestV = Math.max(bestV, Number(v) * (1 - d / (step * 1.4))); } return bestV; };
    return clamp01(near(motion.map((v, i) => ({ t: (i / Math.max(1, motion.length - 1)) * durationMs, v }))) * 0.55 +
      near(energy.map((v, i) => ({ t: (i / Math.max(1, energy.length - 1)) * durationMs, v }))) * 0.45);
  };
  const candidates = new Set();
  for (const p of peaks.slice(0, 12)) candidates.add(Math.round(p));
  const motionSamples = motion.map((v, i) => ({ t: (i / Math.max(1, motion.length - 1)) * durationMs, v: Number(v) || 0 })).sort((a, b) => b.v - a.v).slice(0, 6);
  for (const m of motionSamples) if (m.v > avgMotion * 1.15) candidates.add(Math.round(m.t));
  for (let t = Math.max(350, durationMs * 0.08); t < durationMs - 400; t += step) candidates.add(Math.round(t));
  const moments = [...candidates].filter((t) => t >= 250 && t <= durationMs - 250).sort((a, b) => a - b);
  const chosen = [];
  for (const t of moments) {
    if (chosen.length && t - chosen[chosen.length - 1] < step * 0.62) continue;
    if (chosen.length >= 24) break;
    chosen.push(t);
  }
  if (!chosen.length) chosen.push(Math.round(durationMs * 0.35));
  const timeline = chosen.map((t, i) => {
    const strength = clamp01(0.45 + scoreAt(t) * 0.55);
    const kindRoll = (i + Math.round(strength * 10)) % 4;
    const emoji = theme.fx[(i * 3 + Math.round(strength * 10)) % theme.fx.length];
    const textFx = theme.texts.length ? theme.texts[(i + 1) % theme.texts.length] : emoji;
    const type = kindRoll === 3 ? 'sticker' : kindRoll === 2 ? 'text' : 'emoji';
    return {
      id: 'fx' + i, t, dur: Math.round(Math.min(1900, Math.max(900, step * 1.15))),
      type, value: type === 'text' ? textFx : type === 'sticker' ? theme.fx[(i + 2) % theme.fx.length] + emoji : emoji,
      motion: type === 'text' ? 'slide' : theme.motion, intensity: Number(strength.toFixed(2)),
      x: Number((0.22 + ((i * 37) % 56) / 100).toFixed(2)), y: Number((0.2 + ((i * 53) % 44) / 100).toFixed(2)),
      accent: theme.accent, enabled: true,
    };
  });
  const labels = [];
  if (matched.length) labels.push('caption: ' + [...new Set(matched)].slice(0, 4).join(', '));
  if (hasAudio) labels.push(`audio ${Math.round(avgEnergy * 100)}% energy, ${peaks.length} peaks`);
  if (motion.length) labels.push(`motion ${Math.round(avgMotion * 100)}%`);
  if (brightness.length) labels.push(`brightness ${Math.round(avgBright * 100)}%`);
  if (speech > 0) labels.push(`speech ${Math.round(speech * 100)}%`);
  return {
    version: 2, engine: 'singo-signal-rules-v2',
    category: theme.key, label: theme.label, confidence: Number(confidence.toFixed(2)),
    accent: theme.accent, themeMotion: theme.motion, durationMs, timeline,
    signals: { avgMotion, maxMotion, motionVar, avgEnergy, maxEnergy, energyVar, avgBright, hasAudio, speechRatio: speech, peakCount: peaks.length, captionWords: words.length },
    labels, analyzedAt: now(), source: 'client-signal-extraction',
  };
}
app.post('/api/ai/analyze', auth(), (req, res) => {
  const b = req.body || {};
  const plan = analyzeContentSignals({ caption: b.caption, durationMs: b.durationMs, motion: b.motion, energy: b.energy, brightness: b.brightness, peaks: b.peaks, speechRatio: b.speechRatio, hasAudio: b.hasAudio });
  res.json({ plan });
});

/* ------------------------------ search & explore ------------------------------ */
app.get('/api/search', auth(), (req, res) => {
  const term = clean(req.query.q, 60);
  if (!term) return res.json({ users: [], posts: [], reels: [], hashtags: [] });
  const like = '%' + term.replace(/[%_]/g, '') + '%';
  const users = q('SELECT * FROM users WHERE username LIKE ? OR full_name LIKE ? LIMIT 10', [like, like]).map(publicUser).filter((u) => !isBlockedEither(req.user.id, u.id));
  const posts = q("SELECT * FROM posts WHERE visibility='public' AND type='post' AND caption LIKE ? ORDER BY created_at DESC LIMIT 12", [like]).map((r) => parsePostRow(r, req.user.id)).filter((p) => p && p.canView);
  const reels = q("SELECT * FROM posts WHERE visibility='public' AND type='reel' AND caption LIKE ? ORDER BY created_at DESC LIMIT 12", [like]).map((r) => parsePostRow(r, req.user.id)).filter((p) => p && p.canView);
  const tags = q("SELECT caption FROM posts WHERE visibility='public' AND caption LIKE ? ORDER BY created_at DESC LIMIT 120", ['%#%']).flatMap((r) => (r.caption.match(/#[\p{L}\p{N}_]+/gu) || [])).filter((h) => h.toLowerCase().includes(term.replace(/^#/, '').toLowerCase()));
  const counts = {}; for (const h of tags) counts[h] = (counts[h] || 0) + 1;
  const hashtags = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([tag, count]) => ({ tag, count }));
  res.json({ users, posts, reels, hashtags });
});

app.get('/api/explore', auth(), (req, res) => {
  const tab = req.query.tab || 'trending';
  const uid = req.user.id;
  if (tab === 'creators') {
    const rows = q(`SELECT u.*, (SELECT COUNT(*) FROM follows f WHERE f.following_id=u.id AND f.status='accepted') followers,
      COALESCE((SELECT SUM(view_count) FROM posts p WHERE p.user_id=u.id),0) views
      FROM users u WHERE u.id != ? ORDER BY (followers*3 + views/10 + (CASE WHEN u.created_at > ? THEN 25 ELSE 0 END)) DESC LIMIT 12`, [uid, now() - 14 * 864e5]);
    return res.json({ creators: rows.filter((u) => !isBlockedEither(uid, u.id)).map((u) => ({ ...publicUser(u), followers: u.followers, views: u.views })) });
  }
  const rows = q(`SELECT p.*, (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) likes, (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) comments
    FROM posts p WHERE p.visibility='public' AND p.created_at > ? ORDER BY ((likes*3 + comments*4 + p.view_count) / (1.0 + ((?-p.created_at)/3600000.0))) DESC LIMIT 30`, [now() - 30 * 864e5, now()]);
  const posts = rows.map((r) => parsePostRow(r, uid)).filter((p) => p && p.canView && !isBlockedEither(uid, p.userId));
  res.json({ posts });
});

/* ------------------------------ SPA fallback ------------------------------ */
app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint not found' }));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/uploads') || req.path.startsWith('/socket.io')) return next();
  res.sendFile(path.join(cfg.ROOT, 'public', 'index.html'));
});

/* ------------------------------ socket.io ------------------------------ */
io.use((socket, next) => {
  const uid = verifyToken(socket.handshake.auth && socket.handshake.auth.token);
  if (!uid) return next(new Error('unauthorized'));
  socket.data.uid = uid;
  next();
});
io.on('connection', (socket) => {
  const uid = socket.data.uid;
  socket.join('u:' + uid);
  if (!socketsByUser.has(uid)) socketsByUser.set(uid, new Set());
  socketsByUser.get(uid).add(socket.id);
  online.add(uid);
  run('UPDATE users SET last_seen=? WHERE id=?', [now(), uid]);
  io.emit('presence', { userId: uid, online: true });

  socket.on('typing', (d) => {
    const to = Number(d && d.to);
    if (!to) return;
    emitToUser(to, 'typing', { from: uid, conversationId: d.conversationId, isTyping: !!d.isTyping });
  });
  socket.on('presence:get', () => socket.emit('presence:list', { online: [...online] }));
  socket.on('disconnect', () => {
    const set = socketsByUser.get(uid);
    if (set) {
      set.delete(socket.id);
      if (!set.size) {
        socketsByUser.delete(uid);
        online.delete(uid);
        run('UPDATE users SET last_seen=? WHERE id=?', [now(), uid]);
        io.emit('presence', { userId: uid, online: false, lastSeen: now() });
      }
    }
  });
});

/* ------------------------------ boot ------------------------------ */
(async () => {
  await db.initDb();
  seedGifts();
  initPush();
  setInterval(() => { try { db.persistNow(); } catch {} }, 30000).unref();
  const shutdown = () => { try { db.persistNow(); } catch {} process.exit(0); };
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
  server.listen(cfg.PORT, '0.0.0.0', () => console.log(`SINGO server listening on http://0.0.0.0:${cfg.PORT}`));
})().catch((e) => { console.error('Fatal startup error', e); process.exit(1); });

module.exports = { app, server, io };
