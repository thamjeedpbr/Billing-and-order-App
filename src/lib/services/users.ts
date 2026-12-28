"use server";
import { revalidatePath } from "next/cache";
import { and, asc, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { isDesktop } from "@/lib/runtime";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { PERMISSION_KEYS } from "@/lib/auth/permissions";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { withBranchAccess } from "@/lib/auth/branch-access";
import { HOME_SCREENS } from "@/lib/auth/landing-screens";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { logEvent } from "@/lib/db/log";

/**
 * Staff users. Credentials live in Supabase Auth (created/updated here with the service role);
 * everything else (roles, locations, limits, overrides) lives in `users` + join tables. modules/permissions-roles.md.
 */
function authAdmin() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
}

const optNum = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable());
const bool = z.preprocess((v) => v === "on" || v === true, z.boolean());
const base = z.object({
  firstName: z.string().trim().min(1, "Required"),
  lastName: z.string().trim().nullable(),
  /** blank for someone who never signs in: made from their name (docs/32 §1) */
  username: z.string().trim().refine((v) => v === "" || (v.length >= 2 && /^[a-z0-9._-]+$/i.test(v)), "Min 2 chars: letters, numbers, . _ - only"),
  email: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().email("Invalid email").nullable()),
  mobile: z.string().trim().nullable(),
  language: z.string().trim().default("en"),
  isActive: bool, allowLogin: bool, isCommissionAgent: bool,
  maxSalesDiscountPercent: optNum, maxRefundAmount: optNum,
  defaultLocationId: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().nullable()),
  /** Start screen after sign-in (lib/auth/landing.ts) and the POS look for this user — null = as their role says — and their kitchen station. */
  homeScreen: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(HOME_SCREENS).nullable()),
  posUiMode: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(["simple", "classic"]).nullable()),
  defaultStationId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()),
  roleIds: z.array(z.coerce.number().int()),
  locationIds: z.array(z.coerce.number().int()),
  overrides: z.array(z.object({ key: z.string(), effect: z.enum(["allow", "deny"]) })).transform((a) => a.filter((o) => PERMISSION_KEYS.has(o.key))),
  password: z.string().min(8, "Min 8 characters").nullable(),
  /** Desktop app: offline sign-in PIN (docs/18 §8); blank = unchanged. */
  pin: z.string().regex(/^\d{4,8}$/, "4 to 8 digits").nullable().default(null),
});
/** A sign-in needs a username and an email; someone who never signs in needs only a name (docs/32 §1). */
const loginFields = <T extends z.infer<typeof base>>(d: T, ctx: z.RefinementCtx) => {
  if (!d.allowLogin) return;
  if (!d.username) ctx.addIssue({ code: "custom", path: ["username"], message: "Required to sign in" });
  if (!d.email) ctx.addIssue({ code: "custom", path: ["email"], message: "Required to sign in" });
};
const createSchema = base.superRefine((d, ctx) => {
  loginFields(d, ctx);
  if (d.allowLogin && !d.password) ctx.addIssue({ code: "custom", path: ["password"], message: "Password is required for a new login" });
});
const updateSchema = base.extend({ id: z.coerce.number().int() }).superRefine(loginFields);

async function assertOwned(db: Awaited<ReturnType<typeof getDb>>, session: Session, ids: number[], table: typeof s.roles | typeof s.locations) {
  if (!ids.length) return;
  const rows = await db.select({ id: table.id }).from(table).where(and(eq(table.businessId, session.business!.id), isNull(table.deletedAt), sql`${table.id} in ${ids}`));
  if (rows.length !== new Set(ids).size) throw new AppError("Invalid role/location");
}

const sameSet = (a: Array<string | number>, b: Array<string | number>) => { const x = new Set(a.map(String)), y = new Set(b.map(String)); return x.size === y.size && [...x].every((v) => y.has(v)); };
const systemRoleIds = async (db: Awaited<ReturnType<typeof getDb>>, bid: number) => (await db.select({ id: s.roles.id }).from(s.roles).where(and(eq(s.roles.businessId, bid), eq(s.roles.isSystem, true)))).map((r) => r.id);
/** Other active users holding the system (Admin) role — a business must never be left without one. */
async function otherActiveAdmins(db: Awaited<ReturnType<typeof getDb>>, bid: number, exceptUserId: number) {
  const r = await db.execute<{ n: number }>(sql`select count(*)::int as n from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id
    where u.business_id = ${bid} and u.id <> ${exceptUserId} and u.deleted_at is null and u.is_active and u.allow_login and r.is_system`);
  return Number(r[0]?.n ?? 0);
}

/**
 * modules/permissions-roles.md: `user.update` edits the profile only. Roles, overrides, locations and another person's
 * password each need their own key; nobody changes their own access; only an Admin grants Admin or edits an Admin.
 */
async function assertMayWrite(db: Awaited<ReturnType<typeof getDb>>, session: Session, id: number | null, input: z.infer<typeof base>) {
  const bid = session.business!.id; const self = id === session.user.id;
  const sys = await systemRoleIds(db, bid);
  const [cur, curRoles, curLocs, curOv] = id ? await Promise.all([
    db.query.users.findFirst({ where: and(eq(s.users.id, id), eq(s.users.businessId, bid), isNull(s.users.deletedAt)) }),
    db.select({ id: s.userRoles.roleId }).from(s.userRoles).where(eq(s.userRoles.userId, id)),
    db.select({ id: s.userLocations.locationId }).from(s.userLocations).where(eq(s.userLocations.userId, id)),
    db.select({ key: s.userPermissionOverrides.permissionKey, effect: s.userPermissionOverrides.effect }).from(s.userPermissionOverrides).where(eq(s.userPermissionOverrides.userId, id)),
  ]) : [null, [], [], []] as const;
  if (id && !cur) throw new AppError("User not found");
  const actorRoles = await db.select({ id: s.userRoles.roleId }).from(s.userRoles).where(eq(s.userRoles.userId, session.user.id));
  const actorIsAdmin = session.user.isSuperAdmin || actorRoles.some((r) => sys.includes(r.id));
  const targetIsAdmin = curRoles.some((r) => sys.includes(r.id));
  if (targetIsAdmin && !actorIsAdmin) throw new AppError("Only an Admin can change an Admin's account");

  const rolesChanged = !sameSet(curRoles.map((r) => r.id), input.roleIds);
  if (rolesChanged) {
    if (!can(session, "user.assign_roles")) throw new AppError("You need permission: user.assign_roles", "roleIds");
    if (self) throw new AppError("You cannot change your own roles", "roleIds");
    if (input.roleIds.some((r) => sys.includes(r)) && !actorIsAdmin) throw new AppError("Only an Admin can grant the Admin role", "roleIds");
  }
  const ov = (a: ReadonlyArray<{ key: string; effect: string }>) => a.map((o) => `${o.key}=${o.effect}`);
  if (!sameSet(ov(curOv), ov(input.overrides))) {
    if (!can(session, "user.set_overrides")) throw new AppError("You need permission: user.set_overrides");
    if (self) throw new AppError("You cannot change your own permission overrides");
  }
  if (!sameSet(curLocs.map((l) => l.id), [...new Set(input.locationIds)])) {
    if (!can(session, "user.assign_locations")) throw new AppError("You need permission: user.assign_locations", "locationIds");
    if (self && !actorIsAdmin) throw new AppError("You cannot change your own shops — ask an Admin", "locationIds");
    // a branch manager hands out (or takes away) only the shops they work in themselves
    const before = new Set(curLocs.map((l) => Number(l.id))), after = new Set(input.locationIds.map(Number));
    const changed = [...after].filter((l) => !before.has(l)).concat([...before].filter((l) => !after.has(l)));
    if (!can(session, "location.access_all") && changed.some((l) => !session.locationIds.includes(l))) throw new AppError("You can only give or take away shops you work in yourself", "locationIds");
  }
  if (id && !self && (input.password || input.pin || cur!.email !== input.email) && !can(session, "user.reset_password")) throw new AppError("You need permission: user.reset_password (changing someone's password, PIN or login email)", "password");
  // last Admin standing
  if (id && targetIsAdmin && (!input.roleIds.some((r) => sys.includes(r)) || !input.isActive || !input.allowLogin) && (await otherActiveAdmins(db, bid, id)) === 0) throw new AppError("This is the only active Admin — give another user the Admin role first");
}

/**
 * The plan's user limit (docs/19 §2): counts active users who can sign in — staff who never sign in (docs/32 §1) take no
 * seat. Checked whenever one more becomes an active sign-in.
 */
type Db = Awaited<ReturnType<typeof getDb>>;
type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];
async function assertUserSeat(db: Db | DbTx, session: Session, exceptId: number | null = null) {
  const maxUsers = session.sub?.features.maxUsers;
  if (!maxUsers) return;
  const [c] = await db.select({ n: sql<number>`count(*)::int` }).from(s.users).where(and(eq(s.users.businessId, session.business!.id), isNull(s.users.deletedAt), eq(s.users.isActive, true), eq(s.users.allowLogin, true), exceptId ? sql`${s.users.id} <> ${exceptId}` : undefined));
  if (Number(c?.n ?? 0) >= maxUsers) throw new AppError(`Your plan allows ${maxUsers} active users — deactivate one, or ask us to upgrade the plan`);
}

/**
 * The seat check again inside the transaction that takes the seat, one at a time per business: two saves at the same
 * moment would otherwise both pass the count above.
 */
async function takeUserSeat(tx: DbTx, session: Session, userId: number | null) {
  if (!session.sub?.features.maxUsers) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('plan_seat'), ${session.business!.id}::int)`);
  await assertUserSeat(tx, session, userId);
}

async function writeUser(session: Session, id: number | null, input: z.infer<typeof base>) {
  const db = await getDb(); const bid = session.business!.id;
  // staff mobiles follow the business's country, stored like contacts' (docs/06 §Phone numbers)
  const phone = normalizePhone(input.mobile, businessCountry(session.business));
  if (!phone.ok) throw new AppError(phone.message, "mobile");
  input = { ...input, mobile: phone.value };
  if (!input.username) input.username = await freeUsername(db, bid, input.firstName, input.lastName, id);
  const dupU = await db.query.users.findFirst({ where: and(eq(s.users.businessId, bid), eq(s.users.username, input.username), isNull(s.users.deletedAt), id ? sql`id <> ${id}` : undefined) });
  if (dupU) throw new AppError("Username already taken", "username");
  // a new active sign-in — or an inactive one switched back on, or a no-sign-in staff member given one — takes a plan seat
  let takesSeat = false;
  if (input.isActive && input.allowLogin) {
    const was = id ? (await db.select({ a: s.users.isActive, l: s.users.allowLogin }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, bid))))[0] : null;
    if (!was?.a || !was.l) { await assertUserSeat(db, session); takesSeat = true; }
  }
  await assertOwned(db, session, input.roleIds, s.roles); await assertOwned(db, session, input.locationIds, s.locations);
  if (input.defaultLocationId && !input.locationIds.includes(input.defaultLocationId)) input.locationIds.push(input.defaultLocationId);
  await assertMayWrite(db, session, id, input);
  if (input.defaultStationId) {
    const [st] = await db.select({ id: s.kitchenStations.id }).from(s.kitchenStations).where(and(eq(s.kitchenStations.id, input.defaultStationId), eq(s.kitchenStations.businessId, bid)));
    if (!st) throw new AppError("Pick a kitchen station of this business", "defaultStationId");
  }

  // Desktop app: logins are local hashes, not Supabase Auth (docs/18 §8)
  const desktop = isDesktop();
  const local = desktop ? await import("@/lib/desktop/local-auth") : null;
  const hashes: { passwordHash?: string | null; servicePinHash?: string } = {};
  if (local && input.password) hashes.passwordHash = await local.hashSecret(input.password);
  // a password changed on the website: a setup-D PC (docs/24) kept the old one's hash in this shared database — drop it,
  // so the PCs check the new one with the website at the next sign-in
  else if (input.password) hashes.passwordHash = null;
  if (local && input.pin) hashes.servicePinHash = await local.hashSecret(input.pin);
  if (input.pin && !desktop) throw new AppError("PINs are set in the desktop app", "pin");
  // docs/32 §1: no Auth account until they get a sign-in; switching sign-in off keeps the account (it simply can't be used)
  let authUserId: string | null;
  const cur = id ? await db.query.users.findFirst({ where: and(eq(s.users.id, id), eq(s.users.businessId, bid), isNull(s.users.deletedAt)) }) : null;
  if (id && !cur) throw new AppError("User not found");
  if (desktop) {
    authUserId = cur?.authUserId ?? (input.allowLogin ? crypto.randomUUID() : null);
    if (input.allowLogin && !cur?.authUserId && !input.password && !input.pin) throw new AppError("Set a password or PIN so they can sign in", "password");
  } else if (cur?.authUserId) {
    const sb = authAdmin();
    authUserId = cur.authUserId;
    const patch: { email?: string; password?: string } = {};
    if (input.email && cur.email !== input.email) patch.email = input.email;
    if (input.password) patch.password = input.password;
    if (Object.keys(patch).length) {
      const { error } = await sb.auth.admin.updateUserById(authUserId, { ...patch, email_confirm: true });
      if (error) throw new AppError(`Login update failed: ${error.message}`, patch.email ? "email" : "password");
    }
  } else if (!input.allowLogin) {
    authUserId = null;
  } else {
    if (!input.password) throw new AppError("Set a password so they can sign in", "password");
    const sb = authAdmin();
    const { data, error } = await sb.auth.admin.createUser({ email: input.email!, password: input.password, email_confirm: true, user_metadata: { username: input.username, business_id: bid }, app_metadata: { business_id: bid } });
    if (error) throw new AppError(`Could not create login: ${error.message}`, "email");
    authUserId = data.user.id;
    // a business with its own database: the control database's directory says where this login's data is (docs/20)
    const { currentTenant } = await import("@/lib/db/tenant");
    if (await currentTenant()) await (await import("./tenants")).addToDirectory(authUserId, bid);
  }

  const fields = {
    firstName: input.firstName, lastName: input.lastName, username: input.username, email: input.email, mobile: input.mobile, language: input.language,
    isActive: input.isActive, allowLogin: input.allowLogin, isCommissionAgent: input.isCommissionAgent,
    maxSalesDiscountPercent: input.maxSalesDiscountPercent == null ? null : String(input.maxSalesDiscountPercent),
    maxRefundAmount: input.maxRefundAmount == null ? null : String(input.maxRefundAmount),
    defaultLocationId: input.defaultLocationId,
    homeScreen: input.homeScreen, posUiMode: input.posUiMode, defaultStationId: input.defaultStationId,
    ...hashes,
  };
  return db.transaction(async (tx) => {
    if (takesSeat) await takeUserSeat(tx, session, id);
    let userId = id;
    if (userId) await tx.update(s.users).set({ ...fields, authUserId, updatedAt: new Date() }).where(eq(s.users.id, userId));
    else { const ins = await tx.insert(s.users).values({ ...fields, authUserId, businessId: bid }).returning({ id: s.users.id }); userId = ins[0]!.id; }
    await tx.delete(s.userRoles).where(eq(s.userRoles.userId, userId));
    if (input.roleIds.length) await tx.insert(s.userRoles).values(input.roleIds.map((roleId) => ({ userId: userId!, roleId })));
    await tx.delete(s.userLocations).where(eq(s.userLocations.userId, userId));
    if (input.locationIds.length) await tx.insert(s.userLocations).values([...new Set(input.locationIds)].map((locationId) => ({ userId: userId!, locationId })));
    await tx.delete(s.userPermissionOverrides).where(eq(s.userPermissionOverrides.userId, userId));
    if (input.overrides.length) await tx.insert(s.userPermissionOverrides).values(input.overrides.map((o) => ({ userId: userId!, permissionKey: o.key, effect: o.effect })));
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "user", entityId: userId!, action: id ? "updated" : "created", changes: { username: input.username, homeScreen: input.homeScreen, posUiMode: input.posUiMode, roles: input.roleIds, locations: input.locationIds, passwordChanged: !!input.password, pinChanged: !!input.pin } });
    return { id: userId! };
  });
}

export const createUser = action({ schema: createSchema, permission: "user.create", run: (i, sess) => writeUser(sess, null, i) });
export const updateUserAction = action({ schema: updateSchema, permission: "user.update", run: ({ id, ...i }, sess) => writeUser(sess, id, i) });

export async function userFormAction(id: number | null, _prev: ActionResult<{ id: number }> | null, fd: FormData): Promise<ActionResult<{ id: number }>> {
  const overrides: Array<{ key: string; effect: string }> = [];
  for (const [k, v] of fd.entries()) if (k.startsWith("override.") && (v === "allow" || v === "deny")) overrides.push({ key: k.slice(9), effect: String(v) });
  const input = {
    firstName: fd.get("firstName"), lastName: fd.get("lastName") || null, username: String(fd.get("username") ?? "").toLowerCase(), email: fd.get("email"), mobile: fd.get("mobile") || null, language: fd.get("language") || "en",
    isActive: fd.get("isActive"), allowLogin: fd.get("allowLogin"), isCommissionAgent: fd.get("isCommissionAgent"),
    maxSalesDiscountPercent: fd.get("maxSalesDiscountPercent"), maxRefundAmount: fd.get("maxRefundAmount"), defaultLocationId: fd.get("defaultLocationId"),
    homeScreen: fd.get("homeScreen"), posUiMode: fd.get("posUiMode"), defaultStationId: fd.get("defaultStationId"),
    roleIds: fd.getAll("roleIds"), locationIds: fd.getAll("locationIds"),
    // sent only when "Branches" was changed on the form: it then wins over the same keys in the overrides table
    overrides: withBranchAccess(overrides, fd.get("branchAccess")), password: fd.get("password") || null, pin: fd.get("pin") || null,
  };
  let res: ActionResult<{ id: number }>;
  try { res = id ? await updateUserAction({ ...input, id }) : await createUser(input); }
  catch (e) { console.error(e); return { ok: false, error: { code: "INTERNAL", message: "Something went wrong. Try again." } }; }
  if (res.ok) { revalidatePath("/settings/users"); revalidatePath("/", "layout"); }
  return res;
}

export const setUserActive = action({
  schema: z.object({ id: z.coerce.number().int(), active: z.boolean() }), permission: "user.deactivate",
  run: async ({ id, active }, session) => {
    const db = await getDb();
    if (id === session.user.id && !active) throw new AppError("You cannot deactivate yourself");
    let takesSeat = false;
    if (active) {
      const [u] = await db.select({ a: s.users.isActive, l: s.users.allowLogin }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, session.business!.id)));
      if (u && !u.a && u.l) { await assertUserSeat(db, session); takesSeat = true; }
    }
    const bid = session.business!.id;
    const sys = await systemRoleIds(db, bid);
    const roles = await db.select({ id: s.userRoles.roleId, userId: s.userRoles.userId }).from(s.userRoles).where(sql`${s.userRoles.userId} in (${id}, ${session.user.id})`);
    const isAdmin = (uid: number) => roles.some((r) => r.userId === uid && sys.includes(r.id));
    if (isAdmin(id)) {
      if (!session.user.isSuperAdmin && !isAdmin(session.user.id)) throw new AppError("Only an Admin can change an Admin's account");
      if (!active && (await otherActiveAdmins(db, bid, id)) === 0) throw new AppError("This is the only active Admin — give another user the Admin role first");
    }
    await db.transaction(async (tx) => {
      if (takesSeat) await takeUserSeat(tx, session, id);
      await tx.update(s.users).set({ isActive: active, updatedAt: new Date() }).where(and(eq(s.users.id, id), eq(s.users.businessId, session.business!.id)));
      await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "user", entityId: id, action: active ? "activated" : "deactivated" });
    });
    revalidatePath("/settings/users");
    return { ok: true };
  },
});

/**
 * "Sign out everywhere" (permission user.sign_out): every browser the user is signed in on must sign in again on its
 * next click — getSession compares the sign-in time with `signed_out_at`. Website sign-ins only; AI assistants stay
 * connected (Settings › AI assistants disconnects those). Only an Admin can sign out an Admin.
 */
export const signOutUser = action({
  schema: z.object({ id: z.coerce.number().int().positive() }), permission: "user.sign_out",
  run: async ({ id }, session) => {
    if (isDesktop()) throw new AppError("Sign people out from the website: Settings › Users.");
    if (id === session.user.id) throw new AppError("To sign yourself out, use Sign out");
    const db = await getDb(); const bid = session.business!.id;
    const [u] = await db.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, bid), isNull(s.users.deletedAt)));
    if (!u) throw new AppError("That user isn't in this business");
    const admins = await adminIds(db, bid);
    if (admins.has(id) && !session.user.isSuperAdmin && !admins.has(session.user.id)) throw new AppError("Only an Admin can sign out an Admin");
    await db.update(s.users).set({ signedOutAt: new Date(), updatedAt: new Date() }).where(and(eq(s.users.id, id), eq(s.users.businessId, bid)));
    await logEvent(db, { businessId: bid, userId: session.user.id, entity: "user", entityId: id, action: "signed_out_everywhere" });
    revalidatePath("/settings/users");
    return { ok: true };
  },
});

/** Everyone in the business but you (and, unless you are an Admin, but the Admins). Returns how many. */
export const signOutAllUsers = action({
  schema: z.object({}), permission: "user.sign_out",
  run: async (_input, session) => {
    if (isDesktop()) throw new AppError("Sign people out from the website: Settings › Users.");
    const db = await getDb(); const bid = session.business!.id;
    const admins = await adminIds(db, bid);
    const mayAdmins = session.user.isSuperAdmin || admins.has(session.user.id);
    const keep = [session.user.id, ...(mayAdmins ? [] : admins)];
    const rows = await db.update(s.users).set({ signedOutAt: new Date(), updatedAt: new Date() })
      .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), sql`${s.users.id} not in ${keep}`)).returning({ id: s.users.id });
    await logEvent(db, { businessId: bid, userId: session.user.id, entity: "user", entityId: 0, action: "signed_out_everyone", changes: { users: rows.length } });
    revalidatePath("/settings/users");
    return { count: rows.length };
  },
});

const adminIds = async (db: Awaited<ReturnType<typeof getDb>>, bid: number) => {
  const sys = await systemRoleIds(db, bid);
  if (!sys.length) return new Set<number>();
  const rows = await db.select({ userId: s.userRoles.userId }).from(s.userRoles).where(sql`${s.userRoles.roleId} in ${sys}`);
  return new Set(rows.map((r) => Number(r.userId)));
};

/** A username for someone who never signs in: "ravi.kumar", then "ravi.kumar2"… (unique per business, never shown at sign-in). */
async function freeUsername(db: Awaited<ReturnType<typeof getDb>>, bid: number, first: string, last: string | null, exceptId: number | null) {
  const stem = `${first} ${last ?? ""}`.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "").slice(0, 30) || "staff";
  const taken = new Set((await db.select({ u: s.users.username }).from(s.users)
    .where(and(eq(s.users.businessId, bid), isNull(s.users.deletedAt), ilike(s.users.username, `${stem}%`), exceptId ? sql`${s.users.id} <> ${exceptId}` : undefined))).map((r) => r.u.toLowerCase()));
  const base = stem.length >= 2 ? stem : `${stem}.staff`;
  for (let i = 1; ; i++) { const c = i === 1 ? base : `${base}${i}`; if (!taken.has(c)) return c; }
}

// ---------- queries ----------
export async function listUsers(session: Session, q: { search?: string; status?: "active" | "inactive" | "all"; login?: "yes" | "no" | "all"; page?: number; pageSize?: number; sort?: string }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 25;
  const conds = [eq(s.users.businessId, bid), isNull(s.users.deletedAt)];
  if (q.status && q.status !== "all") conds.push(eq(s.users.isActive, q.status === "active"));
  if (q.login && q.login !== "all") conds.push(eq(s.users.allowLogin, q.login === "yes"));
  if (q.search) conds.push(or(ilike(s.users.firstName, `%${q.search}%`), ilike(s.users.lastName, `%${q.search}%`), ilike(s.users.username, `%${q.search}%`), ilike(s.users.email, `%${q.search}%`), ilike(s.users.mobile, `%${q.search}%`))!);
  const where = and(...conds);
  const rows = await db.select({
    id: s.users.id, firstName: s.users.firstName, lastName: s.users.lastName, username: s.users.username, email: s.users.email, mobile: s.users.mobile,
    isActive: s.users.isActive, allowLogin: s.users.allowLogin, lastLoginAt: s.users.lastLoginAt, defaultLocation: s.locations.name,
    roles: sql<string>`(select string_agg(r.name, ', ' order by r.name) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = ${s.users.id})`,
    locations: sql<number>`(select count(*) from user_locations ul where ul.user_id = ${s.users.id})`,
  }).from(s.users).leftJoin(s.locations, eq(s.locations.id, s.users.defaultLocationId)).where(where).orderBy((q.sort?.startsWith("-") || !q.sort ? desc : asc)(({ name: s.users.firstName, username: s.users.username, email: s.users.email, id: s.users.id } as Record<string, PgColumn>)[(q.sort ?? "-id").replace(/^-/, "")] ?? s.users.id), desc(s.users.id)).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = await db.select({ n: sql<number>`count(*)` }).from(s.users).where(where);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}
export async function getUser(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb();
  const u = await db.query.users.findFirst({ where: and(eq(s.users.id, id), eq(s.users.businessId, session.business!.id), isNull(s.users.deletedAt)) });
  if (!u) return null;
  const roleIds = (await db.select({ id: s.userRoles.roleId }).from(s.userRoles).where(eq(s.userRoles.userId, id))).map((x) => x.id);
  const locationIds = (await db.select({ id: s.userLocations.locationId }).from(s.userLocations).where(eq(s.userLocations.userId, id))).map((x) => x.id);
  const overrides = await db.select({ key: s.userPermissionOverrides.permissionKey, effect: s.userPermissionOverrides.effect }).from(s.userPermissionOverrides).where(eq(s.userPermissionOverrides.userId, id));
  return { ...u, roleIds, locationIds, overrides };
}
export async function userFormOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const roles = await db.select({ id: s.roles.id, name: s.roles.name, isSystem: s.roles.isSystem, isDefaultForNewUsers: s.roles.isDefaultForNewUsers, homeScreen: s.roles.homeScreen, posUiMode: s.roles.posUiMode }).from(s.roles).where(and(eq(s.roles.businessId, bid), isNull(s.roles.deletedAt))).orderBy(s.roles.id);
  const locations = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id);
  const stations = await db.select({ id: s.kitchenStations.id, name: s.kitchenStations.name, locationId: s.kitchenStations.locationId }).from(s.kitchenStations).where(and(eq(s.kitchenStations.businessId, bid), isNull(s.kitchenStations.deletedAt))).orderBy(s.kitchenStations.sortOrder, s.kitchenStations.id);
  return { roles, locations, stations };
}
