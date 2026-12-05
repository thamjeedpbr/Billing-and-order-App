"use client";
import { useEffect, useState, useTransition } from "react";
import { forecastDemandAction, lowStockDemandAction, salesOrderDemandAction } from "@/lib/services/planning";
import { Button, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fmtDate, qty } from "@/lib/format";

export type DemandPick = { variationId: number; recipeId: number | null; name: string; quantity: string; lineId?: number; docNo?: string | null; contact?: string | null };
type Row = DemandPick & { key: string; info: string; sub?: string };

const TITLE = { sales_order: "From sales orders", low_stock: "Low stock", forecast: "From sales" } as const;

/** Where targets come from (modules/production-planning.md): tick the rows to add; quantities can be changed first. */
export function DemandPicker({ kind, locationId, days, cover, onClose, onAdd, taken }: { kind: keyof typeof TITLE; locationId: number; days: number; cover: number; onClose: () => void; onAdd: (p: DemandPick[]) => void; taken: Set<number> }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [on, setOn] = useState<Set<string>>(new Set());
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [d, setD] = useState(String(days)); const [c, setC] = useState(String(cover));
  const [pending, start] = useTransition();

  const load = () => start(async () => {
    let r: Row[] = [];
    if (kind === "sales_order") r = (await salesOrderDemandAction(locationId)).filter((x) => !taken.has(x.lineId)).map((x) => ({ key: `l${x.lineId}`, variationId: x.variationId, recipeId: x.recipeId, name: x.name, quantity: x.quantity, lineId: x.lineId, docNo: x.docNo, contact: x.contact,
      info: `${x.docNo ?? "Order"}${x.contact ? ` · ${x.contact}` : ""}`, sub: `${x.promisedAt ? `promised ${fmtDate(x.promisedAt)} · ` : ""}${qty(Number(x.inStock))} ${x.unit} in stock` }));
    else if (kind === "low_stock") r = (await lowStockDemandAction(locationId)).map((x) => ({ key: `v${x.variationId}`, variationId: x.variationId, recipeId: x.recipeId, name: x.name, quantity: x.quantity,
      info: `${qty(Number(x.inStock))} ${x.unit} in stock`, sub: `reorder at ${qty(Number(x.level))}` }));
    else r = (await forecastDemandAction(locationId, Number(d) || days, Number(c) || cover)).map((x) => ({ key: `v${x.variationId}`, variationId: x.variationId, recipeId: x.recipeId, name: x.name, quantity: x.quantity,
      info: `sells ${qty(Number(x.perDay))} ${x.unit} a day`, sub: `${qty(Number(x.inStock))} in stock · covers ${x.cover} days` }));
    setRows(r); setOn(new Set(r.map((x) => x.key))); setQtys(Object.fromEntries(r.map((x) => [x.key, String(Number(x.quantity))])));
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, []);

  const picked = (rows ?? []).filter((r) => on.has(r.key) && Number(qtys[r.key]) > 0);
  return (
    <Modal title={TITLE[kind]} onClose={onClose} width="w-[720px]">
      {kind === "forecast" && <form className="mb-2 flex items-end gap-2 text-[13px]" onSubmit={(e) => { e.preventDefault(); load(); }}>
        <label>Sales of the last <Input value={d} onChange={(e) => setD(e.target.value)} className="!inline-block !h-[28px] w-16 text-right" inputMode="numeric" /> days,</label>
        <label>enough for <Input value={c} onChange={(e) => setC(e.target.value)} className="!inline-block !h-[28px] w-16 text-right" inputMode="numeric" /> days</label>
        <Button type="submit" variant="secondary" className="!h-[28px]" disabled={pending}>Work out</Button>
      </form>}
      {!rows ? <p className="py-6 text-center text-ink-soft">Loading…</p> : !rows.length ? <p className="py-6 text-center text-ink-soft">{kind === "sales_order" ? "No open sales order needs a product a recipe makes." : kind === "low_stock" ? "Nothing a recipe makes is below its reorder level." : "Stock covers what is selling."}</p> : (
        <div className="max-h-[55vh] overflow-auto rounded-md border border-line">
          <table className="dt">
            <thead><tr><th className="w-8"><input type="checkbox" checked={on.size === rows.length} onChange={(e) => setOn(e.target.checked ? new Set(rows.map((r) => r.key)) : new Set())} /></th><th>Product</th><th /><th className="w-28 num">Make</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.key} className={r.recipeId ? "" : "opacity-60"}>
                <td><input type="checkbox" checked={on.has(r.key)} disabled={!r.recipeId} onChange={(e) => setOn((s) => { const n = new Set(s); if (e.target.checked) n.add(r.key); else n.delete(r.key); return n; })} /></td>
                <td className="font-medium">{r.name}</td>
                <td className="text-[12px]"><div>{r.info}</div>{r.sub && <div className="text-ink-soft">{r.sub}</div>}</td>
                <td><Input value={qtys[r.key] ?? ""} onChange={(e) => setQtys((m) => ({ ...m, [r.key]: e.target.value }))} className="!h-[28px] text-right tabular-nums" inputMode="decimal" /></td>
              </tr>))}</tbody>
          </table>
        </div>)}
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
        <Button type="button" variant="primary" disabled={!picked.length} onClick={() => onAdd(picked.map((r) => ({ variationId: r.variationId, recipeId: r.recipeId, name: r.name, quantity: qtys[r.key]!, lineId: r.lineId, docNo: r.docNo, contact: r.contact })))}>Add {picked.length || ""} to the plan</Button>
      </div>
    </Modal>
  );
}
