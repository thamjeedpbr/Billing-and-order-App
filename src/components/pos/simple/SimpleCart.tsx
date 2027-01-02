"use client";
import { useEffect, useRef } from "react";
import type Decimal from "decimal.js";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { lineMath } from "../types";
import type { BillDiscount, Customer, Line } from "../types";
import type { EditingOrder } from "../useCart";
import type { PriceOption } from "../price-options";
import { SimpleDiscountRow } from "./SimpleDiscount";
import { PhoneText } from "@/components/phone/PhoneText";

export type Ghost = { line: Line; index: number };

/** SELL screen, right side of the Simple POS: the cart with big rows, the total and one primary button (docs/22 §4.2). */
export function SimpleCart({
  lines,
  ghost,
  sym,
  customer,
  priceChoice = null,
  agentChoice = null,
  total,
  discount,
  onDiscount,
  isKitchenCart,
  isFuture,
  laterLabel,
  busy,
  canPark,
  onLineTap,
  onStep,
  onRemove,
  onUndo,
  onCustomer,
  onPay,
  onSend,
  onPark,
  onStartAgain,
  onDetails,
  keptCount = 0,
  onKept,
  registerClosed = false,
  onOpenRegister,
  order = null,
  changing = null,
  onSave,
}: {
  /** An open order is being changed: SAVE takes the place of ORDER / PAY / Keep. */
  changing?: EditingOrder | null;
  onSave?: () => void;
  /** Settings › POS settings: "beside" = ORDER next to PAY, "only" = ORDER in place of it; null = bills as before */
  order?: "beside" | "only" | null;
  lines: Line[];
  /** A line just removed, shown greyed with Undo for a few seconds. */
  ghost: Ghost | null;
  sym: string;
  customer: Customer | null;
  /** the customer has their own price group: their price or the normal one for this bill; null = nothing to choose */
  priceChoice?: { options: PriceOption[]; value: number | null; onChange: (id: number | null) => void } | null;
  /** Settings › Sales agents: who earns on this bill; stays picked for the next one. null = agents are off */
  agentChoice?: { agents: Array<{ id: number; name: string }>; value: number | null; onChange: (id: number | null) => void } | null;
  total: Decimal;
  /** the bill discount already taken off `total` */
  discount: BillDiscount;
  onDiscount: () => void;
  isKitchenCart: boolean;
  isFuture: boolean;
  laterLabel: string;
  busy: boolean;
  canPark: boolean;
  onLineTap: (l: Line) => void;
  /** − / + on a line (phones); below the smallest amount it removes the line. */
  onStep?: (l: Line, dir: 1 | -1) => void;
  onRemove: (l: Line) => void;
  onUndo: () => void;
  onCustomer: () => void;
  onPay: () => void;
  onSend: () => void;
  onPark: () => void;
  onStartAgain: () => void;
  /** Scan to add: a product just made from its barcode offers "+ Add details" (its price, tax…) — null = not one */
  onDetails?: (l: Line) => (() => void) | null;
  /** Bills kept for later on this counter; the chip opens them. */
  keptCount?: number;
  onKept?: () => void;
  /** Bills need an open cash register and there is none: PAY becomes "Open the cash register". */
  registerClosed?: boolean;
  onOpenRegister?: () => void;
}) {
  const t = useT();
  const closed = registerClosed && !!onOpenRegister;
  const sends = isKitchenCart || !!order, pays = order !== "only" && !(isKitchenCart && isFuture);
  const sendWord = busy ? t("Sending…") : isFuture ? t("BOOK") : order ? t("ORDER") : t("SEND");
  const empty = lines.length === 0 && !ghost;
  // the ghost keeps its place in the list so the eye finds it where the row was
  const rows: Array<{ kind: "line"; line: Line } | { kind: "ghost"; line: Line }> = lines.map((l) => ({ kind: "line" as const, line: l }));
  if (ghost) rows.splice(Math.min(ghost.index, rows.length), 0, { kind: "ghost", line: ghost.line });
  // newest item at the top; only the look: the bill keeps the order the items were added in
  rows.reverse();
  // a new item is at the top: bring it into view when the list was scrolled down
  const list = useRef<HTMLDivElement>(null);
  const newest = lines.at(-1)?.key, count = lines.length, before = useRef(count);
  useEffect(() => {
    if (count > before.current) list.current?.scrollTo({ top: 0 });
    before.current = count;
  }, [newest, count]);

  return (
    <aside className="flex w-full min-w-0 flex-col bg-white max-md:min-h-0 max-md:flex-1 md:w-[clamp(320px,38%,460px)] md:shrink-0 md:border-l md:border-line">
      {changing && (
        <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 bg-brand px-4 py-2 text-white">
          <b className="text-[17px]">{t("Changing token #{n}", { n: changing.token })}</b>
          {Number(changing.paid) > 0 && <span className="text-[14px]">{t("Paid {amount}", { amount: fmt(changing.paid, sym) })}</span>}
        </div>
      )}
      {keptCount > 0 && onKept && !changing && (
        <button type="button" onClick={onKept} className="flex h-12 shrink-0 items-center justify-center gap-2 border-b border-[#c9d9f8] bg-brand-soft text-[16px] font-bold text-accent-2 active:bg-[#d9e5fb]">
          ⏸ {t("Kept for later")} · {keptCount} <span className="text-[14px] font-semibold text-accent">— {t("tap to bring one back")}</span>
        </button>
      )}
      <button type="button" onClick={onCustomer} className="flex h-16 items-center gap-3 border-b border-line px-4 text-left active:bg-zebra">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[18px] font-bold text-brand">{(customer?.name ?? "W")[0]}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[17px] font-semibold">{customer?.name ?? t("Walk-in customer")}</span>
          <span className="block truncate text-[13px] text-ink-soft">
            {customer ? <><PhoneText value={customer.mobile} />{Number(customer.due) > 0.005 ? ` · ${t("owes {amount}", { amount: fmt(customer.due, sym) })}` : ""}</> : t("Tap to pick a customer")}
          </span>
        </span>
        <span className="text-[22px] text-ink-soft">›</span>
      </button>
      {priceChoice && priceChoice.options.length > 1 && (
        <div role="group" aria-label={t("Price")} className="flex shrink-0 gap-2 overflow-x-auto border-b border-line px-4 py-2">
          {priceChoice.options.map((o) => {
            const on = priceChoice.value === o.id;
            return (
              <button key={o.id ?? "normal"} type="button" aria-pressed={on} onClick={() => priceChoice.onChange(o.id)}
                className={`h-11 min-w-fit flex-1 whitespace-nowrap rounded-lg border px-3 text-[15px] font-bold active:scale-[.98] ${on ? "border-brand bg-brand text-white" : "border-line bg-white text-ink"}`}>
                {o.name ?? t("Normal price")}{o.own && <span aria-label={t("Special price")} title={t("Special price")}> ★</span>}
              </button>
            );
          })}
        </div>
      )}

      {agentChoice && !changing && (
        <label className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2 text-[15px]">
          <span className="text-ink-soft">{t("Sales agent")}</span>
          <select value={agentChoice.value ?? ""} onChange={(e) => agentChoice.onChange(Number(e.target.value) || null)} className={`h-11 min-w-0 flex-1 rounded-lg border px-3 text-[15px] font-bold ${agentChoice.value ? "border-brand bg-brand-soft text-brand" : "border-line bg-white text-ink"}`}>
            <option value="">{t("No agent")}</option>
            {agentChoice.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
      )}
      <div ref={list} className="min-h-0 flex-1 overflow-auto">
        {empty ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-ink-soft">
            <span className="text-[56px]">🛒</span>
            <p className="text-[18px]">{t("Tap a product to start")}</p>
          </div>
        ) : (
          <ul className="divide-y divide-line-soft">
            {rows.map((r) =>
              r.kind === "ghost" ? (
                <li key={`ghost-${r.line.key}`} className="flex items-center gap-3 bg-zebra px-4 py-3 text-ink-soft">
                  <span className="min-w-0 flex-1 truncate text-[16px] line-through">{r.line.name}</span>
                  <span className="text-[14px]">{t("Removed")}</span>
                  <button type="button" onClick={onUndo} className="h-11 rounded-full bg-brand px-5 text-[16px] font-bold text-white active:scale-95">{t("Undo")}</button>
                </li>
              ) : (
                <li key={r.line.key} className="flex items-stretch">
                  <button type="button" onClick={() => onLineTap(r.line)} className="flex min-h-[72px] min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left active:bg-brand-soft max-md:min-h-[64px] max-md:pr-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[17px] font-semibold leading-tight max-md:text-[15px]">{r.line.name}</span>
                      <span className="mt-0.5 block text-[14px] text-ink-soft max-md:text-[13px]">
                        <b className="text-[16px] text-ink tabular-nums max-md:hidden">{r.line.quantity} {r.line.unit} × </b>{fmt(r.line.unitPrice, sym)}<span className="md:hidden">/{r.line.unit}</span>
                        {r.line.requiresProcessing ? ` · ${t("kitchen")}` : ""}
                        {r.line.discountValue > 0 && (
                          <span className="block font-semibold text-brand">{t("Discount")} {r.line.discountType === "percentage" ? `${r.line.discountValue}%` : `${fmt(r.line.discountValue, sym)}/${r.line.unit}`} · <span className="tabular-nums">− {fmt(lineMath({ ...r.line, discountValue: 0 }).total.minus(lineMath(r.line).total).toFixed(2), sym)}</span></span>
                        )}
                        {r.line.serial ? <span className="block font-mono text-[12.5px]">IMEI {r.line.serial}</span> : null}
                      </span>
                    </span>
                    <span className="text-[19px] font-bold tabular-nums max-md:hidden">{fmt(lineMath(r.line).total, sym)}</span>
                  </button>
                  {/* phones: − qty + and the amount; tap the name for the keypad */}
                  {onStep && (
                    <span className="flex shrink-0 items-center gap-2 pr-3 md:hidden">
                      <span className="flex h-11 items-center rounded-xl ring-1 ring-line">
                        <button type="button" onClick={() => onStep(r.line, -1)} aria-label={t("Less")} className="grid h-11 w-10 place-items-center text-[22px] font-bold text-brand active:bg-brand-soft">−</button>
                        <button type="button" onClick={() => onLineTap(r.line)} className="min-w-[44px] text-center text-[14px] font-bold tabular-nums">{r.line.quantity}{/^(kg|kgs|g|gm|gms|l|ltr)$/i.test(r.line.unit.trim()) ? ` ${r.line.unit}` : ""}</button>
                        <button type="button" onClick={() => onStep(r.line, 1)} aria-label={t("More")} className="grid h-11 w-10 place-items-center text-[22px] font-bold text-brand active:bg-brand-soft">+</button>
                      </span>
                      <span className="w-[68px] text-right text-[16px] font-bold tabular-nums">{fmt(lineMath(r.line).total, sym)}</span>
                    </span>
                  )}
                  {(() => { const open = onDetails?.(r.line); return open && <button type="button" onClick={open} className="my-3 shrink-0 self-center rounded-lg border border-brand/40 px-2.5 py-2 text-[14px] font-semibold text-brand active:bg-brand-soft">{t("+ Add details")}</button>; })()}
                  <button type="button" onClick={() => onRemove(r.line)} aria-label={t("Remove {name}", { name: r.line.name })} className={`flex w-14 shrink-0 items-center justify-center text-[22px] text-ink-soft active:bg-stop-soft active:text-stop ${onStep ? "max-md:hidden" : ""}`}>✕</button>
                </li>
              )
            )}
          </ul>
        )}
      </div>

      <div className="border-t border-line bg-zebra p-3 max-md:pb-[max(.75rem,env(safe-area-inset-bottom))]">
        {lines.length > 0 && <SimpleDiscountRow slim discount={discount} sym={sym} onOpen={() => { if (!busy) onDiscount(); }} />}
        <div className="mb-3 flex items-end justify-between px-1 max-md:mb-2">
          <span className="text-[15px] font-semibold uppercase tracking-wide text-ink-soft">{isFuture ? t("Order for {when}", { when: laterLabel }) : isKitchenCart ? t("Estimate") : t("Total")}</span>
          <span className="text-[38px] font-black leading-none tabular-nums max-md:text-[30px]">{fmt(total, sym)}</span>
        </div>
        {changing && (
          <div className="grid gap-2">
            {closed ? <button type="button" onClick={onOpenRegister} className="h-[64px] rounded-2xl bg-white text-[19px] font-black text-stop ring-2 ring-stop active:scale-[.98]">{t("Open the cash register")}</button>
              : <button type="button" disabled={!lines.length || busy} onClick={onSave} className="h-[72px] rounded-2xl bg-brand px-2 text-[22px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40 max-md:h-14 max-md:text-[18px]">{busy ? t("Saving…") : t("✓ SAVE ORDER")}</button>}
            <button type="button" disabled={busy} onClick={onStartAgain} className="h-14 rounded-xl bg-white text-[16px] font-semibold text-stop ring-1 ring-line active:scale-[.98] disabled:opacity-40 max-md:h-12">{t("✕ Leave as it was")}</button>
          </div>
        )}
        {!changing && <>
        {/* phones: one row — Keep · Send · Pay (Start again is "Clear" at the top) */}
        <div className="flex gap-2 md:hidden">
          {canPark && <button type="button" disabled={!lines.length || busy} onClick={onPark} className="h-14 shrink-0 rounded-xl bg-white px-3 text-[15px] font-semibold text-ink ring-1 ring-line active:scale-[.98] disabled:opacity-40">{t("⏸ Keep")}</button>}
          {sends && !closed && (
            <button type="button" disabled={!lines.length || busy} onClick={onSend} className="h-14 flex-1 rounded-xl bg-brand text-[17px] font-black text-white active:scale-[.98] disabled:opacity-40">
              {sendWord}
            </button>
          )}
          {(pays || closed) && (closed ? (
            <button type="button" onClick={onOpenRegister} className="h-14 flex-1 rounded-xl bg-white px-2 text-[15px] font-bold leading-tight text-stop ring-2 ring-stop active:scale-[.98]">{t("Open the cash register")}</button>
          ) : (
            <button type="button" disabled={!lines.length || busy} onClick={onPay} className={`h-14 flex-1 rounded-xl text-[17px] font-black active:scale-[.98] disabled:opacity-40 ${sends ? "bg-white text-accent-2 ring-1 ring-accent" : "bg-accent text-white shadow"}`}>
              {busy && !sends ? t("Saving…") : sends ? t("PAY") : t("💵 PAY {amount}", { amount: fmt(total, sym) })}
            </button>
          ))}
        </div>
        <div className="max-md:hidden">
        {closed ? (
          <button type="button" onClick={onOpenRegister} className="flex h-[72px] w-full flex-col items-center justify-center rounded-2xl bg-white text-stop shadow-lg ring-2 ring-stop active:scale-[.98]">
            <span className="text-[21px] font-black leading-tight">{t("Open the cash register")}</span>
            <span className="text-[14px] font-semibold">{t("Needed before you can sell")}</span>
          </button>
        ) : order ? (
          <div className={`grid gap-2 ${pays ? "grid-cols-2" : ""}`}>
            <button type="button" disabled={!lines.length || busy} onClick={onSend} className="h-[72px] rounded-2xl bg-brand px-2 text-[22px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">{sendWord}</button>
            {pays && (
              <button type="button" disabled={!lines.length || busy} onClick={onPay} className="h-[72px] rounded-2xl bg-accent px-2 text-[22px] font-black leading-tight text-white shadow-lg active:scale-[.98] disabled:opacity-40">{t("PAY {amount}", { amount: fmt(total, sym) })}</button>
            )}
          </div>
        ) : isKitchenCart ? (
          <>
            <button type="button" disabled={!lines.length || busy} onClick={onSend} className="h-[72px] w-full rounded-2xl bg-brand text-[22px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">
              {busy ? t("Sending…") : isFuture ? t("📅 BOOK ORDER") : t("SEND TO KITCHEN")}
            </button>
            {!isFuture && (
              <button type="button" disabled={!lines.length || busy} onClick={onPay} className="mt-2 h-12 w-full rounded-xl bg-white text-[16px] font-semibold text-ink ring-1 ring-line active:scale-[.98] disabled:opacity-40">{t("Take money now")}</button>
            )}
          </>
        ) : (
          <button type="button" disabled={!lines.length || busy} onClick={onPay} className="h-[72px] w-full rounded-2xl bg-accent text-[24px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">
            {busy ? t("Saving…") : t("💵 PAY {amount}", { amount: fmt(total, sym) })}
          </button>
        )}
        <div className="mt-2 grid grid-cols-2 gap-2">
          {canPark ? (
            <button type="button" disabled={!lines.length || busy} onClick={onPark} className="h-14 rounded-xl bg-white text-[16px] font-semibold text-ink ring-1 ring-line active:scale-[.98] disabled:opacity-40">{t("⏸ Keep for later")}</button>
          ) : <span />}
          <button type="button" disabled={!lines.length || busy} onClick={onStartAgain} className="h-14 rounded-xl bg-white text-[16px] font-semibold text-stop ring-1 ring-line active:scale-[.98] disabled:opacity-40">{t("✕ Start again")}</button>
        </div>
        </div>
        </>}
      </div>
    </aside>
  );
}
