import Link from "next/link";
import { listContacts } from "@/lib/services/contacts";
import { requirePermission, can } from "@/lib/auth/session";
import { Badge, Button, EmptyState, Input, LinkButton, PageHeader } from "@/components/ui";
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
      <PageHeader title={title} subtitle={`${list.total} total`} actions={canCreate && <LinkButton href={`/contacts/new?kind=${kind}`} variant="primary">+ New {kind}</LinkButton>} />
      <form className="mb-3 flex gap-2"><Input name="q" defaultValue={q} placeholder="Search name, mobile, code, GSTIN…" /><Button type="submit" variant="secondary">Search</Button></form>
      {list.rows.length === 0 ? <EmptyState title={q ? "No matches" : `No ${title.toLowerCase()} yet`} action={canCreate && !q ? <LinkButton href={`/contacts/new?kind=${kind}`} variant="primary">Add the first {kind}</LinkButton> : undefined} /> : (
        <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-stone-50 text-left text-xs uppercase tracking-wide text-stone-500"><tr><th className="px-4 py-3">Code</th><th className="px-4 py-3">Name</th><th className="px-4 py-3">Mobile</th><th className="px-4 py-3">GSTIN</th><th className="px-4 py-3">Type</th><th className="px-4 py-3 text-right">Opening</th><th className="px-4 py-3">Status</th></tr></thead>
            <tbody>
              {list.rows.map((c) => (
                <tr key={c.id} className="border-t border-stone-100 hover:bg-stone-50">
                  <td className="px-4 py-3 font-mono text-xs">{c.code}</td>
                  <td className="px-4 py-3"><Link href={`/contacts/${c.id}`} className="font-medium text-green-900 hover:underline">{c.displayName}</Link>{c.isDefault && <Badge tone="blue">walk-in</Badge>}</td>
                  <td className="px-4 py-3 tabular-nums">{c.mobile}</td>
                  <td className="px-4 py-3 font-mono text-xs">{c.taxNumber ?? "—"}</td>
                  <td className="px-4 py-3">{c.kind === "both" ? <Badge tone="amber">both</Badge> : <Badge>{c.kind}</Badge>}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{Number(c.openingBalance) ? `${Number(c.openingBalance).toLocaleString("en-IN")} ${c.openingBalanceType === "payable" ? "(we owe)" : ""}` : "—"}</td>
                  <td className="px-4 py-3">{c.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pages > 1 && <div className="flex items-center justify-between border-t px-4 py-2 text-sm"><span>Page {list.page} of {pages}</span><div className="flex gap-2">{list.page > 1 && <Link className="rounded-lg border px-3 py-1.5" href={`${path}?q=${encodeURIComponent(q)}&page=${list.page - 1}`}>Previous</Link>}{list.page < pages && <Link className="rounded-lg border px-3 py-1.5" href={`${path}?q=${encodeURIComponent(q)}&page=${list.page + 1}`}>Next</Link>}</div></div>}
        </div>
      )}
    </div>
  );
}
