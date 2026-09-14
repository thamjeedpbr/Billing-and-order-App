import { requirePermission } from "@/lib/auth/session";
import { PERMISSIONS } from "@/lib/auth/permissions";
import { enabledModules } from "@/lib/auth/modules";
import { RoleForm } from "@/components/settings/RoleForm";

export default async function NewRole() {
  const session = await requirePermission("role.create");
  return <RoleForm id={null} initial={null} defs={PERMISSIONS} modules={enabledModules(session)} />;
}
