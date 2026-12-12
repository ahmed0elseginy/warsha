// Warsha's service worker. It caches nothing: the app needs the node to be useful. It
// exists so the app can be installed and can show push notifications when it is closed.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/** Only routes inside the app, so a notice can never open another site. */
const safeRoute = (route) => (typeof route === 'string' && /^\/[\w/-]*$/.test(route) ? route : '/');

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Warsha';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      icon: '/icons/192.png',
      data: { route: safeRoute(data.route) },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const route = safeRoute(event.notification.data && event.notification.data.route);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        open.postMessage({ type: 'open', route });
        return;
      }
      await self.clients.openWindow(`/#${route}`);
    })(),
  );
});
