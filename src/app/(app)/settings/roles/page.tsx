import Link from "next/link";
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
      <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <table className="dt">
          <thead><tr><th>Role</th><th>Access</th><th>Users</th><th className="w-40">Actions</th></tr></thead>
          <tbody>
            {roles.map((r) => {
              const pct = Math.round((r.perms / Math.max(PERMISSION_KEYS.size, 1)) * 100);
              return (
              <tr key={r.id} data-href={perms.update ? `/settings/roles/${r.id}` : undefined}>
                <td>
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[13px] font-semibold ${r.isSystem ? "bg-brand-soft text-brand-2" : "bg-[#f1f3f6] text-ink-soft"}`} aria-hidden>{r.name.slice(0, 1).toUpperCase()}</span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {perms.update ? <Link prefetch={false} href={`/settings/roles/${r.id}`} className="font-semibold text-brand hover:underline">{r.name}</Link> : <span className="font-semibold">{r.name}</span>}
                        {r.isSystem && <Badge tone="blue">system</Badge>}
                        {r.isDefaultForNewUsers && <Badge tone="green">default for new users</Badge>}
                      </div>
                      <div className="max-w-[420px] truncate text-[11.5px] text-ink-soft" title={r.description ?? ""}>{r.description ?? "No description"}</div>
                    </div>
                  </div>
                </td>
                <td className="w-56">
                  <div className="text-[12.5px] tabular-nums"><span className="font-semibold">{r.isSystem && pct >= 100 ? "Full access" : `${r.perms} permissions`}</span><span className="text-ink-soft"> · {pct}%</span></div>
                  <div className="mt-1 h-1.5 w-40 overflow-hidden rounded-full bg-line-soft"><div className={`h-full rounded-full ${pct >= 100 ? "bg-brand" : pct >= 50 ? "bg-brand/70" : "bg-brand/40"}`} style={{ width: `${Math.min(pct, 100)}%` }} /></div>
                </td>
                <td>
                  <div className="text-[12.5px] tabular-nums">{r.users === 0 ? <span className="text-ink-soft">No users</span> : <span className="font-semibold">{r.users} user{r.users === 1 ? "" : "s"}</span>}</div>
                  {r.userNames && <div className="max-w-[260px] truncate text-[11.5px] text-ink-soft" title={r.userNames}>{r.userNames}{r.users > 3 ? ` +${r.users - 3} more` : ""}</div>}
                </td>
                <td className="!py-0.5 text-right"><RoleRowActions id={r.id} name={r.name} isSystem={r.isSystem} users={r.users} can={perms} /></td>
              </tr>); })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[12px] text-ink-soft">Roles are bundles of permissions. Assign them to users under Settings → Users; per-user overrides live on the user.</p>
    </div>
  );
}
