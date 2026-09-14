import { requirePermission, can } from "@/lib/auth/session";
import { listRoles } from "@/lib/services/roles";
import { Badge, LinkButton, PageHeader } from "@/components/ui";
import { RoleRowActions } from "@/components/settings/RoleRowActions";
import { PERMISSION_KEYS } from "@/lib/auth/permissions";

export default async function RolesPage() {
  const session = await requirePermission("role.view");
  const roles = await listRoles(session);
  const perms = { update: can(session, "role.update"), clone: can(session, "role.clone"), delete: can(session, "role.delete") };
  return (
    <div>
      <PageHeader title="Roles & permissions" subtitle={`${roles.length} roles · ${PERMISSION_KEYS.size} permissions`} actions={can(session, "role.create") && <LinkButton href="/settings/roles/new" variant="primary" hotkey="F2" data-hotkey="new">New role</LinkButton>} />
      <div className="overflow-auto rounded-[3px] border border-line bg-white">
        <table className="dt">
          <thead><tr><th className="w-10 num">#</th><th>Role</th><th>Description</th><th className="num">Permissions</th><th className="num">Users</th><th>Flags</th><th className="w-40" /></tr></thead>
          <tbody>
            {roles.map((r, i) => (
              <tr key={r.id}>
                <td className="num text-ink-soft">{i + 1}</td>
                <td className="font-semibold">{r.name}</td>
                <td className="text-ink-soft">{r.description ?? "—"}</td>
                <td className="num">{r.perms}</td>
                <td className="num">{r.users}</td>
                <td className="space-x-1">{r.isSystem && <Badge tone="blue">system</Badge>}{r.isDefaultForNewUsers && <Badge tone="green">default</Badge>}</td>
                <td className="!py-0.5 text-right"><RoleRowActions id={r.id} name={r.name} isSystem={r.isSystem} users={r.users} can={perms} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[12px] text-ink-soft">Roles are bundles of permissions. Assign them to users under Settings → Users; per-user overrides live on the user.</p>
    </div>
  );
}
