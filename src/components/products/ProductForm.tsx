"use client";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/toast";
import { productFormAction } from "@/lib/services/products";
import { Alert, Button, Card, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";

type Opts = Awaited<ReturnType<typeof import("@/lib/services/products").productFormOptions>>;
type Var = { id: number | null; name: string; sku: string; attributeValues: Record<string, string>; purchasePriceExc: string; sellPriceInc: string; barcode: string; groupPrices: Record<string, string>; ownPrice: boolean; ownStock: boolean; isFeatured: boolean };
const blankVar = (): Var => ({ id: null, name: "", sku: "", attributeValues: {}, purchasePriceExc: "", sellPriceInc: "", barcode: "", groupPrices: {}, ownPrice: true, ownStock: true, isFeatured: false });
/** A new variant of a single product follows the core item's price and stock until switched to its own. */
const blankVariant = (): Var => ({ ...blankVar(), ownPrice: false, ownStock: false });

export function ProductForm({ id, initial, opts }: { id: number | null; initial: (Record<string, unknown> & { variations?: Array<Record<string, unknown>> }) | null; opts: Opts }) {
  const [state, formAction, pending] = useActionState(productFormAction.bind(null, id), null);
  const router = useRouter();
  useEffect(() => { if (state?.ok) { toast(id ? "Product updated" : "Product created"); router.push(`/products/${state.data.id}`); } }, [state, router, id]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const v = (k: string) => (initial?.[k] == null ? "" : String(initial[k]));
  const b = (k: string) => Boolean(initial?.[k]);
  const [type, setType] = useState<string>(v("type") || "single");
  const [name, setName] = useState(v("name"));
  const [processing, setProcessing] = useState(b("requiresProcessing"));
  const [manageStock, setManageStock] = useState(initial ? b("manageStock") : true);
  const [stockFrom, setStockFrom] = useState(v("stockFromVariationId"));
  const [attrName, setAttrName] = useState<string>(initial?.variations?.[0] && Object.keys((initial.variations[0].attributeValues as Record<string, string>) ?? {})[0] || opts.attrs[0]?.name || "Size");
  const [vars, setVars] = useState<Var[]>(() => initial?.variations?.length ? initial.variations.map((x) => ({
    id: Number(x.id), name: String(x.name ?? ""), sku: String(x.sku ?? ""), attributeValues: (x.attributeValues as Record<string, string>) ?? {},
    purchasePriceExc: String(x.purchasePriceExc ?? ""), sellPriceInc: String(x.sellPriceInc ?? ""), barcode: String(x.barcode ?? ""), groupPrices: (x.groupPrices as Record<string, string>) ?? {},
    ownPrice: x.ownPrice !== false, ownStock: x.ownStock !== false, isFeatured: x.isFeatured === true,
  })) : [blankVar()]);
  const setVar = (i: number, patch: Partial<Var>) => setVars((vs) => vs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const topCats = opts.categories.filter((c) => !c.parentId), subCats = opts.categories.filter((c) => c.parentId);
  const fe = (k: string) => err?.fieldErrors?.[k];

  return (
    <form action={formAction} data-hotkey-form className="contents">
    <EditorLayout backHref={id ? `/products/${id}` : "/products"} title={id ? `Edit product` : "New product"} subtitle={id ? v("name") : "Item, prices and tax"} hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
      side={<>
        <SideSection title="Status">
          <Checkbox name="isActive" label="Active" defaultChecked={initial ? b("isActive") : true} />
          <Checkbox name="notForSelling" label="Not for selling (raw material)" defaultChecked={b("notForSelling")} />
          <Checkbox name="soldByWeight" label="Sold by weight (scale)" defaultChecked={b("soldByWeight")} />
        </SideSection>
        <SideSection title="Stock">
          <Field label="Stock comes from" hint="For cut / prepared items: selling this takes stock from the raw product's batches" error={fe("stockFromVariationId")}>
            <Select name="stockFromVariationId" value={stockFrom} onChange={(e) => setStockFrom(e.target.value)}>
              <option value="">This product&apos;s own stock</option>
              {opts.stockSources.filter((x) => x.productId !== id).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </Select>
          </Field>
          {stockFrom && <Field label="Raw quantity used per 1 sold" hint="1 = same weight; 1.25 = 1.25 kg raw for 1 kg sold (cleaning loss)" error={fe("stockFromFactor")}><Input type="number" step="any" min="0" name="stockFromFactor" defaultValue={v("stockFromFactor") || "1"} /></Field>}
          {!stockFrom && <Checkbox name="manageStock" label="Track stock for this product" checked={manageStock} onChange={(e) => setManageStock(e.target.checked)} />}
          {!stockFrom && manageStock && <>
            <div className="grid grid-cols-3 gap-2"><Field label="Alert at"><Input type="number" step="any" name="alertQuantity" defaultValue={v("alertQuantity")} /></Field><Field label="Reorder level"><Input type="number" step="any" name="reorderLevel" defaultValue={v("reorderLevel")} /></Field><Field label="Reorder qty"><Input type="number" step="any" name="reorderQuantity" defaultValue={v("reorderQuantity")} /></Field></div>
            <Checkbox name="trackBatches" label="Batch numbers on purchase" defaultChecked={b("trackBatches")} />
            <Checkbox name="trackExpiry" label="Expiry dates" defaultChecked={b("trackExpiry")} />
            <div className="grid grid-cols-2 gap-2"><Field label="Shelf life"><Input type="number" name="expiryPeriod" defaultValue={v("expiryPeriod")} /></Field><Field label="Unit"><Select name="expiryPeriodUnit" defaultValue={v("expiryPeriodUnit")}><option value="">—</option><option value="days">Days</option><option value="months">Months</option></Select></Field></div>
          </>}
        </SideSection>
        <SideSection title="Kitchen / cutting">
          <Checkbox name="requiresProcessing" label="Goes through a cutting/kitchen station" checked={processing} onChange={(e) => setProcessing(e.target.checked)} />
          {processing && <>
            <div className="grid grid-cols-2 gap-2"><Field label="Process"><Select name="processingType" defaultValue={v("processingType") || "cutting"}><option value="cutting">Cutting</option><option value="cooking">Cooking</option><option value="packing">Packing</option></Select></Field><Field label="Prep time (min)"><Input type="number" name="preparationTimeMinutes" defaultValue={v("preparationTimeMinutes")} /></Field></div>
            <Field label="Default kitchen station"><Select name="processingStationId" defaultValue={v("processingStationId")}><option value="">Auto-resolve</option>{opts.stations?.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}</Select></Field>
            <Checkbox name="qtyEditableInKitchen" label="Station enters actual quantity (weigh-and-bill)" defaultChecked={initial ? b("qtyEditableInKitchen") : true} />
            <div className="grid grid-cols-2 gap-2"><Field label="Tolerance %" hint="Beyond this a supervisor confirms"><Input type="number" step="any" name="kitchenQtyTolerancePercent" defaultValue={v("kitchenQtyTolerancePercent") || "20"} /></Field><Field label="Packing charge"><Input type="number" step="any" name="packingCharge" defaultValue={v("packingCharge")} /></Field></div>
          </>}
        </SideSection>
      </>}
      footer={<div className="grid grid-cols-5 gap-2"><LinkButton href={id ? `/products/${id}` : "/products"} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={pending} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : id ? "Save changes" : "Create product"}</Button></div>}>
      {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
      <div className="flex flex-col gap-3">
        <Card className="flex flex-col gap-3">
          <h2 className="font-bold">Basics</h2>
          <div className="grid grid-cols-[1fr_180px] gap-3">
            <Field label="Product name" required error={fe("name")}><Input name="name" defaultValue={v("name")} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
            <Field label="SKU" hint="Auto if blank" error={fe("sku")}><Input name="sku" defaultValue={v("sku")} /></Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Type"><Select name="type" value={type} onChange={(e) => setType(e.target.value)}><option value="single">Single</option><option value="variable">Variable (sizes / colours)</option></Select></Field>
            <Field label="Unit" required error={fe("unitId")}><Select name="unitId" defaultValue={v("unitId")} required><option value="">—</option>{opts.units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.shortName})</option>)}</Select></Field>
            <Field label="Ordered in" hint="For weighed items ordered by count"><Select name="orderUnit" defaultValue={v("orderUnit")}><option value="">Same as unit</option><option value="pcs">Pieces</option><option value="half">Half</option><option value="quarter">Quarter</option></Select></Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Category"><Select name="categoryId" defaultValue={v("categoryId")}><option value="">—</option>{topCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Sub-category"><Select name="subCategoryId" defaultValue={v("subCategoryId")}><option value="">—</option>{subCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Brand"><Select name="brandId" defaultValue={v("brandId")}><option value="">—</option>{opts.brands.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Tax category"><Select name="taxCategoryId" defaultValue={v("taxCategoryId")}><option value="">No tax</option>{opts.taxCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Entered prices are"><Select name="taxMode" defaultValue={v("taxMode") || "inclusive"}><option value="inclusive">Inclusive of tax</option><option value="exclusive">Exclusive of tax</option></Select></Field>
            <Field label="HSN code"><Input name="hsnCode" defaultValue={v("hsnCode")} /></Field>
          </div>
          <Field label="Description"><Textarea name="description" defaultValue={v("description")} rows={2} /></Field>
        </Card>

        <Card className="flex flex-col gap-3">
          <div className="flex items-center justify-between"><h2 className="font-bold">{type === "single" ? "Prices" : "Variations & prices"}</h2>
            {type === "variable" && <div className="flex items-center gap-2 text-sm">Attribute <Select className="!w-40" value={attrName} onChange={(e) => setAttrName(e.target.value)}>{opts.attrs.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}{!opts.attrs.length && <option value="Size">Size</option>}</Select><Button type="button" variant="secondary" onClick={() => setVars((x) => [...x, blankVar()])}>+ Add variation</Button></div>}
          </div>
          {fe("variations") && <Alert>{fe("variations")!.join(", ")}</Alert>}
          <div className="overflow-x-auto">
            <table className="dt">
              <thead><tr>
                <th className="w-8 py-1 pr-1" title="Featured on the POS">★</th>
                {type === "variable" && <th className="py-1 pr-2">{attrName}</th>}
                <th className="py-1 pr-2">SKU</th><th className="py-1 pr-2">Barcode</th><th className="py-1 pr-2 text-right">Purchase (exc)</th><th className="py-1 pr-2 text-right">Sell (inc)</th>
                {opts.priceGroups.map((g) => <th key={g.id} className="py-1 pr-2 text-right">{g.name}</th>)}{type === "variable" && <th />}
              </tr></thead>
              <tbody>
                {(type === "variable" ? vars : vars.slice(0, 1)).map((x, i) => (
                  <tr key={i} className="border-t border-line-soft">
                    <td className="py-1 pr-1"><FeaturedStar on={x.isFeatured} name={`variations[${i}].isFeatured`} onToggle={() => setVar(i, { isFeatured: !x.isFeatured })} /></td>
                    {type === "variable" ? <td className="py-1 pr-2"><Input name={`variations[${i}].attributeValues[${attrName}]`} value={x.attributeValues[attrName] ?? ""} onChange={(e) => setVar(i, { attributeValues: { [attrName]: e.target.value }, name: e.target.value })} placeholder="XL" /><input type="hidden" name={`variations[${i}].name`} value={x.name} /></td> : null}
                    <td className="py-1 pr-2"><input type="hidden" name={`variations[${i}].id`} value={x.id ?? ""} />{type !== "variable" && <input type="hidden" name={`variations[${i}].name`} value="DEFAULT" />}<input type="hidden" name={`variations[${i}].ownPrice`} value="true" /><input type="hidden" name={`variations[${i}].ownStock`} value="true" /><Input name={`variations[${i}].sku`} value={x.sku} onChange={(e) => setVar(i, { sku: e.target.value })} placeholder="auto" /></td>
                    <td className="py-1 pr-2"><Input name={`variations[${i}].barcode`} value={x.barcode} onChange={(e) => setVar(i, { barcode: e.target.value })} /></td>
                    <td className="py-1 pr-2"><Input type="number" step="any" inputMode="decimal" className="text-right" name={`variations[${i}].purchasePriceExc`} value={x.purchasePriceExc} onChange={(e) => setVar(i, { purchasePriceExc: e.target.value })} /></td>
                    <td className="py-1 pr-2"><Input type="number" step="any" inputMode="decimal" className="text-right" name={`variations[${i}].sellPriceInc`} value={x.sellPriceInc} onChange={(e) => setVar(i, { sellPriceInc: e.target.value })} /></td>
                    {opts.priceGroups.map((g) => <td key={g.id} className="py-1 pr-2"><Input type="number" step="any" inputMode="decimal" className="text-right" name={`variations[${i}].groupPrices[${g.id}]`} value={x.groupPrices[String(g.id)] ?? ""} onChange={(e) => setVar(i, { groupPrices: { ...x.groupPrices, [String(g.id)]: e.target.value } })} placeholder="default" /></td>)}
                    {type === "variable" && <td className="py-1"><button type="button" className="px-2 text-red-700" onClick={() => setVars((vs) => vs.filter((_, j) => j !== i))} disabled={vars.length === 1}>✕</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11.5px] text-ink-soft">Selling prices include tax. Price-group columns override the default sell price for customers on that group. ★ = featured: shown on the POS Featured tab.</p>
        </Card>

        {type === "single" && (
          <VariantsCard vars={vars} setVars={setVars} setVar={setVar} opts={opts} productName={name} stockShared={!stockFrom && manageStock} />
        )}
      </div>

    </EditorLayout>
    </form>
  );
}

/**
 * Variants of a single product (modules/products.md §Variants): "Broiler" → "Alpha", "Shawai". Sold as "Broiler - Alpha";
 * the cashier can still sell plain "Broiler". Each variant uses the main price / stock unless switched to its own.
 * Rows are vars[1..]; vars[0] is the core item priced in the card above.
 */
function VariantsCard({ vars, setVars, setVar, opts, productName, stockShared }: {
  vars: Var[]; setVars: (f: (v: Var[]) => Var[]) => void; setVar: (i: number, p: Partial<Var>) => void; opts: Opts; productName: string; stockShared: boolean;
}) {
  const variants = vars.slice(1);
  const core = vars[0];
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-bold">Variants <span className="text-[12px] font-normal text-ink-soft">(optional)</span></h2>
          <p className="text-[12px] text-ink-soft">Types of the same item, e.g. Alpha, Shawai. Billed as <b className="text-ink">{productName || "Product"} - Alpha</b>; the main item can still be sold on its own. By default a variant uses the main price and stock.</p>
        </div>
        <Button type="button" variant="secondary" onClick={() => setVars((x) => [...x, blankVariant()])}>+ Add variant</Button>
      </div>
      {variants.length > 0 && (
        <div className="flex flex-col divide-y divide-line-soft rounded-md border border-line">
          {variants.map((x, j) => {
            const i = j + 1;
            return (
              <div key={x.id ?? `new-${i}`} className="flex flex-col gap-2 p-2.5">
                <input type="hidden" name={`variations[${i}].id`} value={x.id ?? ""} />
                <input type="hidden" name={`variations[${i}].ownPrice`} value={String(x.ownPrice)} />
                <input type="hidden" name={`variations[${i}].ownStock`} value={String(x.ownStock)} />
                <div className="flex flex-wrap items-end gap-2">
                  <div className="mb-1"><FeaturedStar on={x.isFeatured} name={`variations[${i}].isFeatured`} onToggle={() => setVar(i, { isFeatured: !x.isFeatured })} /></div>
                  <div className="min-w-[150px] flex-1"><Field label="Variant name"><Input name={`variations[${i}].name`} value={x.name} onChange={(e) => setVar(i, { name: e.target.value })} placeholder="Alpha" required /></Field></div>
                  <div className="w-32"><Field label="SKU"><Input name={`variations[${i}].sku`} value={x.sku} onChange={(e) => setVar(i, { sku: e.target.value })} placeholder="auto" /></Field></div>
                  <div className="w-32"><Field label="Barcode"><Input name={`variations[${i}].barcode`} value={x.barcode} onChange={(e) => setVar(i, { barcode: e.target.value })} /></Field></div>
                  <button type="button" title="Remove variant" className="mb-1 h-8 rounded px-2 text-red-700 hover:bg-red-50" onClick={() => setVars((vs) => vs.filter((_, k) => k !== i))}>✕</button>
                </div>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <Checkbox label="Own price" checked={x.ownPrice} onChange={(e) => setVar(i, e.target.checked
                    ? { ownPrice: true, sellPriceInc: x.sellPriceInc || core?.sellPriceInc || "", purchasePriceExc: x.purchasePriceExc || core?.purchasePriceExc || "", groupPrices: Object.keys(x.groupPrices).length ? x.groupPrices : { ...(core?.groupPrices ?? {}) } }
                    : { ownPrice: false })} />
                  {stockShared && <Checkbox label="Own stock" checked={x.ownStock} onChange={(e) => setVar(i, { ownStock: e.target.checked })} />}
                  <span className="text-[11.5px] text-ink-soft">
                    {x.ownPrice ? "Priced separately" : `Uses main price${core?.sellPriceInc ? ` (${Number(core.sellPriceInc)})` : ""}`}
                    {stockShared ? (x.ownStock ? " · keeps its own stock (buy / count it separately)" : " · sells from the main stock") : ""}
                  </span>
                </div>
                {x.ownPrice && (
                  <div className="flex flex-wrap gap-2">
                    <Field label="Purchase (exc)"><Input type="number" step="any" inputMode="decimal" className="!w-28 text-right" name={`variations[${i}].purchasePriceExc`} value={x.purchasePriceExc} onChange={(e) => setVar(i, { purchasePriceExc: e.target.value })} /></Field>
                    <Field label="Sell (inc)"><Input type="number" step="any" inputMode="decimal" className="!w-28 text-right" name={`variations[${i}].sellPriceInc`} value={x.sellPriceInc} onChange={(e) => setVar(i, { sellPriceInc: e.target.value })} /></Field>
                    {opts.priceGroups.map((g) => <Field key={g.id} label={g.name}><Input type="number" step="any" inputMode="decimal" className="!w-28 text-right" name={`variations[${i}].groupPrices[${g.id}]`} value={x.groupPrices[String(g.id)] ?? ""} onChange={(e) => setVar(i, { groupPrices: { ...x.groupPrices, [String(g.id)]: e.target.value } })} placeholder="default" /></Field>)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

/** ★ toggle: a featured item (core or variant) shows on the POS Featured tab, which the POS opens on. */
function FeaturedStar({ on, name, onToggle }: { on: boolean; name: string; onToggle: () => void }) {
  return (
    <>
      <input type="hidden" name={name} value={String(on)} />
      <button type="button" onClick={onToggle} aria-pressed={on} title={on ? "Featured on the POS — click to remove" : "Feature on the POS"}
        className={`flex h-8 w-8 items-center justify-center rounded-md border text-[17px] leading-none transition ${on ? "border-amber-300 bg-amber-50 text-amber-500" : "border-line text-zinc-300 hover:text-amber-400"}`}>
        {on ? "★" : "☆"}
      </button>
    </>
  );
}
