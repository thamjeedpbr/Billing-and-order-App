// docs/41 §7 — new orders on a staff phone or computer with the app closed. Its scope is /push/, where there are no
// pages: it only ever shows messages and never touches how the app loads.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* shown as below: a push must always show something */ }
  e.waitUntil(self.registration.showNotification(m.title || "New order", { body: m.body || "Open the app to see it.", tag: m.tag || "order", renotify: true, requireInteraction: true, icon: "/apple-icon.png", data: m.url || "/sales/orders" }));
});
self.addEventListener("notificationclick", (e) => { e.notification.close(); e.waitUntil(self.clients.openWindow(e.notification.data)); });
