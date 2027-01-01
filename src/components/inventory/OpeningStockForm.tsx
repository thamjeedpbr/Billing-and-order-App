"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { openingStockFormAction } from "@/lib/services/inventory";
import { Alert, Button, Field, Input, Kbd, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { ProductPicker, type PickedVariation } from "@/components/documents/ProductPicker";
import { fmt } from "@/components/documents/money";

type Opt = { id: number; name: string };
type L = { key: string; variationId: number; name: string; sku: string; unit: string; locationId: string; quantity: string; unitCost: string; lotNumber: string; mfgDate: string; expiryDate: string; trackBatches: boolean; trackExpiry: boolean };

export function OpeningStockForm({ locations, defaultLocationId, sym }: { locations: Opt[]; defaultLocationId: number | null; sym: string }) {
  const [state, formAction, pending] = useActionState(openingStockFormAction, null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast(`Opening stock posted (${state.data.docs.map((d) => d.docNo).join(", ")})`); router.push("/inventory/stock"); } }, [state, router]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const [lines, setLines] = useState<L[]>([]);
  const set = (k: string, p: Partial<L>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));
  const add = (v: PickedVariation, q?: string) => setLines((ls) => [...ls, { key: `${v.variationId}-${Date.now()}`, variationId: v.variationId, name: v.name + (v.variation !== "DEFAULT" ? ` - ${v.variation}` : ""), sku: v.sku, unit: v.unit ?? "", locationId: String(defaultLocationId ?? locations[0]?.id ?? ""), quantity: q ?? "", unitCost: String(v.purchasePriceExc ?? "0"), lotNumber: "", mfgDate: "", expiryDate: "", trackBatches: !!v.trackBatches, trackExpiry: !!v.trackExpiry }]);
  const dup = (l: L) => setLines((ls) => { const i = ls.findIndex((x) => x.key === l.key); const c = { ...l, key: `${l.variationId}-${Date.now()}`, quantity: "", lotNumber: "", expiryDate: "" }; return [...ls.slice(0, i + 1), c, ...ls.slice(i + 1)]; });
  const value = lines.reduce((a, l) => a + Number(l.quantity || 0) * Number(l.unitCost || 0), 0);
  const num = "h-[28px] !px-1.5 text-right tabular-nums";
  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
      <EditorLayout backHref="/inventory/stock" title="Opening stock" subtitle="Stock you already hold when going live — one row per location and batch" hints={[["F3", "Find product"], ["Ctrl+S", "Post"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Opening">
            <Field label="As of date" required hint="Must be before your first sale"><Input type="date" name="docDate" defaultValue={new Date().toISOString().slice(0, 10)} required /></Field>
            <Field label="Notes"><Textarea name="notes" rows={2} placeholder="e.g. physical count on go-live" /></Field>
          </SideSection>
          <SideSection title="Tips"><ul className="list-disc pl-4 text-[12px] text-ink-soft"><li>Cost = what you paid per unit (exc. tax). It becomes the FIFO cost of that batch.</li><li>Use <b>+ batch</b> to add another batch / location row for the same product.</li><li>Opening batches are consumed first when selling.</li></ul></SideSection>
        </>}
        footer={<div className="flex flex-col gap-2"><div className="flex items-end justify-between"><span className="text-[12.5px] font-semibold text-ink-soft">Opening stock value</span><span className="text-[22px] font-semibold leading-none tabular-nums text-brand-2">{fmt(value, sym)}</span></div>
          <div className="grid grid-cols-5 gap-2"><LinkButton href="/inventory/stock" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending || !lines.some((l) => Number(l.quantity) > 0)} hotkey="Ctrl+S" className="col-span-3">{pending ? "Posting…" : "Post opening stock"}</Button></div></div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        <div className="mb-3"><ProductPicker onPick={add} autoFocus /></div>
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="w-40">Location</th><th className="w-24 num">Qty</th><th className="w-28 num">Unit cost</th><th className="w-36">Batch no.</th><th className="w-36">Mfg</th><th className="w-36">Expiry</th><th className="w-24 num">Value</th><th className="w-20" /></tr></thead>
            <tbody>
              {lines.length === 0 && <tr><td colSpan={10} className="py-8 text-center text-ink-soft"><span className="sm:hidden">Search above and tap a product</span><span className="max-sm:hidden">Search a product and press <Kbd>Enter</Kbd></span>.</td></tr>}
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td className="num text-ink-soft">{i + 1}<input type="hidden" name={`lines[${i}].variationId`} value={l.variationId} /></td>
                  <td><div className="font-medium">{l.name}</div><div className="font-mono text-[11px] text-ink-soft">{l.sku} · {l.unit}{l.trackBatches && " · batch"}{l.trackExpiry && " · expiry"}</div></td>
                  <td><Select name={`lines[${i}].locationId`} value={l.locationId} onChange={(e) => set(l.key, { locationId: e.target.value })} className="!h-[28px] !px-1">{locations.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></td>
                  <td><Input name={`lines[${i}].quantity`} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value })} className={`${num} font-semibold`} inputMode="decimal" autoFocus={i === lines.length - 1} /></td>
                  <td><Input name={`lines[${i}].unitCost`} value={l.unitCost} onChange={(e) => set(l.key, { unitCost: e.target.value })} className={num} inputMode="decimal" /></td>
                  <td><Input name={`lines[${i}].lotNumber`} value={l.lotNumber} onChange={(e) => set(l.key, { lotNumber: e.target.value })} className="!h-[28px] font-mono" placeholder={l.trackBatches ? "required" : "optional"} required={l.trackBatches && Number(l.quantity) > 0} /></td>
                  <td><Input type="date" name={`lines[${i}].mfgDate`} value={l.mfgDate} onChange={(e) => set(l.key, { mfgDate: e.target.value })} className="!h-[28px]" /></td>
                  <td><Input type="date" name={`lines[${i}].expiryDate`} value={l.expiryDate} onChange={(e) => set(l.key, { expiryDate: e.target.value })} className="!h-[28px]" required={l.trackExpiry && Number(l.quantity) > 0} /></td>
                  <td className="num">{fmt(Number(l.quantity || 0) * Number(l.unitCost || 0), sym)}</td>
                  <td className="!px-1 text-right whitespace-nowrap"><button type="button" onClick={() => dup(l)} className="rounded px-1.5 text-[11.5px] font-medium text-brand hover:bg-sel" title="Another batch/location row">+ batch</button><button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700">✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
  );
}
