import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { PERMISSIONS, PERMISSION_KEYS } from "@/lib/auth/permissions";
import { enabledModules } from "@/lib/auth/modules";
import { getRole } from "@/lib/services/roles";
import { RoleForm } from "@/components/settings/RoleForm";
import { Alert, Card, LinkButton, PageHeader } from "@/components/ui";
import { PermissionMatrix } from "@/components/settings/PermissionMatrix";

export default async function EditRole({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("role.view");
  const r = await getRole(session, Number(id));
  if (!r) notFound();
  if (r.isSystem) return (
    <div>
      <PageHeader title={r.name} subtitle="System role" actions={<LinkButton href="/settings/roles" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>} />
      <div className="mb-3"><Alert tone="info">Admin always has every permission ({PERMISSION_KEYS.size}). Clone it to make a narrower role.</Alert></div>
      <Card><h2>Permissions</h2><fieldset disabled><PermissionMatrix defs={PERMISSIONS} initial={[...PERMISSION_KEYS]} modules={new Set(enabledModules(session))} /></fieldset></Card>
    </div>
  );
  await requirePermission("role.update");
  return <RoleForm companyEditDays={session.business!.transactionEditDays ?? 30} id={r.id} initial={r} defs={PERMISSIONS} modules={enabledModules(session)} />;
}
