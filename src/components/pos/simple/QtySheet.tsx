"use client";
import { useRef, useState } from "react";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { Sheet } from "../Sheet";
import { lineMath } from "../types";
import type { Line } from "../types";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"] as const;
type Field = "qty" | "price";
/** Digits and one dot — what both the keypad and a typed key may leave in a field. */
const clean = (v: string) => { const s = v.replace(/[^0-9.]/g, ""); const i = s.indexOf("."); return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, ""); };

/**
 * Simple POS line sheet: quantity (big ±, kg / piece chips) and — with `pos.edit_price` — the price, a keypad, the line
 * amount live, and Remove (docs/22 §4.2). Both fields take the touch keypad and a physical keyboard: the fields are real
 * inputs with no on-screen keyboard (inputMode none), Enter moves Qty → Price → Done, ↑ / ↓ step the quantity.
 */
export function QtySheet({
  line,
  sym,
  canEditPrice = false,
  listPrice,
  onChange,
  onPrice,
  onRemove,
  onClose,
}: {
  line: Line;
  sym: string;
  /** pos.edit_price / sale.edit_price: the price field can be changed (the server checks it again). */
  canEditPrice?: boolean;
  /** The price the line would carry untouched — shown struck through when the price was changed. */
  listPrice?: number;
  onChange: (qty: number) => void;
  onPrice?: (price: number) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [text, setText] = useState(String(line.quantity));
  const [priceText, setPriceText] = useState(String(line.unitPrice));
  const [active, setActive] = useState<Field>("qty");
  // the first key after a field is picked replaces what is there (like a selected input)
  const fresh = useRef(true);
  const qtyRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);
  const editPrice = canEditPrice && !!onPrice;
  // kg chips for anything weighed: the product flag, or a weight / volume unit
  const weight = line.soldByWeight || /^(kg|kgs|g|gm|gms|l|ltr|litre|liter)$/i.test(line.unit.trim());
  const step = weight ? 0.5 : 1;
  const min = weight ? 0.1 : 1;
  const chips = weight ? [0.5, 1, 1.5, 2] : [1, 2, 5];
  const qty = Number(text) || 0;
  const price = priceText.trim() === "" ? line.unitPrice : Number(priceText) || 0;
  const amount = lineMath({ ...line, quantity: qty, unitPrice: price }).total;
  const changed = listPrice != null && Math.abs(line.unitPrice - listPrice) > 0.00005;

  const focus = (f: Field) => {
    setActive(f);
    fresh.current = true;
    const el = f === "qty" ? qtyRef.current : priceRef.current;
    el?.focus();
    el?.select();
  };
  const setQty = (v: string) => {
    setText(v);
    const n = Number(v);
    if (v !== "" && Number.isFinite(n) && n > 0) onChange(Math.round(n * 1000) / 1000);
  };
  const setPrice = (v: string) => {
    setPriceText(v);
    const n = Number(v);
    if (v.trim() !== "" && Number.isFinite(n) && n >= 0) onPrice?.(Math.round(n * 10000) / 10000);
  };
  const commit = (n: number) => {
    const v = Math.max(min, Math.round(n * 1000) / 1000);
    setText(String(v));
    onChange(v);
    fresh.current = true;
  };
  const type = (k: string) => {
    const cur = active === "qty" ? text : priceText;
    let next = fresh.current && k !== "⌫" ? "" : cur;
    if (k === "⌫") next = fresh.current ? "" : next.slice(0, -1);
    else if (k === ".") { if (!next.includes(".")) next = (next || "0") + "."; }
    else next = next === "0" ? k : next + k;
    fresh.current = false;
    if (active === "qty") setQty(next); else setPrice(next);
  };
  const done = () => {
    if (!(qty > 0)) commit(min);
    if (editPrice && (priceText.trim() === "" || !Number.isFinite(Number(priceText)))) onPrice?.(line.unitPrice);
    onClose();
  };
  const onKey = (f: Field, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (f === "qty" && editPrice) focus("price");
      else done();
    } else if (f === "qty" && (e.key === "ArrowUp" || e.key === "+")) { e.preventDefault(); commit(qty + step); }
    else if (f === "qty" && (e.key === "ArrowDown" || e.key === "-")) { e.preventDefault(); commit(qty - step); }
  };
  const box = (f: Field) =>
    `min-w-0 flex-1 cursor-pointer rounded-xl border-2 bg-white text-center text-[32px] font-bold tabular-nums outline-none ${active === f ? "border-brand ring-4 ring-brand/15" : "border-line"}`;

  return (
    <Sheet title={line.name} onClose={done} width="w-[440px]" zIndex="z-[160]">
      {/* data-hotkey-scope: the POS hotkeys (F9 pay…) stay off while a line is being changed */}
      <div data-hotkey-scope>
        <div className="mb-3 flex items-center justify-between rounded-xl bg-zebra px-4 py-3">
          <span className="text-[15px] text-ink-soft">
            {fmt(price, sym)} / {line.unit}
            {changed && <s className="ml-2 tabular-nums">{fmt(listPrice!, sym)}</s>}
          </span>
          <span className="text-[26px] font-bold tabular-nums">{fmt(amount, sym)}</span>
        </div>

        <label className="mb-1 block text-[14px] font-semibold text-ink-soft" htmlFor="qty-sheet-qty">{t("Quantity")}</label>
        <div className="mb-3 flex items-stretch gap-2">
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => commit(qty - step)} aria-label={t("Less")} className="h-16 w-16 shrink-0 rounded-xl border-2 border-line bg-white text-[32px] font-bold active:scale-95">−</button>
          <div className="relative flex min-w-0 flex-1">
            <input
              id="qty-sheet-qty"
              ref={qtyRef}
              autoFocus
              value={text}
              onChange={(e) => { fresh.current = false; setQty(clean(e.target.value)); }}
              onFocus={(e) => { setActive("qty"); fresh.current = true; e.target.select(); }}
              onKeyDown={(e) => onKey("qty", e)}
              inputMode="none"
              autoComplete="off"
              placeholder="0"
              className={`${box("qty")} h-16 pr-14`}
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[16px] font-medium text-ink-soft">{line.unit}</span>
          </div>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => commit(qty + step)} aria-label={t("More")} className="h-16 w-16 shrink-0 rounded-xl border-2 border-line bg-white text-[32px] font-bold active:scale-95">+</button>
        </div>
        <div className="mb-3 grid grid-cols-4 gap-2">
          {chips.map((c) => (
            <button key={c} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { commit(c); focus("qty"); }} className={`h-12 rounded-full text-[17px] font-semibold active:scale-95 ${qty === c ? "bg-brand text-white" : "bg-white ring-1 ring-line"}`}>
              {c === 0.5 ? "½" : c === 1.5 ? "1½" : c} {line.unit}
            </button>
          ))}
        </div>

        {editPrice && (
          <>
            <label className="mb-1 block text-[14px] font-semibold text-ink-soft" htmlFor="qty-sheet-price">{t("Price per {unit}", { unit: line.unit })}</label>
            <div className="relative mb-3 flex">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[18px] font-semibold text-ink-soft">{sym}</span>
              <input
                id="qty-sheet-price"
                ref={priceRef}
                value={priceText}
                onChange={(e) => { fresh.current = false; setPrice(clean(e.target.value)); }}
                onFocus={(e) => { setActive("price"); fresh.current = true; e.target.select(); }}
                onKeyDown={(e) => onKey("price", e)}
                inputMode="none"
                autoComplete="off"
                placeholder={String(line.unitPrice)}
                className={`${box("price")} h-14 px-12 text-[28px]`}
              />
              {changed && (
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { setPrice(String(listPrice)); focus("price"); }} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg px-2 py-1 text-[13px] font-semibold text-accent active:bg-brand-soft">
                  {t("Reset")}
                </button>
              )}
            </div>
          </>
        )}

        <div className="grid grid-cols-3 gap-2">
          {KEYS.map((k) => (
            <button key={k} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => type(k)} aria-label={k === "⌫" ? t("Delete") : k} className="h-14 rounded-xl border border-line bg-white text-[24px] font-semibold tabular-nums active:bg-brand-soft">
              {k}
            </button>
          ))}
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2">
          <button type="button" onClick={() => { onRemove(); onClose(); }} className="h-14 rounded-xl border-2 border-[#f3c6c6] bg-stop-soft text-[17px] font-bold text-stop active:scale-95">{t("🗑 Remove")}</button>
          <button type="button" onClick={done} className="col-span-2 h-14 rounded-xl bg-brand text-[20px] font-bold text-white shadow active:scale-[.98]">{t("✓ Done")}</button>
        </div>
      </div>
    </Sheet>
  );
}
