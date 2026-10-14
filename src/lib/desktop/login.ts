import "server-only";
import { cookies } from "next/headers";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { issueSessionToken, SESSION_COOKIE, SESSION_HOURS, verifySecret } from "./local-auth";

/**
 * Desktop sign-in (docs/18 §8): email or username + password, or username + PIN — checked against the local `users`
 * hashes. On success the signed session cookie is set; the reason for a refusal is never more specific than "wrong".
 */
export async function desktopSignIn(login: string, secret: string, method: "password" | "pin"): Promise<boolean> {
  const db = await getDb();
  const who = login.trim().toLowerCase();
  if (!who || !secret) return false;
  const rows = await db.select({ id: s.users.id, authUserId: s.users.authUserId, passwordHash: s.users.passwordHash, pinHash: s.users.servicePinHash })
    .from(s.users)
    .where(and(isNull(s.users.deletedAt), eq(s.users.isActive, true), eq(s.users.allowLogin, true),
      method === "pin" ? eq(sql`lower(${s.users.username})`, who) : or(eq(sql`lower(${s.users.email})`, who), eq(sql`lower(${s.users.username})`, who))))
    .limit(5);
  for (const u of rows) {
    if (await verifySecret(secret, method === "pin" ? u.pinHash : u.passwordHash)) {
      (await cookies()).set(SESSION_COOKIE, await issueSessionToken(u.authUserId), { httpOnly: true, sameSite: "lax", path: "/", maxAge: SESSION_HOURS * 3600 });
      await db.update(s.users).set({ lastLoginAt: new Date() }).where(eq(s.users.id, u.id));
      return true;
    }
  }
  await new Promise((r) => setTimeout(r, 400)); // slow down guessing
  return false;
}

export async function desktopSignOut() {
  (await cookies()).delete(SESSION_COOKIE);
}

/** A fresh install has no users yet: the first screen is /setup (create the business and its owner). */
export async function desktopNeedsSetup(): Promise<boolean> {
  const db = await getDb();
  const [u] = await db.select({ id: s.users.id }).from(s.users).limit(1);
  return !u;
}
