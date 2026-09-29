import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listSales, salesKpis } from "@/lib/services/sales";
import { salesPage } from "@/lib/services/list-actions";
import { Button, EmptyState, Input, LinkButton, PageHeader, SearchBox, Segmented, Stat, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { SaleTable } from "@/components/tables/SaleTable";
import { paymentOptions } from "@/lib/services/purchase-options";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

export default async function SalesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("sale.view_own");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "all"), payment = str(sp, "payment", "all"), sort = str(sp, "sort", "-id"), from = str(sp, "from"), to = str(sp, "to");
  const params = { search: q, status, payment, sort, from, to };
  const link = linker("/sales", { q, status, payment, sort, from, to }, { status: "all", payment: "all", sort: "-id" });
  return (
    <div>
      <PageHeader
        title="Sales"
        actions={
          <>
            <LinkButton href="/sales?status=draft">Drafts</LinkButton>
            {can(session, "sale.return.view") && <LinkButton href="/sales/returns">Returns</LinkButton>}
            {can(session, "sale.create") && (
              <LinkButton href="/sales/new" variant="primary" hotkey="F2" data-hotkey="new">
                + New sale invoice
              </LinkButton>
            )}
            {can(session, "pos.access") && (
              <LinkButton href="/pos" variant="money">
                Sell (POS)
              </LinkButton>
            )}
          </>
        }
      />
      <Suspense fallback={<StatsSkeleton n={4} />}><Kpis session={session} link={link} /></Suspense>
      <Toolbar>
        <form className="flex flex-wrap gap-1.5"><SearchBox defaultValue={q} placeholder="Invoice no., customer, mobile…" className="w-72" hidden={{ status: status !== "all" ? status : undefined, payment: payment !== "all" ? payment : undefined }} /><Input type="date" name="from" defaultValue={from} className="!w-36" /><Input type="date" name="to" defaultValue={to} className="!w-36" /><Button type="submit" variant="secondary">Find</Button>{(q || from || to) && <LinkButton href={link({ q: "", from: "", to: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "all", label: "Invoices" }, { value: "draft", label: "Drafts" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
        <Segmented value={payment} href={(v) => link({ payment: v })} options={[{ value: "all", label: "Any payment" }, { value: "due", label: "Due", tone: "red" }, { value: "partial", label: "Partial", tone: "amber" }, { value: "paid", label: "Paid", tone: "green" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={6} />}><Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} /></Suspense>
    </div>
  );
}
async function Kpis({ session, link }: { session: Session; link: (p: Record<string, string>) => string }) {
  const k = await salesKpis(session); const sym = session.business!.currencySymbol;
  return <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4"><Stat label="Today" value={fmt(k.today, sym)} hint={`${k.todayCount} bills`} tone="green" /><Stat label="This month" value={fmt(k.month, sym)} /><Stat label="Receivable" value={fmt(k.due, sym)} hint="unpaid on invoices" href={link({ payment: "due" })} tone="amber" /><Stat label="Parked / drafts" value={k.drafts} href={link({ status: "draft" })} tone="blue" /></div>;
}
async function Grid({ session, params, sort, sortLink, q }: { session: Session; params: Parameters<typeof listSales>[1]; sort: string; sortLink: string; q: string }) {
  const [list, payment] = await Promise.all([listSales(session, { ...params, page: 1, pageSize: PAGE_SIZE }), can(session, "sale.add_payment") ? paymentOptions(session) : undefined]);
  return <SaleTable initial={list} loadMore={salesPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol} businessName={session.business!.name} payment={payment}
    can={{ pay: can(session, "sale.add_payment"), edit: can(session, "sale.update") || can(session, "sale.create"), editFinal: can(session, "sale.update"), ret: can(session, "sale.return.create"), deleteDraft: can(session, "sale.create"), cancel: can(session, "sale.cancel") }} empty={<EmptyState title={q ? "No matches" : "No sales yet"} hint="Bill at the counter from Sell (POS)." action={can(session, "pos.access") ? <LinkButton href="/pos" variant="money">Open POS</LinkButton> : undefined} />} />;
}
