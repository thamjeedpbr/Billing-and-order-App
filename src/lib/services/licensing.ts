import "server-only";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { getControlDb, getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { withBusiness } from "@/lib/db/tenant";
import { AppError } from "@/lib/errors";
import { signLicence, type LicencePayload, type LicenceStatus } from "@/lib/licence/licence";
import { subscriptionState } from "@/lib/platform/subscription";

/**
 * Desktop activation and licences (docs/19 §4–6). A PC activates once — the business's admin signs in, or types an
 * activation key — and gets a device token plus a signed licence; it renews the licence with the token whenever online.
 * Everything here is in the control database. Errors are AppError with the message the app shows.
 */
const DAY = 86400_000;
const DESKTOP_SETUPS = ["offline_hub", "hub_sync", "per_pc"];

const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))).map((b) => b.toString(16).padStart(2, "0")).join("");
const randomToken = () => { const b = crypto.getRandomValues(new Uint8Array(32)); return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
/** BOAPP-XXXX-XXXX-XXXX — letters and digits without look-alikes (0/O, 1/I/L). */
export function newActivationKey(): string {
  const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const pick = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (n) => A[n % A.length]).join("");
  return `BOAPP-${pick()}-${pick()}-${pick()}`;
}
const normaliseKey = (k: string) => k.trim().toUpperCase().replace(/\s+/g, "");

/** The business's plan and subscription, and whether a desktop PC may run on it now. */
async function standing(businessId: number) {
  const db = await getControlDb();
  const [b] = await db.select({ id: s.businesses.id, name: s.businesses.name, isActive: s.businesses.isActive }).from(s.businesses).where(eq(s.businesses.id, businessId));
  if (!b || !b.isActive) throw new AppError("This business isn't active");
  const [row] = await db.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId));
  if (!row) throw new AppError("No plan is set for this business yet — ask us to set one up for the desktop app");
  if (!row.plan.setups.some((x) => DESKTOP_SETUPS.includes(x))) throw new AppError(`The ${row.plan.name} plan doesn't include the desktop app`);
  const st = subscriptionState({ status: row.sub.status, periodEnd: row.sub.periodEnd }, { name: row.plan.name, graceDays: row.plan.graceDays, features: row.plan.features });
  return { business: b, sub: row.sub, plan: row.plan, st };
}

/** Sign a licence for a device from its business's current standing (and record it). */
async function issue(device: typeof s.devices.$inferSelect, forced?: LicenceStatus): Promise<string> {
  const key = process.env.LICENCE_PRIVATE_KEY;
  if (!key) throw new AppError("Licensing isn't set up on the server yet (LICENCE_PRIVATE_KEY)");
  const { business, sub, plan, st } = await standing(device.businessId);
  const now = Date.now();
  const status: LicenceStatus = forced ?? (st.state === "suspended" || st.state === "cancelled" ? "suspended" : st.readOnly ? "expired" : "active");
  // renew within the plan's check-in days, never past the paid period; then the plan's grace days
  const periodEnd = sub.periodEnd ? sub.periodEnd.getTime() : Infinity;
  const renewBy = status === "active" ? Math.min(now + plan.checkinDays * DAY, Math.max(periodEnd, now)) : now;
  const graceUntil = status === "active" ? renewBy + plan.graceDays * DAY : now;
  const db = await getControlDb();
  const [lic] = await db.insert(s.licences).values({ deviceId: device.id, payload: {}, renewBy: new Date(renewBy), graceUntil: new Date(graceUntil) }).returning({ id: s.licences.id });
  const payload: LicencePayload = {
    v: 1, lid: lic!.id, bid: business.id, business: business.name, did: device.id, machine: device.machineHash, node: device.nodeCode,
    plan: plan.name, setups: plan.setups, features: plan.features, status,
    issuedAt: new Date(now).toISOString(), renewBy: new Date(renewBy).toISOString(), graceUntil: new Date(graceUntil).toISOString(),
    updatesUntil: sub.updatesUntil?.toISOString() ?? null,
  };
  await db.update(s.licences).set({ payload }).where(eq(s.licences.id, lic!.id));
  return signLicence(payload, key);
}

export type ActivateInput = { machineHash: string; name: string | null; platform: string | null; appVersion: string | null };

/** Register (or re-register) this PC for the business and hand out its token and first licence. */
async function activate(businessId: number, via: "login" | "key", pc: ActivateInput, keyId?: number) {
  if (!/^[0-9a-f]{64}$/.test(pc.machineHash)) throw new AppError("Unrecognised computer id");
  const { sub, plan, st } = await standing(businessId);
  if (st.readOnly) throw new AppError(st.state === "expired" ? "The plan has ended — renew it to activate a PC" : `The account is ${st.state}`);
  const db = await getControlDb();
  const token = randomToken();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(7343, ${businessId})`); // two PCs at once can't both take the last slot
    if (keyId) {
      // a key's use is spent only by an activation that goes through
      const [k] = await tx.select().from(s.activationKeys).where(eq(s.activationKeys.id, keyId)).for("update");
      if (!k || k.revokedAt || (k.expiresAt && k.expiresAt < new Date()) || k.uses >= k.usesAllowed) throw new AppError("That activation key isn't valid (wrong, used up, expired or withdrawn)");
      await tx.update(s.activationKeys).set({ uses: k.uses + 1, updatedAt: new Date() }).where(eq(s.activationKeys.id, k.id));
    }
    const live = await tx.select().from(s.devices).where(and(eq(s.devices.businessId, businessId), isNull(s.devices.revokedAt)));
    let device = live.find((d) => d.machineHash === pc.machineHash);
    if (device) {
      // the same PC again (reinstall): same slot and bill series, new token
      [device] = await tx.update(s.devices).set({ tokenHash: await sha256(token), name: pc.name, platform: pc.platform, appVersion: pc.appVersion, lastSeenAt: new Date(), updatedAt: new Date() }).where(eq(s.devices.id, device.id)).returning();
    } else {
      const allowed = Math.min(sub.devicesAllowed, plan.maxDevices ?? Infinity);
      if (live.length >= allowed) throw new AppError(`All ${allowed} PC${allowed === 1 ? "" : "s"} on this plan are in use — remove one in Settings › Devices, or ask us for more`);
      // bill series of the new PC: next free S-number (a replaced PC never reuses one — docs/18 §3)
      const [{ n }] = await tx.execute<{ n: number }>(sql`select coalesce(max(substring(node_code from 2)::int), 0) + 1 as n from devices where business_id = ${businessId} and node_code ~ '^S[0-9]+$'`) as unknown as [{ n: number }];
      [device] = await tx.insert(s.devices).values({ businessId, machineHash: pc.machineHash, name: pc.name, platform: pc.platform, appVersion: pc.appVersion, tokenHash: await sha256(token), nodeCode: `S${n}`, activatedVia: via, lastSeenAt: new Date() }).returning();
    }
    await tx.insert(s.auditLogs).values({ businessId, userId: null, entity: "device", entityId: device!.id, action: "activated", changes: { via, name: pc.name, node: device!.nodeCode } });
    return device!;
  }).then(async (device) => ({ token, licence: await issue(device), nodeCode: device.nodeCode, business: (await standing(businessId)).business.name }));
}

/** Activation by the business admin's own sign-in (Supabase password check; the login must be an admin of a business). */
export async function activateWithLogin(email: string, password: string, pc: ActivateInput) {
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  if (error || !data.user) throw new AppError("Wrong email or password");
  await sb.auth.signOut().catch(() => {});
  const control = await getControlDb();
  const [dir] = await control.select({ businessId: s.loginDirectory.businessId }).from(s.loginDirectory).where(eq(s.loginDirectory.authUserId, data.user.id));
  const [tenant] = dir ? await control.select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, dir.businessId)) : [];
  let businessId = dir?.businessId ?? null;
  // an offline-only business has no cloud users table: its directory login is its owner
  if (tenant?.kind !== "offline") {
    const admin = await withBusiness(businessId, async () => {
      const db = await getDb();
      const [u] = await db.execute<{ business_id: number; admin: boolean }>(sql`select u.business_id,
          exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_system) as admin
        from users u where u.auth_user_id = ${data.user.id} and u.deleted_at is null and u.is_active limit 1`);
      return u;
    });
    if (!admin?.business_id) throw new AppError("This login doesn't belong to a business");
    if (!admin.admin) throw new AppError("Only the business's admin can activate a PC");
    businessId = Number(admin.business_id);
  }
  if (!businessId) throw new AppError("This login doesn't belong to a business");
  return activate(businessId, "login", pc);
}

/** Activation by a key from Super admin (single- or multi-use, may expire). */
export async function activateWithKey(key: string, pc: ActivateInput) {
  const db = await getControlDb();
  const [k] = await db.select().from(s.activationKeys).where(eq(s.activationKeys.keyHash, await sha256(normaliseKey(key))));
  if (!k || k.revokedAt || (k.expiresAt && k.expiresAt < new Date()) || k.uses >= k.usesAllowed) throw new AppError("That activation key isn't valid (wrong, used up, expired or withdrawn)");
  return activate(k.businessId, "key", pc, k.id);
}

/** A PC renewing with its token: a fresh licence from today's standing — or a "revoked" one if it was blocked. */
export async function renewLicence(token: string, info: { appVersion: string | null }) {
  const db = await getControlDb();
  const [d] = await db.select().from(s.devices).where(eq(s.devices.tokenHash, await sha256(token)));
  if (!d) throw new AppError("This PC isn't registered — activate it again");
  await db.update(s.devices).set({ lastSeenAt: new Date(), appVersion: info.appVersion ?? d.appVersion }).where(eq(s.devices.id, d.id));
  return { licence: await issue(d, d.revokedAt ? "revoked" : undefined) };
}

// ---------- management (Super admin / Settings › Devices) ----------

export async function devicesOf(businessId: number) {
  const db = await getControlDb();
  return db.select({ id: s.devices.id, name: s.devices.name, nodeCode: s.devices.nodeCode, platform: s.devices.platform, appVersion: s.devices.appVersion, activatedVia: s.devices.activatedVia, lastSeenAt: s.devices.lastSeenAt, revokedAt: s.devices.revokedAt, createdAt: s.devices.createdAt })
    .from(s.devices).where(eq(s.devices.businessId, businessId)).orderBy(desc(s.devices.createdAt));
}

/** Block (lost / stolen / not paying) or free the slot (replaced): the PC turns read-only at its next renewal. */
export async function revokeDevice(businessId: number, deviceId: number, by: number | null) {
  const db = await getControlDb();
  const [d] = await db.update(s.devices).set({ revokedAt: new Date(), updatedAt: new Date() }).where(and(eq(s.devices.id, deviceId), eq(s.devices.businessId, businessId), isNull(s.devices.revokedAt))).returning({ id: s.devices.id });
  if (!d) throw new AppError("PC not found");
  await db.insert(s.auditLogs).values({ businessId, userId: by, entity: "device", entityId: deviceId, action: "revoked" });
}

export async function createActivationKey(businessId: number, opts: { usesAllowed: number; expiresAt: Date | null; note: string | null }, by: number | null) {
  const db = await getControlDb();
  const key = newActivationKey();
  const [k] = await db.insert(s.activationKeys).values({ businessId, keyHash: await sha256(normaliseKey(key)), hint: key.slice(-4), usesAllowed: opts.usesAllowed, expiresAt: opts.expiresAt, note: opts.note, createdBy: by }).returning({ id: s.activationKeys.id });
  await db.insert(s.auditLogs).values({ businessId, userId: by, entity: "activation_key", entityId: k!.id, action: "created", changes: { usesAllowed: opts.usesAllowed, expiresAt: opts.expiresAt } });
  return key; // shown once
}

export async function keysOf(businessId: number) {
  const db = await getControlDb();
  return db.select().from(s.activationKeys).where(eq(s.activationKeys.businessId, businessId)).orderBy(desc(s.activationKeys.createdAt));
}

export async function revokeKey(businessId: number, keyId: number, by: number) {
  const db = await getControlDb();
  await db.update(s.activationKeys).set({ revokedAt: new Date(), updatedAt: new Date() }).where(and(eq(s.activationKeys.id, keyId), eq(s.activationKeys.businessId, businessId)));
  await db.insert(s.auditLogs).values({ businessId, userId: by, entity: "activation_key", entityId: keyId, action: "revoked" });
}

/**
 * The registered PC behind a device token, for cloud sync (services/sync.ts): blocked PCs get nothing; `canWrite` is
 * false when the licence would be read-only (plan ended / suspended) — such a PC may still download, not upload.
 */
export async function deviceForSync(token: string) {
  const db = await getControlDb();
  const [d] = await db.select().from(s.devices).where(eq(s.devices.tokenHash, await sha256(token)));
  if (!d) throw new AppError("This PC isn't registered — activate it again");
  if (d.revokedAt) throw new AppError("This PC was blocked from the business — it can't sync");
  if (!d.nodeCode) throw new AppError("This PC has no bill series yet — activate it again");
  const { plan, st } = await standing(d.businessId);
  if (!plan.setups.some((x) => x === "hub_sync" || x === "per_pc")) throw new AppError(`The ${plan.name} plan doesn't include cloud sync`);
  await db.update(s.devices).set({ lastSeenAt: new Date() }).where(eq(s.devices.id, d.id));
  return { device: d, canWrite: !st.readOnly && st.state !== "suspended" && st.state !== "cancelled" };
}

/**
 * A PC with cloud sync checks a password it doesn't know yet (docs/18 §8): the first sign-in of a website user on that
 * PC. Returns the login's auth id; the PC signs in only a user of its own business with that id, then keeps a hash of
 * the password for signing in offline.
 */
export async function checkLoginForPc(email: string, password: string): Promise<{ authUserId: string }> {
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  if (error || !data.user) throw new AppError("Wrong email or password");
  await sb.auth.signOut().catch(() => {});
  return { authUserId: data.user.id };
}
