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
import { DocCell, OnlineTag, PartyCell, PaymentCell } from "@/components/documents/ListCells";
import type { salesOrdersPage } from "@/lib/services/list-actions";
import { displayTimeZone } from "@/lib/format";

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
  const orderStatus = (r: Row) => isSale(r) ? (r.status === "final" ? "paid" : r.status) : r.online && r.status === "draft" ? "Online — to confirm" : r.status;
  const statusTone = (r: Row) => isSale(r) ? (r.status === "cancelled" ? "red" : "neutral") : r.status === "ready" ? "green" : r.status === "confirmed" ? "blue" : r.status === "invoiced" ? "neutral" : r.status === "cancelled" ? "red" : "amber";
  const cols: Col<Row>[] = [
    { key: "token", label: "Token", className: "w-20", mobile: "title", render: (r) => <span className="inline-block font-mono text-[15px] font-bold text-brand">#{r.tokenNo ?? r.id}</span> },
    { key: "order", label: "Order", render: (r) => <DocCell inline no={r.docNo ?? `#${r.id}`} href={hrefOf(r)} date={r.createdAt ?? r.docDate} channel={r.online ? undefined : isSale(r) ? "pos" : "order"} tag={r.online ? <OnlineTag /> : null}
      extra={[r.orderType?.replace("_", " "), r.online ? (r.online.guest ? "guest" : "signed in") : null].filter(Boolean).join(" · ") || null} /> },
    { key: "when", label: "Deliver on", render: (r) => <DeliverOn at={r.promisedAt} done={r.deliveryStatus === "delivered" || r.status === "cancelled"} /> },
    { key: "customer", label: "Customer", mobile: "sub", render: (r) => <PartyCell inline name={r.customer} mobile={r.customerMobile} /> },
    { key: "items", label: "Items", mobile: "sub", render: (r) => <div className="max-w-56 truncate text-[13px] text-ink-soft" title={r.itemsSummary ?? ""}>{r.itemsSummary ? tidyQty(r.itemsSummary) : `${r.lineCount} item(s)`}</div> },
    // one status column: the order's own state; kitchen and hand-over on hover, "to deliver" said when it is the next step
    { key: "status", label: "Status", mobile: "badge", render: (r) => {
      const more = [r.kitchenStatus && r.kitchenStatus !== orderStatus(r) ? `kitchen: ${r.kitchenStatus}` : null,
        r.deliveryStatus === "delivered" ? "delivered" : r.canDeliver ? "to deliver" : r.status === "cancelled" ? null : isSale(r) || r.status === "invoiced" ? "cutting" : "unbilled"].filter(Boolean).join(" · ");
      return (<span className="flex items-center gap-1.5 whitespace-nowrap" title={more || undefined}>
        <Badge tone={statusTone(r)}>{orderStatus(r)}</Badge>
        {r.canDeliver && r.deliveryStatus !== "delivered" && <span className="text-[12.5px] font-medium text-accent">to deliver</span>}
      </span>);
    } },
    { key: "total", label: "Total", align: "right", mobile: "value", render: (r) => <span className={r.status === "cancelled" ? "tabular-nums text-ink-soft line-through" : "font-semibold tabular-nums"}>{fmt(r.grandTotal, sym)}</span> },
    { key: "pay", label: "Payment", align: "right", render: (r) => <OrderPayment r={r} sym={sym} /> },
    { key: "act", label: "Action", className: "w-px whitespace-nowrap text-right", mobile: "actions", render: (r) => (
      <div className="flex items-center justify-end gap-1">
        {r.canDeliver && canDeliver && <span data-row-key="d" className="contents"><DeliverButton id={r.id} token={r.tokenNo ?? String(r.id)} /></span>}
        {canInvoice && !isSale(r) && (r.status === "confirmed" || r.status === "ready") && (
          <button type="button" data-row-key="b" disabled={busyId === r.id} onClick={() => void convert(r)} title="Bill this order (convert to a sale) (B)"
            className="h-7 whitespace-nowrap rounded-md bg-accent px-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-60">{busyId === r.id ? "Billing…" : "Bill it"}</button>
        )}
        {/* no View button: a click or Enter on the row opens the order */}
      </div>) },
  ];
  // Phones: the token card from the mock-up — token, who, when, items, and the one next step as a big button.
  const card = (r: Row) => {
    const stage = boardStage(r), ready = stage === "Ready";
    const canBill = canInvoice && !isSale(r) && (r.status === "confirmed" || r.status === "ready");
    const kind = r.orderType ? r.orderType.replace("_", "-").replace(/^./, (c) => c.toUpperCase()) : null;
    const when = r.promisedAt ? whenLabel(r.promisedAt) : timeOf(r.createdAt ?? r.docDate);
    return (
      <div data-card-href={hrefOf(r)} className={`cursor-pointer rounded-xl bg-white p-3 active:bg-zebra ${ready ? "border-2 border-accent" : "border border-line"} ${stage === "Done" || stage === "Cancelled" ? "opacity-70" : ""}`}>
        <div className="flex items-center gap-2.5">
          <div className={`grid h-[52px] w-[52px] shrink-0 place-items-center rounded-xl text-[20px] font-bold tabular-nums ${ready ? "bg-accent text-white" : "bg-brand-soft text-brand"}`}>{r.tokenNo ?? r.id}</div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5"><span className="truncate text-[15px] font-semibold text-ink">{r.customer || "Walk-in"}</span>{r.online && <OnlineTag />}</div>
            <div className="truncate text-[13px] text-ink-soft">{[when, kind].filter(Boolean).join(" · ")}</div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <Badge tone={stage === "Cancelled" ? "red" : ready ? "green" : stage === "Done" ? "neutral" : "amber"}>{stage}</Badge>
            <span className="text-[13px] font-semibold tabular-nums">{fmt(r.grandTotal, sym)}</span>
          </div>
        </div>
        <div className="mt-2 line-clamp-2 text-[14px] text-ink-soft">{r.itemsSummary ? tidyQty(r.itemsSummary) : `${r.lineCount} item(s)`}</div>
        {((r.canDeliver && canDeliver) || canBill) && (
          <div className="mt-2.5 flex gap-2" onClick={(e) => e.stopPropagation()}>
            <LinkButton href={hrefOf(r)} variant="secondary" className="!h-11 flex-1 !text-[15px]">Open</LinkButton>
            {canBill && <button type="button" disabled={busyId === r.id} onClick={() => void convert(r)}
              className="h-11 flex-1 rounded-lg bg-accent px-3 text-[15px] font-semibold text-white disabled:opacity-60">{busyId === r.id ? "Billing…" : `Bill ${fmt(r.grandTotal, sym)}`}</button>}
            {!canBill && r.canDeliver && canDeliver && <DeliverButton id={r.id} token={r.tokenNo ?? String(r.id)} className="!h-11 flex-1 !text-[15px]" />}
          </div>
        )}
      </div>
    );
  };
  return (<>
    <InfiniteTable columns={cols} mobileCard={card} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} empty={empty} rowHref={hrefOf}
      keys={{ hints: [...(canDeliver ? [["D", "hand over"] as [string, string]] : []), ...(canInvoice ? [["B", "bill it"] as [string, string]] : [])] }}
      rowClassName={(r) => [r.status === "ready" || (isSale(r) && r.kitchenStatus === "ready") ? "[&>td]:!bg-brand-soft/60" : "", r.online ? "[&>td:first-child]:shadow-[inset_3px_0_0_var(--color-accent)]" : ""].filter(Boolean).join(" ") || undefined} />
    {billChoice.dialog}
  </>);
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

/** Where an order is on the phone board: Waiting → Cutting → Ready → Done (same rules as the tab filters). */
function boardStage(r: Row): "Waiting" | "Cutting" | "Ready" | "Done" | "Cancelled" {
  if (r.status === "cancelled") return "Cancelled";
  if (r.deliveryStatus === "delivered") return "Done";
  const billed = (r.type === "sale" && r.status === "final") || (r.type === "sales_order" && r.status === "invoiced");
  if (r.status === "ready" || r.kitchenStatus === "ready" || r.kitchenStatus === "served" || (billed && !r.kitchenStatus)) return "Ready";
  return r.kitchenStatus === "preparing" ? "Cutting" : "Waiting";
}
/** "BROILER (1.0000), EGG (2.5000)" → "BROILER 1, EGG 2.5". */
const tidyQty = (s: string) => s.replace(/\s*\((\d+)(?:(\.\d*?)0*)?\)/g, (_, a: string, b?: string) => ` ${a}${b && b !== "." ? b : ""}`);
const timeOf = (at: string | Date | null) => (at ? new Date(at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() }) : null);
/** "Today 11:30 am" / "Tomorrow 9:00 am" / "Sat 28 Sep 9:00 am". */
function whenLabel(at: string | Date) {
  const d = new Date(at), now = new Date();
  const dayDiff = Math.round((new Date(d.toDateString()).getTime() - new Date(now.toDateString()).getTime()) / 86400000);
  const day = dayDiff === 0 ? "Today" : dayDiff === 1 ? "Tomorrow" : dayDiff === -1 ? "Yesterday" : d.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: displayTimeZone() });
  return `${day} ${timeOf(d)}`;
}

const PAY_IN_PERSON: Record<string, string> = { cod: "Cash on delivery", pay_at_pickup: "Pay at pickup" };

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
  if (o.paid && Number(o.paid) > 0.004) return two(<span className="text-accent">Paid online</span>, `${fmt(o.paid, sym)}${o.method ? ` · ${o.method.toUpperCase()}` : ""}`);
  if (o.payment === "online") return two(<span className="text-stop">Online · not paid</span>, o.failed ? "customer can try again" : "waiting for the customer");
  if (r.status === "draft" && o.payment && PAY_IN_PERSON[o.payment]) return two(PAY_IN_PERSON[o.payment], `${fmt(Math.max(Number(r.grandTotal) - Number(r.paidTotal), 0), sym)} due`);
  return cell;
}
