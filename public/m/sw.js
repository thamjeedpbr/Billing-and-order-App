// docs/41 — the public menu's service worker; it only ever sees /m/. Prices must be today's, so no menu is kept: with
// no internet the guest gets a short message instead of the browser's error page.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
const OFFLINE = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>No internet</title><body style="margin:0;min-height:100vh;display:flex;flex-direction:column;justify-content:center;text-align:center;font:17px/1.4 system-ui;padding:24px;box-sizing:border-box"><h1 style="font-size:22px;margin:0 0 8px">No internet</h1><p style="margin:0">Connect to the internet, then open the menu again.</p>';
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { "content-type": "text/html; charset=utf-8" } })));
});
// docs/41 §8 — a message about an order (a newer one about the same order takes its place), or an offer the guest agreed
// to get. Tapping it opens the menu; an offer also says that it was opened, and can stop further ones.
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* shown as below: a push must always show something */ }
  e.waitUntil(self.registration.showNotification(m.title || "Your order", {
    body: m.body || "Your order has changed.", tag: m.tag || "order", renotify: true, data: { url: m.url || null, offer: m.offer || null },
    ...(m.image ? { image: m.image } : {}), ...(m.offer ? { actions: [{ action: "stop", title: "Stop offers" }] } : {}),
  }));
});
const tellShop = (d, what) => fetch(`${d.url}/offer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: d.offer, do: what }) }).then((r) => r.json()).then((r) => r.ok === true).catch(() => false);
const openMenu = async (url) => {
  // a page of the same shop that is open already: /m/<shop>-<code>
  const all = await self.clients.matchAll({ type: "window" }), path = (c) => new URL(c.url).pathname, shop = url && `${url.split("-")[0]}-`;
  const here = all.find((c) => path(c) === url) || all.find((c) => shop && path(c).startsWith(shop));
  if (here) return here.focus();
  if (url) return self.clients.openWindow(url);
};
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  if (d.offer && e.action === "stop") {
    e.waitUntil(tellShop(d, "stop").then((ok) => self.registration.showNotification(ok ? "Offers stopped" : "That didn't work", { body: ok ? "This shop won't send you offers any more." : "Check your internet, open the menu and tap Stop offers.", tag: "offers-stopped", data: { url: d.url } })));
    return;
  }
  e.waitUntil(Promise.all([openMenu(d.url), d.offer ? tellShop(d, "open") : null]));
});
