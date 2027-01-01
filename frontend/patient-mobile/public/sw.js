/* Hepziba Clinic PWA Service Worker: safe app shell + Web Push */
const CACHE_NAME = 'hepziba-shell-v1';
const APP_SHELL_URLS = [
  '/',
  '/manifest.json',
  '/pwa-assets.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const shellResponse = await fetch('/', { cache: 'reload' });
        if (shellResponse.ok) {
          await cache.put('/', shellResponse.clone());
        }
      } catch {
        // Allow SW install to proceed even if offline during update check.
      }

      await Promise.allSettled(APP_SHELL_URLS.slice(1).map((url) => cache.add(url)));

      try {
        const assetsResponse = await cache.match('/pwa-assets.json');
        if (assetsResponse) {
          const assetsManifest = await assetsResponse.json();
          if (Array.isArray(assetsManifest.assets)) {
            const assetUrls = assetsManifest.assets
              .map((asset) => new URL(asset, self.location.origin))
              .filter(
                (url) =>
                  url.origin === self.location.origin &&
                  (url.pathname.startsWith('/_expo/static/') || url.pathname.startsWith('/assets/'))
              )
              .map((url) => url.href);
            await Promise.allSettled([...new Set(assetUrls)].map((url) => cache.add(url)));
          }
        }
      } catch {
        // Non-fatal: runtime fetch handler caches assets on demand.
      }
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name.startsWith('hepziba-shell-') && name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then(async (response) => {
        const contentType = response.headers.get('content-type') || '';
        if (response.ok && contentType.includes('text/html')) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put('/', response.clone());
        }
        return response;
      }).catch(async () => {
        const cachedShell = await caches.match('/');
        if (cachedShell) return cachedShell;
        throw new Error('No network response or cached app shell is available.');
      })
    );
    return;
  }

  // Only cache exported app bundles and assets. API, auth, and user data remain
  // network-only; user-uploaded images and other dynamic content are excluded.
  if (url.pathname.startsWith('/_expo/static/') || url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then(async (response) => {
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(event.request, response.clone());
          }
          return response;
        });
      })
    );
  }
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
