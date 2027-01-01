"use client";
import { useState } from "react";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { Keypad } from "../PanelSheet";
import { Sheet } from "../Sheet";
import { D, billMath, type BillDiscount } from "../types";

/** A discount as the cart takes it, or why it can't be: more than the bill, over 100 %. "" / 0 = no discount. */
const problem = (d: BillDiscount, type: "fixed" | "percentage", text: string, item: boolean) =>
  type === "percentage" ? (D(text).gt(100) ? "Not more than 100%" : null) : D(text).gt(d.subtotal) ? (item ? "Discount is more than the price" : "Discount is more than the bill") : null;

/**
 * Simple POS › the cart or Pay › Discount: money or % off the whole bill, or — with `item` — off the price of each piece /
 * kg of one cart line, typed on a keypad or picked from a chip. It sets the cart's
 * own bill discount (useCart), so it is posted, kept with a parked bill and printed exactly like one from the Classic
 * screen; the server checks the permission and the person's limit (sale-post.ts).
 */
export function SimpleDiscountSheet({ discount, item, sym, onClose }: { discount: BillDiscount; item?: { name: string; unit: string }; sym: string; onClose: () => void }) {
  const t = useT();
  const had = D(discount.value).gt(0);
  const [type, setType] = useState<"fixed" | "percentage">(discount.type === "percentage" ? "percentage" : "fixed");
  const [text, setText] = useState(had ? discount.value : "");
  const [fresh, setFresh] = useState(true); // the first key replaces the discount that was there
  const wrong = problem(discount, type, text, !!item);
  const after = billMath(D(discount.subtotal), type, text, discount.roundToWhole);
  const press = (k: string) => {
    const cur = fresh ? "" : text;
    setFresh(false);
    if (k === "⌫") return setText(fresh ? "" : text.slice(0, -1));
    if (k === ".") return setText(cur.includes(".") ? cur : (cur || "0") + ".");
    if (/\.\d\d$/.test(cur)) return;
    setText((cur === "0" ? k : cur + k).slice(0, 10));
  };
  const pick = (kind: "fixed" | "percentage") => { if (kind !== type) { setType(kind); setText(""); setFresh(false); } };
  const apply = () => { if (!wrong) { discount.onChange(type, D(text).gt(0) ? D(text).toString() : ""); onClose(); } };
  const chips = type === "percentage" ? [5, 10, 15, 20] : [10, 20, 50, 100].filter((n) => D(discount.subtotal).gte(n));
  return (
    <Sheet title={item ? `${t("Discount")} · ${item.name}` : t("Discount")} onClose={onClose} width="w-[460px]" zIndex="z-[160]">
      {item && <p className="mb-2 text-[15px] font-semibold text-ink-soft">{t("Off the price of each {unit}", { unit: item.unit })}</p>}
      <div className="mb-3 grid grid-cols-2 gap-2">
        {([["fixed", sym], ["percentage", "%"]] as const).map(([k, l]) => (
          <button key={k} type="button" onClick={() => pick(k)} aria-pressed={type === k} aria-label={k === "fixed" ? t("Amount") : t("Percent")}
            className={`h-14 rounded-2xl text-[22px] font-bold active:scale-95 ${type === k ? "bg-brand text-white shadow" : "bg-white text-ink ring-1 ring-line"}`}>{l}</button>
        ))}
      </div>
      <div className="mb-2 rounded-2xl border-2 border-accent bg-brand-soft px-4 py-3 text-right text-[32px] font-bold tabular-nums leading-tight">
        {type === "fixed" ? `${sym}${text || "0"}` : `${text || "0"}%`}
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        {chips.map((n) => (
          <button key={n} type="button" onClick={() => { setText(String(n)); setFresh(true); }} className={`h-11 rounded-full px-4 text-[16px] font-bold tabular-nums active:scale-95 ${text === String(n) ? "bg-brand text-white" : "bg-zebra text-ink"}`}>
            {type === "fixed" ? `${sym}${n}` : `${n}%`}
          </button>
        ))}
      </div>
      <Keypad onKey={press} dot />
      <div className="mt-3 flex items-center justify-between rounded-2xl bg-zebra px-4 py-3 text-[16px]">
        {wrong ? <span role="alert" className="font-bold text-stop">{t(wrong)}</span> : (
          <>
            <span className="tabular-nums text-ink-soft">{fmt(discount.subtotal, sym)} − {fmt(after.disc.toFixed(2), sym)}</span>
            <span className="text-[24px] font-black tabular-nums">{fmt(after.total.toFixed(2), sym)}{item && <span className="text-[15px] font-semibold"> / {item.unit}</span>}</span>
          </>
        )}
      </div>
      <button type="button" disabled={!!wrong} onClick={apply} className="mt-3 h-16 w-full rounded-2xl bg-accent text-[20px] font-black text-white active:scale-[.98] disabled:opacity-40">{t("Apply discount")}</button>
      {had && <button type="button" onClick={() => { discount.onChange(type, ""); onClose(); }} className="mt-2 h-12 w-full rounded-xl bg-white text-[16px] font-semibold text-stop ring-1 ring-line active:scale-[.98]">{t("Remove discount")}</button>}
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
    </Sheet>
  );
}

/** The row in the cart and under "To collect": adds a discount, or shows the one on the bill (tap to change). */
export function SimpleDiscountRow({ discount, sym, onOpen, per, slim = false }: { /** an item's discount: "pc", "kg" */ per?: string; discount: BillDiscount; sym: string; onOpen: () => void; /** the cart: less high, to leave room for the items */ slim?: boolean }) {
  const t = useT();
  const size = slim ? "mb-2 min-h-11 text-[15px]" : "mb-3 min-h-12 text-[16px]";
  const { disc } = billMath(D(discount.subtotal), discount.type, discount.value, discount.roundToWhole);
  if (!disc.gt(0)) return discount.canEdit ? <button type="button" onClick={onOpen} className={`${size} w-full rounded-xl border border-dashed border-accent bg-white font-bold text-accent active:bg-brand-soft`}>+ {t("Discount")}</button> : null;
  return (
    <button type="button" disabled={!discount.canEdit} onClick={onOpen} className={`${size} flex w-full items-center justify-between gap-3 rounded-xl bg-brand-soft px-4 text-left font-semibold text-brand ring-1 ring-accent`}>
      <span>{t("Discount")}{discount.type === "percentage" ? ` (${D(discount.value).toString()}%)` : ""}{discount.canEdit && <span className="ml-2 text-[14px] text-accent">{t("Change")}</span>}</span>
      <span className="font-bold tabular-nums">− {fmt(disc.toFixed(2), sym)}{per ? ` / ${per}` : ""}</span>
    </button>
  );
}
