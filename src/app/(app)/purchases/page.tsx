import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { listPurchases } from "@/lib/services/purchases";
import { Badge, Button, EmptyState, LinkButton, PageHeader, Pager, SearchBox, Segmented, SortTh, Stat, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";

const STATUS_TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { ordered: "blue", partially_received: "amber", received: "green", cancelled: "red", pending: "neutral" };
const PAY_TONE: Record<string, "green" | "amber" | "red"> = { paid: "green", partial: "amber", due: "red" };

export default async function PurchasesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("purchase.view_all");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : ""; const page = Number(sp.page ?? 1) || 1;
  const status = typeof sp.status === "string" ? sp.status : "all"; const payment = typeof sp.payment === "string" ? sp.payment : "all"; const sort = typeof sp.sort === "string" ? sp.sort : "-id";
  const list = await listPurchases(session, { search: q, status, payment, page, sort });
  const sym = session.business!.currencySymbol;
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const link = (o: Record<string, string | number | undefined>) => { const u = new URLSearchParams(); Object.entries({ q, status, payment, sort, page: 1, ...o }).forEach(([k, v]) => { if (v && v !== "" && v !== "all" && !(k === "page" && v === 1) && !(k === "sort" && v === "-id")) u.set(k, String(v)); }); const qs = u.toString(); return qs ? `/purchases?${qs}` : "/purchases"; };
  return (
    <div>
      <PageHeader title="Purchases" subtitle={`${list.total} records`} actions={<><LinkButton href="/contacts/suppliers">Suppliers</LinkButton>{can(session, "purchase.create") && <LinkButton href="/purchases/new" variant="primary" hotkey="F2" data-hotkey="new">New purchase</LinkButton>}</>} />
      <div className="mb-3 grid grid-cols-3 gap-3"><Stat label="Open orders" value={list.kpi.openCount} hint="ordered / partially received" href={link({ status: "open" })} tone="blue" /><Stat label="Open order value" value={fmt(list.kpi.open, sym)} /><Stat label="Payable to suppliers" value={fmt(list.kpi.due, sym)} hint="unpaid on purchases" href={link({ payment: "due" })} tone="amber" /></div>
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search no., supplier, reference…" className="w-80" hidden={{ status: status !== "all" ? status : undefined, payment: payment !== "all" ? payment : undefined }} /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "all", label: "All" }, { value: "open", label: "Open", tone: "blue" }, { value: "received", label: "Received", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
        <Segmented value={payment} href={(v) => link({ payment: v })} options={[{ value: "all", label: "Any payment" }, { value: "due", label: "Due", tone: "red" }, { value: "partial", label: "Partial", tone: "amber" }, { value: "paid", label: "Paid", tone: "green" }]} />
      </Toolbar>
      {list.rows.length === 0 ? <EmptyState title={q || status !== "all" ? "No matches" : "No purchases yet"} hint="Create a purchase order, then receive the goods to bring stock in." action={can(session, "purchase.create") && !q ? <LinkButton href="/purchases/new" variant="primary">New purchase</LinkButton> : undefined} /> : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><SortTh col="date" label="Date" sort={sort} href={(v) => link({ sort: v })} /><SortTh col="id" label="No." sort={sort} href={(v) => link({ sort: v })} /><SortTh col="supplier" label="Supplier" sort={sort} href={(v) => link({ sort: v })} /><th>Location</th><th>Reference</th><th className="num">Lines</th><th>Status</th><th>Expected</th><SortTh col="total" label="Total" sort={sort} href={(v) => link({ sort: v })} className="num" /><th className="num">Paid</th><th className="num">Due</th><th>Payment</th><th className="w-28" /></tr></thead>
            <tbody>
              {list.rows.map((r) => { const due = Number(r.grandTotal) - Number(r.paidTotal); return (
                <tr key={r.id} data-href={`/purchases/${r.id}`}>
                  <td className="tabular-nums">{new Date(r.docDate).toLocaleDateString("en-IN")}</td>
                  <td><Link href={`/purchases/${r.id}`} className="font-mono font-semibold text-brand hover:underline">{r.docNo}</Link></td>
                  <td className="font-medium">{r.supplier}</td><td>{r.location}</td><td className="text-ink-soft">{r.referenceNo ?? "—"}</td><td className="num">{Number(r.lineCount)}</td>
                  <td><Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{r.status.replace("_", " ")}</Badge></td>
                  <td className="tabular-nums text-ink-soft">{r.expectedAt ? new Date(r.expectedAt).toLocaleDateString("en-IN") : "—"}</td>
                  <td className="num font-semibold">{fmt(r.grandTotal, sym)}</td><td className="num">{fmt(r.paidTotal, sym)}</td><td className={`num ${due > 0 ? "text-amber-700" : ""}`}>{due > 0 ? fmt(due, sym) : "—"}</td>
                  <td><Badge tone={PAY_TONE[r.paymentStatus] ?? "neutral"}>{r.paymentStatus}</Badge></td>
                  <td className="!py-0.5 text-right whitespace-nowrap">{(r.status === "ordered" || r.status === "partially_received") && can(session, "purchase.receive") && <Link href={`/purchases/${r.id}/receive`} className="rounded px-2 py-1 text-[12px] font-semibold text-accent hover:bg-green-50">Receive</Link>}</td>
                </tr>); })}
            </tbody>
          </table>
          <Pager page={list.page} pages={pages} href={(p) => link({ page: p })} />
        </div>
      )}
    </div>
  );
}
