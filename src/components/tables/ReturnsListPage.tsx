import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listReturns, type ReturnKind } from "@/lib/services/returns";
import { returnsPage } from "@/lib/services/list-actions";
import { Button, EmptyState, Input, LinkButton, PageHeader, SearchBox, Segmented, Stat, TableSkeleton, Toolbar } from "@/components/ui";
import { ReturnTable } from "@/components/tables/ReturnTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

/** /sales/returns and /purchases/returns: one server page, the kind decides the words, links and permission. */
export async function ReturnsListPage({ kind, searchParams }: { kind: ReturnKind; searchParams: SP }) {
  const sale = kind === "sale_return";
  const session = await requirePermission(sale ? "sale.return.view" : "purchase.return.view");
  const sp = await searchParams;
  const q = str(sp, "q"), open = str(sp, "open", "all"), from = str(sp, "from"), to = str(sp, "to");
  const base = sale ? "/sales/returns" : "/purchases/returns";
  const params = { search: q, open, from, to };
  const link = linker(base, { q, open, from, to }, { open: "all" });
  return (
    <div>
      <PageHeader title={sale ? "Sales returns" : "Purchase returns"} subtitle={sale ? "Credit notes — items taken back from customers, and money-only credit notes" : "Debit notes — goods sent back to suppliers, and money-only debit notes"}
        actions={<LinkButton href={sale ? "/sales" : "/purchases"}>{sale ? "Sales list" : "Purchases"}</LinkButton>} />
      <Toolbar>
        <form className="flex flex-wrap gap-1.5"><SearchBox defaultValue={q} placeholder={sale ? "Credit note, invoice no., customer, mobile…" : "Debit note, purchase no., supplier…"} className="w-72" hidden={{ open: open !== "all" ? open : undefined }} /><Input type="date" name="from" defaultValue={from} className="!w-36" /><Input type="date" name="to" defaultValue={to} className="!w-36" /><Button type="submit" variant="secondary">Find</Button>{(q || from || to) && <LinkButton href={link({ q: "", from: "", to: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={open} href={(v) => link({ open: v })} options={[{ value: "all", label: "All" }, { value: "open", label: "Credit open", tone: "amber" }, { value: "settled", label: "Settled", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={8} />}><Grid session={session} kind={kind} params={params} q={q} /></Suspense>
    </div>
  );
}

async function Grid({ session, kind, params, q }: { session: Session; kind: ReturnKind; params: Parameters<typeof listReturns>[2]; q: string }) {
  const list = await listReturns(session, kind, { ...params, page: 1, pageSize: PAGE_SIZE });
  const sym = session.business!.currencySymbol; const sale = kind === "sale_return";
  return (<>
    <div className="stat-strip mb-2 grid grid-cols-2 gap-2">
      <Stat slim label={sale ? "Returned" : "Sent back"} value={fmt(list.kpi.value, sym)} hint={`${list.total} note${list.total === 1 ? "" : "s"} with these filters`} />
      <Stat slim label="Credit still open" value={fmt(list.kpi.open, sym)} hint={sale ? "not yet refunded or set against a bill" : "not yet refunded by the supplier or set against a bill"} tone={Number(list.kpi.open) > 0.005 ? "amber" : "green"} />
    </div>
    <ReturnTable initial={list} loadMore={returnsPage.bind(null, kind, params)} sym={sym} kind={kind} canPrint={!sale || can(session, "sale.print")}
      empty={<EmptyState title={q ? "No matches" : sale ? "No sales returns yet" : "No purchase returns yet"} hint={sale ? "Take items back with Return items on an invoice." : "Send goods back with Return to supplier on a purchase."} />} />
  </>);
}
