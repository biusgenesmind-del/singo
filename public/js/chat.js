/* SINGO messages & chat: realtime text, voice notes, media, gifts, stickers, reactions, typing */
import { S, api, uploadFile, $, $$, icon, avatarHtml, esc, timeAgo, fmtDur, linkify, debounce, onAction, toast, openSheet, closeSheets, confirmBox, navigate } from './util.js';
import { openPostSheet } from './feed.js';

let chatState = { id: null, other: null, messages: [], typers: new Map(), rec: null, replyTo: null, sheetMode: null };

export async function renderMessages(view) {
  S.activeChatId = null;
  view.innerHTML = `<div class="page-head">
      <h1 class="page-title">Messages</h1>
      <div class="row gap"><button class="icon-btn" data-act="new-chat" aria-label="New message">${icon('plus', 22)}</button></div>
    </div>
    <div class="row gap pad-x wrap" id="quick-friends"></div>
    <div id="conv-list" class="conv-list"><div class="row gap center pad-l"><span class="spinner"></span></div></div>`;
  onAction('new-chat', openNewChatPicker);
  loadConversations(view);
}

async function loadConversations(view) {
  const box = $('#conv-list', view);
  if (!box) return;
  try {
    const [{ conversations }, sug] = await Promise.all([api('/api/conversations'), api('/api/users/suggestions').catch(() => ({ users: [] }))]);
    const qf = $('#quick-friends', view);
    const users = sug.users || sug.suggestions || [];
    if (qf) qf.innerHTML = users.slice(0, 8).map((u) => `<button class="quick-friend" data-act="open-chat-user" data-user="${u.id}" aria-label="${esc(u.username)}">
        <span class="av-wrap">${avatarHtml(u, 52)}</span><span class="tiny clip">${esc(u.username)}</span></button>`).join('');
    if (!conversations.length) {
      box.innerHTML = `<div class="empty-state"><div class="es-ic">${icon('chat', 40)}</div><b>No conversations yet</b>
        <p class="muted small">Start chatting with someone from the suggestions above. Voice notes, gifts and stickers are ready when you are.</p></div>`;
      return;
    }
    box.innerHTML = conversations.map(convRow).join('');
    box._convs = conversations;
  } catch (e) {
    box.innerHTML = `<p class="err-text center pad">${esc(e.message || 'Could not load messages')}</p>`;
  }
}

function convRow(c) {
  const last = c.lastMessage;
  const preview = !last ? 'Start the conversation' : last.deleted ? 'Message deleted' : last.kind === 'voice' ? '🎤 Voice message' : last.kind === 'gift' ? '🎁 ' + (last.body || 'Gift') : last.kind === 'image' ? '📷 Photo' : last.kind === 'sticker' ? '✨ Sticker' : esc(last.body || '').slice(0, 70);
  const mine = last && last.senderId === S.me.id ? 'You: ' : '';
  return `<button class="conv-row glass" data-act="open-conv" data-id="${c.id}" data-user="${c.other.id}">
      <span class="av-wrap">${avatarHtml(c.other, 52, S.online.has(c.other.id) ? 'av-online' : '')}</span>
      <span class="col grow"><span class="row between"><b class="clip">${esc(c.other.username)}${c.other.verified ? ' ' + icon('verified', 14) : ''}</b><span class="muted tiny">${timeAgo(c.lastAt)}</span></span>
        <span class="row between"><span class="muted small clip">${mine}${preview}</span>${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</span></span>
    </button>`;
}

onAction('open-conv', (btn) => navigate('/chats/' + btn.dataset.id));
onAction('open-chat-user', async (btn) => {
  try {
    const res = await api('/api/conversations', { method: 'POST', body: { userId: Number(btn.dataset.user) } });
    navigate('/chats/' + res.id);
  } catch (e) { toast(e.message || 'Cannot open chat', 'err'); }
});

async function openNewChatPicker() {
  openSheet({
    title: 'New message',
    html: `<input class="input" id="newchat-q" placeholder="Search people…" autocomplete="off"><div id="newchat-res" class="pad-t"><div class="row gap"><span class="spinner"></span></div></div>`,
    onMount(sheet) {
      const q = $('#newchat-q', sheet), res = $('#newchat-res', sheet);
      const run = debounce(async () => {
        try {
          const data = await api('/api/search?q=' + encodeURIComponent(q.value.trim()));
          const users = (data.users || []).filter((u) => u.id !== S.me.id);
          res.innerHTML = users.length ? users.map((u) => `<button class="conv-row glass" data-act="open-chat-user" data-user="${u.id}">
              <span class="av-wrap">${avatarHtml(u, 46)}</span><span class="col grow"><b>${esc(u.username)}</b><span class="muted tiny">${esc(u.fullName || '')}</span></span></button>`).join('') : '<p class="empty">No users found</p>';
        } catch (e) { res.innerHTML = `<p class="err-text">${esc(e.message)}</p>`; }
      }, 280);
      q.addEventListener('input', run);
      q.focus();
    }
  });
}

/* ------------------------------ chat view ------------------------------ */
export async function renderChat(view, convId) {
  const id = Number(convId);
  chatState = { id, other: null, messages: [], typers: new Map(), rec: null, replyTo: null, sheetMode: null };
  S.activeChatId = id;
  view.innerHTML = `<div class="chat-view">
      <div class="chat-head glass" id="chat-head"></div>
      <div class="chat-scroll" id="chat-scroll"><div class="row gap center pad"><span class="spinner"></span></div></div>
      <div id="typing-line" class="typing-line"></div>
      <div class="chat-compose glass" id="chat-compose"></div>
    </div>`;
  try {
    const data = await api('/api/conversations/' + id + '/messages');
    chatState.other = data.other;
    chatState.messages = data.messages || [];
    drawChatHead();
    drawComposer();
    paintMessages(true);
  } catch (e) {
    $('#chat-scroll', view).innerHTML = `<div class="empty-state"><div class="es-ic">${icon('chat', 40)}</div><b>Chat unavailable</b><p class="muted small">${esc(e.message || '')}</p><button class="btn" data-act="go-messages">Back to messages</button></div>`;
    onAction('go-messages', () => navigate('/messages'));
  }
}

function drawChatHead() {
  const u = chatState.other; if (!u) return;
  const head = $('#chat-head');
  if (!head) return;
  head.innerHTML = `<button class="icon-btn" data-act="chat-back" aria-label="Back">${icon('back', 22)}</button>
    <button class="row gap grow chat-who" data-act="open-profile" data-username="${esc(u.username)}">
      <span class="av-wrap">${avatarHtml(u, 40, S.online.has(u.id) ? 'av-online' : '')}</span>
      <span class="col"><b class="clip">${esc(u.username)}${u.verified ? ' ' + icon('verified', 14) : ''}</b>
        <span class="muted tiny" id="chat-presence">${S.online.has(u.id) ? 'Active now' : u.lastSeen ? 'Last seen ' + timeAgo(u.lastSeen) : 'Offline'}</span></span>
    </button>
    <button class="icon-btn" data-act="chat-info" aria-label="Chat options">${icon('info', 22)}</button>`;
  onAction('chat-back', () => { S.activeChatId = null; navigate('/messages'); });
  onAction('open-profile', (btn) => { S.activeChatId = null; navigate('/u/' + btn.dataset.username); });
  onAction('chat-info', () => {
    openSheet({
      title: 'Chat with @' + u.username,
      html: `<div class="col gap">
          <button class="btn" data-act="chat-info-profile">${icon('users', 18)} View profile</button>
          <button class="btn" data-act="chat-info-block">${icon('shield', 18)} Block this user</button>
          <button class="btn danger" data-act="chat-info-clear">${icon('trash', 18)} Clear chat on my device</button>
        </div>`,
      onMount() {
        onAction('chat-info-profile', () => { closeSheets(); S.activeChatId = null; navigate('/u/' + u.username); });
        onAction('chat-info-block', async () => {
          if (!confirmBox('Block @' + u.username + '? They will not be able to message or find you.', 'Block')) return;
          try { await api('/api/users/' + u.id + '/block', { method: 'POST' }); toast('User blocked'); closeSheets(); S.activeChatId = null; navigate('/messages'); }
          catch (e) { toast(e.message || 'Could not block', 'err'); }
        });
        onAction('chat-info-clear', () => {
          const sc = $('#chat-scroll'); if (sc) sc.innerHTML = '';
          chatState.messages = []; closeSheets(); toast('Chat cleared on this device');
        });
      }
    });
  });
}

export function onChatMessage(msg) {
  if (!chatState.id || msg.conversationId !== chatState.id) return;
  if (chatState.messages.some((m) => m.id === msg.id)) return;
  chatState.messages.push(msg);
  paintMessages(false, msg);
  if (msg.senderId !== S.me.id) api('/api/messages/' + msg.id + '/read', { method: 'POST' }).catch(() => {});
  if (msg.kind === 'gift' && msg.gift && import('./app.js')) {
    import('./app.js').then((m) => m.burstGift && m.burstGift(msg.gift)).catch(() => {});
  }
}
export function onChatUpdate(upd) {
  if (!chatState.id || upd.conversationId !== chatState.id) return;
  const el = document.querySelector(`.bub-wrap[data-mid="${upd.messageId}"]`);
  const m = chatState.messages.find((x) => x.id === upd.messageId);
  if (m) Object.assign(m, upd);
  if (!el || !m) return;
  if (upd.reaction !== undefined) {
    let r = el.querySelector('.bub-react');
    if (upd.reaction) {
      if (!r) { r = document.createElement('span'); r.className = 'bub-react'; el.appendChild(r); }
      r.textContent = upd.reaction;
    } else if (r) r.remove();
  }
  if (upd.deleted) {
    const b = el.querySelector('.bub'); if (b) { b.classList.add('deleted'); b.innerHTML = '<i>Message deleted</i>'; }
  }
  if (upd.body !== undefined && !upd.deleted) {
    const t = el.querySelector('.bub-text'); if (t) t.textContent = upd.body;
  }
  if (upd.readAt) {
    const tick = el.querySelector('.bub-tick'); if (tick) tick.innerHTML = icon('checks', 15);
  }
}
export function onChatRead(upd) {
  if (!chatState.id || upd.conversationId !== chatState.id) return;
  chatState.messages.forEach((m) => { if (m.senderId === S.me.id && !m.readAt) m.readAt = upd.readAt; });
  document.querySelectorAll('.bub-mine .bub-tick').forEach((t) => { t.innerHTML = icon('checks', 15); t.classList.add('read'); });
}
export function onChatTyping(data) {
  if (!chatState.id || data.conversationId !== chatState.id) return;
  const line = $('#typing-line'); if (!line) return;
  const who = data.from ?? data.userId;
  const stopped = data.stop === true || data.isTyping === false;
  if (stopped) chatState.typers.delete(who);
  else { chatState.typers.set(who, Date.now()); setTimeout(() => { if (chatState.typers.has(who) && Date.now() - chatState.typers.get(who) > 3500) { chatState.typers.delete(who); renderTyping(); } }, 3600); }
  renderTyping();
}
function renderTyping() {
  const line = $('#typing-line'); if (!line) return;
  if (!chatState.typers.size) { line.innerHTML = ''; return; }
  const name = chatState.other ? chatState.other.username : 'Someone';
  line.innerHTML = `<span class="typing-dots"><i></i><i></i><i></i></span> ${esc(name)} is typing…`;
}
export function onPresence(ids) {
  ids.forEach((id) => S.online.add(id));
  if (chatState.other && document.getElementById('chat-presence')) {
    $('#chat-presence').textContent = S.online.has(chatState.other.id) ? 'Active now' : 'Offline';
  }
}

function paintMessages(reset, added) {
  const sc = $('#chat-scroll');
  if (!sc) return;
  if (reset) {
    if (!chatState.messages.length) {
      sc.innerHTML = `<div class="empty-state small"><div class="es-ic">${icon('chat', 36)}</div><b>Say hi to @${esc(chatState.other ? chatState.other.username : '')}</b>
        <p class="muted small">Send a text, a voice note, a photo or a gift to get started.</p></div>`;
      return;
    }
    sc.innerHTML = `<div class="chat-day">Today</div>` + chatState.messages.map(messageHtml).join('');
    scrollChat(true);
    return;
  }
  if (added) {
    const empty = $('.empty-state', sc); if (empty) empty.remove();
    sc.insertAdjacentHTML('beforeend', messageHtml(added));
    const el = sc.lastElementChild;
    if (el && el.animate && !S.reduceMotion) el.animate([{ opacity: 0, transform: 'translateY(10px) scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
    scrollChat(true);
  } else {
    sc.innerHTML = `<div class="chat-day">Today</div>` + chatState.messages.map(messageHtml).join('');
  }
  recountUnreadSeen();
}
function scrollChat(smooth) {
  const sc = $('#chat-scroll'); if (!sc) return;
  sc.scrollTo({ top: sc.scrollHeight, behavior: smooth && !S.reduceMotion ? 'smooth' : 'auto' });
}
function recountUnreadSeen() { /* opening the chat marks messages read already */ }

function waveformHtml(wave) {
  const arr = Array.isArray(wave) && wave.length ? wave : [0.2, 0.5, 0.8, 0.4, 0.6, 0.9, 0.3, 0.7, 0.5, 0.2];
  return `<span class="wave" aria-hidden="true">${arr.map((v) => `<i style="height:${Math.max(8, Math.round((v || 0.2) * 100))}%"></i>`).join('')}</span>`;
}

function messageHtml(m) {
  const mine = m.senderId === S.me.id;
  if (m.deleted) {
    return `<div class="bub-wrap ${mine ? 'mine' : 'theirs'}" data-mid="${m.id}"><div class="bub deleted"><i>Message deleted</i></div></div>`;
  }
  let inner = '';
  if (m.kind === 'voice') {
    const a = m.audio || {};
    inner = `<div class="bub-voice">
        <button class="voice-play" data-act="voice-play" aria-label="Play voice message">${icon('play', 20)}</button>
        <span class="col grow">${waveformHtml(a.waveform)}<span class="row between"><span class="muted tiny voice-time">${fmtDur(a.duration || 0)}</span>
          <button class="chip tiny speed-btn" data-act="voice-speed" aria-label="Playback speed">1×</button></span></span>
      </div>`;
  } else if (m.kind === 'gift' && m.gift) {
    inner = `<div class="bub-gift ${esc(m.gift.rarity || 'common')}">
        <button class="gift-emoji ${esc(m.gift.animation || 'gift-pop')}" data-act="gift-detail" data-slug="${esc(m.gift.slug)}" aria-label="${esc(m.gift.name)}">${esc(m.gift.emoji)}</button>
        <span class="col"><b class="small">${esc(m.gift.name)}</b><span class="muted tiny">${esc(m.gift.rarity || 'Gift')} gift</span></span>
      </div>`;
  } else if (m.kind === 'image' || m.kind === 'gif') {
    inner = `<img class="bub-img" data-act="open-media" data-url="${esc((m.media || {}).url || '')}" src="${esc((m.media || {}).url || '')}" alt="${esc(m.kind)}" loading="lazy">${m.body ? `<span class="bub-text">${linkify(m.body)}</span>` : ''}`;
  } else if (m.kind === 'video' || m.kind === 'audio') {
    inner = `<video class="bub-video" src="${esc((m.media || {}).url || '')}" controls playsinline preload="metadata"></video>${m.body ? `<span class="bub-text">${linkify(m.body)}</span>` : ''}`;
  } else if (m.kind === 'sticker') {
    inner = `<span class="bub-sticker" data-act="open-sticker" data-value="${esc(m.body)}">${esc(m.body)}</span>`;
  } else if (m.kind === 'shared_post') {
    const md = m.media || {};
    inner = `<button class="bub-shared" data-act="open-shared-post" data-id="${m.postId || ''}">
        ${md.thumb ? `<img src="${esc(md.thumb)}" alt="Shared ${esc(md.type || 'post')}">` : `<span class="shared-ic">${icon(md.type === 'reel' ? 'reels' : 'post', 28)}</span>`}
        <span class="col"><b class="small">${md.type === 'reel' ? 'Shared a reel' : 'Shared a post'}</b><span class="muted tiny">Tap to view</span></span></button>${m.body ? `<span class="bub-text">${linkify(m.body)}</span>` : ''}`;
  } else {
    inner = `<span class="bub-text">${linkify(m.body || '')}</span>`;
  }
  const reply = m.replyTo ? chatState.messages.find((x) => x.id === m.replyTo) : null;
  const replyHtml = reply ? `<div class="bub-reply-quote">${reply.kind === 'voice' ? '🎤 Voice message' : reply.kind === 'gift' ? '🎁 ' + esc(reply.body || '') : esc((reply.body || '').slice(0, 60))}</div>` : '';
  const reactions = ['❤️', '😂', '😍', '🔥', '👍', '😢', '🎉', '🙏'];
  return `<div class="bub-wrap ${mine ? 'mine' : 'theirs'}" data-mid="${m.id}">
      <div class="bub ${mine ? 'bub-mine' : ''}" data-act="bub-menu" data-id="${m.id}">
        ${replyHtml}${inner}
        <span class="bub-meta"><span class="tiny">${timeAgo(m.createdAt)}${m.editedAt ? ' · edited' : ''}</span>${mine ? `<span class="bub-tick ${m.readAt ? 'read' : ''}">${icon(m.readAt ? 'checks' : 'check', 15)}</span>` : ''}</span>
      </div>
      ${m.reaction ? `<span class="bub-react">${esc(m.reaction)}</span>` : ''}
      <div class="react-bar glass">${reactions.map((r) => `<button data-act="bub-react" data-id="${m.id}" data-emoji="${r}">${r}</button>`).join('')}
        <button data-act="bub-reply" data-id="${m.id}" aria-label="Reply">${icon('reply', 16)}</button>
        <button data-act="bub-copy" data-id="${m.id}" aria-label="Copy">${icon('copy', 16)}</button>
        ${mine ? `<button data-act="bub-delete" data-id="${m.id}" aria-label="Delete">${icon('trash', 16)}</button>` : ''}</div>
    </div>`;
}

/* ------------------------------ message actions ------------------------------ */
let playingVoice = null;
onAction('voice-play', (btn) => {
  const wrap = btn.closest('.bub-wrap'); const id = Number(wrap.dataset.mid);
  const m = chatState.messages.find((x) => x.id === id); if (!m || !m.audio || !m.audio.url) return toast('Voice note unavailable', 'err');
  const bubble = btn.closest('.bub');
  if (playingVoice && playingVoice.id === id) {
    if (playingVoice.audio.paused) { playingVoice.audio.play(); btn.innerHTML = icon('pause', 20); }
    else { playingVoice.audio.pause(); btn.innerHTML = icon('play', 20); }
    return;
  }
  if (playingVoice) { playingVoice.audio.pause(); playingVoice.btn.innerHTML = icon('play', 20); }
  const audio = new Audio(m.audio.url);
  audio.playbackRate = Number(btn.closest('.bub-voice').querySelector('.speed-btn').dataset.speed || 1);
  playingVoice = { id, audio, btn };
  const wave = btn.closest('.bub-voice').querySelector('.wave');
  const bars = wave ? [...wave.children] : [];
  const timeEl = btn.closest('.bub-voice').querySelector('.voice-time');
  const dur = m.audio.duration || audio.duration || 0;
  audio.addEventListener('timeupdate', () => {
    if (timeEl) timeEl.textContent = fmtDur(Math.max(0, dur - audio.currentTime));
    if (bars.length) bars.forEach((b, i) => b.classList.toggle('on', i / bars.length <= audio.currentTime / (audio.duration || dur || 1)));
  });
  audio.addEventListener('ended', () => { btn.innerHTML = icon('play', 20); bars.forEach((b) => b.classList.remove('on')); if (timeEl) timeEl.textContent = fmtDur(dur); playingVoice = null; });
  audio.addEventListener('error', () => { toast('Could not play voice note', 'err'); btn.innerHTML = icon('play', 20); playingVoice = null; });
  btn.innerHTML = icon('pause', 20);
  audio.play().catch(() => { toast('Tap again to allow playback', 'err'); btn.innerHTML = icon('play', 20); });
});
onAction('voice-speed', (btn) => {
  const speeds = [1, 1.5, 2, 0.5];
  const cur = Number(btn.dataset.speed || 1);
  const next = speeds[(speeds.indexOf(cur) + 1) % speeds.length] || 1;
  btn.dataset.speed = String(next); btn.textContent = next + '×';
  const wrap = btn.closest('.bub-wrap');
  if (playingVoice && wrap && Number(wrap.dataset.mid) === playingVoice.id) playingVoice.audio.playbackRate = next;
});
onAction('open-media', (btn) => {
  const url = btn.dataset.url; if (!url) return;
  openSheet({ title: 'Photo', html: `<img class="full-media" src="${esc(url)}" alt="Shared photo">` });
});
onAction('open-shared-post', (btn) => {
  const id = btn.dataset.id; if (!id) return;
  openPostSheet(Number(id));
});
onAction('open-sticker', (btn) => {
  const st = document.createElement('div'); st.className = 'sticker-burst'; st.textContent = btn.dataset.value;
  document.body.appendChild(st); setTimeout(() => st.remove(), 900);
});
onAction('gift-detail', (btn) => toast('Gift received 🎁'));

// Smart tap: opens the reaction/action bar (mobile-friendly) instead of blocking
onAction('bub-menu', (btn) => {
  document.querySelectorAll('.bub-wrap.menu-open').forEach((w) => { if (!btn.closest('.bub-wrap').contains(w)) w.classList.remove('menu-open'); });
  btn.closest('.bub-wrap').classList.toggle('menu-open');
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.bub-wrap')) document.querySelectorAll('.bub-wrap.menu-open').forEach((w) => w.classList.remove('menu-open'));
});
onAction('bub-react', async (btn) => {
  const id = Number(btn.dataset.id), emoji = btn.dataset.emoji;
  btn.closest('.bub-wrap').classList.remove('menu-open');
  try {
    const res = await api(`/api/messages/${id}/reaction`, { method: 'POST', body: { emoji } });
    const m = chatState.messages.find((x) => x.id === id); if (m) m.reaction = res.reaction;
    const wrap = document.querySelector(`.bub-wrap[data-mid="${id}"]`);
    if (wrap) {
      let r = wrap.querySelector('.bub-react');
      if (res.reaction) { if (!r) { r = document.createElement('span'); r.className = 'bub-react'; wrap.appendChild(r); } r.textContent = res.reaction; }
      else if (r) r.remove();
    }
  } catch (e) { toast(e.message || 'Could not react', 'err'); }
});
onAction('bub-reply', (btn) => {
  const id = Number(btn.dataset.id);
  chatState.replyTo = id;
  document.querySelectorAll('.bub-wrap.menu-open').forEach((w) => w.classList.remove('menu-open'));
  drawComposer();
  const inp = $('#msg-input'); if (inp) inp.focus();
});
onAction('bub-copy', (btn) => {
  const m = chatState.messages.find((x) => x.id === Number(btn.dataset.id));
  btn.closest('.bub-wrap').classList.remove('menu-open');
  if (!m) return;
  navigator.clipboard && navigator.clipboard.writeText(m.body || '').then(() => toast('Copied')).catch(() => {});
});
onAction('bub-delete', async (btn) => {
  const id = Number(btn.dataset.id);
  btn.closest('.bub-wrap').classList.remove('menu-open');
  if (!confirmBox('Delete this message?', 'Delete', true)) return;
  try {
    await api('/api/messages/' + id, { method: 'DELETE' });
    const m = chatState.messages.find((x) => x.id === id); if (m) { m.deleted = true; m.body = ''; }
    const wrap = document.querySelector(`.bub-wrap[data-mid="${id}"]`);
    if (wrap) { const b = wrap.querySelector('.bub'); b.classList.add('deleted'); b.innerHTML = '<i>Message deleted</i>'; wrap.classList.remove('menu-open'); }
  } catch (e) { toast(e.message || 'Could not delete', 'err'); }
});

/* ------------------------------ composer ------------------------------ */
function drawComposer() {
  const box = $('#chat-compose'); if (!box) return;
  const reply = chatState.replyTo ? chatState.messages.find((m) => m.id === chatState.replyTo) : null;
  box.innerHTML = `
    ${reply ? `<div class="reply-strip"><span class="clip small">Replying to: ${reply.kind === 'voice' ? '🎤 Voice message' : esc((reply.body || '').slice(0, 70))}</span><button class="icon-btn tiny" data-act="cancel-reply" aria-label="Cancel reply">${icon('close', 16)}</button></div>` : ''}
    <div class="attach-row">
      <button class="icon-btn" data-act="attach-photo" aria-label="Send photo">${icon('image', 22)}</button>
      <button class="icon-btn" data-act="attach-gift" aria-label="Send gift">${icon('gift', 22)}</button>
      <button class="icon-btn" data-act="attach-sticker" aria-label="Send sticker">${icon('sticker', 22)}</button>
      <button class="icon-btn" data-act="attach-mic-hint" aria-label="Record voice note" id="mic-hint">${icon('mic', 22)}</button>
    </div>
    <div class="composer-row">
      <input class="input msg-input" id="msg-input" placeholder="Message…" autocomplete="off" maxlength="4000">
      <button class="icon-btn send-btn" data-act="send-text" id="send-btn" aria-label="Send message">${icon('send', 22)}</button>
      <button class="icon-btn rec-btn" data-act="record-start" id="rec-btn" aria-label="Hold to record voice message">${icon('mic', 22)}</button>
    </div>`;
  const inp = $('#msg-input');
  let typingSent = false, stopTimer = null;
  const emitTyping = (stop) => { if (S.socket && chatState.id && chatState.other) S.socket.emit('typing', { to: chatState.other.id, isTyping: !stop, conversationId: chatState.id }); };
  inp.addEventListener('input', () => {
    if (!typingSent) { typingSent = true; emitTyping(false); }
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => { typingSent = false; emitTyping(true); }, 1800);
  });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); } });
  onAction('cancel-reply', () => { chatState.replyTo = null; drawComposer(); });
  onAction('attach-mic-hint', () => toast('Hold the mic button at bottom-right to record a voice note'));
  onAction('send-text', sendText);
}

async function sendText() {
  const inp = $('#msg-input'); if (!inp) return;
  const body = inp.value.trim(); if (!body) return;
  inp.value = '';
  if (S.socket && chatState.id && chatState.other) S.socket.emit('typing', { to: chatState.other.id, isTyping: false, conversationId: chatState.id });
  await sendMessage({ kind: 'text', body });
}

async function sendMessage(payload) {
  if (!chatState.id) return null;
  try {
    const res = await api(`/api/conversations/${chatState.id}/messages`, { method: 'POST', body: { ...payload, replyTo: chatState.replyTo || undefined } });
    chatState.replyTo = null;
    if ($('#chat-compose')) drawComposer();
    onChatMessage(res.message);
    return res.message;
  } catch (e) { toast(e.message || 'Message failed', 'err'); return null; }
}

/* photo */
onAction('attach-photo', () => {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*,video/*';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    toast('Uploading…');
    try {
      const up = await uploadFile(f);
      const kind = f.type.startsWith('video') ? 'video' : 'image';
      await sendMessage({ kind, media: { url: up.url, mime: f.type, name: up.name, size: up.size } });
    } catch (e) { toast(e.message || 'Upload failed', 'err'); }
  };
  inp.click();
});
/* sticker */
const STICKERS = ['😂', '❤️', '🔥', '🥳', '😍', '😎', '🤩', '😭', '👍', '🙏', '💀', '✨', '🎉', '🫶', '🕺', '🤡', '👑', '🧠', '💎', '🎯', '🥰', '😴', '🤯', '🫠'];
onAction('attach-sticker', () => {
  openSheet({
    title: 'Animated stickers',
    html: `<div class="sticker-grid">${STICKERS.map((s) => `<button class="sticker-item" data-act="send-sticker" data-value="${s}">${s}</button>`).join('')}</div>`,
    onMount() {
      onAction('send-sticker', async (btn) => {
        const v = btn.dataset.value; closeSheets();
        const el = document.createElement('div'); el.className = 'sticker-burst'; el.textContent = v; document.body.appendChild(el);
        setTimeout(() => el.remove(), 900);
        await sendMessage({ kind: 'sticker', body: v });
      });
    }
  });
});
/* gifts */
onAction('attach-gift', async () => {
  try {
    const [{ gifts }, { inventory }] = await Promise.all([api('/api/gifts/catalog'), api('/api/gifts/inventory')]);
    const inv = new Map((inventory || []).map((i) => [i.giftSlug || i.slug || i.gift_slug, i.count]));
    openSheet({
      title: 'Send a gift',
      html: `<div class="gift-grid">${gifts.map((g) => {
          const count = inv.get(g.slug) || 0;
          return `<button class="gift-card ${esc(g.rarity)} ${count ? '' : 'empty-gift'}" data-act="send-gift" data-slug="${esc(g.slug)}">
              <span class="gift-emoji ${esc(g.animation || 'gift-pop')}">${esc(g.emoji)}</span>
              <b class="small">${esc(g.name)}</b><span class="muted tiny">${esc(g.rarity)} · ${count} left</span>
            </button>`;
        }).join('')}</div>
        <p class="muted tiny pad-t">Gift inventory is refreshed from your SINGO wallet. Gifts arrive instantly with an animation on the recipient's screen.</p>`,
      onMount() {
        onAction('send-gift', async (btn) => {
          const slug = btn.dataset.slug;
          if ((inv.get(slug) || 0) < 1) return toast('You have none of these gifts left', 'err');
          closeSheets();
          const msg = await sendMessage({ kind: 'gift', giftSlug: slug });
          if (msg && msg.gift) { import('./app.js').then((m) => m.burstGift && m.burstGift(msg.gift)).catch(() => {}); }
        });
      }
    });
  } catch (e) { toast(e.message || 'Could not load gifts', 'err'); }
});

/* ------------------------------ voice recording ------------------------------ */
const MAX_REC_SEC = 120;
onAction('record-start', async () => {
  if (chatState.rec) { await finishRecording(false); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    return toast('Voice recording is not supported on this device/browser', 'err');
  }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch { return toast('Microphone permission is required to record voice notes', 'err'); }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
  let mr;
  try { mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 48000 } : undefined); }
  catch (e) { stream.getTracks().forEach((t) => t.stop()); return toast('Recording could not start', 'err'); }
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  const src = ac.createMediaStreamSource(stream);
  const analyser = ac.createAnalyser();
  analyser.fftSize = 256; analyser.smoothingTimeConstant = 0.6;
  src.connect(analyser);
  const buf = new Uint8Array(analyser.frequencyBinCount);
  const chunks = []; const samples = [];
  const startedAt = Date.now();
  chatState.rec = { mr, stream, ac, analyser, buf, chunks, samples, startedAt, mime, cancelled: false, timer: null, raf: null };
  mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  mr.onstop = () => finalizeRecording();
  mr.start(250);
  const box = $('#chat-compose');
  if (box) {
    box.innerHTML = `<div class="rec-strip glass" id="rec-strip">
        <span class="rec-dot"></span><span class="rec-time" id="rec-time">0:00</span>
        <span class="voice-wave rec-wave" id="rec-wave" aria-hidden="true">${Array.from({ length: 26 }, () => '<i></i>').join('')}</span>
        <button class="icon-btn" data-act="record-cancel" aria-label="Cancel recording">${icon('close', 20)}</button>
        <button class="icon-btn acc" data-act="record-stop" aria-label="Send voice message">${icon('send', 22)}</button>
      </div>
      <p class="muted tiny center">Recording voice note… tap send to deliver, or × to cancel.</p>`;
    onAction('record-stop', () => finishRecording(false));
    onAction('record-cancel', () => finishRecording(true));
  }
  const bars = $$('#rec-wave i');
  const tick = () => {
    const r = chatState.rec; if (!r) return;
    const el = Date.now() - r.startedAt;
    const secs = el / 1000;
    const tEl = $('#rec-time'); if (tEl) tEl.textContent = fmtDur(secs);
    r.analyser.getByteTimeDomainData(r.buf);
    let sum = 0, peak = 0;
    for (let i = 0; i < r.buf.length; i++) { const v = (r.buf[i] - 128) / 128; sum += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); }
    const rms = Math.sqrt(sum / r.buf.length);
    r.samples.push(Math.min(1, rms * 4.2));
    const head = Math.max(0, r.samples.length - bars.length);
    for (let i = 0; i < bars.length; i++) {
      const v = r.samples[head + i] || 0;
      bars[i].style.height = Math.max(10, Math.round(v * 100)) + '%';
      bars[i].classList.toggle('on', i / bars.length >= 0.55);
    }
    if (secs >= MAX_REC_SEC) { finishRecording(false); return; }
    r.raf = requestAnimationFrame(tick);
  };
  tick();
});

async function finishRecording(cancel) {
  const r = chatState.rec; if (!r) return;
  r.cancelled = cancel;
  if (r.raf) cancelAnimationFrame(r.raf);
  try { if (r.mr.state !== 'inactive') r.mr.stop(); } catch { /* noop */ }
}

async function finalizeRecording() {
  const r = chatState.rec; if (!r) return;
  chatState.rec = null;
  r.stream.getTracks().forEach((t) => t.stop());
  try { r.ac.close(); } catch { /* noop */ }
  drawComposer();
  if (r.cancelled) return;
  const blob = new Blob(r.chunks, { type: r.mime || 'audio/webm' });
  if (blob.size < 800) return toast('Recording too short — hold the mic a little longer', 'err');
  const duration = Math.max(0.5, (Date.now() - r.startedAt) / 1000);
  // normalise waveform to 24 bars
  const src = r.samples.length ? r.samples : [0.2];
  const N = 24;
  const wave = Array.from({ length: N }, (_, i) => {
    const a = Math.floor((i / N) * src.length), b = Math.max(a + 1, Math.floor(((i + 1) / N) * src.length));
    const slice = src.slice(a, b); const m = slice.reduce((x, y) => x + y, 0) / Math.max(1, slice.length);
    const mx = Math.max(...src) || 1;
    return +Math.max(0.14, Math.min(1, (m / mx))).toFixed(2);
  });
  const ext = (r.mime || '').includes('mp4') ? 'm4a' : 'webm';
  try {
    toast('Sending voice note…');
    const up = await uploadFile(new File([blob], `voice-${Date.now()}.${ext}`, { type: r.mime || 'audio/webm' }));
    await sendMessage({ kind: 'voice', audio: { url: up.url, duration: +duration.toFixed(1), waveform: wave, mime: r.mime || 'audio/webm' } });
  } catch (e) { toast(e.message || 'Voice message failed to send', 'err'); }
}
