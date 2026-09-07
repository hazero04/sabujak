// 사부작사부작 - 최소한의 서비스워커 (PWA 설치 + 앱 화면 껍데기 캐시)
// Supabase/카카오/Tmap 같은 실시간 데이터는 캐시하지 않고 항상 네트워크에서 받아와요.
var CACHE = 'sabujak-v1';

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(['/', '/manifest.json']); }));
  self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // 외부 API는 서비스워커가 손대지 않음

  e.respondWith(
    fetch(e.request)
      .then(function (res) {
        if (res && res.ok) {
          var clone = res.clone();
          caches.open(CACHE).then(function (c) { c.put(e.request, clone); });
        }
        return res;
      })
      .catch(function () { return caches.match(e.request); })
  );
});
