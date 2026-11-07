import "server-only";
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { sign, verify } from "@/lib/auth/signing";

/**
 * Desktop app logins (docs/18 §8): no Supabase — a user's password and offline PIN are scrypt hashes on `users`
 * (`password_hash`, `service_pin_hash`), and a signed cookie carries the session. Node only (the desktop server).
 */
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;
const N = 16384, R = 8, P = 1, LEN = 32;
// base64 of raw bytes without Buffer#toString's overloads (they type differently across @types/node versions)
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(secret, salt, LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${b64(salt)}$${b64(key)}`;
}

export async function verifySecret(secret: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  const [kind, n, r, p, salt, key] = stored.split("$");
  const cost = [n, r, p].map((x) => (x && /^\d{1,9}$/.test(x) ? Number(x) : 0));
  // a damaged hash (a missing or non-numeric cost, N not a power of two, an empty key) is simply a wrong password —
  // never a thrown scrypt error
  if (kind !== "scrypt" || !salt || !key || cost.some((x) => x <= 0) || (cost[0]! & (cost[0]! - 1)) !== 0) return false;
  const want = Buffer.from(key, "base64");
  if (!want.length) return false;
  let got: Buffer;
  try { got = await scrypt(secret, Buffer.from(salt, "base64"), want.length, { N: cost[0]!, r: cost[1]!, p: cost[2]! }); } catch { return false; }
  return got.length === want.length && timingSafeEqual(got, want);
}

export const SESSION_COOKIE = "bo_session";
/** A signed-in counter stays signed in for 12 hours (a shift), then signs in again. */
export const SESSION_HOURS = 12;

/** `<authUserId>.<expiresAtMs>.<hmac>` — the HMAC (APP_SECRET, per install) makes it unforgeable. */
export async function issueSessionToken(authUserId: string, now = Date.now()): Promise<string> {
  const exp = now + SESSION_HOURS * 3600_000;
  return `${authUserId}.${exp}.${await sign("desktop-session", `${authUserId}.${exp}`)}`;
}

export async function readSessionToken(token: string | null | undefined, now = Date.now()): Promise<string | null> {
  if (!token) return null;
  const [id, exp, mac] = token.split(".");
  if (!id || !exp || !mac || Number(exp) < now) return null;
  return (await verify("desktop-session", `${id}.${exp}`, mac)) ? id : null;
}
