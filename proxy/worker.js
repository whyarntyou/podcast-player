// Minimal CORS proxy for the podcast player, for Cloudflare Workers (free tier).
//
// Podcast hosts often omit CORS headers, which stops a web page from reading
// RSS feeds or saving audio files. This Worker fetches the URL server side and
// adds the headers. It only answers requests coming from ALLOWED_ORIGINS, so
// other websites cannot use it as an open proxy.
//
// Deploy: Cloudflare dashboard > Workers & Pages > Create > Worker, paste this
// file, edit ALLOWED_ORIGINS, Deploy. Then in the app's Settings enter:
//   https://<your-worker>.<your-subdomain>.workers.dev/?url=

const ALLOWED_ORIGINS = [
  'https://whyarntyou.github.io', // where the app is hosted
  'http://localhost:8080',                  // local testing
];

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Type, Content-Range, Accept-Ranges',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') || '';
    if (!ALLOWED_ORIGINS.includes(origin)) {
      return new Response('Origin not allowed', { status: 403 });
    }
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: corsHeaders(origin) });
    }

    const target = new URL(request.url).searchParams.get('url');
    let url;
    try {
      url = new URL(target);
    } catch {
      return new Response('Missing or invalid ?url=', { status: 400, headers: corsHeaders(origin) });
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return new Response('Only http and https URLs are allowed', { status: 400, headers: corsHeaders(origin) });
    }

    const headers = { 'User-Agent': 'PodcastPlayerProxy/1.0' };
    const range = request.headers.get('Range');
    if (range) headers.Range = range;

    let upstream;
    try {
      upstream = await fetch(url.toString(), { method: request.method, headers, redirect: 'follow' });
    } catch (e) {
      return new Response(`Upstream fetch failed: ${e.message}`, { status: 502, headers: corsHeaders(origin) });
    }

    const out = new Headers();
    for (const h of ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'Last-Modified', 'ETag', 'Cache-Control']) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    for (const [k, v] of Object.entries(corsHeaders(origin))) out.set(k, v);
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
