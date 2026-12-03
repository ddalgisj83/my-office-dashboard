/* 우리 사무실 — 서비스 워커 (build 7)
 * 셸(HTML/CSS/JS/그림)과 data.enc.json 모두 네트워크 우선,
 * 오프라인일 때만 마지막으로 받아 둔 사본을 쓴다(항상 최신 유지).
 */
const SHELL = 'office-shell-v6';
const DATA = 'office-data-v2';
const SHELL_FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/office_bg.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== DATA).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function networkFirst(request, cacheName, key) {
  const cache = await caches.open(cacheName);
  try {
    const fresh = await fetch(request, { cache: 'no-store' });
    if (fresh && fresh.ok) cache.put(key || request, fresh.clone());
    return fresh;
  } catch (err) {
    const cached = await cache.match(key || request);
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 암호화 데이터: 항상 네트워크 우선(쿼리스트링은 캐시 키에서 제외)
  if (url.pathname.endsWith('data.enc.json')) {
    event.respondWith(networkFirst(request, DATA, new Request(url.origin + url.pathname)));
    return;
  }

  // 셸: 네트워크 우선 + 오프라인 캐시
  event.respondWith(networkFirst(request, SHELL));
});
