const PREFIX = 'nancy-shadowing-shell-';
const CACHE = PREFIX + 'v23';
const SHELL = [
  '/', '/app.mjs', '/style.css', '/shared.mjs', '/reading.mjs', '/reading-notes.mjs', '/categories.mjs', '/player.mjs', '/storage.mjs', '/sync.mjs', '/sync-merge.mjs',
  '/video-study', '/video-study.css', '/workspace-navigation.css', '/video-study.mjs', '/video-sources.mjs', '/video-cues.mjs', '/video-media.mjs', '/video-storage.mjs', '/video-demo.mjs', '/video-dictionary.mjs', '/recording-mic.mjs', '/demo/study-poster.jpg',
  '/manifest.webmanifest', '/icons/app-192.png', '/icons/app-512.png', '/icons/apple-touch.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => {
    return cache.addAll(SHELL.map(path => new Request(path, {cache: 'reload'})));
  }));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(PREFIX) && name !== CACHE).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (/^\/dictionary\/[a-z]\.json$/.test(url.pathname)) {
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE), cached=await cache.match(request);
      if (cached) return cached;
      const result=await fetch(request);
      if (result.ok) await cache.put(request,result.clone());
      return result;
    })());
    return;
  }
  if (!SHELL.includes(url.pathname)) return;
  event.respondWith((async () => {
    // Fall back promptly when a device is online but cannot reach the Worker.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    let response;
    try {
      response = await fetch(request, {signal: controller.signal});
      if (response.ok) return response;
    } catch {
      // The installed shell can still open on connection failure.
    } finally {
      clearTimeout(timer);
    }
    return await caches.match(url.pathname, {cacheName: CACHE}) || response || Response.error();
  })());
});
