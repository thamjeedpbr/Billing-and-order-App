import "server-only";
import { sql } from "drizzle-orm";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";

/**
 * Shared bits of the licence endpoints (/api/licence/*), called by the desktop app — never by a browser page:
 * JSON in and out, AppError messages passed through, anything else a generic error, and a cap on failed activations
 * per address (20 in 15 minutes) so keys and passwords can't be guessed through it.
 */
const MAX_FAILS = 20, WINDOW_MIN = 15;
export const clientIp = (req: Request) => req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";

export async function tooManyFailures(ip: string): Promise<boolean> {
  const db = await getControlDb();
  const [r] = await db.execute<{ n: number }>(sql`select count(*)::int as n from audit_logs where business_id = 0 and entity = 'licence_activation' and action = 'failed'
    and changes->>'ip' = ${ip} and created_at > now() - make_interval(mins => ${WINDOW_MIN})`);
  return Number(r?.n ?? 0) >= MAX_FAILS;
}
export async function recordFailure(ip: string, method: string) {
  const db = await getControlDb();
  await db.insert(s.auditLogs).values({ businessId: 0, userId: null, entity: "licence_activation", entityId: 0, action: "failed", changes: { ip, method } });
}

export async function json<T>(fn: () => Promise<T>, onFail?: () => Promise<void>): Promise<Response> {
  try { return Response.json({ ok: true, ...(await fn()) }); }
  catch (e) {
    if (onFail) await onFail().catch(() => {});
    if (e instanceof AppError) return Response.json({ ok: false, error: e.message }, { status: 400 });
    console.error(e);
    return Response.json({ ok: false, error: "Something went wrong on the server. Try again." }, { status: 500 });
  }
}
