import { requirePermission } from "@/lib/auth/session";
import { PERMISSIONS } from "@/lib/auth/permissions";
import { enabledModules } from "@/lib/auth/modules";
import { userFormOptions } from "@/lib/services/users";
import { rolePermissionMap } from "@/lib/services/role-perms";
import { UserForm } from "@/components/settings/UserForm";
import { isDesktop } from "@/lib/runtime";

/** docs/32 §1 — a new staff member from HR: the same form as Settings › Staff, starting without a sign-in. */
export default async function NewStaff() {
  const session = await requirePermission("user.create");
  const o = await userFormOptions(session);
  return <UserForm id={null} initial={{ allowLogin: false, isActive: true, roleIds: [], locationIds: o.locations.length === 1 ? [o.locations[0]!.id] : [], overrides: [] }} {...o} rolePerms={await rolePermissionMap(o.roles.map((r) => r.id))} defs={PERMISSIONS} modules={enabledModules(session)} isSelf={false} pinField={isDesktop()} backHref="/staff" afterCreate="/staff/{id}" />;
}
