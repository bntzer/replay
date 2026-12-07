// Keeps grid thumbnails on the device, so scrolling back through the library
// does not fetch them again. Nothing else is touched: pages, scripts, videos
// and full-size pictures all go to the network as usual.
//
// A thumbnail's address carries a media token that changes a few times a day:
//   https://media.example/t/<token>/l/<library>/i/<item>/thumb.jpg
// The picture behind it does not change, so it is stored under the address
// without the token. The app clears this cache when someone signs out.

const CACHE = 'replay-thumbs-v1';
const THUMB = /^\/t\/[^/]+\/(l\/[a-z0-9]{8,32}\/i\/[0-9a-f]{16}\/thumb\.jpg)$/;
const MAX_ENTRIES = 30000;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

let sinceTrim = 0;

async function trim(cache) {
  const keys = await cache.keys();
  // Oldest first. Drop a batch at a time so this does not run on every picture.
  const excess = keys.length - MAX_ENTRIES;
  if (excess > 0) await Promise.all(keys.slice(0, excess + 2000).map((key) => cache.delete(key)));
}

async function thumbnail(request, path) {
  const cache = await caches.open(CACHE);
  const key = `${self.location.origin}/thumbs/${path}`;
  const cached = await cache.match(key);
  // Kept for a week, the same as the server allows, so a picture that is made again does show up.
  if (cached && Date.now() - Number(cached.headers.get('X-Cached-At')) < MAX_AGE_MS) return cached;

  const response = await fetch(request);
  // Only a complete picture fetched with permission to read it is worth keeping.
  if (response.ok && response.status === 200 && response.type === 'cors') {
    const copy = new Response(await response.clone().blob(), {
      headers: { 'Content-Type': response.headers.get('Content-Type') ?? 'image/jpeg', 'X-Cached-At': String(Date.now()) },
    });
    await cache.put(key, copy);
    if (++sinceTrim >= 500) {
      sinceTrim = 0;
      void trim(cache);
    }
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.mode !== 'cors') return;
  const match = THUMB.exec(new URL(request.url).pathname);
  if (!match) return;
  // If the cache misbehaves, fall back to fetching as if this worker were not here.
  event.respondWith(thumbnail(request, match[1]).catch(() => fetch(request)));
});
