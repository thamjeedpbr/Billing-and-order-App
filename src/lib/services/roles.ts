"use server";
import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { PERMISSION_KEYS } from "@/lib/auth/permissions";
import { assertServerSession, type Session } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { HOME_SCREENS } from "@/lib/auth/landing-screens";
import { logEvent } from "@/lib/db/log";

// modules/permissions-roles.md — roles are per business; Admin (is_system) always has everything and cannot be edited/deleted.
const schema = z.object({
  name: z.string().trim().min(1, "Required").max(60),
  description: z.string().trim().nullable(),
  isDefaultForNewUsers: z.preprocess((v) => v === "on" || v === true, z.boolean()),
  /** Where people with this role land after sign-in, and their POS look (lib/auth/landing.ts); a user's own choice wins. */
  homeScreen: z.preprocess((v) => (v === "" || v == null ? "auto" : v), z.enum(HOME_SCREENS)),
  posUiMode: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(["simple", "classic"]).nullable()),
  /** Days they may edit / delete bills and correct payments: empty = the company's, 0 = never, -1 = any time. */
  editDays: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().min(-1).max(3650).nullable()).default(null),
  permissions: z.array(z.string()).transform((a) => a.filter((k) => PERMISSION_KEYS.has(k))),
});

async function writeRole(session: Session, id: number | null, input: z.infer<typeof schema>) {
  const db = await getDb(); const bid = session.business!.id;
  const dup = await db.query.roles.findFirst({ where: and(eq(s.roles.businessId, bid), eq(s.roles.name, input.name), isNull(s.roles.deletedAt), id ? sql`id <> ${id}` : undefined) });
  if (dup) throw new AppError("A role with this name already exists", "name");
  return db.transaction(async (tx) => {
    let roleId = id;
    if (roleId) {
      const r = await tx.query.roles.findFirst({ where: and(eq(s.roles.id, roleId), eq(s.roles.businessId, bid)) });
      if (!r) throw new AppError("Role not found");
      if (r.isSystem) throw new AppError("The Admin role cannot be edited");
      await tx.update(s.roles).set({ name: input.name, description: input.description, isDefaultForNewUsers: input.isDefaultForNewUsers, homeScreen: input.homeScreen, posUiMode: input.posUiMode, editDays: input.editDays, updatedAt: new Date() }).where(eq(s.roles.id, roleId));
      await tx.delete(s.rolePermissions).where(eq(s.rolePermissions.roleId, roleId));
    } else {
      const ins = await tx.insert(s.roles).values({ businessId: bid, name: input.name, description: input.description, isDefaultForNewUsers: input.isDefaultForNewUsers, homeScreen: input.homeScreen, posUiMode: input.posUiMode, editDays: input.editDays }).returning({ id: s.roles.id });
      roleId = ins[0]!.id;
    }
    if (input.isDefaultForNewUsers) await tx.update(s.roles).set({ isDefaultForNewUsers: false }).where(and(eq(s.roles.businessId, bid), sql`id <> ${roleId}`));
    if (input.permissions.length) await tx.insert(s.rolePermissions).values(input.permissions.map((k) => ({ roleId: roleId!, permissionKey: k })));
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "role", entityId: roleId!, action: id ? "updated" : "created", changes: { name: input.name, homeScreen: input.homeScreen, posUiMode: input.posUiMode, editDays: input.editDays, permissions: input.permissions.length } });
    return { id: roleId! };
  });
}

export const createRole = action({ schema, permission: "role.create", run: (i, sess) => writeRole(sess, null, i) });
export const updateRoleAction = action({ schema: schema.extend({ id: z.coerce.number().int() }), permission: "role.update", run: ({ id, ...i }, sess) => writeRole(sess, id, i) });

export async function roleFormAction(id: number | null, _prev: ActionResult<{ id: number }> | null, fd: FormData): Promise<ActionResult<{ id: number }>> {
  const input = { name: fd.get("name"), description: fd.get("description") || null, isDefaultForNewUsers: fd.get("isDefaultForNewUsers"), homeScreen: fd.get("homeScreen"), posUiMode: fd.get("posUiMode"), editDays: fd.get("editLimit") === "days" ? fd.get("editDays") || "0" : fd.get("editLimit") === "any" ? -1 : null, permissions: fd.getAll("permissions").map(String) };
  const res = id ? await updateRoleAction({ ...input, id }) : await createRole(input);
  if (res.ok) { revalidatePath("/settings/roles"); revalidatePath("/", "layout"); }
  return res;
}

export const deleteRole = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "role.delete",
  run: async ({ id }, session) => {
    const db = await getDb();
    const r = await db.query.roles.findFirst({ where: and(eq(s.roles.id, id), eq(s.roles.businessId, session.business!.id), isNull(s.roles.deletedAt)) });
    if (!r) throw new AppError("Not found");
    if (r.isSystem) throw new AppError("System role");
    const cnt = await db.select({ n: sql<number>`count(*)` }).from(s.userRoles).where(eq(s.userRoles.roleId, id));
    const n = Number(cnt[0]?.n ?? 0);
    if (n > 0) return { ok: false as const, reason: `${n} user(s) still have this role` };
    await db.update(s.roles).set({ deletedAt: new Date() }).where(eq(s.roles.id, id));
    await logEvent(db, { businessId: session.business!.id, userId: session.user.id, entity: "role", entityId: id, action: "deleted" });
    revalidatePath("/settings/roles");
    return { ok: true as const };
  },
});

export const cloneRole = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "role.clone",
  run: async ({ id }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const r = await db.query.roles.findFirst({ where: and(eq(s.roles.id, id), eq(s.roles.businessId, bid), isNull(s.roles.deletedAt)) });
    if (!r) throw new AppError("Not found");
    const keys = r.isSystem ? [...PERMISSION_KEYS] : (await db.select({ k: s.rolePermissions.permissionKey }).from(s.rolePermissions).where(eq(s.rolePermissions.roleId, id))).map((x) => x.k);
    let name = `${r.name} (copy)`; let n = 2;
    while (await db.query.roles.findFirst({ where: and(eq(s.roles.businessId, bid), eq(s.roles.name, name), isNull(s.roles.deletedAt)) })) name = `${r.name} (copy ${n++})`;
    const res = await writeRole(session, null, { name, description: r.description, isDefaultForNewUsers: false, homeScreen: r.homeScreen as (typeof HOME_SCREENS)[number], posUiMode: r.posUiMode as "simple" | "classic" | null, editDays: r.isSystem ? -1 : r.editDays, permissions: keys });
    revalidatePath("/settings/roles");
    return res;
  },
});

// ---------- queries ----------
export async function listRoles(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const rows = await db.select({
    id: s.roles.id, name: s.roles.name, description: s.roles.description, isSystem: s.roles.isSystem, isDefaultForNewUsers: s.roles.isDefaultForNewUsers,
    users: sql<number>`(select count(*) from user_roles ur join users u on u.id = ur.user_id where ur.role_id = roles.id and u.deleted_at is null)`,
    perms: sql<number>`(select count(*) from role_permissions rp where rp.role_id = roles.id)`,
    // who has it, first few by name (the list shows them under the count)
    userNames: sql<string | null>`(select string_agg(x.n, ', ') from (select trim(u.first_name || ' ' || coalesce(u.last_name, '')) n from user_roles ur join users u on u.id = ur.user_id where ur.role_id = roles.id and u.deleted_at is null order by u.first_name limit 3) x)`,
  }).from(s.roles).where(and(eq(s.roles.businessId, bid), isNull(s.roles.deletedAt))).orderBy(desc(s.roles.id));
  return rows.map((r) => ({ ...r, users: Number(r.users), perms: r.isSystem ? PERMISSION_KEYS.size : Number(r.perms) }));
}
export async function getRole(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb();
  const r = await db.query.roles.findFirst({ where: and(eq(s.roles.id, id), eq(s.roles.businessId, session.business!.id), isNull(s.roles.deletedAt)) });
  if (!r) return null;
  const perms = (await db.select({ k: s.rolePermissions.permissionKey }).from(s.rolePermissions).where(eq(s.rolePermissions.roleId, id))).map((x) => x.k);
  return { ...r, permissions: perms };
}
export async function rolesForUsers(session: Session, userIds: number[]) {
  assertServerSession(session);
  if (!userIds.length) return new Map<number, string[]>();
  const db = await getDb();
  const rows = await db.select({ userId: s.userRoles.userId, name: s.roles.name }).from(s.userRoles).innerJoin(s.roles, eq(s.roles.id, s.userRoles.roleId)).where(inArray(s.userRoles.userId, userIds));
  const m = new Map<number, string[]>(); rows.forEach((r) => m.set(r.userId, [...(m.get(r.userId) ?? []), r.name])); return m;
}
