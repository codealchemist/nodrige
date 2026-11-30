// Service worker for the installable console (scope /console/).
//
// Only the app itself is cached, never the API or live data:
//   - pages (navigations): network first, the cached copy only when the Core
//     can't be reached, so a new build shows up on the next load;
//   - /console/assets/*: file names carry a content hash, so cache first;
//   - icons, manifest: network first, cached as a fallback.
// Everything else (the Core's API, /mqtt) goes straight to the network.
const CACHE = "nodrige-console-v1";
const SHELL = ["./", "manifest.webmanifest", "icon-192.png", "logo.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const scope = new URL(self.registration.scope);

async function networkFirst(req, key = req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(key, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(key);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (url.pathname.startsWith(scope.pathname + "session")) return;  // API under /console/
  if (req.mode === "navigate") {
    // Every console route is the same page: cache it once, under the scope.
    e.respondWith(networkFirst(req, scope.href));
  } else if (url.pathname.startsWith(scope.pathname + "assets/")) {
    e.respondWith(cacheFirst(req));
  } else {
    e.respondWith(networkFirst(req));
  }
});
