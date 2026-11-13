'use strict';
// Only shows the page's notifications and brings the page back when one is pressed: no fetch
// handler, so it sees no request and keeps nothing.

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    const page = pages[0];
    if (!page) return self.clients.openWindow('/');
    await page.focus();
    page.postMessage(data);
  })());
});
