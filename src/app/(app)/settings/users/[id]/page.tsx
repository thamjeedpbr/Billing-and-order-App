import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { PERMISSIONS } from "@/lib/auth/permissions";
import { enabledModules } from "@/lib/auth/modules";
import { getUser, userFormOptions } from "@/lib/services/users";
import { rolePermissionMap } from "@/lib/services/role-perms";
import { UserForm } from "@/components/settings/UserForm";
import { isDesktop } from "@/lib/runtime";

export default async function EditUser({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("user.update");
  const u = await getUser(session, Number(id));
  if (!u) notFound();
  const o = await userFormOptions(session);
  return <UserForm id={u.id} initial={u as never} {...o} rolePerms={await rolePermissionMap(o.roles.map((r) => r.id))} defs={PERMISSIONS} modules={enabledModules(session)} isSelf={u.id === session.user.id} pinField={isDesktop()} />;
}
