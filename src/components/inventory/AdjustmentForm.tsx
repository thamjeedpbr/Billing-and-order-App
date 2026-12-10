"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { adjustmentFormAction } from "@/lib/services/inventory";
import { Alert, Button, Field, Input, Kbd, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { ProductPicker, type PickedVariation } from "@/components/documents/ProductPicker";
import { BatchPicker } from "./BatchPicker";
import { ReturnUnits } from "./ReturnUnits";
import { SerialEntry } from "./SerialEntry";
import { stockUnitsAction } from "@/lib/services/serial-actions";

type Opt = { id: number; name: string };
type Reason = { id: number; name: string; direction: string; category: string; requiresNote: boolean };
type L = { key: string; variationId: number; name: string; sku: string; unit: string; direction: "out" | "in"; quantity: string; layerId: string; unitCost: string; lotNumber: string; expiryDate: string; note: string; purchasePrice: string; serialised: boolean; serials: string[] };

export function AdjustmentForm({ locations, reasons, defaultLocationId, preset, canEditCost = true }: { canEditCost?: boolean; locations: Opt[]; reasons: Reason[]; defaultLocationId: number | null; preset?: PickedVariation | null }) {
  const [state, formAction, pending] = useActionState(adjustmentFormAction, null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast(`Adjustment ${state.data.docNo} posted`); router.push(`/inventory/adjustments/${state.data.id}`); } }, [state, router]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const [locationId, setLoc] = useState<number | null>(defaultLocationId);
  const [reasonId, setReason] = useState<string>(reasons[0] ? String(reasons[0].id) : "");
  const reason = reasons.find((r) => String(r.id) === reasonId);
  const dir = reason?.direction === "in" ? "in" : "out";
  const mk = (v: PickedVariation, key = `${v.variationId}-${Math.random().toString(36).slice(2)}`): L => ({ key, variationId: v.variationId, name: v.name + (v.variation !== "DEFAULT" ? ` - ${v.variation}` : ""), sku: v.sku, unit: v.unit ?? "", direction: dir, quantity: "1", layerId: "", unitCost: String(v.purchasePriceExc ?? "0"), lotNumber: "", expiryDate: "", note: "", purchasePrice: String(v.purchasePriceExc ?? "0"), serialised: !!v.serialised, serials: [] });
  const [lines, setLines] = useState<L[]>(() => (preset ? [mk(preset, `preset-${preset.variationId}`)] : []));
  const set = (k: string, p: Partial<L>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));
  const both = reason?.direction === "both";
  const num = "h-[28px] !px-1.5 text-right tabular-nums";
  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
      <EditorLayout backHref="/inventory/adjustments" title="Stock adjustment" subtitle="Posts immediately — stock and cost layers move on save" hints={[["F3", "Find product"], ["Ctrl+S", "Post"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Reason">
            <Field label="Reason" required error={err?.fieldErrors?.reasonId}><Select name="reasonId" value={reasonId} onChange={(e) => { setReason(e.target.value); const r = reasons.find((x) => String(x.id) === e.target.value); if (r && r.direction !== "both") setLines((ls) => ls.map((l) => ({ ...l, direction: r.direction as "in" | "out" }))); }}>{reasons.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.direction === "both" ? "in/out" : r.direction})</option>)}</Select></Field>
            {reason && <p className="text-[11.5px] text-ink-soft">{reason.category === "normal" ? "Counts as a real loss/gain in reports." : "Count correction — shown separately from wastage."}{reason.requiresNote && " A note is required."}</p>}
            <Field label="Location" required error={err?.fieldErrors?.locationId}><Select name="locationId" value={locationId ?? ""} onChange={(e) => setLoc(Number(e.target.value) || null)} required>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            <div className="grid grid-cols-2 gap-2"><Field label="Date" required><Input type="date" name="docDate" defaultValue={new Date().toISOString().slice(0, 10)} required /></Field><Field label="Reference"><Input name="referenceNo" /></Field></div>
            <Field label="Amount recovered" hint="For your records — enter the money received as Money in"><Input name="amountRecovered" inputMode="decimal" className="text-right" /></Field>
          </SideSection>
          <SideSection title="Note"><Textarea name="notes" rows={3} required={reason?.requiresNote} placeholder={reason?.requiresNote ? "Required for this reason" : "Optional"} /></SideSection>
        </>}
        footer={<div className="grid grid-cols-5 gap-2"><LinkButton href="/inventory/adjustments" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending || !lines.length} hotkey="Ctrl+S" className="col-span-3">{pending ? "Posting…" : "Post adjustment"}</Button></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <div className="mb-3"><ProductPicker onPick={(v, q) => setLines((ls) => [...ls, { ...mk(v), quantity: q ?? "1" }])} autoFocus /></div>
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="w-24">Direction</th><th className="w-24 num">Qty</th><th className="w-56">Batch (out) / new batch (in)</th><th className="w-28 num">Unit cost (in)</th><th className="w-40">Expiry (in)</th><th>Line note</th><th className="w-8" /></tr></thead>
            <tbody>
              {lines.length === 0 && <tr><td colSpan={9} className="py-8 text-center text-ink-soft"><span className="sm:hidden">Search above and tap a product</span><span className="max-sm:hidden">Search a product and press <Kbd>Enter</Kbd></span>.</td></tr>}
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td className="num text-ink-soft">{i + 1}<input type="hidden" name={`lines[${i}].variationId`} value={l.variationId} /></td>
                  <td><div className="font-medium">{l.name}</div><div className="font-mono text-[11px] text-ink-soft">{l.sku} · {l.unit}</div></td>
                  <td><Select name={`lines[${i}].direction`} value={l.direction} onChange={(e) => set(l.key, { direction: e.target.value as "in" | "out" })} disabled={!both} className={`!h-[28px] !px-1 ${l.direction === "out" ? "text-red-700" : "text-accent"}`}><option value="out">Out (−)</option><option value="in">In (+)</option></Select>{!both && <input type="hidden" name={`lines[${i}].direction`} value={l.direction} />}</td>
                  <td><Input name={`lines[${i}].quantity`} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value })} className={`${num} font-semibold`} inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                  <td>{l.serialised
                    ? (l.direction === "out"
                      ? (locationId ? <ReturnUnits name={`lines[${i}].serials`} label="Which units?" value={l.serials} qty={Number(l.quantity) || 0} exclude={lines.filter((x) => x.key !== l.key).flatMap((x) => x.serials)} load={(q) => stockUnitsAction(l.variationId, locationId, "adjust", q)} onChange={(v) => set(l.key, { serials: v, quantity: String(v.length || l.quantity) })} /> : null)
                      : <SerialEntry name={`lines[${i}].serials`} value={l.serials} need={Number(l.quantity) || 0} onChange={(v) => set(l.key, { serials: v, quantity: String(v.length || l.quantity) })} />)
                    : l.direction === "out" ? <BatchPicker variationId={l.variationId} locationId={locationId} name={`lines[${i}].layerId`} value={l.layerId} onChange={(v) => set(l.key, { layerId: v })} /> : <Input name={`lines[${i}].lotNumber`} value={l.lotNumber} onChange={(e) => set(l.key, { lotNumber: e.target.value })} placeholder="batch no. (optional)" className="!h-[28px] font-mono" />}</td>
                  <td>{l.direction === "in" ? (canEditCost ? <Input name={`lines[${i}].unitCost`} value={l.unitCost} onChange={(e) => set(l.key, { unitCost: e.target.value })} className={num} inputMode="decimal" /> : <span className="block text-right text-[11.5px] text-ink-soft">Last cost</span>) : <span className="block text-right text-[11.5px] text-ink-soft">FIFO cost</span>}</td>
                  <td>{l.direction === "in" ? <Input type="date" name={`lines[${i}].expiryDate`} value={l.expiryDate} onChange={(e) => set(l.key, { expiryDate: e.target.value })} className="!h-[28px]" /> : null}</td>
                  <td><Input name={`lines[${i}].note`} value={l.note} onChange={(e) => set(l.key, { note: e.target.value })} className="!h-[28px]" /></td>
                  <td className="!px-1 text-center"><button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700">✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
  );
}
