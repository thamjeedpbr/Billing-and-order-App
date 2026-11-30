"use client";
import { useEffect, useState } from "react";
import { layersFor } from "@/lib/services/inventory";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

export type SaleBatch = Awaited<ReturnType<typeof layersFor>>[number];

/** One batch in words: where it came from, when, how much is left, its cost (if allowed) and the investors' deal. */
export function batchLabel(b: SaleBatch, sym: string, tz: string) {
  return [
    b.docNo ? `${b.docNo}${b.supplier ? ` · ${b.supplier}` : ""}` : b.lotNumber ?? `Batch #${b.id}`,
    b.docNo && b.lotNumber ? `batch ${b.lotNumber}` : null,
    fmtDate(b.receivedAt, tz),
    b.expiryDate ? `exp ${fmtDate(b.expiryDate, tz)}` : null,
    `${Number(b.qty)} left`,
    b.unitCost != null ? `cost ${fmt(Number(b.unitCost), sym)}` : null,
    b.dealNo ? `investors ${b.dealNo}` : null,
  ].filter(Boolean).join(" · ");
}

/**
 * "Select batch" under a sale line (sale.choose_batch): shown when the item has more than one batch with stock at the
 * bill's location. Empty = oldest first (FIFO / FEFO). A batch bought with investors' money is tagged with its deal, so
 * selling from it puts this sale — and its profit — on that deal.
 */
export function SaleBatchPick({ variationId, locationId, value, qty, sym, onChange }: { variationId: number; locationId: number; value: string; qty: string; sym: string; onChange: (v: string) => void }) {
  const tz = useTimeZone();
  const [layers, setLayers] = useState<SaleBatch[] | null>(null);
  useEffect(() => {
    let on = true;
    void layersFor(variationId, locationId).then((r) => {
      if (!on) return;
      setLayers(r);
      if (value && !r.some((b) => String(b.id) === value)) onChange(""); // the batch is gone (other location / sold out)
    }).catch(() => { if (on) setLayers([]); });
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the item or the location changes
  }, [variationId, locationId]);
  if (!layers || (layers.length < 2 && !value)) return null;
  const picked = layers.find((b) => String(b.id) === value);
  const short = picked && Number(qty) > Number(picked.qty);
  return (
    <div className="mx-2 mb-1">
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Select batch"
        className={`block w-full max-w-full truncate rounded border px-1.5 py-0.5 text-[11.5px] ${picked ? (picked.dealNo ? "border-amber-400 bg-amber-50 text-amber-900" : "border-brand/40 bg-brand/5 text-ink") : "border-line text-ink-soft"}`}>
        <option value="">Batch: oldest first · {layers.length} batches</option>
        {layers.map((b) => <option key={b.id} value={b.id}>{batchLabel(b, sym, tz)}</option>)}
      </select>
      {short && <div className="mt-0.5 text-[11px] text-red-700">This batch has only {Number(picked.qty)} left. Lower the quantity or add another line for the rest.</div>}
    </div>
  );
}
