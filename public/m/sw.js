// docs/41 — the public menu's service worker; it only ever sees /m/. Prices must be today's, so no menu is kept: with
// no internet the guest gets a short message instead of the browser's error page.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
const OFFLINE = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>No internet</title><body style="margin:0;min-height:100vh;display:flex;flex-direction:column;justify-content:center;text-align:center;font:17px/1.4 system-ui;padding:24px;box-sizing:border-box"><h1 style="font-size:22px;margin:0 0 8px">No internet</h1><p style="margin:0">Connect to the internet, then open the menu again.</p>';
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { "content-type": "text/html; charset=utf-8" } })));
});
