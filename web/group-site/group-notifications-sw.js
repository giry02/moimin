/* Notifications only: no fetch interception, offline cache, account or message storage. */
const title = '스팟인모임';
const tag = 'spotlog-groups-inbox';

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// Future server pushes carry no trusted content or navigation destination into the notification.
self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification(title, {
    body: '새 알림이 있어요. 알림함에서 확인해 주세요.',
    tag, data: { type: 'GROUP_INBOX', schemaVersion: 1 },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const destination = new URL(self.registration.scope);
    destination.search = ''; destination.hash = 'chat-alerts';
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      let url;
      try { url = new URL(client.url); } catch { continue; }
      if (url.origin !== destination.origin || ![destination.pathname, destination.pathname + 'index.html'].includes(url.pathname)) continue;
      try {
        await client.focus();
        client.postMessage({ type: 'SPOTLOG_GROUP_OPEN_ALERTS', schemaVersion: 1 });
        return;
      } catch { /* A closed tab cannot prevent opening the same-origin inbox. */ }
    }
    await self.clients.openWindow(destination.href);
  })());
});
