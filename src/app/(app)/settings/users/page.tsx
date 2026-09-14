import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { listUsers } from "@/lib/services/users";
import { Badge, Button, EmptyState, LinkButton, PageHeader, Pager, SearchBox, Segmented, SortTh, Toolbar } from "@/components/ui";
import { UserActiveToggle } from "@/components/settings/UserActiveToggle";
import type { SP } from "@/components/crud/SimpleCrudPage";

export default async function UsersPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("user.view");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : ""; const page = Number(sp.page ?? 1) || 1;
  const status = (typeof sp.status === "string" ? sp.status : "active") as "active" | "inactive" | "all";
  const sort = typeof sp.sort === "string" ? sp.sort : "-id";
  const list = await listUsers(session, { search: q, status, page, sort });
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const link = (o: Record<string, string | number | undefined>) => { const u = new URLSearchParams(); Object.entries({ q, status, sort, page: 1, ...o }).forEach(([k, v]) => { if (v && v !== "" && !(k === "page" && v === 1) && !(k === "status" && v === "active") && !(k === "sort" && v === "-id")) u.set(k, String(v)); }); const qs = u.toString(); return qs ? `/settings/users?${qs}` : "/settings/users"; };
  return (
    <div>
      <PageHeader title="Users" subtitle={`${list.total} records`} actions={<><LinkButton href="/settings/roles">Roles</LinkButton>{can(session, "user.create") && <LinkButton href="/settings/users/new" variant="primary" hotkey="F2" data-hotkey="new">New user</LinkButton>}</>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search name, username, email, mobile…" className="w-80" hidden={{ status: status !== "active" ? status : undefined }} /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" /><Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "active", label: "Active", tone: "green" }, { value: "inactive", label: "Inactive", tone: "red" }, { value: "all", label: "All" }]} />
      </Toolbar>
      {list.rows.length === 0 ? <EmptyState title={q ? "No matches" : "No users yet"} /> : (
        <div className="overflow-auto rounded-md border border-line bg-white">
          <table className="dt">
            <thead><tr><th className="w-10 num">#</th><SortTh col="name" label="Name" sort={sort} href={(v) => link({ sort: v })} /><SortTh col="username" label="Username" sort={sort} href={(v) => link({ sort: v })} /><SortTh col="email" label="Email" sort={sort} href={(v) => link({ sort: v })} /><th>Mobile</th><th>Roles</th><th>Default location</th><th className="num">Locations</th><th>Status</th><th className="w-36" /></tr></thead>
            <tbody>
              {list.rows.map((u, i) => (
                <tr key={u.id} data-href={`/settings/users/${u.id}`}>
                  <td className="num text-ink-soft">{(list.page - 1) * list.pageSize + i + 1}</td>
                  <td><Link href={`/settings/users/${u.id}`} className="font-medium text-brand hover:underline">{u.firstName} {u.lastName}</Link>{u.id === session.user.id && <> <Badge tone="blue">you</Badge></>}</td>
                  <td className="font-mono text-[12px]">{u.username}</td>
                  <td>{u.email ?? "—"}</td>
                  <td className="tabular-nums">{u.mobile ?? "—"}</td>
                  <td>{u.roles ?? <span className="text-red-700">no role</span>}</td>
                  <td>{u.defaultLocation ?? "—"}</td>
                  <td className="num">{Number(u.locations)}</td>
                  <td className="space-x-1">{u.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}{!u.allowLogin && <Badge tone="amber">no login</Badge>}</td>
                  <td className="!py-0.5 text-right whitespace-nowrap">
                    {can(session, "user.update") && <Link href={`/settings/users/${u.id}`} className="rounded-md px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel">Edit</Link>}
                    {can(session, "user.deactivate") && <UserActiveToggle id={u.id} active={u.isActive} disabled={u.id === session.user.id} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={list.page} pages={pages} href={(p) => link({ page: p })} />
        </div>
      )}
    </div>
  );
}
