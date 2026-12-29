import "server-only";

/**
 * After a successful action on the website: tell the company's PCs to pull now (near-instant sync, lib/sync/notify.ts).
 * Runs after the response is sent; outside a request (tests, scripts) it is simply skipped.
 */
export function pingSync(businessId: number | null | undefined) {
  if (!businessId || process.env.APP_RUNTIME === "desktop") return;
  void (async () => {
    try {
      const { after } = await import("next/server");
      after(async () => (await import("@/lib/sync/notify")).notifySync(businessId, { onlyIfChanged: true }));
    } catch { /* not in a request */ }
  })();
}
