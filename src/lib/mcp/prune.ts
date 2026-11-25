import "server-only";
import { sql } from "drizzle-orm";
import { getControlDb } from "@/lib/db/client";

/**
 * docs/26 slice 5 — the daily `ai_prune` job (control database; enqueued by /api/cron). Keeps the AI tables small:
 * - tool-call rows older than AUDIT_DAYS (the activity panel shows the last 100; the 30-day figures need 30 days);
 * - sign-in codes that expired more than a day ago (they live 10 minutes and are used once);
 * - AI apps that registered more than a week ago and never finished a sign-in — no connection and no code. A blocked
 *   app is kept, so the block and its reason stay on record.
 * Deletes in chunks so one run never holds a long lock.
 */
export const AUDIT_DAYS = 90;
const CHUNK = 20_000;

export async function pruneAi(now = new Date()): Promise<{ calls: number; codes: number; clients: number }> {
  const db = await getControlDb();
  const cutoff = new Date(now.getTime() - AUDIT_DAYS * 86_400_000);
  let calls = 0;
  for (let i = 0; i < 50; i++) {
    const r = await db.execute(sql`delete from ai_tool_calls where id in (select id from ai_tool_calls where created_at < ${cutoff.toISOString()} limit ${CHUNK})`);
    const n = Number((r as { count?: number }).count ?? 0);
    calls += n;
    if (n < CHUNK) break;
  }
  // claims of changes (tools.ts claimWrite): they matter for ten minutes
  await db.execute(sql`delete from ai_write_claims where created_at < ${new Date(now.getTime() - 86_400_000).toISOString()}`).catch(() => {});
  const codes = await db.execute(sql`delete from oauth_codes where expires_at < ${new Date(now.getTime() - 86_400_000).toISOString()}`);
  const clients = await db.execute(sql`
    delete from oauth_clients c where c.created_at < ${new Date(now.getTime() - 7 * 86_400_000).toISOString()} and c.blocked_at is null
      and not exists (select 1 from ai_connections a where a.client_id = c.client_id)
      and not exists (select 1 from oauth_codes o where o.client_id = c.client_id)`);
  return { calls, codes: Number((codes as { count?: number }).count ?? 0), clients: Number((clients as { count?: number }).count ?? 0) };
}
