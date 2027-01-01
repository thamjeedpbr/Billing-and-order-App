import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listSalesOrders, queuePathFor, salesOrdersKpis } from "@/lib/services/sales-orders";
import {
  Button,
  EmptyState,
  Input,
  LinkButton,
  PageHeader,
  SearchBox,
  Segmented,
  Stat,
  StatsSkeleton,
  TableSkeleton,
  Toolbar,
  STAT_STRIP,
} from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { SalesOrdersTable } from "@/components/tables/SalesOrdersTable";
import { salesOrdersPage } from "@/lib/services/list-actions";
import { QueueLinkCard } from "@/components/sales-orders/QueueLinkCard";
import { shareOrigin } from "@/lib/desktop/lan";
import { NoNewOrders } from "@/components/orders/OrderAlerts";
import { BoardTabs } from "@/components/sales-orders/BoardTabs";
import { LiveRefresh } from "@/components/sales-orders/LiveRefresh";
import { KitchenPrintAlert } from "@/components/print/KitchenPrintAlert";
import { liveTopic } from "@/lib/live";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";
import { getDb, schema } from "@/lib/db/client";
import { and, eq, isNull } from "drizzle-orm";
import { enabledModules } from "@/lib/auth/modules";

export default async function SalesOrdersPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("sales_order.view_all");
  const sp = await searchParams;
  const q = str(sp, "q");
  const status = str(sp, "status", "active");
  const orderType = str(sp, "type", "all");
  const from = str(sp, "from", "all");
  const when = str(sp, "when", "all");
  const date = str(sp, "date");
  const pay = str(sp, "pay", "all"); // phones: in the filter sheet only
  // docs/27 — online orders (the shop front): a filter and a tile, only with the Online store module
  const online = enabledModules(session).some((m) => m === "ecommerce" || m === "qr_menu");

  const params = { search: q, status, orderType, from: online ? from : "all", when, date, pay };
  const link = linker("/sales/orders", { q, status, type: orderType, from, when, date, pay }, { status: "active", type: "all", from: "all", when: "all", pay: "all" });

  // Fetch locations for queue display links
  const db = await getDb();
  const bid = session.business!.id;
  const locationRows = await db.select({ id: schema.locations.id, name: schema.locations.name })
    .from(schema.locations)
    .where(and(eq(schema.locations.businessId, bid), isNull(schema.locations.deletedAt)))
    .orderBy(schema.locations.id);
  const [locations, topics] = await Promise.all([
    Promise.all(locationRows.map(async (l) => ({ ...l, path: await queuePathFor(session, l.id) }))),
    Promise.all(locationRows.map((l) => liveTopic(l.id))),
  ]);

  return (
    <div>
      <LiveRefresh topics={topics} />
      {locationRows.map((l, i) => <KitchenPrintAlert key={l.id} channel={topics[i] ?? null} locationId={Number(l.id)} />)}
      <PageHeader
        title="Sales Orders"
        phoneTitle="Orders"
        subtitle="Kitchen, dine-in, takeaway & delivery orders"
        actions={
          <>
            {can(session, "pos.access") && (
              <LinkButton href="/pos" variant="primary" hotkey="F2" data-hotkey="new" {...(can(session, "sale.create") ? { "data-phone": "hide" } : {})}>
                Take Order (POS)
              </LinkButton>
            )}
            {can(session, "sales_order.create") && (
              <LinkButton href="/sales/new?order=1" data-phone="new">Take Order (table view)</LinkButton>
            )}
          </>
        }
      />

      <Suspense fallback={<StatsSkeleton n={4} slim />}>
        <Kpis session={session} params={params} link={link} status={status} online={online} />
      </Suspense>

      <Toolbar tabParam="status" filters={<Segmented label="Payment" value={pay} href={(v) => link({ pay: v })} options={[{ value: "all", label: "All" }, { value: "paid", label: "Paid" }, { value: "unpaid", label: "Not paid" }]} />}>
        <form className="flex flex-wrap gap-1.5">
          <SearchBox
            defaultValue={q}
            placeholder="Token #, order no., customer…"
            className="w-72"
            hidden={{ status: status !== "all" ? status : undefined, type: orderType !== "all" ? orderType : undefined, from: from !== "all" ? from : undefined, when: when !== "all" ? when : undefined, pay: pay !== "all" ? pay : undefined }}
          />
          <Input type="date" name="date" defaultValue={date} className="!w-36 max-sm:!hidden" aria-label="Delivery date" title="Orders to deliver on this date" />
          <Button type="submit" variant="secondary">
            Find
          </Button>
          {(q || date) && (
            <LinkButton href={link({ q: "", date: "" })} variant="ghost">
              Clear
            </LinkButton>
          )}
        </form>
        <span className="ml-auto" />
        <Segmented
          value={date ? "" : when}
          href={(v) => link({ when: v, date: "" })}
          options={[
            { value: "all", label: "Any day" },
            { value: "today", label: "Today", tone: "blue" },
            { value: "tomorrow", label: "Tomorrow", tone: "amber" },
            { value: "upcoming", label: "Upcoming" },
            { value: "overdue", label: "Overdue", tone: "red" },
          ]}
        />
        {online && <div className="max-sm:hidden"><Segmented label="Came from"
          value={from}
          href={(v) => link({ from: v })}
          options={[
            { value: "all", label: "All" },
            { value: "online", label: "Online", tone: "blue" },
            { value: "shop", label: "In shop" },
          ]}
        /></div>}
        <div className="max-sm:hidden"><Segmented
          value={orderType}
          href={(v) => link({ type: v })}
          options={[
            { value: "all", label: "All types" },
            { value: "takeaway", label: "Takeaway" },
            { value: "dine_in", label: "Dine-in" },
            { value: "delivery", label: "Delivery" },
          ]}
        /></div>
        <div data-phone="hide" className="max-sm:hidden"><Segmented
          value={status}
          href={(v) => link({ status: v })}
          options={[
            { value: "active", label: "Active", tone: "amber" },
            { value: "new", label: "New", tone: "blue" },
            { value: "preparing", label: "Preparing", tone: "blue" },
            { value: "ready", label: "Ready", tone: "green" },
            { value: "to_deliver", label: "To deliver", tone: "green" },
            { value: "delivered", label: "Delivered" },
            { value: "cancelled", label: "Cancelled", tone: "red" },
            { value: "all", label: "All" },
          ]}
        /></div>
      </Toolbar>

      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={9} />}>
        <OrdersGrid session={session} params={params} />
      </Suspense>

      <div className="mt-6 max-sm:hidden">
        <QueueLinkCard locations={locations} origin={await shareOrigin()} />
      </div>
    </div>
  );
}

async function Kpis({ session, params, link, status, online }: { session: Session; params: Parameters<typeof listSalesOrders>[1]; link: (p: Record<string, string>) => string; status: string; online: boolean }) {
  const filtered = !!(params.search || params.date || params.orderType !== "all" || params.from !== "all" || params.when !== "all" || params.pay !== "all");
  // the counts follow the filters; orders waiting to be accepted are an alert, so that one always counts them all
  const [k, every] = await Promise.all([salesOrdersKpis(session, params), online && filtered ? salesOrdersKpis(session) : null]);
  const o = every ?? k;
  const sym = session.business!.currencySymbol;
  const tabs = [
    { value: "new", label: "New", count: k.fresh },
    { value: "preparing", label: "Preparing", count: k.preparing },
    { value: "handover", label: "Ready", count: k.handover },
    { value: "done", label: "Done" },
  ].map((t) => ({ ...t, href: link({ status: t.value }) }));
  return (<>
    <BoardTabs status={status} tabs={tabs} />
    <div className={`mb-2 grid grid-cols-2 gap-2 max-sm:!hidden ${online ? "lg:grid-cols-5" : "lg:grid-cols-4"} ${STAT_STRIP}`}>
      {online && <Stat slim label="Online, to accept" value={o.onlineToConfirm} tone="blue" href={link({ status: "new", from: "online", q: "", when: "", type: "", date: "", pay: "" })}
        hint={o.onlineToConfirm ? [o.onlineOldest ? `Oldest ${waited(o.onlineOldest)}` : "", o.onlinePaid ? `${o.onlinePaid} paid online` : ""].filter(Boolean).join(" · ") : "None waiting"} />}
      <Stat slim label="Open orders" value={k.open} hint="In preparation" href={link({ status: "open" })} tone="blue" />
      <Stat slim label="Ready to bill" value={k.ready} hint="Kitchen finished" href={link({ status: "ready" })} tone="green" />
      <Stat slim label="To hand over" value={k.toDeliver} hint="billed and ready" href={link({ status: "to_deliver" })} tone="amber" />
      <Stat slim label="Billed today" value={k.invoicedToday} hint={`Open value ${fmt(k.totalOpenAmt, sym)}`} href={link({ status: "invoiced" })} />
    </div>
  </>);
}

async function OrdersGrid({ session, params }: { session: Session; params: Parameters<typeof listSalesOrders>[1] }) {
  const list = await listSalesOrders(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  const empty = params.status === "new" && !params.search ? <NoNewOrders /> : (
    <EmptyState
      title={params.search ? "No orders found" : params.status === "active" ? "Nothing pending — every order is delivered" : "No orders here"}
      hint={params.when === "tomorrow" || params.when === "upcoming" || params.date ? "No orders booked for this day yet." : <><span className="max-sm:hidden">Take a new order from POS or the table view.</span><span className="sm:hidden">Orders show here as they move along.</span></>}
      action={can(session, "pos.access") ? <LinkButton href="/pos" variant="primary" {...(can(session, "sale.create") ? { "data-phone": "hide" } : {})}>Open POS</LinkButton> : undefined}
    />
  );
  return <SalesOrdersTable initial={list} loadMore={salesOrdersPage.bind(null, params)} sym={session.business!.currencySymbol} canDeliver={can(session, "kitchen.orders.mark_served")} canInvoice={can(session, "sales_order.create_invoice") && can(session, "sale.create")} empty={empty} />;
}

/** "14 min ago", "2 h ago", "3 days ago" — how long the oldest online order has waited. */
function waited(at: Date) {
  const min = Math.max(0, Math.round((Date.now() - at.getTime()) / 60_000));
  if (min < 60) return `${min} min ago`;
  if (min < 60 * 24) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}
