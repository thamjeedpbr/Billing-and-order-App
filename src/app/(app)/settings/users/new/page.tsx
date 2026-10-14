import { requirePermission } from "@/lib/auth/session";
import { PERMISSIONS } from "@/lib/auth/permissions";
import { enabledModules } from "@/lib/auth/modules";
import { userFormOptions } from "@/lib/services/users";
import { rolePermissionMap } from "@/lib/services/role-perms";
import { UserForm } from "@/components/settings/UserForm";
import { isDesktop } from "@/lib/runtime";

export default async function NewUser() {
  const session = await requirePermission("user.create");
  const o = await userFormOptions(session);
  return <UserForm id={null} initial={null} {...o} rolePerms={await rolePermissionMap(o.roles.map((r) => r.id))} defs={PERMISSIONS} modules={enabledModules(session)} isSelf={false} pinField={isDesktop()} />;
}
