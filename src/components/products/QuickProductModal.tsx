"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Modal } from "@/components/ui/Modal";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { createProduct } from "@/lib/services/products";
import { scanLineAction } from "@/lib/services/purchases";
import { lookupBarcodeAction, quickProductOptionsAction, type BarcodeLookup } from "@/lib/services/barcode-lookup";
import { matchCategory } from "@/lib/barcode/lookup";
import type { PickedVariation } from "@/components/documents/ProductPicker";

type Opts = Extract<Awaited<ReturnType<typeof quickProductOptionsAction>>, { ok: true }>["data"];

/**
 * A scanned code on a purchase that no item has (modules/products.md §Barcode lookup): add the product here without
 * leaving the purchase. The code is looked up in the free product lists and fills what they know; the user checks it,
 * types the cost and selling price, and Save makes the product (the same `createProduct` as the product form, stock
 * tracked, the code as its barcode) and hands the new item back for the purchase line.
 */
export function QuickProductModal({ code, onClose, onCreated }: { code: string; onClose: () => void; onCreated: (v: PickedVariation) => void }) {
  const [opts, setOpts] = useState<Opts | null>(null);
  const [look, setLook] = useState<BarcodeLookup | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [err, setErr] = useState<{ message: string; fields: Record<string, string[] | undefined> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: "", unitId: "", brandId: "", newBrand: "", categoryId: "", subCategoryId: "", taxCategoryId: "", cost: "", price: "", description: "", imageUrl: "", barcodeType: "C128" });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));

  useEffect(() => {
    let live = true;
    void Promise.all([quickProductOptionsAction({}), lookupBarcodeAction({ code })]).then(([o, l]) => {
      if (!live) return;
      if (!o.ok) { setFatal(o.error.message); return; }
      const u = o.data.units.find((x) => /^(pcs?|pieces?|nos?|ea|each)$/i.test(x.shortName) || /^(pcs?|pieces?|nos?)$/i.test(x.name)) ?? (o.data.units.length === 1 ? o.data.units[0] : undefined);
      const patch: Partial<typeof f> = { unitId: u ? String(u.id) : "" };
      if (l.ok) {
        setLook(l.data);
        if (l.data.status === "not_found") patch.barcodeType = l.data.kind;
        if (l.data.status === "found") {
          const i = l.data.info;
          patch.name = i.name; patch.description = i.description ?? ""; patch.imageUrl = i.imageUrl ?? ""; patch.barcodeType = i.kind;
          const b = i.brand ? o.data.brands.find((x) => x.name.trim().toLowerCase() === i.brand!.toLowerCase()) : undefined;
          if (b) patch.brandId = String(b.id); else if (i.brand && o.data.canAddBrand) { patch.brandId = "new"; patch.newBrand = i.brand; }
          const m = matchCategory(o.data.categories, i.categories);
          patch.categoryId = m.categoryId ? String(m.categoryId) : ""; patch.subCategoryId = m.subCategoryId ? String(m.subCategoryId) : "";
        }
      }
      setOpts(o.data); setF((x) => ({ ...x, ...patch }));
    });
    return () => { live = false; };
  }, [code]);

  const save = async () => {
    setBusy(true); setErr(null);
    const r = await createProduct({
      name: f.name, type: "single", unitId: f.unitId, brandId: f.brandId === "new" ? "" : f.brandId, brandName: f.brandId === "new" ? f.newBrand : "",
      categoryId: f.categoryId, subCategoryId: f.subCategoryId, taxCategoryId: f.taxCategoryId, taxMode: "inclusive", barcodeType: f.barcodeType,
      description: f.description, imageUrl: f.imageUrl, manageStock: true, isActive: true, stockFromFactor: 1,
      variations: [{ name: "DEFAULT", barcode: code, purchasePriceExc: f.cost, sellPriceInc: f.price, ownPrice: true, ownStock: true }],
    });
    if (!r.ok) { setBusy(false); setErr({ message: r.error.message, fields: r.error.fieldErrors ?? {} }); return; }
    // the new item, shaped like any other scanned line (its cost, tax, unit)
    const hit = await scanLineAction(code, { kind: "purchase" }).catch(() => null);
    setBusy(false);
    if (hit && "variation" in hit) onCreated(hit.variation as PickedVariation);
    else { setErr({ message: "The product was saved, but couldn't be added to this purchase — scan it again.", fields: {} }); }
  };

  const fe = (k: string) => err?.fields[k];
  const top = opts?.categories.filter((c) => !c.parentId) ?? [];
  const subs = opts?.categories.filter((c) => c.parentId && (!f.categoryId || String(c.parentId) === f.categoryId)) ?? [];

  // Opened from inside the purchase form: portalled so its inputs are not in that form (Enter would send the purchase),
  // and its submit stops here (React events still bubble through a portal to the purchase form's onSubmit).
  return createPortal(
    <Modal title="New product from a barcode" onClose={onClose} width="w-[620px]" top>
      {fatal ? <Alert>{fatal}</Alert> : !opts ? <p className="py-6 text-center text-[14px] text-ink-soft">Looking up {code}…</p> : (
        <form onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void save(); }} className="flex flex-col gap-3">
          <LookupNote code={code} look={look} />
          {err && <Alert>{err.message}</Alert>}
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2"><Field label="Product name" required error={fe("name")}><Input value={f.name} onChange={(e) => set({ name: e.target.value })} required autoFocus={look?.status !== "found"} /></Field></div>
            <Field label="Unit" required error={fe("unitId")}><Select value={f.unitId} onChange={(e) => set({ unitId: e.target.value })} required><option value="">Choose a unit</option>{opts.units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.shortName})</option>)}</Select></Field>
            <Field label="Brand" hint={f.brandId === "new" ? "New — added when you save" : undefined} error={fe("brandId")}><Select value={f.brandId} onChange={(e) => set({ brandId: e.target.value })}><option value="">No brand</option>{f.newBrand && <option value="new">{f.newBrand} (new)</option>}{opts.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
            <Field label="Category" error={fe("categoryId")}><Select value={f.categoryId} onChange={(e) => set({ categoryId: e.target.value, subCategoryId: "" })}><option value="">No category</option>{top.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Sub-category"><Select value={f.subCategoryId} onChange={(e) => set({ subCategoryId: e.target.value })}><option value="">None</option>{subs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            {opts.showCost && <Field label="Purchase cost" hint="What you pay, before tax" error={fe("variations.0.purchasePriceExc")}><Input type="number" step="any" min="0" inputMode="decimal" value={f.cost} onChange={(e) => set({ cost: e.target.value })} placeholder="0.00" autoFocus={look?.status === "found"} /></Field>}
            <Field label="Selling price" required hint="With tax" error={fe("variations.0.sellPriceInc")}><Input type="number" step="any" min="0" inputMode="decimal" value={f.price} onChange={(e) => set({ price: e.target.value })} required placeholder="0.00" /></Field>
            {opts.taxCats.length > 0 && <Field label="Tax" error={fe("taxCategoryId")}><Select value={f.taxCategoryId} onChange={(e) => set({ taxCategoryId: e.target.value })}><option value="">None</option>{opts.taxCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save and add to purchase"}</Button>
          </div>
        </form>
      )}
    </Modal>,
    document.body,
  );
}

function LookupNote({ code, look }: { code: string; look: BarcodeLookup | null }) {
  const box = "flex items-center gap-3 rounded-lg bg-zebra px-3 py-2 text-[14px] text-ink-soft";
  const codeTag = <span className="font-mono text-ink">{code}</span>;
  if (look?.status === "found") {
    const i = look.info;
    return (
      <div className="flex items-center gap-3 rounded-lg bg-brand-soft px-3 py-2 text-[14px] text-ink">
        {i.imageUrl && <img src={i.imageUrl} alt="" className="h-11 w-11 shrink-0 rounded-md border border-line-soft bg-white object-contain" />}
        <span>Barcode {codeTag} — found in {i.source}. Check the details and add the price.</span>
      </div>
    );
  }
  if (look?.status === "in_use") return <div className={box}>Barcode {codeTag} is already on {look.product}.</div>;
  if (look?.status === "unavailable") return <div className={box}>Barcode {codeTag} — couldn&apos;t reach the product lists just now. Fill in the details; the barcode is saved on the product.</div>;
  return <div className={box}>Barcode {codeTag} — not in the free product lists. Fill in the details; the barcode is saved on the product.</div>;
}
