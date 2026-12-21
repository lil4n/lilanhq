/* LilanHQ service worker: offline shell cache + Web Push notifications. */
var CACHE = 'lilanhq-v3';
var CORE = ['/app', '/login', '/enquiry', '/book', '/logo.svg', '/manifest.webmanifest', '/icon-180.png', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return Promise.all(CORE.map(function (url) {
        return fetch(url, { credentials: 'same-origin' }).then(function (res) {
          if (res && (res.ok || res.type === 'opaqueredirect')) return cache.put(url, res.clone());
        }).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('push', function (e) {
  var data = {};
  try { data = e.data ? e.data.json() : {}; } catch (_) { data = { title: 'LilanHQ', body: e.data ? e.data.text() : '' }; }
  var title = data.title || 'LilanHQ';
  var options = {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    renotify: Boolean(data.tag),
    data: { url: data.url || ('/app#' + (data.module || 'today')) }
  };
  if (data.tag) options.tag = data.tag;
  e.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || '/app';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if ('focus' in c) { if ('navigate' in c) { try { c.navigate(url); } catch (_) {} } return c.focus(); }
    }
    return self.clients.openWindow(url);
  }));
});

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0) return;
  // Never intercept range requests or large media/documents (video seeking + cache size).
  if (e.request.headers.get('range')) return;
  if (/\.(mp4|webm|pdf)$/i.test(url.pathname)) return;
  e.respondWith(
    fetch(e.request).then(function (res) {
      if (res && res.ok && res.type === 'basic') {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put(e.request, copy); }).catch(function () {});
      }
      return res;
    }).catch(function () {
      return caches.match(e.request).then(function (hit) {
        if (hit) return hit;
        if (e.request.mode === 'navigate') return caches.match('/app').then(function (app) { return app || caches.match('/login'); });
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      });
    })
  );
});
