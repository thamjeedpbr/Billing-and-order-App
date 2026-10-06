"use client";
import { useActionState, useEffect, useState, type FocusEvent } from "react";
import { useRouter } from "next/navigation";
import { checkSupplierBillAction, purchaseFormAction } from "@/lib/services/purchases";
import type { SupplierBillRule } from "@/lib/supplier-bill";
import { Alert, Button, Checkbox, Field, Input, Kbd, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { ProductPicker, type PickedVariation } from "@/components/documents/ProductPicker";
import { fmt, lineMath, totalsMath, type EditLine } from "@/components/documents/money";

type Opt = { id: number; name: string };
export type PurchaseInitial = { id: number; contactId: number | null; locationId: number | null; docDate: string; expectedAt: string | null; referenceNo: string | null; notes: string | null; discountType: string | null; discountValue: string; shippingCharges: string; otherCharges: Array<{ label: string; amount: string }>; lines: EditLine[] };

export function PurchaseForm({ initial, suppliers, locations, taxCats, defaultLocationId, sym, billRule }: { initial: PurchaseInitial | null; suppliers: Opt[]; locations: Opt[]; taxCats: Array<Opt & { rate: number }>; defaultLocationId: number | null; sym: string; billRule?: SupplierBillRule }) {
  const id = initial?.id ?? null;
  const [state, formAction, pending] = useActionState(purchaseFormAction.bind(null, id), null);
  const router = useRouter();
  const [receiveNow, setReceiveNow] = useState(false);
  useEffect(() => { if (state?.ok) { toast(id ? "Purchase updated" : `Purchase ${state.data.docNo ?? ""} saved`); router.push(receiveNow ? `/purchases/${state.data.id}/receive` : `/purchases/${state.data.id}`); } }, [state, router, id, receiveNow]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);

  const [lines, setLines] = useState<EditLine[]>(initial?.lines ?? []);
  // Supplier bill no.: warn about a duplicate (same supplier, same FY) before Save — the server enforces it again on save.
  const [billWarn, setBillWarn] = useState<string | null>(null);
  const checkBill = (e: FocusEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (!billRule?.unique) return;
    const f = e.currentTarget.form; if (!f) return;
    const fd = new FormData(f);
    const contactId = Number(fd.get("contactId") || 0), referenceNo = String(fd.get("referenceNo") ?? ""), docDate = String(fd.get("docDate") ?? "");
    if (!contactId || !referenceNo.trim()) { setBillWarn(null); return; }
    checkSupplierBillAction({ contactId, referenceNo, docDate, excludeId: id }).then(setBillWarn, () => setBillWarn(null));
  };
  const [discountType, setDiscountType] = useState(initial?.discountType ?? ""); const [discountValue, setDiscountValue] = useState(initial?.discountValue ?? "0");
  const [shipping, setShipping] = useState(initial?.shippingCharges ?? "0");
  const [other, setOther] = useState<Array<{ label: string; amount: string }>>(initial?.otherCharges ?? []);
  const set = (k: string, patch: Partial<EditLine>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  const add = (v: PickedVariation) => setLines((ls) => {
    const ex = ls.find((l) => l.variationId === v.variationId);
    if (ex) return ls.map((l) => (l === ex ? { ...l, quantity: String(Number(l.quantity || 0) + 1) } : l));
    return [...ls, { key: `${v.variationId}-${Date.now()}`, variationId: v.variationId, name: v.name + (v.variation !== "DEFAULT" ? ` - ${v.variation}` : ""), sku: v.sku, unit: v.unit ?? "", quantity: "1", unitPrice: String(v.purchasePriceExc ?? "0"), priceMode: "exclusive", discountType: "", discountValue: "0", taxCategoryId: v.taxCategoryId ? String(v.taxCategoryId) : "", taxRate: Number(v.taxRate ?? 0), sellPriceInc: "", note: "", trackBatches: !!v.trackBatches, trackExpiry: !!v.trackExpiry }];
  });
  const t = totalsMath(lines, { discountType, discountValue, shippingCharges: shipping, other });
  const num = "h-[28px] !px-1.5 text-right tabular-nums";

  return (
    <form action={formAction} data-hotkey-form className="contents">
      <EditorLayout backHref={id ? `/purchases/${id}` : "/purchases"} title={id ? "Edit purchase" : "New purchase"} subtitle={id ? "Status: ordered — stock moves when you receive" : "Save as ordered, then receive when goods arrive"} hints={[["F3", "Find product"], ["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Supplier">
            <Field label="Supplier" required error={err?.fieldErrors?.contactId}><Select name="contactId" defaultValue={initial?.contactId ?? ""} required autoFocus={!id} onBlur={checkBill}><option value="">— pick supplier —</option>{suppliers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
            <Field label="Supplier bill no." required={billRule?.required} error={err?.fieldErrors?.referenceNo ?? (billWarn ? [billWarn] : undefined)}><Input name="referenceNo" defaultValue={initial?.referenceNo ?? ""} required={billRule?.required} onBlur={checkBill} onChange={() => billWarn && setBillWarn(null)} /></Field>
          </SideSection>
          <SideSection title="Where & when">
            <Field label="Receive into" required error={err?.fieldErrors?.locationId}><Select name="locationId" defaultValue={initial?.locationId ?? defaultLocationId ?? ""} required>{locations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
            <div className="grid grid-cols-2 gap-2"><Field label="Order date" required><Input type="date" name="docDate" defaultValue={initial?.docDate ?? new Date().toISOString().slice(0, 10)} required /></Field><Field label="Expected on"><Input type="date" name="expectedAt" defaultValue={initial?.expectedAt ?? ""} /></Field></div>
          </SideSection>
          <SideSection title="Charges">
            <div className="flex items-center justify-between text-[13px]"><span className="text-ink-soft">Subtotal ({lines.length} {lines.length === 1 ? "line" : "lines"})</span><span className="font-semibold tabular-nums">{fmt(t.subtotal, sym)}</span></div>
            <div className="flex items-center justify-between gap-2 text-[13px]"><span className="text-ink-soft">Discount</span>
              <span className="flex items-center gap-1"><Select name="discountType" value={discountType} onChange={(e) => setDiscountType(e.target.value)} className="!h-[28px] !w-16 !px-1"><option value="">—</option><option value="percentage">%</option><option value="fixed">{sym}</option></Select><Input name="discountValue" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} className={`${num} !w-20`} inputMode="decimal" /><span className="w-20 text-right tabular-nums text-green-700">−{fmt(t.discount, sym)}</span></span></div>
            <div className="flex items-center justify-between text-[13px]"><span className="text-ink-soft">Tax (in lines)</span><span className="tabular-nums">{fmt(t.tax, sym)}</span></div>
            <div className="flex items-center justify-between gap-2 text-[13px]"><span className="text-ink-soft">Shipping</span><Input name="shippingCharges" value={shipping} onChange={(e) => setShipping(e.target.value)} className={`${num} !w-28`} inputMode="decimal" /></div>
            {other.map((o, i) => (
              <div key={i} className="flex items-center gap-1 text-[13px]"><Input name={`other[${i}].label`} value={o.label} onChange={(e) => setOther((x) => x.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} placeholder="Charge label" className="!h-[28px] flex-1" /><Input name={`other[${i}].amount`} value={o.amount} onChange={(e) => setOther((x) => x.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} className={`${num} !w-24`} inputMode="decimal" /><button type="button" onClick={() => setOther((x) => x.filter((_, j) => j !== i))} className="px-1 text-red-700">✕</button></div>
            ))}
            <button type="button" onClick={() => setOther((x) => [...x, { label: "", amount: "" }])} className="self-start text-[12px] font-medium text-brand hover:underline">+ Other charge (loading, packing…)</button>
            <p className="text-[11px] text-ink-soft">Shipping and other charges are spread over lines as landed cost on receipt.</p>
          </SideSection>
          <SideSection title="Notes"><Textarea name="notes" rows={2} defaultValue={initial?.notes ?? ""} placeholder="Printed on the PO" /></SideSection>
        </>}
        footer={<div className="flex flex-col gap-2">
          <div className="flex items-end justify-between"><span className="text-[12.5px] font-semibold text-ink-soft">Grand total</span><span className="text-[26px] font-semibold leading-none tabular-nums text-brand-2">{fmt(t.grand, sym)}</span></div>
          {!id && <Checkbox name="receiveNow" label="Goods already here — receive right after saving" checked={receiveNow} onChange={(e) => setReceiveNow(e.target.checked)} />}
          <div className="grid grid-cols-5 gap-2"><LinkButton href={id ? `/purchases/${id}` : "/purchases"} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending || !lines.length} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : id ? "Save changes" : receiveNow ? "Save & receive" : "Save order"}</Button></div>
        </div>}>
        {err && <div className="mb-3"><Alert>{err.message}{err.fieldErrors?.lines && ` — ${err.fieldErrors.lines.join(", ")}`}</Alert></div>}
        <div className="mb-3"><ProductPicker onPick={add} autoFocus={!!id} /></div>
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="w-24 num">Qty</th><th className="w-28 num">Unit cost</th><th className="w-20">Exc/Inc</th><th className="w-32 num">Disc.</th><th className="w-32">Tax</th><th className="w-28 num">Line total</th><th className="w-28 num" title="Optional: update the product's selling price on receipt">Sell (inc)</th><th className="w-8" /></tr></thead>
            <tbody>
              {lines.length === 0 && <tr><td colSpan={10} className="py-8 text-center text-ink-soft">Search a product above and press <Kbd>Enter</Kbd> to add a line.</td></tr>}
              {lines.map((l, i) => { const m = lineMath(l); return (
                <tr key={l.key}>
                  <td className="num text-ink-soft">{i + 1}<input type="hidden" name={`lines[${i}].variationId`} value={l.variationId} /><input type="hidden" name={`lines[${i}].note`} value={l.note} /></td>
                  <td><div className="font-medium">{l.name}</div><div className="font-mono text-[11px] text-ink-soft">{l.sku} · {l.unit}{l.trackBatches && " · batch"}{l.trackExpiry && " · expiry"}</div></td>
                  <td><Input name={`lines[${i}].quantity`} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value })} className={num} inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                  <td><Input name={`lines[${i}].unitPrice`} value={l.unitPrice} onChange={(e) => set(l.key, { unitPrice: e.target.value })} className={num} inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                  <td><Select name={`lines[${i}].priceMode`} value={l.priceMode} onChange={(e) => set(l.key, { priceMode: e.target.value as "inclusive" | "exclusive" })} className="!h-[28px] !px-1"><option value="exclusive">Exc</option><option value="inclusive">Inc</option></Select></td>
                  <td><div className="flex gap-1"><Select name={`lines[${i}].discountType`} value={l.discountType} onChange={(e) => set(l.key, { discountType: e.target.value as EditLine["discountType"] })} className="!h-[28px] !w-14 !px-1"><option value="">—</option><option value="percentage">%</option><option value="fixed">{sym}</option></Select><Input name={`lines[${i}].discountValue`} value={l.discountValue} onChange={(e) => set(l.key, { discountValue: e.target.value })} className={`${num} !w-16`} inputMode="decimal" /></div></td>
                  <td><Select name={`lines[${i}].taxCategoryId`} value={l.taxCategoryId} onChange={(e) => { const c = taxCats.find((x) => String(x.id) === e.target.value); set(l.key, { taxCategoryId: e.target.value, taxRate: c?.rate ?? 0 }); }} className="!h-[28px] !px-1"><option value="">No tax</option>{taxCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></td>
                  <td className="num font-semibold">{fmt(m.total, sym)}<div className="text-[10.5px] font-normal text-ink-soft">tax {fmt(m.tax, sym)}</div></td>
                  <td><Input name={`lines[${i}].sellPriceInc`} value={l.sellPriceInc} onChange={(e) => set(l.key, { sellPriceInc: e.target.value })} className={num} inputMode="decimal" placeholder="keep" /></td>
                  <td className="!px-1 text-center"><button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700" title="Remove line">✕</button></td>
                </tr>); })}
            </tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
  );
}
