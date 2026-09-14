import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { listExpenses, expenseOptions } from "@/lib/services/expenses";
import { Badge, Button, EmptyState, LinkButton, PageHeader, Pager, SearchBox, Segmented, Select, Stat, Toolbar, Input } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";

export default async function ExpensesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("expense.view_own");
  const sp = await searchParams; const o = await expenseOptions(session);
  const q = typeof sp.q === "string" ? sp.q : ""; const page = Number(sp.page ?? 1) || 1; const status = typeof sp.status === "string" ? sp.status : "all";
  const cat = typeof sp.cat === "string" && sp.cat ? Number(sp.cat) : null; const from = typeof sp.from === "string" ? sp.from : ""; const to = typeof sp.to === "string" ? sp.to : "";
  const list = await listExpenses(session, { search: q, status, categoryId: cat, from, to, page });
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const link = (x: Record<string, string | number | undefined>) => { const u = new URLSearchParams(); Object.entries({ q, status, cat: cat ?? "", from, to, page: 1, ...x }).forEach(([k, v]) => { if (v && v !== "" && v !== "all" && !(k === "page" && v === 1)) u.set(k, String(v)); }); const qs = u.toString(); return qs ? `/expenses?${qs}` : "/expenses"; };
  return (
    <div>
      <PageHeader title="Expenses" subtitle={`${list.total} records`} actions={<><LinkButton href="/settings/expense-categories">Categories</LinkButton>{can(session, "expense.create") && <LinkButton href="/expenses/new" variant="primary" hotkey="F2" data-hotkey="new">New expense</LinkButton>}</>} />
      <div className="mb-3 grid grid-cols-3 gap-3"><Stat label="This month" value={fmt(list.kpi.month, o.sym)} tone="red" /><Stat label="Filtered total" value={fmt(list.kpi.total, o.sym)} /><Stat label="Unpaid" value={fmt(list.kpi.due, o.sym)} tone="amber" href={link({ status: "due" })} /></div>
      <Toolbar>
        <form className="flex flex-wrap gap-1.5"><SearchBox defaultValue={q} placeholder="Search no., reference, notes…" className="w-64" hidden={{ status: status !== "all" ? status : undefined }} /><Select name="cat" defaultValue={cat ?? ""} className="!w-44"><option value="">All categories</option>{o.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select><Input type="date" name="from" defaultValue={from} className="!w-36" /><Input type="date" name="to" defaultValue={to} className="!w-36" /><Button type="submit" variant="secondary">Find</Button>{(q || cat || from || to) && <LinkButton href="/expenses" variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "all", label: "All" }, { value: "due", label: "Unpaid", tone: "amber" }, { value: "paid", label: "Paid", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
      </Toolbar>
      {list.rows.length === 0 ? <EmptyState title="No expenses" action={can(session, "expense.create") ? <LinkButton href="/expenses/new" variant="primary">Record an expense</LinkButton> : undefined} /> : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th>Date</th><th>No.</th><th>Category</th><th>Paid to / for</th><th>Location</th><th>Reference</th><th>Notes</th><th className="num">Amount</th><th className="num">Paid</th><th>Status</th><th>By</th></tr></thead>
            <tbody>{list.rows.map((r) => (
              <tr key={r.d.id} data-href={`/expenses/${r.d.id}`}>
                <td className="tabular-nums">{new Date(r.d.docDate).toLocaleDateString("en-IN")}</td>
                <td><Link href={`/expenses/${r.d.id}`} className="font-mono font-semibold text-brand hover:underline">{r.d.docNo}</Link></td>
                <td className="font-medium">{r.category ?? "—"}</td><td>{r.contact ?? r.forUser ?? "—"}</td><td>{r.location}</td><td className="text-ink-soft">{r.d.referenceNo ?? "—"}</td><td className="max-w-64 truncate text-ink-soft">{r.d.notes ?? ""}</td>
                <td className="num font-semibold">{fmt(r.d.grandTotal, o.sym)}</td><td className="num">{fmt(r.d.paidTotal, o.sym)}</td>
                <td>{r.d.status === "cancelled" ? <Badge tone="red">cancelled</Badge> : <Badge tone={r.d.paymentStatus === "paid" ? "green" : r.d.paymentStatus === "partial" ? "amber" : "red"}>{r.d.paymentStatus}</Badge>}</td><td className="text-ink-soft">{r.by}</td>
              </tr>))}</tbody>
          </table>
          <Pager page={list.page} pages={pages} href={(p) => link({ page: p })} />
        </div>
      )}
    </div>
  );
}
