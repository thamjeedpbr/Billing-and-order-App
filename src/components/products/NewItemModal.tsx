"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Modal } from "@/components/ui/Modal";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { createProduct } from "@/lib/services/products";
import { purchaseLineProductAction } from "@/lib/services/purchases";
import { quickProductOptionsAction } from "@/lib/services/barcode-lookup";
import { pieceUnit } from "@/lib/barcode/lookup";
import type { PickedVariation } from "@/components/documents/ProductPicker";

type Opts = Extract<Awaited<ReturnType<typeof quickProductOptionsAction>>, { ok: true }>["data"];
export type NewItem = { variation: PickedVariation; cost: string; taxCategoryId: string };

/**
 * A name typed on a purchase that no product has (modules/purchases.md §New product from a purchase): the few details a
 * product needs, with the name, cost and tax the line already has. Saved with the product form's own `createProduct`,
 * stock tracked, so the purchase brings its stock in. A scanned barcode has its own window (QuickProductModal).
 */
export function NewItemModal({ name, cost, taxCategoryId, onClose, onCreated }: {
  name: string; /** before tax, "" = not typed yet */ cost: string; taxCategoryId: string; onClose: () => void; onCreated: (item: NewItem) => void;
}) {
  const [opts, setOpts] = useState<Opts | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [err, setErr] = useState<{ message: string; fields: Record<string, string[] | undefined> } | null>(null);
  const [busy, setBusy] = useState(false);
  /** the product is saved but its line couldn't be read back: saving again must not make a second one */
  const [savedId, setSavedId] = useState<number | null>(null);
  const [f, setF] = useState({ name, unitId: "", cost, price: "", taxCategoryId });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));

  useEffect(() => {
    let live = true;
    void quickProductOptionsAction({}).then((o) => {
      if (!live) return;
      if (!o.ok) { setFatal(o.error.message); return; }
      const u = pieceUnit(o.data.units);
      setOpts(o.data); setF((x) => ({ ...x, unitId: x.unitId || (u ? String(u.id) : "") }));
    }, () => { if (live) setFatal("Could not load the units. Close this and try again."); });
    return () => { live = false; };
  }, []);

  const save = async () => {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      let id = savedId;
      if (id == null) {
        const r = await createProduct({ name: f.name, type: "single", unitId: f.unitId, taxCategoryId: f.taxCategoryId, taxMode: "inclusive", manageStock: true, isActive: true, stockFromFactor: 1,
          variations: [{ name: "DEFAULT", purchasePriceExc: f.cost, sellPriceInc: f.price, ownPrice: true, ownStock: true }] });
        if (!r.ok) { setErr({ message: r.error.message, fields: r.error.fieldErrors ?? {} }); return; }
        id = r.data.id; setSavedId(id);
      }
      const variation = await purchaseLineProductAction(id);
      if (!variation) { setErr({ message: "The product is saved, but could not be put on this purchase. Close this and pick it from the list.", fields: {} }); return; }
      onCreated({ variation, cost: f.cost, taxCategoryId: f.taxCategoryId });
    } catch { setErr({ message: "Could not reach the server. Try again.", fields: {} }); }
    finally { setBusy(false); }
  };
  const fe = (k: string) => err?.fields[k];

  // portalled, and its submit stops here: it opens inside the purchase form (as QuickProductModal does)
  return createPortal(
    <Modal title="New product" onClose={onClose} width="w-[480px]" top>
      {/* the fields are there at once, before the units have loaded: else what is typed next lands in the purchase behind */}
      {fatal ? <Alert>{fatal}</Alert> : (
        <form method="post" /* not a page change: NavigationProgress shows its bar for GET forms */ onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void save(); }} className="flex flex-col gap-3">
          {err && <Alert>{err.message}</Alert>}
          <fieldset disabled={savedId != null} className="grid grid-cols-2 gap-3">
            <div className="col-span-2"><Field label="Product name" required error={fe("name")}><Input value={f.name} onChange={(e) => set({ name: e.target.value })} required /></Field></div>
            <Field label="Cost" hint="Each, before tax"><Input type="number" step="any" min="0" inputMode="decimal" value={f.cost} onChange={(e) => set({ cost: e.target.value })} placeholder="0.00" autoFocus={!(Number(cost) > 0)} /></Field>
            <Field label="Selling price" required hint="Each, with tax" error={fe("variations.0.sellPriceInc")}><Input type="number" step="any" min="0" inputMode="decimal" value={f.price} onChange={(e) => set({ price: e.target.value })} required placeholder="0.00" autoFocus={Number(cost) > 0} /></Field>
            <Field label="Unit" required error={fe("unitId")}><Select value={f.unitId} onChange={(e) => set({ unitId: e.target.value })} required><option value="">{opts ? "Choose a unit" : "Loading…"}</option>{opts?.units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.shortName})</option>)}</Select></Field>
            {(!opts || opts.taxCats.length > 0) && <Field label="Tax" error={fe("taxCategoryId")}><Select value={f.taxCategoryId} onChange={(e) => set({ taxCategoryId: e.target.value })}><option value="">{opts ? "No tax" : "Loading…"}</option>{opts?.taxCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
          </fieldset>
          <p className="text-[12.5px] text-ink-soft">Its stock is counted from this purchase on. Add a category, barcode or picture later in Products.</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !opts}>{busy ? "Saving…" : savedId != null ? "Try again" : "Save and add"}</Button>
          </div>
        </form>
      )}
    </Modal>,
    document.body,
  );
}
