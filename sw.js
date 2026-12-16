// Viser beskeden, når hundestationen hører gø, også når siden er lukket.
self.addEventListener('push', (e) => {
  const d = e.data?.json() ?? {};
  e.waitUntil(self.registration.showNotification(d.titel ?? 'Hunden gør', { body: d.tekst ?? '' }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.openWindow('./'));
});
