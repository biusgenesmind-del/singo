'use strict';
const fs = require('fs');
const initSqlJs = require('sql.js');
const cfg = require('./config');

let db = null;
let SQL = null;
let saveTimer = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  email TEXT,
  phone TEXT,
  country_code TEXT,
  password_hash TEXT NOT NULL,
  avatar TEXT,
  bio TEXT DEFAULT '',
  link TEXT DEFAULT '',
  is_private INTEGER DEFAULT 0,
  is_admin INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS follows (
  follower_id INTEGER NOT NULL, following_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'accepted', created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, following_id)
);
CREATE TABLE IF NOT EXISTS blocks (
  user_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'post',
  caption TEXT DEFAULT '',
  media TEXT NOT NULL DEFAULT '[]',
  thumb TEXT,
  duration REAL DEFAULT 0,
  music TEXT,
  ai TEXT,
  ai_enabled INTEGER DEFAULT 1,
  location TEXT,
  visibility TEXT DEFAULT 'public',
  category TEXT DEFAULT 'general',
  view_count INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS post_collabs (
  post_id INTEGER NOT NULL, user_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL, PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS post_tags (
  post_id INTEGER NOT NULL, user_id INTEGER NOT NULL, x REAL DEFAULT 0.5, y REAL DEFAULT 0.5,
  PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS likes (
  user_id INTEGER NOT NULL, post_id INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);
CREATE TABLE IF NOT EXISTS saves (
  user_id INTEGER NOT NULL, post_id INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  parent_id INTEGER, text TEXT NOT NULL, pinned INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS comment_likes (
  user_id INTEGER NOT NULL, comment_id INTEGER NOT NULL, PRIMARY KEY (user_id, comment_id)
);
CREATE TABLE IF NOT EXISTS post_views (
  post_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS watch_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, post_id INTEGER NOT NULL,
  watch_ms INTEGER DEFAULT 0, duration_ms INTEGER DEFAULT 0, completed INTEGER DEFAULT 0,
  skipped INTEGER DEFAULT 0, liked INTEGER DEFAULT 0, shared INTEGER DEFAULT 0,
  saved INTEGER DEFAULT 0, category TEXT DEFAULT 'general', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, type TEXT DEFAULT 'image',
  media TEXT NOT NULL DEFAULT '[]', text TEXT DEFAULT '', music TEXT,
  expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS story_views (
  story_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (story_id, user_id)
);
CREATE TABLE IF NOT EXISTS story_likes (
  story_id INTEGER NOT NULL, user_id INTEGER NOT NULL, emoji TEXT DEFAULT '❤️',
  PRIMARY KEY (story_id, user_id)
);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, u1 INTEGER NOT NULL, u2 INTEGER NOT NULL,
  created_at INTEGER NOT NULL, last_at INTEGER NOT NULL, UNIQUE(u1, u2)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL,
  sender_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'text', body TEXT DEFAULT '',
  media TEXT, audio TEXT, gift_slug TEXT, post_id INTEGER, reply_to INTEGER,
  reaction TEXT, read_at INTEGER, delivered_at INTEGER, edited_at INTEGER,
  deleted INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, actor_id INTEGER,
  type TEXT NOT NULL, text TEXT NOT NULL, entity TEXT,
  read INTEGER DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS gifts (
  slug TEXT PRIMARY KEY, name TEXT NOT NULL, emoji TEXT NOT NULL, rarity TEXT DEFAULT 'common',
  animation TEXT DEFAULT 'float', tier INTEGER DEFAULT 1, value INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS gift_inventory (
  user_id INTEGER NOT NULL, gift_slug TEXT NOT NULL, count INTEGER DEFAULT 0,
  PRIMARY KEY (user_id, gift_slug)
);
CREATE TABLE IF NOT EXISTS gift_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL,
  gift_slug TEXT NOT NULL, conversation_id INTEGER, message_id INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_posts_user ON posts(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_watch_user ON watch_events(user_id, created_at);
`;

async function initDb() {
  SQL = await initSqlJs();
  if (fs.existsSync(cfg.DB_FILE)) {
    db = new SQL.Database(fs.readFileSync(cfg.DB_FILE));
  } else {
    db = new SQL.Database();
  }
  db.run(SCHEMA);
  persistNow();
  return db;
}

function persistNow() {
  if (!db) return;
  const tmp = cfg.DB_FILE + '.tmp';
  fs.writeFileSync(tmp, Buffer.from(db.export()));
  fs.renameSync(tmp, cfg.DB_FILE);
}

function persist() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { persistNow(); } catch (e) { console.error('[db] persist failed', e.message); }
  }, 250);
}

function q(sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params.map((p) => (p === undefined ? null : p)));
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
}
function get(sql, params = []) { return q(sql, params)[0] || null; }
function run(sql, params = []) {
  db.run(sql, params.map((p) => (p === undefined ? null : p)));
  persist();
}
function insert(sql, params = []) {
  run(sql, params);
  return get('SELECT last_insert_rowid() AS id').id;
}

module.exports = { initDb, q, get, run, insert, persistNow, persist };
