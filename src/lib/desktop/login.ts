import "server-only";
import { forgetRequestCache } from "@/lib/request-cache";
import { cookies, headers } from "next/headers";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { hashSecret, issueSessionToken, SESSION_COOKIE, SESSION_HOURS, verifySecret } from "./local-auth";
import { logEvent } from "@/lib/db/log";

/**
 * Desktop sign-in (docs/18 §8): email or username + password, or username + PIN — checked against the local `users`
 * hashes. On success the signed session cookie is set; the reason for a refusal is never more specific than "wrong".
 * Guessing is capped like the KDS station PIN (kitchen-actions.ts): failures are counted under an advisory lock, so a
 * parallel burst can't slip past — 5 per login name and 25 per device (IP) in 15 minutes, then locked for the window.
 * That matters once "Share on shop Wi-Fi" puts this server on the LAN.
 * On a PC with cloud sync, a website user's first password sign-in here is checked by the website (it has no hash on
 * this PC yet); the hash is then kept on this PC only (never synced), so the next sign-ins work offline. On setup D the
 * hash is kept in the business's shared database, so after one sign-in checked by the website every PC knows it.
 */
const MAX_FAILS_LOGIN = 5, MAX_FAILS_IP = 25, WINDOW_MIN = 15, LOCK_NS = 7342;
export type SignInResult = "ok" | "wrong" | "locked";

export async function desktopSignIn(login: string, secret: string, method: "password" | "pin"): Promise<SignInResult> {
  const db = await getDb();
  const who = login.trim().toLowerCase();
  if (!who || !secret) return "wrong";
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "local";
  const verdict = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_NS}, hashtext(${who}))`);
    // counted in security_attempts (docs/29 §3); older tries are cleared as we go
    await tx.execute(sql`delete from security_attempts where business_id = 0 and entity = 'desktop_login' and entity_id = 0 and created_at < now() - interval '1 day'`);
    const [f] = await tx.execute<{ mine: number; ipn: number }>(sql`select
      count(*) filter (where subject = ${who})::int as mine, count(*) filter (where ip = ${ip})::int as ipn
      from security_attempts where business_id = 0 and entity = 'desktop_login' and entity_id = 0 and created_at > now() - make_interval(mins => ${WINDOW_MIN})`);
    if (Number(f?.mine ?? 0) >= MAX_FAILS_LOGIN || Number(f?.ipn ?? 0) >= MAX_FAILS_IP) return { r: "locked" as const };
    const rows = await tx.select({ id: s.users.id, authUserId: s.users.authUserId, passwordHash: s.users.passwordHash, pinHash: s.users.servicePinHash })
      .from(s.users)
      .where(and(isNull(s.users.deletedAt), eq(s.users.isActive, true), eq(s.users.allowLogin, true), isNotNull(s.users.authUserId),
        method === "pin" ? eq(sql`lower(${s.users.username})`, who) : or(eq(sql`lower(${s.users.email})`, who), eq(sql`lower(${s.users.username})`, who))))
      .limit(5);
    for (const u of rows) if (await verifySecret(secret, method === "pin" ? u.pinHash : u.passwordHash)) return { r: "ok" as const, u };
    if (method === "password") {
      const online = await checkOnWebsite(tx, who, secret, rows.filter((u) => !u.passwordHash).flatMap((u) => (u.authUserId ? [u.authUserId] : [])));
      const u = rows.find((x) => x.authUserId === online);
      if (u) { await tx.update(s.users).set({ passwordHash: await hashSecret(secret) }).where(eq(s.users.id, u.id)); return { r: "ok" as const, u }; }
    }
    await tx.insert(s.securityAttempts).values({ businessId: 0, entity: "desktop_login", entityId: 0, subject: who, ip });
    await logEvent(tx, { businessId: 0, userId: null, entity: "desktop_login", entityId: 0, action: "failed", changes: { login: who, ip, method } });
    return { r: "wrong" as const };
  });
  if (verdict.r !== "ok") return verdict.r;
  (await cookies()).set(SESSION_COOKIE, await issueSessionToken(verdict.u.authUserId!), { httpOnly: true, sameSite: "lax", path: "/", maxAge: SESSION_HOURS * 3600 });
  forgetRequestCache(); // the rest of this call sees the new sign-in
  await db.update(s.users).set({ lastLoginAt: new Date() }).where(eq(s.users.id, verdict.u.id));
  return "ok";
}
export const LOCK_MINUTES = WINDOW_MIN;

export async function desktopSignOut() {
  (await cookies()).delete(SESSION_COOKIE);
}

/** A fresh install has no users yet: the first screen is /setup (create the business and its owner). */
export async function desktopNeedsSetup(): Promise<boolean> {
  const db = await getDb();
  const [u] = await db.select({ id: s.users.id }).from(s.users).limit(1);
  return !u;
}

/**
 * The website's answer for a login this PC has no password for (only for an email, only once the business was
 * downloaded from the website, only users with no hash here). Null when offline, wrong, or not one of `candidates`.
 */
async function checkOnWebsite(db: Pick<Awaited<ReturnType<typeof getDb>>, "execute">, email: string, password: string, candidates: string[]): Promise<string | null> {
  const site = process.env.DESKTOP_APP_URL;
  // the website answers only a registered PC: the shell hands this server the device token (never stored here)
  const token = (await import("@/lib/sync/client")).currentDeviceToken();
  if (!site || !token || !candidates.length || !email.includes("@")) return null;
  // setup D: the database is the business's own, shared with the website — its users are the website's users.
  // Otherwise only once this PC has downloaded the business from the website.
  // read on the caller's transaction: a second connection would wait for ever on a one-session database (docs/24 §3.3b)
  if (process.env.DESKTOP_SETUP !== "direct") {
    const [synced] = await db.execute<{ v: string }>(sql`select value as v from sync_meta where key = 'sync.state'`);
    if (!synced || !(JSON.parse(synced.v) as { pull?: unknown }).pull) return null;
  }
  try {
    const r = await fetch(new URL("/api/sync/login", site), { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(10_000) });
    const j = (await r.json()) as { ok: boolean; authUserId?: string };
    return j.ok && j.authUserId && candidates.includes(j.authUserId) ? j.authUserId : null;
  } catch { return null; }
}
