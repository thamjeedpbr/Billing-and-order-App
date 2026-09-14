import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/lib/db/client";
import { CORE_MODULES, PERMISSION_KEYS } from "./permissions";

export class ForbiddenError extends Error {
  constructor(public permission: string) { super(`FORBIDDEN: ${permission}`); }
}
export class UnauthenticatedError extends Error {}

export type Session = {
  user: typeof schema.users.$inferSelect;
  business: typeof schema.businesses.$inferSelect | null;
  permissions: Set<string>;
  denied: Set<string>;
  locationIds: number[];
};

export async function supabaseServer() {
  const cookieStore = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (list) => { try { list.forEach(({ name, value, options }) => cookieStore.set(name, value, options)); } catch { /* RSC render: read-only */ } },
    },
  });
}

/** Resolve the app user + effective permissions once per request (modules/permissions-roles.md §Effective check). */
export const getSession = cache(async (): Promise<Session | null> => {
  const sb = await supabaseServer();
  const { data: { user: authUser } } = await sb.auth.getUser();
  if (!authUser) return null;
  const db = await getDb();
  const user = await db.query.users.findFirst({ where: eq(schema.users.authUserId, authUser.id) });
  if (!user || !user.isActive || !user.allowLogin) return null;
  const business = user.businessId ? (await db.query.businesses.findFirst({ where: eq(schema.businesses.id, user.businessId) })) ?? null : null;

  const roleRows = await db.select({ roleId: schema.userRoles.roleId, name: schema.roles.name, isSystem: schema.roles.isSystem })
    .from(schema.userRoles).innerJoin(schema.roles, eq(schema.roles.id, schema.userRoles.roleId)).where(eq(schema.userRoles.userId, user.id));
  const isAdmin = user.isSuperAdmin || roleRows.some((r) => r.isSystem);
  const perms = new Set<string>();
  if (isAdmin) PERMISSION_KEYS.forEach((k) => perms.add(k));
  else if (roleRows.length) {
    const rows = await db.select({ key: schema.rolePermissions.permissionKey }).from(schema.rolePermissions)
      .where(inArray(schema.rolePermissions.roleId, roleRows.map((r) => r.roleId)));
    rows.forEach((r) => perms.add(r.key));
  }
  const overrides = await db.select().from(schema.userPermissionOverrides).where(eq(schema.userPermissionOverrides.userId, user.id));
  const denied = new Set<string>();
  overrides.forEach((o) => (o.effect === "deny" ? denied.add(o.permissionKey) : perms.add(o.permissionKey)));
  const locs = await db.select({ id: schema.userLocations.locationId }).from(schema.userLocations).where(eq(schema.userLocations.userId, user.id));
  return { user, business, permissions: perms, denied, locationIds: locs.map((l) => l.id) };
});

export function can(session: Session, key: string, ctx?: { locationId?: number }): boolean {
  if (session.denied.has(key)) return false;
  const mod = key.split(".")[0]!;
  if (!CORE_MODULES.has(mod) && !session.business?.enabledModules?.[mod]) return false;
  if (ctx?.locationId !== undefined && !session.permissions.has("location.access_all") && !session.locationIds.includes(ctx.locationId)) return false;
  return session.permissions.has(key);
}

export async function requireSession(): Promise<Session> {
  const s = await getSession();
  if (!s) throw new UnauthenticatedError();
  return s;
}

/** Every server action / route: parse → requirePermission → service (docs/05). */
export async function requirePermission(key: string, ctx?: { locationId?: number }): Promise<Session> {
  const s = await requireSession();
  if (!can(s, key, ctx)) throw new ForbiddenError(key);
  return s;
}
