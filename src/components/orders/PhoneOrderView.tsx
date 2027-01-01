"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PhoneBar } from "@/components/ui/PhoneBar";
import { fmt } from "@/components/documents/money";
import { PhoneText } from "@/components/phone/PhoneText";
import { useTimeZone } from "@/components/phone/CountryContext";
import { OnlineOrderCard, type OnlinePaymentRow } from "@/components/sales-orders/OnlineOrderCard";
import { useNow } from "@/components/ui/useNow";
import { reviewOrders } from "@/lib/services/order-actions";
import { fmtDateTime, itemName } from "@/lib/format";
import { PAY_WORDS, READY_MINUTES } from "@/lib/order-alerts";
import { kindLabel, orderStage, PhoneIcon, Pill, span } from "./PhoneOrderCard";
import { BTN, MAIN, PLAIN, STOP, useOrderSteps, type StepOrder } from "./useOrderSteps";

type Order = NonNullable<Awaited<ReturnType<typeof import("@/lib/services/sales-orders").getSalesOrder>>>;

/** Opening an order is "somebody reviewed it": the ring stops on every device. */
export function MarkReviewed({ id }: { id: number }) {
  const done = useRef(0);
  useEffect(() => { if (done.current !== id) { done.current = id; void reviewOrders({ ids: [id] }).catch(() => {}); } }, [id]);
  return null;
}

/** Phones: the whole order on one page, with its next step pinned at the bottom (mock-up screen 5). */
export function PhoneOrderView({ order, payments, canBlock, canSaveAddress }: { order: Order; payments: OnlinePaymentRow[]; canBlock: boolean; canSaveAddress: boolean }) {
  const tz = useTimeZone(), now = useNow(30_000), router = useRouter();
  const steps = useOrderSteps((_, step) => { if (step === "accept" || step === "reject" || step === "give") router.push("/sales/orders"); });
  const { rules: { sym, can, askTime, minutes }, busy } = steps;
  const [mins, setMins] = useState(minutes);
  const stage = orderStage({ type: "sales_order", status: order.status, kitchenStatus: order.kitchenStatus, deliveryStatus: order.deliveryStatus, counterPreparing: !!(order.meta as { counterPreparing?: boolean } | null)?.counterPreparing });
  const online = ((order.meta ?? {}) as { online?: { guest?: boolean; payment?: string; test?: boolean; phone?: string; name?: string } }).online;
  const refundable = payments.filter((p) => p.status === "paid").reduce((a, p) => a + Number(p.refundable), 0);
  const o: StepOrder = { id: order.id, docNo: order.docNo, token: order.tokenNo, customer: order.customer?.displayName ?? null, total: order.grandTotal, paidOnline: refundable > 0.004 };
  const due = Number(order.grandTotal) - Number(order.paidTotal), kitchen = !!order.kitchenStatus, billed = order.status === "invoiced";
  const started = order.kitchenStatus === "preparing" || (!kitchen && !!(order.meta as { preparingAt?: string } | null)?.preparingAt);
  const phone = [order.customer?.mobile, online?.phone].find((m) => m && m !== "0000000000") ?? null; // a walk-in's placeholder is nobody
  const a = order.deliveryAddress;
  const address = a ? [a.line1, a.line2, a.landmark, [a.city, a.pincode].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "";
  const map = a?.lat != null && a?.lng != null ? `https://www.google.com/maps?q=${a.lat},${a.lng}` : null;
  const off = busy !== null;
  const charges: Array<[string, number]> = [["Discount", -Number(order.discountAmount)], ["Delivery charge", Number(order.deliveryCharge) + Number(order.shippingCharges)], ["Packing", Number(order.packingCharge)],
    ...(order.otherCharges ?? []).map((c): [string, number] => [c.label, Number(c.amount)]), ["Round off", Number(order.roundOff)]];
  const next = stage === "New" ? <>
      {can.reject && <button type="button" disabled={off} onClick={() => steps.reject(o)} className={`${BTN} ${STOP} !h-14`}>Reject</button>}
      {can.accept && <button type="button" disabled={off} onClick={() => void steps.accept(o, askTime && !order.promisedAt ? mins : null)} className={`${BTN} ${MAIN} !h-14 flex-[2]`}>{off ? "Saving…" : "Accept"}</button>}
    </> : stage === "Preparing" && (kitchen ? can.kitchen : can.accept) ? <button type="button" disabled={off} onClick={() => void (started ? steps.ready(o, kitchen) : steps.start(o))} className={`${BTN} ${MAIN} !h-14`}>{off ? "Saving…" : started ? "Ready" : "Start preparing"}</button>
    : stage === "Ready" ? (billed ? can.give : due <= 0.005 && can.accept && can.bill) ? <button type="button" disabled={off} onClick={() => void steps.give(o)} className={`${BTN} ${MAIN} !h-14`}>{off ? "Saving…" : "Give to customer"}</button>
      : !billed && can.bill ? <button type="button" disabled={off} onClick={() => void steps.bill(o)} className={`${BTN} ${MAIN} !h-14`}>{off ? "Billing…" : `Bill ${fmt(order.grandTotal, sym)}`}</button> : null
    : null;
  const cancellable = (stage === "Preparing" || stage === "Ready") && !billed && can.reject;
  const card = "rounded-2xl border border-line bg-white px-3.5 py-3";
  return (
    <div className="-m-3 flex min-h-[calc(100%+1.5rem)] flex-col sm:hidden">
      <PhoneBar className="sticky -top-3 z-20" back="/sales/orders" title={order.customer?.displayName ?? "Walk-in customer"}
        sub={[order.tokenNo ? `Token #${order.tokenNo}` : null, order.docNo, stage === "New" ? span(now - new Date(order.createdAt).getTime()).replace(/^(?!just)(.*)$/, "$1 ago") : null].filter(Boolean).join(" · ")}
        right={phone && <a href={`tel:${phone}`} aria-label="Call the customer" className="grid h-10 w-10 place-items-center rounded-lg active:bg-white/15"><PhoneIcon /></a>} />
      <div className="flex flex-1 flex-col gap-2.5 p-3">
        <div className={card}>
          <div className="flex flex-wrap gap-1.5"><Pill tone={stage === "Rejected" ? "stop" : "fill"}>{stage}</Pill>{online && <Pill>Online</Pill>}{(order.table || order.orderType) && <Pill>{order.table ?? (online && order.orderType === "takeaway" ? "Pickup" : kindLabel(order.orderType))}</Pill>}{online?.guest && !order.table && <Pill tone="stop">Guest</Pill>}</div>
          {order.promisedAt && stage !== "Rejected" && <p className="mt-2 text-[14.5px]">Ready by <b className="font-semibold">{fmtDateTime(order.promisedAt, tz)}</b></p>}
          {address && <p className="mt-2 text-[14.5px]">{address}</p>}
          {map && <a href={map} target="_blank" rel="noreferrer" className="mt-0.5 flex h-9 items-center text-[14px] font-semibold text-accent">Open the map</a>}
          {phone && <p className="mt-1 text-[13.5px] text-ink-soft"><PhoneText value={phone} /></p>}
          {stage === "Rejected" && order.cancelledReason && <p className="mt-2 text-[14.5px] text-stop">{order.cancelledReason}</p>}
        </div>
        <div className={card}>
          {order.lines.map((l) => (
            <div key={l.id} className="flex gap-2.5 border-b border-line-soft py-[9px] text-[15px] first:pt-0"><div className="min-w-0 flex-1"><b className="font-semibold">{itemName(l.productName, l.variationName)}</b>
              <div className="text-[13.5px] text-ink-soft">{Number(l.quantity)} {l.unit} × {fmt(l.unitPriceInc, sym)}{l.kitchenNote ? ` · ${l.kitchenNote}` : ""}</div></div><b className="font-semibold tabular-nums">{fmt(l.lineTotal, sym)}</b></div>
          ))}
          {charges.filter(([, v]) => Math.abs(v) > 0.004).map(([k, v]) => <div key={k} className="flex justify-between border-b border-line-soft py-[9px] text-[15px] tabular-nums"><span>{k}</span><span>{fmt(v, sym)}</span></div>)}
          <div className="flex justify-between pt-[9px] text-[17px] font-bold tabular-nums"><span>Total</span><span>{fmt(order.grandTotal, sym)}</span></div>
          <p className={`mt-0.5 text-[13.5px] ${billed && due > 0.005 ? "text-stop" : "text-ink-soft"}`}>{due <= 0.005 ? (refundable > 0.004 ? (online?.test ? "Test payment, no real money" : "Paid online") : "Paid") : Number(order.paidTotal) > 0.005 ? `Paid ${fmt(order.paidTotal, sym)}, ${fmt(due, sym)} to pay` : online?.payment ? PAY_WORDS[online.payment] ?? "Not paid" : "Not paid"}</p>
        </div>
        {order.notes && <p className="whitespace-pre-wrap rounded-xl bg-brand-soft px-3 py-2.5 text-[14.5px] text-brand"><b>{online ? "Customer's note" : "Note"}:</b> {order.notes}</p>}
        {stage === "New" && can.accept && askTime && !order.promisedAt && (
          <div className={card}><h2 className="mb-1.5 text-[14px] font-semibold">Ready in</h2>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Ready in">{[...new Set([...READY_MINUTES.slice(0, 4), minutes])].sort((x, y) => x - y).map((m) => (
              <button key={m} type="button" aria-pressed={mins === m} onClick={() => setMins(m)} className={`h-11 rounded-full border px-3.5 text-[14.5px] ${mins === m ? "border-accent bg-accent font-semibold text-white" : "border-line bg-white font-medium"}`}>{m} min</button>))}</div></div>
        )}
        {!billed && (stage === "New" ? can.accept : stage === "Preparing" || stage === "Ready") && due > 0.005 && steps.canOwe(order.customer?.isDefault ?? true) && <button type="button" disabled={off} onClick={() => steps.owe(o)} className={`${BTN} ${PLAIN} !flex-none`}>Give, pay later</button>}
        {order.source === "web" && <OnlineOrderCard orderId={order.id} meta={(order.meta ?? {}) as Record<string, unknown>} address={null} customerName={order.customer?.displayName ?? null} canBlock={canBlock} canSaveAddress={canSaveAddress} payments={payments} canRefund={can.refund} sym={sym} />}
        {cancellable && <button type="button" disabled={off} onClick={() => steps.reject(o)} className={`${BTN} ${STOP} !flex-none`}>Cancel this order</button>}
      </div>
      {next && <div className="sticky -bottom-3 z-10 flex gap-2 border-t border-line bg-white px-3 py-2.5">{next}</div>}
      {steps.sheets}
    </div>
  );
}
