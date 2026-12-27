/* SINGO AI effect layer: renders the analysed timeline synchronously with real media time */
export function createFxLayer(parent, plan) {
  const layer = document.createElement('div');
  layer.className = 'fx-layer';
  layer.setAttribute('aria-hidden', 'true');
  parent.appendChild(layer);
  let nodes = [];

  function build(p) {
    layer.innerHTML = '';
    nodes = [];
    if (!p || !Array.isArray(p.timeline)) return;
    for (const fx of p.timeline) {
      const el = document.createElement('span');
      el.className = `fx-item fx-${fx.type || 'emoji'} fx-${fx.motion || 'pop'}`;
      el.textContent = fx.value || '✨';
      el.style.left = `${Math.round((fx.x != null ? fx.x : 0.5) * 100)}%`;
      el.style.top = `${Math.round((fx.y != null ? fx.y : 0.4) * 100)}%`;
      if (fx.accent) el.style.setProperty('--fx-accent', fx.accent);
      el.style.setProperty('--fx-int', String(Math.max(0.35, Math.min(1, fx.intensity || 0.8))));
      el.dataset.fxId = fx.id || '';
      layer.appendChild(el);
      nodes.push({ fx, el });
    }
  }
  build(plan);

  return {
    layer,
    setPlan(p) { build(p); },
    update(tMs) {
      for (const n of nodes) {
        const { fx, el } = n;
        const active = fx.enabled !== false && tMs >= fx.t && tMs <= fx.t + fx.dur;
        if (active) {
          if (!el.classList.contains('on')) {
            el.style.animationDuration = `${Math.max(500, fx.dur)}ms`;
            el.classList.add('on');
          }
        } else if (el.classList.contains('on')) {
          el.classList.remove('on');
        }
      }
    },
    fireAll() {
      let i = 0;
      for (const n of nodes) {
        if (n.fx.enabled === false) continue;
        setTimeout(() => { n.el.classList.add('on'); setTimeout(() => n.el.classList.remove('on'), Math.max(700, n.fx.dur || 900)); }, i * 60);
        i++;
      }
    },
    destroy() { layer.remove(); nodes = []; },
  };
}

/* Attach the layer to a <video> element and keep it in sync with playback time */
export function bindVideoFx(videoEl, hostEl, plan) {
  const fx = createFxLayer(hostEl, plan);
  let raf = null;
  let last = -1;
  const tick = () => {
    if (!videoEl.isConnected) return stop();
    const t = Math.round((videoEl.currentTime || 0) * 1000);
    if (t !== last) { fx.update(t); last = t; }
    raf = requestAnimationFrame(tick);
  };
  const start = () => { if (!raf) raf = requestAnimationFrame(tick); };
  const stop = () => { if (raf) cancelAnimationFrame(raf); raf = null; };
  videoEl.addEventListener('play', start);
  videoEl.addEventListener('playing', start);
  videoEl.addEventListener('seeked', () => { last = -1; fx.update(Math.round((videoEl.currentTime || 0) * 1000)); });
  videoEl.addEventListener('pause', stop);
  videoEl.addEventListener('ended', () => { stop(); fx.update(0); });
  if (!videoEl.paused) start();
  return {
    fx,
    setPlan(p) { fx.setPlan(p); last = -1; },
    destroy() { stop(); fx.destroy(); }
  };
}

/* Summary of what the AI detected — shown on posts/reels as an "AI fx" chip */
export function fxSummary(plan) {
  if (!plan) return '';
  const emojis = [...new Set((plan.timeline || []).map((f) => f.value))].slice(0, 3).join(' ');
  return `${plan.label || plan.category} ${emojis}`;
}

export const STICKER_PACK = ['😂', '🤣', '❤️', '🔥', '💯', '✨', '😍', '🥹', '👑', '🎉', '😎', '🤯', '🙌', '💃', '🕺', '🎵', '💥', '⚡', '🎮', '🏆', '🌟', '💫', '🤩', '😋'];
export const EFFECT_MOTIONS = [
  { key: 'bounce', label: 'Bounce' }, { key: 'pop', label: 'Pop' }, { key: 'slide', label: 'Slide' },
  { key: 'float', label: 'Float' }, { key: 'shake', label: 'Shake' }, { key: 'spin', label: 'Spin' },
];
