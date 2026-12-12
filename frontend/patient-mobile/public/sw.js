/* Hepziba Clinic PWA Service Worker: Web Push + Safe App Shell */
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Lightweight pass-through fetch handler for Android Chrome PWA installability;
// intentionally does not cache API or medical/auth responses.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(fetch(event.request));
});

self.addEventListener('push', (event) => {
  let payload = { title: 'Hepziba Clinic', body: 'You have a new update.', data: {} };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: parsed.title || 'Hepziba Clinic',
          body: parsed.body || 'You have a new update.',
          data: parsed.data || {},
          tag: parsed.tag || 'hepziba-clinic',
        };
      }
    }
  } catch {
    if (event.data) {
      payload.body = event.data.text();
    }
  }

  const notifyPromise = self.registration.showNotification(payload.title, {
    body: payload.body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: payload.tag || 'hepziba-clinic',
    data: payload.data || {},
    renotify: true,
  });

  const broadcastPromise = self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clients) => {
      for (const client of clients) {
        client.postMessage({
          type: 'HEPZIBA_PUSH_RECEIVED',
          title: payload.title,
          body: payload.body,
          data: payload.data || {},
        });
      }
    });

  event.waitUntil(Promise.all([notifyPromise, broadcastPromise]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const apptId = Number(data.appointmentId);
  const targetUrl =
    Number.isInteger(apptId) && apptId > 0
      ? `/?appointmentId=${encodeURIComponent(String(apptId))}`
      : '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.postMessage({
            type: 'HEPZIBA_NOTIFICATION_CLICK',
            id: `sw-${Date.now()}`,
            data,
          });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
