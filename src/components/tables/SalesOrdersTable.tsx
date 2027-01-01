"use client";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useBillChoice } from "@/components/sales-orders/BillChoice";
import { invoiceFromOrder } from "@/lib/services/sales-orders";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { orderStage, PhoneOrderCard } from "@/components/orders/PhoneOrderCard";
import { useOrderSteps } from "@/components/orders/useOrderSteps";
import { DeliverButton } from "@/components/sales-orders/DeliverButton";
import { fmt } from "@/components/documents/money";
import { DocCell, OnlineTag, PartyCell, PaymentCell } from "@/components/documents/ListCells";
import type { salesOrdersPage } from "@/lib/services/list-actions";
import { displayTimeZone } from "@/lib/format";

type Row = Awaited<ReturnType<typeof salesOrdersPage>>["rows"][number];

/** Orders board grid: sales orders plus direct-paid kitchen sales until delivered. */
export function SalesOrdersTable({ initial, loadMore, sym, canDeliver, canInvoice = false, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; canDeliver: boolean; canInvoice?: boolean; empty: React.ReactNode }) {
  const router = useRouter();
  const billChoice = useBillChoice(sym); // running bill: add to the customer's bill from today?
  const steps = useOrderSteps();
  const [busyId, setBusyId] = useState<number | null>(null);
  // Convert an open order to a sale (bill it) right from the list — same service as the order page.
  const convert = async (r: Row) => {
    // a walk-in guest pays in full, so ask how; a customer's bill may stay due
    if (r.walkIn) return steps.bill({ id: r.id, docNo: r.docNo, token: r.tokenNo, customer: r.customer, total: r.grandTotal, paidOnline: Number(r.online?.paid ?? 0) > 0.004 });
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
  const orderStatus = (r: Row) => isSale(r) ? (r.status === "final" ? "paid" : r.status) : r.status === "draft" ? "New" : r.status;
  const statusTone = (r: Row) => isSale(r) ? (r.status === "cancelled" ? "red" : "neutral") : r.status === "ready" ? "green" : r.status === "confirmed" ? "blue" : r.status === "invoiced" ? "neutral" : r.status === "cancelled" ? "red" : "amber";
  const cols: Col<Row>[] = [
    { key: "token", label: "Token", className: "w-20", mobile: "title", render: (r) => <span className="inline-block font-mono text-[15px] font-bold text-brand">{r.tokenNo ? `#${r.tokenNo}` : r.type === "sales_order" && r.status === "draft" ? "–" : `#${r.id}`}</span> },
    { key: "order", label: "Order", render: (r) => <DocCell inline no={r.docNo ?? `#${r.id}`} href={hrefOf(r)} date={r.createdAt ?? r.docDate} channel={r.online ? undefined : isSale(r) ? "pos" : "order"} tag={r.online ? <OnlineTag table={r.table} /> : null}
      extra={[r.orderType?.replace("_", " "), r.online ? (r.online.qr ? null : r.online.guest ? "guest" : "signed in") : null].filter(Boolean).join(" · ") || null} /> },
    { key: "when", label: "Deliver on", render: (r) => <DeliverOn at={r.promisedAt} done={r.deliveryStatus === "delivered" || r.status === "cancelled"} /> },
    { key: "customer", label: "Customer", mobile: "sub", render: (r) => <PartyCell inline name={r.customer} mobile={r.customerMobile} /> },
    { key: "items", label: "Items", mobile: "sub", render: (r) => <div className="max-w-56 truncate text-[13px] text-ink-soft" title={r.itemsSummary ?? ""}>{r.itemsSummary ? tidyQty(r.itemsSummary) : `${r.lineCount} item(s)`}</div> },
    // one status column: the order's own state; kitchen and hand-over on hover, "to deliver" said when it is the next step
    { key: "status", label: "Status", mobile: "badge", render: (r) => {
      const more = [r.kitchenStatus && r.kitchenStatus !== orderStatus(r) ? `kitchen: ${r.kitchenStatus}` : null,
        r.deliveryStatus === "delivered" ? "delivered" : r.canDeliver ? "to deliver" : r.status === "cancelled" ? null : isSale(r) || r.status === "invoiced" ? "preparing" : "unbilled"].filter(Boolean).join(" · ");
      return (<span className="flex items-center gap-1.5 whitespace-nowrap" title={more || undefined}>
        <Badge tone={statusTone(r)}>{orderStatus(r)}</Badge>
        {r.canDeliver && r.deliveryStatus !== "delivered" && <span className="text-[12.5px] font-medium text-accent">to deliver</span>}
      </span>);
    } },
    { key: "total", label: "Total", align: "right", mobile: "value", render: (r) => <span className={r.status === "cancelled" ? "tabular-nums text-ink-soft line-through" : "font-semibold tabular-nums"}>{fmt(r.grandTotal, sym)}</span> },
    { key: "pay", label: "Payment", align: "right", render: (r) => <OrderPayment r={r} sym={sym} /> },
    { key: "act", label: "Action", className: "w-px whitespace-nowrap text-right", mobile: "actions", render: (r) => (
      <div className="flex items-center justify-end gap-1">
        <StageButtons r={r} steps={steps} />
        {!isSale(r) && ["draft", "confirmed", "ready"].includes(r.status) && r.deliveryStatus !== "delivered" && Number(r.grandTotal) - Number(r.paidTotal) > 0.005 && steps.canOwe(r.walkIn) && (r.status !== "draft" || steps.rules.can.accept) && (
          <button type="button" onClick={(e) => { e.stopPropagation(); steps.owe({ id: r.id, docNo: r.docNo, token: r.tokenNo, customer: r.customer, total: r.grandTotal, paidOnline: false }); }} className="h-7 whitespace-nowrap rounded-md border border-line bg-white px-2 text-xs font-semibold text-ink pointer-coarse:h-10 pointer-coarse:px-3 pointer-coarse:text-[14px]">Give, pay later</button>
        )}
        {!isSale(r) && r.status === "invoiced" && r.billId && Number(r.grandTotal) - Number(r.paidTotal) > 0.005 && steps.rules.can.receive && (
          <Link href={`/sales/${r.billId}`} onClick={(e) => e.stopPropagation()} className="inline-flex h-7 items-center whitespace-nowrap rounded-md border border-line bg-white px-2 text-xs font-semibold text-accent">Receive payment</Link>
        )}
        {r.canDeliver && canDeliver && <span data-row-key="d" className="contents"><DeliverButton id={r.id} token={r.tokenNo ?? String(r.id)} /></span>}
        {canInvoice && !isSale(r) && (r.status === "confirmed" || r.status === "ready") && (
          <button type="button" data-row-key="b" disabled={busyId === r.id} onClick={() => void convert(r)} title="Bill this order (convert to a sale) (B)"
            className="h-7 whitespace-nowrap rounded-md bg-accent px-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-60">{busyId === r.id ? "Billing…" : "Bill it"}</button>
        )}
        {/* no View button: a click or Enter on the row opens the order */}
      </div>) },
  ];
  const card = (r: Row) => <PhoneOrderCard r={r} href={hrefOf(r)} steps={steps} />; // phones: one card per order, its next step on it
  return (<>
    <InfiniteTable columns={cols} mobileCard={card} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} empty={empty} rowHref={hrefOf}
      keys={{ hints: [["A", "accept"], ["R", "start / ready"], ...(canDeliver ? [["D", "hand over"] as [string, string]] : []), ...(canInvoice ? [["B", "bill it"] as [string, string]] : [])] }}
      rowClassName={(r) => [r.status === "ready" || (isSale(r) && r.kitchenStatus === "ready") ? "[&>td]:!bg-brand-soft/60" : "", r.online ? "[&>td:first-child]:shadow-[inset_3px_0_0_var(--color-accent)]" : ""].filter(Boolean).join(" ") || undefined} />
    {billChoice.dialog}
    {steps.sheets}
  </>);
}

/** Tablets and computers: the same next step as the phone card, for orders not finished yet (then Bill it / Delivered). */
function StageButtons({ r, steps }: { r: Row; steps: ReturnType<typeof useOrderSteps> }) {
  const { rules: { can }, busy } = steps;
  const stage = orderStage(r), kitchen = !!r.kitchenStatus, started = !!r.preparingAt && (r.kitchenStatus === "preparing" || !kitchen);
  const o = { id: r.id, docNo: r.docNo, token: r.tokenNo, customer: r.customer, total: r.grandTotal, paidOnline: Number(r.online?.paid ?? 0) > 0.004 };
  const btn = "h-7 whitespace-nowrap rounded-md border px-2 text-xs font-semibold disabled:opacity-60 pointer-coarse:h-10 pointer-coarse:px-3 pointer-coarse:text-[14px]";
  if (stage === "New") return (<>
    {can.reject && <button type="button" disabled={busy !== null} onClick={(e) => { e.stopPropagation(); steps.reject(o); }} className={`${btn} border-line bg-white text-stop`}>Reject</button>}
    {can.accept && <button type="button" data-row-key="a" disabled={busy !== null} onClick={(e) => { e.stopPropagation(); void steps.accept(o); }} className={`${btn} border-accent bg-accent text-white`}>{busy === r.id ? "…" : "Accept"}</button>}
  </>);
  if (stage !== "Preparing" || !(kitchen ? can.kitchen : can.accept)) return null;
  return <button type="button" data-row-key="r" disabled={busy !== null} onClick={(e) => { e.stopPropagation(); void (started ? steps.ready(o, kitchen) : steps.start(o)); }} className={`${btn} border-accent bg-white text-accent`}>{busy === r.id ? "…" : started ? "Ready" : "Start preparing"}</button>;
}

/** "Today 4:30 pm" / "Tomorrow 10:00 am" / "Sat, 28 Sep 9:00 am", red once it is late and still not handed over. */
function DeliverOn({ at, done }: { at: string | Date | null; done: boolean }) {
  if (!at) return <span className="text-[11px] text-ink-soft">—</span>;
  const d = new Date(at), now = new Date();
  const dayDiff = Math.round((new Date(d.toDateString()).getTime() - new Date(now.toDateString()).getTime()) / 86400000);
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() });
  const label = dayDiff === 0 ? "Today" : dayDiff === 1 ? "Tomorrow" : dayDiff === -1 ? "Yesterday" : d.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: displayTimeZone() });
  const late = !done && d.getTime() < now.getTime();
  return (
    <span className={`whitespace-nowrap text-[13px] ${late ? "font-semibold text-red-700" : dayDiff > 0 ? "font-medium text-accent-2" : ""}`}>
      {label} <span className={`text-[12.5px] ${late ? "text-red-600" : "text-ink-soft"}`}>{time}{late ? " · late" : ""}</span>
    </span>
  );
}

/** "BROILER (1.0000), EGG (2.5000)" → "BROILER 1, EGG 2.5". */
const tidyQty = (s: string) => s.replace(/\s*\((\d+)(?:(\.\d*?)0*)?\)/g, (_, a: string, b?: string) => ` ${a}${b && b !== "." ? b : ""}`);
const PAY_IN_PERSON: Record<string, string> = { cod: "Cash on delivery", pay_at_pickup: "Pay at pickup", later: "Pays later", cash: "Cash at the table" };

/**
 * The payment column. Online orders (docs/27 §7d) say what came in through Razorpay, or that the customer hasn't paid
 * online yet; one to be paid in person says how, until it is billed. Everything else: paid / due as before.
 */
function OrderPayment({ r, sym }: { r: Row; sym: string }) {
  const o = r.online;
  const cell = <PaymentCell total={r.grandTotal} paid={r.paidTotal} sym={sym} status={r.status === "cancelled" ? "cancelled" : undefined} />;
  if (!o || r.status === "cancelled") return cell;
  const two = (top: React.ReactNode, sub: React.ReactNode) => (
    <div className="text-right text-[12.5px] leading-tight"><div className="whitespace-nowrap font-semibold">{top}</div><div className="whitespace-nowrap text-[11.5px] text-ink-soft">{sub}</div></div>
  );
  if (o.paid && Number(o.paid) > 0.004) return two(<span className={o.test ? "text-stop" : "text-accent"}>{o.test ? "Test payment" : "Paid online"}</span>, o.test ? "no real money" : `${fmt(o.paid, sym)}${o.method ? ` · ${o.method.toUpperCase()}` : ""}`);
  if (o.payment === "online") return two(<span className="text-stop">Online · not paid</span>, o.failed ? "customer can try again" : "waiting for the customer");
  if (r.status === "draft" && o.payment && PAY_IN_PERSON[o.payment]) return two(PAY_IN_PERSON[o.payment], `${fmt(Math.max(Number(r.grandTotal) - Number(r.paidTotal), 0), sym)} due`);
  return cell;
}
