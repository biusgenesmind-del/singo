/* SINGO Create studio: upload, real signal extraction, AI effects editor, music trim, publish */
import { S, api, uploadFile, $, $$, icon, avatarHtml, esc, toast, openSheet, closeSheets, navigate, onAction, fmtDur } from './util.js';
import { createFxLayer, STICKER_PACK, EFFECT_MOTIONS } from './effects.js';

let C = null;

export function renderCreate(view, query = {}) {
  S.activeChatId = null;
  const type = ['post', 'reel', 'story'].includes(query.type) ? query.type : 'post';
  C = {
    type, file: null, media: null, thumb: null, durationMs: 0, signals: null, plan: null,
    music: null, analyzing: false, publishing: false, videoEl: null, fxPreview: null, objectUrl: null,
  };
  view.innerHTML = `<div class="create-wrap">
    <div class="sec-title">${type === 'reel' ? 'New reel' : type === 'story' ? 'New story' : 'New post'}</div>
    <div class="kind-tabs glass" role="tablist">
      ${['post', 'reel', 'story'].map((t) => `<button class="kind-tab ${t === type ? 'on' : ''}" data-act="create-kind" data-kind="${t}" role="tab">${t === 'post' ? 'Post' : t === 'reel' ? 'Reel' : 'Story'}</button>`).join('')}
    </div>
    <div id="create-stage"></div>
    <div id="create-meta"></div>
  </div>`;
  drawStage(view);
}

onAction('create-kind', (btn) => {
  const kind = btn.dataset.kind;
  if (C && C.media && kind !== C.type) {
    if (!confirmBox('Switching will reset your current draft. Continue?')) return;
  }
  navigate('/create?type=' + kind);
});

function drawStage(view) {
  const stage = $('#create-stage', view);
  const meta = $('#create-meta', view);
  if (!C.media) {
    stage.innerHTML = `<label class="dropzone glass" id="dropzone">
        <input type="file" id="file-input" accept="${C.type === 'story' ? 'image/*,video/*' : C.type === 'reel' ? 'video/*' : 'image/*,video/*'}" hidden>
        <div class="dz-ic">${icon('plus', 34)}</div>
        <b>${C.type === 'reel' ? 'Upload a video for your reel' : C.type === 'post' ? 'Upload a photo or video' : 'Upload a photo or video for your story'}</b>
        <span class="muted small">Tap to choose from your device${C.type === 'reel' ? ' · MP4, WebM, MOV' : ''}</span>
      </label>
      <p class="muted tiny center pad-t">Supported: JPG, PNG, WebP, HEIC, MP4, WebM, MOV · up to ${C.type === 'reel' ? '200' : '120'} MB</p>`;
    const input = $('#file-input', stage);
    stage.addEventListener('click', (e) => { if (e.target.closest('#dropzone')) input.click(); });
    input.addEventListener('change', () => pickFile(input.files[0], view));
    stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('drag'); });
    stage.addEventListener('dragleave', () => stage.classList.remove('drag'));
    stage.addEventListener('drop', (e) => { e.preventDefault(); stage.classList.remove('drag'); pickFile(e.dataTransfer.files[0], view); });
    meta.innerHTML = '';
    return;
  }
  stage.innerHTML = '';
  meta.innerHTML = '';
  drawPreview(view);
  drawMeta(view);
  scheduleAnalyze(view);
}

async function pickFile(file, view) {
  if (!file) return;
  const isVideo = file.type.startsWith('video');
  if (C.type === 'reel' && !isVideo) return toast('Reels need a video file', 'err');
  if (!file.type.startsWith('image') && !isVideo) return toast('Choose an image or video', 'err');
  C.file = file;
  C.media = null; C.plan = null; C.signals = null; C.durationMs = 0; C.thumb = null;
  C.objectUrl = URL.createObjectURL(file);
  drawStage(view);
  try {
    const uploaded = await uploadFile(file, (p) => {
      const bar = $('#create-progress', view);
      if (bar) bar.textContent = `Uploading… ${p}%`;
    });
    C.media = uploaded;
    drawMeta(view);
  } catch (e) {
    toast(e.message || 'Upload failed', 'err');
    C.file = null;
  }
}

function drawPreview(view) {
  const stage = $('#create-stage', view);
  const isVideo = C.file.type.startsWith('video');
  const src = (C.media && C.media.url) || C.objectUrl;
  stage.innerHTML = `${isVideo ? `<div class="ai-preview glass" id="ai-preview">
      <video id="create-video" class="create-video" src="${esc(src)}" controls playsinline muted preload="auto" poster="${esc(C.thumb || '')}"></video>
      <div class="fx-host" data-fx-host></div>
    </div>` : `<div class="ai-preview glass" id="ai-preview"><img class="pm-img" src="${esc(src)}" alt="Selected media"><div class="fx-host" data-fx-host></div></div>`}
    <div class="row gap pad-t"><button class="btn tiny" data-act="create-replace">Replace media</button><span class="muted tiny" id="create-progress">${C.media ? 'Uploaded ✓' : 'Uploading…'}</span></div>`;
  onAction('create-replace', () => {
    if (C.objectUrl) URL.revokeObjectURL(C.objectUrl);
    C = { ...C, file: null, media: null, thumb: null, plan: null, signals: null, durationMs: 0, objectUrl: null };
    drawStage(view);
  });
  const video = $('#create-video', stage);
  C.videoEl = video;
  if (video) {
    video.addEventListener('loadedmetadata', () => { C.durationMs = Math.round((video.duration || 0) * 1000); });
    const host = $('[data-fx-host]', stage);
    C.fxPreview = createFxLayer(host, C.plan);
    let raf = null, last = -1;
    const tick = () => {
      if (!video.isConnected) return;
      const t = Math.round(video.currentTime * 1000);
      if (t !== last) { C.fxPreview.update(t); last = t; }
      raf = requestAnimationFrame(tick);
    };
    video.addEventListener('play', () => { if (!raf) raf = requestAnimationFrame(tick); });
    video.addEventListener('pause', () => { if (raf) { cancelAnimationFrame(raf); raf = null; } C.fxPreview.update(Math.round(video.currentTime * 1000)); });
    video.addEventListener('ended', () => C.fxPreview.update(0));
    video.addEventListener('seeked', () => C.fxPreview.update(Math.round(video.currentTime * 1000)));
  }
}

/* ------------------------------ signal extraction ------------------------------ */
function seekTo(video, t) {
  return new Promise((resolve) => {
    let done = false;
    const ok = () => { if (done) return; done = true; video.removeEventListener('seeked', ok); resolve(); };
    video.addEventListener('seeked', ok);
    setTimeout(ok, 1200);
    try { video.currentTime = t; } catch { ok(); }
  });
}

async function extractSignals(file) {
  const out = { motion: [], brightness: [], saturation: [], energy: [], peaks: [], speechRatio: 0, hasAudio: false, durationMs: 0, samples: 0, avgMotion: 0, avgBrightness: 0, avgSaturation: 0 };
  if (file.type.startsWith('video')) {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.src = url; v.muted = true; v.playsInline = true; v.preload = 'auto';
    await new Promise((res) => { v.onloadedmetadata = () => res(); v.onerror = () => res(); setTimeout(res, 4000); });
    const dur = v.duration && isFinite(v.duration) ? v.duration : 0;
    out.durationMs = Math.round(dur * 1000);
    if (dur > 0.2) {
      const W = 40, H = 40;
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      const n = Math.min(28, Math.max(8, Math.round(dur * 2)));
      let prev = null;
      for (let i = 0; i < n; i++) {
        await seekTo(v, dur * ((i + 0.5) / n));
        try { ctx.drawImage(v, 0, 0, W, H); } catch { break; }
        const d = ctx.getImageData(0, 0, W, H).data;
        let lum = 0, sat = 0, diff = 0;
        for (let p = 0; p < d.length; p += 4) {
          const r = d[p], g = d[p + 1], b = d[p + 2];
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          lum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
          sat += mx === 0 ? 0 : (mx - mn) / mx;
          if (prev) diff += Math.abs(r - prev[p]) + Math.abs(g - prev[p + 1]) + Math.abs(b - prev[p + 2]);
        }
        const px = d.length / 4;
        out.brightness.push(+(lum / px / 255).toFixed(3));
        out.saturation.push(+(sat / px).toFixed(3));
        out.motion.push(prev ? +(diff / (px * 3) / 255).toFixed(3) : 0);
        prev = d;
        out.samples++;
      }
    }
    URL.revokeObjectURL(url);
    out.avgMotion = +(out.motion.reduce((a, b) => a + b, 0) / Math.max(1, out.motion.length)).toFixed(3);
    out.avgBrightness = +(out.brightness.reduce((a, b) => a + b, 0) / Math.max(1, out.brightness.length)).toFixed(3);
    out.avgSaturation = +(out.saturation.reduce((a, b) => a + b, 0) / Math.max(1, out.saturation.length)).toFixed(3);
  }
  // audio analysis (video container audio is decoded when the browser supports it, e.g. MP4/WebM)
  try {
    const buf = await file.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      const ac = new AC();
      const decoded = await ac.decodeAudioData(buf.slice(0));
      const ch = decoded.getChannelData(0);
      const sr = decoded.sampleRate;
      const win = Math.max(1, Math.floor(sr * 0.2));
      let zeroCross = 0, loudFrames = 0, frames = 0;
      for (let i = 0; i < ch.length; i += win) {
        const end = Math.min(ch.length, i + win);
        let sum = 0, zc = 0;
        for (let j = i; j < end; j++) {
          sum += ch[j] * ch[j];
          if (j > i && (ch[j] >= 0) !== (ch[j - 1] >= 0)) zc++;
        }
        const rms = Math.sqrt(sum / Math.max(1, end - i));
        out.energy.push(+rms.toFixed(4));
        if (rms > 0.035) loudFrames++;
        frames++;
        zeroCross += zc;
      }
      out.speechRatio = frames ? +(loudFrames / frames).toFixed(3) : 0;
      out.hasAudio = out.energy.some((e) => e > 0.012);
      out.zeroCrossRate = +(zeroCross / Math.max(1, ch.length / sr) / 1000).toFixed(2);
      // local energy peaks (beat/action accents)
      const en = out.energy;
      for (let i = 2; i < en.length - 2; i++) {
        if (en[i] > en[i - 1] * 1.35 && en[i] > en[i - 2] * 1.2 && en[i] > 0.05) out.peaks.push(i);
      }
      if (!out.durationMs) out.durationMs = Math.round(decoded.duration * 1000);
      ac.close();
    }
  } catch { out.hasAudio = false; }
  return out;
}

async function scheduleAnalyze(view) {
  if (!C.file || C.analyzing) return;
  C.analyzing = true;
  const host = $('#ai-status', view);
  if (host) host.innerHTML = `<span class="spinner"></span> Analysing your content with SINGO AI…`;
  try {
    const signals = await extractSignals(C.file);
    C.signals = signals;
    if (signals.durationMs && !C.durationMs) C.durationMs = signals.durationMs;
    const res = await api('/api/ai/analyze', {
      method: 'POST',
      body: {
        caption: ($('#create-caption') && $('#create-caption').value) || '',
        durationMs: C.durationMs || signals.durationMs || 15000,
        motion: signals.motion, energy: signals.energy, brightness: signals.brightness,
        peaks: signals.peaks, speechRatio: signals.speechRatio, hasAudio: signals.hasAudio,
        avgMotion: signals.avgMotion, avgBrightness: signals.avgBrightness, avgSaturation: signals.avgSaturation,
        type: C.type,
      },
    });
    C.plan = res.plan || res;
    if (C.fxPreview) C.fxPreview.setPlan(C.plan);
    drawMeta(view);
    if (C.fxPreview) C.fxPreview.fireAll();
  } catch (e) {
    const h = $('#ai-status', view);
    if (h) h.innerHTML = `<span class="muted small">AI analysis unavailable: ${esc(e.message || 'error')}. You can still publish.</span>`;
  }
  C.analyzing = false;
}

/* ------------------------------ meta + AI editor ------------------------------ */
function musicHtml() {
  if (!C.music) return `<button class="btn" data-act="open-music-picker">${icon('music', 18)} Add music</button>`;
  return `<div class="picked-music glass">
      ${C.music.artwork ? `<img src="${esc(C.music.artwork)}" alt="">` : `<div class="disc">${icon('music', 18)}</div>`}
      <div class="col grow"><b class="clip">${esc(C.music.title || 'Audio')}</b><span class="muted tiny clip">${esc(C.music.artist || '')}</span></div>
      <button class="icon-btn" data-act="clear-music" aria-label="Remove music">${icon('close', 18)}</button>
    </div>`;
}

function trimHtml() {
  if (!C.music) return '';
  const max = C.music.maxDur || 60;
  const start = C.music.start || 0;
  const end = C.music.end || max;
  return `<div class="trim-row glass" id="trim-row">
      <label class="row between"><span class="small">Start: <b id="trim-start-v">${fmtDur(start)}</b></span>
        <input type="range" id="trim-start" min="0" max="${Math.max(0, end - 5)}" step="1" value="${start}"></label>
      <label class="row between"><span class="small">End: <b id="trim-end-v">${fmtDur(end)}</b></span>
        <input type="range" id="trim-end" min="${start + 5}" max="${max}" step="1" value="${end}"></label>
      <span class="muted tiny">Your reel will play only this part of the song (${fmtDur(Math.max(0, end - start))}).</span>
    </div>`;
}

function cueListHtml() {
  if (!C.plan) return '';
  const items = C.plan.timeline || [];
  return `<div class="ai-cues" id="ai-cues">${items.map((fx, i) => `<div class="ai-cue glass ${fx.enabled === false ? 'off' : ''}" data-cue="${i}">
      <button class="cue-toggle" data-act="cue-toggle" data-cue="${i}" aria-label="Toggle effect">${fx.enabled === false ? icon('eyeOff', 18) : icon('eye', 18)}</button>
      <span class="cue-emoji fx-${fx.type} ${fx.motion}">${esc(fx.value)}</span>
      <span class="col grow"><b class="small">${fx.type === 'text' ? 'Text' : fx.type === 'sticker' ? 'Sticker' : 'Emoji'} · ${(fx.t / 1000).toFixed(1)}s</b>
        <span class="muted tiny">${esc(fx.motion || 'pop')} ${fx.type === 'text' ? '· ' + esc(fx.value) : ''}</span></span>
      <select class="cue-motion" data-act="cue-motion" data-cue="${i}">${EFFECT_MOTIONS.map((m) => `<option value="${m.key}" ${fx.motion === m.key ? 'selected' : ''}>${m.label}</option>`).join('')}</select>
      <input class="cue-int" type="range" min="0.4" max="1" step="0.1" value="${fx.intensity || 0.8}" data-act="cue-int" data-cue="${i}" aria-label="Intensity">
    </div>`).join('')}</div>`;
}

function drawMeta(view) {
  const meta = $('#create-meta', view);
  if (!meta) return;
  const max = C.type === 'story' ? 60 : C.type === 'reel' ? 180 : 600;
  meta.innerHTML = `
    <div class="card glass pad">
      <label class="field"><span class="small muted">Caption</span>
        <textarea id="create-caption" class="textarea" rows="3" maxlength="${max}" placeholder="${C.type === 'reel' ? 'Add a caption, #hashtags and @mentions…' : 'Write a caption…'}">${esc(C.caption || '')}</textarea></label>
      ${C.type !== 'story' ? `<label class="field"><span class="small muted">Location</span><input id="create-location" class="input" maxlength="60" placeholder="Add location" value="${esc(C.location || '')}"></label>` : ''}
      ${C.type === 'post' ? `<label class="field"><span class="small muted">Who can see this</span>
        <select id="create-visibility" class="input">
          <option value="public">Everyone (public)</option>
          <option value="followers">Followers only</option>
          <option value="private">Only me</option>
        </select></label>` : ''}
      <div class="col gap">
        <span class="small muted">Music</span>
        ${C.type !== 'post' ? musicHtml() + trimHtml() : '<span class="muted tiny">Music is available for reels and stories.</span>'}
      </div>
    </div>
    ${C.type !== 'story' ? `<div class="ai-panel glass" id="ai-panel">
        <div class="row between"><b>${icon('sparkles', 18)} SINGO AI effects</b>
          ${C.plan ? `<span class="chip tiny">${esc(C.plan.label || C.plan.category)} · ${Math.round((C.plan.confidence || 0) * 100)}%</span>` : ''}</div>
        <div id="ai-status" class="muted small pad-t">${C.file ? `<span class="spinner"></span> Analysing your content with SINGO AI…` : 'Choose media to let SINGO AI detect moments and add synced effects.'}</div>
        ${C.plan ? `<p class="muted small pad-t">Detected: ${esc((C.plan.signals && (C.plan.signals.labels || []).join(', ')) || C.plan.label || '')}.
            The AI placed ${ (C.plan.timeline || []).length } synced effects. Toggle, retime or restyle any of them, or turn AI effects off entirely.</p>
          ${cueListHtml()}
          <div class="row gap pad-t wrap">
            <button class="btn tiny" data-act="cue-preview">${icon('play', 16)} Preview effects</button>
            <button class="btn tiny" data-act="cue-reanalyze">${icon('refresh', 16)} Re-analyse</button>
            <button class="btn tiny" data-act="cue-toggle-all">${icon('eyeOff', 16)} ${(C.plan.timeline || []).every((f) => f.enabled !== false) ? 'Disable all' : 'Enable all'}</button>
            <button class="btn tiny" data-act="cue-add">${icon('plus', 16)} Add effect</button>
          </div>` : ''}
      </div>` : `<div class="ai-panel glass"><b>${icon('sparkles', 18)} Story tools</b>
        <label class="field"><span class="small muted">Story text</span><input id="story-text" class="input" maxlength="200" placeholder="Add text to your story" value="${esc(C.storyText || '')}"></label></div>`}
    <button class="btn primary big publish-btn" id="publish-btn" data-act="publish" ${C.media ? '' : 'disabled'}>${C.type === 'reel' ? 'Publish reel' : C.type === 'story' ? 'Share to story (24h)' : 'Share post'}</button>
    <p class="muted tiny center">By publishing you agree to SINGO community guidelines. Original SINGO branding — no third-party watermarks are added.</p>`;
  const cap = $('#create-caption', meta);
  if (cap) cap.addEventListener('input', () => { C.caption = cap.value; });
  const loc = $('#create-location', meta);
  if (loc) loc.addEventListener('input', () => { C.location = loc.value; });
  const vis = $('#create-visibility', meta);
  if (vis) { vis.value = C.visibility || 'public'; vis.addEventListener('change', () => { C.visibility = vis.value; }); }
  const st = $('#story-text', meta);
  if (st) st.addEventListener('input', () => { C.storyText = st.value; });
  const ts = $('#trim-start', meta), te = $('#trim-end', meta);
  if (ts && te) {
    ts.addEventListener('input', () => {
      const v = Number(ts.value);
      te.min = String(v + 5);
      if (Number(te.value) < v + 5) te.value = String(v + 5);
      C.music.start = v; C.music.end = Number(te.value);
      $('#trim-start-v', meta).textContent = fmtDur(v);
      $('#trim-end-v', meta).textContent = fmtDur(C.music.end);
    });
    te.addEventListener('input', () => {
      const v = Number(te.value);
      C.music.end = v;
      C.music.start = Math.min(C.music.start || 0, v - 5);
      $('#trim-start-v', meta).textContent = fmtDur(C.music.start || 0);
      $('#trim-end-v', meta).textContent = fmtDur(v);
    });
  }
  // AI cue editor events
  onAction('cue-toggle', (btn) => {
    const i = Number(btn.dataset.cue);
    const fx = C.plan.timeline[i];
    fx.enabled = fx.enabled === false ? true : false;
    btn.closest('.ai-cue').classList.toggle('off', fx.enabled === false);
    btn.innerHTML = fx.enabled === false ? icon('eyeOff', 18) : icon('eye', 18);
    if (C.fxPreview) C.fxPreview.setPlan(C.plan);
  });
  onAction('cue-toggle-all', () => {
    const anyOn = C.plan.timeline.some((f) => f.enabled !== false);
    C.plan.timeline.forEach((f) => { f.enabled = !anyOn; });
    if (C.fxPreview) C.fxPreview.setPlan(C.plan);
    drawMeta(view);
  });
  onAction('cue-preview', () => {
    if (C.videoEl) { C.videoEl.currentTime = 0; C.videoEl.muted = false; C.videoEl.play().catch(() => {}); }
    else if (C.fxPreview) C.fxPreview.fireAll();
  });
  onAction('cue-reanalyze', () => { C.analyzing = false; scheduleAnalyze(view); });
  onAction('cue-add', () => {
    openSheet({
      title: 'Add an effect',
      html: `<div class="sticker-grid">${STICKER_PACK.map((s) => `<button class="sticker-item" data-act="cue-add-pick" data-emoji="${s}">${s}</button>`).join('')}</div>
        <div class="row gap pad-t"><input class="input" id="cue-add-text" maxlength="24" placeholder="Or type custom text…"><button class="btn primary" data-act="cue-add-text">Add text</button></div>
        <p class="muted tiny pad-t">The effect is placed at the current video time in your timeline.</p>`,
    });
    onAction('cue-add-pick', (btn) => {
      const t = C.videoEl ? Math.round(C.videoEl.currentTime * 1000) : 0;
      C.plan.timeline.push({ id: 'c' + Date.now(), t, dur: 1600, type: 'sticker', value: btn.dataset.emoji, motion: 'bounce', intensity: 0.9, x: 0.2 + Math.random() * 0.6, y: 0.15 + Math.random() * 0.5, enabled: true });
      C.plan.timeline.sort((a, b) => a.t - b.t);
      closeSheets(); if (C.fxPreview) C.fxPreview.setPlan(C.plan); drawMeta(view);
    });
    onAction('cue-add-text', () => {
      const v = ($('#cue-add-text') && $('#cue-add-text').value.trim());
      if (!v) return toast('Type some text first', 'err');
      const t = C.videoEl ? Math.round(C.videoEl.currentTime * 1000) : 0;
      C.plan.timeline.push({ id: 't' + Date.now(), t, dur: 1800, type: 'text', value: v, motion: 'pop', intensity: 0.9, x: 0.5, y: 0.78, enabled: true });
      C.plan.timeline.sort((a, b) => a.t - b.t);
      closeSheets(); if (C.fxPreview) C.fxPreview.setPlan(C.plan); drawMeta(view);
    });
  });
  const cues = $('#ai-cues', meta);
  if (cues) {
    cues.addEventListener('change', (e) => {
      const m = e.target.closest('[data-act="cue-motion"]');
      if (!m) return;
      const fx = C.plan.timeline[Number(m.dataset.cue)];
      fx.motion = m.value;
      if (C.fxPreview) C.fxPreview.setPlan(C.plan);
    });
    cues.addEventListener('input', (e) => {
      const r = e.target.closest('[data-act="cue-int"]');
      if (!r) return;
      const fx = C.plan.timeline[Number(r.dataset.cue)];
      fx.intensity = Number(r.value);
      if (C.fxPreview) C.fxPreview.fireAll();
    });
  }
}

/* ------------------------------ music picker (Spotify) ------------------------------ */
onAction('open-music-picker', async () => {
  let status = { configured: false };
  try { status = await api('/api/music/status'); } catch { /* ignore */ }
  openSheet({
    title: 'Add music',
    full: true,
    html: `<div class="search-wrap"><input class="input" id="music-q" placeholder="Search songs, artists, albums…" autocomplete="off"></div>
      <div class="row gap pad-t"><button class="chip" data-act="upload-audio">${icon('upload', 14)} Upload audio from device</button>
      ${status.configured ? `<span class="chip tiny on">${icon('spotify', 14)} Spotify connected</span>` : `<span class="chip tiny">Spotify not configured</span>`}</div>
      <div id="music-results" class="pad-t"><p class="muted small">${status.configured ? 'Search Spotify to attach a track to your reel. You can trim the exact part that plays.' : 'Add SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET to enable Spotify search, or upload audio from your device.'}</p></div>`,
    onMount(sheet) {
      const input = $('#music-q', sheet);
      const box = $('#music-results', sheet);
      let timer = null;
      input.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const term = input.value.trim();
          if (!term) return;
          box.innerHTML = '<div class="row gap"><span class="spinner"></span><span class="muted small">Searching…</span></div>';
          try {
            const data = await api('/api/music/search?q=' + encodeURIComponent(term));
            const tracks = data.tracks || data.results || [];
            box.innerHTML = tracks.length ? tracks.map((t) => `<button class="music-pick" data-act="pick-track" data-id="${esc(t.id)}">
                ${t.artwork ? `<img src="${esc(t.artwork)}" alt="">` : `<div class="disc">${icon('music', 18)}</div>`}
                <span class="col grow"><b class="clip">${esc(t.title)}</b><span class="muted tiny clip">${esc(t.artist)} · ${Math.floor((t.durationMs || t.duration || 0) / (t.durationMs ? 60000 : 60))}m</span></span>
                <span class="chip tiny">${t.previewUrl ? '▶ preview' : 'Spotify'}</span>
              </button>`).join('') : '<p class="empty">No tracks found.</p>';
            sheet._tracks = tracks;
          } catch (e) { box.innerHTML = `<p class="err-text">${esc(e.message || 'Search failed')}</p>`; }
        }, 420);
      });
      onAction('upload-audio', () => {
        const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'audio/*';
        inp.onchange = async () => {
          const f = inp.files[0]; if (!f) return;
          try {
            const up = await uploadFile(f);
            C.music = { url: up.url, title: f.name.replace(/\.[^.]+$/, ''), artist: 'My audio', maxDur: 60, start: 0, end: 60, source: 'upload' };
            closeSheets(); drawMeta(currentView()); toast('Audio attached');
          } catch (e) { toast(e.message || 'Upload failed', 'err'); }
        };
        inp.click();
      });
      onAction('pick-track', async (btn) => {
        const list = sheet._tracks || [];
        const t = list.find((x) => String(x.id) === btn.dataset.id);
        if (!t) return;
        const maxDur = Math.min(60, Math.max(10, Math.round((t.durationMs || t.duration * 1000 || 60000) / 1000)));
        C.music = { url: t.previewUrl || '', title: t.title, artist: t.artist, artwork: t.artwork || null, spotifyId: t.id, embedUrl: t.embedUrl, externalUrl: t.externalUrl, maxDur, start: 0, end: maxDur, source: 'spotify' };
        closeSheets(); drawMeta(currentView());
        toast(t.previewUrl ? 'Spotify track attached' : 'Track attached — playback opens in Spotify without a preview URL');
      });
    }
  });
});
function currentView() { return document.getElementById('view') || document; }

onAction('clear-music', () => { C.music = null; drawMeta(currentView()); });

/* ------------------------------ publish ------------------------------ */
onAction('publish', async () => {
  if (!C || !C.media || C.publishing) return;
  const btn = $('#publish-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Publishing…'; }
  C.publishing = true;
  try {
    if (C.type === 'story') {
      const body = { type: C.file.type.startsWith('video') ? 'video' : 'image', media: [C.media], text: C.storyText || '', music: C.music || null };
      await api('/api/stories', { method: 'POST', body });
      toast('Story shared — live for 24 hours');
      navigate('/home');
    } else {
      const body = {
        type: C.type, media: [C.media], thumb: C.thumb || null, caption: C.caption || '',
        location: C.location || '', visibility: C.visibility || 'public',
        duration: C.durationMs || 0, music: C.music || null,
        ai: C.plan ? { ...C.plan, aiEnabled: (C.plan.timeline || []).some((f) => f.enabled !== false), disabled: !(C.plan.timeline || []).some((f) => f.enabled !== false) } : null,
      };
      const res = await api('/api/posts', { method: 'POST', body });
      const post = res.post || res;
      toast(C.type === 'reel' ? 'Reel published 🎉' : 'Post shared 🎉');
      if (C.file.type.startsWith('video') && C.type === 'reel' && !C.thumb) captureAndPatchThumb(post.id).catch(() => {});
      navigate(C.type === 'reel' ? '/reels?id=' + post.id : '/home');
    }
  } catch (e) {
    toast(e.message || 'Publish failed', 'err');
    if (btn) { btn.disabled = false; btn.textContent = C.type === 'reel' ? 'Publish reel' : C.type === 'story' ? 'Share to story (24h)' : 'Share post'; }
  }
  C.publishing = false;
});

async function captureAndPatchThumb(postId) {
  if (!C.videoEl) return;
  const v = C.videoEl;
  await seekTo(v, Math.min(0.4, (v.duration || 1) / 3));
  const cv = document.createElement('canvas');
  cv.width = 360; cv.height = Math.round(360 * (v.videoHeight || 9) / (v.videoWidth || 16));
  cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.72));
  if (!blob) return;
  const up = await uploadFile(new File([blob], 'thumb.jpg', { type: 'image/jpeg' }));
  await api(`/api/posts/${postId}`, { method: 'PATCH', body: { thumb: up.url } }).catch(() => {});
}
