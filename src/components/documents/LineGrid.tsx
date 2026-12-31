"use client";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { scanLineAction, searchVariationsAction } from "@/lib/services/purchases";
import type { LineScan } from "@/lib/services/line-scan";
import { CameraScan } from "@/components/shared/CameraScan";
import { QuickProductModal } from "@/components/products/QuickProductModal";
import { NewItemModal } from "@/components/products/NewItemModal";
import { costBeforeTax, lineFromNewItem } from "@/lib/new-item-line";
import { toast } from "@/components/ui/toast";
import { lastRatesAction, type PastRate } from "@/lib/services/line-rates";
import { addScannedProductAction } from "@/lib/services/barcode-lookup";
import { Badge } from "@/components/ui";
import { fmt, lineMath, totalsMath, type EditLine } from "@/components/documents/money";
import { PhoneLines } from "@/components/documents/PhoneLines";
import type { PickedVariation } from "@/components/documents/ProductPicker";
import { TypeAheadCell } from "@/components/grid/TypeAheadCell";
import { gridCell, useGridNav } from "@/components/grid/useGridNav";
import { fmtDate, qty as fmtQty } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { UnitPicker } from "@/components/inventory/UnitPicker";
import { unitsForSaleAction } from "@/lib/services/serial-actions";
import { serialNote } from "@/lib/serials";
import { SaleBatchPick } from "@/components/inventory/SaleBatchPick";

/**
 * Excel-style line entry for sale and purchase forms (SherAcc-style): every row is typed into directly.
 * Item cell searches as you type — Enter picks the product, or keeps the text as a custom (non-stock) item.
 * Rate cell opens the price list (default + price groups) and what this customer / supplier was charged before.
 * Enter moves to the next cell; past the last one the next row starts. Ctrl+Delete removes a row, Ctrl+D copies it.
 * Every field is posted as hidden `lines[i].*` inputs, so the services read the form exactly as before.
 * Scanning (a scanner's Enter, or the camera button) goes through `scanLineAction` first — the POS order: exact
 * barcode, exact SKU, weighing-scale label (adds its weight), then on a sale an IMEI / serial in stock at the shop.
 */
export type LineGridCols = { unitPrice: boolean; taxMode: boolean; discount: boolean; tax: boolean; sellInc?: boolean };
type Col = "item" | "qty" | "rate" | "mode" | "dtype" | "dval" | "tax" | "sell";

export function LineGrid({ kind, lines, setLines, cols, taxCats, sym, contactId, priceGroups = [], makeLine, makeCustom, autoFocus, error, locationId = null, priceGroupId = null, lockPrice = false, canAddProduct = false, chooseBatch = false, batchDocId = null, phoneStart = false, scanFirst = null }: {
  /** phones: a new bill opens on the product list */ phoneStart?: boolean;
  /** product.create: a scanned barcode no item has is made a product in the background and added (Scan to add); on a purchase a typed name can be made one too */
  /** sale: show "Select batch" when the item has more than one batch (sale.choose_batch) */ chooseBatch?: boolean; canAddProduct?: boolean;
  /** sale: the billed invoice being edited — what it holds counts as available in Select batch */ batchDocId?: number | null;
  /** the rate shows but can't be typed over (no edit-price permission) */
  lockPrice?: boolean;
  kind: "sale" | "purchase";
  lines: EditLine[]; setLines: Dispatch<SetStateAction<EditLine[]>>;
  cols: LineGridCols; taxCats: Array<{ id: number; name: string; rate: number }>; sym: string;
  /** customer / supplier picked on the form — previous rates are theirs */
  contactId: number | null;
  priceGroups?: Array<{ id: number; name: string }>;
  makeLine: (v: PickedVariation) => EditLine;
  makeCustom: (name: string) => EditLine;
  autoFocus?: boolean;
  error?: ReactNode;
  /** a code put on the bill as it opens */
  scanFirst?: string | null;
  /** sale: the bill's shop — the "Which unit?" picker lists serial-tracked units in stock there */
  locationId?: number | null;
  /** sale: the bill's price group — a price-embedded scale label is divided by its price */
  priceGroupId?: number | null;
}) {
  const tz = useTimeZone();
  const [pickFor, setPickFor] = useState<string | null>(null);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [detailsFor, setDetailsFor] = useState<string | null>(null);
  // purchase: make a product from a typed name (`line` = nothing on the bill yet) or from a custom line already there
  const [newItem, setNewItem] = useState<{ line: EditLine; onBill: boolean } | null>(null);
  const canMakeItem = kind === "purchase" && canAddProduct;
  // a product barcode (digits only, EAN-8 … GTIN-14 long) that no item has: add the product from it
  const offerNew = canAddProduct;
  const looksLikeBarcode = (q: string) => /^\d{8,14}$/.test(q.trim());
  const picking = pickFor ? lines.find((l) => l.key === pickFor) ?? null : null;
  const order: Col[] = ["item", "qty", ...(cols.unitPrice ? (["rate"] as Col[]) : []), ...(cols.taxMode ? (["mode"] as Col[]) : []),
    ...(cols.discount ? (["dtype", "dval"] as Col[]) : []), ...(cols.tax ? (["tax"] as Col[]) : []), ...(cols.sellInc ? (["sell"] as Col[]) : [])];
  const c = (col: Col) => order.indexOf(col);
  const table = useRef<HTMLTableElement>(null);
  const grid = useGridNav(table, {
    cols: order.length, rows: lines.length + 1,
    onDeleteRow: (i) => { if (i < lines.length) setLines((ls) => ls.filter((_, j) => j !== i)); },
    // a copy starts without a split: the same batches twice would take them twice
    onDuplicateRow: (i) => { if (i < lines.length) setLines((ls) => [...ls.slice(0, i + 1), { ...ls[i]!, key: `${ls[i]!.key}-copy-${Date.now()}`, batches: [] }, ...ls.slice(i + 1)]); },
  });

  const set = (k: string, patch: Partial<EditLine>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  const search = async (q: string) => {
    const r = await searchVariationsAction(q);
    // purchases: a variant that sells from its core item's stock is bought / counted on the core
    const rows = kind === "sale" ? r : r.filter((x) => !x.baseVariationId || x.ownStock);
    return rows.length ? [{ label: "Products", options: rows }] : [];
  };
  const productOption = (o: PickedVariation, active: boolean) => (
    <div className="flex items-center justify-between gap-3">
      <span className="min-w-0 truncate"><span className="font-medium">{o.name}</span>{o.variation && o.variation !== "DEFAULT" && <span className="text-ink-soft"> · {o.variation}</span>}<span className="ml-1.5 font-mono text-[11px] text-ink-soft">{o.sku}</span></span>
      <span className={`shrink-0 tabular-nums text-[12px] ${active ? "" : "text-ink-soft"}`}>{fmt(kind === "sale" ? (o.sellPriceInc ?? 0) : (o.purchasePriceExc ?? 0), sym)}{o.unit ? ` / ${o.unit}` : ""}</span>
    </div>
  );
  const addAt = (line: EditLine) => { const at = lines.length; setLines((ls) => [...ls, line]); grid.focusCell(at, 1); if (kind === "sale" && line.serialised && locationId && !line.serials?.length) setPickFor(line.key); };

  // a scanned code → its line (null from the server = not a code: the name search carries on)
  const applyScan = (r: LineScan | null): boolean => {
    if (!r) return false;
    if (r.via === "refused") { toast(r.message, "error"); return true; }
    const line = makeLine(r.variation);
    if (r.via === "scale") {
      if (!(Number(r.quantity) > 0)) { toast(`${line.name} has no price — the label's price can't be turned into a weight`, "error"); return true; }
      addAt({ ...line, quantity: r.quantity });
      toast(`${fmtQty(r.quantity)}${line.unit ? ` ${line.unit}` : ""} of ${line.name}`);
      return true;
    }
    if (r.via === "serial") {
      const price = r.price != null ? String(r.price) : null;
      addAt({ ...line, name: r.label ? `${line.name} (${r.label})` : line.name, quantity: "1", serials: [r.serial], ...(price ? { unitPrice: price, sellPriceInc: price } : {}) });
      return true;
    }
    addAt(line);
    return true;
  };
  const scanOpts = { kind, locationId, priceGroupId };
  // Scan to add (modules/products.md): the lists know the code → the product is made in the background and its line
  // added at once ("Add details" on the line, if wanted); they don't → the details window opens to make it by hand
  const adding = useRef(new Set<string>());
  const addFromBarcode = async (raw: string) => {
    const code = raw.trim();
    if (adding.current.has(code)) return;
    adding.current.add(code);
    try {
      const r = await addScannedProductAction({ code });
      if (!r.ok) { toast(r.error.message, "error"); return; }
      if (r.data.status === "manual") { setNewCode(code); return; }
      const hit = await scanLineAction(code, scanOpts).catch(() => null);
      if (!hit || !("variation" in hit)) { toast(`Couldn't add ${code} — scan it again`, "error"); return; }
      const line = makeLine(hit.variation);
      addAt(r.data.status === "added" ? { ...line, scanned: { productId: r.data.productId, code } } : line);
      if (r.data.status === "added") toast(`Added ${line.name} as a new product — type its ${kind === "sale" ? "rate" : "cost"}`);
    } finally { adding.current.delete(code); }
  };
  const detailsLine = detailsFor ? lines.find((l) => l.key === detailsFor) ?? null : null;
  // "Add details" saved: the line takes the product's new name, unit, tax and prices (a rate already typed stays)
  const refreshScanned = async (key: string, saved: { cost: string; price: string }) => {
    const l = lines.find((x) => x.key === key); if (!l?.scanned) return;
    const hit = await scanLineAction(l.scanned.code, scanOpts).catch(() => null);
    if (!hit || !("variation" in hit)) return;
    const fresh = makeLine(hit.variation);
    const rate = kind === "sale" ? saved.price : saved.cost;
    setLines((ls) => ls.map((x) => (x.key !== key ? x : { ...fresh, key: x.key, quantity: x.quantity, note: x.note, scanned: x.scanned, discountType: x.discountType, discountValue: x.discountValue,
      unitPrice: Number(x.unitPrice) > 0 && !(Number(rate) > 0) ? x.unitPrice : fresh.unitPrice,
      ...(kind === "purchase" ? { sellPriceInc: Number(saved.price) > 0 ? saved.price : x.sellPriceInc } : {}) })));
  };
  // only codes go to the server first: one word with a digit (a barcode, SKU, scale label, IMEI); names pick at once
  // …and a barcode no item has goes straight to Scan to add (a fast scanner's Enter beats the search list)
  const onEnterText = (text: string) => (/^\S{3,}$/.test(text) && /\d/.test(text)
    ? scanLineAction(text, scanOpts).then((r) => applyScan(r) || (offerNew && looksLikeBarcode(text) ? (void addFromBarcode(text), true) : false))
    : null);
  const onCamera = async (code: string) => {
    const hit = applyScan(await scanLineAction(code, scanOpts).catch(() => null));
    if (hit) return;
    const [first] = await search(code).then((g) => g[0]?.options ?? []).catch(() => []);
    if (first) addAt(makeLine(first));
    else if (offerNew && looksLikeBarcode(code)) void addFromBarcode(code);
    else toast(`No item has the code ${code}`, "error");
  };
  // a device opened from its own page (Sell, on phones) goes on the bill once
  const firstDone = useRef(false);
  const scanStart = useEffectEvent(() => { if (scanFirst && !firstDone.current) { firstDone.current = true; void onCamera(scanFirst); } });
  useEffect(() => { scanStart(); }, []);
  const replaceAt = (i: number, v: PickedVariation) => {
    const key = lines[i]?.key;
    setLines((ls) => ls.map((x, j) => (j === i ? { ...makeLine(v), key: x.key, quantity: x.quantity, note: x.note } : x)));
    grid.focusCell(i, 1);
    // a serial-tracked item: ask which unit(s) straight away (docs/25 M0 polish)
    if (kind === "sale" && v.serialised && locationId && key) setPickFor(key);
  };

  // previous rates per customer/supplier + item, fetched once per pair while the form is open
  const [rates, setRates] = useState<Record<string, PastRate[] | "loading">>({});
  const loadRates = (variationId: number) => {
    if (!contactId || !variationId) return;
    const k = `${contactId}:${variationId}`;
    if (rates[k]) return;
    setRates((m) => ({ ...m, [k]: "loading" }));
    lastRatesAction(contactId, variationId, kind).then((r) => setRates((m) => ({ ...m, [k]: r })), () => setRates((m) => ({ ...m, [k]: [] })));
  };

  /** phones: a line's price list, then this party's earlier rates (asked for when its details open) */
  const phonePrices = (l: EditLine) => {
    const k = `${contactId}:${l.variationId}`, past = rates[k];
    return [
      ...Object.entries(l.groupPrices ?? {}).filter(([, v]) => v != null && v !== "").map(([g, v]) => ({ label: g === "" ? (kind === "sale" ? "Default price" : "Product cost") : priceGroups.find((x) => String(x.id) === g)?.name ?? "Price group", rate: String(Number(v)) })),
      ...(Array.isArray(past) ? past.slice(0, 5).map((p) => ({ label: fmtDate(p.date, tz), rate: p.rate })) : []),
    ];
  };

  const t = totalsMath(lines, { discountType: "", discountValue: "0", shippingCharges: "0", other: [] });
  const cell = "h-[30px] w-full rounded-none border-0 bg-transparent px-2 text-[13px] focus:bg-white focus:outline focus:outline-2 focus:outline-brand/50";
  const num = `${cell} text-right tabular-nums`;

  return (
    <div>
      {error}
      <PhoneLines kind={kind} lines={lines} cols={cols} taxCats={taxCats} sym={sym} lockPrice={lockPrice} startOpen={phoneStart && lines.length === 0} locationId={locationId}
        set={set} remove={(k) => setLines((ls) => ls.filter((x) => x.key !== k))} makeLine={makeLine} makeCustom={makeCustom} add={addAt} onNew={canMakeItem ? (name) => setNewItem({ line: makeCustom(name), onBill: false }) : undefined} onCode={onCamera} onPickUnit={setPickFor}
        priceOf={(v) => makeLine(v).unitPrice} prices={phonePrices} onDetails={(l) => loadRates(l.variationId)}
        extra={(l) => (<>
          {canMakeItem && (l.isCustom || l.variationId === 0 || l.sku.startsWith("CUSTOM")) && <button type="button" onClick={() => setNewItem({ line: l, onBill: true })} className="mt-1 h-9 rounded-lg border border-line px-3 text-[13.5px] font-semibold text-accent-2">+ Create product</button>}
          {l.scanned && <button type="button" onClick={() => setDetailsFor(l.key)} className="mt-1 h-9 rounded-lg border border-line px-3 text-[13.5px] font-semibold text-accent-2">+ Add product details</button>}
          {kind === "sale" && chooseBatch && l.variationId > 0 && !l.serialised && locationId && <SaleBatchPick variationId={l.variationId} locationId={locationId} value={l.layerId ?? ""} qty={l.quantity} sym={sym} onChange={(v) => set(l.key, { layerId: v })} docId={batchDocId} split={l.batches} onSplit={(picks, total) => set(l.key, { batches: picks, quantity: total })} />}
          {kind === "sale" && l.serialised && <button type="button" onClick={() => setPickFor(l.key)} disabled={!locationId} className={`mt-1 block w-full truncate rounded-[10px] border px-3 py-2 text-left text-[13.5px] ${(l.serials?.length ?? 0) === Number(l.quantity) && l.serials?.length ? "border-line text-ink-soft" : "border-accent bg-brand-soft font-semibold text-accent-2"}`}>{l.serials?.length ? serialNote(l.serials) : "Pick the IMEI / serial"}{(l.serials?.length ?? 0) !== Number(l.quantity) ? ` (${l.serials?.length ?? 0} of ${l.quantity})` : ""}</button>}
        </>)} />
      <div className="max-sm:hidden overflow-x-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
        <table ref={table} onKeyDown={grid.onKeyDown} className="dt min-w-[760px] [&_td]:!p-0 [&_td]:align-middle">
          <thead><tr>
            <th className="w-8 num">#</th>
            <th className="min-w-[240px]">Item</th>
            <th className="num w-[110px]">Qty</th>
            {cols.unitPrice && <th className="num w-[120px]">{kind === "sale" ? "Rate" : "Cost each"}</th>}
            {cols.taxMode && <th className="w-[84px]" title="Is tax already inside the price you typed?">Tax in price</th>}
            {cols.discount && <th className="num w-[130px]" colSpan={2}>Discount</th>}
            {cols.tax && <th className="w-[130px]">Tax</th>}
            <th className="num w-[120px]">Total</th>
            {cols.sellInc && <th className="num w-[130px]" title="Optional: change the product's selling price when this stock comes in">New selling price</th>}
            <th className="w-8" />
          </tr></thead>
          <tbody>
            {lines.map((l, i) => {
              const m = lineMath(l); const custom = l.isCustom || l.variationId === 0 || l.sku.startsWith("CUSTOM");
              const rk = contactId && l.variationId ? `${contactId}:${l.variationId}` : "";
              return (
                <tr key={l.key} className={custom ? "bg-indigo-50/30" : undefined}>
                  <td className="!px-2 text-center text-[12px] text-ink-soft">
                    {i + 1}
                    <input type="hidden" name={`lines[${i}].variationId`} value={l.variationId} />
                    <input type="hidden" name={`lines[${i}].name`} value={l.name} />
                    <input type="hidden" name={`lines[${i}].description`} value={kind === "sale" || custom ? l.name : ""} />
                    <input type="hidden" name={`lines[${i}].note`} value={l.note} />
                    <input type="hidden" name={`lines[${i}].quantity`} value={l.quantity} />
                    <input type="hidden" name={`lines[${i}].unitPrice`} value={l.unitPrice} />
                    <input type="hidden" name={`lines[${i}].priceMode`} value={l.priceMode} />
                    <input type="hidden" name={`lines[${i}].discountType`} value={l.discountType} />
                    <input type="hidden" name={`lines[${i}].discountValue`} value={l.discountValue} />
                    <input type="hidden" name={`lines[${i}].taxCategoryId`} value={l.taxCategoryId} />
                    {kind === "purchase" && <input type="hidden" name={`lines[${i}].sellPriceInc`} value={l.sellPriceInc} />}
                    {kind === "sale" && l.serialised && <input type="hidden" name={`lines[${i}].serials`} value={(l.serials ?? []).join("\n")} />}
                    {kind === "sale" && !l.serialised && l.layerId && <input type="hidden" name={`lines[${i}].layerId`} value={l.layerId} />}
                    {kind === "sale" && !l.serialised && !!l.batches?.length && <input type="hidden" name={`lines[${i}].batches`} value={JSON.stringify(l.batches)} />}
                  </td>
                  <td>
                    <div className="relative">
                      <TypeAheadCell<PickedVariation>
                        value={l.name} minChars={1} className={`${cell} font-medium`}
                        inputProps={{ ...gridCell(i, c("item")), "aria-label": `Line ${i + 1} item` }}
                        search={search} optionKey={(o) => String(o.variationId)} renderOption={productOption}
                        onPick={(v) => replaceAt(i, v)}
                        onTextChange={custom ? (name) => set(l.key, { name }) : undefined}
                        extras={(q) => (!custom && q && q !== l.name ? [{ label: `Use "${q}" as a custom item`, hint: "no stock", onSelect: (name) => { setLines((ls) => ls.map((x, j) => (j === i ? { ...makeCustom(name), key: x.key, quantity: x.quantity, unitPrice: x.unitPrice, note: x.note } : x))); grid.focusCell(i, 1); } },
                          ...(canMakeItem ? [{ label: `Create "${q}" as a new product`, hint: "stock counted", onSelect: (name: string) => setNewItem({ line: { ...makeCustom(name), key: l.key, quantity: l.quantity, unitPrice: l.unitPrice, priceMode: l.priceMode, taxCategoryId: l.taxCategoryId, taxRate: l.taxRate, note: l.note }, onBill: true }) }] : [])] : [])}
                      />
                      <span className="pointer-events-none absolute right-1.5 top-1/2 flex -translate-y-1/2 gap-1">
                        {custom && <Badge tone="blue">custom</Badge>}
                        {l.trackBatches && <Badge tone="blue">batch</Badge>}
                        {kind === "purchase" && l.noStock && !custom && <span title="This product doesn't track stock: receiving it adds nothing to stock. Turn on Track stock on the product first."><Badge tone="amber">no stock</Badge></span>}
                      </span>
                    </div>
                    <LineNote value={l.note} onChange={(v) => set(l.key, { note: v })} meta={custom ? "No stock" : [l.sku, l.unit].filter(Boolean).join(" · ")}
                      extra={custom && canMakeItem ? <button type="button" tabIndex={-1} onClick={() => setNewItem({ line: l, onBill: true })} className="shrink-0 rounded border border-brand/40 px-1.5 text-[10.5px] font-medium text-brand hover:bg-brand-soft" title="Save this item in your products, so its stock is counted">+ Create product</button> : l.scanned && <button type="button" tabIndex={-1} onClick={() => setDetailsFor(l.key)} className="shrink-0 rounded border border-brand/40 px-1.5 text-[10.5px] font-medium text-brand hover:bg-brand-soft" title="New product from its barcode — add its price, cost, tax… (optional)">+ Add details</button>} />
                    {kind === "sale" && chooseBatch && !custom && !l.serialised && locationId && (
                      <SaleBatchPick variationId={l.variationId} locationId={locationId} value={l.layerId ?? ""} qty={l.quantity} sym={sym} onChange={(v) => set(l.key, { layerId: v })}
                        docId={batchDocId} split={l.batches} onSplit={(picks, total) => set(l.key, { batches: picks, quantity: total })} />
                    )}
                    {kind === "sale" && l.serialised && (
                      <button type="button" onClick={() => setPickFor(l.key)} disabled={!locationId}
                        className={`mx-2 mb-1 block max-w-full truncate rounded border px-2 py-0.5 text-left font-mono text-[11.5px] ${(l.serials?.length ?? 0) === Number(l.quantity) ? "border-line text-ink-soft" : "border-amber-400 bg-amber-50 text-amber-800"}`}>
                        {l.serials?.length ? serialNote(l.serials) : "Which unit? Pick the IMEI / serial"}{(l.serials?.length ?? 0) !== Number(l.quantity) ? ` (${l.serials?.length ?? 0} of ${l.quantity})` : ""}
                      </button>
                    )}
                  </td>
                  <td>
                    <div className="flex items-center">
                      <input {...gridCell(i, c("qty"))} value={l.quantity} onChange={(e) => set(l.key, { quantity: e.target.value, ...(l.batches?.length ? { batches: [] } : {}) })} onFocus={(e) => e.currentTarget.select()} inputMode="decimal" className={num} aria-label={`Line ${i + 1} quantity`} />
                      {l.unit && <span className="shrink-0 pr-2 text-[11px] uppercase text-ink-soft">{l.unit}</span>}
                    </div>
                  </td>
                  {cols.unitPrice && (
                    <td>
                      {lockPrice ? <input {...gridCell(i, c("rate"))} value={l.unitPrice} readOnly className={num} aria-label={`Line ${i + 1} rate`} title="You can't change the price" /> : <RateCell
                        line={l} kind={kind} sym={sym} priceGroups={priceGroups} cell={num} cellProps={gridCell(i, c("rate"))} label={`Line ${i + 1} rate`}
                        rates={rk ? rates[rk] : undefined} hasContact={!!contactId}
                        onOpen={() => loadRates(l.variationId)}
                        onChange={(v) => set(l.key, { unitPrice: v })}
                      />}
                    </td>
                  )}
                  {cols.taxMode && (
                    <td><select {...gridCell(i, c("mode"))} value={l.priceMode} onChange={(e) => set(l.key, { priceMode: e.target.value as EditLine["priceMode"] })} className={cell} aria-label={`Line ${i + 1} tax mode`}><option value="inclusive">Yes</option><option value="exclusive">No</option></select></td>
                  )}
                  {cols.discount && (
                    <>
                      <td className="w-[52px]"><select {...gridCell(i, c("dtype"))} value={l.discountType} onChange={(e) => set(l.key, { discountType: e.target.value as EditLine["discountType"] })} className={`${cell} !px-1`} aria-label={`Line ${i + 1} discount type`}><option value="">—</option><option value="percentage">%</option><option value="fixed">{sym}</option></select></td>
                      <td><input {...gridCell(i, c("dval"))} value={l.discountValue} onChange={(e) => set(l.key, { discountValue: e.target.value })} onFocus={(e) => e.currentTarget.select()} inputMode="decimal" className={num} aria-label={`Line ${i + 1} discount`} /></td>
                    </>
                  )}
                  {cols.tax && (
                    <td><select {...gridCell(i, c("tax"))} value={l.taxCategoryId} onChange={(e) => { const tc = taxCats.find((x) => String(x.id) === e.target.value); set(l.key, { taxCategoryId: e.target.value, taxRate: tc?.rate ?? 0 }); }} className={cell} aria-label={`Line ${i + 1} tax`}><option value="">No tax</option>{taxCats.map((tc) => <option key={tc.id} value={tc.id}>{tc.name}</option>)}</select></td>
                  )}
                  <td className="!px-2 text-right">
                    <div className="font-semibold tabular-nums">{fmt(m.total, sym)}</div>
                    {m.tax.gt(0) && <div className="text-[10.5px] tabular-nums text-ink-soft">tax {fmt(m.tax, sym)}</div>}
                  </td>
                  {cols.sellInc && (
                    <td><input {...gridCell(i, c("sell"))} value={l.sellPriceInc} onChange={(e) => set(l.key, { sellPriceInc: e.target.value })} inputMode="decimal" placeholder="keep" className={num} aria-label={`Line ${i + 1} selling price`} /></td>
                  )}
                  <td className="text-center"><button type="button" tabIndex={-1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="px-1.5 text-ink-soft hover:text-stop" title="Remove this item (Ctrl+Delete)" aria-label={`Remove ${l.name}`}>✕</button></td>
                </tr>
              );
            })}
            {/* entry row: type the next item here */}
            <tr className="bg-zebra/40">
              <td className="!px-2 text-center text-[12px] text-ink-soft">{lines.length + 1}</td>
              <td colSpan={order.length + 2}>
                <div className="flex items-center">
                  <div className="min-w-0 flex-1">
                    <TypeAheadCell<PickedVariation>
                      key={lines.length}
                      value="" minChars={1} className={cell}
                      placeholder={lines.length ? "Next item: type a name or scan a barcode" : "Type an item name or scan a barcode. Enter adds it."}
                      inputProps={{ ...gridCell(lines.length, 0), autoFocus, "aria-label": "New line item" }}
                      search={search} optionKey={(o) => String(o.variationId)} renderOption={productOption}
                      onPick={(v) => addAt(makeLine(v))}
                      onEnterText={onEnterText}
                      extras={(q) => (q ? [
                        // first, so a scanner's Enter on an unknown barcode opens it (TypeAheadCell takes the first extra row)
                        ...(offerNew && looksLikeBarcode(q) ? [{ label: `Add new product with barcode ${q}`, hint: "looks it up · details later", onSelect: (c: string) => void addFromBarcode(c) }] : []),
                        { label: `Add "${q}" as a custom item`, hint: "no stock · type its rate", onSelect: (name: string) => addAt(makeCustom(name)) },
                        ...(canMakeItem ? [{ label: `Create "${q}" as a new product`, hint: "stock counted", onSelect: (name: string) => setNewItem({ line: makeCustom(name), onBill: false }) }] : []),
                      ] : [])}
                    />
                  </div>
                  <CameraScan label="" title="Scan a barcode with the camera" onScan={(code) => void onCamera(code)} className="mx-1 !h-[26px] shrink-0" />
                </div>
              </td>
            </tr>
          </tbody>
          {lines.length > 0 && (
            <tfoot><tr>
              <td colSpan={2} className="!px-2 py-1.5 text-[12.5px] text-ink-soft">{lines.length} {lines.length === 1 ? "line" : "lines"}</td>
              <td className="!px-2 text-right font-semibold tabular-nums">{fmtQty(lines.reduce((a, l) => a + (Number(l.quantity) || 0), 0))}</td>
              {order.length - 2 - (cols.sellInc ? 1 : 0) > 0 && <td colSpan={order.length - 2 - (cols.sellInc ? 1 : 0)} className="!px-2 text-right text-[12.5px] text-ink-soft">Lines total</td>}
              <td className="!px-2 text-right font-bold tabular-nums">{fmt(t.subtotal, sym)}</td>
              <td colSpan={cols.sellInc ? 2 : 1} />
            </tr></tfoot>
          )}
        </table>
      </div>
      <p className="mt-1.5 text-[11.5px] text-ink-soft max-sm:hidden"><span className="kbd">Enter</span> next cell · <span className="kbd">↑</span><span className="kbd">↓</span> rows · <span className="kbd">Ctrl+Del</span> remove line · <span className="kbd">Ctrl+D</span> copy line · on Rate, <span className="kbd">↓</span> picks a price group or an earlier rate</p>
      {newCode && <QuickProductModal code={newCode} kind={kind} onClose={() => setNewCode(null)} onCreated={(v) => { setNewCode(null); addAt(makeLine(v)); }} />}
      {newItem && (
        <NewItemModal name={newItem.line.name} cost={costBeforeTax(newItem.line)} taxCategoryId={newItem.line.taxCategoryId} onClose={() => setNewItem(null)}
          onCreated={(r) => {
            const { line, onBill } = newItem; setNewItem(null);
            const made = lineFromNewItem(line, makeLine(r.variation), r);
            if (onBill) setLines((ls) => ls.map((x) => (x.key === line.key ? made : x))); else addAt(made);
            toast(`${made.name} saved in your products`);
          }} />
      )}
      {detailsLine?.scanned && (
        <QuickProductModal productId={detailsLine.scanned.productId} kind={kind} onClose={() => setDetailsFor(null)}
          prefill={kind === "sale" ? { price: detailsLine.unitPrice } : { cost: detailsLine.unitPrice, price: detailsLine.sellPriceInc }}
          onSaved={(r) => { const k = detailsLine.key; setDetailsFor(null); toast("Product updated"); void refreshScanned(k, r); }} />
      )}
      {picking && locationId && (
        <UnitPicker title={`Which unit? · ${picking.name}`} need={0} picked={picking.serials ?? []}
          exclude={lines.filter((x) => x.key !== picking.key).flatMap((x) => x.serials ?? [])}
          load={(q) => unitsForSaleAction(picking.variationId, locationId, q)} confirmLabel="Use"
          onPick={(units) => { set(picking.key, { serials: units.map((u) => u.serialNumber), quantity: String(units.length) }); setPickFor(null); }}
          onClose={() => setPickFor(null)} />
      )}
    </div>
  );
}

/** Rate input + SherAcc-style list: price list on the left, this party's earlier rates on the right. */
function RateCell({ line, kind, sym, priceGroups, cell, cellProps, label, rates, hasContact, onOpen, onChange }: {
  line: EditLine; kind: "sale" | "purchase"; sym: string; priceGroups: Array<{ id: number; name: string }>; cell: string; cellProps: Record<string, string>; label: string;
  rates: PastRate[] | "loading" | undefined; hasContact: boolean; onOpen: () => void; onChange: (v: string) => void;
}) {
  const tz = useTimeZone();
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const prices = Object.entries(line.groupPrices ?? {}).filter(([, v]) => v != null && v !== "")
    .map(([k, v]) => ({ label: k === "" ? (kind === "sale" ? "Default price" : "Product cost") : priceGroups.find((g) => String(g.id) === k)?.name ?? `Group ${k}`, rate: String(Number(v)) }))
    .sort((a, b) => (a.label === "Default price" || a.label === "Product cost" ? -1 : b.label === "Default price" || b.label === "Product cost" ? 1 : a.label.localeCompare(b.label)));
  const past = Array.isArray(rates) ? rates : [];
  const options = [...prices.map((p) => p.rate), ...past.map((p) => p.rate)];
  const show = open && (prices.length > 0 || hasContact) && line.variationId > 0;

  useLayoutEffect(() => {
    if (!show) return;
    const r = input.current?.getBoundingClientRect(); if (!r) return;
    const width = 520; const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
    setPos({ left, top: r.bottom + 2 });
  }, [show]);

  return (
    <>
      <input
        ref={input} {...cellProps} value={line.unitPrice} inputMode="decimal" className={cell} aria-label={label}
        onChange={(e) => { onChange(e.target.value); setHi(-1); }}
        onFocus={(e) => { e.currentTarget.select(); setOpen(true); setHi(-1); onOpen(); }}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (!show || !options.length) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => (h + 1) % options.length); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => (h <= 0 ? options.length - 1 : h - 1)); }
          else if (e.key === "Enter" && hi >= 0) { onChange(options[hi]!); setOpen(false); /* not prevented: the grid moves on */ }
          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
        }}
      />
      {show && pos && typeof document !== "undefined" && createPortal(
        <div onMouseDown={(e) => e.preventDefault()} style={{ left: pos.left, top: pos.top, width: 520 }}
          className="fixed z-[200] grid grid-cols-[200px_1fr] overflow-hidden rounded-md border border-line bg-[#fffbea] text-[12.5px] shadow-[0_12px_32px_rgba(16,24,40,.18)]">
          <div className="border-r border-line">
            <div className="bg-zebra px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">Price list</div>
            {prices.length ? prices.map((p, k) => (
              <div key={p.label} onClick={() => { onChange(p.rate); setOpen(false); }} className={`flex cursor-pointer justify-between px-2.5 py-1 ${hi === k ? "bg-brand text-white" : "hover:bg-sel"}`}>
                <span className="truncate">{p.label}</span><span className="tabular-nums">{fmt(p.rate, sym)}</span>
              </div>
            )) : <div className="px-2.5 py-1.5 text-ink-soft">No price list</div>}
          </div>
          <div className="min-w-0">
            <div className="bg-zebra px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-soft">{kind === "sale" ? "Earlier rates to this customer" : "Earlier rates from this supplier"}</div>
            {!hasContact ? <div className="px-2.5 py-1.5 text-ink-soft">Pick the {kind === "sale" ? "customer" : "supplier"} to see earlier rates</div>
              : rates === "loading" || rates === undefined ? <div className="px-2.5 py-1.5 text-ink-soft">Loading…</div>
              : !past.length ? <div className="px-2.5 py-1.5 text-ink-soft">Not {kind === "sale" ? "sold to them" : "bought from them"} before</div>
              : (
                <table className="w-full">
                  <thead><tr className="text-[10.5px] uppercase text-ink-soft"><th className="px-2 py-0.5 text-left font-medium">Date</th><th className="px-2 py-0.5 text-right font-medium">Qty</th><th className="px-2 py-0.5 text-right font-medium">Rate</th><th className="px-2 py-0.5 text-right font-medium">Disc</th></tr></thead>
                  <tbody>
                    {past.map((p, k) => { const idx = prices.length + k; return (
                      <tr key={`${p.docId}-${k}`} onClick={() => { onChange(p.rate); setOpen(false); }} className={`cursor-pointer ${hi === idx ? "bg-brand text-white" : "hover:bg-sel"}`} title={p.docNo ?? undefined}>
                        <td className="px-2 py-1 tabular-nums">{fmtDate(p.date, tz)}</td>
                        <td className="px-2 py-1 text-right tabular-nums">{p.qty}{p.unit ? ` ${p.unit}` : ""}</td>
                        <td className="px-2 py-1 text-right font-semibold tabular-nums">{fmt(p.rate, sym)}</td>
                        <td className="px-2 py-1 text-right tabular-nums">{p.discount ?? "0"}</td>
                      </tr>
                    ); })}
                  </tbody>
                </table>
              )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/** SKU · unit under the item, and the line description (printed under the item on the bill) behind "+ Description". */
function LineNote({ value, onChange, meta, extra }: { value: string; onChange: (v: string) => void; meta: string; extra?: ReactNode }) {
  const [open, setOpen] = useState(!!value);
  return (
    <div className="flex items-start gap-2 px-2 pb-1">
      {meta && <span className="shrink-0 font-mono text-[10.5px] text-ink-soft">{meta}</span>}
      {extra}
      {!open ? (
        <button type="button" tabIndex={-1} onClick={() => setOpen(true)} className="text-[10.5px] font-medium text-brand hover:underline">+ Description</button>
      ) : (
        <textarea value={value} onChange={(e) => onChange(e.target.value)} onBlur={() => { if (!value.trim()) setOpen(false); }} autoFocus={!value} rows={1} maxLength={500}
          placeholder="Description — size, colour, serial, work done…" aria-label="Item description"
          className="block w-full resize-y rounded border border-line bg-white px-1.5 py-0.5 text-[12px] leading-snug focus:border-brand focus:outline-none" />
      )}
    </div>
  );
}
