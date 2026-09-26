"use client";
import Link from "next/link";
import { Badge, LinkButton } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { DeliverButton } from "@/components/sales-orders/DeliverButton";
import { fmt } from "@/components/documents/money";
import type { salesOrdersPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof salesOrdersPage>>["rows"][number];

/** Orders board grid: sales orders plus direct-paid kitchen sales until delivered. */
export function SalesOrdersTable({ initial, loadMore, sym, canDeliver, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; canDeliver: boolean; empty: React.ReactNode }) {
  const isSale = (r: Row) => r.type === "sale"; // paid at POS first, then cut — lives in the sales list, shown here for the kitchen view
  const hrefOf = (r: Row) => (isSale(r) ? `/sales/${r.id}` : `/sales/orders/${r.id}`);
  const cols: Col<Row>[] = [
    { key: "token", label: "Token", className: "w-24", render: (r) => <span className="inline-block font-mono text-[15px] font-bold text-brand">#{r.tokenNo ?? r.id}</span> },
    { key: "order", label: "Order / Date", render: (r) => (<>
      <Link prefetch={false} href={hrefOf(r)} className="font-semibold text-brand hover:underline">{r.docNo ?? `#${r.id}`}</Link>{isSale(r) && <span className="ml-1 rounded bg-sky-100 px-1 text-[10px] font-semibold text-sky-800">PAID</span>}
      <div className="text-[11px] text-ink-soft">{r.createdAt ? new Date(r.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</div>
    </>) },
    { key: "when", label: "Deliver on", render: (r) => <DeliverOn at={r.promisedAt} done={r.deliveryStatus === "delivered" || r.status === "cancelled"} /> },
    { key: "type", label: "Type", render: (r) => <span className="text-[12px] font-medium capitalize text-ink-soft">{r.orderType ? r.orderType.replace("_", " ") : "Direct"}</span> },
    { key: "customer", label: "Customer", render: (r) => (<><div className="text-[13px] font-medium">{r.customer ?? "Walk-in"}</div>{r.customerMobile && <div className="text-[11px] text-ink-soft">{r.customerMobile}</div>}</>) },
    { key: "items", label: "Items", render: (r) => <div className="line-clamp-1 max-w-xs text-[12.5px] text-ink-soft" title={r.itemsSummary ?? ""}>{r.itemsSummary || `${r.lineCount} item(s)`}</div> },
    { key: "kitchen", label: "Kitchen status", className: "text-center", render: (r) => r.kitchenStatus
      ? <Badge tone={r.kitchenStatus === "ready" ? "green" : r.kitchenStatus === "preparing" ? "amber" : "blue"}>{r.kitchenStatus}</Badge>
      : <span className="text-[11px] text-ink-soft">—</span> },
    { key: "status", label: "Order status", className: "text-center", render: (r) => (
      <Badge tone={isSale(r) ? (r.status === "cancelled" ? "red" : "neutral") : r.status === "ready" ? "green" : r.status === "confirmed" ? "blue" : r.status === "invoiced" ? "neutral" : r.status === "cancelled" ? "red" : "amber"}>
        {isSale(r) ? (r.status === "final" ? "paid" : r.status) : r.status}
      </Badge>) },
    { key: "delivery", label: "Delivery", className: "text-center", render: (r) => r.deliveryStatus === "delivered" ? <Badge tone="neutral">delivered</Badge> : r.canDeliver ? <Badge tone="green">to deliver</Badge> : <span className="text-[11px] text-ink-soft">{isSale(r) || r.status === "invoiced" ? "cutting" : "unbilled"}</span> },
    { key: "total", label: "Total", align: "right", render: (r) => <span className="text-[13px] font-semibold tabular-nums">{fmt(r.grandTotal, sym)}</span> },
    { key: "act", label: "Action", className: "w-44 text-right", render: (r) => (
      <div className="flex items-center justify-end gap-1">
        {r.canDeliver && canDeliver && <DeliverButton id={r.id} token={r.tokenNo ?? String(r.id)} />}
        <LinkButton href={hrefOf(r)} variant="secondary" className="!h-7 !px-2 !text-xs">View</LinkButton>
      </div>) },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} empty={empty}
    rowClassName={(r) => (r.status === "ready" || (isSale(r) && r.kitchenStatus === "ready") ? "[&>td]:!bg-green-50/60" : undefined)} />;
}

/** "Today 4:30 pm" / "Tomorrow 10:00 am" / "Sat, 28 Sep 9:00 am", red once it is late and still not handed over. */
function DeliverOn({ at, done }: { at: string | Date | null; done: boolean }) {
  if (!at) return <span className="text-[11px] text-ink-soft">—</span>;
  const d = new Date(at), now = new Date();
  const dayDiff = Math.round((new Date(d.toDateString()).getTime() - new Date(now.toDateString()).getTime()) / 86400000);
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  const label = dayDiff === 0 ? "Today" : dayDiff === 1 ? "Tomorrow" : dayDiff === -1 ? "Yesterday" : d.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short" });
  const late = !done && d.getTime() < now.getTime();
  return (
    <div className={`whitespace-nowrap text-[12.5px] ${late ? "font-semibold text-red-700" : dayDiff > 0 ? "font-medium text-amber-800" : ""}`}>
      {label}<div className={`text-[11px] ${late ? "text-red-600" : "text-ink-soft"}`}>{time}{late ? " · late" : ""}</div>
    </div>
  );
}
