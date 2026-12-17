/* SetProb mobile — app shell cache */
const CACHE = "setprob-shell-v2";
const SHELL = [
  "./", "./index.html", "./styles.css", "./app.js", "./model.js", "./sync.js",
  "./liveprob.js", "./manifest.webmanifest", "./icon-180.png", "./icon-512.png",
];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;

  // seed + published data: network first, cache fallback
  if (url.pathname.endsWith("seed.json") || url.pathname.includes("/data/")) {
    e.respondWith(
      fetch(e.request).then(r => {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
        return r;
      }).catch(() => caches.match(e.request))
    );
    return;
  }

  // API calls (ESPN): network only, never cache-error pages
  if (url.hostname.includes("espn.com") || url.hostname.includes("kalshi.com")) return;

  // app shell: cache first
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return r;
    }))
  );
});
