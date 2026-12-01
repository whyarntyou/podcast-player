# Podcast Player (installable web app)

A podcast player that runs in Chrome on Android and installs to the home screen
like an app (a Progressive Web App). No app store, no build step: plain HTML,
CSS and JavaScript.

## Features

- **Search** the public Apple Podcasts directory (millions of shows, no API key).
- **Episode lists** from each show's RSS feed, falling back to Apple's episode
  lookup (latest ~200 episodes) when the feed blocks browser access.
- **Listening history**: resume position saved every few seconds, "In progress"
  and "Played" lists, manual mark played/unplayed.
- **Favorites**: heart a show to pin it to the Favorites tab. Episode lists of
  visited shows are cached so they still open offline.
- **Offline downloads**: episodes are saved into the browser's IndexedDB and play
  with no connection. Storage is requested as "persistent" so Android will not
  evict it under pressure.
- Lock screen and notification controls (Media Session), playback speed, 15/30 s
  skip, sleep timer, light/dark theme, JSON backup export/import.

## Files

| Path | Purpose |
| --- | --- |
| `index.html`, `styles.css` | App shell and layout |
| `js/app.js` | Views, router, player, history, favorites, downloads |
| `js/api.js` | Search, RSS parsing, download streaming |
| `js/db.js` | IndexedDB wrapper |
| `js/settings.js` | Preferences (localStorage) |
| `sw.js` | Service worker: offline app shell and artwork cache |
| `manifest.webmanifest`, `icons/` | Install metadata |
| `proxy/worker.js` | Optional Cloudflare Worker CORS proxy |

## Run locally

```powershell
python -m http.server 8080 --directory podcast-player
```

Open http://localhost:8080 in Chrome. Use DevTools device mode to see the phone
layout. To try it on a phone over USB, enable USB debugging, open
`chrome://inspect` on the PC, and add a port forward for `8080` to
`localhost:8080`; the phone can then open http://localhost:8080.

## Put it on your phone

Service workers and "Install app" require **HTTPS**. Any static host works:

- **GitHub Pages**: push the `podcast-player` folder to a repository, then
  Settings > Pages > deploy from branch. Your URL will be
  `https://<username>.github.io/<repo>/`.
- **Cloudflare Pages** or **Netlify**: drag and drop the folder in their dashboard.

On the phone, open the URL in Chrome, then menu (three dots) > **Add to Home
screen** / **Install app**.

When you change files later, bump `VERSION` in `sw.js` so phones pick up the
update (it applies on the second launch after deploying).

## Why a CORS proxy (optional but recommended)

Browsers only let a page read data from another site if that site sends CORS
headers. Streaming audio is never affected, but:

- **RSS feeds**: many hosts block browser reads. Without a proxy the app falls
  back to Apple's lookup API, which gives the latest ~200 episodes.
- **Downloads**: saving an MP3 requires reading its bytes. Hosts without CORS
  headers cannot be downloaded without a proxy; the app tells you when that
  happens.

`proxy/worker.js` is a ready-made Cloudflare Worker (free tier is ample for one
person):

1. Cloudflare dashboard > Workers & Pages > Create > Worker.
2. Paste `proxy/worker.js`, set `ALLOWED_ORIGINS` to your app's origin
   (for example `https://<username>.github.io`), and Deploy.
3. In the app: Settings > CORS proxy > `https://<worker-name>.<subdomain>.workers.dev/?url=` > Save > Test.

The Worker refuses requests from any other origin, so it is not an open proxy.

## Data and privacy

Everything (favorites, history, downloads) stays in the browser on the phone.
Nothing is sent anywhere except requests to Apple's directory, the podcast
hosts, and your own proxy if configured. Clearing Chrome site data for the app
deletes it: use Settings > Backup > Export first.

## Limits

- Downloads run while the app is open; Android may pause them if you switch
  away for a long time.
- Very large episodes are held in memory while downloading (fine for typical
  50 to 200 MB files).
