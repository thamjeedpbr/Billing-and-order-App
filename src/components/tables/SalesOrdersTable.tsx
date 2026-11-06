"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, LinkButton } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useBillChoice } from "@/components/sales-orders/BillChoice";
import { invoiceFromOrder } from "@/lib/services/sales-orders";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { DeliverButton } from "@/components/sales-orders/DeliverButton";
import { fmt } from "@/components/documents/money";
import { DocCell, PartyCell, PaymentCell } from "@/components/documents/ListCells";
import type { salesOrdersPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof salesOrdersPage>>["rows"][number];

/** Orders board grid: sales orders plus direct-paid kitchen sales until delivered. */
export function SalesOrdersTable({ initial, loadMore, sym, canDeliver, canInvoice = false, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; canDeliver: boolean; canInvoice?: boolean; empty: React.ReactNode }) {
  const router = useRouter();
  const billChoice = useBillChoice(sym); // running bill: add to the customer's bill from today?
  const [busyId, setBusyId] = useState<number | null>(null);
  // Convert an open order to a sale (bill it) right from the list — same service as the order page.
  const convert = async (r: Row) => {
    setBusyId(r.id);
    const pick = await billChoice.choose(r.id);
    if (!pick) { setBusyId(null); return; }
    const res = await invoiceFromOrder({ orderId: r.id, payments: [], appendTo: pick.appendTo });
    setBusyId(null);
    if (!res.ok) return toast(res.error.message, "error");
    toast(res.data.appended ? `Token #${r.tokenNo ?? r.id} added to ${res.data.docNo}` : `Token #${r.tokenNo ?? r.id} converted to sale ${res.data.docNo ?? ""}`.trim());
    router.refresh();
  };
  const isSale = (r: Row) => r.type === "sale"; // paid at POS first, then cut — lives in the sales list, shown here for the kitchen view
  const hrefOf = (r: Row) => (isSale(r) ? `/sales/${r.id}` : `/sales/orders/${r.id}`);
  const orderStatus = (r: Row) => isSale(r) ? (r.status === "final" ? "paid" : r.status) : r.status;
  const statusTone = (r: Row) => isSale(r) ? (r.status === "cancelled" ? "red" : "neutral") : r.status === "ready" ? "green" : r.status === "confirmed" ? "blue" : r.status === "invoiced" ? "neutral" : r.status === "cancelled" ? "red" : "amber";
  const cols: Col<Row>[] = [
    { key: "token", label: "Token", className: "w-20", mobile: "title", render: (r) => <span className="inline-block font-mono text-[15px] font-bold text-brand">#{r.tokenNo ?? r.id}</span> },
    { key: "order", label: "Order", render: (r) => <DocCell no={r.docNo ?? `#${r.id}`} href={hrefOf(r)} date={r.createdAt ?? r.docDate} channel={isSale(r) ? "pos" : "order"} extra={r.orderType ? <span className="capitalize">{r.orderType.replace("_", " ")}</span> : null} /> },
    { key: "when", label: "Deliver on", render: (r) => <DeliverOn at={r.promisedAt} done={r.deliveryStatus === "delivered" || r.status === "cancelled"} /> },
    { key: "customer", label: "Customer", mobile: "sub", render: (r) => <PartyCell name={r.customer} mobile={r.customerMobile} /> },
    { key: "items", label: "Items", mobile: "sub", render: (r) => <div className="line-clamp-2 max-w-xs text-[12.5px] text-ink-soft" title={r.itemsSummary ?? ""}>{r.itemsSummary || `${r.lineCount} item(s)`}</div> },
    // one status column: the order's own state, then kitchen and hand-over underneath
    { key: "status", label: "Status", mobile: "badge", render: (r) => (<>
      <Badge tone={statusTone(r)}>{orderStatus(r)}</Badge>
      <div className="mt-0.5 whitespace-nowrap text-[11px] text-ink-soft">
        {[r.kitchenStatus && r.kitchenStatus !== orderStatus(r) ? `kitchen: ${r.kitchenStatus}` : null,
          r.deliveryStatus === "delivered" ? "delivered" : r.canDeliver ? "to deliver" : r.status === "cancelled" ? null : isSale(r) || r.status === "invoiced" ? "cutting" : "unbilled"].filter(Boolean).join(" · ")}
      </div>
    </>) },
    { key: "total", label: "Total", align: "right", mobile: "value", render: (r) => <span className="font-semibold tabular-nums">{fmt(r.grandTotal, sym)}</span> },
    { key: "pay", label: "Payment", align: "right", render: (r) => <PaymentCell total={r.grandTotal} paid={r.paidTotal} sym={sym} status={r.status === "cancelled" ? "cancelled" : undefined} /> },
    { key: "act", label: "Action", className: "w-56 text-right", mobile: "actions", render: (r) => (
      <div className="flex items-center justify-end gap-1">
        {r.canDeliver && canDeliver && <DeliverButton id={r.id} token={r.tokenNo ?? String(r.id)} />}
        {canInvoice && !isSale(r) && (r.status === "confirmed" || r.status === "ready") && (
          <button type="button" disabled={busyId === r.id} onClick={() => void convert(r)} title="Bill this order (convert to a sale)"
            className="h-7 whitespace-nowrap rounded-md bg-accent px-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-60">{busyId === r.id ? "Converting…" : "Convert to sale"}</button>
        )}
        <LinkButton href={hrefOf(r)} variant="secondary" className="!h-7 !px-2 !text-xs">View</LinkButton>
      </div>) },
  ];
  return (<>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} empty={empty}
      rowClassName={(r) => (r.status === "ready" || (isSale(r) && r.kitchenStatus === "ready") ? "[&>td]:!bg-brand-soft/60" : undefined)} />
    {billChoice.dialog}
  </>);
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
    <div className={`whitespace-nowrap text-[12.5px] ${late ? "font-semibold text-red-700" : dayDiff > 0 ? "font-medium text-accent-2" : ""}`}>
      {label}<div className={`text-[11px] ${late ? "text-red-600" : "text-ink-soft"}`}>{time}{late ? " · late" : ""}</div>
    </div>
  );
}
