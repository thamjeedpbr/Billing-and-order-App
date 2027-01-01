"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Input, LinkButton, PageHeader } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmt } from "@/components/documents/money";
import { confirmLineQtyAction } from "@/lib/services/kitchen-actions";
import { reprintKitchenTickets } from "@/lib/services/print-actions";
import { invoiceFromOrder, deliverOrder } from "@/lib/services/sales-orders";
import { orderStage } from "@/components/orders/PhoneOrderCard";
import { useOrderSteps } from "@/components/orders/useOrderSteps";
import { MarkReviewed, PhoneOrderView } from "@/components/orders/PhoneOrderView";
import { useBillChoice } from "@/components/sales-orders/BillChoice";
import { isKitchenDone } from "@/lib/orders";
import { useTimeZone } from "@/components/phone/CountryContext";
import { PhoneText } from "@/components/phone/PhoneText";
import { fmtDateTime, fmtTime } from "@/lib/format";
import { OnlineOrderCard, type OnlinePaymentRow } from "@/components/sales-orders/OnlineOrderCard";

type Order = Awaited<ReturnType<typeof import("@/lib/services/sales-orders").getSalesOrder>> extends infer T
  ? NonNullable<T>
  : never;

export function OrderDetailView({
  order,
  sym,
  canConfirmCounter,
  canInvoice,
  canCancel,
  canReprint = false,
  canBlockNumber = false,
  canSaveAddress = false,
  onlinePayments = [],
  canRefund = false,
}: {
  order: Order;
  sym: string;
  canConfirmCounter: boolean;
  canInvoice: boolean;
  canCancel: boolean;
  canReprint?: boolean;
  canBlockNumber?: boolean;
  canSaveAddress?: boolean;
  onlinePayments?: OnlinePaymentRow[];
  canRefund?: boolean;
}) {
  const tz = useTimeZone();
  const online = order.source === "web";
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const billChoice = useBillChoice(sym); // running bill: add to the customer's bill from today?
  const [editingQty, setEditingQty] = useState<{ [lineId: number]: string }>({});

  const isOpen = order.status === "draft" || order.status === "confirmed";
  const due = Math.max(0, Number(order.grandTotal) - Number(order.paidTotal));
  const isPaidInFull = due <= 0.005;

  const handleConfirmQty = async (ticketLineId: number, lineId: number, defaultQty: string) => {
    const qty = editingQty[lineId] || defaultQty;
    if (!qty || Number(qty) <= 0) {
      toast("Enter a valid quantity", "error");
      return;
    }
    setBusy(true);
    const res = await confirmLineQtyAction({
      ticketLineId,
      actualQty: qty,
      reason: "Counter confirmation",
      confirmedFrom: "counter",
    });
    setBusy(false);
    if (res.ok) {
      toast("Quantity confirmed from counter");
      router.refresh();
    } else {
      toast(res.error || "Failed to confirm quantity", "error");
    }
  };

  const handleDeliver = async () => {
    const kitchenDone = isKitchenDone(order.kitchenStatus);
    if (!kitchenDone && !(await ask({ title: "Kitchen is still working", message: "Kitchen is still working on this order. Deliver it anyway?\n\nIt will be removed from the kitchen screen and billed at the current weight.", confirmLabel: "Deliver anyway" }))) return;
    setBusy(true);
    const res = await deliverOrder({ orderId: order.id, forceKitchen: !kitchenDone });
    setBusy(false);
    if (res.ok) {
      toast("Order delivered and finalized successfully");
      router.push(`/sales/${res.data.id}`);
    } else {
      toast(res.error.message, "error");
    }
  };

  const handleCreateInvoice = async () => {
    // a walk-in guest pays in full, so ask how; a customer's bill may stay due
    if (order.customer?.isDefault) return steps.bill(stepOrder);
    setBusy(true);
    const pick = await billChoice.choose(order.id);
    if (!pick) { setBusy(false); return; }
    const res = await invoiceFromOrder({
      orderId: order.id,
      payments: [],
      appendTo: pick.appendTo,
    });
    setBusy(false);
    if (res.ok) {
      toast(res.data.appended ? `Added to ${res.data.docNo}` : "Invoice created successfully");
      router.push(`/sales/${res.data.id}`);
    } else {
      toast(res.error.message, "error");
    }
  };

  // paid online (docs/27 §7d): cancelling refunds it through Razorpay
  const paidOnline = onlinePayments.filter((p) => p.status === "paid").reduce((a, p) => a + Number(p.refundable), 0);
  // accept, prepare, ready and cancel: the same steps as the board and the alert
  const steps = useOrderSteps();
  const { can } = steps.rules;
  const stepOrder = { id: order.id, docNo: order.docNo, token: order.tokenNo, customer: order.customer?.displayName ?? null, total: order.grandTotal, paidOnline: paidOnline > 0.004 };
  const stage = orderStage({ type: "sales_order", status: order.status, kitchenStatus: order.kitchenStatus, deliveryStatus: order.deliveryStatus, counterPreparing: !!(order.meta as { counterPreparing?: boolean } | null)?.counterPreparing });
  const kitchen = !!order.kitchenStatus;
  const started = order.kitchenStatus === "preparing" || (!kitchen && !!(order.meta as { preparingAt?: string } | null)?.preparingAt);

  // Find ticket line for a document line
  const findTicketLine = (docLineId: number) => {
    for (const t of order.tickets) {
      const tl = t.lines.find((l) => l.documentLineId === docLineId);
      if (tl) return tl;
    }
    return null;
  };

  return (<>
    <MarkReviewed id={order.id} />
    <PhoneOrderView order={order} payments={onlinePayments} canBlock={canBlockNumber} canSaveAddress={canSaveAddress} />
    <div className="flex flex-col gap-4 max-sm:hidden">
      {billChoice.dialog}
      <PageHeader
        title={`Token #${order.tokenNo ?? order.id} — ${order.docNo ?? `Order #${order.id}`}`}
        subtitle={`Created ${fmtDateTime(order.createdAt, tz)}`}
        actions={
          <div className="flex items-center gap-2">
            <Badge
              tone={
                order.status === "ready"
                  ? "green"
                  : order.status === "confirmed"
                  ? "blue"
                  : order.status === "invoiced"
                  ? "neutral"
                  : order.status === "cancelled"
                  ? "red"
                  : "amber"
              }
            >
              {order.status === "draft" ? "New" : order.status}
            </Badge>
            <LinkButton href="/sales/orders" variant="secondary">
              ← Back to orders
            </LinkButton>
            {canReprint && order.status !== "draft" && order.status !== "cancelled" && (
              <Button variant="secondary" disabled={busy} onClick={async () => {
                setBusy(true);
                const r = await reprintKitchenTickets({ documentId: order.id });
                setBusy(false);
                toast(r.ok ? `Reprinting ${r.data.tickets} kitchen ticket${r.data.tickets === 1 ? "" : "s"}` : r.error.message, r.ok ? "success" : "error");
              }}>
                🖨 Reprint kitchen tickets
              </Button>
            )}
            {stage === "New" && can.accept && (
              <Button variant="primary" disabled={steps.busy !== null} onClick={() => void steps.accept(stepOrder)}>Accept</Button>
            )}
            {stage === "Preparing" && (kitchen ? can.kitchen : can.accept) && (
              <Button variant="primary" disabled={steps.busy !== null} onClick={() => void (started ? steps.ready(stepOrder, kitchen) : steps.start(stepOrder))}>{started ? "Ready" : "Start preparing"}</Button>
            )}
            {(order.status === "ready" || (order.status === "confirmed" && canInvoice)) && (
              isPaidInFull ? (
                <Button
                  variant="money"
                  className="bg-accent hover:bg-accent-2 text-white font-bold flex items-center gap-1.5"
                  disabled={busy}
                  onClick={handleDeliver}
                >
                  <span>✓</span>
                  <span>Deliver now</span>
                </Button>
              ) : (
                <Button variant="money" disabled={busy} onClick={handleCreateInvoice}>
                  Convert to sale
                </Button>
              )
            )}
            {isOpen && canCancel && (
              <Button variant="danger" disabled={steps.busy !== null || (paidOnline > 0.004 && !canRefund)} onClick={() => steps.reject(stepOrder)} title={paidOnline > 0.004 && !canRefund ? "Paid online: cancelling refunds it, which needs \"Refund online payments\"" : undefined}>
                {`${stage === "New" ? "Reject" : "Cancel"}${paidOnline > 0.004 ? ` and refund ${fmt(paidOnline, sym)}` : stage === "New" ? "" : " order"}`}
              </Button>
            )}
          </div>
        }
      />

      {/* Overview cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card className="p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Customer</div>
          <div className="mt-1 font-semibold text-sm">{order.customer?.displayName ?? "Walk-in customer"}</div>
          {order.customer?.mobile && <div className="text-xs text-ink-soft"><PhoneText value={order.customer.mobile} /></div>}
        </Card>

        <Card className="p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Order Type & Station</div>
          <div className="mt-1 font-semibold text-sm capitalize">
            {order.table ?? (order.orderType ? order.orderType.replace("_", " ") : "Direct Takeaway")}
          </div>
          <div className="text-xs text-ink-soft">Location: {order.location?.name ?? "Default"}</div>
        </Card>

        <Card className="p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Kitchen Status</div>
          <div className="mt-1">
            <Badge tone={order.kitchenStatus === "ready" ? "green" : order.kitchenStatus === "preparing" ? "amber" : "blue"}>
              {order.kitchenStatus ?? "Not sent"}
            </Badge>
          </div>
          {order.promisedAt && (
            <div className="mt-2 rounded-md border border-[#c9d9f8] bg-brand-soft px-2 py-1 text-[12px] text-accent-2">
              Deliver on <b>{new Date(order.promisedAt).toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric", timeZone: tz })}</b>
              {" · "}{new Date(order.promisedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: tz })}
            </div>
          )}
        </Card>

        <Card className="p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Total Amount</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-brand">{fmt(order.grandTotal, sym)}</div>
          {Number(order.paidTotal) > 0 && (
            <div className="text-xs text-accent">Advance paid: {fmt(order.paidTotal, sym)}</div>
          )}
        </Card>
      </div>

      {online && (
        <OnlineOrderCard orderId={order.id} meta={(order.meta ?? {}) as Record<string, unknown>} address={order.deliveryAddress} customerName={order.customer?.displayName ?? null}
          canBlock={canBlockNumber} canSaveAddress={canSaveAddress} payments={onlinePayments} canRefund={canRefund} sym={sym} />
      )}
      {online && order.notes && (
        <Card className="p-3 text-[13.5px]"><span className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Note from the customer</span><div className="mt-1 whitespace-pre-wrap">{order.notes}</div></Card>
      )}

      {/* Tickets & stations breakdown */}
      {order.tickets.length > 0 && (
        <Card className="p-4">
          <h2 className="text-sm font-bold uppercase tracking-wider text-ink-soft mb-3">Kitchen Tickets ({order.tickets.length})</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {order.tickets.map((t) => (
              <div key={t.id} className="rounded-lg border border-line bg-zebra/40 p-3 text-xs">
                <div className="flex items-center justify-between font-bold mb-2">
                  <span
                    className="rounded px-1.5 py-0.5 text-[11px] text-white"
                    style={{ backgroundColor: t.stationColor || "#e11d48" }}
                  >
                    {t.stationName}
                  </span>
                  <Badge tone={t.status === "ready" || t.status === "served" ? "green" : t.status === "preparing" ? "amber" : "blue"}>
                    {t.status}
                  </Badge>
                </div>
                <div className="text-ink-soft">
                  Ticket #{t.ticketNo} · {t.lines.length} item(s) · {fmtTime(t.createdAt, tz)}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Order Lines & Counter Confirmation */}
      <Card className="overflow-hidden">
        <div className="p-3 border-b border-line bg-zebra/30 flex items-center justify-between">
          <h2 className="font-bold text-sm">Order Items</h2>
          {canConfirmCounter && (
            <span className="text-xs text-accent font-medium">
              ✓ Counter quantity confirmation enabled
            </span>
          )}
        </div>

        <table className="dt">
          <thead>
            <tr>
              <th className="w-10">#</th>
              <th>Item</th>
              <th className="w-28">Ordered Qty</th>
              <th className="w-44">Actual Qty (Weigh-and-bill)</th>
              <th className="text-center w-28">Station Status</th>
              <th className="text-right w-24">Unit Price</th>
              <th className="text-right w-28">Line Total</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((l) => {
              const tl = findTicketLine(l.id);
              const isLineConfirmed = tl?.status === "ready" || tl?.status === "served";

              return (
                <tr key={l.id} className={isLineConfirmed ? "bg-brand-soft/30" : ""}>
                  <td className="text-ink-soft">{l.lineNo}</td>
                  <td>
                    <div className="font-semibold text-[13px]">{l.productName}</div>
                    {l.variationName !== "DEFAULT" && <div className="text-[11px] text-ink-soft">{l.variationName}</div>}
                    {l.kitchenNote && <div className="text-[11px] text-accent-2 italic">Note: {l.kitchenNote}</div>}
                  </td>
                  <td className="font-medium text-[13px] tabular-nums">
                    {Number(l.orderedQuantity ?? l.quantity)} {l.unit}
                  </td>
                  <td>
                    {tl && l.qtyEditableInKitchen && !isLineConfirmed && canConfirmCounter ? (
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="number"
                          step="any"
                          defaultValue={String(Number(l.quantity))}
                          onChange={(e) => setEditingQty({ ...editingQty, [l.id]: e.target.value })}
                          className="!h-7 !w-20 text-right font-mono text-xs tabular-nums"
                        />
                        <span className="text-xs text-ink-soft">{l.unit}</span>
                        <Button
                          type="button"
                          variant="secondary"
                          className="!h-7 !px-2 !text-xs font-bold text-accent"
                          disabled={busy}
                          onClick={() => handleConfirmQty(tl.id, l.id, String(Number(l.quantity)))}
                        >
                          Confirm
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <span className="font-semibold tabular-nums text-[13px]">
                          {Number(tl?.confirmedQty ?? l.quantity)} {l.unit}
                        </span>
                        {tl?.confirmedQty && <span className="text-xs text-accent font-bold">✓</span>}
                        {tl?.confirmedFrom && (
                          <span className="text-[10px] text-ink-soft uppercase tracking-wider">
                            ({tl.confirmedFrom})
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="text-center">
                    {tl ? (
                      <Badge tone={tl.status === "ready" || tl.status === "served" ? "green" : tl.status === "preparing" ? "amber" : "blue"}>
                        {tl.status}
                      </Badge>
                    ) : (
                      <span className="text-xs text-ink-soft">Standard item</span>
                    )}
                  </td>
                  <td className="text-right tabular-nums text-[13px]">{fmt(l.unitPriceInc, sym)}</td>
                  <td className="text-right font-semibold tabular-nums text-[13px]">{fmt(l.lineTotal, sym)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      {confirmDialog}
      {steps.sheets}
    </div>
  </>);
}
