// docs/41 — the public menu's service worker; it only ever sees /m/. Prices must be today's, so no menu is kept: with
// no internet the guest gets a short message instead of the browser's error page.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
const OFFLINE = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>No internet</title><body style="margin:0;min-height:100vh;display:flex;flex-direction:column;justify-content:center;text-align:center;font:17px/1.4 system-ui;padding:24px;box-sizing:border-box"><h1 style="font-size:22px;margin:0 0 8px">No internet</h1><p style="margin:0">Connect to the internet, then open the menu again.</p>';
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { "content-type": "text/html; charset=utf-8" } })));
});
// docs/41 §8 — a message about an order; a newer one about the same order takes its place. Tapping it opens the menu.
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* shown as below: a push must always show something */ }
  e.waitUntil(self.registration.showNotification(m.title || "Your order", { body: m.body || "Your order has changed.", tag: m.tag || "order", renotify: true, data: m.url || null }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const url = e.notification.data, open = await self.clients.matchAll({ type: "window" });
    const here = open.find((c) => url && new URL(c.url).pathname === url) || open[0];
    if (here) return here.focus();
    if (url) return self.clients.openWindow(url);
  })());
});
