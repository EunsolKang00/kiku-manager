// KIKU 앱 서비스 워커 — 홈 화면에 설치할 수 있게 하고, 인터넷이 끊겨도 앱 화면은 열리게 함.
// 항상 최신 버전을 먼저 받아오고(네트워크 우선), 실패할 때만 저장해둔 사본을 씀 → 업데이트가 바로 반영됨.
// Firebase·CDN 등 다른 사이트 요청은 건드리지 않음.
const CACHE = 'kiku-shell-v2';
const SHELL = ['kiku_firebase.html', 'kiku-app.js', 'kiku-wiki.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then(hit => hit || (req.mode === 'navigate' ? caches.match('kiku_firebase.html') : undefined)))
  );
});
