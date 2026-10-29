"use client";
import { useState } from "react";
import { fmt } from "@/components/documents/money";
import { isBilled } from "@/lib/orders";
import { useNow } from "@/components/ui/useNow";
import { useT } from "@/lib/i18n";
import { Sheet } from "../Sheet";
import type { Parked, Pending } from "../types";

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
export const when = (d: string | Date, t: T) => { const x = new Date(d); const time = x.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }); return x.toDateString() === new Date().toDateString() ? t("today {time}", { time }) : `${x.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short" })}, ${time}`; };
/** Item lines of a card: "A (1), B (2)" → ["A (1)", "B (2)"], at most `max` with a "+n more" tail. */
export const itemLines = (summary: string, max = 4) => { const all = tidy(summary).split(", ").filter(Boolean); return all.length > max ? [...all.slice(0, max - 1), `+${all.length - (max - 1)}`] : all; };
const ago = (m: number | null, t: T) => (m == null ? "" : m < 1 ? t("just now") : m < 60 ? t("{n} min", { n: m }) : t("{h} h {m} min", { h: Math.floor(m / 60), m: m % 60 }));

/**
 * Simple POS ORDERS screen (docs/22 §4.4): ready tokens first as big yellow cards with one green COLLECT button,
 * then tokens still at the station, then billed ones waiting to be handed over, then bills kept for later.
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
}: {
  sym: string;
  orders: Pending;
  parked: Parked;
  busy: boolean;
  /** Collect what is due (opens the pay sheet) or bill a prepaid order. */
  onCollect: (o: Order) => void;
  /** Hand over an order that is already billed. */
  onDeliver: (o: Order) => void;
  /** Cancel with the reason chosen on the sheet (already confirmed there). */
  onCancel: (o: Order, reason: string) => void;
  onResumeParked: (id: number) => void;
}) {
  const now = useNow();
  const t = useT();
  const [typed, setTyped] = useState("");
  const [cancelling, setCancelling] = useState<Order | null>(null);
  const [reason, setReason] = useState<string | null>(null);

  const tokenOf = (o: Order) => String(o.tokenNo ?? o.id);
  const shown = typed ? orders.filter((o) => tokenOf(o).startsWith(typed) || tokenOf(o) === typed) : orders;
  const ready = shown.filter((o) => isReadyOrder(o) && !isBilled(o.type, o.status));
  const toHandOver = shown.filter((o) => isBilled(o.type, o.status));
  const waiting = shown.filter((o) => !isReadyOrder(o) && !isBilled(o.type, o.status));
  const exact = typed ? orders.find((o) => tokenOf(o) === typed) ?? null : null;

  const card = (o: Order, kind: "ready" | "waiting" | "handover") => {
    const due = Math.max(Number(o.grandTotal) - Number(o.paidTotal), 0);
    const age = ago(mins(o.createdAt, now), t);
    const late = o.promisedAt && new Date(o.promisedAt).getTime() < now - 60000;
    const tone = kind === "ready" ? "border-amber-300 bg-amber-50" : kind === "handover" ? "border-sky-300 bg-sky-50" : "border-line bg-white";
    return (
      <div key={o.id} className={`flex flex-col gap-2 rounded-2xl border-2 p-4 ${tone} ${exact?.id === o.id ? "ring-4 ring-brand/40" : ""}`}>
        <div className="flex items-start justify-between gap-2">
          <span className="text-[48px] font-black leading-none tabular-nums">#{o.tokenNo ?? o.id}</span>
          <div className="flex flex-col items-end gap-1">
            <span className={`rounded-full px-3 py-1 text-[14px] font-bold ${kind === "ready" ? "bg-amber-400 text-amber-950" : kind === "handover" ? "bg-sky-500 text-white" : o.kitchenStatus === "preparing" ? "bg-zinc-800 text-white" : "bg-zinc-200 text-zinc-800"}`}>
              {kind === "ready" ? t("READY") : kind === "handover" ? t("PAID · HAND OVER") : o.kitchenStatus === "preparing" ? t("At the station") : t("Waiting")}
            </span>
            <button type="button" onClick={() => { setCancelling(o); setReason(null); }} aria-label={t("More for token {n}", { n: tokenOf(o) })} className="flex h-10 w-10 items-center justify-center rounded-full text-[22px] text-ink-soft active:bg-black/10">⋯</button>
          </div>
        </div>
        <div className="text-[17px] font-semibold">{o.customer ?? t("Walk-in")}{o.orderType === "delivery" ? ` · ${t("🛵 Delivery")}` : o.orderType === "dine_in" ? ` · ${t("🍽 Dine-in")}` : ""}</div>
        {o.itemsSummary && (
          <ul className="text-[15px] leading-snug text-ink">
            {itemLines(o.itemsSummary).map((line, i) => <li key={i} className={line.startsWith("+") ? "text-ink-soft" : ""}>{line.startsWith("+") ? t("{n} more", { n: line.slice(1) }) : `• ${line}`}</li>)}
          </ul>
        )}
        <div className="text-[14px] font-semibold text-ink-soft">🕒 {when(o.createdAt, t)}</div>
        <div className="flex items-center justify-between text-[14px] text-ink-soft">
          <span>{age ? t("{age} ago", { age }) : ""}{late && kind === "waiting" ? <b className="ml-2 text-red-700">{t("late")}</b> : ""}</span>
          <span>{Number(o.paidTotal) > 0 ? t("Paid {paid} of {total}", { paid: fmt(o.paidTotal, sym), total: fmt(o.grandTotal, sym) }) : t("Total {amount}", { amount: fmt(o.grandTotal, sym) })}</span>
        </div>
        {kind === "handover" ? (
          <button type="button" disabled={busy} onClick={() => onDeliver(o)} className="h-16 rounded-xl bg-sky-600 text-[20px] font-black text-white active:scale-[.98] disabled:opacity-40">{t("✓ HANDED OVER")}</button>
        ) : (
          <button type="button" disabled={busy} onClick={() => onCollect(o)} className={`h-16 rounded-xl text-[20px] font-black text-white active:scale-[.98] disabled:opacity-40 ${kind === "ready" ? "bg-accent" : "bg-zinc-500"}`}>
            {due > 0.005 ? t("💵 COLLECT {amount}", { amount: fmt(due.toFixed(2), sym) }) : t("🧾 BILL & PRINT")}
          </button>
        )}
        {kind === "waiting" && <p className="-mt-1 text-center text-[12px] text-ink-soft">{t("Still at the station — collecting now bills the current weight")}</p>}
      </div>
    );
  };

  const kept = !typed && parked.length > 0 && (
    <>
      <h3 className="mb-2 mt-4 text-[15px] font-bold uppercase tracking-wide text-ink-soft">{t("Kept for later")} · {parked.length}</h3>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {parked.map((p) => (
          <button key={p.id} type="button" onClick={() => onResumeParked(p.id)} className="flex min-h-[72px] items-start justify-between gap-3 rounded-2xl border-2 border-amber-200 bg-white px-4 py-3 text-left active:bg-amber-50">
            <span className="min-w-0">
              <span className="block text-[17px] font-semibold">{p.customer ?? t("Walk-in")}</span>
              {p.itemsSummary && <span className="block text-[14px] leading-snug text-ink">{itemLines(p.itemsSummary, 3).map((line, i) => <span key={i} className={`block ${line.startsWith("+") ? "text-ink-soft" : ""}`}>{line.startsWith("+") ? t("{n} more", { n: line.slice(1) }) : `• ${line}`}</span>)}</span>}
              <span className="block text-[13px] font-semibold text-ink-soft">🕒 {when(p.createdAt, t)}</span>
            </span>
            <span className="shrink-0 text-[19px] font-bold tabular-nums">{fmt(p.grandTotal, sym)}</span>
          </button>
        ))}
      </div>
    </>
  );

  const section = (title: string, list: Order[], kind: "ready" | "waiting" | "handover") =>
    list.length > 0 && (
      <>
        <h3 className="mb-2 mt-4 text-[15px] font-bold uppercase tracking-wide text-ink-soft first:mt-0">{title} · {list.length}</h3>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{list.map((o) => card(o, kind))}</div>
      </>
    );

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      {/* token keypad */}
      <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-2">
        <span className="hidden text-[15px] font-semibold text-ink-soft sm:inline">{t("Token")}</span>
        <div className={`flex h-12 min-w-[88px] items-center justify-center rounded-xl border-2 px-3 text-[24px] font-black tabular-nums ${typed ? "border-brand bg-brand-soft text-brand-2" : "border-line text-ink-soft"}`}>{typed || "#"}</div>
        <div className="flex flex-1 gap-1 overflow-x-auto">
          {DIGITS.map((d) => (
            <button key={d} type="button" onClick={() => setTyped((t) => (t + d).slice(0, 4))} className="h-12 min-w-[44px] flex-1 rounded-xl border border-line bg-white text-[20px] font-bold tabular-nums active:bg-brand-soft">{d}</button>
          ))}
          <button type="button" onClick={() => setTyped("")} aria-label={t("Clear token")} className="h-12 min-w-[56px] rounded-xl border border-line bg-white text-[20px] font-bold active:bg-zebra">✕</button>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-4">
        {orders.length === 0 && parked.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-ink-soft">
            <span className="text-[56px]">🧾</span>
            <p className="text-[18px]">{t("No orders waiting")}</p>
          </div>
        )}
        {typed && shown.length === 0 && <p className="py-10 text-center text-[18px] text-ink-soft">{t("No token starting with {n}", { n: typed })}</p>}
        {section(t("Ready — collect"), ready, "ready")}
        {ready.length === 0 && kept}
        {section(t("Paid — hand over"), toHandOver, "handover")}
        {section(t("At the station"), waiting, "waiting")}
        {ready.length > 0 && kept}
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
          {isBilled(cancelling.type, cancelling.status) && <p className="mb-3 rounded-xl bg-amber-50 p-3 text-[14px] text-amber-900">{t("This order is already billed: the bill is cancelled too, its money is voided (give it back) and the stock returns.")}</p>}
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={() => setCancelling(null)} className="h-16 rounded-2xl bg-accent text-[18px] font-black text-white active:scale-[.98]">{t("✓ Keep the order")}</button>
            <button type="button" disabled={!reason || busy} onClick={() => { onCancel(cancelling, reason!); setCancelling(null); }} className="h-16 rounded-2xl bg-red-600 text-[18px] font-black text-white active:scale-[.98] disabled:opacity-40">{t("✕ Cancel the order")}</button>
          </div>
        </Sheet>
      )}
    </section>
  );
}
