/* SINGO Explore: search, trending, creators, full movies (Internet Archive) and Spotify music */
import { S, api, $, $$, icon, avatarHtml, esc, timeAgo, fmtCount, debounce, onAction, toast, openSheet, closeSheets, navigate } from './util.js';
import { openPostSheet, wirePosts } from './feed.js';

let exTab = 'trending';
let movieState = { q: '', page: 1, hasMore: true, loading: false, items: [] };

function skeleton(n = 6) {
  return `<div class="skel-card skel"></div>`.repeat(n);
}

function gridCell(p) {
  const src = p.thumb || (p.media && p.media[0] && (p.media[0].thumb || p.media[0].url)) || '';
  const isVid = p.type === 'reel' || (p.media && p.media[0] && p.media[0].type === 'video');
  return `
    <button class="cell" data-act="open-post" data-id="${p.id}" aria-label="Open ${esc(p.type)} by ${esc(p.user && p.user.username)}">
      ${src ? (isVid ? `<video src="${esc(src)}" muted playsinline preload="metadata"></video>` : `<img src="${esc(src)}" alt="" loading="lazy">`) : `<div class="ph">${icon('reels', 26)}</div>`}
      <span class="ov">${icon(isVid ? 'reels' : 'heart', 15)} ${fmtCount(isVid ? (p.viewCount || 0) : (p.likeCount || 0))}</span>
      <span class="kind">${icon(isVid ? 'reels' : 'home', 12)}</span>
      ${p.aiEnabled && p.ai ? `<span class="pin-mark" title="AI effects">${icon('sparkle', 12)}</span>` : ''}
    </button>`;
}

function userRow(u, extra = '', act = 'open-user') {
  return `
    <div class="u-row" data-act="${act}" data-username="${esc(u.username)}">
      <span class="av-wrap">${avatarHtml(u, 48, S.online.has(u.id) ? 'av-online' : '')}</span>
      <span class="grow">
        <b>${esc(u.username)}</b>
        <span class="muted tiny">${esc(u.fullName || '')}${u.verified ? ' • verified' : ''}</span>
      </span>
      ${extra}
    </div>`;
}

export async function renderExplore(view) {
  S.activeChatId = null;
  view.innerHTML = `
    <div class="search-wrap">
      <div class="search-box">
        ${icon('search', 18)}
        <input id="ex-search" type="search" inputmode="search" placeholder="Search people, posts, reels, #tags" aria-label="Search SINGO">
      </div>
    </div>
    <div class="chip-row" id="ex-chips">
      <button class="chip ${exTab === 'trending' ? 'on' : ''}" data-act="ex-tab" data-tab="trending">Trending</button>
      <button class="chip ${exTab === 'creators' ? 'on' : ''}" data-act="ex-tab" data-tab="creators">Creators</button>
      <button class="chip" data-act="go-movies">${icon('film', 14)} Movies</button>
      <button class="chip" data-act="go-music">${icon('music', 14)} Music</button>
    </div>
    <div id="ex-results">${skeleton(4)}</div>`;

  const input = $('#ex-search', view);
  let lastQ = '';
  input.addEventListener('input', debounce(async () => {
    const q = input.value.trim();
    if (q === lastQ) return;
    lastQ = q;
    if (!q) { loadExploreTab(view); return; }
    runSearch(view, q);
  }, 280));

  loadExploreTab(view);
}

async function loadExploreTab(view) {
  const box = $('#ex-results', view);
  if (!box) return;
  box.innerHTML = skeleton(4);
  try {
    if (exTab === 'creators') {
      const { creators } = await api('/api/explore?tab=creators');
      box.innerHTML = creators.length
        ? `<div class="list">${creators.map((c) => {
            const u = c.user || c;
            return userRow(u, `<span class="grow-r stat-pill">${fmtCount(c.followers ?? u.followers ?? 0)} followers${c.views != null ? ` · ${fmtCount(c.views)} views` : ''}</span>`, 'open-user');
          }).join('')}</div>`
        : `<div class="empty"><b>No creators yet</b><p>Follow people to shape your recommendations.</p></div>`;
      return;
    }
    const { posts } = await api('/api/explore?tab=trending');
    box.innerHTML = posts.length
      ? `<div class="explore-grid">${posts.map(gridCell).join('')}</div>`
      : `<div class="empty"><b>Nothing trending yet</b><p>Post a reel and start the wave.</p></div>`;
  } catch (e) {
    box.innerHTML = `<div class="empty"><b>Could not load Explore</b><p>${esc(e.message)}</p><button class="btn" data-act="ex-retry">Retry</button></div>`;
  }
}

async function runSearch(view, q) {
  const box = $('#ex-results', view);
  if (!box) return;
  box.innerHTML = skeleton(3);
  try {
    const d = await api('/api/search?q=' + encodeURIComponent(q));
    const html = [];
    if ((d.users || []).length) {
      html.push(`<div class="sec-title">People</div><div class="list">${d.users.slice(0, 8).map((u) => userRow(u)).join('')}</div>`);
    }
    if ((d.hashtags || []).length) {
      html.push(`<div class="sec-title">Hashtags</div><div class="chip-row">${d.hashtags.map((h) => `<button class="chip" data-act="ex-hashtag" data-tag="${esc(h.tag || h)}">#${esc(h.tag || h)}</button>`).join('')}</div>`);
    }
    const posts = [...(d.posts || []), ...(d.reels || [])];
    if (posts.length) {
      html.push(`<div class="sec-title">Posts & Reels</div><div class="explore-grid">${posts.map(gridCell).join('')}</div>`);
    }
    box.innerHTML = html.length ? html.join('') : `<div class="empty"><b>No results for “${esc(q)}”</b><p>Try another name, hashtag or keyword.</p></div>`;
  } catch (e) {
    box.innerHTML = `<div class="empty"><b>Search failed</b><p>${esc(e.message)}</p></div>`;
  }
}

/* ------------------------------ movies ------------------------------ */
export async function renderMovies(view) {
  S.activeChatId = null;
  movieState = { q: '', page: 1, hasMore: true, loading: false, items: [] };
  view.innerHTML = `
    <div class="search-wrap">
      <div class="search-box">
        ${icon('search', 18)}
        <input id="mv-search" type="search" inputmode="search" placeholder="Search free full movies" aria-label="Search movies">
      </div>
    </div>
    <div class="chip-row">
      <span class="muted tiny src-note">Streaming full movies from the public Internet Archive catalogue (public-domain / freely licensed).</span>
    </div>
    <div id="mv-hero"></div>
    <div class="movie-list" id="mv-list">${skeleton(4)}</div>
    <div id="mv-more" class="center pad-b"></div>`;

  const input = $('#mv-search', view);
  let t = null;
  input.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => { movieState.q = input.value.trim(); loadMovies(view, true); }, 320);
  });
  await loadMovies(view, true);
}

async function loadMovies(view, reset = false) {
  const list = $('#mv-list', view);
  if (!list) return;
  if (movieState.loading) return;
  if (reset) { movieState.page = 1; movieState.items = []; movieState.hasMore = true; list.innerHTML = skeleton(4); }
  if (!movieState.hasMore) return;
  movieState.loading = true;
  const more = $('#mv-more', view);
  if (more) more.innerHTML = `<span class="spinner"></span>`;
  try {
    const d = await api(`/api/movies?q=${encodeURIComponent(movieState.q)}&page=${movieState.page}`);
    const rows = d.movies || [];
    movieState.items.push(...rows);
    movieState.hasMore = rows.length >= 12;
    if (reset && rows.length) {
      const top = rows[0];
      const hero = $('#mv-hero', view);
      if (hero) hero.innerHTML = `
        <div class="movie-hero" data-act="open-movie" data-id="${esc(top.id)}">
          ${top.poster ? `<img src="${esc(top.poster)}" alt="${esc(top.title)} poster" loading="lazy">` : ''}
          <div class="ov"><div class="t">${esc(top.title)}</div><div class="s">${top.year || 'Movie'} · Streaming free · Tap to watch</div></div>
        </div>`;
    }
    if (reset) {
      list.innerHTML = rows.length ? rows.map(movieRow).join('') : `<div class="empty"><b>No movies found</b><p>Try a different title or keyword.</p></div>`;
    } else {
      list.insertAdjacentHTML('beforeend', rows.map(movieRow).join(''));
    }
    if (more) more.innerHTML = movieState.hasMore ? `<button class="btn ghost" data-act="movies-more">Load more</button>` : (movieState.items.length ? `<span class="muted tiny">End of results</span>` : '');
  } catch (e) {
    if (reset) list.innerHTML = `<div class="empty"><b>Movies unavailable</b><p>${esc(e.message)}</p><button class="btn" data-act="movies-retry">Retry</button></div>`;
    if (more) more.innerHTML = '';
  } finally {
    movieState.loading = false;
  }
}

function movieRow(m) {
  const meta = [m.year, m.downloads ? fmtCount(m.downloads) + ' views' : '', m.license].filter(Boolean);
  return `
    <div class="movie-row" data-act="open-movie" data-id="${esc(m.id)}">
      ${m.poster ? `<img class="poster" src="${esc(m.poster)}" alt="${esc(m.title)} poster" loading="lazy">` : `<div class="poster ph">${icon('film', 26)}</div>`}
      <div class="info">
        <div class="t">${esc(m.title)}</div>
        <div class="m">${meta.map((x) => `<span>${esc(x)}</span>`).join(' • ')}</div>
        <div class="d">${esc(m.description || '')}</div>
      </div>
      <span class="play-ic">${icon('play', 20)}</span>
    </div>`;
}

export async function renderMovie(view, id) {
  view.innerHTML = `<div class="center"><span class="spinner"></span></div>`;
  try {
    const m = await api('/api/movies/' + encodeURIComponent(id));
    view.innerHTML = `
      <div class="movie-player-wrap">
        <div class="movie-player" id="mv-player">
          <video id="mv-player" poster="${esc(m.poster || '')}" controls playsinline preload="metadata" aria-label="${esc(m.title)}">
            <source src="${esc(m.source)}" type="video/mp4">
            Your browser cannot play this movie. <a href="${esc(m.source)}" target="_blank" rel="noopener">Open source file</a>.
          </video>
        </div>
        <div class="movie-meta">
          <h2>${esc(m.title)}</h2>
          <div class="movie-sub">${[m.year, m.license, m.size ? fmtCount(m.size) : ''].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join(' • ')}</div>
          <div class="row-btns">
            <button class="btn primary" data-act="mv-fullscreen">${icon('film', 16)} Full screen</button>
            <a class="btn ghost" href="${esc(m.source)}" download="${esc(m.fileName || (m.title || 'movie') + '.mp4')}">${icon('download', 16)} Download</a>
            <button class="btn ghost" data-act="mv-share" data-title="${esc(m.title)}">${icon('share', 16)} Share</button>
          </div>
          <p class="movie-desc">${esc(m.description || '')}</p>
          <p class="muted tiny">Source: ${esc(m.provider || 'Internet Archive')} — full movie streaming directly in SINGO.</p>
          <button class="btn ghost" data-act="go-movies">More movies</button>
        </div>
      </div>`;
    const v = $('#mv-player', view);
    if (v) { v.addEventListener('error', () => toast('Could not stream this file. Try another movie.', 'error')); }
  } catch (e) {
    view.innerHTML = `<div class="empty"><b>Movie unavailable</b><p>${esc(e.message)}</p><button class="btn" data-act="go-movies">Back to movies</button></div>`;
  }
}

/* ------------------------------ music ------------------------------ */
export async function renderMusic(view) {
  view.innerHTML = `
    <div class="search-wrap">
      <div class="search-box">
        ${icon('music', 18)}
        <input id="mu-search" type="search" inputmode="search" placeholder="Search songs on Spotify" aria-label="Search music">
      </div>
    </div>
    <div id="mu-status" class="pad-x"></div>
    <div id="mu-results" class="music-list"></div>`;

  try {
    const st = await api('/api/music/status');
    const box = $('#mu-status', view);
    if (box) box.innerHTML = `
      <div class="music-status glass">
        <b>${icon('music', 15)} Spotify for SINGO</b>
        <span class="muted tiny">${st.configured ? 'Connected with the SINGO Spotify credentials — search is live. 30s previews play in-app; full tracks open in Spotify.' : 'Spotify credentials are not configured on the server.'}</span>
      </div>`;
  } catch (e) { /* status is informational */ }

  const input = $('#mu-search', view);
  const results = $('#mu-results', view);
  const doSearch = async () => {
    const q = input.value.trim();
    if (!q) { results.innerHTML = `<div class="empty"><b>Find your soundtrack</b><p>Search a song or artist to add it to reels.</p></div>`; return; }
    results.innerHTML = skeleton(3);
    try {
      const d = await api('/api/music/search?q=' + encodeURIComponent(q));
      results.innerHTML = (d.tracks || []).length ? d.tracks.map(trackRow).join('') : `<div class="empty"><b>No songs found</b><p>Try another title.</p></div>`;
    } catch (e) {
      results.innerHTML = `<div class="empty"><b>Spotify unavailable</b><p>${esc(e.message)}</p></div>`;
    }
  };
  let timer = null;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(doSearch, 350); });
  results.innerHTML = `<div class="empty"><b>Find your soundtrack</b><p>Search a song or artist to add it to reels.</p></div>`;
}

function trackRow(t) {
  return `
    <div class="music-pick" data-track='${esc(JSON.stringify({ id: t.id, title: t.title, artist: t.artist, artwork: t.artwork, previewUrl: t.previewUrl || '', embedUrl: t.embedUrl }))}'>
      ${t.artwork ? `<img src="${esc(t.artwork)}" alt="" loading="lazy">` : `<div class="art-ph">${icon('music', 20)}</div>`}
      <div class="info">
        <div class="t">${esc(t.title)}</div>
        <div class="a">${esc(t.artist)}${t.album ? ' · ' + esc(t.album) : ''}</div>
      </div>
      ${t.previewUrl ? `<button class="icon-btn" data-act="track-preview" data-url="${esc(t.previewUrl)}" aria-label="Play 30 second preview">${icon('play', 18)}</button>` : ''}
      <a class="icon-btn" href="${esc(t.externalUrl)}" target="_blank" rel="noopener" aria-label="Open in Spotify">${icon('link', 18)}</a>
    </div>`;
}

/* delegated actions for explore / movies / music */
onAction('ex-tab', (el) => { exTab = el.dataset.tab; $$('#ex-chips .chip').forEach((c) => c.classList.toggle('on', c.dataset.tab === exTab)); loadExploreTab($('#view')); });
onAction('ex-retry', () => loadExploreTab($('#view')));
onAction('ex-hashtag', (el) => { const i = $('#ex-search'); if (i) { i.value = '#' + el.dataset.tag; i.dispatchEvent(new Event('input')); } });
onAction('go-movies', () => navigate('/movies'));
onAction('go-music', () => navigate('/music'));
onAction('movies-more', () => { movieState.page += 1; loadMovies($('#view')); });
onAction('movies-retry', () => loadMovies($('#view'), true));
onAction('open-movie', (el) => navigate('/movies/' + encodeURIComponent(el.dataset.id)));
onAction('mv-fullscreen', () => { const v = $('#mv-player'); if (v && v.requestFullscreen) v.requestFullscreen().catch(() => {}); else if (v && v.webkitEnterFullscreen) v.webkitEnterFullscreen(); });
onAction('mv-share', async (el) => {
  const url = location.href;
  try {
    if (navigator.share) await navigator.share({ title: el.dataset.title, url }); else { await navigator.clipboard.writeText(url); toast('Link copied'); }
  } catch (e) { /* dismissed */ }
});
onAction('open-user', (el) => navigate('/u/' + encodeURIComponent(el.dataset.username)));
onAction('open-post', (el) => openPostSheet(Number(el.dataset.id)));

let previewAudio = null;
onAction('track-preview', (el) => {
  const url = el.dataset.url;
  if (previewAudio && !previewAudio.paused && previewAudio.dataset.url === url) { previewAudio.pause(); el.innerHTML = icon('play', 18); return; }
  if (previewAudio) previewAudio.pause();
  $$('.icon-btn[data-act="track-preview"]').forEach((b) => { if (b !== el) b.innerHTML = icon('play', 18); });
  previewAudio = new Audio(url);
  previewAudio.dataset.url = url;
  previewAudio.addEventListener('ended', () => { el.innerHTML = icon('play', 18); });
  previewAudio.play().then(() => { el.innerHTML = icon('pause', 18); }).catch(() => toast('Preview could not play on this device', 'error'));
});
