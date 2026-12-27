'use strict';
// Central runtime configuration. Secrets can be overridden with environment variables.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function loadOrCreateSecret(name) {
  const f = path.join(DATA_DIR, name);
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  const s = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
}

module.exports = {
  ROOT,
  DATA_DIR,
  UPLOAD_DIR,
  DB_FILE: path.join(DATA_DIR, 'singo.sqlite'),
  PORT: Number(process.env.PORT || 3000),
  AUTH_SECRET: process.env.AUTH_SECRET || loadOrCreateSecret('auth.secret'),
  // Spotify credentials supplied by the product owner (PDF 3). Override via env in production.
  SPOTIFY_CLIENT_ID: process.env.SPOTIFY_CLIENT_ID || 'f7812abf3fc64cdbb1c99ad08de2b6a5',
  SPOTIFY_CLIENT_SECRET: process.env.SPOTIFY_CLIENT_SECRET || '40a156e92b084d798a0d4b99f35d812e',
  MAX_UPLOAD_MB: Number(process.env.MAX_UPLOAD_MB || 150),
};
