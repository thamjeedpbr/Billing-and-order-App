import "server-only";
import { sql } from "drizzle-orm";
import { sign } from "@/lib/auth/signing";

/**
 * Live order updates (kitchen ↔ counter ↔ queue display) over Supabase Realtime broadcast.
 * The server pushes a data-free "changed" ping per location after a commit; screens then refetch through their own
 * authorised actions. The topic carries an HMAC so it can't be guessed from the location id.
 */
/** A screen family: kitchen / counter order screens, or the repair board and list (their own topic per location). */
export type LiveKind = "orders" | "repairs" | "whatsapp";
async function topicFor(locationId: number, kind: LiveKind = "orders"): Promise<string> {
  // businesses with their own database number locations from 1 too: their topics carry the business (docs/20)
  const scope = await (await import("@/lib/db/tenant")).tenantScopeKey();
  // orders keep their original signing input (screens already open keep listening across a deploy)
  return `${kind}-${locationId}-${(await sign("live", `${scope}${kind === "orders" ? "" : `${kind}:`}${locationId}`)).slice(0, 32)}`;
}

/** What a screen needs to listen (all public values; passed as props so the browser build needs no env vars). */
export type LiveChannel = { topic: string; url: string; key: string };
export async function liveTopic(locationId: number, kind: LiveKind = "orders"): Promise<LiveChannel> {
  // desktop app: the screens listen to this server's own event stream (/api/live/[topic], lib/desktop/bus.ts)
  if (process.env.APP_RUNTIME === "desktop") return { topic: await topicFor(locationId, kind), url: "sse:", key: "local" };
  return { topic: await topicFor(locationId, kind), url: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "", key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "" };
}

const isWorkers = typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

async function send(locationId: number, kind: LiveKind = "orders") {
  if (process.env.APP_RUNTIME === "desktop") {
    const bus = await import("@/lib/desktop/bus");
    // setup D: through the shared database, so every PC's screens hear it (and this one's, by the echo)
    if (process.env.DESKTOP_SETUP === "direct") await bus.publishShared(await topicFor(locationId, kind));
    else bus.liveBus().emit(await topicFor(locationId, kind));
    return;
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return;
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`; // legacy JWT service key
  try {
    await fetch(`${url}/realtime/v1/api/broadcast`, {
      method: "POST", headers, signal: AbortSignal.timeout(3000),
      body: JSON.stringify({ messages: [{ topic: await topicFor(locationId, kind), event: "changed", payload: {} }] }),
    });
  } catch { /* screens re-sync on reconnect / focus */ }
}

/** docs/31 §B4: the WhatsApp inbox is one per business (topic "location" 0) — a chat or message changed. */
export async function notifyWhatsapp(): Promise<void> {
  const p = send(0, "whatsapp");
  if (isWorkers) {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const { ctx } = await getCloudflareContext({ async: true });
    ctx.waitUntil(p);
  } else await p;
}

/**
 * An order changed by a customer, not by a signed-in person (QR menu, online store, a payment coming in): the website's
 * screens as usual, and the company's PCs are told to sync now. A staff action tells the PCs by itself (lib/actions.ts).
 */
export async function notifyOutsideOrder(businessId: number, locationId: number | null | undefined): Promise<void> {
  (await import("@/lib/sync/ping")).pingSync(businessId);
  await notifyLocation(locationId);
}

/**
 * Changes came in by sync, so no action told this server's screens: every open order (and repair) screen of the business
 * looks again. On a PC after it pulled; on the website after a PC sent an order. Never throws.
 */
export async function notifyScreens(businessId: number, kinds: LiveKind[]): Promise<void> {
  try {
    const { getDb } = await import("@/lib/db/client");
    const rows = await (await getDb()).execute<{ id: number }>(sql`select id from locations where business_id = ${businessId} and deleted_at is null`);
    await Promise.all(rows.flatMap((r) => kinds.map((k) => send(Number(r.id), k))));
  } catch (e) { console.error("live", e instanceof Error ? e.message : e); }
}

/** Tell every screen of this location that orders (or repair jobs) changed, and the phones that asked to hear of it (docs/41 §8). Call after the transaction commits; never blocks the response. */
export async function notifyLocation(locationId: number | null | undefined, kind: LiveKind = "orders"): Promise<void> {
  if (!locationId) return;
  const p = Promise.all([send(Number(locationId), kind), kind !== "whatsapp" ? import("@/lib/services/push").then((m) => m.tellLocation(Number(locationId), kind)).catch(() => {}) : null]);
  if (isWorkers) {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const { ctx } = await getCloudflareContext({ async: true });
    ctx.waitUntil(p);
  }
}
