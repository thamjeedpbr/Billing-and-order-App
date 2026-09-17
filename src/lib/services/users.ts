"use server";
import { revalidatePath } from "next/cache";
import { and, asc, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { PERMISSION_KEYS } from "@/lib/auth/permissions";
import { assertServerSession, type Session } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";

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
  username: z.string().trim().min(2, "Min 2 chars").regex(/^[a-z0-9._-]+$/i, "Letters, numbers, . _ - only"),
  email: z.string().trim().email("Invalid email"),
  mobile: z.string().trim().nullable(),
  language: z.string().trim().default("en"),
  isActive: bool, allowLogin: bool, isCommissionAgent: bool,
  maxSalesDiscountPercent: optNum, maxRefundAmount: optNum,
  defaultLocationId: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().nullable()),
  roleIds: z.array(z.coerce.number().int()),
  locationIds: z.array(z.coerce.number().int()),
  overrides: z.array(z.object({ key: z.string(), effect: z.enum(["allow", "deny"]) })).transform((a) => a.filter((o) => PERMISSION_KEYS.has(o.key))),
  password: z.string().min(8, "Min 8 characters").nullable(),
});
const createSchema = base.refine((d) => d.password, { path: ["password"], message: "Password is required for a new login" });
const updateSchema = base.extend({ id: z.coerce.number().int() });

async function assertOwned(db: Awaited<ReturnType<typeof getDb>>, session: Session, ids: number[], table: typeof s.roles | typeof s.locations) {
  if (!ids.length) return;
  const rows = await db.select({ id: table.id }).from(table).where(and(eq(table.businessId, session.business!.id), sql`${table.id} in ${ids}`));
  if (rows.length !== new Set(ids).size) throw new AppError("Invalid role/location");
}

async function writeUser(session: Session, id: number | null, input: z.infer<typeof base>) {
  const db = await getDb(); const bid = session.business!.id;
  const dupU = await db.query.users.findFirst({ where: and(eq(s.users.businessId, bid), eq(s.users.username, input.username), isNull(s.users.deletedAt), id ? sql`id <> ${id}` : undefined) });
  if (dupU) throw new AppError("Username already taken", "username");
  await assertOwned(db, session, input.roleIds, s.roles); await assertOwned(db, session, input.locationIds, s.locations);
  if (input.defaultLocationId && !input.locationIds.includes(input.defaultLocationId)) input.locationIds.push(input.defaultLocationId);

  const sb = authAdmin();
  let authUserId: string;
  if (id) {
    const u = await db.query.users.findFirst({ where: and(eq(s.users.id, id), eq(s.users.businessId, bid), isNull(s.users.deletedAt)) });
    if (!u) throw new AppError("User not found");
    authUserId = u.authUserId;
    const patch: { email?: string; password?: string } = {};
    if (u.email !== input.email) patch.email = input.email;
    if (input.password) patch.password = input.password;
    if (Object.keys(patch).length) {
      const { error } = await sb.auth.admin.updateUserById(authUserId, { ...patch, email_confirm: true });
      if (error) throw new AppError(`Login update failed: ${error.message}`, patch.email ? "email" : "password");
    }
  } else {
    const { data, error } = await sb.auth.admin.createUser({ email: input.email, password: input.password!, email_confirm: true, user_metadata: { username: input.username, business_id: bid }, app_metadata: { business_id: bid } });
    if (error) throw new AppError(`Could not create login: ${error.message}`, "email");
    authUserId = data.user.id;
  }

  const fields = {
    firstName: input.firstName, lastName: input.lastName, username: input.username, email: input.email, mobile: input.mobile, language: input.language,
    isActive: input.isActive, allowLogin: input.allowLogin, isCommissionAgent: input.isCommissionAgent,
    maxSalesDiscountPercent: input.maxSalesDiscountPercent == null ? null : String(input.maxSalesDiscountPercent),
    maxRefundAmount: input.maxRefundAmount == null ? null : String(input.maxRefundAmount),
    defaultLocationId: input.defaultLocationId,
  };
  return db.transaction(async (tx) => {
    let userId = id;
    if (userId) await tx.update(s.users).set({ ...fields, updatedAt: new Date() }).where(eq(s.users.id, userId));
    else { const ins = await tx.insert(s.users).values({ ...fields, authUserId, businessId: bid }).returning({ id: s.users.id }); userId = ins[0]!.id; }
    await tx.delete(s.userRoles).where(eq(s.userRoles.userId, userId));
    if (input.roleIds.length) await tx.insert(s.userRoles).values(input.roleIds.map((roleId) => ({ userId: userId!, roleId })));
    await tx.delete(s.userLocations).where(eq(s.userLocations.userId, userId));
    if (input.locationIds.length) await tx.insert(s.userLocations).values([...new Set(input.locationIds)].map((locationId) => ({ userId: userId!, locationId })));
    await tx.delete(s.userPermissionOverrides).where(eq(s.userPermissionOverrides.userId, userId));
    if (input.overrides.length) await tx.insert(s.userPermissionOverrides).values(input.overrides.map((o) => ({ userId: userId!, permissionKey: o.key, effect: o.effect })));
    await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "user", entityId: userId!, action: id ? "updated" : "created", changes: { username: input.username, roles: input.roleIds, locations: input.locationIds, passwordChanged: !!input.password } });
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
    roleIds: fd.getAll("roleIds"), locationIds: fd.getAll("locationIds"), overrides, password: fd.get("password") || null,
  };
  let res: ActionResult<{ id: number }>;
  try { res = id ? await updateUserAction({ ...input, id }) : await createUser(input); }
  catch (e) { return { ok: false, error: { code: "INTERNAL", message: (e as Error).message } }; }
  if (res.ok) { revalidatePath("/settings/users"); revalidatePath("/", "layout"); }
  return res;
}

export const setUserActive = action({
  schema: z.object({ id: z.coerce.number().int(), active: z.boolean() }), permission: "user.deactivate",
  run: async ({ id, active }, session) => {
    const db = await getDb();
    if (id === session.user.id && !active) throw new AppError("You cannot deactivate yourself");
    await db.update(s.users).set({ isActive: active, updatedAt: new Date() }).where(and(eq(s.users.id, id), eq(s.users.businessId, session.business!.id)));
    await db.insert(s.auditLogs).values({ businessId: session.business!.id, userId: session.user.id, entity: "user", entityId: id, action: active ? "activated" : "deactivated" });
    revalidatePath("/settings/users");
    return { ok: true };
  },
});

// ---------- queries ----------
export async function listUsers(session: Session, q: { search?: string; status?: "active" | "inactive" | "all"; page?: number; pageSize?: number; sort?: string }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 25;
  const conds = [eq(s.users.businessId, bid), isNull(s.users.deletedAt)];
  if (q.status && q.status !== "all") conds.push(eq(s.users.isActive, q.status === "active"));
  if (q.search) conds.push(or(ilike(s.users.firstName, `%${q.search}%`), ilike(s.users.lastName, `%${q.search}%`), ilike(s.users.username, `%${q.search}%`), ilike(s.users.email, `%${q.search}%`), ilike(s.users.mobile, `%${q.search}%`))!);
  const where = and(...conds);
  const rows = await db.select({
    id: s.users.id, firstName: s.users.firstName, lastName: s.users.lastName, username: s.users.username, email: s.users.email, mobile: s.users.mobile,
    isActive: s.users.isActive, allowLogin: s.users.allowLogin, lastLoginAt: s.users.lastLoginAt, defaultLocation: s.locations.name,
    roles: sql<string>`(select string_agg(r.name, ', ' order by r.name) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = ${s.users.id})`,
    locations: sql<number>`(select count(*) from user_locations ul where ul.user_id = ${s.users.id})`,
  }).from(s.users).leftJoin(s.locations, eq(s.locations.id, s.users.defaultLocationId)).where(where).orderBy((q.sort?.startsWith("-") || !q.sort ? desc : asc)(({ name: s.users.firstName, username: s.users.username, email: s.users.email, id: s.users.id } as Record<string, PgColumn>)[(q.sort ?? "-id").replace(/^-/, "")] ?? s.users.id)).limit(pageSize).offset((page - 1) * pageSize);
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
  const roles = await db.select({ id: s.roles.id, name: s.roles.name, isSystem: s.roles.isSystem, isDefaultForNewUsers: s.roles.isDefaultForNewUsers }).from(s.roles).where(and(eq(s.roles.businessId, bid), isNull(s.roles.deletedAt))).orderBy(s.roles.id);
  const locations = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id);
  return { roles, locations };
}
