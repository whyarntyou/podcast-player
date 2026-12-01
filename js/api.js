// Network layer: podcast search (Apple Podcasts public directory), episode
// lists (RSS feed, falling back to Apple's episode lookup) and audio downloads.
import { settings } from './settings.js';

const ITUNES = 'https://itunes.apple.com';
const ITUNES_NS = 'http://www.itunes.com/dtds/podcast-1.0.dtd';

/* ---------- helpers ---------- */

export function proxied(url) {
  const p = (settings.get('proxy') || '').trim();
  if (!p) return null;
  const enc = encodeURIComponent(url);
  if (p.includes('{url}')) return p.replace('{url}', enc);
  if (p.endsWith('=')) return p + enc;
  return p.replace(/\/+$/, '') + '/?url=' + enc;
}

async function fetchWithTimeout(url, opts = {}, ms = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// The iTunes API supports JSONP, used if a plain CORS fetch is blocked.
function jsonp(url, ms = 12000) {
  return new Promise((resolve, reject) => {
    const cb = `__pp_jsonp_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const script = document.createElement('script');
    const timer = setTimeout(() => { cleanup(); reject(new Error('Request timed out')); }, ms);
    function cleanup() { clearTimeout(timer); delete window[cb]; script.remove(); }
    window[cb] = (data) => { cleanup(); resolve(data); };
    script.onerror = () => { cleanup(); reject(new Error('Network error')); };
    script.src = `${url}&callback=${cb}`;
    document.head.appendChild(script);
  });
}

async function itunes(path, params) {
  const url = `${ITUNES}${path}?${new URLSearchParams(params)}`;
  try {
    const res = await fetchWithTimeout(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch {
    return jsonp(url);
  }
}

const htmlToText = (html) => {
  if (!html) return '';
  // DOMParser documents are inert: scripts do not run and images do not load.
  const doc = new DOMParser().parseFromString(html.replace(/<(br|\/p|\/li)\s*\/?>/gi, '$&\n'), 'text/html');
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
};

function parseDuration(v) {
  if (!v) return 0;
  v = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(parseFloat(v));
  const parts = v.split(':').map(Number);
  if (parts.some(isNaN)) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

const toIso = (d) => {
  const t = new Date(d);
  return isNaN(t) ? '' : t.toISOString();
};

/* ---------- podcasts ---------- */

function mapPodcast(r) {
  return {
    id: String(r.collectionId),
    title: r.collectionName || r.trackName || 'Untitled',
    author: r.artistName || '',
    artwork: r.artworkUrl600 || r.artworkUrl100 || '',
    feedUrl: r.feedUrl || '',
    genre: r.primaryGenreName || '',
    count: r.trackCount || 0,
  };
}

export async function searchPodcasts(term, country = 'US') {
  const data = await itunes('/search', { media: 'podcast', entity: 'podcast', term, limit: 50, country });
  return (data.results || []).filter((r) => r.collectionId).map(mapPodcast);
}

export async function lookupPodcast(id, country = 'US') {
  const data = await itunes('/lookup', { id, entity: 'podcast', country });
  const r = (data.results || []).find((x) => String(x.collectionId) === String(id));
  if (!r) throw new Error('Podcast not found');
  return mapPodcast(r);
}

/* ---------- episodes ---------- */

const kid = (el, name) => {
  for (const c of el.children) if (c.nodeName === name || c.localName === name) return c;
  return null;
};
const txt = (el, name) => (kid(el, name)?.textContent || '').trim();
const itunesEl = (el, local) => {
  for (const c of el.children) if (c.namespaceURI === ITUNES_NS && c.localName === local) return c;
  return kid(el, `itunes:${local}`);
};

function parseFeed(xml, podcast) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('Feed could not be read');
  const channel = doc.querySelector('channel');
  if (!channel) throw new Error('Not a podcast feed');
  const showArt = itunesEl(channel, 'image')?.getAttribute('href') || podcast.artwork;

  const out = [];
  for (const item of channel.querySelectorAll(':scope > item')) {
    const enc = kid(item, 'enclosure');
    const audioUrl = enc?.getAttribute('url');
    if (!audioUrl) continue;
    const guid = txt(item, 'guid') || audioUrl;
    out.push({
      key: `${podcast.id}::${guid}`,
      guid,
      podcastId: podcast.id,
      podcastTitle: podcast.title,
      title: txt(item, 'title') || 'Untitled episode',
      audioUrl,
      mime: enc.getAttribute('type') || 'audio/mpeg',
      date: toIso(txt(item, 'pubDate')),
      duration: parseDuration(itunesEl(item, 'duration')?.textContent),
      artwork: itunesEl(item, 'image')?.getAttribute('href') || showArt,
      description: htmlToText(txt(item, 'description') || itunesEl(item, 'summary')?.textContent || '').slice(0, 4000),
    });
  }
  return out;
}

function mapItunesEpisode(r, podcast) {
  const guid = r.episodeGuid || String(r.trackId);
  return {
    key: `${podcast.id}::${guid}`,
    guid,
    podcastId: podcast.id,
    podcastTitle: podcast.title,
    title: r.trackName || 'Untitled episode',
    audioUrl: r.episodeUrl,
    mime: r.episodeContentType ? `${r.episodeContentType}/${r.episodeFileExtension || 'mpeg'}` : 'audio/mpeg',
    date: toIso(r.releaseDate),
    duration: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 0,
    artwork: r.artworkUrl600 || r.artworkUrl160 || podcast.artwork,
    description: htmlToText(r.description || r.shortDescription || '').slice(0, 4000),
  };
}

// Tries the RSS feed directly, then through the proxy, then Apple's lookup API
// (which needs no proxy but only returns the latest ~200 episodes).
export async function getEpisodes(podcast, country = 'US') {
  if (podcast.feedUrl) {
    for (const url of [podcast.feedUrl, proxied(podcast.feedUrl)].filter(Boolean)) {
      try {
        const res = await fetchWithTimeout(url, {}, 15000);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const episodes = parseFeed(await res.text(), podcast);
        if (episodes.length) return { episodes, source: 'rss' };
      } catch { /* try the next source */ }
    }
  }
  const data = await itunes('/lookup', { id: podcast.id, entity: 'podcastEpisode', limit: 200, country });
  const episodes = (data.results || [])
    .filter((r) => r.wrapperType === 'podcastEpisode' && r.episodeUrl)
    .map((r) => mapItunesEpisode(r, podcast))
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return { episodes, source: 'itunes' };
}

/* ---------- downloads ---------- */

export class ProxyNeededError extends Error {}

export async function downloadAudio(url, signal, onProgress) {
  let res = null;
  let lastErr = null;
  for (const u of [url, proxied(url)].filter(Boolean)) {
    try {
      res = await fetch(u, { signal, mode: 'cors', credentials: 'omit' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      break;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      lastErr = e;
      res = null;
    }
  }
  if (!res) {
    if (!proxied(url)) {
      throw new ProxyNeededError('This podcast host does not allow browser downloads. Add a CORS proxy in Settings to enable offline downloads.');
    }
    throw new Error(`Download failed (${lastErr?.message || 'network error'})`);
  }

  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress?.(total ? received / total : null, received);
  }
  let type = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!/^(audio|video)\//.test(type)) type = 'audio/mpeg';
  return new Blob(chunks, { type });
}
