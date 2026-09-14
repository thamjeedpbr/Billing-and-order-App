import Link from "next/link";
import { listContacts } from "@/lib/services/contacts";
import { requirePermission, can } from "@/lib/auth/session";
import { Badge, Button, EmptyState, Input, LinkButton, PageHeader, Pager, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";

export async function ContactList({ kind, searchParams }: { kind: "customer" | "supplier"; searchParams: SP }) {
  const session = await requirePermission(kind === "supplier" ? "contact.supplier.view_all" : "contact.customer.view_all");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : ""; const page = Number(sp.page ?? 1) || 1;
  const list = await listContacts(session, { kind, search: q, page });
  const title = kind === "supplier" ? "Suppliers" : "Customers"; const path = `/contacts/${kind}s`;
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const canCreate = can(session, kind === "supplier" ? "contact.supplier.create" : "contact.customer.create");
  return (
    <div>
      <PageHeader title={title} subtitle={`${list.total} records`} actions={canCreate && <LinkButton href={`/contacts/new?kind=${kind}`} variant="primary" hotkey="F2" data-hotkey="new">New {kind}</LinkButton>} />
      <Toolbar><form className="flex gap-1.5"><Input name="q" defaultValue={q} placeholder="Search name, mobile, code, GSTIN…" className="!w-80" data-hotkey="search" /><Button type="submit" variant="secondary" hotkey="F3">Find</Button>{q && <LinkButton href={path} variant="ghost">Clear</LinkButton>}</form></Toolbar>
      {list.rows.length === 0 ? <EmptyState title={q ? "No matches" : `No ${title.toLowerCase()} yet`} action={canCreate && !q ? <LinkButton href={`/contacts/new?kind=${kind}`} variant="primary">Add the first {kind}</LinkButton> : undefined} /> : (
        <div className="overflow-auto rounded-[3px] border border-line bg-white">
          <table className="dt">
            <thead><tr><th className="w-10 num">#</th><th>Code</th><th>Name</th><th>Mobile</th><th>GSTIN</th><th>Type</th><th className="num">Opening</th><th>Status</th></tr></thead>
            <tbody>
              {list.rows.map((c, i) => (
                <tr key={c.id}>
                  <td className="num text-ink-soft">{(list.page - 1) * list.pageSize + i + 1}</td>
                  <td className="font-mono text-[12px]">{c.code}</td>
                  <td><Link href={`/contacts/${c.id}`} className="font-medium text-brand hover:underline">{c.displayName}</Link>{c.isDefault && <> <Badge tone="blue">walk-in</Badge></>}</td>
                  <td className="tabular-nums">{c.mobile}</td>
                  <td className="font-mono text-[12px]">{c.taxNumber ?? "—"}</td>
                  <td>{c.kind === "both" ? <Badge tone="amber">both</Badge> : <Badge>{c.kind}</Badge>}</td>
                  <td className="num">{Number(c.openingBalance) ? `${Number(c.openingBalance).toLocaleString("en-IN")} ${c.openingBalanceType === "payable" ? "(we owe)" : ""}` : "—"}</td>
                  <td>{c.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager page={list.page} pages={pages} href={(p) => `${path}?q=${encodeURIComponent(q)}&page=${p}`} />
        </div>
      )}
    </div>
  );
}
