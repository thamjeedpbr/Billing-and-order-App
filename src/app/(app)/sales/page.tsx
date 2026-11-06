import { Suspense } from "react";
import Link from "next/link";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listSaleLines, listSales, salesKpis } from "@/lib/services/sales";
import { salesPage, saleLinesPage } from "@/lib/services/list-actions";
import { Button, EmptyState, Input, LinkButton, PageHeader, SearchBox, Segmented, Stat, STAT_STRIP, StatsSkeleton, TableSkeleton, Toolbar } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { SaleTable } from "@/components/tables/SaleTable";
import { DocLinesTable } from "@/components/tables/DocLinesTable";
import { paymentOptions } from "@/lib/services/purchase-options";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { localDay } from "@/lib/dates";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";

const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");

/**
 * URL params: q · status (all|draft|cancelled) · payment (all|paid|due|partial) · sort · view (orders|items) ·
 * range (all|yesterday|today|week|month|custom) · from / to (YYYY-MM-DD, used when range is custom or all) · more (1 = extra filters open).
 */
export default async function SalesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("sale.view_own");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "all"), payment = str(sp, "payment", "all"), sort = str(sp, "sort", "-id"), from = str(sp, "from"), to = str(sp, "to");
  const range = str(sp, "range", "all"), more = str(sp, "more") === "1";
  const view = str(sp, "view", "orders") === "items" ? "items" : "orders"; // order wise (default) or item wise
  // A preset range is turned into dates on the shop's clock here; "Pick dates" (or old links with from/to) use the dates as given.
  const preset = rangeDates(range, session.business!.timeZone);
  const activeRange = preset ? range : range === "custom" || from || to ? "custom" : "all";
  const params = { search: q, status, payment, sort, from: preset?.from ?? from, to: preset?.to ?? to };
  const link = linker("/sales", { q, status, payment, sort, from, to, view, range, more: more ? "1" : "" }, { status: "all", payment: "all", sort: "-id", view: "orders", range: "all" });
  const moreOpen = more || status !== "all";
  const filtered = Boolean(q || from || to || range !== "all");
  return (
    <div>
      <PageHeader
        title="Sales bills"
        subtitle="Every bill you've made. Open one to print it, share it on WhatsApp or take a payment."
        tabs={<ViewSwitch view={view} link={link} />}
        actions={
          <>
            <LinkButton href="/sales?status=draft">Drafts</LinkButton>
            {can(session, "sale.return.view") && <LinkButton href="/sales/returns">Returns</LinkButton>}
            {can(session, "sale.create") && (
              <LinkButton href="/sales/new" variant="primary" hotkey="F2" data-hotkey="new">
                <Icon name="plus" className="h-4 w-4" />New bill
              </LinkButton>
            )}
            {can(session, "pos.access") && (
              <LinkButton href="/pos" variant="money">
                Sell at counter
              </LinkButton>
            )}
          </>
        }
      />
      <Suspense fallback={<StatsSkeleton n={4} />}><Kpis session={session} link={link} /></Suspense>
      <Toolbar>
        <form className="flex flex-wrap items-center gap-2">
          <SearchBox defaultValue={q} placeholder={view === "items" ? "Bill number, customer name or product" : "Bill number, customer name or phone"} className="w-80"
            hidden={{ status: status !== "all" ? status : undefined, payment: payment !== "all" ? payment : undefined, view: view !== "orders" ? view : undefined, range: activeRange !== "all" ? activeRange : undefined, more: more ? "1" : undefined }} />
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
        {filtered && <LinkButton href={link({ q: "", from: "", to: "", range: "" })} variant="ghost">Clear</LinkButton>}
        <span className="ml-auto" />
        <LinkButton href={link({ more: moreOpen ? "" : "1", status: moreOpen ? "" : status })} variant="secondary" aria-expanded={moreOpen}>
          <Icon name="filter" className="h-4 w-4" />{moreOpen ? "Fewer filters" : "More filters"}
        </LinkButton>
        {moreOpen && (
          <div className="flex w-full flex-wrap items-center gap-2">
            <span className="text-[13.5px] text-ink-soft">Show</span>
            <Segmented value={status} href={(v) => link({ status: v, more: "1" })} options={[{ value: "all", label: "All bills" }, { value: "draft", label: "Drafts" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
          </div>
        )}
        <PayTabs payment={payment} link={link} />
      </Toolbar>
      <Suspense key={JSON.stringify({ ...params, view })} fallback={<TableSkeleton cols={view === "items" ? 8 : 6} />}>
        {view === "items" ? <ItemGrid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} /> : <Grid session={session} params={params} sort={sort} sortLink={link({ sort: "__SORT__" })} q={q} />}
      </Suspense>
    </div>
  );
}

/** Dates for a preset range on the business clock (null = not a preset, use the picked dates). */
function rangeDates(range: string, tz: string | null | undefined): { from: string; to: string } | null {
  const today = localDay(new Date(), tz);
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const day = Date.UTC(y, m - 1, d), DAY = 86_400_000;
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  switch (range) {
    case "today": return { from: today, to: today };
    case "yesterday": { const x = iso(day - DAY); return { from: x, to: x }; }
    case "week": { const sinceMonday = (new Date(day).getUTCDay() + 6) % 7; return { from: iso(day - sinceMonday * DAY), to: today }; }
    case "month": return { from: `${today.slice(0, 8)}01`, to: today };
    default: return null;
  }
}

/** All / Paid / Not paid / Part paid: the second line of the toolbar, mapped to the `payment` param. */
function PayTabs({ payment, link }: { payment: string; link: (p: Record<string, string>) => string }) {
  const tabs = [{ value: "all", label: "All" }, { value: "paid", label: "Paid" }, { value: "due", label: "Not paid" }, { value: "partial", label: "Part paid" }];
  return (
    <nav aria-label="Payment status" className="flex w-full gap-1 border-b border-line text-[14px]">
      {tabs.map((t) => (
        <Link key={t.value} href={link({ payment: t.value })} aria-current={payment === t.value ? "page" : undefined}
          className={cx("-mb-px border-b-2 px-2.5 py-1.5", payment === t.value ? "border-[var(--brand)] font-semibold text-ink" : "border-transparent font-medium text-ink-soft hover:text-ink")}>
          {t.label}
        </Link>
      ))}
    </nav>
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
async function Kpis({ session, link }: { session: Session; link: (p: Record<string, string>) => string }) {
  const k = await salesKpis(session); const sym = session.business!.currencySymbol;
  return (
    <div className={`mb-2 grid grid-cols-2 gap-2 lg:grid-cols-4 ${STAT_STRIP}`}>
      <Stat label="Today" value={fmt(k.today, sym)} hint={`${k.todayCount} bill${k.todayCount === 1 ? "" : "s"}`} />
      <Stat label="This month" value={fmt(k.month, sym)} />
      <Stat label="Still to collect" value={fmt(k.due, sym)} hint="unpaid on bills" href={link({ payment: "due" })} tone="amber" />
      <Stat label="Kept for later" value={k.drafts} hint={k.drafts === 1 ? "draft bill" : "draft bills"} href={link({ status: "draft" })} tone="blue" />
    </div>
  );
}
async function Grid({ session, params, sort, sortLink, q }: { session: Session; params: Parameters<typeof listSales>[1]; sort: string; sortLink: string; q: string }) {
  const [list, payment] = await Promise.all([listSales(session, { ...params, page: 1, pageSize: PAGE_SIZE }), can(session, "sale.add_payment") ? paymentOptions(session) : undefined]);
  return <SaleTable initial={list} loadMore={salesPage.bind(null, params)} sort={sort} sortLink={sortLink} sym={session.business!.currencySymbol} businessName={session.business!.name} payment={payment}
    can={{ pay: can(session, "sale.add_payment"), edit: can(session, "sale.update") || can(session, "sale.create"), editFinal: can(session, "sale.update"), ret: can(session, "sale.return.create"), deleteDraft: can(session, "sale.create"), cancel: can(session, "sale.cancel"), merge: can(session, "sale.merge") }}
    empty={<EmptyState title={q ? "No matches" : "No bills yet"} hint="Make one with New bill, or sell at the counter." action={can(session, "pos.access") ? <LinkButton href="/pos" variant="money">Sell at counter</LinkButton> : undefined} />} />;
}
