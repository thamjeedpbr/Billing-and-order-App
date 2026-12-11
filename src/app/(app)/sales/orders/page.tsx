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
  // docs/27 — online orders (the shop front): a filter and a tile, only with the Online store module
  const online = enabledModules(session).includes("ecommerce");

  const params = { search: q, status, orderType, from: online ? from : "all", when, date };
  const link = linker("/sales/orders", { q, status, type: orderType, from, when, date }, { status: "active", type: "all", from: "all", when: "all" });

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
        <Kpis session={session} link={link} status={status} online={online} />
      </Suspense>

      <Toolbar>
        <form className="flex flex-wrap gap-1.5">
          <SearchBox
            defaultValue={q}
            placeholder="Token #, order no., customer…"
            className="w-72"
            hidden={{ status: status !== "all" ? status : undefined, type: orderType !== "all" ? orderType : undefined, from: from !== "all" ? from : undefined, when: when !== "all" ? when : undefined }}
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
        {online && <div className="max-sm:hidden"><Segmented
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
        <div className="max-sm:hidden"><Segmented
          value={status}
          href={(v) => link({ status: v })}
          options={[
            { value: "active", label: "Active", tone: "amber" },
            { value: "open", label: "In kitchen", tone: "blue" },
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

      <div className="mt-6">
        <QueueLinkCard locations={locations} origin={await shareOrigin()} />
      </div>
    </div>
  );
}

async function Kpis({ session, link, status, online }: { session: Session; link: (p: Record<string, string>) => string; status: string; online: boolean }) {
  const k = await salesOrdersKpis(session);
  const sym = session.business!.currencySymbol;
  const tabs = [
    { value: "waiting", label: "Waiting", count: k.waiting },
    { value: "cutting", label: "Cutting", count: k.cutting },
    { value: "handover", label: "Ready", count: k.handover },
    { value: "delivered", label: "Done" },
  ].map((t) => ({ ...t, href: link({ status: t.value }) }));
  return (<>
    <BoardTabs status={status} tabs={tabs} />
    <div className={`mb-2 grid grid-cols-2 gap-2 max-sm:!hidden ${online ? "lg:grid-cols-5" : "lg:grid-cols-4"} ${STAT_STRIP}`}>
      {online && <Stat slim label="Online, to confirm" value={k.onlineToConfirm} tone="blue" href={link({ status: "draft", from: "online" })}
        hint={k.onlineToConfirm ? [k.onlineOldest ? `Oldest ${waited(k.onlineOldest)}` : "", k.onlinePaid ? `${k.onlinePaid} paid online` : ""].filter(Boolean).join(" · ") : "None waiting"} />}
      <Stat slim label="Open orders" value={k.open} hint="In preparation" href={link({ status: "open" })} tone="blue" />
      <Stat slim label="Ready to bill" value={k.ready} hint="Kitchen finished" href={link({ status: "ready" })} tone="green" />
      <Stat slim label="To hand over" value={k.toDeliver} hint="billed and ready" href={link({ status: "to_deliver" })} tone="amber" />
      <Stat slim label="Billed today" value={k.invoicedToday} hint={`Open value ${fmt(k.totalOpenAmt, sym)}`} href={link({ status: "invoiced" })} />
    </div>
  </>);
}

async function OrdersGrid({ session, params }: { session: Session; params: Parameters<typeof listSalesOrders>[1] }) {
  const list = await listSalesOrders(session, { ...params, page: 1, pageSize: PAGE_SIZE });
  const empty = (
    <EmptyState
      title={params.search ? "No orders found" : params.status === "active" ? "Nothing pending — every order is delivered" : "No orders here"}
      hint={params.when === "tomorrow" || params.when === "upcoming" || params.date ? "No orders booked for this day yet." : "Take a new order from POS or the table view."}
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
