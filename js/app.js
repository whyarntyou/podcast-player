import { db } from './db.js';
import { settings } from './settings.js';
import * as api from './api.js';
import { svg } from './icons.js';

/* =========================================================================
   Helpers
   ========================================================================= */
const $ = (sel, root = document) => root.querySelector(sel);
const FALLBACK_ART = 'icons/icon-192.png';

// Tiny element builder. Text children are always inserted as text, never HTML.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

function icon(name) {
  const s = h('span', { class: 'ic' });
  s.innerHTML = svg(name); // trusted constant markup
  return s;
}

function iconBtn(name, label, onclick, cls = '') {
  return h('button', { class: `icon-btn ${cls}`, type: 'button', 'aria-label': label, title: label, onclick }, icon(name));
}

const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '');

function art(src, cls) {
  return h('img', {
    class: cls, alt: '', loading: 'lazy', decoding: 'async',
    src: safeUrl(src) || FALLBACK_ART,
    onerror: (e) => {
      const img = e.target;
      if (!img.dataset.fb) { img.dataset.fb = '1'; img.src = FALLBACK_ART; }
    },
  });
}

const pad = (n) => String(n).padStart(2, '0');
function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${mm}:${pad(ss)}`;
}
function fmtDur(sec) {
  if (!sec) return '';
  const m = Math.max(1, Math.round(sec / 60));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const fmtBytes = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${(b / 1e6).toFixed(1)} MB`);

let toastTimer;
function toast(msg, ms = 3000) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

const spinner = () => h('div', { class: 'spinner', role: 'progressbar', 'aria-label': 'Loading' });
const emptyState = (ic, title, text) => h('div', { class: 'empty' }, icon(ic), h('h2', {}, title), h('p', {}, text));

function snapshot(ep) {
  const { key, guid, podcastId, podcastTitle, title, audioUrl, mime, date, duration, artwork, description } = ep;
  return { key, guid, podcastId, podcastTitle, title, audioUrl, mime, date, duration, artwork, description: (description || '').slice(0, 1500) };
}

/* =========================================================================
   State
   ========================================================================= */
const state = {
  favorites: new Map(),  // podcastId -> podcast
  progress: new Map(),   // episode key -> progress record
  downloads: new Map(),  // episode key -> download meta (no blob)
  active: new Map(),     // episode key -> { pct, controller }
  podcasts: new Map(),   // podcastId -> podcast (session cache from search)
  current: null,         // episode loaded in the player
  search: { term: '', results: [] },
};

async function loadState() {
  const [favs, prog, dls] = await Promise.all([db.all('favorites'), db.all('progress'), db.all('downloads')]);
  state.favorites = new Map(favs.map((f) => [f.id, f]));
  state.progress = new Map(prog.map((p) => [p.key, p]));
  state.downloads = new Map(dls.map(({ blob, ...meta }) => [meta.key, meta]));
}

/* =========================================================================
   Episode rows (shared by podcast, history and downloads views)
   ========================================================================= */
function episodeRow(ep, opts = {}) {
  const prog = state.progress.get(ep.key);
  const dl = state.downloads.get(ep.key);
  const active = state.active.get(ep.key);
  const isCurrent = state.current?.key === ep.key;
  const playing = isCurrent && !audio.paused;
  const dur = prog?.duration || ep.duration;
  const resumable = prog && !prog.completed && prog.position > 5;

  let status = null;
  if (prog?.completed) {
    status = h('span', { class: 'tag played' }, 'Played');
  } else if (resumable && dur) {
    status = h('span', { class: 'mini-progress' },
      h('span', { class: 'bar', style: `--p:${Math.min(100, (prog.position / dur) * 100).toFixed(1)}%` }),
      `${fmtDur(dur - prog.position)} left`);
  }

  const meta = [fmtDate(ep.date), fmtDur(ep.duration)].filter(Boolean).join(' · ');
  const row = h('article', {
    class: `ep${prog?.completed ? ' is-played' : ''}${isCurrent ? ' is-current' : ''}`,
    'data-key': ep.key,
  },
    h('div', { class: 'ep-top', onclick: () => row.classList.toggle('open') },
      opts.showArt ? art(ep.artwork, 'ep-art') : null,
      h('div', { class: 'ep-text' },
        h('div', { class: 'ep-meta' }, meta),
        h('h3', { class: 'ep-title' }, ep.title),
        opts.showPodcast ? h('div', { class: 'ep-pod' }, ep.podcastTitle) : null)),
    h('p', { class: 'ep-desc' }, ep.description || 'No description.'),
    h('div', { class: 'ep-bottom' },
      h('button', { class: 'play-chip', type: 'button', onclick: () => playEpisode(ep) },
        icon(playing ? 'pause' : 'play'), playing ? 'Pause' : resumable ? 'Resume' : 'Play'),
      h('div', { class: 'ep-status' }, status, dl ? h('span', { class: 'tag dl' }, 'Offline') : null),
      downloadButton(ep, dl, active),
      iconBtn(prog?.completed ? 'checkCircle' : 'checkOutline',
        prog?.completed ? 'Mark as unplayed' : 'Mark as played',
        () => togglePlayed(ep), prog?.completed ? 'on' : '')));
  row._ep = ep;
  row._opts = opts;
  return row;
}

function downloadButton(ep, dl, active) {
  if (active) {
    const b = iconBtn('close', 'Cancel download', () => cancelDownload(ep.key), 'dl-btn busy');
    b.dataset.dl = ep.key;
    b.style.setProperty('--pct', Math.round((active.pct || 0) * 100));
    return b;
  }
  if (dl) return iconBtn('downloadDone', 'Remove download', () => removeDownload(ep.key), 'dl-btn on');
  return iconBtn('download', 'Download for offline', () => startDownload(ep), 'dl-btn');
}

// Set by the podcast view so its "N played" count stays current.
let onPlayedChange = null;

function refreshEpisode(key) {
  if (!key) return;
  onPlayedChange?.();
  for (const el of document.querySelectorAll('article.ep')) {
    if (el.dataset.key !== key) continue;
    // In a show's list with "Hide played" on, an episode that just became played drops out,
    // unless it is the one loaded in the player.
    if (el._opts?.hideIfPlayed && settings.get('hidePlayed') && state.progress.get(key)?.completed && state.current?.key !== key) {
      el.remove();
      continue;
    }
    const fresh = episodeRow(el._ep, el._opts);
    if (el.classList.contains('open')) fresh.classList.add('open');
    el.replaceWith(fresh);
  }
}

/* =========================================================================
   Listened tracking
   ========================================================================= */
async function putProgress(rec) {
  state.progress.set(rec.key, rec);
  await db.put('progress', rec);
}

async function togglePlayed(ep) {
  const prev = state.progress.get(ep.key);
  const now = Date.now();
  if (prev?.completed) {
    await putProgress({ ...prev, completed: false, position: 0, updatedAt: now });
  } else {
    await putProgress({
      key: ep.key, podcastId: ep.podcastId,
      position: prev?.position || 0, duration: prev?.duration || ep.duration || 0,
      completed: true, updatedAt: now, episode: snapshot(ep),
    });
    if (settings.get('autoDelete') && state.downloads.has(ep.key) && state.current?.key !== ep.key) {
      await deleteDownload(ep.key);
    }
  }
  refreshEpisode(ep.key);
  if (location.hash.startsWith('#/history')) route();
}

/* =========================================================================
   Downloads
   ========================================================================= */
let persistAsked = false;
async function askPersist() {
  if (persistAsked) return;
  persistAsked = true;
  try { await navigator.storage?.persist?.(); } catch { /* not supported */ }
}

async function startDownload(ep) {
  if (state.active.has(ep.key) || state.downloads.has(ep.key)) return;
  const controller = new AbortController();
  state.active.set(ep.key, { pct: 0, controller });
  refreshEpisode(ep.key);
  askPersist();
  let lastPaint = 0;
  try {
    const blob = await api.downloadAudio(ep.audioUrl, controller.signal, (pct) => {
      const a = state.active.get(ep.key);
      if (!a || pct == null) return;
      a.pct = pct;
      const now = performance.now();
      if (now - lastPaint < 250) return;
      lastPaint = now;
      for (const b of document.querySelectorAll('.dl-btn.busy')) {
        if (b.dataset.dl === ep.key) b.style.setProperty('--pct', Math.round(pct * 100));
      }
    });
    const rec = { key: ep.key, blob, size: blob.size, mime: blob.type, episode: snapshot(ep), downloadedAt: Date.now() };
    await db.put('downloads', rec);
    state.downloads.set(ep.key, { key: rec.key, size: rec.size, mime: rec.mime, episode: rec.episode, downloadedAt: rec.downloadedAt });
    toast(`Downloaded: ${ep.title}`);
  } catch (e) {
    if (e.name === 'QuotaExceededError') toast('Not enough storage space for this download.', 5000);
    else if (e.name !== 'AbortError') toast(e.message || 'Download failed', 6000);
  } finally {
    state.active.delete(ep.key);
    refreshEpisode(ep.key);
  }
}

function cancelDownload(key) {
  state.active.get(key)?.controller.abort();
}

async function deleteDownload(key) {
  await db.del('downloads', key);
  state.downloads.delete(key);
  refreshEpisode(key);
}

async function removeDownload(key) {
  const meta = state.downloads.get(key);
  if (!meta) return;
  if (!confirm(`Remove the offline copy of "${meta.episode.title}"?`)) return;
  await deleteDownload(key);
  if (location.hash.startsWith('#/downloads')) route();
}

/* =========================================================================
   Player
   ========================================================================= */
const audio = $('#audio');
let objectUrl = null;
let pendingSeek = 0;
let loaded = false;
let switching = false;
let lastSave = 0;
let seeking = false;
let sleepTimer = null;
let sleepUntil = 0;
const SPEEDS = [0.8, 1, 1.2, 1.5, 1.75, 2];
const SLEEP_STEPS = [0, 15, 30, 45, 60];

async function saveProgress(forceComplete = false) {
  const ep = state.current;
  if (!ep || !loaded || switching) return;
  if (pendingSeek > 0 && !forceComplete) return; // saved position not applied yet
  const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : ep.duration || 0;
  const pos = audio.currentTime || 0;
  const prev = state.progress.get(ep.key);
  if (!prev && pos < 3 && !forceComplete) return;
  lastSave = Date.now();
  const completed = forceComplete || (dur > 0 && pos / dur >= 0.97) || !!prev?.completed;
  await putProgress({
    key: ep.key, podcastId: ep.podcastId, position: pos, duration: dur,
    completed, updatedAt: Date.now(), episode: snapshot(ep),
  });
  return completed && !prev?.completed;
}

async function loadEpisode(ep, autoplay, startAt) {
  if (state.current && state.current.key !== ep.key) await saveProgress();
  switching = true;
  const prevKey = state.current?.key;
  state.current = ep;
  try { localStorage.setItem('pp-last', JSON.stringify(snapshot(ep))); } catch { /* ignore */ }
  if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }

  let src = ep.audioUrl;
  if (state.downloads.has(ep.key)) {
    const rec = await db.get('downloads', ep.key).catch(() => null);
    if (rec?.blob) { objectUrl = URL.createObjectURL(rec.blob); src = objectUrl; }
  }
  const prog = state.progress.get(ep.key);
  pendingSeek = startAt ?? (prog && !prog.completed ? prog.position : 0);
  audio.src = src;
  audio.defaultPlaybackRate = audio.playbackRate = settings.get('speed');
  loaded = true;
  switching = false;

  renderPlayer();
  updateMediaSession();
  if (prevKey && prevKey !== ep.key) refreshEpisode(prevKey);
  refreshEpisode(ep.key);
  if (autoplay) await doPlay();
}

async function doPlay() {
  try {
    await audio.play();
  } catch (e) {
    if (e.name === 'NotAllowedError') toast('Tap play to start');
    else if (e.name !== 'AbortError') {
      toast(navigator.onLine ? 'Could not play this episode' : 'You are offline and this episode is not downloaded');
    }
  }
}

function playEpisode(ep) {
  if (state.current?.key === ep.key && loaded) {
    if (audio.paused) doPlay(); else audio.pause();
    return;
  }
  loadEpisode(ep, true);
}

function togglePlay() {
  if (!state.current) return;
  if (!loaded) return loadEpisode(state.current, true);
  if (audio.paused) doPlay(); else audio.pause();
}

function skip(sec) {
  if (!loaded) return;
  const max = Number.isFinite(audio.duration) ? audio.duration : Infinity;
  audio.currentTime = Math.min(max, Math.max(0, audio.currentTime + sec));
}

function duration() {
  if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
  return state.progress.get(state.current?.key)?.duration || state.current?.duration || 0;
}

function position() {
  if (loaded && pendingSeek === 0) return audio.currentTime;
  return pendingSeek || state.progress.get(state.current?.key)?.position || 0;
}

function renderPlayer() {
  const ep = state.current;
  document.body.classList.toggle('has-player', !!ep);
  $('#mini').hidden = !ep;
  if (!ep) return;
  const src = safeUrl(ep.artwork) || FALLBACK_ART;
  $('#mini-art').src = src;
  $('#sheet-art').src = src;
  $('#mini-title').textContent = ep.title;
  $('#mini-pod').textContent = ep.podcastTitle;
  $('#sheet-title').textContent = ep.title;
  $('#sheet-pod').textContent = ep.podcastTitle;
  $('#sheet-podlink').href = `#/podcast/${encodeURIComponent(ep.podcastId)}`;
  $('#speed').textContent = `${settings.get('speed')}x`;
  $('#speed').classList.toggle('on', settings.get('speed') !== 1);
  renderPlayState();
  renderTime();
}

function renderPlayState() {
  const playing = loaded && !audio.paused;
  for (const id of ['#mini-play', '#sheet-play']) {
    const b = $(id);
    b.replaceChildren(icon(playing ? 'pause' : 'play'));
    b.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }
}

function renderTime() {
  const dur = duration();
  const pos = position();
  $('#mini-progress').style.width = dur ? `${Math.min(100, (pos / dur) * 100)}%` : '0';
  if (seeking) return;
  const seek = $('#seek');
  seek.max = Math.max(1, Math.floor(dur));
  seek.value = Math.floor(pos);
  $('#t-cur').textContent = fmtClock(pos);
  $('#t-left').textContent = `-${fmtClock(Math.max(0, dur - pos))}`;
  if (sleepUntil) {
    const left = Math.max(0, Math.ceil((sleepUntil - Date.now()) / 60000));
    $('#sleep').textContent = `${left} min`;
  }
}

function updateMediaSession() {
  if (!('mediaSession' in navigator) || !state.current) return;
  const ep = state.current;
  const artwork = safeUrl(ep.artwork) ? [{ src: ep.artwork, sizes: '600x600' }] : [];
  navigator.mediaSession.metadata = new MediaMetadata({ title: ep.title, artist: ep.podcastTitle, album: ep.podcastTitle, artwork });
}

function updatePositionState() {
  if (!('mediaSession' in navigator) || !Number.isFinite(audio.duration)) return;
  try {
    navigator.mediaSession.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, audio.duration) });
  } catch { /* ignore invalid states */ }
}

function setSleep(minutes) {
  clearTimeout(sleepTimer);
  sleepTimer = null;
  sleepUntil = 0;
  const btn = $('#sleep');
  btn.classList.toggle('on', minutes > 0);
  btn.textContent = minutes ? `${minutes} min` : 'Sleep';
  if (!minutes) return;
  sleepUntil = Date.now() + minutes * 60000;
  sleepTimer = setTimeout(() => { audio.pause(); setSleep(0); toast('Sleep timer: paused'); }, minutes * 60000);
  toast(`Pausing in ${minutes} min`);
}

function setupPlayer() {
  audio.addEventListener('loadedmetadata', () => {
    if (pendingSeek > 0) {
      audio.currentTime = Math.min(pendingSeek, Math.max(0, audio.duration - 1));
      pendingSeek = 0;
    }
    renderTime();
    updatePositionState();
  });
  audio.addEventListener('timeupdate', () => {
    renderTime();
    if (Date.now() - lastSave > 5000) saveProgress();
  });
  audio.addEventListener('play', () => { renderPlayState(); refreshEpisode(state.current?.key); });
  audio.addEventListener('pause', async () => {
    renderPlayState();
    await saveProgress();
    refreshEpisode(state.current?.key);
  });
  audio.addEventListener('ratechange', updatePositionState);
  audio.addEventListener('seeked', updatePositionState);
  audio.addEventListener('ended', async () => {
    const ep = state.current;
    await saveProgress(true);
    renderPlayState();
    refreshEpisode(ep?.key);
    if (ep && settings.get('autoDelete') && state.downloads.has(ep.key)) {
      await deleteDownload(ep.key);
      toast('Finished episode removed from downloads');
    }
  });
  audio.addEventListener('error', () => {
    if (!loaded || !audio.getAttribute('src')) return;
    toast(navigator.onLine ? 'This episode could not be loaded' : 'Offline: download episodes to play them without a connection', 5000);
    renderPlayState();
  });

  $('#mini-play').addEventListener('click', togglePlay);
  $('#sheet-play').addEventListener('click', togglePlay);
  // The player sheet gets its own history entry so the Android back gesture closes it.
  $('#mini-open').addEventListener('click', () => {
    $('#sheet').hidden = false;
    history.pushState({ sheet: true }, '');
    renderTime();
  });
  $('#sheet-close').addEventListener('click', () => {
    if (history.state?.sheet) history.back(); else $('#sheet').hidden = true;
  });
  window.addEventListener('popstate', () => { $('#sheet').hidden = true; });
  $('#sheet-podlink').addEventListener('click', () => { $('#sheet').hidden = true; });
  $('#skip-back').addEventListener('click', () => skip(-15));
  $('#skip-fwd').addEventListener('click', () => skip(30));
  $('#speed').addEventListener('click', () => {
    const i = SPEEDS.indexOf(settings.get('speed'));
    const next = SPEEDS[(i + 1) % SPEEDS.length];
    settings.set('speed', next);
    audio.defaultPlaybackRate = audio.playbackRate = next;
    renderPlayer();
  });
  $('#sleep').addEventListener('click', () => {
    const cur = sleepUntil ? Math.round((sleepUntil - Date.now()) / 60000) : 0;
    const next = SLEEP_STEPS.find((s) => s > cur) ?? 0;
    setSleep(next);
  });

  const seek = $('#seek');
  seek.addEventListener('input', () => {
    seeking = true;
    $('#t-cur').textContent = fmtClock(+seek.value);
    $('#t-left').textContent = `-${fmtClock(Math.max(0, duration() - seek.value))}`;
  });
  seek.addEventListener('change', () => {
    seeking = false;
    if (!loaded) { loadEpisode(state.current, true, +seek.value); return; }
    if (pendingSeek > 0) pendingSeek = +seek.value; else audio.currentTime = +seek.value;
  });

  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    const handlers = {
      play: () => togglePlay(),
      pause: () => audio.pause(),
      seekbackward: (d) => skip(-(d.seekOffset || 15)),
      seekforward: (d) => skip(d.seekOffset || 30),
      previoustrack: () => skip(-15),
      nexttrack: () => skip(30),
      seekto: (d) => { if (loaded) audio.currentTime = d.seekTime; },
    };
    for (const [action, fn] of Object.entries(handlers)) {
      try { ms.setActionHandler(action, fn); } catch { /* unsupported action */ }
    }
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#sheet').hidden) $('#sheet-close').click();
  });

  // Restore the last episode (paused) so the mini player survives reloads.
  try {
    const last = JSON.parse(localStorage.getItem('pp-last') || 'null');
    if (last?.key && last.audioUrl) { state.current = last; renderPlayer(); }
  } catch { /* ignore */ }

  window.addEventListener('pagehide', () => { saveProgress(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveProgress(); });
}

/* =========================================================================
   Views
   ========================================================================= */
let renderToken = 0;

function setTitle(text, showBack = false) {
  $('#title').textContent = text;
  $('#back').hidden = !showBack;
  document.title = `${text} - Podcast Player`;
}

/* ---- Search ---- */
let searchToken = 0;
function viewSearch(root) {
  setTitle('Search');
  const input = h('input', {
    type: 'search', placeholder: 'Search podcasts', value: state.search.term,
    enterkeyhint: 'search', autocomplete: 'off', 'aria-label': 'Search podcasts',
  });
  const list = h('div', { class: 'pod-list' });
  const form = h('form', {
    class: 'searchbar', role: 'search',
    onsubmit: (e) => { e.preventDefault(); input.blur(); run(input.value); },
  }, icon('search'), input);
  root.append(form, list);

  let debounce;
  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => run(input.value), 450);
  });

  async function run(term) {
    term = term.trim();
    if (term === state.search.term && state.search.results.length) return render();
    state.search.term = term;
    state.search.results = [];
    if (term.length < 2) return render();
    const tok = ++searchToken;
    list.replaceChildren(spinner());
    try {
      const results = await api.searchPodcasts(term, settings.get('country'));
      if (tok !== searchToken) return;
      state.search.results = results;
      render();
    } catch (e) {
      if (tok !== searchToken) return;
      list.replaceChildren(navigator.onLine
        ? emptyState('search', 'Search failed', e.message || 'Please try again.')
        : emptyState('search', 'You are offline', 'Search needs a connection. Your favorites and downloads still work.'));
    }
  }

  function render() {
    if (!state.search.term) {
      list.replaceChildren(emptyState('mic', 'Find a podcast', 'Search the public Apple Podcasts directory by show name, topic or host.'));
    } else if (!state.search.results.length) {
      list.replaceChildren(emptyState('search', 'No results', `Nothing matched "${state.search.term}".`));
    } else {
      list.replaceChildren(...state.search.results.map(podcastRow));
    }
  }
  render();
}

function podcastRow(p) {
  const sub = [p.author, p.genre].filter(Boolean).join(' · ');
  return h('a', {
    class: 'pod', href: `#/podcast/${encodeURIComponent(p.id)}`,
    onclick: () => state.podcasts.set(p.id, p),
  },
    art(p.artwork, ''),
    h('div', { class: 'pod-text' },
      h('div', { class: 'pod-title' }, p.title),
      h('div', { class: 'pod-sub' }, sub),
      p.count ? h('div', { class: 'pod-sub' }, `${p.count} episodes`) : null),
    state.favorites.has(p.id) ? h('span', { class: 'fav-dot', title: 'In favorites' }, icon('heartFill')) : null);
}

/* ---- Podcast detail ---- */
const PAGE = 40;
async function viewPodcast(root, id) {
  const tok = renderToken;
  setTitle('Podcast', true);
  root.append(spinner());

  const cached = await db.get('feeds', id).catch(() => null);
  let p = state.podcasts.get(id) || state.favorites.get(id) || cached?.podcast;
  if (!p) {
    try { p = await api.lookupPodcast(id, settings.get('country')); } catch (e) {
      if (tok !== renderToken) return;
      root.replaceChildren(emptyState('mic', 'Could not load podcast', navigator.onLine ? e.message : 'You are offline.'));
      return;
    }
  }
  if (tok !== renderToken) return;
  state.podcasts.set(p.id, p);
  setTitle(p.title, true);

  // Small heart next to the title. Removing a favorite asks first, so a stray tap can't drop it.
  const favBtn = h('button', { class: 'icon-btn fav-btn', type: 'button' });
  const paintFav = () => {
    const on = state.favorites.has(p.id);
    const label = on ? 'Remove from favorites' : 'Add to favorites';
    favBtn.replaceChildren(icon(on ? 'heartFill' : 'heart'));
    favBtn.classList.toggle('on', on);
    favBtn.setAttribute('aria-label', label);
    favBtn.setAttribute('aria-pressed', String(on));
    favBtn.title = label;
  };
  favBtn.addEventListener('click', async () => {
    if (state.favorites.has(p.id)) {
      if (!confirm(`Remove "${p.title}" from your favorites?`)) return;
      await db.del('favorites', p.id);
      state.favorites.delete(p.id);
      toast('Removed from favorites');
    } else {
      const fav = { ...p, addedAt: Date.now() };
      await db.put('favorites', fav);
      state.favorites.set(p.id, fav);
      toast('Added to favorites');
    }
    paintFav();
  });
  paintFav();

  const note = h('p', { class: 'note', hidden: true });
  const list = h('div', { class: 'ep-list' });
  const more = h('div', { class: 'more' });
  const count = h('span', {});
  const hideCb = h('input', { type: 'checkbox', checked: settings.get('hidePlayed') });
  hideCb.addEventListener('change', () => { settings.set('hidePlayed', hideCb.checked); paint(true); });
  const tools = h('div', { class: 'list-tools', hidden: true }, count, h('label', { class: 'switch' }, hideCb, 'Hide played'));
  root.replaceChildren(
    h('section', { class: 'show-head' },
      art(p.artwork, ''),
      h('div', { class: 'show-info' },
        h('div', { class: 'show-title-row' }, h('h2', {}, p.title), favBtn),
        h('p', {}, [p.author, p.genre].filter(Boolean).join(' · ')))),
    note, tools, list, more);

  let episodes = [];
  let visible = [];
  let shown = 0;
  const isPlayed = (ep) => !!state.progress.get(ep.key)?.completed;
  const paintCount = () => {
    const played = episodes.filter(isPlayed).length;
    tools.hidden = !episodes.length;
    count.textContent = `${episodes.length} episodes${played ? ` · ${played} played` : ''}`;
  };
  onPlayedChange = paintCount;
  const paint = (reset) => {
    if (reset) {
      visible = settings.get('hidePlayed') ? episodes.filter((ep) => !isPlayed(ep)) : episodes;
      list.replaceChildren();
      shown = 0;
      paintCount();
      if (episodes.length && !visible.length) {
        list.append(emptyState('checkCircle', 'All caught up', 'Every episode is played. Turn off "Hide played" to see them.'));
      }
    }
    const next = visible.slice(shown, shown + PAGE);
    list.append(...next.map((ep) => episodeRow(ep, { hideIfPlayed: true })));
    shown += next.length;
    more.replaceChildren(shown < visible.length
      ? h('button', { class: 'btn', type: 'button', onclick: () => paint(false) }, `Show more (${visible.length - shown} left)`)
      : '');
  };

  if (cached?.episodes?.length) {
    episodes = cached.episodes;
    paint(true);
  } else {
    list.append(spinner());
  }

  try {
    const result = await api.getEpisodes(p, settings.get('country'));
    if (tok !== renderToken) return;
    episodes = result.episodes;
    paint(true);
    if (result.source === 'itunes') {
      note.hidden = false;
      note.textContent = settings.get('proxy')
        ? `Showing the latest ${episodes.length} episodes from the Apple directory (the RSS feed could not be reached).`
        : `Showing the latest ${episodes.length} episodes from the Apple directory. Add a CORS proxy in Settings to load the full RSS feed.`;
    }
    if (!episodes.length) list.replaceChildren(emptyState('mic', 'No episodes', 'This show has no playable episodes.'));
    db.put('feeds', { id: p.id, podcast: p, episodes: episodes.map(snapshot), source: result.source, fetchedAt: Date.now() }).catch(() => {});
  } catch (e) {
    if (tok !== renderToken) return;
    if (cached?.episodes?.length) {
      note.hidden = false;
      note.textContent = `Offline copy from ${fmtDate(new Date(cached.fetchedAt).toISOString())}. Connect to refresh.`;
    } else {
      list.replaceChildren(emptyState('mic', 'Could not load episodes', navigator.onLine ? e.message : 'You are offline.'));
    }
  }
}

/* ---- Favorites ---- */
function viewFavorites(root) {
  setTitle('Favorites');
  const favs = [...state.favorites.values()].sort((a, b) => a.title.localeCompare(b.title));
  if (!favs.length) {
    root.append(emptyState('heart', 'No favorites yet', 'Open a podcast and tap "Add to favorites" to keep it here.'),
      h('div', { class: 'more' }, h('a', { class: 'btn primary', href: '#/search' }, icon('search'), 'Find podcasts')));
    return;
  }
  root.append(h('div', { class: 'grid' }, favs.map((p) => {
    const played = [...state.progress.values()].filter((x) => x.podcastId === p.id && x.completed).length;
    return h('a', { class: 'tile', href: `#/podcast/${encodeURIComponent(p.id)}` },
      art(p.artwork, ''),
      h('div', { class: 'tile-title' }, p.title),
      h('div', { class: 'tile-sub' }, played ? `${played} played` : p.author));
  })));
}

/* ---- History ---- */
let historyTab = 'progress';
function viewHistory(root) {
  setTitle('History');
  const all = [...state.progress.values()].filter((r) => r.episode).sort((a, b) => b.updatedAt - a.updatedAt);
  const inProgress = all.filter((r) => !r.completed && r.position > 5);
  const played = all.filter((r) => r.completed);
  const seg = h('div', { class: 'seg', role: 'tablist' },
    h('button', { type: 'button', class: historyTab === 'progress' ? 'on' : '', onclick: () => { historyTab = 'progress'; route(); } }, `In progress (${inProgress.length})`),
    h('button', { type: 'button', class: historyTab === 'played' ? 'on' : '', onclick: () => { historyTab = 'played'; route(); } }, `Played (${played.length})`));
  root.append(seg);
  const rows = historyTab === 'progress' ? inProgress : played;
  if (!rows.length) {
    root.append(emptyState('history', historyTab === 'progress' ? 'Nothing in progress' : 'Nothing played yet',
      'Episodes you listen to are tracked here automatically.'));
  } else {
    root.append(h('div', { class: 'ep-list' }, rows.map((r) => episodeRow(r.episode, { showArt: true, showPodcast: true }))));
  }
  if (all.length) {
    root.append(h('div', { class: 'more' }, h('button', {
      class: 'btn danger', type: 'button',
      onclick: async () => {
        if (!confirm('Clear all listening history? Played and resume positions will be forgotten.')) return;
        await db.clear('progress');
        state.progress.clear();
        route();
      },
    }, icon('trash'), 'Clear history')));
  }
}

/* ---- Downloads ---- */
async function viewDownloads(root) {
  const tok = renderToken;
  setTitle('Downloads');
  const items = [...state.downloads.values()].sort((a, b) => b.downloadedAt - a.downloadedAt);
  const total = items.reduce((s, d) => s + (d.size || 0), 0);
  const stats = h('div', { class: 'stats' },
    h('div', { class: 'stat' }, h('b', {}, String(items.length)), h('span', {}, 'episodes')),
    h('div', { class: 'stat' }, h('b', {}, fmtBytes(total)), h('span', {}, 'used by downloads')));
  const card = h('section', { class: 'card' }, stats);
  root.append(card);

  if (navigator.storage?.estimate) {
    navigator.storage.estimate().then(async ({ quota }) => {
      if (tok !== renderToken || !quota) return;
      const persisted = await navigator.storage.persisted?.().catch(() => false);
      stats.append(h('div', { class: 'stat' }, h('b', {}, fmtBytes(quota)), h('span', {}, persisted ? 'available (protected)' : 'available')));
    }).catch(() => {});
  }

  if (state.active.size) {
    root.append(h('p', { class: 'note' }, `${state.active.size} download(s) in progress. Keep this app open until they finish.`));
  }

  if (!items.length) {
    root.append(emptyState('download', 'No downloads', 'Tap the download button on any episode to keep it for offline listening.'));
    return;
  }
  root.append(h('div', { class: 'ep-list' }, items.map((d) => episodeRow(d.episode, { showArt: true, showPodcast: true }))));
  root.append(h('div', { class: 'more' }, h('button', {
    class: 'btn danger', type: 'button',
    onclick: async () => {
      if (!confirm(`Delete all ${items.length} downloaded episodes (${fmtBytes(total)})?`)) return;
      await db.clear('downloads');
      state.downloads.clear();
      route();
    },
  }, icon('trash'), 'Delete all downloads')));
}

/* ---- Settings ---- */
const COUNTRIES = [['US', 'United States'], ['CA', 'Canada'], ['GB', 'United Kingdom'], ['AU', 'Australia'], ['IE', 'Ireland'], ['NZ', 'New Zealand'], ['DE', 'Germany'], ['FR', 'France'], ['ES', 'Spain'], ['IT', 'Italy'], ['NL', 'Netherlands'], ['SE', 'Sweden'], ['BR', 'Brazil'], ['MX', 'Mexico'], ['IN', 'India'], ['JP', 'Japan']];

function viewSettings(root) {
  setTitle('Settings');

  const proxyInput = h('input', { type: 'url', inputmode: 'url', placeholder: 'https://your-proxy.workers.dev/?url=', value: settings.get('proxy'), autocomplete: 'off', spellcheck: 'false' });
  const country = h('select', {}, COUNTRIES.map(([code, name]) => h('option', { value: code, selected: code === settings.get('country') }, name)));
  country.addEventListener('change', () => { settings.set('country', country.value); state.search = { term: '', results: [] }; toast('Directory region saved'); });

  const autoDel = h('input', { type: 'checkbox', checked: settings.get('autoDelete') });
  autoDel.addEventListener('change', () => settings.set('autoDelete', autoDel.checked));

  const fileIn = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
  fileIn.addEventListener('change', () => importBackup(fileIn.files[0]));

  root.append(
    h('section', { class: 'card' },
      h('h3', {}, 'CORS proxy (optional)'),
      h('p', {}, 'Many podcast hosts block browsers from reading their feeds and audio files directly. A small proxy you control fixes this, enabling full episode lists and offline downloads for every show. See README for a free Cloudflare Worker you can deploy.'),
      h('label', { class: 'field' }, 'Proxy URL', proxyInput),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => { settings.set('proxy', proxyInput.value.trim()); toast('Proxy saved'); } }, 'Save'),
        h('button', { class: 'btn', type: 'button', onclick: () => { settings.set('proxy', proxyInput.value.trim()); testProxy(); } }, 'Test'))),
    h('section', { class: 'card' },
      h('h3', {}, 'Directory'),
      h('label', { class: 'field' }, 'Search region', country)),
    h('section', { class: 'card' },
      h('h3', {}, 'Downloads'),
      h('label', { class: 'check' }, autoDel, h('span', {}, 'Delete downloads automatically after an episode is played'))),
    h('section', { class: 'card' },
      h('h3', {}, 'Backup'),
      h('p', {}, 'Favorites and listening history live only in this browser. Export a backup before clearing site data or switching phones.'),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn', type: 'button', onclick: exportBackup }, 'Export'),
        h('button', { class: 'btn', type: 'button', onclick: () => fileIn.click() }, 'Import'),
        fileIn)),
    h('section', { class: 'card' },
      h('h3', {}, 'About'),
      h('p', {}, 'Search data comes from the public Apple Podcasts directory. Episodes stream straight from each publisher. Install this page to your home screen from the browser menu for an app-like experience.')),
  );
}

async function testProxy() {
  const url = api.proxied('https://feeds.npr.org/500005/podcast.xml');
  if (!url) return toast('Enter a proxy URL first');
  try {
    const res = await fetch(url, { mode: 'cors' });
    toast(res.ok ? 'Proxy works' : `Proxy answered with HTTP ${res.status}`);
  } catch {
    toast('Proxy could not be reached (check the URL and its allowed origins)', 5000);
  }
}

async function exportBackup() {
  const data = {
    app: 'podcast-player', version: 1, exportedAt: new Date().toISOString(),
    favorites: [...state.favorites.values()],
    progress: [...state.progress.values()],
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `podcast-backup-${fmtDate(data.exportedAt)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function importBackup(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'podcast-player') throw new Error('Not a podcast player backup');
    const favs = (data.favorites || []).filter((f) => f && typeof f.id === 'string' && typeof f.title === 'string');
    const prog = (data.progress || []).filter((p) => p && typeof p.key === 'string' && p.episode && typeof p.episode.audioUrl === 'string');
    await db.putMany('favorites', favs);
    await db.putMany('progress', prog);
    await loadState();
    toast(`Imported ${favs.length} favorites and ${prog.length} history entries`);
  } catch (e) {
    toast(`Import failed: ${e.message}`, 5000);
  }
}

/* =========================================================================
   Router
   ========================================================================= */
const ROUTES = { search: viewSearch, podcast: viewPodcast, favorites: viewFavorites, history: viewHistory, downloads: viewDownloads, settings: viewSettings };

function route() {
  renderToken++;
  onPlayedChange = null;
  const [name, ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  const view = ROUTES[name] ? name : 'favorites';
  const tab = view === 'podcast' ? null : view;
  for (const a of document.querySelectorAll('.tabs a')) {
    a.classList.toggle('on', a.dataset.tab === tab);
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const root = $('#view');
  root.replaceChildren();
  ROUTES[view](root, ...rest.map((s) => decodeURIComponent(s)));
}

/* =========================================================================
   Boot
   ========================================================================= */
function paintStaticIcons() {
  for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML = svg(el.dataset.icon);
}

function setupConnectivity() {
  const update = () => {
    $('#offline-badge').hidden = navigator.onLine;
    document.body.classList.toggle('offline', !navigator.onLine);
  };
  window.addEventListener('online', () => { update(); toast('Back online'); });
  window.addEventListener('offline', () => { update(); toast('Offline: downloaded episodes still play'); });
  update();
}

async function boot() {
  paintStaticIcons();
  $('#back').addEventListener('click', () => {
    if (history.length > 1) history.back(); else location.hash = '#/favorites';
  });
  setupConnectivity();
  try {
    await loadState();
  } catch (e) {
    toast('Local storage is unavailable; favorites and downloads will not be saved.', 6000);
  }
  setupPlayer();
  if (!location.hash) {
    history.replaceState(null, '', state.favorites.size ? '#/favorites' : '#/search');
  }
  window.addEventListener('hashchange', () => {
    $('#sheet').hidden = true;
    window.scrollTo(0, 0);
    route();
  });
  route();

  if ('serviceWorker' in navigator) {
    // When a newer version takes over an already-running app, reload once so the
    // new files are used. If an episode is playing, don't cut it off: ask instead.
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      if (loaded && !audio.paused) {
        toast('An update is ready. Close and reopen the app to use it.', 6000);
        return;
      }
      reloading = true;
      saveProgress().finally(() => location.reload());
    });
    navigator.serviceWorker.register('./sw.js').catch(() => { /* offline shell unavailable */ });
  }
}

boot();
