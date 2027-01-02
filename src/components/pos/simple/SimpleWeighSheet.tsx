"use client";
import { useCallback, useEffect, useState } from "react";
import { confirmLineQtyAction, getOrderKitchenLinesAction } from "@/lib/services/kitchen-actions";
import { useT } from "@/lib/i18n";
import { isOldVersion, OLD_VERSION } from "@/lib/old-version";
import { Sheet } from "../Sheet";
import type { Pending } from "../types";

type Order = Pending[number];
type KLine = Awaited<ReturnType<typeof getOrderKitchenLinesAction>>["lines"][number];

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"] as const;
const WEIGHT_UNIT = /^(kg|kgs|g|gm|gms|l|ltr|litre|liter)$/i;
/** "1.5000" → "1.5", "2.0000" → "2" */
const tidy = (q: string | null | undefined) => (q == null ? "" : String(Number(q)));
const lineDone = (l: KLine) => l.status === "ready" || l.status === "served";

/**
 * Simple POS: the counter weighs an order (kitchen-orders.md §4b step 3b). For a kitchen with only a printer there is no
 * screen to confirm on, so the cutter writes the weight on the slip and the cashier types it here — one big row per
 * item, a keypad, ✓ CONFIRM. Every item confirmed → the order turns Ready and can be collected.
 */
export function SimpleWeighSheet({ order, onClose, onAllDone }: { order: Order; onClose: () => void; /** every item is confirmed: go and collect */ onAllDone: (o: Order) => void }) {
  const t = useT();
  const [lines, setLines] = useState<KLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<KLine | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [old, setOld] = useState(false); // the app was updated under this screen: only a reload helps

  const apply = useCallback((r: Awaited<ReturnType<typeof getOrderKitchenLinesAction>>) => {
    if (!r.ok) { setError(r.error); setLines([]); return; }
    setLines(r.lines);
  }, []);
  const lost = useCallback((e: unknown) => {
    console.error(e);
    const o = isOldVersion(e);
    setOld(o); setError(o ? OLD_VERSION : "Could not reach the server. Check the connection and try again.");
    setLines((l) => l ?? []);
  }, []);
  /** Reload after a confirm, or on Try again (an event handler, so awaiting here is fine). */
  const load = async () => { setError(null); setBusy(true); try { apply(await getOrderKitchenLinesAction(order.id)); } catch (e) { lost(e); } finally { setBusy(false); } };
  // First load: state is set in the promise callback, never synchronously in the effect; a closed sheet ignores a late answer.
  useEffect(() => {
    let live = true;
    getOrderKitchenLinesAction(order.id).then((r) => { if (live) apply(r); }, (e) => { if (live) lost(e); });
    return () => { live = false; };
  }, [apply, lost, order.id]);

  const open = (l: KLine) => { setPicked(l); setText(tidy(l.confirmedQty ?? l.ordered)); setError(null); };
  const weighed = picked ? WEIGHT_UNIT.test(picked.unit.trim()) : false;
  const chips = weighed ? [0.5, 1, 1.5, 2] : [1, 2, 5];
  const type = (k: string) => {
    let s = text;
    if (k === "⌫") s = s.slice(0, -1);
    else if (k === ".") { if (!s.includes(".")) s = (s || "0") + "."; }
    else s = s === "0" ? k : s + k;
    setText(s);
  };
  const confirm = async (l: KLine, qty: string) => {
    setBusy(true); setError(null);
    try {
      const r = await confirmLineQtyAction({ ticketLineId: l.id, actualQty: qty, reason: "Counter confirmation", confirmedFrom: "counter" });
      if (!r.ok) { setError(r.error); return; }
    } catch (e) { lost(e); return; } finally { setBusy(false); }
    setPicked(null);
    await load();
  };

  const pending = (lines ?? []).filter((l) => !lineDone(l));
  const allDone = lines != null && lines.length > 0 && pending.length === 0;
  const noScreen = (lines ?? []).some((l) => !l.hasDisplay);

  const reload = old && <button type="button" onClick={() => window.location.reload()} className="mt-3 h-14 w-full rounded-xl bg-brand text-[18px] font-bold text-white active:scale-[.98]">{t("Reload")}</button>;

  return (
    <Sheet title={`${t("Weigh")} · #${order.tokenNo ?? order.id}`} onClose={onClose} width="w-[560px]" zIndex="z-[160]">
      {picked ? (
        <div>
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <span className="text-[20px] font-bold leading-tight">{picked.name}</span>
            <span className="shrink-0 text-[15px] text-ink-soft">{t("asked")} <b className="text-ink">{tidy(picked.ordered)} {picked.unit}</b></span>
          </div>
          {picked.locked && <p className="mb-3 rounded-xl bg-stop-soft p-3 text-[14px] text-stop">{t("Already billed — confirm as it is, or cancel the bill at the counter")}</p>}
          {!picked.qtyEditable && !picked.locked && <p className="mb-3 rounded-xl bg-zebra p-3 text-[14px] text-ink-soft">{t("This item is sold as ordered — just mark it ready")}</p>}
          <div className="mb-3 flex h-20 items-center justify-center rounded-xl border-2 border-brand bg-white text-[40px] font-black tabular-nums">
            {text || "0"}<span className="ml-2 text-[18px] font-medium text-ink-soft">{picked.unit}</span>
          </div>
          {picked.qtyEditable && !picked.locked && (
            <>
              <div className="mb-3 grid grid-cols-4 gap-2">
                {chips.map((c) => (
                  <button key={c} type="button" onClick={() => setText(String(c))} className={`h-12 rounded-full text-[17px] font-semibold active:scale-95 ${Number(text) === c ? "bg-brand text-white" : "bg-white ring-1 ring-line"}`}>
                    {c === 0.5 ? "½" : c === 1.5 ? "1½" : c} {picked.unit}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2">
                {KEYS.map((k) => (
                  <button key={k} type="button" onClick={() => type(k)} aria-label={k === "⌫" ? t("Delete") : k} className="h-14 rounded-xl border border-line bg-white text-[24px] font-semibold tabular-nums active:bg-brand-soft">{k}</button>
                ))}
              </div>
            </>
          )}
          {error && <p className="mt-3 rounded-xl bg-stop-soft p-3 text-[15px] font-semibold text-stop">{t(error)}</p>}
          {reload}
          <div className="mt-4 grid grid-cols-3 gap-2">
            <button type="button" disabled={busy} onClick={() => { setPicked(null); setError(null); }} className="h-16 rounded-xl border-2 border-line bg-white text-[17px] font-bold active:scale-95">‹ {t("Back")}</button>
            <button type="button" disabled={busy || !(Number(text) > 0)} onClick={() => void confirm(picked, picked.qtyEditable && !picked.locked ? text : tidy(picked.quantity))}
              className="col-span-2 h-16 rounded-xl bg-accent text-[20px] font-black text-white shadow active:scale-[.98] disabled:opacity-40">
              {picked.qtyEditable && !picked.locked ? t("✓ CONFIRM {qty} {unit}", { qty: text || "0", unit: picked.unit }) : t("✓ READY")}
            </button>
          </div>
        </div>
      ) : (
        <div>
          <p className="mb-3 text-[15px] text-ink-soft">
            {noScreen ? t("This kitchen has no screen: type the weight written on the slip.") : t("Tap an item and type the weight.")}
          </p>
          {lines == null && <p className="py-8 text-center text-[16px] text-ink-soft">{t("Loading…")}</p>}
          {lines != null && lines.length === 0 && <p className="py-8 text-center text-[16px] text-ink-soft">{t(error ?? "Nothing to weigh on this order")}</p>}
          {error && !old && lines?.length === 0 && <button type="button" disabled={busy} onClick={() => void load()} className="mb-2 h-14 w-full rounded-xl border-2 border-brand bg-white text-[18px] font-bold text-brand active:scale-[.98] disabled:opacity-40">{t("Try again")}</button>}
          <div className="grid gap-2">
            {(lines ?? []).map((l) => {
              const done = lineDone(l);
              return (
                <button key={l.id} type="button" disabled={done || busy} onClick={() => open(l)}
                  className={`flex min-h-[72px] items-center justify-between gap-3 rounded-2xl border-2 px-4 py-3 text-left active:bg-brand-soft disabled:active:bg-white ${done ? "border-accent bg-brand-soft" : "border-line bg-white"}`}>
                  <span className="min-w-0">
                    <span className="block text-[18px] font-semibold leading-tight">{l.name}</span>
                    <span className="block text-[14px] text-ink-soft">
                      {t("asked")} {tidy(l.ordered)} {l.unit}{l.note ? ` · ${l.note}` : ""}{!l.hasDisplay ? ` · 🖨 ${l.station}` : ""}
                    </span>
                  </span>
                  <span className={`shrink-0 rounded-full px-3 py-1.5 text-[15px] font-bold ${done ? "bg-accent text-white" : "bg-brand text-white"}`}>
                    {done ? `✓ ${tidy(l.confirmedQty ?? l.quantity)} ${l.unit}` : t("⚖ WEIGH")}
                  </span>
                </button>
              );
            })}
          </div>
          {error && lines != null && lines.length > 0 && <p className="mt-3 rounded-xl bg-stop-soft p-3 text-[15px] font-semibold text-stop">{t(error)}</p>}
          {reload}
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button type="button" onClick={onClose} className="h-16 rounded-2xl border-2 border-line bg-white text-[17px] font-bold active:scale-95">{t("Close")}</button>
            <button type="button" disabled={!allDone || busy} onClick={() => onAllDone(order)} className="h-16 rounded-2xl bg-accent text-[18px] font-black text-white active:scale-[.98] disabled:opacity-40">{t("✓ READY — COLLECT")}</button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
