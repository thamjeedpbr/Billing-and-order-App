"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { fmt } from "@/components/documents/money";
import { useTimeZone } from "@/components/phone/CountryContext";
import { useNow } from "@/components/ui/useNow";
import type { salesOrdersPage } from "@/lib/services/list-actions";
import { fmtDate, fmtTime } from "@/lib/format";
import { PAY_WORDS } from "@/lib/order-alerts";
import { BTN, MAIN, PLAIN, STOP, type StepOrder, type useOrderSteps } from "./useOrderSteps";

type Row = Awaited<ReturnType<typeof salesOrdersPage>>["rows"][number];
export type Stage = "New" | "Preparing" | "Ready" | "Done" | "Rejected";
type StageOf = Pick<Row, "type" | "status" | "kitchenStatus" | "deliveryStatus"> & { counterPreparing?: boolean | null };

const billed = (r: StageOf) => (r.type === "sale" && r.status === "final") || (r.type === "sales_order" && r.status === "invoiced");
/** Where an order is on the phone board (same rules as the tab filters, services/sales-orders.ts BOARD_TAB). */
export function orderStage(r: StageOf): Stage {
  if (r.status === "cancelled") return "Rejected";
  if (r.deliveryStatus === "delivered") return "Done";
  if (r.type === "sales_order" && r.status === "draft") return "New";
  return r.status === "ready" || r.kitchenStatus === "ready" || r.kitchenStatus === "served" || (billed(r) && !r.kitchenStatus && !r.counterPreparing) ? "Ready" : "Preparing";
}

export function Pill({ children, tone = "soft" }: { children: ReactNode; tone?: "soft" | "fill" | "stop" }) {
  return <span className={`inline-flex h-[22px] items-center whitespace-nowrap rounded-full px-2.5 text-[12.5px] font-semibold ${tone === "fill" ? "bg-accent text-white" : tone === "stop" ? "bg-stop-soft text-stop" : "bg-brand-soft text-brand"}`}>{children}</span>;
}
export const kindLabel = (t: string | null) => (t ? t.replace("_", "-").replace(/^./, (c) => c.toUpperCase()) : null);
/** "just now", "6 min", "2 h", "3 days" */
export function span(ms: number) {
  const m = Math.max(0, Math.floor(ms / 60_000));
  return m < 1 ? "just now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} day${m < 2880 ? "" : "s"}`;
}
const ago = (ms: number) => { const s = span(ms); return s === "just now" ? s : `${s} ago`; };
/** "11:50 am", with the day when it isn't today. */
function at(d: Date, now: number, tz: string) { return fmtDate(d, tz) === fmtDate(new Date(now), tz) ? fmtTime(d, tz) : `${fmtDate(d, tz)} ${fmtTime(d, tz)}`; }

function payText(r: Row, stage: Stage, sym: string): { text: string; red?: boolean } {
  const due = Number(r.grandTotal) - Number(r.paidTotal), o = r.online;
  if (stage === "Rejected") return { text: "Not billed" };
  if (o?.paid && Number(o.paid) > 0.004 && due <= 0.005) return o.test ? { text: "Test payment", red: true } : { text: "Paid online" };
  if (due <= 0.005) return { text: "Paid" };
  if (billed(r)) return { text: `Due ${fmt(due, sym)}`, red: true };
  if (o?.payment === "online") return { text: "Online, not paid", red: true };
  if (o?.payment) return { text: PAY_WORDS[o.payment] ?? "Not paid" };
  return { text: Number(r.paidTotal) > 0.005 ? `Paid ${fmt(r.paidTotal, sym)}` : "Not paid" };
}

/** Phones: one order on the board. It shows its stage's facts and only the next step (docs/mockups/phone-orders-and-alerts.html). */
export function PhoneOrderCard({ r, href, steps }: { r: Row; href: string; steps: ReturnType<typeof useOrderSteps> }) {
  const now = useNow(30_000), tz = useTimeZone();
  const { rules: { sym, can }, busy } = steps;
  const stage = orderStage(r), pay = payText(r, stage, sym), kitchen = !!r.kitchenStatus;
  const o: StepOrder = { id: r.id, docNo: r.docNo, token: r.tokenNo, customer: r.customer, total: r.grandTotal, paidOnline: Number(r.online?.paid ?? 0) > 0.004 };
  const started = r.preparingAt && (r.kitchenStatus === "preparing" || !kitchen) ? new Date(r.preparingAt).getTime() : null;
  const promised = r.promisedAt ? new Date(r.promisedAt) : null;
  const late = stage === "Preparing" && !!promised && promised.getTime() < now;
  const kind = r.table ?? (r.online && r.orderType === "takeaway" ? "Pickup" : kindLabel(r.orderType));
  const sub = stage === "New" ? [r.docNo, ago(now - new Date(r.createdAt ?? r.docDate).getTime()), promised ? `for ${at(promised, now, tz)}` : null]
    : stage === "Done" ? [r.deliveredAt ? `Given ${at(new Date(r.deliveredAt), now, tz)}` : "Given", r.billNo ?? r.docNo]
    : stage === "Rejected" ? [r.docNo, r.cancelledAt ? `rejected ${at(new Date(r.cancelledAt), now, tz)}` : "rejected"]
    : [kind, stage === "Ready" ? (r.readyAt ? `ready ${span(now - new Date(r.readyAt).getTime())}` : "ready") : promised ? `by ${at(promised, now, tz)}` : null];
  const pills: ReactNode[] = [];
  if (stage === "New") { if (r.online) pills.push(<Pill key="o">Online</Pill>); if (kind) pills.push(<Pill key="k">{kind}</Pill>); }
  if (stage === "Preparing") {
    pills.push(started ? <Pill key="p" tone="fill">Preparing {span(now - started)}</Pill> : <Pill key="p">Not started</Pill>);
    if (late) pills.push(<Pill key="l" tone="stop">Late</Pill>);
    if (r.online) pills.push(<Pill key="o">Online</Pill>);
  }
  if (r.online?.guest && stage === "New") pills.push(<Pill key="g" tone="stop">Guest</Pill>);
  const off = busy !== null, mine = busy === r.id;
  const mayPrepare = kitchen ? can.kitchen : can.accept;
  const paidUp = Number(r.grandTotal) - Number(r.paidTotal) <= 0.005;
  const buttons = stage === "New" ? [
    can.reject && <button key="x" type="button" disabled={off} onClick={() => steps.reject(o)} className={`${BTN} ${STOP}`}>Reject</button>,
    can.accept && <button key="a" type="button" disabled={off} onClick={() => void steps.accept(o)} className={`${BTN} ${MAIN} flex-[2]`}>{mine ? "Accepting…" : "Accept"}</button>,
  ] : stage === "Preparing" ? [
    mayPrepare && (started
      ? <button key="r" type="button" disabled={off} onClick={() => void steps.ready(o, kitchen)} className={`${BTN} ${MAIN}`}>{mine ? "Saving…" : "Ready"}</button>
      : <button key="s" type="button" disabled={off} onClick={() => void steps.start(o)} className={`${BTN} ${MAIN}`}>{mine ? "Saving…" : "Start preparing"}</button>),
    // not theirs to prepare: they can still bill it, as before
    !mayPrepare && can.bill && !billed(r) && <button key="b" type="button" disabled={off} onClick={() => void steps.bill(o)} className={`${BTN} ${MAIN}`}>{mine ? "Billing…" : `Bill ${fmt(r.grandTotal, sym)}`}</button>,
  ] : stage === "Ready" ? [
    r.customerMobile && r.customerMobile !== "0000000000" && <a key="c" href={`tel:${r.customerMobile}`} className={`${BTN} ${PLAIN}`}><PhoneIcon />Call</a>,
    r.canDeliver ? can.give && <button key="g" type="button" disabled={off} onClick={() => void steps.give(o)} className={`${BTN} ${MAIN} flex-[2]`}>{mine ? "Saving…" : "Give to customer"}</button>
      : paidUp && can.accept && can.bill ? <button key="g" type="button" disabled={off} onClick={() => void steps.give(o)} className={`${BTN} ${MAIN} flex-[2]`}>{mine ? "Saving…" : "Give to customer"}</button>
      : can.bill && <button key="b" type="button" disabled={off} onClick={() => void steps.bill(o)} className={`${BTN} ${MAIN} flex-[2]`}>{mine ? "Billing…" : `Bill ${fmt(r.grandTotal, sym)}`}</button>,
  ] : [];
  const shown = buttons.filter(Boolean);
  const unbilled = r.type === "sales_order" && (stage === "New" || stage === "Preparing" || stage === "Ready") && !billed(r);
  const later = unbilled && !paidUp && steps.canOwe(r.walkIn) && (stage !== "New" || can.accept);
  const collect = can.receive && billed(r) && !paidUp && r.billId ? r.billId : null;
  return (
    <div data-card-href={href} className={`cursor-pointer rounded-2xl bg-white active:bg-zebra ${stage === "New" ? "border-2 border-accent px-[13px] py-[11px]" : "border border-line px-3.5 py-3"}`}>
      <div className="flex items-start gap-[11px]">
        {stage !== "New" && r.tokenNo && <span className={`grid h-[46px] min-w-[46px] shrink-0 place-items-center rounded-xl px-1.5 text-[19px] font-bold tabular-nums ${stage === "Ready" ? "bg-accent text-white" : "bg-brand-soft text-brand"}`}>{r.tokenNo}</span>}
        <span className="min-w-0 flex-1"><b className="block truncate text-[16px] font-semibold">{r.customer || "Walk-in"}</b><span className="block text-[13.5px] text-ink-soft">{sub.filter(Boolean).join(" · ")}</span></span>
        <span className="shrink-0 text-right"><b className={`block text-[17px] font-bold tabular-nums ${stage === "Rejected" ? "text-ink-soft line-through" : ""}`}>{fmt(r.grandTotal, sym)}</b><span className={`block text-[13px] font-medium ${pay.red ? "text-stop" : "text-ink-soft"}`}>{pay.text}</span></span>
      </div>
      <p className="mt-2 line-clamp-2 text-[14.5px]">{r.itemsText || `${r.lineCount} item(s)`}</p>
      {stage === "Rejected" && r.cancelledReason && <p className="mt-2 rounded-lg bg-stop-soft px-2.5 py-1.5 text-[13.5px] font-medium text-stop">{r.cancelledReason}</p>}
      {pills.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{pills}</div>}
      {shown.length > 0 && <div className="mt-[11px] flex cursor-default gap-2" onClick={(e) => e.stopPropagation()}>{shown}</div>}
      {(later || collect) && <div className="mt-2 flex cursor-default gap-2" onClick={(e) => e.stopPropagation()}>
        {later && <button type="button" disabled={off} onClick={() => steps.owe(o)} className={`${BTN} ${PLAIN}`}>Give, pay later</button>}
        {collect && <Link href={`/sales/${collect}`} className={`${BTN} ${PLAIN}`}>Receive {fmt(Number(r.grandTotal) - Number(r.paidTotal), sym)}</Link>}
      </div>}
    </div>
  );
}

export function PhoneIcon({ className = "h-5 w-5" }: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden><path d="M2.25 6.75c0 8.284 6.716 15 15 15h2.25a2.25 2.25 0 0 0 2.25-2.25v-1.372c0-.516-.351-.966-.852-1.091l-4.423-1.106c-.44-.11-.902.055-1.173.417l-.97 1.293c-.282.376-.769.542-1.21.38a12.035 12.035 0 0 1-7.143-7.143c-.162-.441.004-.928.38-1.21l1.293-.97c.363-.271.527-.734.417-1.173L6.963 3.102a1.125 1.125 0 0 0-1.091-.852H4.5A2.25 2.25 0 0 0 2.25 4.5v2.25Z" /></svg>;
}
