import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listSaleLines, listSales, saleListKpis, salePaymentCounts, salesKpis } from "@/lib/services/sales";
import { agentFilterOptions } from "@/lib/services/commissions";
import { AgentFilter } from "@/components/commissions/AgentFilter";
import { salesPage, saleLinesPage } from "@/lib/services/list-actions";
import { Button, EmptyState, Input, LinkButton, LinkTabs, PageHeader, SearchBox, Segmented, Stat, STAT_STRIP, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { SaleTable } from "@/components/tables/SaleTable";
import { DocLinesTable } from "@/components/tables/DocLinesTable";
import { paymentOptions } from "@/lib/services/purchase-options";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { dayStartOf, periodLabel, presetRange } from "@/lib/dates";
import { fmtDateShort } from "@/lib/format";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

const STATUS_OPTS = [{ value: "all", label: "All bills" }, { value: "draft", label: "Drafts" }, { value: "cancelled", label: "Cancelled", tone: "red" as const }];

/**
 * URL params: q · agent (a sales agent's id) · status (all|draft|cancelled) · payment (all|paid|owing|due|partial; owing = due + partial) · sort · view (orders|items) ·
 * range (all|yesterday|today|week|month|custom) · from / to (YYYY-MM-DD, used when range is custom or all) · more (1 = extra filters open).
 */
export default async function SalesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("sale.view_own");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "all"), payment = str(sp, "payment", "all"), sort = str(sp, "sort", "-id"), from = str(sp, "from"), to = str(sp, "to");
  const range = str(sp, "range", "all"), more = str(sp, "more") === "1";
  const view = str(sp, "view", "orders") === "items" ? "items" : "orders"; // order wise (default) or item wise
  // A preset range is turned into dates on the shop's clock here; "Pick dates" (or old links with from/to) use the dates as given.
  const preset = presetRange(range, session.business!.timeZone, dayStartOf(session.business));
  const activeRange = preset ? range : range === "custom" || from || to ? "custom" : "all";
  const agents = await agentFilterOptions(session), agent = agents.find((a) => String(a.id) === str(sp, "agent"))?.id;
  const params = { search: q, status, payment, agent, sort, from: preset?.from ?? from, to: preset?.to ?? to };
  const link = linker("/sales", { q, status, payment, agent: agent ? String(agent) : "", sort, from, to, view, range, more: more ? "1" : "" }, { status: "all", payment: "all", sort: "-id", view: "orders", range: "all" });
  const moreOpen = more || status !== "all";
  const filtered = Boolean(q || agent || from || to || range !== "all");
  return (
    <div>
      <PageHeader
        title="Sales bills"
        subtitle="Every bill you've made. Open one to print it, share it on WhatsApp or take a payment."
        tabs={<ViewSwitch view={view} link={link} />}
        actions={
          <>
            {(can(session, "sale.draft.view_own") || can(session, "sale.draft.view_all")) && <LinkButton href="/sales?status=draft">Drafts</LinkButton>}
            {can(session, "sale.return.view") && <LinkButton href="/sales/returns">Returns</LinkButton>}
            {can(session, "sale.create") && (
              <LinkButton href="/sales/new" variant="primary" hotkey="F2" data-hotkey="new">
                <Icon name="plus" className="h-4 w-4" />New bill
              </LinkButton>
            )}
            {can(session, "pos.access") && (
              <LinkButton href="/pos" variant="money" {...(can(session, "sale.create") ? { "data-phone": "hide" } : {})}>
                Sell at counter
              </LinkButton>
            )}
          </>
        }
      />
      {/* the tiles follow the list: no filter = the shop's usual four, any filter = the bills shown, added up */}
      <Suspense key={`kpi${JSON.stringify({ ...params, sort: "", view })}`} fallback={<StatsSkeleton n={4} slim />}>
        {q || agent || params.from || params.to || status !== "all" || payment !== "all"
          ? <ShownKpis session={session} params={params} items={view === "items"} link={link} label={periodLabel(activeRange, params.from, params.to, fmtDateShort, "Bills shown")} />
          : <Kpis session={session} link={link} />}
      </Suspense>
      <Toolbar filters={moreOpen ? null : <Segmented value={status} href={(v) => link({ status: v })} options={STATUS_OPTS} />}>
        <form className="flex flex-wrap items-center gap-2">
          <SearchBox defaultValue={q} placeholder={view === "items" ? "Bill number, customer name or product" : "Bill number, customer name or phone"} className="w-80"
            hidden={{ agent: agent ? String(agent) : undefined, status: status !== "all" ? status : undefined, payment: payment !== "all" ? payment : undefined, view: view !== "orders" ? view : undefined, range: activeRange !== "all" ? activeRange : undefined, more: more ? "1" : undefined }} />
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
        {agents.length > 0 && <AgentFilter value={agent ? String(agent) : ""} agents={agents} baseHref={link({ agent: "" })} aria-label="Sales agent" />}
        {filtered && <LinkButton href={link({ q: "", agent: "", from: "", to: "", range: "" })} variant="ghost">Clear</LinkButton>}
        <span className="ml-auto" />
        <LinkButton href={link({ more: moreOpen ? "" : "1", status: moreOpen ? "" : status })} variant="secondary" aria-expanded={moreOpen}>
          <Icon name="filter" className="h-4 w-4" />{moreOpen ? "Fewer filters" : "More filters"}
        </LinkButton>
        {moreOpen && (
          <div className="flex w-full flex-wrap items-center gap-2">
            <span className="text-[13.5px] text-ink-soft">Show</span>
            <Segmented value={status} href={(v) => link({ status: v, more: "1" })} options={STATUS_OPTS} />
          </div>
        )}
        {/* the tabs draw at once; their bill counts follow (order-wise view only: item-wise rows are lines, not bills) */}
        <Suspense key={JSON.stringify(params)} fallback={<LinkTabs label="Payment status" value={payment} href={(v) => link({ payment: v })} tabs={PAY_TABS} />}>
          {view === "items" ? <LinkTabs label="Payment status" value={payment} href={(v) => link({ payment: v })} tabs={PAY_TABS} /> : <PayTabs session={session} params={params} payment={payment} link={link} />}
        </Suspense>
      </Toolbar>
      <Suspense key={JSON.stringify({ ...params, view })} fallback={<TableSkeleton cols={view === "items" ? 8 : 6} />}>
        {view === "items" ? <ItemGrid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} /> : <Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} />}
      </Suspense>
    </div>
  );
}

/** Order wise = one row per bill (default); item wise = every line of every bill. */
function ViewSwitch({ view, link }: { view: string; link: (p: Record<string, string>) => string }) {
  return <Segmented value={view} href={(v) => link({ view: v })} options={[{ value: "orders", label: "Order wise" }, { value: "items", label: "Item wise" }]} />;
}
async function ItemGrid({ session, params, sort, sortLink, q }: { session: Session; params: Parameters<typeof listSaleLines>[1]; sort: string; sortLink: string; q: string }) {
  const list = await listSaleLines(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  return <DocLinesTable kind="sale" initial={list} loadMore={saleLinesPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol}
    empty={<EmptyState title={q ? "No matches" : "No bills yet"} hint="Every item of every bill shows here." />} />;
}
const PAY_TABS = [{ value: "all", label: "All" }, { value: "paid", label: "Paid" }, { value: "owing", label: "To collect" }, { value: "due", label: "Not paid" }, { value: "partial", label: "Part paid" }];
async function PayTabs({ session, params, payment, link }: { session: Session; params: Parameters<typeof listSales>[1]; payment: string; link: (p: Record<string, string>) => string }) {
  const n = await salePaymentCounts(session, params);
  return <LinkTabs label="Payment status" value={payment} href={(v) => link({ payment: v })} tabs={PAY_TABS.map((t) => ({ ...t, count: n[t.value] }))} />;
}
async function Kpis({ session, link }: { session: Session; link: (p: Record<string, string>) => string }) {
  const k = await salesKpis(session); const sym = session.business!.currencySymbol;
  return (
    <div className={`mb-2 grid grid-cols-2 gap-2 lg:grid-cols-4 ${STAT_STRIP}`}>
      <Stat slim label="Today" value={fmt(k.today, sym)} hint={`${k.todayCount} bill${k.todayCount === 1 ? "" : "s"}`} />
      <Stat slim label="This month" value={fmt(k.month, sym)} />
      <Stat slim label="Still to collect" value={fmt(k.due, sym)} hint="unpaid on bills" href={link({ payment: "owing" })} tone="amber" />
      <Stat slim label="Kept for later" value={k.drafts} hint={k.drafts === 1 ? "draft bill" : "draft bills"} href={link({ status: "draft" })} tone="blue" />
    </div>
  );
}
/** Any filter on: the same bills as the list under it. */
async function ShownKpis({ session, params, items, link, label }: { session: Session; params: Parameters<typeof listSales>[1]; items: boolean; link: (p: Record<string, string>) => string; label: string }) {
  const k = await saleListKpis(session, params, items); const sym = session.business!.currencySymbol;
  const only = params.status === "draft" ? "draft" : params.status === "cancelled" ? "cancelled" : "";
  return (
    <div className={`mb-2 grid grid-cols-2 gap-2 lg:grid-cols-4 ${STAT_STRIP}`}>
      <Stat slim label={label} value={fmt(k.total, sym)} hint={`${k.bills} ${only ? `${only} ` : ""}bill${k.bills === 1 ? "" : "s"}`} />
      {!only && <>
        <Stat slim label="Collected" value={fmt(k.paid, sym)} hint="on these bills" />
        <Stat slim label="Still to collect" value={fmt(k.due, sym)} hint="on these bills" href={link({ payment: "owing" })} tone="amber" />
      </>}
      {only !== "draft" && <Stat slim label="Kept for later" value={k.drafts} hint={k.drafts === 1 ? "draft bill" : "draft bills"} href={link({ status: "draft", payment: "" })} tone="blue" />}
    </div>
  );
}
async function Grid({ session, params, sort, sortLink, q }: { session: Session; params: Parameters<typeof listSales>[1]; sort: string; sortLink: string; q: string }) {
  const [list, payment] = await Promise.all([listSales(session, { ...params, page: 1, pageSize: PAGE_SIZE }), can(session, "sale.add_payment") ? paymentOptions(session) : undefined]);
  return <SaleTable initial={list} loadMore={salesPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol} businessName={session.business!.name} payment={payment}
    can={{ print: can(session, "sale.print"), share: can(session, "sale.share"), pay: can(session, "sale.add_payment"), edit: can(session, "sale.update") || can(session, "sale.create"), editFinal: can(session, "sale.update"), ret: can(session, "sale.return.create"), deleteDraft: can(session, "sale.create"), cancel: can(session, "sale.cancel"), merge: can(session, "sale.merge") }}
    empty={<EmptyState title={q ? "No matches" : "No bills yet"} hint="Make one with New bill, or sell at the counter." action={can(session, "pos.access") ? <LinkButton href="/pos" variant="money" {...(can(session, "sale.create") ? { "data-phone": "hide" } : {})}>Sell at counter</LinkButton> : undefined} />} />;
}
