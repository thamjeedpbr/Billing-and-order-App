"use client";
import { useEffect, useMemo, useState } from "react";
import Decimal from "decimal.js";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { SaleBatch } from "@/lib/services/inventory";

export type BatchPick = { layerId: number; qty: string };

const D = (v: string) => { try { return new Decimal(v || 0); } catch { return new Decimal(0); } };

/** Fill `need` from the batches in the order given (oldest first, the order Auto uses). */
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
 * "Select batch" on a normal sale line: how many to take from each batch of this item (purchase date, bill, supplier,
 * expiry, what is left). Starts from the line's picks, or oldest first. Saving with a different total changes the
 * line's quantity to it; "Back to Auto" drops the picks so the sale takes oldest first again.
 */
export function BatchSelect({ title, lineQty, unit, initial, load, onSave, onAuto, onClose }: {
  title: string; lineQty: string; unit?: string; initial: BatchPick[];
  load: () => Promise<SaleBatch[]>;
  onSave: (picks: BatchPick[], total: string) => void; onAuto: () => void; onClose: () => void;
}) {
  const tz = useTimeZone();
  const [rows, setRows] = useState<SaleBatch[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [take, setTake] = useState<Record<number, string>>({});
  useEffect(() => {
    let on = true;
    load().then((r) => {
      if (!on) return;
      setRows(r);
      const start = initial.length ? initial : oldestFirst(r, D(lineQty));
      setTake(Object.fromEntries(start.map((p) => [p.layerId, p.qty])));
    }).catch(() => { if (on) setErr("Could not load the batches. Try again."); });
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once when the window opens
  }, []);

  const total = useMemo(() => Object.values(take).reduce((a, v) => a.plus(D(v)), new Decimal(0)), [take]);
  const over = (rows ?? []).filter((b) => D(take[b.id] ?? "").gt(D(b.qty)));
  const bad = Object.values(take).some((v) => v !== "" && (Number.isNaN(Number(v)) || Number(v) < 0));
  const want = D(lineQty);
  const ok = rows != null && total.gt(0) && !over.length && !bad;
  const fill = () => setTake(Object.fromEntries(oldestFirst(rows ?? [], want).map((p) => [p.layerId, p.qty])));
  const save = () => {
    const picks = (rows ?? []).filter((b) => D(take[b.id] ?? "").gt(0)).map((b) => ({ layerId: b.id, qty: D(take[b.id]!).toString() }));
    onSave(picks, total.toString());
  };
  const u = unit ? ` ${unit}` : "";

  return (
    <Modal title={title} onClose={onClose} width="w-[760px]">
      <div className="flex flex-col gap-2">
        <div className="max-h-[55vh] min-h-[120px] overflow-auto rounded border border-line">
          {err ? <div className="p-3 text-[13px] text-stop">{err}</div>
            : rows == null ? <div className="p-3 text-[13px] text-ink-soft">Loading…</div>
            : !rows.length ? <div className="p-3 text-[13px] text-ink-soft">No batch of this item in stock here.</div>
            : (
              <table className="w-full text-[13px]">
                <thead className="sticky top-0 bg-zebra text-[12px] text-ink-soft">
                  <tr>
                    <th className="px-2 py-1.5 text-left font-semibold">Received</th>
                    <th className="px-2 py-1.5 text-left font-semibold">From</th>
                    <th className="px-2 py-1.5 text-left font-semibold">Batch</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Left</th>
                    {rows.some((b) => b.unitCost != null) && <th className="px-2 py-1.5 text-right font-semibold">Cost</th>}
                    <th className="w-[110px] px-2 py-1.5 text-right font-semibold">Take</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {rows.map((b, i) => {
                    const short = D(take[b.id] ?? "").gt(D(b.qty));
                    return (
                      <tr key={b.id} className={D(take[b.id] ?? "").gt(0) ? "bg-brand-soft/40" : undefined}>
                        <td className="px-2 py-1.5 whitespace-nowrap">{fmtDate(b.receivedAt, tz)}{i === 0 && <span className="ml-1.5 text-[11px] text-ink-soft">oldest</span>}</td>
                        <td className="px-2 py-1.5"><span className="font-medium">{b.source ?? "—"}</span>{b.supplier && <span className="block text-[11.5px] text-ink-soft">{b.supplier}</span>}</td>
                        <td className="px-2 py-1.5">{b.lotNumber ?? <span className="text-ink-soft">#{b.id}</span>}{b.expiryDate && <span className="block text-[11.5px] text-ink-soft">exp {fmtDate(b.expiryDate, tz)}</span>}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{Number(b.qty)}{u}</td>
                        {rows.some((x) => x.unitCost != null) && <td className="px-2 py-1.5 text-right tabular-nums">{b.unitCost ?? ""}</td>}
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
            )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
          <span className={total.eq(want) ? "text-ink-soft" : "font-semibold text-amber-800"}>Selected {total.toString()} of {want.toString()}{u}</span>
          {!total.eq(want) && total.gt(0) && !over.length && <span className="text-ink-soft">The line quantity will change to {total.toString()}.</span>}
          {over.length > 0 && <span className="font-semibold text-stop">More than a batch has left.</span>}
        </div>
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={fill} disabled={!rows?.length}>Oldest first</Button>
            <Button type="button" variant="secondary" onClick={onAuto}>Back to Auto</Button>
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
