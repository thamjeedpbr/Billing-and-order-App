import "server-only";
import { sql } from "drizzle-orm";
import { sign } from "@/lib/auth/signing";
import { getControlDb, getDb } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";

/**
 * Near-instant sync (docs/18 §7c): the website tells a company's PCs "something changed" the moment it does, over
 * Supabase Realtime broadcast — the same data-free ping the kitchen and TV screens get (lib/live.ts). A PC that hears it
 * pulls at once; the every-few-minutes run stays as the safety net. The topic carries an HMAC of the company, so it
 * can't be guessed; the ping carries no data — the PC still pulls through its authenticated device token.
 */
export type SyncLive = { url: string; key: string; topic: string };

const topicFor = async (businessId: number) => `sync-${businessId}-${(await sign("sync-live", String(businessId))).slice(0, 32)}`;

/** What a PC of this company listens to (public values: the project address, the anon key and the topic). */
export async function syncLive(businessId: number): Promise<SyncLive | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && key ? { url, key, topic: await topicFor(businessId) } : null;
}

/**
 * Ping the company's PCs — only when it has a PC that synced in the last 15 minutes (most companies have none, so most
 * saves cost nothing), and with `onlyIfChanged` only when this company's database logged a change in the last few
 * seconds (a server action that only read — a list page — pings nobody). Never throws, never blocks: call it after the
 * response (`after()`).
 */
export async function notifySync(businessId: number | null | undefined, opts: { onlyIfChanged?: boolean } = {}): Promise<void> {
  if (!businessId || process.env.APP_RUNTIME === "desktop" || process.env.VITEST) return;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return;
  try {
    const [r] = await (await getControlDb()).execute<{ live: boolean }>(sql`select exists (select 1 from devices where business_id = ${businessId}
      and revoked_at is null and last_seen_at > now() - interval '15 minutes') as live`);
    if (!r?.live) return;
    if (opts.onlyIfChanged) {
      const [c] = await withBusiness(businessId, async () => (await getDb()).execute<{ n: boolean }>(sql`select exists (select 1 from sync_changes
        where origin is null and at > now() - interval '15 seconds') as n`));
      if (!c?.n) return;
    }
    const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json" };
    if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`; // legacy JWT service key
    await fetch(`${url}/realtime/v1/api/broadcast`, {
      method: "POST", headers, signal: AbortSignal.timeout(3000),
      body: JSON.stringify({ messages: [{ topic: await topicFor(businessId), event: "changed", payload: {} }] }),
    });
  } catch { /* the PC's safety-net run catches up */ }
}
