"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Modal } from "@/components/ui/Modal";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { createProduct, quickProductDetails, saveQuickProduct } from "@/lib/services/products";
import { scanLineAction } from "@/lib/services/purchases";
import { lookupBarcodeAction, quickProductOptionsAction, type BarcodeLookup } from "@/lib/services/barcode-lookup";
import { matchCategory, pieceUnit } from "@/lib/barcode/lookup";
import type { PickedVariation } from "@/components/documents/ProductPicker";

type Opts = Extract<Awaited<ReturnType<typeof quickProductOptionsAction>>, { ok: true }>["data"];

/**
 * A scanned code that no item has (modules/products.md §Barcode lookup, §Scan to add): add the product here without
 * leaving the purchase / sale / repair. The code is looked up in the free product lists and fills what they know; the
 * user checks it, types the cost and selling price, and Save makes the product (the same `createProduct` as the product
 * form, stock tracked, the code as its barcode) and hands the new item back for the line.
 * With `productId` it is the line's "Add details" window instead: the product a scan made in the background, opened to
 * fill in what the lists couldn't (price, cost, tax, unit…) — saved with `saveQuickProduct`.
 */
export function QuickProductModal({ code = "", productId, kind = "purchase", prefill, onClose, onCreated, onSaved }: {
  code?: string; productId?: number;
  /** which line a new product goes on (its rate: cost for a purchase, price for a sale) */ kind?: "purchase" | "sale";
  /** what the line already says — fills a blank cost / price */ prefill?: { cost?: string; price?: string };
  onClose: () => void; onCreated?: (v: PickedVariation) => void;
  onSaved?: (r: { productId: number; name: string; cost: string; price: string }) => void;
}) {
  const edit = productId != null;
  const [opts, setOpts] = useState<Opts | null>(null);
  const [look, setLook] = useState<BarcodeLookup | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [err, setErr] = useState<{ message: string; fields: Record<string, string[] | undefined> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: "", unitId: "", brandId: "", newBrand: "", categoryId: "", subCategoryId: "", taxCategoryId: "", cost: "", price: "", description: "", imageUrl: "", barcodeType: "C128" });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const blank = (v: string | undefined) => !v || !(Number(v) > 0);

  useEffect(() => {
    let live = true;
    if (edit) {
      void Promise.all([quickProductOptionsAction({}), quickProductDetails(productId)]).then(([o, d]) => {
        if (!live) return;
        if (!o.ok) { setFatal(o.error.message); return; }
        if (!d.ok) { setFatal(d.error.message); return; }
        const p = d.data; const id = (v: number | null) => (v ? String(v) : "");
        setOpts(o.data);
        setF((x) => ({ ...x, name: p.name, unitId: id(p.unitId), brandId: id(p.brandId), categoryId: id(p.categoryId), subCategoryId: id(p.subCategoryId), taxCategoryId: id(p.taxCategoryId), imageUrl: p.imageUrl ?? "",
          cost: blank(p.cost) && !blank(prefill?.cost) ? prefill!.cost! : p.cost === "0" ? "" : p.cost,
          price: blank(p.price) && !blank(prefill?.price) ? prefill!.price! : p.price === "0" ? "" : p.price }));
      });
      return () => { live = false; };
    }
    void Promise.all([quickProductOptionsAction({}), lookupBarcodeAction({ code })]).then(([o, l]) => {
      if (!live) return;
      if (!o.ok) { setFatal(o.error.message); return; }
      const u = pieceUnit(o.data.units);
      const patch: Partial<typeof f> = { unitId: u ? String(u.id) : "", cost: prefill?.cost && !blank(prefill.cost) ? prefill.cost : "", price: prefill?.price && !blank(prefill.price) ? prefill.price : "" };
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per code / product
  }, [code, productId]);

  const save = async () => {
    setBusy(true); setErr(null);
    if (edit) {
      const r = await saveQuickProduct({ productId, name: f.name, unitId: f.unitId, brandId: f.brandId === "new" ? "" : f.brandId, brandName: f.brandId === "new" ? f.newBrand : "",
        categoryId: f.categoryId, subCategoryId: f.subCategoryId, taxCategoryId: f.taxCategoryId, cost: f.cost, price: f.price });
      setBusy(false);
      if (!r.ok) { setErr({ message: r.error.message, fields: r.error.fieldErrors ?? {} }); return; }
      onSaved?.({ productId, name: f.name, cost: f.cost, price: f.price });
      return;
    }
    const r = await createProduct({
      name: f.name, type: "single", unitId: f.unitId, brandId: f.brandId === "new" ? "" : f.brandId, brandName: f.brandId === "new" ? f.newBrand : "",
      categoryId: f.categoryId, subCategoryId: f.subCategoryId, taxCategoryId: f.taxCategoryId, taxMode: "inclusive", barcodeType: f.barcodeType,
      description: f.description, imageUrl: f.imageUrl, manageStock: true, isActive: true, stockFromFactor: 1,
      variations: [{ name: "DEFAULT", barcode: code, purchasePriceExc: f.cost, sellPriceInc: f.price, ownPrice: true, ownStock: true }],
    });
    if (!r.ok) { setBusy(false); setErr({ message: r.error.message, fields: r.error.fieldErrors ?? {} }); return; }
    onSaved?.({ productId: r.data.id, name: f.name, cost: f.cost, price: f.price });
    if (!onCreated) { setBusy(false); return; }
    // the new item, shaped like any other scanned line (its cost, tax, unit)
    const hit = await scanLineAction(code, { kind }).catch(() => null);
    setBusy(false);
    if (hit && "variation" in hit) onCreated(hit.variation as PickedVariation);
    else { setErr({ message: `The product was saved, but couldn't be added to this ${kind} — scan it again.`, fields: {} }); }
  };

  const fe = (k: string) => err?.fields[k];
  const top = opts?.categories.filter((c) => !c.parentId) ?? [];
  const subs = opts?.categories.filter((c) => c.parentId && (!f.categoryId || String(c.parentId) === f.categoryId)) ?? [];

  // Opened from inside the purchase form: portalled so its inputs are not in that form (Enter would send the purchase),
  // and its submit stops here (React events still bubble through a portal to the purchase form's onSubmit).
  return createPortal(
    <Modal title={edit ? "Product details" : "New product from a barcode"} onClose={onClose} width="w-[620px]" top>
      {fatal ? <Alert>{fatal}</Alert> : !opts ? <p className="py-6 text-center text-[14px] text-ink-soft">{edit ? "Loading…" : `Looking up ${code}…`}</p> : (
        <form onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void save(); }} className="flex flex-col gap-3">
          {edit ? <EditNote imageUrl={f.imageUrl} /> : <LookupNote code={code} look={look} />}
          {err && <Alert>{err.message}</Alert>}
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2"><Field label="Product name" required error={fe("name")}><Input value={f.name} onChange={(e) => set({ name: e.target.value })} required autoFocus={!edit && look?.status !== "found"} /></Field></div>
            <Field label="Unit" required error={fe("unitId")}><Select value={f.unitId} onChange={(e) => set({ unitId: e.target.value })} required><option value="">Choose a unit</option>{opts.units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.shortName})</option>)}</Select></Field>
            <Field label="Brand" hint={f.brandId === "new" ? "New — added when you save" : undefined} error={fe("brandId")}><Select value={f.brandId} onChange={(e) => set({ brandId: e.target.value })}><option value="">No brand</option>{f.newBrand && <option value="new">{f.newBrand} (new)</option>}{opts.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
            <Field label="Category" error={fe("categoryId")}><Select value={f.categoryId} onChange={(e) => set({ categoryId: e.target.value, subCategoryId: "" })}><option value="">No category</option>{top.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Sub-category"><Select value={f.subCategoryId} onChange={(e) => set({ subCategoryId: e.target.value })}><option value="">None</option>{subs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            {opts.showCost && <Field label="Purchase cost" hint="What you pay, before tax" error={fe("variations.0.purchasePriceExc") ?? fe("cost")}><Input type="number" step="any" min="0" inputMode="decimal" value={f.cost} onChange={(e) => set({ cost: e.target.value })} placeholder="0.00" autoFocus={edit || look?.status === "found"} /></Field>}
            <Field label="Selling price" required={!edit} hint="With tax" error={fe("variations.0.sellPriceInc") ?? fe("price")}><Input type="number" step="any" min="0" inputMode="decimal" value={f.price} onChange={(e) => set({ price: e.target.value })} required={!edit} placeholder="0.00" autoFocus={edit && !opts.showCost} /></Field>
            {opts.taxCats.length > 0 && <Field label="Tax" error={fe("taxCategoryId")}><Select value={f.taxCategoryId} onChange={(e) => set({ taxCategoryId: e.target.value })}><option value="">None</option>{opts.taxCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : edit ? "Update product" : `Save and add to ${kind}`}</Button>
          </div>
        </form>
      )}
    </Modal>,
    document.body,
  );
}

function EditNote({ imageUrl }: { imageUrl: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg bg-zebra px-3 py-2 text-[14px] text-ink-soft">
      {imageUrl && <img src={imageUrl} alt="" className="h-11 w-11 shrink-0 rounded-md border border-line-soft bg-white object-contain" />}
      <span>Added from its barcode. Fill in only what you need — Update saves it on the product.</span>
    </div>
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
