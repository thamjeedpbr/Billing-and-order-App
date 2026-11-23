import "server-only";
import { sql } from "drizzle-orm";
import { getControlDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { logPlatform } from "@/lib/db/log";

/**
 * Shared bits of the licence endpoints (/api/licence/*), called by the desktop app — never by a browser page:
 * JSON in and out, AppError messages passed through, anything else a generic error, and a cap on failed activations
 * per address (20 in 15 minutes) so keys and passwords can't be guessed through it.
 */
const MAX_FAILS = 20, WINDOW_MIN = 15;
/**
 * The caller's address for the failure cap, only from a header the platform in front of us sets — never a client's own
 * x-forwarded-for (any caller could send a fresh one per request and get a fresh allowance):
 * - our nginx (VPS, docs/21; TRUST_PROXY=1 in billing@.service): X-Real-IP = the connecting address;
 * - Cloudflare: cf-connecting-ip;  Vercel: x-forwarded-for, which Vercel overwrites;
 * - otherwise X-Real-IP if a proxy set it, else every caller shares one allowance.
 */
export const clientIp = (req: Request) => {
  const h = (n: string) => req.headers.get(n)?.split(",")[0]?.trim() || null;
  if (process.env.TRUST_PROXY === "1") return h("x-real-ip") ?? "unknown";
  return h("cf-connecting-ip") ?? (process.env.VERCEL ? h("x-forwarded-for") : null) ?? h("x-real-ip") ?? "unknown";
};

export async function tooManyFailures(ip: string): Promise<boolean> {
  const db = await getControlDb();
  const [r] = await db.execute<{ n: number }>(sql`select count(*)::int as n from security_attempts where business_id = 0 and entity = 'licence_activation' and entity_id = 0
    and ip = ${ip} and created_at > now() - make_interval(mins => ${WINDOW_MIN})`);
  return Number(r?.n ?? 0) >= MAX_FAILS;
}
export async function recordFailure(ip: string, method: string) {
  const db = await getControlDb();
  // counted in security_attempts (docs/29 §3); older tries are cleared as we go
  await db.execute(sql`delete from security_attempts where business_id = 0 and entity = 'licence_activation' and entity_id = 0 and created_at < now() - interval '1 day'`);
  await db.insert(s.securityAttempts).values({ businessId: 0, entity: "licence_activation", entityId: 0, ip });
  await logPlatform(db, { businessId: 0, userId: null, entity: "licence_activation", entityId: 0, action: "failed", changes: { ip, method } });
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
