"use client";
import { useEffect, useMemo, useState } from "react";
import Decimal from "decimal.js";
import { layersFor } from "@/lib/services/inventory";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui";

export type SaleBatch = Awaited<ReturnType<typeof layersFor>>[number];
export type BatchPick = { layerId: number; qty: string };

const D = (v: string | number | null | undefined) => { try { return new Decimal(v === "" || v == null ? 0 : v); } catch { return new Decimal(0); } };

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

/** Fill `need` from the batches in the order given (the order oldest first uses). */
export function oldestFirst(batches: SaleBatch[], need: Decimal.Value): BatchPick[] {
  let left = new Decimal(need);
  const out: BatchPick[] = [];
  for (const b of batches) {
    if (left.lte(0)) break;
    const take = Decimal.min(left, D(b.qty));
    if (take.gt(0)) out.push({ layerId: b.id, qty: take.toString() });
    left = left.minus(take);
  }
  return out;
}

/**
 * "Select batch" under a sale line (sale.choose_batch): shown when the item has more than one batch with stock at the
 * bill's location. Empty = oldest first (FIFO / FEFO). A batch bought with investors' money is tagged with its deal, so
 * selling from it puts this sale — and its profit — on that deal. With `onSplit` (the Sale form) the line can also be
 * split across batches: "Split across batches…" opens a window to type how many to take from each.
 */
export function SaleBatchPick({ variationId, locationId, value, qty, sym, onChange, docId = null, split, onSplit }: {
  variationId: number; locationId: number; value: string; qty: string; sym: string; onChange: (v: string) => void;
  /** the billed invoice being edited: what it holds counts as available */ docId?: number | null;
  /** the line's split across batches (2 or more) */ split?: BatchPick[];
  /** set the split: picks (2+), or one batch → onChange; total = the line's new quantity */ onSplit?: (picks: BatchPick[], total: string) => void;
}) {
  const tz = useTimeZone();
  const [layers, setLayers] = useState<SaleBatch[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let on = true;
    void layersFor(variationId, locationId, { sale: true, docId }).then((r) => {
      if (!on) return;
      setLayers(r);
      if (value && !r.some((b) => String(b.id) === value)) onChange(""); // the batch is gone (other location / sold out)
    }).catch(() => { if (on) setLayers([]); });
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the item, the location or the bill changes
  }, [variationId, locationId, docId]);
  const splitOn = !!split?.length;
  if (!layers || (layers.length < 2 && !value && !splitOn)) return null;
  const picked = layers.find((b) => String(b.id) === value);
  const short = picked && Number(qty) > Number(picked.qty);
  const dialog = open && onSplit ? (
    <BatchSplit title="Split across batches" lineQty={qty} batches={layers} sym={sym}
      initial={splitOn ? split! : value ? [{ layerId: Number(value), qty }] : []}
      onSave={(picks, total) => { setOpen(false); if (picks.length === 1) { onSplit([], total); onChange(String(picks[0]!.layerId)); } else { onChange(""); onSplit(picks, total); } }}
      onAuto={() => { setOpen(false); onSplit([], qty); onChange(""); }}
      onClose={() => setOpen(false)} />
  ) : null;
  if (splitOn) {
    const deal = split!.some((p) => layers.find((b) => b.id === p.layerId)?.dealNo);
    return (
      <div className="mx-2 mb-1">
        <button type="button" onClick={() => setOpen(true)} aria-label="Change the batches"
          className={`block w-full max-w-full truncate rounded border px-1.5 py-0.5 text-left text-[11.5px] ${deal ? "border-amber-400 bg-amber-50 text-amber-900" : "border-brand/40 bg-brand/5 text-ink"}`}>
          Batches: {splitNote(split!, layers, tz)} · Change
        </button>
        {dialog}
      </div>
    );
  }
  return (
    <div className="mx-2 mb-1">
      <select value={value} onChange={(e) => { if (e.target.value === "split") setOpen(true); else onChange(e.target.value); }} aria-label="Select batch"
        className={`block w-full max-w-full truncate rounded border px-1.5 py-0.5 text-[11.5px] ${picked ? (picked.dealNo ? "border-amber-400 bg-amber-50 text-amber-900" : "border-brand/40 bg-brand/5 text-ink") : "border-line text-ink-soft"}`}>
        <option value="">Batch: oldest first · {layers.length} batches</option>
        {layers.map((b) => <option key={b.id} value={b.id}>{batchLabel(b, sym, tz)}</option>)}
        {onSplit && layers.length > 1 && <option value="split">Split across batches…</option>}
      </select>
      {short && <div className="mt-0.5 text-[11px] text-red-700">This batch has only {Number(picked.qty)} left. Lower the quantity{onSplit ? ", or split the line across batches" : " or add another line for the rest"}.</div>}
      {dialog}
    </div>
  );
}

/** "PUR-26-0002 × 100 · 01 Dec × 50" for the line's batches. */
function splitNote(picks: BatchPick[], batches: SaleBatch[], tz: string) {
  return picks.map((p) => { const b = batches.find((x) => x.id === p.layerId); return `${b ? (b.docNo ?? b.lotNumber ?? fmtDate(b.receivedAt, tz)) : `#${p.layerId}`} × ${Number(p.qty)}`; }).join(" · ");
}

/**
 * How many to take from each batch of this item (received, purchase and supplier, lot / expiry, what is left, cost if
 * allowed, the investors' deal). Starts from the line's batches, or oldest first. Saving with a different total changes
 * the line's quantity to it; "Back to oldest first" drops the picks.
 */
function BatchSplit({ title, lineQty, batches, sym, initial, onSave, onAuto, onClose }: {
  title: string; lineQty: string; batches: SaleBatch[]; sym: string; initial: BatchPick[];
  onSave: (picks: BatchPick[], total: string) => void; onAuto: () => void; onClose: () => void;
}) {
  const tz = useTimeZone();
  const [take, setTake] = useState<Record<number, string>>(() => Object.fromEntries((initial.length ? initial : oldestFirst(batches, D(lineQty))).map((p) => [p.layerId, p.qty])));
  const total = useMemo(() => Object.values(take).reduce((a, v) => a.plus(D(v)), new Decimal(0)), [take]);
  const over = batches.filter((b) => D(take[b.id]).gt(D(b.qty)));
  const bad = Object.values(take).some((v) => v !== "" && (Number.isNaN(Number(v)) || Number(v) < 0));
  const want = D(lineQty);
  const ok = total.gt(0) && !over.length && !bad;
  const cost = batches.some((b) => b.unitCost != null), deals = batches.some((b) => b.dealNo);
  const save = () => onSave(batches.filter((b) => D(take[b.id]).gt(0)).map((b) => ({ layerId: b.id, qty: D(take[b.id]).toString() })), total.toString());
  return (
    <Modal title={title} onClose={onClose} width="w-[820px]">
      <div className="flex flex-col gap-2 text-left font-normal">
        <div className="max-h-[55vh] min-h-[120px] overflow-auto rounded border border-line">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 bg-zebra text-[12px] text-ink-soft">
              <tr>
                <th className="px-2 py-1.5 text-left font-semibold">Received</th>
                <th className="px-2 py-1.5 text-left font-semibold">From</th>
                <th className="px-2 py-1.5 text-left font-semibold">Batch</th>
                {deals && <th className="px-2 py-1.5 text-left font-semibold">Investors</th>}
                <th className="px-2 py-1.5 text-right font-semibold">Left</th>
                {cost && <th className="px-2 py-1.5 text-right font-semibold">Cost</th>}
                <th className="w-[110px] px-2 py-1.5 text-right font-semibold">Take</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {batches.map((b, i) => {
                const short = D(take[b.id]).gt(D(b.qty));
                return (
                  <tr key={b.id} className={D(take[b.id]).gt(0) ? "bg-brand-soft/40" : undefined}>
                    <td className="whitespace-nowrap px-2 py-1.5">{fmtDate(b.receivedAt, tz)}{i === 0 && <span className="ml-1.5 text-[11px] text-ink-soft">first</span>}</td>
                    <td className="px-2 py-1.5"><span className="font-medium">{b.docNo ?? "—"}</span>{b.supplier && <span className="block text-[11.5px] text-ink-soft">{b.supplier}</span>}</td>
                    <td className="px-2 py-1.5">{b.lotNumber ?? <span className="text-ink-soft">#{b.id}</span>}{b.expiryDate && <span className="block text-[11.5px] text-ink-soft">exp {fmtDate(b.expiryDate, tz)}</span>}</td>
                    {deals && <td className="px-2 py-1.5">{b.dealNo ? <span className="rounded bg-amber-50 px-1 text-amber-900">{b.dealNo}</span> : <span className="text-ink-soft">—</span>}</td>}
                    <td className="px-2 py-1.5 text-right tabular-nums">{Number(b.qty)}</td>
                    {cost && <td className="px-2 py-1.5 text-right tabular-nums">{b.unitCost != null ? fmt(Number(b.unitCost), sym) : ""}</td>}
                    <td className="px-2 py-1">
                      <input value={take[b.id] ?? ""} inputMode="decimal" aria-label={`Take from batch received ${fmtDate(b.receivedAt, tz)}`}
                        onChange={(e) => setTake((t) => ({ ...t, [b.id]: e.target.value }))} onFocus={(e) => e.currentTarget.select()}
                        className={`h-8 w-full rounded border px-2 text-right tabular-nums focus:border-brand focus:outline-none ${short ? "border-stop bg-red-50" : "border-line"}`} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
          <span className={total.eq(want) ? "text-ink-soft" : "font-semibold text-amber-800"}>Selected {total.toString()} of {want.toString()}</span>
          {!total.eq(want) && total.gt(0) && !over.length && <span className="text-ink-soft">The line quantity will change to {total.toString()}.</span>}
          {over.length > 0 && <span className="font-semibold text-stop">More than a batch has left.</span>}
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={() => setTake(Object.fromEntries(oldestFirst(batches, want).map((p) => [p.layerId, p.qty])))}>Fill oldest first</Button>
            <Button type="button" variant="secondary" onClick={onAuto}>Back to oldest first</Button>
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="button" onClick={save} disabled={!ok}>Use these batches</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
