import { inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";

/** roleId → permission keys (for showing inherited permissions on the user form). */
export async function rolePermissionMap(roleIds: number[]) {
  const m: Record<number, string[]> = {};
  if (!roleIds.length) return m;
  const db = await getDb();
  const rows = await db.select({ roleId: s.rolePermissions.roleId, key: s.rolePermissions.permissionKey }).from(s.rolePermissions).where(inArray(s.rolePermissions.roleId, roleIds));
  rows.forEach((r) => (m[r.roleId] ??= []).push(r.key));
  return m;
}
