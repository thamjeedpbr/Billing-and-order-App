"use client";
import { useState } from "react";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { Sheet } from "../Sheet";
import { lineMath } from "../types";
import type { Line } from "../types";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"] as const;

/** Simple POS quantity sheet: big ±, kg / piece chips, a keypad, the line amount live, and Remove (docs/22 §4.2). */
export function QtySheet({ line, sym, onChange, onRemove, onClose }: { line: Line; sym: string; onChange: (qty: number) => void; onRemove: () => void; onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState(String(line.quantity));
  // kg chips for anything weighed: the product flag, or a weight / volume unit
  const weight = line.soldByWeight || /^(kg|kgs|g|gm|gms|l|ltr|litre|liter)$/i.test(line.unit.trim());
  const step = weight ? 0.5 : 1;
  const min = weight ? 0.1 : 1;
  const chips = weight ? [0.5, 1, 1.5, 2] : [1, 2, 5];
  const qty = Number(text) || 0;
  const amount = lineMath({ ...line, quantity: qty }).total;

  const commit = (n: number) => {
    const v = Math.max(min, Math.round(n * 1000) / 1000);
    setText(String(v));
    onChange(v);
  };
  const type = (k: string) => {
    let t = text;
    if (k === "⌫") t = t.slice(0, -1);
    else if (k === ".") { if (!t.includes(".")) t = (t || "0") + "."; }
    else t = t === "0" ? k : t + k;
    setText(t);
    const n = Number(t);
    if (t !== "" && Number.isFinite(n) && n > 0) onChange(Math.round(n * 1000) / 1000);
  };
  const done = () => { if (!(qty > 0)) commit(min); onClose(); };

  return (
    <Sheet title={line.name} onClose={done} width="w-[440px]" zIndex="z-[160]">
      <div className="mb-3 flex items-center justify-between rounded-xl bg-zebra px-4 py-3">
        <span className="text-[15px] text-ink-soft">{fmt(line.unitPrice, sym)} / {line.unit}</span>
        <span className="text-[26px] font-bold tabular-nums">{fmt(amount, sym)}</span>
      </div>
      <div className="mb-3 flex items-stretch gap-2">
        <button type="button" onClick={() => commit(qty - step)} aria-label={t("Less")} className="h-16 w-16 shrink-0 rounded-xl border-2 border-line bg-white text-[32px] font-bold active:scale-95">−</button>
        <div className="flex flex-1 items-center justify-center rounded-xl border-2 border-brand bg-white text-[32px] font-bold tabular-nums">
          {text || "0"}<span className="ml-2 text-[16px] font-medium text-ink-soft">{line.unit}</span>
        </div>
        <button type="button" onClick={() => commit(qty + step)} aria-label={t("More")} className="h-16 w-16 shrink-0 rounded-xl border-2 border-line bg-white text-[32px] font-bold active:scale-95">+</button>
      </div>
      <div className="mb-3 grid grid-cols-4 gap-2">
        {chips.map((c) => (
          <button key={c} type="button" onClick={() => commit(c)} className={`h-12 rounded-full text-[17px] font-semibold active:scale-95 ${qty === c ? "bg-brand text-white" : "bg-white ring-1 ring-line"}`}>
            {c === 0.5 ? "½" : c === 1.5 ? "1½" : c} {line.unit}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {KEYS.map((k) => (
          <button key={k} type="button" onClick={() => type(k)} aria-label={k === "⌫" ? t("Delete") : k} className="h-14 rounded-xl border border-line bg-white text-[24px] font-semibold tabular-nums active:bg-brand-soft">
            {k}
          </button>
        ))}
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        <button type="button" onClick={() => { onRemove(); onClose(); }} className="h-14 rounded-xl border-2 border-[#f3c6c6] bg-stop-soft text-[17px] font-bold text-stop active:scale-95">{t("🗑 Remove")}</button>
        <button type="button" onClick={done} className="col-span-2 h-14 rounded-xl bg-brand text-[20px] font-bold text-white shadow active:scale-[.98]">{t("✓ Done")}</button>
      </div>
    </Sheet>
  );
}
