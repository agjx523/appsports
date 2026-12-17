/* SetProb mobile service worker — app shell + offline fallback.
   Network-first so code and data updates always reach the device;
   caches everything for offline browsing. */
const CACHE = "setprob-shell-v3";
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
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req).then(res => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() =>
      caches.match(req).then(hit => hit || new Response("offline", { status: 503 }))
    )
  );
});
