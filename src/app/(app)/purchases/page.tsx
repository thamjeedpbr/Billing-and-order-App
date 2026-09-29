import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listPurchaseLines, listPurchases, purchaseKpis } from "@/lib/services/purchases";
import { purchasesPage, purchaseLinesPage } from "@/lib/services/list-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Stat, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { PurchaseTable } from "@/components/tables/PurchaseTable";
import { DocLinesTable } from "@/components/tables/DocLinesTable";
import { paymentOptions } from "@/lib/services/purchase-options";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

export default async function PurchasesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("purchase.view_all");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "all"), payment = str(sp, "payment", "all"), sort = str(sp, "sort", "-id");
  const view = str(sp, "view", "orders") === "items" ? "items" : "orders"; // order wise (default) or item wise
  const params = { search: q, status, payment, sort };
  const link = linker("/purchases", { q, status, payment, sort, view }, { status: "all", payment: "all", sort: "-id", view: "orders" });
  return (
    <div>
      <PageHeader title="Purchases" tabs={<Segmented value={view} href={(v) => link({ view: v })} options={[{ value: "orders", label: "Order wise" }, { value: "items", label: "Item wise" }]} />} actions={<><LinkButton href="/contacts/suppliers">Suppliers</LinkButton>{can(session, "purchase.return.view") && <LinkButton href="/purchases/returns">Returns</LinkButton>}{can(session, "purchase.create") && <LinkButton href="/purchases/new" variant="primary" hotkey="F2" data-hotkey="new">New purchase</LinkButton>}</>} />
      <Suspense fallback={<StatsSkeleton />}><Kpis session={session} link={link} /></Suspense>
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder={view === "items" ? "Search no., supplier, product…" : "Search no., supplier, reference…"} className="w-80" hidden={{ status: status !== "all" ? status : undefined, payment: payment !== "all" ? payment : undefined, view: view !== "orders" ? view : undefined }} /><Button type="submit" variant="secondary">Find</Button>{q && <LinkButton href={link({ q: "" })} variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "all", label: "All" }, { value: "open", label: "Open", tone: "blue" }, { value: "received", label: "Received", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
        <Segmented value={payment} href={(v) => link({ payment: v })} options={[{ value: "all", label: "Any payment" }, { value: "due", label: "Due", tone: "red" }, { value: "partial", label: "Partial", tone: "amber" }, { value: "paid", label: "Paid", tone: "green" }]} />
      </Toolbar>
      <Suspense key={JSON.stringify({ ...params, view })} fallback={<TableSkeleton cols={view === "items" ? 8 : 7} />}>
        {view === "items" ? <ItemGrid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} status={status} />
          : <Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} status={status} />}
      </Suspense>
    </div>
  );
}

/** Item wise: every line of every purchase (the Order wise grid is the default). */
async function ItemGrid({ session, params, sort, sortLink, q, status }: { session: Session; params: Parameters<typeof listPurchaseLines>[1]; sort: string; sortLink: string; q: string; status: string }) {
  const list = await listPurchaseLines(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return <DocLinesTable kind="purchase" initial={list} loadMore={purchaseLinesPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol}
    empty={<EmptyState title={q || status !== "all" ? "No matches" : "No purchases yet"} hint="Every item of every purchase shows here." />} />;
}
async function Kpis({ session, link }: { session: Session; link: (p: Record<string, string>) => string }) {
  const kpi = await purchaseKpis(session); const sym = session.business!.currencySymbol;
  return <div className="mb-3 grid grid-cols-3 gap-3"><Stat label="Open orders" value={kpi.openCount} hint="ordered / partially received" href={link({ status: "open" })} tone="blue" /><Stat label="Open order value" value={fmt(kpi.open, sym)} /><Stat label="Payable to suppliers" value={fmt(kpi.due, sym)} hint="unpaid on purchases" href={link({ payment: "due" })} tone="amber" /></div>;
}
async function Grid({ session, params, sort, sortLink, q, status }: { session: Session; params: Parameters<typeof listPurchases>[1]; sort: string; sortLink: string; q: string; status: string }) {
  const [list, payment] = await Promise.all([listPurchases(session, { ...params, page: 1, pageSize: PAGE_SIZE }), can(session, "purchase.add_payment") ? paymentOptions(session) : undefined]);
  return <PurchaseTable initial={list} loadMore={purchasesPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol} payment={payment}
    can={{ edit: can(session, "purchase.update"), pay: can(session, "purchase.add_payment"), receive: can(session, "purchase.receive"), ret: can(session, "purchase.return.create"), cancel: can(session, "purchase.delete") && can(session, "purchase.update_status") }}
    empty={<EmptyState title={q || status !== "all" ? "No matches" : "No purchases yet"} hint="Create a purchase order, then receive the goods to bring stock in." action={can(session, "purchase.create") && !q ? <LinkButton href="/purchases/new" variant="primary">New purchase</LinkButton> : undefined} />} />;
}
