import "server-only";
import { sql } from "drizzle-orm";
import { dbAt, getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { open } from "@/lib/db/secret-box";

/**
 * Nightly keep-alive (docs/12 §4): one `select 1` on every database the platform uses — the control database, every
 * business's own cloud database and every log database — so a free Supabase project never pauses for being idle.
 * Status doesn't matter (a database being set up or needing attention still counts as idle to Supabase); a
 * business that keeps its data on its shop PC has no address here and is skipped, except one that moved there (docs/40):
 * its old cloud copy is kept, so it is pinged too. Each address is pinged once, and one failing never
 * stops the rest. Called from /api/cron/keepalive by the billing-keepalive timer (deploy/vps).
 */
export type PingResult = { name: string; host: string | null; ok: boolean; ms: number; error?: string };

async function ping(name: string, host: string | null, run: () => Promise<unknown>): Promise<PingResult> {
  const t0 = Date.now();
  try {
    await Promise.race([run(), new Promise((_, no) => setTimeout(() => no(new Error("timed out after 20 s")), 20_000))]);
    return { name, host, ok: true, ms: Date.now() - t0 };
  } catch (e) {
    // the driver message can carry the address — keep only its first line, never the URL
    const error = (e instanceof Error ? e.message : String(e)).split("\n")[0]!.replace(/postgres(ql)?:\/\/\S+/g, "<address>");
    return { name, host, ok: false, ms: Date.now() - t0, error };
  }
}

export async function pingAllDatabases(): Promise<{ ok: boolean; pinged: number; failed: number; results: PingResult[] }> {
  const control = await getControlDb();
  const results: PingResult[] = [await ping("control", null, () => control.execute(sql`select 1`))];
  const seen = new Set<string>();

  const targets: Array<{ name: string; host: string | null; sealed: string }> = [];
  const tenants = await control.select({ businessId: s.tenantDatabases.businessId, urlSealed: s.tenantDatabases.urlSealed, host: s.tenantDatabases.host })
    .from(s.tenantDatabases);
  for (const t of tenants) if (t.urlSealed) targets.push({ name: `business ${t.businessId}`, host: t.host, sealed: t.urlSealed });
  const logs = await control.select({ businessId: s.logDatabases.businessId, urlSealed: s.logDatabases.urlSealed, host: s.logDatabases.host }).from(s.logDatabases);
  for (const l of logs) targets.push({ name: l.businessId === 0 ? "platform logs" : `logs of business ${l.businessId}`, host: l.host, sealed: l.urlSealed });

  for (const t of targets) {
    let url: string;
    try { url = await open(t.sealed); } catch {
      results.push({ name: t.name, host: t.host, ok: false, ms: 0, error: "can't open the saved address (DB_CRED_KEY)" });
      continue;
    }
    if (seen.has(url)) continue; // two rows on one database: one ping is enough
    seen.add(url);
    results.push(await ping(t.name, t.host, () => dbAt(url).execute(sql`select 1`)));
  }
  const failed = results.filter((r) => !r.ok).length;
  return { ok: failed === 0, pinged: results.length, failed, results };
}
