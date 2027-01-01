import "server-only";
import { gdriveClientForPcs } from "@/lib/platform-settings";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { getControlDb, getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { withBusiness } from "@/lib/db/tenant";
import { AppError } from "@/lib/errors";
import { signLicence, type LicencePayload, type LicenceStatus } from "@/lib/licence/licence";
import { subscriptionState } from "@/lib/platform/subscription";
import { logPlatform } from "@/lib/db/log";
import { allowedSetups } from "@/lib/platform/constants";
import { sendState, syncingPcs } from "@/lib/platform/running-setup";
import { companyDetailsOf } from "@/lib/platform/company-details";
import { countryById, DEFAULT_COUNTRY } from "@/lib/countries";
import { offlineMoveOf, refuseWhileMoving } from "./offline-move-state";

/**
 * Desktop activation and licences (docs/19 §4–6). A PC activates once — the business's admin signs in, or types an
 * activation key — and gets a device token plus a signed licence; it renews the licence with the token whenever online.
 * Everything here is in the control database. Errors are AppError with the message the app shows.
 */
const DAY = 86400_000;
const DESKTOP_SETUPS = ["offline_hub", "hub_sync", "per_pc", "direct"];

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
  const [b] = await db.select({ id: s.businesses.id, name: s.businesses.name, isActive: s.businesses.isActive, countryId: s.businesses.countryId, taxNumber1: s.businesses.taxNumber1, shopType: s.businesses.shopType, settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, businessId));
  if (!b || !b.isActive) throw new AppError("This business isn't active");
  const [row] = await db.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId));
  if (!row) throw new AppError("No plan is set for this business yet — ask us to set one up for the desktop app");
  // the plan's setups with this company's own changes (Super admin › business › Plan › Setup)
  const setups = allowedSetups(row.plan.setups, row.sub.moduleOverrides);
  if (!setups.some((x) => DESKTOP_SETUPS.includes(x))) throw new AppError(`The ${row.plan.name} plan doesn't include the desktop app for this business`);
  const st = subscriptionState({ status: row.sub.status, periodEnd: row.sub.periodEnd, moduleOverrides: row.sub.moduleOverrides }, { name: row.plan.name, graceDays: row.plan.graceDays, features: row.plan.features });
  return { business: b, sub: row.sub, plan: row.plan, setups, st };
}

/** A setup D PC that was asked to keep the data (docs/40 §5): it syncs, so it never works on the cloud database as well. */
const worksAsHub = (device: typeof s.devices.$inferSelect, setups: string[]) => device.workAs === "hub" && setups.some((x) => x === "hub_sync" || x === "per_pc" || x === "offline_hub");

type Draft = { body: Omit<LicencePayload, "lid" | "issuedAt" | "renewBy" | "graceUntil">; renewBy: number; graceUntil: number; days: number };

/** What a licence for this device would say today (without its id and dates of issue). */
async function draft(device: typeof s.devices.$inferSelect, forced?: LicenceStatus): Promise<Draft> {
  const { business, sub, plan, setups, st } = await standing(device.businessId);
  const now = Date.now(), hub = worksAsHub(device, setups);
  const status: LicenceStatus = forced ?? (st.state === "suspended" || st.state === "cancelled" ? "suspended" : st.readOnly ? "expired" : "active");
  // renew within the plan's check-in days (offline: its offline period), never past the paid period; then grace days
  const periodEnd = sub.periodEnd ? sub.periodEnd.getTime() : Infinity;
  // a PC that can't go online (activated by code, or an offline-only business) gets the plan's offline period
  const db0 = await getControlDb();
  const [tenant] = await db0.select({ kind: s.tenantDatabases.kind }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, device.businessId));
  const days = device.activatedVia === "offline" || tenant?.kind === "offline" ? plan.offlineLicenceDays : plan.checkinDays;
  const renewBy = status === "active" ? Math.min(now + days * DAY, Math.max(periodEnd, now)) : now;
  const graceUntil = status === "active" ? renewBy + plan.graceDays * DAY : now;
  return {
    body: {
      v: 1, bid: business.id, business: business.name, did: device.id, machine: device.machineHash, node: device.nodeCode,
      plan: plan.name, setups: hub ? setups.filter((x) => x !== "direct") : setups, ...(hub ? { workAs: "hub" as const } : {}), features: st.features, status, cloud: tenant?.kind !== "offline",
      updatesUntil: sub.updatesUntil?.toISOString() ?? null, paidUntil: sub.periodEnd?.toISOString() ?? null,
      // an offline company's registered details (docs/39 §12.6): the PC builds and keeps its business from them
      ...(tenant?.kind === "offline" ? { company: companyDetailsOf(business, (countryById(business.countryId) ?? DEFAULT_COUNTRY).code) } : {}),
    },
    renewBy, graceUntil, days,
  };
}

/** Sign a licence from a draft (and record it). */
async function sign(d: Draft): Promise<string> {
  const key = process.env.LICENCE_PRIVATE_KEY;
  if (!key) throw new AppError("Licensing isn't set up on the server yet (LICENCE_PRIVATE_KEY)");
  const db = await getControlDb();
  const [lic] = await db.insert(s.licences).values({ deviceId: d.body.did, payload: {}, renewBy: new Date(d.renewBy), graceUntil: new Date(d.graceUntil) }).returning({ id: s.licences.id });
  const payload: LicencePayload = { ...d.body, lid: lic!.id, issuedAt: new Date().toISOString(), renewBy: new Date(d.renewBy).toISOString(), graceUntil: new Date(d.graceUntil).toISOString() };
  await db.update(s.licences).set({ payload }).where(eq(s.licences.id, lic!.id));
  return signLicence(payload, key);
}

/** Sign a licence for a device from its business's current standing (and record it). */
async function issue(device: typeof s.devices.$inferSelect, forced?: LicenceStatus): Promise<string> {
  if (!process.env.LICENCE_PRIVATE_KEY) throw new AppError("Licensing isn't set up on the server yet (LICENCE_PRIVATE_KEY)");
  return sign(await draft(device, forced));
}

/**
 * The fields that matter to the PC, compared in a fixed form (dates of issue and renewal left out). The licence held is
 * read back from jsonb, which reorders object keys: objects are compared with sorted keys, lists of plain values sorted,
 * and a missing value is the same as null (also inside objects).
 */
const canon = (v: unknown): unknown => {
  if (v == null) return null;
  if (Array.isArray(v)) { const a = v.map(canon); return a.every((x) => typeof x !== "object" || x === null) ? [...a].sort() : a; }
  if (typeof v === "object") { const o = v as Record<string, unknown>; return Object.keys(o).filter((k) => o[k] != null).sort().map((k) => [k, canon(o[k])]); }
  return v;
};
const sameTerms = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const k = ["bid", "business", "node", "plan", "setups", "cloud", "features", "status", "updatesUntil", "paidUntil", "company", "workAs"];
  const pick = (o: Record<string, unknown>) => JSON.stringify(k.map((x) => canon(o[x])));
  return pick(a) === pick(b);
};

/**
 * Setup D (docs/24 §2.2): the database login a PC of this business works on, when its plan has setup D and the super
 * admin has set the PCs' login. Handed only to an activated (or renewing, not blocked) PC, over HTTPS or in its
 * activation code; the PC keeps it encrypted with the OS keychain. A D-only plan with no login set can't activate yet.
 */
async function directDatabase(businessId: number, setups: string[]): Promise<string | null> {
  if (!setups.includes("direct")) return null;
  const url = await (await import("./tenants")).deviceAddressOf(businessId);
  if (!url && !setups.some((x) => x !== "direct" && DESKTOP_SETUPS.includes(x))) throw new AppError("This business's database isn't set up for its PCs yet (Setup D) — ask us to finish it");
  return url;
}

export type ActivateInput = { machineHash: string; name: string | null; platform: string | null; appVersion: string | null };

/** Register (or re-register) this PC for the business and hand out its token and first licence. */
async function activate(businessId: number, via: "login" | "key" | "offline", pc: ActivateInput, keyId?: number, by: number | null = null) {
  if (!/^[0-9a-f]{64}$/.test(pc.machineHash)) throw new AppError("Unrecognised computer id");
  // check before anything is recorded: a key's use must not be spent on an activation that can't get its licence
  if (!process.env.LICENCE_PRIVATE_KEY) throw new AppError("Licensing isn't set up on the server yet (LICENCE_PRIVATE_KEY)");
  await refuseWhileMoving(businessId);
  const { sub, plan, setups, st } = await standing(businessId);
  if (st.readOnly) throw new AppError(st.state === "expired" ? "The plan has ended — renew it to activate a PC" : `The account is ${st.state}`);
  await directDatabase(businessId, setups); // a D-only business without its PCs' login can't activate yet — before anything is recorded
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
      [device] = await tx.update(s.devices).set({ tokenHash: await sha256(token), activatedVia: via, name: pc.name, platform: pc.platform, appVersion: pc.appVersion, lastSeenAt: new Date(), updatedAt: new Date() }).where(eq(s.devices.id, device.id)).returning();
    } else {
      const allowed = Math.min(sub.devicesAllowed, plan.maxDevices ?? Infinity);
      if (live.length >= allowed) throw new AppError(`All ${allowed} PC${allowed === 1 ? "" : "s"} on this plan are in use — remove one in Settings › Devices, or ask us for more`);
      // bill series of the new PC: next free S-number (a replaced PC never reuses one — docs/18 §3)
      const [{ n }] = await tx.execute<{ n: number }>(sql`select coalesce(max(substring(node_code from 2)::int), 0) + 1 as n from devices where business_id = ${businessId} and node_code ~ '^S[0-9]+$'`) as unknown as [{ n: number }];
      [device] = await tx.insert(s.devices).values({ businessId, machineHash: pc.machineHash, name: pc.name, platform: pc.platform, appVersion: pc.appVersion, tokenHash: await sha256(token), nodeCode: `S${n}`, activatedVia: via, lastSeenAt: new Date() }).returning();
    }
    await logPlatform(tx, { businessId, userId: by, entity: "device", entityId: device!.id, action: "activated", changes: { via, name: pc.name, node: device!.nodeCode } });
    return device!;
  }).then(async (device) => {
    try {
      const st = await standing(businessId);
      return { token, licence: await issue(device), nodeCode: device.nodeCode, business: st.business.name, db: worksAsHub(device, st.setups) ? null : await directDatabase(businessId, st.setups) };
    } catch (err) {
      // the licence couldn't be signed: give the key its use back so the shop can simply try again
      if (keyId) await db.update(s.activationKeys).set({ uses: sql`greatest(${s.activationKeys.uses} - 1, 0)`, updatedAt: new Date() }).where(eq(s.activationKeys.id, keyId)).catch(() => {});
      throw err;
    }
  });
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
    }, { moving: true });
    if (!admin?.business_id) throw new AppError("This login doesn't belong to a business");
    if (!admin.admin) throw new AppError("Only the business's admin can activate a PC");
    businessId = Number(admin.business_id);
  } else if (await offlineMoveOf(dir!.businessId)) {
    // moved from the cloud (docs/40): its directory still lists every user, so it can't tell who the owner is
    throw new AppError("This business works on its shop PC. Ask us for an activation key.");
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
  const licence = await issue(d, d.revokedAt ? "revoked" : undefined);
  // setup D: the current login, so a changed password reaches every PC (never to a blocked PC)
  const { setups } = await standing(d.businessId);
  const direct = d.revokedAt || worksAsHub(d, setups) ? null : await directDatabase(d.businessId, setups).catch(() => null);
  return { licence, db: direct };
}

/**
 * The desktop app's company check (docs/39 §12, V1): at every start, every hour while online, and on Company › Sync
 * company details. The PC says which licence it holds (`lid`); a new one is signed only when anything that matters
 * changed in Super admin (plan, modules, limits, setups, status, paid period, name) or half its renewal period has gone —
 * so the hourly check costs one small request and no new licence row. Also returns the PC count for the Sync result.
 */
export async function checkLicence(token: string, info: { appVersion: string | null; lid: number | null }) {
  const db = await getControlDb();
  const [d] = await db.select().from(s.devices).where(eq(s.devices.tokenHash, await sha256(token)));
  if (!d) throw new AppError("This PC isn't registered — activate it again");
  await db.update(s.devices).set({ lastSeenAt: new Date(), appVersion: info.appVersion ?? d.appVersion }).where(eq(s.devices.id, d.id));
  const want = await draft(d, d.revokedAt ? "revoked" : undefined);
  const [held] = info.lid ? await db.select({ payload: s.licences.payload, renewBy: s.licences.renewBy }).from(s.licences).where(and(eq(s.licences.id, info.lid), eq(s.licences.deviceId, d.id))) : [];
  const fresh = !!held && sameTerms(held.payload, want.body as Record<string, unknown>)
    && (want.body.status !== "active" || held.renewBy.getTime() - Date.now() > (want.days * DAY) / 2);
  const licence = fresh ? null : await sign(want);
  const direct = d.revokedAt || want.body.workAs ? null : await directDatabase(d.businessId, want.body.setups).catch(() => null);
  // asked to become a counter (docs/40 §5): which PC to look for on its Wi-Fi
  const [hub] = d.counterOf != null && !d.counterAt && !d.revokedAt
    ? await db.select({ node: s.devices.nodeCode, name: s.devices.name }).from(s.devices).where(and(eq(s.devices.id, d.counterOf), eq(s.devices.businessId, d.businessId), isNull(s.devices.revokedAt))) : [];
  const { sub, plan } = await standing(d.businessId);
  const [c] = await db.select({ n: sql<number>`count(*)::int` }).from(s.devices).where(and(eq(s.devices.businessId, d.businessId), isNull(s.devices.revokedAt)));
  const allowed = Math.min(sub.devicesAllowed, plan.maxDevices ?? Infinity);
  // backups to Google Drive (docs/38 §14): our Google client, so a change in Super admin needs no new desktop release
  const gdrive = d.revokedAt ? undefined : await gdriveClientForPcs();
  return { licence, gdrive, db: direct, counter: hub?.node ? { node: hub.node, name: hub.name } : null, pcs: { used: c?.n ?? 0, allowed: Number.isFinite(allowed) ? allowed : null } };
}

/**
 * A PC that was asked to work on the shop PC sent everything and changes over now (docs/40 §5). From here it is no longer
 * a copy. It asks us nothing as a counter; heard from again, it counts as a PC of its own again (isCounter).
 */
export async function becameCounter(token: string) {
  const db = await getControlDb();
  const [d] = await db.select().from(s.devices).where(eq(s.devices.tokenHash, await sha256(token)));
  if (!d || d.revokedAt) throw new AppError("This PC isn't registered");
  if (d.counterOf == null || d.counterAt) throw new AppError("This PC is no longer asked to become a counter");
  if (syncingPcs([d]).length && sendState(d) !== "sent") throw new AppError("This PC has not sent everything yet");
  const now = new Date();
  await db.update(s.devices).set({ counterAt: now, lastSeenAt: now, updatedAt: now }).where(eq(s.devices.id, d.id));
  await logPlatform(db, { businessId: d.businessId, userId: null, entity: "device", entityId: d.id, action: "became_counter" });
  return { ok: true as const };
}

// ---------- management (Super admin / Settings › Devices) ----------

export async function devicesOf(businessId: number) {
  const db = await getControlDb();
  return db.select({ id: s.devices.id, name: s.devices.name, nodeCode: s.devices.nodeCode, platform: s.devices.platform, appVersion: s.devices.appVersion, activatedVia: s.devices.activatedVia, lastSeenAt: s.devices.lastSeenAt, revokedAt: s.devices.revokedAt, createdAt: s.devices.createdAt,
    syncAt: s.devices.syncAt, syncPending: s.devices.syncPending, syncReportAt: s.devices.syncReportAt, isHub: s.devices.isHub, counterAt: s.devices.counterAt })
    .from(s.devices).where(eq(s.devices.businessId, businessId)).orderBy(desc(s.devices.createdAt));
}

/** Block (lost / stolen / not paying) or free the slot (replaced): the PC turns read-only at its next renewal. */
export async function revokeDevice(businessId: number, deviceId: number, by: number | null) {
  const db = await getControlDb();
  const [d] = await db.update(s.devices).set({ revokedAt: new Date(), updatedAt: new Date() }).where(and(eq(s.devices.id, deviceId), eq(s.devices.businessId, businessId), isNull(s.devices.revokedAt))).returning({ id: s.devices.id });
  if (!d) throw new AppError("PC not found");
  await logPlatform(db, { businessId, userId: by, entity: "device", entityId: deviceId, action: "revoked" });
}

export async function createActivationKey(businessId: number, opts: { usesAllowed: number; expiresAt: Date | null; note: string | null }, by: number | null) {
  const db = await getControlDb();
  const key = newActivationKey();
  const [k] = await db.insert(s.activationKeys).values({ businessId, keyHash: await sha256(normaliseKey(key)), hint: key.slice(-4), usesAllowed: opts.usesAllowed, expiresAt: opts.expiresAt, note: opts.note, createdBy: by }).returning({ id: s.activationKeys.id });
  await logPlatform(db, { businessId, userId: by, entity: "activation_key", entityId: k!.id, action: "created", changes: { usesAllowed: opts.usesAllowed, expiresAt: opts.expiresAt } });
  return key; // shown once
}

export async function keysOf(businessId: number) {
  const db = await getControlDb();
  return db.select().from(s.activationKeys).where(eq(s.activationKeys.businessId, businessId)).orderBy(desc(s.activationKeys.createdAt));
}

export async function revokeKey(businessId: number, keyId: number, by: number) {
  const db = await getControlDb();
  await db.update(s.activationKeys).set({ revokedAt: new Date(), updatedAt: new Date() }).where(and(eq(s.activationKeys.id, keyId), eq(s.activationKeys.businessId, businessId)));
  await logPlatform(db, { businessId, userId: by, entity: "activation_key", entityId: keyId, action: "revoked" });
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
  const { plan, setups, st } = await standing(d.businessId);
  if (!setups.some((x) => x === "hub_sync" || x === "per_pc")) throw new AppError(`The ${plan.name} plan doesn't include cloud sync for this business`);
  // sync_at: this PC holds a copy of the business (docs/18 §0) — works for every app version
  await db.update(s.devices).set({ lastSeenAt: new Date(), syncAt: new Date() }).where(eq(s.devices.id, d.id));
  return { device: d, canWrite: !st.readOnly && st.state !== "suspended" && st.state !== "cancelled" };
}

/**
 * The end of a PC's sync run (docs/18 §0 "Changing setup"): whether bills are still waiting to go up, and whether it
 * shares on the shop Wi-Fi. Lets the super admin see that every PC has sent everything before cloud sync is taken away.
 */
export async function recordSyncReport(token: string, report: { pending: boolean; hub: boolean }) {
  const { device } = await deviceForSync(token);
  const db = await getControlDb();
  await db.update(s.devices).set({ syncPending: report.pending, isHub: report.hub, syncReportAt: new Date() }).where(eq(s.devices.id, device.id));
  return { ok: true, device };
}

/**
 * A PC (cloud sync, or setup D) checks a password it doesn't know yet (docs/18 §8): the first sign-in of a website user
 * on that PC. The PC proves itself with its device token, and only a login of the PC's own business is confirmed — any
 * other account answers "wrong", so this can't be used to test the platform's other passwords. Returns the login's auth
 * id; the PC then keeps a hash of the password for signing in offline.
 */
export async function checkLoginForPc(token: string, email: string, password: string): Promise<{ authUserId: string }> {
  // any registered, unblocked PC of the business — synced (B / C) or straight on its database (D), not only sync plans
  const db = await getControlDb();
  const [device] = await db.select({ businessId: s.devices.businessId }).from(s.devices).where(and(eq(s.devices.tokenHash, await sha256(token)), isNull(s.devices.revokedAt)));
  if (!device) throw new AppError("This PC isn't registered — activate it again");
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  if (error || !data.user) throw new AppError("Wrong email or password");
  await sb.auth.signOut().catch(() => {});
  const [dir] = await db.select({ businessId: s.loginDirectory.businessId }).from(s.loginDirectory).where(eq(s.loginDirectory.authUserId, data.user.id));
  if (!dir || dir.businessId !== device.businessId) throw new AppError("Wrong email or password");
  return { authUserId: data.user.id };
}

// ---------- offline activation (docs/19 §4.3): no internet on the PC, codes passed by WhatsApp / phone ----------

/**
 * The PC code the desktop app shows: BOPC-<base64url JSON {v, m: machine hash, n: one-time number, h: PC name, p, a}>.
 * Spaces and line breaks (from a chat app) are ignored.
 */
export type PcCode = { v: 1; m: string; n: string; h: string | null; p: string | null; a: string | null };
export function parsePcCode(code: string): PcCode {
  const body = code.replace(/\s+/g, "").replace(/^BOPC-/i, "");
  let c: PcCode;
  try { c = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.replace(/-/g, "+").replace(/_/g, "/")), (x) => x.charCodeAt(0)))); }
  catch { throw new AppError("That isn't a PC code — copy the whole code the app shows, starting BOPC-"); }
  if (c?.v !== 1 || !/^[0-9a-f]{64}$/.test(c.m ?? "") || !/^[0-9a-f]{8,32}$/.test(c.n ?? "")) throw new AppError("That PC code is incomplete — copy it again");
  return { v: 1, m: c.m, n: c.n, h: typeof c.h === "string" ? c.h.slice(0, 80) : null, p: typeof c.p === "string" ? c.p.slice(0, 20) : null, a: typeof c.a === "string" ? c.a.slice(0, 20) : null };
}

/**
 * Super admin: activate (or renew) a PC from its PC code. Same checks as any activation (plan, PC limit); the licence
 * runs for the plan's offline period. Returns the activation code to send back: BOACT-<base64url JSON {v, n, l, t}>
 * — the one-time number from the PC code, the signed licence (works only on that PC) and the device token (for
 * renewing online later, if the PC ever gets internet).
 */
export async function activateOffline(businessId: number, pcCode: string, by: number | null) {
  const c = parsePcCode(pcCode);
  const r = await activate(businessId, "offline", { machineHash: c.m, name: c.h, platform: c.p, appVersion: c.a }, undefined, by);
  // never the setup-D database login: this code travels by chat. A D PC gets it from its first online renewal.
  const json = JSON.stringify({ v: 1, n: c.n, l: r.licence, t: r.token });
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { code: `BOACT-${b64}`, nodeCode: r.nodeCode, business: r.business, pcName: c.h };
}
