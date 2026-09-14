"use client";
import { useEffect, useRef, useState } from "react";
import { searchVariationsAction } from "@/lib/services/purchases";
import { Kbd } from "@/components/ui";
import { qty } from "@/lib/format";

export type PickedVariation = Awaited<ReturnType<typeof searchVariationsAction>>[number];

/** Search-as-you-type product line picker: type name / SKU / scan barcode → Enter adds the highlighted item. */
export function ProductPicker({ onPick, autoFocus, placeholder = "Search product by name, SKU or scan barcode…" }: { onPick: (v: PickedVariation) => void; autoFocus?: boolean; placeholder?: string }) {
  const [q, setQ] = useState(""); const [rows, setRows] = useState<PickedVariation[]>([]); const [open, setOpen] = useState(false); const [hi, setHi] = useState(0); const [loading, setLoading] = useState(false);
  const ref = useRef<HTMLInputElement>(null); const seq = useRef(0);
  useEffect(() => {
    const id = ++seq.current;
    const t = setTimeout(async () => {
      if (!q.trim()) { setRows([]); setLoading(false); return; }
      setLoading(true);
      const r = await searchVariationsAction(q);
      if (id === seq.current) { setRows(r); setHi(0); setOpen(true); setLoading(false); }
    }, q.trim() ? 180 : 0);
    return () => clearTimeout(t);
  }, [q]);
  const pick = (v: PickedVariation) => { onPick(v); setQ(""); setRows([]); setOpen(false); ref.current?.focus(); };
  return (
    <div className="relative">
      <div className="relative">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft"><path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" /></svg>
        <input ref={ref} value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => rows.length && setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)} autoFocus={autoFocus} placeholder={placeholder} data-hotkey="search"
          onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, rows.length - 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); } else if (e.key === "Enter") { e.preventDefault(); if (rows[hi]) pick(rows[hi]); } else if (e.key === "Escape") { setOpen(false); (e.target as HTMLInputElement).blur(); } }}
          className="h-9 w-full rounded-md border border-line bg-white pl-8 pr-16 text-[13px] shadow-[inset_0_1px_1px_rgba(16,24,40,.04)] focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
        <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-ink-soft">{loading ? "…" : <Kbd>F3</Kbd>}</span>
      </div>
      {open && rows.length > 0 && (
        <ul className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-md border border-line bg-white py-1 shadow-[0_8px_24px_rgba(16,24,40,.14)]">
          {rows.map((r, i) => (
            <li key={r.variationId} onMouseDown={() => pick(r)} onMouseEnter={() => setHi(i)} className={`flex cursor-pointer items-center gap-3 px-3 py-1.5 ${i === hi ? "bg-brand-soft" : ""}`}>
              <span className="flex-1"><span className="font-medium">{r.name}</span>{r.variation !== "DEFAULT" && <span className="text-ink-soft"> · {r.variation}</span>}<span className="ml-2 font-mono text-[11px] text-ink-soft">{r.sku}</span></span>
              <span className="text-[11.5px] text-ink-soft">{r.unit}</span>
              <span className="w-24 text-right tabular-nums">₹{qty(r.purchasePriceExc)}</span>
            </li>
          ))}
        </ul>
      )}
      {open && q.trim() && !loading && rows.length === 0 && <div className="absolute z-30 mt-1 w-full rounded-md border border-line bg-white px-3 py-2 text-[12.5px] text-ink-soft shadow">No product matches “{q}”.</div>}
    </div>
  );
}
