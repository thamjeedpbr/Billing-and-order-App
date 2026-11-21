import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { getControlDb, schema as s } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { newToken, sha256Hex } from "@/lib/mcp/tokens";
import { KEY_PREFIX, MAX_ORIGINS, normaliseOrigin } from "@/lib/store/rules";

/**
 * docs/27 §5a — Store API keys, one per shop front (website / Android / iOS). They live in the control database
 * (looked up by hash before a business database is chosen); the key itself is shown once and never stored.
 * A key is public by design — it ships inside the shop front — so it only reads the catalogue (E2); anything personal
 * needs the customer's own sign-in (E3).
 */

export type StoreKeyRow = {
  id: number; name: string; channel: "website" | "android" | "ios" | "other"; mode: "test" | "live"; keyPrefix: string; allowedOrigins: string[];
  createdAt: Date; lastUsedAt: Date | null; callsCount: number; revokedAt: Date | null;
};

export async function listStoreKeys(session: Session): Promise<StoreKeyRow[]> {
  const db = await getControlDb();
  const k = s.storeApiKeys;
  return db.select({ id: k.id, name: k.name, channel: k.channel, mode: k.mode, keyPrefix: k.keyPrefix, allowedOrigins: k.allowedOrigins, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, callsCount: k.callsCount, revokedAt: k.revokedAt })
    .from(k).where(eq(k.businessId, session.business!.id)).orderBy(desc(k.revokedAt), desc(k.id)) as Promise<StoreKeyRow[]>;
}

/** Checked, de-duplicated origins, or the first problem (with its line) for the form. */
export function checkOrigins(lines: string[], mode: "test" | "live"): string[] {
  const out: string[] = [];
  for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
    const r = normaliseOrigin(line, mode);
    if (!r.ok) throw new AppError(r.error, "allowedOrigins");
    if (!out.includes(r.origin)) out.push(r.origin);
  }
  if (out.length > MAX_ORIGINS) throw new AppError(`At most ${MAX_ORIGINS} addresses per key — make another key for the rest`, "allowedOrigins");
  return out;
}

export async function createStoreKey(session: Session, input: { name: string; channel: StoreKeyRow["channel"]; mode: "test" | "live"; allowedOrigins: string[] }) {
  if (session.impersonatedBy) throw new AppError("Sign in as yourself to make a key — not while using Log in as.");
  const origins = checkOrigins(input.allowedOrigins, input.mode);
  const key = newToken(KEY_PREFIX[input.mode]);
  const db = await getControlDb();
  const [row] = await db.insert(s.storeApiKeys).values({
    businessId: session.business!.id, name: input.name, channel: input.channel, mode: input.mode,
    keyPrefix: `${key.slice(0, KEY_PREFIX[input.mode].length + 4)}…`, keyHash: await sha256Hex(key), allowedOrigins: origins, createdBy: session.user.id,
  }).returning({ id: s.storeApiKeys.id });
  return { id: row!.id, key };
}

async function ownKey(session: Session, id: number) {
  const db = await getControlDb();
  const [k] = await db.select().from(s.storeApiKeys).where(and(eq(s.storeApiKeys.id, id), eq(s.storeApiKeys.businessId, session.business!.id)));
  if (!k) throw new AppError("That key isn't in this business");
  return k;
}

/** Rename a key or change its allowed web addresses — takes effect on the next call (keys are read per request). */
export async function updateStoreKey(session: Session, input: { id: number; name: string; allowedOrigins: string[] }) {
  const k = await ownKey(session, input.id);
  if (k.revokedAt) throw new AppError("This key was revoked — make a new one");
  const origins = checkOrigins(input.allowedOrigins, k.mode);
  const db = await getControlDb();
  await db.update(s.storeApiKeys).set({ name: input.name, allowedOrigins: origins, updatedAt: new Date() }).where(eq(s.storeApiKeys.id, k.id));
  return { id: k.id, allowedOrigins: origins };
}

export async function revokeStoreKey(session: Session, id: number) {
  const k = await ownKey(session, id);
  if (k.revokedAt) return { id: k.id };
  const db = await getControlDb();
  await db.update(s.storeApiKeys).set({ revokedAt: new Date(), revokedBy: session.user.id, updatedAt: new Date() })
    .where(and(eq(s.storeApiKeys.id, k.id), isNull(s.storeApiKeys.revokedAt)));
  return { id: k.id };
}

/** The last refused / failed calls of a key (newest first), for "what went wrong" on the keys screen. */
export async function storeKeyErrors(session: Session, id: number, limit = 50) {
  const k = await ownKey(session, id);
  const db = await getControlDb();
  const e = s.storeApiErrors;
  const rows = await db.select({ id: e.id, method: e.method, path: e.path, status: e.status, code: e.code, origin: e.origin, createdAt: e.createdAt })
    .from(e).where(eq(e.keyId, k.id)).orderBy(desc(e.id)).limit(limit);
  return { key: { id: k.id, name: k.name }, rows };
}
