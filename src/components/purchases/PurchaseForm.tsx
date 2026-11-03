"use client";
import { useActionState, useEffect, useRef, useState, type FocusEvent } from "react";
import { useRouter } from "next/navigation";
import { checkSupplierBillAction, purchaseFormAction } from "@/lib/services/purchases";
import type { SupplierBillRule } from "@/lib/supplier-bill";
import { Alert, Button, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { useMinimisable } from "@/components/ui/useMinimisable";
import { readFields, writeFields } from "@/components/ui/formFields";
import { toast } from "@/components/ui/toast";
import type { PickedVariation } from "@/components/documents/ProductPicker";
import { LineGrid } from "@/components/documents/LineGrid";
import { fmt, totalsMath, type EditLine } from "@/components/documents/money";

type Opt = { id: number; name: string };
export type PurchaseInitial = { id: number; contactId: number | null; locationId: number | null; docDate: string; expectedAt: string | null; referenceNo: string | null; notes: string | null; discountType: string | null; discountValue: string; shippingCharges: string; otherCharges: Array<{ label: string; amount: string }>; lines: EditLine[] };

/** Dock snapshot: the controlled state, plus the plain inputs read from the form by name (see formFields.ts). */
const PLAIN_FIELDS = ["referenceNo", "locationId", "docDate", "expectedAt", "notes"] as const;
export type PurchaseDockState = { lines: EditLine[]; supplierId: string; receiveNow: boolean; discountType: string; discountValue: string; shipping: string; other: Array<{ label: string; amount: string }>; fields: Record<string, string> };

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
  // Line builders for the grid: a product at its last purchase cost, or a custom (non-stock) line
  const makeLine = (v: PickedVariation): EditLine => ({ key: `${v.variationId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, variationId: v.variationId, name: v.name + (v.variation !== "DEFAULT" ? ` - ${v.variation}` : ""), sku: v.sku, unit: v.unit ?? "", quantity: "1", unitPrice: String(Number(v.purchasePriceExc ?? 0)), priceMode: "exclusive", discountType: "", discountValue: "0", taxCategoryId: v.taxCategoryId ? String(v.taxCategoryId) : "", taxRate: Number(v.taxRate ?? 0), sellPriceInc: "", note: "", trackBatches: !!v.trackBatches, trackExpiry: !!v.trackExpiry, groupPrices: { "": String(Number(v.purchasePriceExc ?? 0)) } });
  const makeCustom = (name: string): EditLine => ({ key: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, variationId: 0, name: name.trim() || "Custom Item", sku: "CUSTOM", unit: "pc", quantity: "1", unitPrice: "0", priceMode: "exclusive", discountType: "", discountValue: "0", taxCategoryId: "", taxRate: 0, sellPriceInc: "", note: "", trackBatches: false, trackExpiry: false, isCustom: true });
  const [supplierId, setSupplierId] = useState<string>(initial?.contactId ? String(initial.contactId) : "");
  const t = totalsMath(lines, { discountType, discountValue, shippingCharges: shipping, other });
  const num = "h-[28px] !px-1.5 text-right tabular-nums";

  // The dock: controlled state is saved as is; the plain inputs are read from the form by name and written back on restore.
  const form = useRef<HTMLFormElement>(null);
  const min = useMinimisable<PurchaseDockState>({
    title: "Purchase", icon: "truck",
    subtitle: () => `${suppliers.find((s) => String(s.id) === supplierId)?.name ?? "No supplier"}, ${lines.length} item${lines.length === 1 ? "" : "s"}, ${fmt(t.grand, sym)}`,
    getState: () => ({ lines, supplierId, receiveNow, discountType, discountValue, shipping, other, fields: readFields(form.current, PLAIN_FIELDS) }),
    applyState: (s) => {
      setLines(s.lines); setSupplierId(s.supplierId); setReceiveNow(s.receiveNow); setDiscountType(s.discountType); setDiscountValue(s.discountValue); setShipping(s.shipping); setOther(s.other);
      writeFields(form.current, s.fields);
    },
  });

  return (
    <form ref={form} action={formAction} data-hotkey-form className="contents">
      <EditorLayout backHref={id ? `/purchases/${id}` : "/purchases"} title={id ? "Edit purchase" : "New purchase"} subtitle={id ? "Status: ordered — stock moves when you receive" : "Save as ordered, then receive when goods arrive"} hints={[["F3", "Find product"], ["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        onMinimise={min.minimise} restored={min.restored}
        side={<>
          <SideSection title="Supplier">
            <Field label="Supplier" required error={err?.fieldErrors?.contactId}><Select name="contactId" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required autoFocus={!id} onBlur={checkBill}><option value="">— pick supplier —</option>{suppliers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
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
        <LineGrid kind="purchase" lines={lines} setLines={setLines} sym={sym} taxCats={taxCats}
          cols={{ unitPrice: true, taxMode: true, discount: true, tax: true, sellInc: true }}
          contactId={supplierId ? Number(supplierId) : null} makeLine={makeLine} makeCustom={makeCustom} autoFocus={!!id} />
      </EditorLayout>
    </form>
  );
}
