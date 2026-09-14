import Link from "next/link";
import { requirePermission, can } from "@/lib/auth/session";
import { listStockDocs } from "@/lib/services/inventory";
import { Badge, Button, EmptyState, LinkButton, PageHeader, Pager, SearchBox, Segmented, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";

const TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { final: "green", received: "green", in_transit: "blue", partially_received: "amber", draft: "neutral", cancelled: "red" };

export async function StockDocList({ type, searchParams }: { type: "stock_adjustment" | "stock_transfer"; searchParams: SP }) {
  const isAdj = type === "stock_adjustment";
  const session = await requirePermission(isAdj ? "stock.adjust.view" : "stock.transfer.view");
  const sp = await searchParams; const q = typeof sp.q === "string" ? sp.q : ""; const page = Number(sp.page ?? 1) || 1; const status = typeof sp.status === "string" ? sp.status : "all";
  const list = await listStockDocs(session, type, { page, status, search: q });
  const base = isAdj ? "/inventory/adjustments" : "/inventory/transfers"; const sym = session.business!.currencySymbol;
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const link = (x: Record<string, string | number | undefined>) => { const u = new URLSearchParams(); Object.entries({ q, status, page: 1, ...x }).forEach(([k, v]) => { if (v && v !== "" && v !== "all" && !(k === "page" && v === 1)) u.set(k, String(v)); }); const qs = u.toString(); return qs ? `${base}?${qs}` : base; };
  return (
    <div>
      <PageHeader title={isAdj ? "Stock adjustments" : "Stock transfers"} subtitle={`${list.total} records`} actions={<><LinkButton href="/inventory/stock">Stock</LinkButton>{can(session, isAdj ? "stock.adjust.create" : "stock.transfer.create") && <LinkButton href={`${base}/new`} variant="primary" hotkey="F2" data-hotkey="new">{isAdj ? "New adjustment" : "New transfer"}</LinkButton>}</>} />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="Search no. or reference…" className="w-72" hidden={{ status: status !== "all" ? status : undefined }} /><Button type="submit" variant="secondary">Find</Button></form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={isAdj ? [{ value: "all", label: "All" }, { value: "final", label: "Posted", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }] : [{ value: "all", label: "All" }, { value: "draft", label: "Draft" }, { value: "in_transit", label: "In transit", tone: "blue" }, { value: "received", label: "Received", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
      </Toolbar>
      {list.rows.length === 0 ? <EmptyState title={isAdj ? "No adjustments yet" : "No transfers yet"} /> : (
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th>Date</th><th>No.</th>{isAdj ? <><th>Location</th><th>Reason</th></> : <><th>From</th><th>To</th></>}<th>Reference</th><th className="num">Lines</th><th className="num">Value</th><th>Status</th><th>By</th></tr></thead>
            <tbody>{list.rows.map((r) => (
              <tr key={r.d.id} data-href={`${base}/${r.d.id}`}>
                <td className="tabular-nums">{new Date(r.d.docDate).toLocaleDateString("en-IN")}</td>
                <td><Link href={`${base}/${r.d.id}`} className="font-mono font-semibold text-brand hover:underline">{r.d.docNo}</Link></td>
                {isAdj ? <><td>{r.location}</td><td>{r.reason ?? "—"}</td></> : <><td>{r.location}</td><td>{r.toLocation ?? "—"}</td></>}
                <td className="text-ink-soft">{r.d.referenceNo ?? "—"}</td><td className="num">{Number(r.lines)}</td><td className="num">{fmt(r.d.grandTotal, sym)}</td>
                <td><Badge tone={TONE[r.d.status] ?? "neutral"}>{r.d.status.replace("_", " ")}</Badge></td><td className="text-ink-soft">{r.by}</td>
              </tr>))}</tbody>
          </table>
          <Pager page={list.page} pages={pages} href={(p) => link({ page: p })} />
        </div>
      )}
    </div>
  );
}
