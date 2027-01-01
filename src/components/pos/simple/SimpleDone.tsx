"use client";
import { useEffect, useState } from "react";
import { fmt } from "@/components/documents/money";
import { useConfirm } from "@/components/ui/useConfirm";
import { useT } from "@/lib/i18n";
import { speak } from "@/lib/pos-sounds";
import { printAgain, useCounterPrinter, useReceiptPrint } from "../receipt-print";
import type { Done } from "../types";

/** Seconds before the screen closes by itself; longer when change has to be counted out. */
const AUTO_CLOSE_S = 8;
const AUTO_CLOSE_CHANGE_S = 15;

/**
 * Simple POS "done" screen (docs/22 §4.3): full-screen green tick, the change to give back and the token in very
 * large type, so the helper can read it to the customer from a step away. Closes by itself unless the order still
 * needs a hand-over, and on any tap.
 */
export function SimpleDone({ done, sym, onNew, onCompleteOrder, onDeliver }: { done: Done; sym: string; onNew: () => void; onCompleteOrder?: (orderId: number) => Promise<void>; onDeliver?: (orderId: number, force: boolean) => Promise<void> }) {
  const { ask, confirmDialog } = useConfirm();
  const t = useT();
  const printer = useCounterPrinter();
  const printed = useReceiptPrint() && !done.noPrint; // the receipt already printed by itself: this button prints another
  const [working, setWorking] = useState(false);
  const needsHandOver = !done.practice && !done.delivered && ((done.deliverOrderId != null && !!onDeliver) || (!!done.isOrder && !done.quick && !!onCompleteOrder));
  const [left, setLeft] = useState(Number(done.change) > 0.005 ? AUTO_CLOSE_CHANGE_S : AUTO_CLOSE_S);
  useEffect(() => {
    if (needsHandOver) return;
    const t = setInterval(() => setLeft((n) => n - 1), 1000);
    return () => clearInterval(t);
  }, [needsHandOver]);
  useEffect(() => { if (left <= 0) onNew(); }, [left, onNew]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (document.querySelector("[data-modal-top]")) return; if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (!working) onNew(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onNew, working]);
  const change = Number(done.change) > 0.005;
  // a bill left on the customer's account is not "Paid": say how much is still to come
  const due = Number(done.due ?? 0) > 0.005 ? Number(done.due) : 0;
  const headline = done.isOrder ? (done.quick ? t("Order taken") : t("Sent to the kitchen")) : done.delivered ? t("Done — handed over") : due ? (due >= Number(done.total) - 0.005 ? t("On credit") : t("Part paid")) : t("Paid");
  // say the change (or the total) once, in the screen's language — only when "Speak the total" is on
  useEffect(() => {
    speak(change ? t("Change {amount} rupees", { amount: Number(done.change) }) : t("Total {amount} rupees", { amount: Number(done.total) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per done screen
  }, [done.id]);

  return (
    <div className="fixed inset-0 z-[210] flex flex-col bg-accent text-white" onClick={() => { if (!needsHandOver && !working) onNew(); }}>
      {done.practice && <div className="shrink-0 bg-brand py-1.5 text-center text-[16px] font-black text-white">🎓 {t("PRACTICE — nothing is saved")}</div>}
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="flex h-28 w-28 items-center justify-center rounded-full bg-white text-[64px] text-accent">✓</div>
        <div className="text-[28px] font-bold">{headline}</div>
        {done.tokenNo && (
          <div className="mt-2">
            <div className="text-[18px] font-semibold uppercase tracking-widest text-white/80">{t("Token")}</div>
            <div className="text-[120px] font-black leading-none tabular-nums">#{done.tokenNo}</div>
          </div>
        )}
        {change ? (
          <div className="mt-3 rounded-3xl bg-white px-10 py-5 text-brand shadow-xl">
            <div className="text-[20px] font-bold uppercase tracking-wide">{t("Give back")}</div>
            <div className="text-[84px] font-black leading-none tabular-nums">{fmt(done.change, sym)}</div>
          </div>
        ) : (
          <div className="mt-2 text-[40px] font-bold tabular-nums">{fmt(done.total, sym)}</div>
        )}
        {change && <div className="text-[18px] text-white/80">{t("Bill {amount}", { amount: fmt(done.total, sym) })}{done.docNo ? ` · ${done.docNo}` : ""}</div>}
        {!change && done.docNo && <div className="text-[16px] text-white/80">{done.docNo}</div>}
        {due > 0 && !done.isOrder && <div className="rounded-xl bg-white/15 px-4 py-1.5 text-[20px] font-bold tabular-nums">{t("Still to pay {amount}", { amount: fmt(due, sym) })}</div>}
      </div>
      <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4" onClick={(e) => e.stopPropagation()}>
        {!done.practice && <button type="button" onClick={() => printAgain(done.id, printer)} className="h-16 rounded-2xl bg-brand text-[18px] font-bold text-white ring-2 ring-white/40 active:scale-95">{printed ? t("🖨 Print again") : t("🖨 Print")}</button>}
        {!done.practice && !done.delivered && done.deliverOrderId != null && onDeliver && (
          <button
            type="button"
            disabled={working}
            onClick={async () => {
              setWorking(true);
              try {
                if (!done.kitchenDone && !(await ask({ title: t("The kitchen is still working"), message: t("The kitchen has not finished this order. Hand it over anyway?"), confirmLabel: t("Hand over") }))) return;
                await onDeliver(done.deliverOrderId!, !done.kitchenDone);
              } finally { setWorking(false); }
            }}
            className="h-16 rounded-2xl bg-white text-[18px] font-bold text-accent active:scale-95 disabled:opacity-50"
          >
            {working ? t("Saving…") : t("✓ COMPLETED")}
          </button>
        )}
        {!done.practice && done.isOrder && !done.quick && onCompleteOrder && (
          <button type="button" disabled={working} onClick={async () => { setWorking(true); try { await onCompleteOrder(done.id); } finally { setWorking(false); } }} className="h-16 rounded-2xl bg-white text-[18px] font-bold text-accent active:scale-95 disabled:opacity-50">
            {working ? t("Saving…") : t("✓ Complete order")}
          </button>
        )}
        <button type="button" onClick={onNew} className="col-span-2 h-16 rounded-2xl bg-white text-[20px] font-black text-accent active:scale-95 sm:col-span-1 sm:col-start-4">
          {t("Next customer")} {!needsHandOver && left > 0 ? `(${left})` : ""}
        </button>
      </div>
      {confirmDialog}
    </div>
  );
}
