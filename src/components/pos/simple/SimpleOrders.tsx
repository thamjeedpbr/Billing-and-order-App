"use client";
import { useState } from "react";
import { fmt } from "@/components/documents/money";
import { canEditOrder, counterState, isBilled, type CounterState } from "@/lib/orders";
import { orderButtons, type OrderCan, type PosOrders } from "@/lib/pos-orders";
import { COMPLETE_BTN, ORDER_LOOK } from "../order-look";
import { useNow } from "@/components/ui/useNow";
import { useT } from "@/lib/i18n";
import { Sheet } from "../Sheet";
import { SimpleKept } from "./SimpleKept";
import type { Parked, Pending } from "../types";
import { displayTimeZone } from "@/lib/format";

type Order = Pending[number];
export const isReadyOrder = (o: Order) => o.status === "ready" || o.kitchenStatus === "ready" || o.kitchenStatus === "served";
const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"] as const;
/** Fixed reasons so nobody has to type (kitchen-orders.md §4d keeps the configurable list for the KDS). */
const REASONS = ["Customer left", "Changed mind", "Wrong item", "Not available", "Took too long", "Other"];

const mins = (from: string | Date | null | undefined, now: number) => (from ? Math.max(0, Math.round((now - new Date(from).getTime()) / 60000)) : null);
/** "Broiler (1.0000)" → "Broiler (1)", "(1.5000)" → "(1.5)": the server summary keeps the 4-decimal quantity. */
const tidy = (t: string) => t.replace(/\((\d+)(?:\.(\d*?[1-9])?0*)\)/g, (_m, a: string, b?: string) => `(${a}${b ? "." + b : ""})`);
type T = (key: string, vars?: Record<string, string | number>) => string;
/** "today 10:42" / "Sat 28 Sep, 10:42" for the time the order was taken. */
export const when = (d: string | Date, t: T) => { const x = new Date(d); const time = x.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() }); return x.toDateString() === new Date().toDateString() ? t("today {time}", { time }) : `${x.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: displayTimeZone() })}, ${time}`; };
/** Item lines of a card: "A (1), B (2)" → ["A (1)", "B (2)"], at most `max` with a "+n more" tail. */
export const itemLines = (summary: string, max = 4) => { const all = tidy(summary).split(", ").filter(Boolean); return all.length > max ? [...all.slice(0, max - 1), `+${all.length - (max - 1)}`] : all; };
const ago = (m: number | null, t: T) => (m == null ? "" : m < 1 ? t("just now") : m < 60 ? t("{n} min", { n: m }) : t("{h} h {m} min", { h: Math.floor(m / 60), m: m % 60 }));

/**
 * Simple POS ORDERS screen (docs/22 §4.4, docs/43 §3.3): ready and not paid first (red), then ready and paid (green),
 * then those being made (orange), then bills kept for later.
 * A token keypad on top narrows the list when the customer says their number.
 */
export function SimpleOrders({
  sym,
  orders,
  parked,
  busy,
  onCollect,
  onDeliver,
  onCancel,
  onResumeParked,
  onRemoveParked,
  cfg,
  can,
  onReady,
  onWeigh,
  onDueBills,
  onEdit,
}: {
  /** put the order in the cart to change it (not billed yet); absent = not allowed */
  onEdit?: (o: Order) => void;
  /** SALES on the bills still to be paid (a bill made on credit or part paid is no order any more) */
  onDueBills?: () => void;
  /** Settings › POS settings, and what this cashier may do with an order */
  cfg: PosOrders;
  can: OrderCan;
  /** the food is made: the order turns red (to pay) or green (paid) */
  onReady: (o: Order) => void;
  sym: string;
  orders: Pending;
  parked: Parked;
  busy: boolean;
  /** Collect what is due (opens the pay sheet). */
  onCollect: (o: Order) => void;
  /** Completed: a settled order leaves the screen (one paid in advance is billed first). */
  onDeliver: (o: Order) => void;
  /** Cancel with the reason chosen on the sheet (already confirmed there). */
  onCancel: (o: Order, reason: string) => void;
  onResumeParked: (id: number) => void;
  onRemoveParked: (id: number) => void;
  /** The cashier types the weight (a kitchen with only a printer has no other way). */
  onWeigh?: (o: Order) => void;
}) {
  const now = useNow();
  const t = useT();
  const [typed, setTyped] = useState("");
  const [cancelling, setCancelling] = useState<Order | null>(null);
  const [reason, setReason] = useState<string | null>(null);

  const tokenOf = (o: Order) => String(o.tokenNo ?? o.id);
  const shown = typed ? orders.filter((o) => tokenOf(o).startsWith(typed) || tokenOf(o) === typed) : orders;
  const view = (o: Order) => orderButtons(o, cfg, can);
  const inState = (...st: CounterState[]) => shown.filter((o) => st.includes(counterState(o)));
  const exact = typed ? orders.find((o) => tokenOf(o) === typed) ?? null : null;

  const card = (o: Order) => {
    const { state, middle, pay, complete } = view(o), look = ORDER_LOOK[state];
    const due = Math.max(Number(o.grandTotal) - Number(o.paidTotal), 0);
    const settled = state === "ready_paid" || state === "preparing_paid", onCredit = settled && due > 0.005;
    const age = ago(mins(o.createdAt, now), t);
    const late = (state === "preparing" || state === "preparing_paid") && o.promisedAt && new Date(o.promisedAt).getTime() < now - 60000;
    const btn = "h-16 rounded-xl px-2 text-[20px] font-black active:scale-[.98] disabled:opacity-40";
    return (
      <div key={o.id} className={`flex flex-col gap-2 rounded-2xl border-2 p-4 ${look.card} ${exact?.id === o.id ? "ring-4 ring-brand/40" : ""}`}>
        <div className="flex items-start justify-between gap-2">
          <span className="text-[48px] font-black leading-none tabular-nums">#{o.tokenNo ?? o.id}</span>
          <div className="flex flex-col items-end gap-1">
            <span className={`rounded-full px-3 py-1 text-[14px] font-bold ${look.pill}`}>{t(look.label)}</span>
            <div className="flex items-center gap-1">
            {onEdit && canEditOrder(o) && <button type="button" disabled={busy} onClick={() => onEdit(o)} aria-label={t("Edit token {n}", { n: tokenOf(o) })} className="h-10 rounded-full bg-white px-4 text-[15px] font-bold text-brand ring-1 ring-line active:bg-brand-soft disabled:opacity-40">✎ {t("Edit")}</button>}
            <button type="button" onClick={() => { setCancelling(o); setReason(null); }} aria-label={t("More for token {n}", { n: tokenOf(o) })} className="flex h-10 w-10 items-center justify-center rounded-full text-[22px] text-ink-soft active:bg-black/10">⋯</button>
            </div>
          </div>
        </div>
        <div className="text-[17px] font-semibold">{o.customer ?? t("Walk-in")}{o.orderType === "delivery" ? ` · ${t("🛵 Delivery")}` : o.table ? ` · ${o.table}` : o.orderType === "dine_in" ? ` · ${t("🍽 Dine-in")}` : ""}</div>
        {o.itemsSummary && (
          <ul className="text-[15px] leading-snug text-ink">
            {itemLines(o.itemsSummary).map((line, i) => <li key={i} className={line.startsWith("+") ? "text-ink-soft" : ""}>{line.startsWith("+") ? t("{n} more", { n: line.slice(1) }) : `• ${line}`}</li>)}
          </ul>
        )}
        <div className="text-[14px] font-semibold text-ink-soft">🕒 {when(o.createdAt, t)}</div>
        <div className="flex items-center justify-between text-[14px] text-ink-soft">
          <span>{age ? t("{age} ago", { age }) : ""}{late ? <b className="ml-2 text-stop">{t("late")}</b> : ""}</span>
          <span className="font-semibold">{onCredit ? t("On credit {amount}", { amount: fmt(due.toFixed(2), sym) }) : settled ? t("Paid {amount}", { amount: fmt(o.grandTotal, sym) }) : Number(o.paidTotal) > 0 ? t("Paid {paid} of {total}", { paid: fmt(o.paidTotal, sym), total: fmt(o.grandTotal, sym) }) : t("Total {amount}", { amount: fmt(o.grandTotal, sym) })}</span>
        </div>
        <div className={`mt-auto grid gap-2 ${middle && pay ? "grid-cols-2" : ""}`}>
          {middle === "weigh" && <button type="button" disabled={busy} onClick={() => onWeigh?.(o)} className={`${btn} bg-brand text-white`}>{t("⚖ WEIGH")}</button>}
          {middle === "ready" && <button type="button" disabled={busy} onClick={() => onReady(o)} className={`${btn} bg-brand text-white`}>{t("✓ READY")}</button>}
          {pay && <button type="button" disabled={busy} onClick={() => onCollect(o)} className={`${btn} ${middle ? "border-2 border-accent bg-white !text-[18px] text-accent" : "bg-accent text-white"}`}>{t("PAY {amount}", { amount: fmt(due.toFixed(2), sym) })}</button>}
          {complete && <button type="button" disabled={busy} onClick={() => onDeliver(o)} className={`${btn} ${COMPLETE_BTN}`}>{t("✓ COMPLETED")}</button>}
        </div>
        {middle === "weigh" && o.noScreen && <p className="-mt-1 text-center text-[12px] text-ink-soft">{t("Kitchen has no screen — type the weight from the slip")}</p>}
      </div>
    );
  };

  const kept = !typed && parked.length > 0 && (
    <>
      <h3 className="mb-2 mt-4 text-[15px] font-bold uppercase tracking-wide text-ink-soft">{t("Kept for later")} · {parked.length}</h3>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <SimpleKept sym={sym} parked={parked} busy={busy} onResume={onResumeParked} onRemove={onRemoveParked} />
      </div>
    </>
  );

  const section = (title: string, list: Order[]) =>
    list.length > 0 && (
      <>
        <h3 className="mb-2 mt-4 text-[15px] font-bold uppercase tracking-wide text-ink-soft first:mt-0">{title} · {list.length}</h3>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{list.map(card)}</div>
      </>
    );

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      {/* token keypad */}
      {/* Phones: the digits wrap into two rows under the token box instead of scrolling off the edge. */}
      <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-2 max-sm:flex-wrap">
        <span className="hidden text-[15px] font-semibold text-ink-soft sm:inline">{t("Token")}</span>
        <div className={`flex h-12 min-w-[88px] items-center justify-center rounded-xl border-2 px-3 text-[24px] font-black tabular-nums ${typed ? "border-brand bg-brand-soft text-brand-2" : "border-line text-ink-soft"}`}>{typed || "#"}</div>
        <div className="flex flex-1 gap-1 max-sm:grid max-sm:w-full max-sm:grid-cols-6 max-sm:gap-1.5">
          {DIGITS.map((d) => (
            <button key={d} type="button" onClick={() => setTyped((t) => (t + d).slice(0, 4))} className="h-12 min-w-0 flex-1 rounded-xl border border-line bg-white text-[20px] font-bold tabular-nums active:bg-brand-soft">{d}</button>
          ))}
          <button type="button" onClick={() => setTyped("")} aria-label={t("Clear token")} className="h-12 min-w-[56px] rounded-xl border border-line bg-white text-[20px] font-bold active:bg-zebra max-sm:min-w-0">✕</button>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-4">
        {onDueBills && !typed && (
          <button type="button" onClick={onDueBills} className="mb-4 flex h-14 w-full items-center justify-between rounded-2xl bg-white px-4 text-left text-[17px] font-bold text-brand ring-1 ring-line active:bg-brand-soft">
            <span>{t("Bills still to pay")}</span><span className="text-[22px] text-ink-soft">›</span>
          </button>
        )}
        {orders.length === 0 && parked.length === 0 && (
          <div className="flex min-h-[60%] flex-col items-center justify-center gap-3 text-center text-ink-soft">
            <span className="text-[56px]">🧾</span>
            <p className="text-[18px]">{t("No orders waiting")}</p>
          </div>
        )}
        {typed && shown.length === 0 && <p className="py-10 text-center text-[18px] text-ink-soft">{t("No token starting with {n}", { n: typed })}</p>}
        {section(t("Ready, not paid"), inState("ready"))}
        {section(t("Ready, paid"), inState("ready_paid"))}
        {section(t("Preparing"), inState("preparing", "preparing_paid"))}
        {kept}
      </div>

      {cancelling && (
        <Sheet title={`${t("Token")} #${tokenOf(cancelling)}`} onClose={() => setCancelling(null)} width="w-[520px]" zIndex="z-[160]">
          <p className="mb-1 text-[17px] font-semibold">{cancelling.customer ?? t("Walk-in")} · {fmt(cancelling.grandTotal, sym)}</p>
          {cancelling.itemsSummary && <p className="mb-3 text-[14px] text-ink-soft">{tidy(cancelling.itemsSummary)}</p>}
          <p className="mb-2 text-[15px] font-semibold text-ink-soft">{t("Why is it cancelled?")}</p>
          <div className="mb-4 flex flex-wrap gap-2">
            {REASONS.map((r) => (
              <button key={r} type="button" onClick={() => setReason(r)} className={`h-12 rounded-full px-4 text-[16px] font-semibold active:scale-95 ${reason === r ? "bg-brand text-white" : "bg-white ring-1 ring-line"}`}>{t(r)}</button>
            ))}
          </div>
          {isBilled(cancelling.type, cancelling.status) && <p className="mb-3 rounded-xl bg-stop-soft p-3 text-[14px] text-stop">{t("This order is already billed: the bill is cancelled too, its money is voided (give it back) and the stock returns.")}</p>}
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={() => setCancelling(null)} className="h-16 rounded-2xl bg-accent text-[18px] font-black text-white active:scale-[.98]">{t("✓ Keep the order")}</button>
            <button type="button" disabled={!reason || busy} onClick={() => { onCancel(cancelling, reason!); setCancelling(null); }} className="h-16 rounded-2xl bg-stop text-[18px] font-black text-white active:scale-[.98] disabled:opacity-40">{t("✕ Cancel the order")}</button>
          </div>
        </Sheet>
      )}
    </section>
  );
}
