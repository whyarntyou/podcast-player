// User preferences kept in localStorage (small, per-device).
const KEY = 'pp-settings';
const DEFAULTS = {
  proxy: '',        // CORS proxy, e.g. https://my-proxy.example.workers.dev/?url=
  country: 'US',    // Apple Podcasts directory storefront
  speed: 1,
  autoDelete: false, // delete a download once the episode is played
  hidePlayed: false  // hide played episodes in a show's episode list
};

let current = load();

function load() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings = {
  get: (k) => current[k],
  set(k, v) {
    current[k] = v;
    try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* storage unavailable */ }
  },
};
