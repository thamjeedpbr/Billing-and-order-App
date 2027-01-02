"use client";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/components/ui/toast";
import { productFormAction } from "@/lib/services/products";
import { Alert, Button, Card, Checkbox, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { AsyncSelect } from "@/components/ui/AsyncSelect";
import { useMinimisable } from "@/components/ui/useMinimisable";
import { Icon } from "@/components/shell/icons";
import { LabelBarcodeField } from "./LabelBarcodeField";
import { BarcodeScanCard } from "./BarcodeScanCard";
import { ProductPicture } from "./ProductPicture";
import { matchCategory, type BarcodeInfo, type GtinKind } from "@/lib/barcode/lookup";
import { useTaxWords } from "@/components/phone/CountryContext";
import { ARABIC_COUNTRIES } from "@/lib/tax-system";

type Opts = Awaited<ReturnType<typeof import("@/lib/services/products").productFormOptions>> & { /** edit: received purchases that never went into stock (tracking was off) */ pastReceipts?: { purchases: number; qty: string }; /** edit on the website: a picture can be uploaded */ pictures?: boolean };
type Initial = (Record<string, unknown> & { variations?: Array<Record<string, unknown>> }) | null;
type Var = { id: number | null; name: string; sku: string; attributeValues: Record<string, string>; purchasePriceExc: string; sellPriceInc: string; barcode: string; groupPrices: Record<string, string>; ownPrice: boolean; ownStock: boolean; isFeatured: boolean };
/** a stored price as a person types it: "8900.0000" → "8900", "12.5000" → "12.5" */
const plain = (v: unknown) => String(v ?? "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
const blankVar = (): Var => ({ id: null, name: "", sku: "", attributeValues: {}, purchasePriceExc: "", sellPriceInc: "", barcode: "", groupPrices: {}, ownPrice: true, ownStock: true, isFeatured: false });
/** A new variant of a single product follows the core item's price and stock until switched to its own. */
const blankVariant = (): Var => ({ ...blankVar(), ownPrice: false, ownStock: false });

/**
 * Question 2, "How do you sell it?", drives two existing fields:
 *   By piece         → type "single",   soldByWeight off
 *   By weight        → type "single",   soldByWeight on
 *   In cuts or sizes → type "variable"  (soldByWeight left as it is; "Weighed on the scale" under More options still sets it)
 * Both reach the server as the same FormData as before: a hidden `type` and a hidden `soldByWeight` ("on" / "off").
 */
type Sell = "piece" | "weight" | "cuts";
const SELL: Array<{ key: Sell; icon: string; label: string; sub: string }> = [
  { key: "piece", icon: "box", label: "By piece", sub: "Packs, bottles, trays" },
  { key: "weight", icon: "scale", label: "By weight", sub: "Weighed on the scale, sold per kg" },
  { key: "cuts", icon: "layers", label: "In cuts or sizes", sub: "Curry cut, boneless, small, large" },
];

/**
 * What the dock keeps while this screen is minimised: the controlled state, plus `fields`, a by-name snapshot of every
 * uncontrolled control on the form (taken from `form.elements` rather than FormData so unchecked checkboxes are kept
 * too). On restore the controlled state is applied first, and one render later, once the sections that state mounts
 * exist again, each uncontrolled control is refilled by its `name`.
 */
type Saved = { type: string; weight: boolean; name: string; unitId: string; processing: boolean; manageStock: boolean; stockFrom: string; stockFromLabel?: string; attrName: string; vars: Var[]; more: boolean; newBrand: string | null; pictureUrl: string | null; fields: Record<string, string | boolean> };
/** Names the controlled state already carries; everything else is snapshotted / refilled by name. */
const CONTROLLED = /^(variations\[|type$|soldByWeight$|name$|unitId$|stockFromVariationId$|manageStock$|requiresProcessing$|brandName$|imageUrl$)/;
type Ctl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const isCtl = (el: unknown): el is Ctl => el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
function snapshot(form: HTMLFormElement | null) {
  const out: Record<string, string | boolean> = {};
  if (!form) return out;
  for (const el of Array.from(form.elements)) {
    if (!isCtl(el) || !el.name || CONTROLLED.test(el.name)) continue;
    out[el.name] = el instanceof HTMLInputElement && el.type === "checkbox" ? el.checked : el.value;
  }
  return out;
}
function refill(form: HTMLFormElement, fields: Record<string, string | boolean>) {
  for (const el of Array.from(form.elements)) {
    if (!isCtl(el) || !(el.name in fields)) continue;
    const val = fields[el.name]!;
    if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = val === true; else el.value = String(val);
  }
}

/** A sensible unit for the sale choice when the user has not picked one: kg for weighed, pieces otherwise. */
function guessUnit(units: Opts["units"], sell: Sell) {
  const re = sell === "weight" ? /^(kgs?|kilo)/i : /^(pcs?|pieces?|nos?|ea|each)$/i;
  const hit = units.find((u) => re.test(u.shortName) || re.test(u.name)) ?? (units.length === 1 ? units[0] : undefined);
  return hit ? String(hit.id) : "";
}

/** Fields that live on the three main cards; an error anywhere else opens More options so it can be seen. */
const MAIN_FIELDS = new Set(["name", "unitId", "categoryId", "subCategoryId", "brandId", "taxCategoryId", "alertQuantity", "variations", "variations.0.sellPriceInc", "variations.0.purchasePriceExc"]);

export function ProductForm(props: { id: number | null; initial: Initial; opts: Opts; barcode?: string | null }) {
  // "Save and add another" remounts the editor under a new key, so useActionState, the controlled state and every
  // uncontrolled input start clean without a page reload.
  const [epoch, setEpoch] = useState(0);
  const addAnother = useCallback(() => setEpoch((e) => e + 1), []);
  // the ?barcode= code is for the first product only, not for "Save and add another"
  return <Editor key={epoch} {...props} barcode={epoch ? null : props.barcode} onAddAnother={addAnother} />;
}

function Editor({ id, initial, opts, barcode, onAddAnother }: { id: number | null; initial: Initial; opts: Opts; barcode?: string | null; onAddAnother: () => void }) {
  const [state, formAction, pending] = useActionState(productFormAction.bind(null, id), null);
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  /** Set from the submit event's `submitter`: true when "Save and add another" sent the form (Ctrl+S and "Save product" clear it). */
  const addAnother = useRef(false);
  useEffect(() => {
    if (!state?.ok) return;
    const added = (state.data as { stockAdded?: { purchases: number; qty: string } }).stockAdded;
    toast(added ? `Product updated. ${Number(added.qty)} in stock from ${added.purchases} purchase${added.purchases === 1 ? "" : "s"} already received` : id ? "Product updated" : "Product created");
    if (addAnother.current) { if (window.location.pathname !== "/products/new") router.push("/products/new"); onAddAnother(); }
    else router.push(`/products/${state.data.id}`);
  }, [state, router, id, onAddAnother]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);

  const v = (k: string) => (initial?.[k] == null ? "" : String(initial[k]));
  const b = (k: string) => Boolean(initial?.[k]);
  const [type, setType] = useState<string>(v("type") || "single");
  const [weight, setWeight] = useState(b("soldByWeight"));
  const [name, setName] = useState(v("name"));
  const [unitId, setUnitId] = useState(() => v("unitId") || guessUnit(opts.units, "piece"));
  /** The unit was picked by the app, not the user, so the sale choice may still change it. */
  const unitAuto = useRef(!initial);
  const [processing, setProcessing] = useState(b("requiresProcessing"));
  const [manageStock, setManageStock] = useState(initial ? b("manageStock") : true);
  const [stockFrom, setStockFrom] = useState(v("stockFromVariationId"));
  const [stockFromLabel, setStockFromLabel] = useState(opts.stockSource?.label ?? "");
  const [attrName, setAttrName] = useState<string>(initial?.variations?.[0] && Object.keys((initial.variations[0].attributeValues as Record<string, string>) ?? {})[0] || opts.attrs[0]?.name || "Size");
  const [vars, setVars] = useState<Var[]>(() => initial?.variations?.length ? initial.variations.map((x) => ({
    id: Number(x.id), name: String(x.name ?? ""), sku: String(x.sku ?? ""), attributeValues: (x.attributeValues as Record<string, string>) ?? {},
    purchasePriceExc: plain(x.purchasePriceExc), sellPriceInc: plain(x.sellPriceInc), barcode: String(x.barcode ?? ""), groupPrices: Object.fromEntries(Object.entries((x.groupPrices as Record<string, string>) ?? {}).map(([k, p]) => [k, plain(p)])),
    ownPrice: x.ownPrice !== false, ownStock: x.ownStock !== false, isFeatured: x.isFeatured === true,
  })) : [blankVar()]);
  // More options opens by itself when an existing product uses any of what it hides (SKU is auto, so it does not count).
  const tw = useTaxWords();
  const [more, setMore] = useState(() => Boolean(initial && (v("hsnCode") || v("description") || v("orderUnit") || v("reorderLevel") || v("reorderQuantity") || v("stockFromVariationId") || v("taxMode") === "exclusive"
    || b("trackBatches") || b("trackExpiry") || b("requiresProcessing") || b("notForSelling") || !b("manageStock") || b("onScale")
    || (v("type") !== "variable" && (vars.length > 1 || vars[0]?.barcode || vars[0]?.isFeatured || Object.values(vars[0]?.groupPrices ?? {}).some(Boolean))))));
  // ...and while a field it hides has an error, so the message can be seen.
  const open = more || Boolean(err?.fieldErrors && Object.keys(err.fieldErrors).some((k) => !MAIN_FIELDS.has(k)));

  const setVar = (i: number, patch: Partial<Var>) => setVars((vs) => vs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const topCats = opts.categories.filter((c) => !c.parentId), subCats = opts.categories.filter((c) => c.parentId);
  const fe = (k: string) => err?.fieldErrors?.[k];

  const sell: Sell = type === "variable" ? "cuts" : weight ? "weight" : "piece";
  const choose = (s: Sell) => {
    setType(s === "cuts" ? "variable" : "single");
    if (s !== "cuts") {
      setWeight(s === "weight");
      if (unitAuto.current) { const u = guessUnit(opts.units, s); if (u) setUnitId(u); }
    }
  };

  // Barcode lookup: a brand the shop doesn't have yet (added on save) and the product's picture link.
  const [newBrand, setNewBrand] = useState<string | null>(null);
  const [pictureUrl, setPictureUrl] = useState<string | null>(null);
  // Minimise to the dock / restore from it (see `Saved`).
  const [fill, setFill] = useState<Record<string, string | boolean> | null>(null);
  const min = useMinimisable<Saved>({
    title: id ? "Edit product" : "Add product", icon: "box", subtitle: () => name || undefined,
    getState: () => ({ type, weight, name, unitId, processing, manageStock, stockFrom, stockFromLabel, attrName, vars, more, newBrand, pictureUrl, fields: snapshot(formRef.current) }),
    applyState: (s) => {
      setType(s.type); setWeight(s.weight); setName(s.name); setUnitId(s.unitId); unitAuto.current = false;
      setProcessing(s.processing); setManageStock(s.manageStock); setStockFrom(s.stockFrom); setStockFromLabel(s.stockFromLabel ?? ""); setAttrName(s.attrName); setVars(s.vars); setMore(s.more); setNewBrand(s.newBrand ?? null); setPictureUrl(s.pictureUrl ?? null);
      setFill(s.fields);
    },
  });
  useEffect(() => { if (fill && formRef.current) { refill(formRef.current, fill); setFill(null); } }, [fill]);

  // Barcode lookup (BarcodeScanCard): fills what is still blank; a brand the shop doesn't have yet is added on save.
  const field = (n: string) => { const el = formRef.current?.elements.namedItem(n); return isCtl(el) ? el : null; };
  const fillBlank = (n: string, val: string | null | undefined) => { const el = field(n); if (el && val && !el.value) el.value = val; };
  const setKind = (kind: GtinKind) => { const el = field("barcodeType"); if (el && (!el.value || el.value === "C128")) el.value = kind; };
  const applyLookup = (info: BarcodeInfo) => {
    if (!name.trim()) setName(info.name);
    if (info.brand && !field("brandId")?.value) {
      const have = opts.brands.find((x) => x.name.trim().toLowerCase() === info.brand!.toLowerCase());
      if (have) fillBlank("brandId", String(have.id)); else if (opts.canAddBrand) setNewBrand(info.brand);
    }
    if (!field("categoryId")?.value) {
      const m = matchCategory(opts.categories, info.categories);
      fillBlank("categoryId", m.categoryId ? String(m.categoryId) : null); fillBlank("subCategoryId", m.subCategoryId ? String(m.subCategoryId) : null);
    }
    fillBlank("description", info.description);
    if (info.imageUrl && !initial?.imageUrl) setPictureUrl(info.imageUrl);
  };
  // the new brand's option is rendered first, then picked
  useEffect(() => { const el = field("brandId"); if (newBrand && el && !el.value) el.value = "new"; }, [newBrand]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new product opens on the barcode box, ready for a hardware scanner. The first click on the form (anywhere that is
  // not itself a field or button) moves on to the product name, selected, so typing starts there.
  const scanFirst = !id && type === "single";
  useEffect(() => {
    if (!scanFirst) return;
    const onDown = (e: PointerEvent) => {
      if (!(document.activeElement as HTMLElement | null)?.hasAttribute("data-scan-box")) return;
      if ((e.target as HTMLElement | null)?.closest("input, select, textarea, button, a, label, [role=button], [role=dialog]")) return;
      if (!formRef.current?.contains(e.target as Node)) return;
      const el = document.getElementById("product-name") as HTMLInputElement | null;
      if (el) { e.preventDefault(); el.focus(); el.select(); }
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [scanFirst]);

  const unit = opts.units.find((u) => String(u.id) === unitId);
  const unitName = unit?.shortName ?? "unit";
  const core = vars[0] ?? blankVar();
  const tracked = !stockFrom && manageStock;
  const single = type === "single";
  const backHref = id ? `/products/${id}` : "/products";

  return (
    <form ref={formRef} data-hotkey-form className="contents" onSubmit={(ev) => keepFields(formAction, (e) => { addAnother.current = ((e.nativeEvent as SubmitEvent).submitter as HTMLElement | null)?.dataset.then === "another"; })(ev)}>
      {/* The sale choice writes the same two fields the form always had. */}
      <input type="hidden" name="type" value={type} />
      <input type="hidden" name="soldByWeight" value={weight ? "on" : "off"} />
      {newBrand && <input type="hidden" name="brandName" value={newBrand} />}
      {pictureUrl && <input type="hidden" name="imageUrl" value={pictureUrl} />}
      <EditorLayout backHref={backHref} title={id ? "Edit product" : "Add a product"} subtitle="Only the name and selling price are required. Everything else can be changed later."
        hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]} onMinimise={min.minimise} restored={min.restored}
        side={<>
          <SideSection title="Status">
            <Checkbox name="isActive" label="Active" defaultChecked={initial ? b("isActive") : true} />
          </SideSection>
          {id && opts.pictures && <SideSection title="Picture"><ProductPicture productId={id} url={v("imageUrl") || null} /></SideSection>}
          <section className="flex flex-col gap-3 p-3">
            <span className="text-[14px] font-semibold text-ink">How it looks on the counter</span>
            <CounterTile sym={opts.sym} name={name} price={core.sellPriceInc} unit={unitName} note={!single ? `${vars.length} ${vars.length === 1 ? "cut or size" : "cuts or sizes"}` : weight ? "Weighed" : "Per piece"} />
            {weight && (
              <div className="rounded-lg bg-zebra p-3.5 text-[14px] leading-snug text-ink-soft">
                <b className="mb-1 block text-ink">Weighed items</b>
                The counter screen reads the weight straight from the scale, so the cashier never types it.
              </div>
            )}
          </section>
        </>}
        footer={<div className="flex flex-col gap-2">
          <Button type="submit" disabled={pending} hotkey="Ctrl+S" className="!h-[50px] text-[16px]">
            <Icon name="check" className="h-[18px] w-[18px]" />{pending ? "Saving…" : id ? "Save changes" : "Save product"}
          </Button>
          <div className="grid grid-cols-2 gap-2">
            {!id && <Button type="submit" variant="secondary" disabled={pending} data-then="another">Save and add another</Button>}
            <LinkButton href={backHref} variant="ghost" hotkey="Esc" data-hotkey="cancel" className={id ? "col-span-2" : ""}>Cancel</LinkButton>
          </div>
        </div>}>
        {err && <div className="mb-2"><Alert>{err.message}</Alert></div>}
        <div className="flex flex-col gap-2">

          {single && <BarcodeScanCard value={core.barcode} onChange={(b) => setVar(0, { barcode: b })} productId={id} autoCode={id ? null : barcode} focusFirst={scanFirst} onFound={applyLookup} onKind={setKind} />}

          <Card>
            <Step n={1}>What is it?</Step>
            <div className="grid grid-cols-4 gap-3">
              <div className="col-span-2"><Field label="Product name" required error={fe("name")}><Input id="product-name" name="name" value={name} onChange={(e) => setName(e.target.value)} autoFocus={!scanFirst} placeholder="Basmati rice 5 kg" /></Field></div>
              {(ARABIC_COUNTRIES.has(tw.country) || v("nameAr")) && <div className="col-span-2"><Field label="Name in Arabic" hint="Printed under the name on bilingual bills; found by search too" error={fe("nameAr")}><Input name="nameAr" dir="rtl" lang="ar" defaultValue={v("nameAr")} placeholder="دجاج بلدي كامل" /></Field></div>}
              <Field label="Category" hint="Groups items on the counter screen"><Select name="categoryId" defaultValue={v("categoryId")}><option value="">No category</option>{topCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
              <Field label="Sub-category"><Select name="subCategoryId" defaultValue={v("subCategoryId")}><option value="">None</option>{subCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
              <Field label="Brand" hint={newBrand ? "New — added when you save" : undefined}><Select name="brandId" defaultValue={v("brandId")}><option value="">No brand</option>{newBrand && <option value="new">{newBrand} (new)</option>}{opts.brands.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
              <Field label="Unit" required error={fe("unitId")}><Select buttons name="unitId" value={unitId} onChange={(e) => { unitAuto.current = false; setUnitId(e.target.value); }} required><option value="">Choose a unit</option>{opts.units.map((u) => <option key={u.id} value={u.id} data-short={u.shortName}>{u.name} ({u.shortName})</option>)}</Select></Field>
            </div>
          </Card>

          <Card>
            <Step n={2}>How do you sell it?</Step>
            <div className="grid grid-cols-3 gap-2.5">
              {SELL.map((o) => {
                const on = sell === o.key;
                return (
                  <button key={o.key} type="button" onClick={() => choose(o.key)} aria-pressed={on}
                    className={`flex flex-col items-start gap-1 rounded-[8px] border px-3 py-2.5 text-left transition ${on ? "border-accent bg-brand-soft shadow-[inset_0_0_0_1px_var(--accent)]" : "border-line bg-white hover:border-[#b9c6d8]"}`}>
                    <Icon name={o.icon} className={`h-5 w-5 ${on ? "text-accent" : "text-brand"}`} />
                    <b className="text-[15px] font-semibold text-ink">{o.label}</b>
                    <span className="text-[13px] leading-snug text-ink-soft">{o.sub}</span>
                  </button>
                );
              })}
            </div>
          </Card>

          <Card>
            <Step n={3}>Price and stock</Step>
            {single && <>
              <input type="hidden" name="variations[0].id" value={core.id ?? ""} />
              <input type="hidden" name="variations[0].name" value="DEFAULT" />
              <input type="hidden" name="variations[0].ownPrice" value="true" />
              <input type="hidden" name="variations[0].ownStock" value="true" />
            </>}
            <div className="grid grid-cols-4 gap-3">
              {single && <Field label="Selling price" required error={fe("variations.0.sellPriceInc")}>
                <Suffix text={`per ${unitName}`}><Input type="number" step="any" min="0" inputMode="decimal" required name="variations[0].sellPriceInc" value={core.sellPriceInc} onChange={(e) => setVar(0, { sellPriceInc: e.target.value })} placeholder="0.00" className="pr-20" /></Suffix>
              </Field>}
              <Field label={tw.system === "none" ? "Tax" : tw.tax} error={fe("taxCategoryId")}><Select name="taxCategoryId" defaultValue={v("taxCategoryId")}><option value="">None</option>{opts.taxCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
              {single && opts.showCost && <Field label="Purchase cost" hint="What you pay, before tax" error={fe("variations.0.purchasePriceExc")}>
                <Suffix text={`per ${unitName}`}><Input type="number" step="any" min="0" inputMode="decimal" name="variations[0].purchasePriceExc" value={core.purchasePriceExc} onChange={(e) => setVar(0, { purchasePriceExc: e.target.value })} placeholder="0.00" className="pr-20" /></Suffix>
              </Field>}
              {tracked && <Field label="Warn me below" hint="Shows on Home when stock is low" error={fe("alertQuantity")}>
                <Suffix text={unitName}><Input type="number" step="any" min="0" inputMode="decimal" name="alertQuantity" defaultValue={v("alertQuantity")} className="pr-14" /></Suffix>
              </Field>}
            </div>
            {!single && <VariationGrid vars={vars} setVars={setVars} setVar={setVar} attrName={attrName} setAttrName={setAttrName} opts={opts} error={fe("variations")} />}
          </Card>

          {/* Everything here stays mounted while collapsed (just hidden) so the FormData the server receives never changes. */}
          <div className="rounded-[10px] border border-dashed border-line">
            <button type="button" onClick={() => setMore(!open)} aria-expanded={open} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-white/60">
              <Icon name="chevron" className={`h-4 w-4 shrink-0 text-ink-soft transition ${open ? "" : "-rotate-90"}`} />
              <span><b className="block text-[15px] font-semibold text-ink">More options</b><span className="block text-[13px] text-ink-soft">Barcode, SKU, {tw.india ? "HSN" : "HS"} code, price groups, reorder levels, batches, where stock comes from{opts.kitchen !== false ? ", cutting station" : ""}{opts.scales ? ", label scale" : ""}</span></span>
            </button>
            <div className={open ? "flex flex-col gap-4 border-t border-dashed border-line bg-white px-4 py-3" : "hidden"}>
              <Group title="Codes and tax">
                <div className="grid grid-cols-4 gap-3">
                  <Field label="SKU" hint="Auto if blank" error={fe("sku")}><Input name="sku" defaultValue={v("sku")} /></Field>
                  {single && <Field label="Barcode"><LabelBarcodeField name="variations[0].barcode" value={core.barcode} onChange={(b) => setVar(0, { barcode: b })} /></Field>}
                  <Field label={tw.india ? "HSN code" : "HS code"} hint={tw.india ? undefined : "Optional — customs / commodity code"}><Input name="hsnCode" defaultValue={v("hsnCode")} /></Field>
                  <Field label="Entered prices are"><Select buttons name="taxMode" defaultValue={v("taxMode") || "inclusive"}><option value="inclusive" data-short="With tax">Inclusive of tax</option><option value="exclusive" data-short="Before tax">Exclusive of tax</option></Select></Field>
                  <Field label="Ordered in" hint="For weighed items ordered by count"><Select buttons name="orderUnit" defaultValue={v("orderUnit")}><option value="" data-short="Same">Same as unit</option><option value="pcs">Pieces</option><option value="half">Half</option><option value="quarter">Quarter</option></Select></Field>
                </div>
                <div className="w-64"><Field label="Barcode on labels" hint="Most shops leave this as it is"><Select name="barcodeType" defaultValue={v("barcodeType") || "C128"}><option value="C128">As the label template says</option><option value="EAN13">EAN-13</option><option value="EAN8">EAN-8</option><option value="UPCA">UPC-A</option><option value="C39">Code 39</option><option value="QR">QR code</option></Select></Field></div>
                <Field label="Description"><Textarea name="description" defaultValue={v("description")} rows={2} /></Field>
              </Group>

              {single && (
                <Group title="Counter screen and price groups">
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="flex items-center gap-2 pb-1 text-[14px]"><FeaturedStar on={core.isFeatured} name="variations[0].isFeatured" onToggle={() => setVar(0, { isFeatured: !core.isFeatured })} />Featured on the counter screen</div>
                    {opts.priceGroups.map((g) => <Field key={g.id} label={g.name}><Input type="number" step="any" min="0" inputMode="decimal" className="!w-32 text-right" name={`variations[0].groupPrices[${g.id}]`} value={core.groupPrices[String(g.id)] ?? ""} onChange={(e) => setVar(0, { groupPrices: { ...core.groupPrices, [String(g.id)]: e.target.value } })} placeholder="default" /></Field>)}
                  </div>
                  {opts.priceGroups.length > 0 && <p className="text-[12.5px] text-ink-soft">A price group overrides the selling price for customers on that group. Leave it blank to use the selling price.</p>}
                </Group>
              )}

              <Group title="Stock">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Stock comes from" hint="For cut or prepared items: selling this takes stock from the raw product's batches" error={fe("stockFromVariationId")}>
                    {/* searched on the server: a shop can have thousands of raw products */}
                    <AsyncSelect source="stockSources" params={{ exceptProductId: id }} name="stockFromVariationId" placeholder="This product's own stock" searchPlaceholder="Raw product name or SKU"
                      value={stockFrom ? { id: Number(stockFrom), label: stockFromLabel || `Variation #${stockFrom}` } : null}
                      onChange={(o) => { setStockFrom(o ? String(o.id) : ""); setStockFromLabel(o?.label ?? ""); }} emptyText="No stocked product" />
                  </Field>
                  {stockFrom && <Field label="Raw quantity used per 1 sold" hint="1 = same weight; 1.25 = 1.25 kg raw for 1 kg sold (cleaning loss)" error={fe("stockFromFactor")}><Input type="number" step="any" min="0" name="stockFromFactor" defaultValue={v("stockFromFactor") || "1"} /></Field>}
                </div>
                {!stockFrom && <Checkbox name="manageStock" label="Track stock for this product" checked={manageStock} onChange={(e) => setManageStock(e.target.checked)} />}
                {!stockFrom && opts.pastReceipts && opts.pastReceipts.purchases > 0 && initial && !b("manageStock") && (
                  <p className={`rounded border px-2 py-1.5 text-[12.5px] ${manageStock ? "border-brand/40 bg-brand/5" : "border-amber-300 bg-amber-50"}`}>
                    {Number(opts.pastReceipts.qty)} received on {opts.pastReceipts.purchases} purchase{opts.pastReceipts.purchases === 1 ? "" : "s"} never went into stock, because this product doesn&apos;t track stock.
                    {manageStock ? " Saving adds them to stock today, at their purchase cost. Units already sold are not taken off: count and adjust after." : " Tick Track stock and save to add them."}
                  </p>)}
                {tracked && <>
                  <div className="grid grid-cols-4 gap-3">
                    <Field label="Reorder level" error={fe("reorderLevel")}><Input type="number" step="any" min="0" name="reorderLevel" defaultValue={v("reorderLevel")} /></Field>
                    <Field label="Reorder quantity" error={fe("reorderQuantity")}><Input type="number" step="any" min="0" name="reorderQuantity" defaultValue={v("reorderQuantity")} /></Field>
                    <Field label="Shelf life" error={fe("expiryPeriod")}><Input type="number" min="0" name="expiryPeriod" defaultValue={v("expiryPeriod")} /></Field>
                    <Field label="Shelf life unit"><Select buttons name="expiryPeriodUnit" defaultValue={v("expiryPeriodUnit")}><option value="">Not set</option><option value="days">Days</option><option value="months">Months</option></Select></Field>
                  </div>
                  <div className="flex flex-wrap gap-x-6">
                    <Checkbox name="trackBatches" label="Batch numbers on purchase" defaultChecked={b("trackBatches")} />
                    <Checkbox name="trackExpiry" label="Expiry dates" defaultChecked={b("trackExpiry")} />
                  </div>
                </>}
              </Group>

              {/* Kitchen module off: kept in the form (hidden) so saving doesn't clear the stored kitchen settings */}
              <div hidden={opts.kitchen === false}><Group title="Kitchen">
                <Checkbox name="requiresProcessing" label="Goes through a kitchen or preparation station" checked={processing} onChange={(e) => setProcessing(e.target.checked)} />
                {processing && <>
                  <div className="grid grid-cols-4 gap-3">
                    <Field label="Process"><Select buttons name="processingType" defaultValue={v("processingType") || "cutting"}><option value="cutting">Cutting</option><option value="cooking">Cooking</option><option value="packing">Packing</option></Select></Field>
                    <Field label="Prep time (minutes)"><Input type="number" min="0" name="preparationTimeMinutes" defaultValue={v("preparationTimeMinutes")} /></Field>
                    <Field label="Tolerance %" hint="Beyond this a supervisor confirms"><Input type="number" step="any" min="0" name="kitchenQtyTolerancePercent" defaultValue={v("kitchenQtyTolerancePercent") || "20"} /></Field>
                    <Field label="Packing charge"><Input type="number" step="any" min="0" name="packingCharge" defaultValue={v("packingCharge")} /></Field>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Default kitchen station"><Select name="processingStationId" defaultValue={v("processingStationId")}><option value="">Decide automatically</option>{opts.stations?.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}</Select></Field>
                    <Checkbox name="qtyEditableInKitchen" label="Station enters the actual quantity (weigh and bill)" defaultChecked={initial ? b("qtyEditableInKitchen") : true} />
                  </div>
                </>}
              </Group></div>

              <Group title="Other">
                <div className="flex flex-wrap gap-x-6">
                  <Checkbox name="notForSelling" label="Not for selling (raw material)" defaultChecked={b("notForSelling")} />
                  {/* No name: the hidden soldByWeight above carries the value. Lets a product in cuts or sizes be weighed too. */}
                  <Checkbox label="Weighed on the scale" checked={weight} onChange={(e) => setWeight(e.target.checked)} />
                  {/* docs/41 — QR menu module */}
                  {opts.qrMenu && <><input type="hidden" name="qrMenuFields" value="1" /><Checkbox name="qrMenuOn" label="Show on the public menu (QR)" defaultChecked={b("qrMenuOn")} /></>}
                </div>
              </Group>

              {/* docs/35 — Weighing scales module: shown only when it is on and the user may set scale items */}
              {opts.scales && <Group title="Weighing scale (label scales)">
                <input type="hidden" name="scaleFields" value="1" />
                <Checkbox name="scaleOn" label="Goes on the label scales (weighed and labelled in the fresh section)" defaultChecked={b("onScale")} />
                <div className="grid grid-cols-4 gap-3">
                  {single
                    ? <Field label="Scale code (PLU)" hint="Staff press it on the scale. Blank = the next free code" error={fe("scalePlu")}><Input name="scalePlu" inputMode="numeric" maxLength={7} defaultValue={String((initial?.variations?.[0] as Record<string, unknown> | undefined)?.scalePlu ?? "")} /></Field>
                    : <p className="col-span-2 self-end text-[12.5px] text-ink-soft">Each cut or size gets its own scale code — see Weighing scales › Scale items.</p>}
                  <Field label="Use by (days)" hint="The scale prints the date this many days after packing" error={fe("scaleShelfDays")}><Input type="number" min="0" max="999" name="scaleShelfDays" defaultValue={v("scaleShelfDays")} /></Field>
                </div>
                {!weight && <p className="text-[12.5px] text-ink-soft">Not weighed: the scale sells it per piece. Tick &quot;Weighed on the scale&quot; above to price it per kg.</p>}
              </Group>}

              {single && <VariantsGroup vars={vars} setVars={setVars} setVar={setVar} opts={opts} productName={name} stockShared={tracked} />}
            </div>
          </div>
        </div>
      </EditorLayout>
    </form>
  );
}

/** Numbered question title: a 26px blue circle and the question. Must be the Card's first child to get the panel-title styling. */
function Step({ n, children }: { n: number; children: ReactNode }) {
  return <h2 className="flex items-center gap-2.5"><span className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-brand text-[13px] font-bold text-white">{n}</span>{children}</h2>;
}
function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="flex flex-col gap-3"><h3 className="text-[13.5px] font-semibold text-ink-soft">{title}</h3>{children}</section>;
}
/** Input with a trailing unit, e.g. "per kg". Pad the input on the right (`pr-*`) so the text does not run under it. */
function Suffix({ text, children }: { text: string; children: ReactNode }) {
  return <span className="relative block">{children}<span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-ink-soft">{text}</span></span>;
}
/** Live preview of the product's tile on the counter screen, from the controlled name, price and unit. */
function CounterTile({ sym, name, price, unit, note }: { sym: string; name: string; price: string; unit: string; note: string }) {
  const n = Number(price);
  const shown = price !== "" && Number.isFinite(n) ? n.toLocaleString(sym === "₹" ? "en-IN" : "en-US", { maximumFractionDigits: 2 }) : "0";
  return (
    <div className="w-[190px] rounded-lg border border-line border-t-[5px] border-t-accent bg-white px-3 py-2.5 shadow-sm">
      <b className="block min-h-[20px] truncate text-[14.5px] font-semibold text-ink">{name || "Product name"}</b>
      <div className="mt-1 flex items-baseline justify-between gap-2">
        <b className="text-[16px] font-semibold tabular-nums text-ink">{sym}{shown}<small className="text-[12px] font-normal text-ink-soft"> per {unit}</small></b>
        <small className="shrink-0 text-[12px] text-ink-soft">{note}</small>
      </div>
    </div>
  );
}

/** "In cuts or sizes": one row per cut or size, each with its own codes and prices (as before). */
function VariationGrid({ vars, setVars, setVar, attrName, setAttrName, opts, error }: {
  vars: Var[]; setVars: (f: (v: Var[]) => Var[]) => void; setVar: (i: number, p: Partial<Var>) => void; attrName: string; setAttrName: (s: string) => void; opts: Opts; error?: string[];
}) {
  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[14px] font-semibold text-ink">Cuts or sizes</span>
        <div className="flex items-center gap-2 text-sm">Attribute <Select className="!w-40" value={attrName} onChange={(e) => setAttrName(e.target.value)}>{opts.attrs.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}{!opts.attrs.length && <option value="Size">Size</option>}</Select><Button type="button" variant="secondary" onClick={() => setVars((x) => [...x, blankVar()])}>Add a cut or size</Button></div>
      </div>
      {error && <Alert>{error.join(", ")}</Alert>}
      <div className="overflow-x-auto">
        <table className="dt">
          <thead><tr>
            <th className="w-8 py-1 pr-1" title="Featured on the counter screen">★</th>
            <th className="py-1 pr-2">{attrName}</th>
            <th className="py-1 pr-2">SKU</th><th className="py-1 pr-2">Barcode</th>{opts.showCost && <th className="py-1 pr-2 text-right">Purchase cost</th>}<th className="py-1 pr-2 text-right">Selling price</th>
            {opts.priceGroups.map((g) => <th key={g.id} className="py-1 pr-2 text-right">{g.name}</th>)}<th />
          </tr></thead>
          <tbody>
            {vars.map((x, i) => (
              <tr key={i} className="border-t border-line-soft">
                <td className="py-1 pr-1"><FeaturedStar on={x.isFeatured} name={`variations[${i}].isFeatured`} onToggle={() => setVar(i, { isFeatured: !x.isFeatured })} /></td>
                <td className="py-1 pr-2"><Input name={`variations[${i}].attributeValues[${attrName}]`} value={x.attributeValues[attrName] ?? ""} onChange={(e) => setVar(i, { attributeValues: { [attrName]: e.target.value }, name: e.target.value })} placeholder="Curry cut" /><input type="hidden" name={`variations[${i}].name`} value={x.name} /></td>
                <td className="py-1 pr-2"><input type="hidden" name={`variations[${i}].id`} value={x.id ?? ""} /><input type="hidden" name={`variations[${i}].ownPrice`} value="true" /><input type="hidden" name={`variations[${i}].ownStock`} value="true" /><Input name={`variations[${i}].sku`} value={x.sku} onChange={(e) => setVar(i, { sku: e.target.value })} placeholder="auto" /></td>
                <td className="py-1 pr-2"><LabelBarcodeField name={`variations[${i}].barcode`} value={x.barcode} onChange={(b) => setVar(i, { barcode: b })} /></td>
                {opts.showCost && <td className="py-1 pr-2"><Input type="number" step="any" min="0" inputMode="decimal" className="text-right" name={`variations[${i}].purchasePriceExc`} value={x.purchasePriceExc} onChange={(e) => setVar(i, { purchasePriceExc: e.target.value })} /></td>}
                <td className="py-1 pr-2"><Input type="number" step="any" min="0" inputMode="decimal" className="text-right" name={`variations[${i}].sellPriceInc`} value={x.sellPriceInc} onChange={(e) => setVar(i, { sellPriceInc: e.target.value })} /></td>
                {opts.priceGroups.map((g) => <td key={g.id} className="py-1 pr-2"><Input type="number" step="any" min="0" inputMode="decimal" className="text-right" name={`variations[${i}].groupPrices[${g.id}]`} value={x.groupPrices[String(g.id)] ?? ""} onChange={(e) => setVar(i, { groupPrices: { ...x.groupPrices, [String(g.id)]: e.target.value } })} placeholder="default" /></td>)}
                <td className="py-1"><button type="button" className="px-2 text-red-700" onClick={() => setVars((vs) => vs.filter((_, j) => j !== i))} disabled={vars.length === 1} title="Remove">✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12.5px] text-ink-soft">Selling prices include tax. A price group column overrides the selling price for customers on that group. ★ = featured, shown on the counter screen&apos;s Featured tab.</p>
    </div>
  );
}

/**
 * Variants of a single product (modules/products.md §Variants): "Broiler" → "Alpha", "Shawai". Sold as "Broiler - Alpha";
 * the cashier can still sell plain "Broiler". Each variant uses the main price / stock unless switched to its own.
 * Rows are vars[1..]; vars[0] is the core item priced on card 3.
 */
function VariantsGroup({ vars, setVars, setVar, opts, productName, stockShared }: {
  vars: Var[]; setVars: (f: (v: Var[]) => Var[]) => void; setVar: (i: number, p: Partial<Var>) => void; opts: Opts; productName: string; stockShared: boolean;
}) {
  const variants = vars.slice(1);
  const core = vars[0];
  return (
    <Group title="Variants">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[12.5px] text-ink-soft">Types of the same item, e.g. Alpha, Shawai. Billed as <b className="text-ink">{productName || "Product"} - Alpha</b>; the main item can still be sold on its own. By default a variant uses the main price and stock.</p>
        <Button type="button" variant="secondary" onClick={() => setVars((x) => [...x, blankVariant()])}>Add a variant</Button>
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
                  <div className="w-44"><Field label="Barcode"><LabelBarcodeField name={`variations[${i}].barcode`} value={x.barcode} onChange={(b) => setVar(i, { barcode: b })} /></Field></div>
                  <button type="button" title="Remove variant" className="mb-1 h-8 rounded px-2 text-red-700 hover:bg-red-50" onClick={() => setVars((vs) => vs.filter((_, k) => k !== i))}>✕</button>
                </div>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                  <Checkbox label="Own price" checked={x.ownPrice} onChange={(e) => setVar(i, e.target.checked
                    ? { ownPrice: true, sellPriceInc: x.sellPriceInc || core?.sellPriceInc || "", purchasePriceExc: x.purchasePriceExc || core?.purchasePriceExc || "", groupPrices: Object.keys(x.groupPrices).length ? x.groupPrices : { ...(core?.groupPrices ?? {}) } }
                    : { ownPrice: false })} />
                  {stockShared && <Checkbox label="Own stock" checked={x.ownStock} onChange={(e) => setVar(i, { ownStock: e.target.checked })} />}
                  <span className="text-[12px] text-ink-soft">
                    {x.ownPrice ? "Priced separately" : `Uses the main price${core?.sellPriceInc ? ` (${Number(core.sellPriceInc)})` : ""}`}
                    {stockShared ? (x.ownStock ? ", keeps its own stock (buy and count it separately)" : ", sells from the main stock") : ""}
                  </span>
                </div>
                {x.ownPrice && (
                  <div className="flex flex-wrap gap-2">
                    {opts.showCost && <Field label="Purchase cost"><Input type="number" step="any" min="0" inputMode="decimal" className="!w-28 text-right" name={`variations[${i}].purchasePriceExc`} value={x.purchasePriceExc} onChange={(e) => setVar(i, { purchasePriceExc: e.target.value })} /></Field>}
                    <Field label="Selling price"><Input type="number" step="any" min="0" inputMode="decimal" className="!w-28 text-right" name={`variations[${i}].sellPriceInc`} value={x.sellPriceInc} onChange={(e) => setVar(i, { sellPriceInc: e.target.value })} /></Field>
                    {opts.priceGroups.map((g) => <Field key={g.id} label={g.name}><Input type="number" step="any" min="0" inputMode="decimal" className="!w-28 text-right" name={`variations[${i}].groupPrices[${g.id}]`} value={x.groupPrices[String(g.id)] ?? ""} onChange={(e) => setVar(i, { groupPrices: { ...x.groupPrices, [String(g.id)]: e.target.value } })} placeholder="default" /></Field>)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Group>
  );
}

/** ★ toggle: a featured item (core or variant) shows on the counter screen's Featured tab, which it opens on. */
function FeaturedStar({ on, name, onToggle }: { on: boolean; name: string; onToggle: () => void }) {
  return (
    <>
      <input type="hidden" name={name} value={String(on)} />
      <button type="button" onClick={onToggle} aria-pressed={on} title={on ? "Featured on the counter screen. Click to remove" : "Feature on the counter screen"}
        className={`flex h-8 w-8 items-center justify-center rounded-md border text-[17px] leading-none transition ${on ? "border-amber-300 bg-amber-50 text-amber-500" : "border-line text-zinc-300 hover:text-amber-400"}`}>
        {on ? "★" : "☆"}
      </button>
    </>
  );
}
