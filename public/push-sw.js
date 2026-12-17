// Push notifications for Levi's Ledger. Loaded into the app's service worker (vite.config.ts importScripts).
// A push shows a notification; tapping it opens the app on the right screen. Nothing else runs here.
/* eslint-disable no-restricted-globals */
self.addEventListener('push', (event) => {
  let m = {}
  try { m = event.data ? event.data.json() : {} } catch { m = { body: event.data ? event.data.text() : '' } }
  const url = typeof m.url === 'string' && m.url.startsWith('/') ? m.url : '/'
  event.waitUntil(self.registration.showNotification(m.title || "Levi's Ledger", {
    body: m.body || '', tag: m.tag || undefined, icon: '/icon-192.png', badge: '/icon-192.png', data: { url },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/'
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const w of wins) {
      if ('focus' in w) { await w.focus(); if ('navigate' in w) await w.navigate(url); return }
    }
    await self.clients.openWindow(url)
  })())
})
