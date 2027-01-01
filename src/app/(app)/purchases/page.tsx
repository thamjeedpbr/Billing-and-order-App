import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listPurchaseLines, listPurchases, purchaseKpis, purchaseListKpis, purchasePaymentCounts } from "@/lib/services/purchases";
import { purchasesPage, purchaseLinesPage } from "@/lib/services/list-actions";
import { Button, EmptyState, Input, LinkButton, LinkTabs, PageHeader, SearchBox, Segmented, Stat, STAT_STRIP, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { PurchaseTable } from "@/components/tables/PurchaseTable";
import { DocLinesTable } from "@/components/tables/DocLinesTable";
import { paymentOptions } from "@/lib/services/purchase-options";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { dayStartOf, periodLabel, presetRange } from "@/lib/dates";
import { fmtDateShort } from "@/lib/format";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

/**
 * Purchases list, built like the Sales bills list.
 * URL params: q · status (all|open|received|cancelled) · payment (all|paid|owing|due|partial; owing = due + partial) · sort · view (orders|items) ·
 * range (all|yesterday|today|week|month|custom) · from / to (YYYY-MM-DD, used when range is custom or all).
 */
export default async function PurchasesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("purchase.view_all");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "all"), payment = str(sp, "payment", "all"), sort = str(sp, "sort", "-id"), from = str(sp, "from"), to = str(sp, "to");
  const range = str(sp, "range", "all");
  const view = str(sp, "view", "orders") === "items" ? "items" : "orders"; // one row per purchase (default) or per item
  // A quick range becomes dates on the shop's clock here; "Pick dates" uses the dates as given.
  const preset = presetRange(range, session.business!.timeZone, dayStartOf(session.business));
  const activeRange = preset ? range : range === "custom" || from || to ? "custom" : "all";
  const params = { search: q, status, payment, sort, from: preset?.from ?? from, to: preset?.to ?? to };
  const link = linker("/purchases", { q, status, payment, sort, from, to, view, range }, { status: "all", payment: "all", sort: "-id", view: "orders", range: "all" });
  const filtered = Boolean(q || from || to || range !== "all" || status !== "all");
  return (
    <div>
      <PageHeader
        title="Purchases"
        subtitle="Everything you bought. Open one to receive the stock, pay the supplier or send items back."
        tabs={<Segmented value={view} href={(v) => link({ view: v })} options={[{ value: "orders", label: "Order wise" }, { value: "items", label: "Item wise" }]} />}
        actions={<>
          {can(session, "contact.supplier.view_all") && <LinkButton href="/contacts/suppliers">Suppliers</LinkButton>}
          {can(session, "purchase.return.view") && <LinkButton href="/purchases/returns">Returns</LinkButton>}
          {can(session, "purchase.create") && <LinkButton href="/purchases/new" variant="primary" hotkey="F2" data-hotkey="new"><Icon name="plus" className="h-4 w-4" />Buy stock</LinkButton>}
        </>}
      />
      {/* the tiles follow the list: no filter = what is open now, any filter = the purchases shown, added up */}
      <Suspense key={`kpi${JSON.stringify({ ...params, sort: "", view })}`} fallback={<StatsSkeleton slim />}>
        {q || params.from || params.to || status !== "all" || payment !== "all"
          ? <ShownKpis session={session} params={params} items={view === "items"} link={link} label={periodLabel(activeRange, params.from, params.to, fmtDateShort, "Purchases shown")} />
          : <Kpis session={session} link={link} />}
      </Suspense>
      <Toolbar>
        <form className="flex flex-wrap items-center gap-2">
          <SearchBox defaultValue={q} placeholder={view === "items" ? "Purchase number, supplier or item" : "Purchase number or supplier"} className="w-80"
            hidden={{ status: status !== "all" ? status : undefined, payment: payment !== "all" ? payment : undefined, view: view !== "orders" ? view : undefined, range: activeRange !== "all" ? activeRange : undefined }} />
          {activeRange === "custom" && (
            <>
              <Input type="date" name="from" defaultValue={from} aria-label="From date" className="!w-36" />
              <span className="text-[13px] text-ink-soft">to</span>
              <Input type="date" name="to" defaultValue={to} aria-label="To date" className="!w-36" />
              <Button type="submit" variant="secondary">Find</Button>
            </>
          )}
        </form>
        <div className="max-w-full overflow-x-auto [&_a]:whitespace-nowrap">
          <Segmented value={activeRange} href={(v) => (v === "custom" ? link({ range: "custom" }) : link({ range: v, from: "", to: "" }))}
            options={[{ value: "yesterday", label: "Yesterday" }, { value: "today", label: "Today" }, { value: "week", label: "This week" }, { value: "month", label: "This month" }, { value: "custom", label: "Pick dates" }]} />
        </div>
        {filtered && <LinkButton href={link({ q: "", from: "", to: "", range: "", status: "" })} variant="ghost">Clear</LinkButton>}
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "all", label: "All" }, { value: "open", label: "Not here yet" }, { value: "received", label: "Received" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
        {/* the tabs draw at once; their counts follow (order-wise view only: item-wise rows are lines) */}
        <Suspense key={JSON.stringify(params)} fallback={<LinkTabs label="Payment status" value={payment} href={(v) => link({ payment: v })} tabs={PAY_TABS} />}>
          {view === "items" ? <LinkTabs label="Payment status" value={payment} href={(v) => link({ payment: v })} tabs={PAY_TABS} /> : <PayTabs session={session} params={params} payment={payment} link={link} />}
        </Suspense>
      </Toolbar>
      <Suspense key={JSON.stringify({ ...params, view })} fallback={<TableSkeleton cols={view === "items" ? 8 : 7} />}>
        {view === "items" ? <ItemGrid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} filtered={filtered} />
          : <Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} filtered={filtered} />}
      </Suspense>
    </div>
  );
}

/** Item wise: every item of every purchase (Order wise is the default). */
async function ItemGrid({ session, params, sort, sortLink, filtered }: { session: Session; params: Parameters<typeof listPurchaseLines>[1]; sort: string; sortLink: string; filtered: boolean }) {
  const list = await listPurchaseLines(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return <DocLinesTable kind="purchase" initial={list} loadMore={purchaseLinesPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol}
    empty={<EmptyState title={filtered ? "Nothing matches" : "No purchases yet"} hint={filtered ? "Try another date or clear the search." : "Every item of every purchase shows here."} />} />;
}
const PAY_TABS = [{ value: "all", label: "All" }, { value: "paid", label: "Paid" }, { value: "owing", label: "To pay" }, { value: "due", label: "Not paid" }, { value: "partial", label: "Part paid" }];
async function PayTabs({ session, params, payment, link }: { session: Session; params: Parameters<typeof listPurchases>[1]; payment: string; link: (p: Record<string, string>) => string }) {
  const n = await purchasePaymentCounts(session, params);
  return <LinkTabs label="Payment status" value={payment} href={(v) => link({ payment: v })} tabs={PAY_TABS.map((t) => ({ ...t, count: n[t.value] }))} />;
}
async function Kpis({ session, link }: { session: Session; link: (p: Record<string, string>) => string }) {
  const kpi = await purchaseKpis(session); const sym = session.business!.currencySymbol;
  return (
    <div className={`mb-2 grid grid-cols-3 gap-2 ${STAT_STRIP}`}>
      <Stat slim label="Still to come" value={kpi.openCount} hint={kpi.openCount === 1 ? "purchase not fully received" : "purchases not fully received"} href={link({ status: "open" })} tone="blue" />
      <Stat slim label="Worth" value={fmt(kpi.open, sym)} hint="of stock still to come" />
      <Stat slim label="You owe suppliers" value={fmt(kpi.due, sym)} hint="not paid on purchases" href={link({ payment: "owing" })} tone="amber" />
    </div>
  );
}
/** Any filter on: the same purchases as the list under it. */
async function ShownKpis({ session, params, items, link, label }: { session: Session; params: Parameters<typeof listPurchases>[1]; items: boolean; link: (p: Record<string, string>) => string; label: string }) {
  const k = await purchaseListKpis(session, params, items); const sym = session.business!.currencySymbol;
  const cancelled = params.status === "cancelled";
  return (
    <div className={`mb-2 grid grid-cols-2 gap-2 lg:grid-cols-4 ${STAT_STRIP}`}>
      <Stat slim label={label} value={fmt(k.total, sym)} hint={`${k.count} ${cancelled ? "cancelled " : ""}purchase${k.count === 1 ? "" : "s"}`} />
      {!cancelled && <>
        <Stat slim label="Paid" value={fmt(k.paid, sym)} hint="on these purchases" />
        <Stat slim label="You owe suppliers" value={fmt(k.due, sym)} hint="on these purchases" href={link({ payment: "owing" })} tone="amber" />
        <Stat slim label="Still to come" value={fmt(k.open, sym)} hint={`${k.openCount} not fully received`} href={link({ status: "open" })} tone="blue" />
      </>}
    </div>
  );
}
async function Grid({ session, params, sort, sortLink, filtered }: { session: Session; params: Parameters<typeof listPurchases>[1]; sort: string; sortLink: string; filtered: boolean }) {
  const [list, payment] = await Promise.all([listPurchases(session, { ...params, page: 1, pageSize: PAGE_SIZE }), (can(session, "purchase.add_payment") && can(session, "payment.pay_supplier")) ? paymentOptions(session) : undefined]);
  return <PurchaseTable initial={list} loadMore={purchasesPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol} payment={payment}
    can={{ edit: can(session, "purchase.update"), pay: (can(session, "purchase.add_payment") && can(session, "payment.pay_supplier")), receive: can(session, "purchase.receive"), ret: can(session, "purchase.return.create"), cancel: can(session, "purchase.delete") && can(session, "purchase.update_status"), revert: can(session, "purchase.revert_receipt") }}
    empty={<EmptyState title={filtered ? "Nothing matches" : "No purchases yet"} hint={filtered ? "Try another date or clear the search." : "Use Buy stock when something comes from a supplier. The stock and what you owe are worked out for you."}
      action={can(session, "purchase.create") && !filtered ? <LinkButton href="/purchases/new" variant="primary">Buy stock</LinkButton> : undefined} />} />;
}
