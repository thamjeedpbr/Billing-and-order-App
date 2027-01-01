"use client";
import { useState } from "react";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { Sheet } from "../Sheet";
import type { Parked } from "../types";
import { itemLines, when } from "./SimpleOrders";

/**
 * Bills kept for later on the Simple POS: tap one to bring it back to the cart, 🗑 to remove it for good (asked first).
 * The same cards in the Kept for later window and under ORDERS.
 */
export function SimpleKept({ sym, parked, busy, onResume, onRemove }: { sym: string; parked: Parked; busy: boolean; onResume: (id: number) => void; onRemove: (id: number) => void }) {
  const t = useT();
  const [removing, setRemoving] = useState<Parked[number] | null>(null);
  const items = (p: Parked[number], max: number) => itemLines(p.itemsSummary ?? "", max).map((line, i) => <span key={i} className={`block ${line.startsWith("+") ? "text-ink-soft" : ""}`}>{line.startsWith("+") ? t("{n} more", { n: line.slice(1) }) : `• ${line}`}</span>);
  return (
    <>
      {parked.map((p) => (
        <div key={p.id} className="flex min-h-[72px] items-stretch overflow-hidden rounded-2xl border-2 border-line bg-white">
          <button type="button" onClick={() => onResume(p.id)} className="flex min-w-0 flex-1 items-start justify-between gap-3 px-4 py-3 text-left active:bg-brand-soft">
            <span className="min-w-0">
              <span className="block text-[17px] font-semibold">{p.customer ?? t("Walk-in")}</span>
              {p.itemsSummary && <span className="block text-[14px] leading-snug text-ink">{items(p, 3)}</span>}
              <span className="block text-[13px] font-semibold text-ink-soft">🕒 {when(p.createdAt, t)}</span>
            </span>
            <span className="shrink-0 text-[19px] font-bold tabular-nums">{fmt(p.grandTotal, sym)}</span>
          </button>
          <button type="button" disabled={busy} onClick={() => setRemoving(p)} aria-label={t("Remove the kept bill of {name}", { name: p.customer ?? t("Walk-in") })} className="flex w-[84px] shrink-0 flex-col items-center justify-center gap-0.5 border-l-2 border-line text-stop active:bg-stop-soft disabled:opacity-40">
            <span className="text-[24px] leading-none">🗑</span>
            <span className="text-[13px] font-bold">{t("Remove")}</span>
          </button>
        </div>
      ))}
      {removing && (
        <Sheet title={t("Remove this kept bill?")} onClose={() => setRemoving(null)} width="w-[460px]" zIndex="z-[170]">
          <p className="text-[17px] font-semibold">{removing.customer ?? t("Walk-in")} · <span className="tabular-nums">{fmt(removing.grandTotal, sym)}</span></p>
          {removing.itemsSummary && <p className="mt-1 text-[15px] leading-snug text-ink">{items(removing, 6)}</p>}
          <p className="mb-4 mt-3 text-[15px] text-ink-soft">{t("It can't be brought back.")}</p>
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={() => setRemoving(null)} className="h-16 rounded-2xl bg-accent text-[18px] font-black text-white active:scale-[.98]">{t("✓ Keep it")}</button>
            <button type="button" disabled={busy} onClick={() => { onRemove(removing.id); setRemoving(null); }} className="h-16 rounded-2xl bg-stop text-[18px] font-black text-white active:scale-[.98] disabled:opacity-40">{t("✕ Remove")}</button>
          </div>
        </Sheet>
      )}
    </>
  );
}
