"use client";
import type Decimal from "decimal.js";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { lineMath } from "../types";
import type { Customer, Line } from "../types";

export type Ghost = { line: Line; index: number };

/** SELL screen, right side of the Simple POS: the cart with big rows, the total and one primary button (docs/22 §4.2). */
export function SimpleCart({
  lines,
  ghost,
  sym,
  customer,
  total,
  isKitchenCart,
  isFuture,
  laterLabel,
  busy,
  canPark,
  onLineTap,
  onRemove,
  onUndo,
  onCustomer,
  onPay,
  onSend,
  onPark,
  onStartAgain,
  keptCount = 0,
  onKept,
}: {
  lines: Line[];
  /** A line just removed, shown greyed with Undo for a few seconds. */
  ghost: Ghost | null;
  sym: string;
  customer: Customer | null;
  total: Decimal;
  isKitchenCart: boolean;
  isFuture: boolean;
  laterLabel: string;
  busy: boolean;
  canPark: boolean;
  onLineTap: (l: Line) => void;
  onRemove: (l: Line) => void;
  onUndo: () => void;
  onCustomer: () => void;
  onPay: () => void;
  onSend: () => void;
  onPark: () => void;
  onStartAgain: () => void;
  /** Bills kept for later on this counter; the chip opens them. */
  keptCount?: number;
  onKept?: () => void;
}) {
  const t = useT();
  const empty = lines.length === 0 && !ghost;
  // the ghost keeps its place in the list so the eye finds it where the row was
  const rows: Array<{ kind: "line"; line: Line } | { kind: "ghost"; line: Line }> = lines.map((l) => ({ kind: "line" as const, line: l }));
  if (ghost) rows.splice(Math.min(ghost.index, rows.length), 0, { kind: "ghost", line: ghost.line });

  return (
    <aside className="flex w-full min-w-0 flex-col bg-white md:w-[clamp(320px,38%,460px)] md:shrink-0 md:border-l md:border-line">
      {keptCount > 0 && onKept && (
        <button type="button" onClick={onKept} className="flex h-12 shrink-0 items-center justify-center gap-2 border-b border-amber-200 bg-amber-50 text-[16px] font-bold text-amber-900 active:bg-amber-100">
          ⏸ {t("Kept for later")} · {keptCount} <span className="text-[14px] font-semibold text-amber-700">— {t("tap to bring one back")}</span>
        </button>
      )}
      <button type="button" onClick={onCustomer} className="flex h-16 items-center gap-3 border-b border-line px-4 text-left active:bg-zebra">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[18px] font-bold text-brand-2">{(customer?.name ?? "W")[0]}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[17px] font-semibold">{customer?.name ?? t("Walk-in customer")}</span>
          <span className="block truncate text-[13px] text-ink-soft">
            {customer ? `${customer.mobile}${Number(customer.due) > 0.005 ? ` · ${t("owes {amount}", { amount: fmt(customer.due, sym) })}` : ""}` : t("Tap to pick a customer")}
          </span>
        </span>
        <span className="text-[22px] text-ink-soft">›</span>
      </button>

      <div className="min-h-0 flex-1 overflow-auto">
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
                  <button type="button" onClick={() => onLineTap(r.line)} className="flex min-h-[72px] min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left active:bg-brand-soft">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[17px] font-semibold leading-tight">{r.line.name}</span>
                      <span className="mt-0.5 block text-[14px] text-ink-soft">
                        <b className="text-[16px] text-ink tabular-nums">{r.line.quantity} {r.line.unit}</b> × {fmt(r.line.unitPrice, sym)}
                        {r.line.requiresProcessing ? " · ✂ cut" : ""}
                      </span>
                    </span>
                    <span className="text-[19px] font-bold tabular-nums">{fmt(lineMath(r.line).total, sym)}</span>
                  </button>
                  <button type="button" onClick={() => onRemove(r.line)} aria-label={t("Remove {name}", { name: r.line.name })} className="flex w-14 shrink-0 items-center justify-center text-[22px] text-ink-soft active:bg-red-50 active:text-red-700">✕</button>
                </li>
              )
            )}
          </ul>
        )}
      </div>

      <div className="border-t border-line bg-zebra p-3">
        <div className="mb-3 flex items-end justify-between px-1">
          <span className="text-[15px] font-semibold uppercase tracking-wide text-ink-soft">{isFuture ? t("Order for {when}", { when: laterLabel }) : isKitchenCart ? t("Estimate") : t("Total")}</span>
          <span className="text-[38px] font-black leading-none tabular-nums">{fmt(total, sym)}</span>
        </div>
        {isKitchenCart ? (
          <>
            <button type="button" disabled={!lines.length || busy} onClick={onSend} className="h-[72px] w-full rounded-2xl bg-brand text-[22px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40">
              {busy ? t("Sending…") : isFuture ? t("📅 BOOK ORDER") : t("✂ SEND TO CUTTING")}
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
          <button type="button" disabled={!lines.length || busy} onClick={onStartAgain} className="h-14 rounded-xl bg-white text-[16px] font-semibold text-red-700 ring-1 ring-red-200 active:scale-[.98] disabled:opacity-40">{t("✕ Start again")}</button>
        </div>
      </div>
    </aside>
  );
}
