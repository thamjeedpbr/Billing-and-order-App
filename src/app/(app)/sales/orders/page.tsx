import { Suspense } from "react";
import Link from "next/link";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listSalesOrders, queueKeyFor, salesOrdersKpis } from "@/lib/services/sales-orders";
import {
  Badge,
  Button,
  EmptyState,
  LinkButton,
  PageHeader,
  SearchBox,
  Segmented,
  Stat,
  StatsSkeleton,
  TableSkeleton,
  Toolbar,
} from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { DeliverButton } from "@/components/sales-orders/DeliverButton";
import { QueueLinkCard } from "@/components/sales-orders/QueueLinkCard";
import { LiveRefresh } from "@/components/sales-orders/LiveRefresh";
import { liveTopic } from "@/lib/live";
import { linker, str, PAGE_SIZE } from "@/lib/list-params";
import { getDb, schema } from "@/lib/db/client";
import { and, eq, isNull } from "drizzle-orm";

export default async function SalesOrdersPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("sales_order.view_all");
  const sp = await searchParams;
  const q = str(sp, "q");
  const status = str(sp, "status", "active");
  const orderType = str(sp, "type", "all");
  const page = Number(sp.page ?? 1) || 1;

  const params = { search: q, status, orderType, page, pageSize: PAGE_SIZE };
  const link = linker("/sales/orders", { q, status, type: orderType }, { status: "active", type: "all" });

  // Fetch locations for queue display links
  const db = await getDb();
  const bid = session.business!.id;
  const locationRows = await db.select({ id: schema.locations.id, name: schema.locations.name })
    .from(schema.locations)
    .where(and(eq(schema.locations.businessId, bid), isNull(schema.locations.deletedAt)))
    .orderBy(schema.locations.id);
  const [locations, topics] = await Promise.all([
    Promise.all(locationRows.map(async (l) => ({ ...l, path: `/queue/${l.id}?k=${await queueKeyFor(session, l.id)}` }))),
    Promise.all(locationRows.map((l) => liveTopic(l.id))),
  ]);

  return (
    <div>
      <LiveRefresh topics={topics} />
      <PageHeader
        title="Sales Orders"
        subtitle="Kitchen, dine-in, takeaway & delivery orders"
        actions={
          <>
            {can(session, "pos.access") && (
              <LinkButton href="/pos" variant="primary" hotkey="F2" data-hotkey="new">
                Take Order (POS)
              </LinkButton>
            )}
          </>
        }
      />

      <Suspense fallback={<StatsSkeleton n={4} />}>
        <Kpis session={session} link={link} />
      </Suspense>

      <Toolbar>
        <form className="flex flex-wrap gap-1.5">
          <SearchBox
            defaultValue={q}
            placeholder="Token #, order no., customer…"
            className="w-72"
            hidden={{ status: status !== "all" ? status : undefined, type: orderType !== "all" ? orderType : undefined }}
          />
          <Button type="submit" variant="secondary">
            Find
          </Button>
          {q && (
            <LinkButton href={link({ q: "" })} variant="ghost">
              Clear
            </LinkButton>
          )}
        </form>
        <span className="ml-auto" />
        <Segmented
          value={orderType}
          href={(v) => link({ type: v })}
          options={[
            { value: "all", label: "All types" },
            { value: "takeaway", label: "Takeaway" },
            { value: "dine_in", label: "Dine-in" },
            { value: "delivery", label: "Delivery" },
          ]}
        />
        <Segmented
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
        />
      </Toolbar>

      <Suspense key={JSON.stringify(params)} fallback={<TableSkeleton cols={8} />}>
        <OrdersGrid session={session} params={params} />
      </Suspense>

      <div className="mt-6">
        <QueueLinkCard locations={locations} />
      </div>
    </div>
  );
}

async function Kpis({ session, link }: { session: Session; link: (p: Record<string, string>) => string }) {
  const k = await salesOrdersKpis(session);
  const sym = session.business!.currencySymbol;
  return (
    <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label="Open orders" value={k.open} hint="In preparation" href={link({ status: "open" })} tone="blue" />
      <Stat label="Ready to invoice" value={k.ready} hint="Kitchen finished" href={link({ status: "ready" })} tone="green" />
      <Stat label="To deliver" value={k.toDeliver} hint="Billed & ready — hand over" href={link({ status: "to_deliver" })} tone="amber" />
      <Stat label="Invoiced today" value={k.invoicedToday} hint={`Open value ${fmt(k.totalOpenAmt, sym)}`} href={link({ status: "invoiced" })} />
    </div>
  );
}

async function OrdersGrid({
  session,
  params,
}: {
  session: Session;
  params: Parameters<typeof listSalesOrders>[1];
}) {
  const list = await listSalesOrders(session, params);
  const sym = session.business!.currencySymbol;
  const canDeliver = can(session, "kitchen.orders.mark_served");

  if (list.rows.length === 0) {
    return (
      <EmptyState
        title={params.search ? "No orders found" : params.status === "active" ? "Nothing pending — every order is delivered" : "No orders here"}
        hint="Take a new order from POS."
        action={
          can(session, "pos.access") ? (
            <LinkButton href="/pos" variant="primary">
              Open POS
            </LinkButton>
          ) : undefined
        }
      />
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-white shadow-[var(--shadow)]">
      <table className="dt">
        <thead>
          <tr>
            <th className="w-24">Token</th>
            <th>Order / Date</th>
            <th>Type</th>
            <th>Customer</th>
            <th>Items</th>
            <th className="text-center">Kitchen status</th>
            <th className="text-center">Order status</th>
            <th className="text-center">Delivery</th>
            <th className="text-right">Total</th>
            <th className="w-44 text-right">Action</th>
          </tr>
        </thead>
        <tbody>
          {list.rows.map((r) => {
            const isSale = r.type === "sale"; // paid at POS first, then cut — lives in the sales list, shown here for the kitchen view
            const href = isSale ? `/sales/${r.id}` : `/sales/orders/${r.id}`;
            const isReady = r.status === "ready" || (isSale && r.kitchenStatus === "ready");
            return (
              <tr key={r.id} className={isReady ? "bg-green-50/50" : ""}>
                <td>
                  <span className="inline-block font-mono font-bold text-[15px] text-brand">
                    #{r.tokenNo ?? r.id}
                  </span>
                </td>
                <td>
                  <Link href={href} className="font-semibold text-brand hover:underline">
                    {r.docNo ?? `#${r.id}`}
                  </Link>{isSale && <span className="ml-1 rounded bg-sky-100 px-1 text-[10px] font-semibold text-sky-800">PAID</span>}
                  <div className="text-[11px] text-ink-soft">
                    {r.createdAt ? new Date(r.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}
                  </div>
                </td>
                <td>
                  <span className="capitalize text-[12px] font-medium text-ink-soft">
                    {r.orderType ? r.orderType.replace("_", " ") : "Direct"}
                  </span>
                </td>
                <td>
                  <div className="font-medium text-[13px]">{r.customer ?? "Walk-in"}</div>
                  {r.customerMobile && <div className="text-[11px] text-ink-soft">{r.customerMobile}</div>}
                </td>
                <td>
                  <div className="line-clamp-1 max-w-xs text-[12.5px] text-ink-soft" title={r.itemsSummary ?? ""}>
                    {r.itemsSummary || `${r.lineCount} item(s)`}
                  </div>
                </td>
                <td className="text-center">
                  {r.kitchenStatus ? (
                    <Badge tone={r.kitchenStatus === "ready" ? "green" : r.kitchenStatus === "preparing" ? "amber" : "blue"}>
                      {r.kitchenStatus}
                    </Badge>
                  ) : (
                    <span className="text-[11px] text-ink-soft">—</span>
                  )}
                </td>
                <td className="text-center">
                  <Badge
                    tone={
                      isSale
                        ? (r.status === "cancelled" ? "red" : "neutral")
                        : r.status === "ready"
                        ? "green"
                        : r.status === "confirmed"
                        ? "blue"
                        : r.status === "invoiced"
                        ? "neutral"
                        : r.status === "cancelled"
                        ? "red"
                        : "amber"
                    }
                  >
                    {isSale ? (r.status === "final" ? "paid" : r.status) : r.status}
                  </Badge>
                </td>
                <td className="text-center">
                  {r.deliveryStatus === "delivered" ? <Badge tone="neutral">delivered</Badge> : r.canDeliver ? <Badge tone="green">to deliver</Badge> : <span className="text-[11px] text-ink-soft">{isSale ? "cutting" : r.status === "invoiced" ? "cutting" : "unbilled"}</span>}
                </td>
                <td className="text-right font-semibold tabular-nums text-[13px]">
                  {fmt(r.grandTotal, sym)}
                </td>
                <td className="text-right">
                  <div className="flex items-center justify-end gap-1">
                    {r.canDeliver && canDeliver && <DeliverButton id={r.id} token={r.tokenNo ?? String(r.id)} />}
                    <LinkButton href={href} variant="secondary" className="!h-7 !px-2 !text-xs">
                      View
                    </LinkButton>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
