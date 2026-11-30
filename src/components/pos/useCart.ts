"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Decimal from "decimal.js";
import type { loadDraftAction } from "@/lib/services/sales";
import { useNow } from "@/components/ui/useNow";
import { itemName } from "@/lib/format";
import { parseScaleBarcode, resolveScan, scaleQuantity } from "@/lib/barcode/scan";
import { D, lineMath, newCartKey, whenLabel } from "./types";
import type { Catalog, Item, Stations, Customer, Line } from "./types";
import type { SerialPick } from "@/lib/services/line-scan";

type LoadedDraft = NonNullable<Awaited<ReturnType<typeof loadDraftAction>>>;
type Discount = "" | "fixed" | "percentage";
type OrderType = "dine_in" | "takeaway" | "delivery" | null;

/**
 * The cart as kept on this device, so a reload, a power cut or a trip to another screen does not lose it. `cartKey`
 * is kept with it: a bill whose answer was lost must still be recognised as the same bill when it is sent again.
 */
type SavedCart = {
  v: 1; at: number; cartKey: string; lines: Line[]; customer: Customer | null; priceGroupId: number | null;
  draftId: number | null; draftOrigin: string | null; discountType: Discount; discountValue: string;
  orderType: OrderType; promisedMins: number; later: { date: string; time: string } | null; stationId: number | null;
};
/** A cart older than this is yesterday's: it is dropped rather than brought back. */
const CART_TTL_MS = 12 * 60 * 60 * 1000;
function readSavedCart(key: string): SavedCart | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const c = JSON.parse(raw) as SavedCart;
    if (c?.v !== 1 || !Array.isArray(c.lines) || typeof c.at !== "number" || Date.now() - c.at > CART_TTL_MS) { localStorage.removeItem(key); return null; }
    return c;
  } catch { return null; }
}

/**
 * Everything the cashier is building before a bill is posted: the lines, the customer, prices, discounts,
 * the order-mode fields (type, station, later date) and the derived totals. No I/O — posting lives in PosScreen.
 */
export function useCart({
  catalog,
  findItems,
  stations,
  initialCustomer,
  defaultPriceGroupId,
  roundToWhole,
  defaultBillDiscount,
  onAdd,
  onClear,
  storageKey = null,
  skipRestore = false,
  onRestore,
  lookupSerial,
  onSerialRefused,
  onPickUnit,
}: {
  catalog: Catalog;
  /**
   * Only when the catalogue is not the whole range (posCatalog `complete` false): finds items on the server by what
   * was typed / scanned or by id. PosScreen adds what it finds to `catalog`.
   */
  findItems?: (ask: { q?: string; ids?: number[] }) => Promise<Item[]>;
  stations: Stations;
  initialCustomer: Customer | null;
  defaultPriceGroupId: number | null;
  roundToWhole: boolean;
  defaultBillDiscount: "" | "fixed" | "percentage";
  /** Runs after a line is added (PosScreen closes the receipt popup). */
  onAdd?: () => void;
  /** Runs when the cart is reset (PosScreen closes the pay sheet). */
  onClear?: () => void;
  /** Where the cart is kept on this device between page loads; null = not kept (practice mode). */
  storageKey?: string | null;
  /** The page was opened for one kept bill (`?draftId=`): that bill is loaded, the saved cart is not brought back. */
  skipRestore?: boolean;
  /** A saved cart came back after a reload (PosScreen says so). */
  onRestore?: (lineCount: number) => void;
  /** A scanned code that is no barcode: is it an IMEI in stock here? (PosScreen asks the server) */
  lookupSerial?: (q: string) => Promise<SerialPick>;
  /** The IMEI exists but can't be sold here ("is sold (INV-…)"). */
  onSerialRefused?: (message: string) => void;
  /** A serial-tracked item tapped / searched without its IMEI: PosScreen asks "Which unit?" (then calls addSerial). */
  onPickUnit?: (item: Item, qty: number) => void;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  /** Travels with every attempt to post this cart, so a retry after a lost answer returns the bill already made. */
  const cartKey = useRef(newCartKey());
  const [customer, setCustomer] = useState<Customer | null>(initialCustomer);
  const [priceGroupId, setPriceGroupId] = useState<number | null>(
    initialCustomer ? initialCustomer.priceGroupId ?? initialCustomer.groupPriceGroupId ?? defaultPriceGroupId : defaultPriceGroupId
  );
  const [draftId, setDraftId] = useState<number | null>(null);
  const [draftOrigin, setDraftOrigin] = useState<string | null>(null);
  const [discountType, setDiscountType] = useState<Discount>(defaultBillDiscount);
  const [discountValue, setDiscountValue] = useState("");
  /** Cart line whose rate is being typed over (needs `pos.edit_price`); `text` is the raw input. */
  const [priceEdit, setPriceEdit] = useState<{ key: string; text: string } | null>(null);
  /** Variation most recently added (tap or scan): its cart line is highlighted. */
  const [lastAddedId, setLastAddedId] = useState<number | null>(null);
  // ★ Featured (products.md §Featured) is the opening tab when anything is featured; null = All
  const [cat, setCat] = useState<number | null | "featured">(() => (catalog.items.some((i) => i.isFeatured) ? "featured" : null));
  const [q, setQ] = useState("");
  // Product variants (modules/products.md §Variants): grouped = one tile per product with its variants as chips;
  // separate = every variant is its own tile ("Broiler - Alpha"). Remembered per device.
  const [groupVariants, setGroupVariantsState] = useState(true);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the device preference once on mount (pre-dates the split)
  useEffect(() => { try { if (localStorage.getItem("pos.variants") === "separate") setGroupVariantsState(false); } catch {} }, []);
  const setGroupVariants = (v: boolean) => { setGroupVariantsState(v); try { localStorage.setItem("pos.variants", v ? "grouped" : "separate"); } catch {} };
  // Kitchen & Order Mode state
  const [orderType, setOrderType] = useState<OrderType>(null);
  const [promisedMins, setPromisedMins] = useState<number>(10);
  /** An order for later today / tomorrow / any future day: any product can be booked; null = now. */
  const [later, setLater] = useState<{ date: string; time: string } | null>(null);
  const [stationId, setStationId] = useState<number | null>(stations[0]?.id ?? null);
  /** Phones / small tablets (< md) show one pane at a time: the product grid or the cart. */
  const [mobilePane, setMobilePane] = useState<"products" | "cart">("products");

  const isFuture = later != null;
  // A cart becomes an order when it has cutting / kitchen items, an order type, or a later delivery date.
  const isKitchenCart = lines.some((l) => l.requiresProcessing) || orderType != null || isFuture;
  const laterAt = later ? new Date(`${later.date}T${later.time || "10:00"}`) : null;
  const now = useNow(); // "that time has passed" check (render stays pure)
  const laterLabel = laterAt ? whenLabel(laterAt) : "";

  // ----- catalogue -----
  /** core item variation id → its variants */
  const variantsOf = useMemo(() => {
    const m = new Map<number, Item[]>();
    for (const i of catalog.items) if (i.baseVariationId) m.set(i.baseVariationId, [...(m.get(i.baseVariationId) ?? []), i]);
    return m;
  }, [catalog.items]);
  const items = useMemo(() => {
    const t = q.trim().toLowerCase();
    const shown = catalog.items.filter(
      // a search looks through everything, not just the Featured tab
      (i) => (cat == null || (cat === "featured" ? !!t || i.isFeatured : i.categoryId === cat)) && (!t || itemName(i.name, i.variation).toLowerCase().includes(t) || i.sku.toLowerCase().includes(t) || i.barcode === q.trim())
    );
    if (!groupVariants) return shown;
    // grouped: a variant rides on its core item's tile; it gets a tile of its own only when the search found it but not its core ("alpha")
    const ids = new Set(shown.map((i) => i.variationId));
    return shown.filter((i) => !i.baseVariationId || !ids.has(i.baseVariationId));
  }, [catalog.items, cat, q, groupVariants]);

  // past the catalogue: what the cashier types is looked up on the server too (a short pause, the latest answer wins);
  // the matches join the catalogue, so the grid above shows them like the rest
  // `searching` is on from the keystroke until the latest lookup answers (an older answer never clears it)
  const [answered, setAnswered] = useState("");
  const searchSeq = useRef(0);
  const qt = q.trim();
  const searching = !!findItems && qt.length >= 2 && answered !== qt;
  useEffect(() => {
    const seq = ++searchSeq.current;
    if (!findItems || qt.length < 2) return;
    const h = setTimeout(() => { void findItems({ q: qt }).finally(() => { if (searchSeq.current === seq) setAnswered(qt); }); }, 250);
    return () => clearTimeout(h);
  }, [qt, findItems]);

  const priceOf = useCallback((i: Item, pg: number | null = priceGroupId) => Number((pg != null && i.groupPrices[String(pg)]) || i.sellPriceInc), [priceGroupId]);

  const prevPg = useRef(priceGroupId);
  useEffect(() => {
    if (prevPg.current === priceGroupId) return;
    prevPg.current = priceGroupId;
    setLines((ls) => {
      return ls.map((l) => {
        const it = catalog.items.find((i) => i.variationId === l.variationId);
        return it ? { ...l, unitPrice: priceOf(it, priceGroupId) } : l;
      });
    });
  }, [priceGroupId, catalog.items, priceOf]);

  const add = useCallback(
    (i: Item, qty = 1) => {
      if (i.serialised && onPickUnit) { onPickUnit(i, Math.max(1, Math.round(qty))); return; }
      setLastAddedId(i.variationId);
      setLines((ls) => {
        const ex = ls.find((l) => l.variationId === i.variationId && !l.serial);
        if (ex) return ls.map((l) => (l === ex ? { ...l, quantity: +(l.quantity + qty).toFixed(3) } : l));
        return [
          ...ls,
          {
            key: `${i.variationId}-${Date.now()}`,
            variationId: i.variationId,
            name: itemName(i.name, i.variation),
            sku: i.sku,
            unit: i.unit ?? "",
            quantity: qty,
            unitPrice: priceOf(i),
            discountType: "",
            discountValue: 0,
            taxCategoryId: i.taxCategoryId,
            taxRate: i.taxRate,
            soldByWeight: !!i.soldByWeight,
            requiresProcessing: !!i.requiresProcessing,
            note: "",
          },
        ];
      });
      onAdd?.();
    },
    [priceOf, onAdd, onPickUnit]
  );

  const setLine = (k: string, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));
  /** The core item and its variants a cart line can switch between (none → the item has no variants). */
  const variantChoices = (variationId: number) => {
    const it = catalog.items.find((i) => i.variationId === variationId);
    const coreId = it?.baseVariationId ?? variationId;
    const vs = variantsOf.get(coreId);
    const core = catalog.items.find((i) => i.variationId === coreId);
    return vs?.length && core ? [core, ...vs] : [];
  };
  /** Switch a cart line to another variant of the same item; a hand-changed rate is kept, otherwise the new item's price applies. */
  const switchVariant = (l: Line, to: Item) => {
    const rateChanged = Math.abs(l.unitPrice - listPriceOf(l)) > 0.00005;
    setLine(l.key, { variationId: to.variationId, name: itemName(to.name, to.variation), sku: to.sku, ...(rateChanged ? {} : { unitPrice: priceOf(to) }) });
  };
  /** Price the line would carry untouched (catalog / price group) — to show that a rate was changed. */
  const listPriceOf = (l: Line) => { const it = catalog.items.find((i) => i.variationId === l.variationId); return it ? priceOf(it) : l.unitPrice; };
  const commitPrice = () => {
    if (!priceEdit) return;
    const v = Number(priceEdit.text);
    if (priceEdit.text.trim() !== "" && Number.isFinite(v) && v >= 0) setLine(priceEdit.key, { unitPrice: Math.round(v * 10000) / 10000 });
    setPriceEdit(null);
  };
  /** One line per phone: the IMEI's unit at qty 1 (a second scan of the same IMEI is ignored). */
  const addSerial = (i: Item, serial: string, warrantyUntil: string | null, used?: { price?: number; label?: string }) => {
    setLastAddedId(i.variationId);
    setLines((ls) => ls.some((l) => l.serial === serial) ? ls : [...ls, {
      key: `${i.variationId}-${serial}`, variationId: i.variationId, name: itemName(i.name, i.variation) + (used?.label ? ` (${used.label})` : ""), sku: i.sku, unit: i.unit ?? "", quantity: 1,
      unitPrice: used?.price ?? priceOf(i), discountType: "", discountValue: 0, taxCategoryId: i.taxCategoryId, taxRate: i.taxRate,
      soldByWeight: false, requiresProcessing: !!i.requiresProcessing, note: "", serial, warrantyUntil,
    }]);
    onAdd?.();
  };
  /**
   * Enter in the search box — usually a scanner (modules/products.md §Scanning). Order: the exact barcode, the exact
   * SKU (any letter case), a weighing-scale label (adds the weight inside it), an IMEI / serial, then the first name match.
   * A SKU is never matched by part ("12" must not add "SKU-1234").
   */
  const onSearchEnter = async (scanned?: string) => {
    // `scanned`: a code from the camera (CameraScan) — the same path as a scanner typing it and pressing Enter
    const code = (typeof scanned === "string" ? scanned : q).trim();
    if (!code) return;
    let hit = resolveScan(code, catalog.items, catalog.scaleBarcode);
    let known: readonly Item[] = catalog.items;
    if (!hit && findItems) {
      // not among the items loaded: the exact barcode / SKU (or a scale label's item code) on the server
      const scale = parseScaleBarcode(code, catalog.scaleBarcode);
      const found = (await Promise.all([findItems({ q: code }), scale ? findItems({ q: scale.itemCode.replace(/^0+(?=.)/, "") }) : Promise.resolve([] as Item[])])).flat();
      known = [...catalog.items, ...found];
      hit = resolveScan(code, known, catalog.scaleBarcode);
    }
    if (hit) {
      if (hit.via === "scale") {
        // a price label: the weight is the price ÷ the price per kg (decimal math, lib/barcode/scan.ts)
        const qty = Number(scaleQuantity(hit, priceOf(hit.item)));
        if (qty > 0) add(hit.item, qty);
      } else add(hit.item);
      setQ("");
      return;
    }
    // not a barcode but shaped like an IMEI / serial: ask before falling back to the first name match
    if (lookupSerial && /^[A-Za-z0-9][A-Za-z0-9 -]{5,}$/.test(code) && /\d/.test(code)) {
      const r = await lookupSerial(code).catch(() => null);
      if (r?.ok) {
        const it = known.find((i) => i.variationId === r.variationId) ?? (findItems ? (await findItems({ ids: [r.variationId] }))[0] : undefined);
        if (it) { addSerial(it, r.serial, r.warrantyUntil, { price: r.price, label: r.label }); setQ(""); return; }
        onSerialRefused?.("This phone is not sold at this counter");
        return;
      }
      if (r && !r.ok) { onSerialRefused?.(r.message); return; }
    }
    // a camera code that is not a barcode / SKU / IMEI: put it in the search box so the list shows what matches
    if (typeof scanned === "string") { setQ(code); return; }
    // the name search; the list above also matches part of a SKU, but Enter only takes a name match
    const lc = code.toLowerCase();
    const pick = items.find((i) => itemName(i.name, i.variation).toLowerCase().includes(lc))
      ?? (findItems ? known.find((i) => itemName(i.name, i.variation).toLowerCase().includes(lc)) : undefined);
    if (pick) {
      add(pick);
      setQ("");
    }
  };

  // ----- totals -----
  const sub = lines.reduce((a, l) => a.plus(lineMath(l).total), new Decimal(0));
  const tax = lines.reduce((a, l) => a.plus(lineMath(l).tax), new Decimal(0));
  const disc = discountType === "percentage" ? sub.mul(D(discountValue)).div(100) : D(discountValue);
  const raw = Decimal.max(sub.minus(disc), 0);
  const total = roundToWhole ? raw.toDecimalPlaces(0) : raw.toDecimalPlaces(2);

  // ----- kept on this device -----
  const [restored, setRestored] = useState(false);
  /** Bring back the cart kept on this device, with the items it may still sell (`have`). */
  const restoreCart = (c: SavedCart | null, have: readonly Item[]) => {
    // items no longer sold here are dropped; a kept bill's own lines are left as they were saved
    const known = new Set(have.map((i) => i.variationId));
    const kept = c ? c.lines.filter((l) => c.draftId != null || known.has(l.variationId)).map((l) => ({ ...l, qtyText: undefined })) : [];
    if (c && kept.length) {
      cartKey.current = c.cartKey || cartKey.current;
      prevPg.current = c.priceGroupId; // saved lines keep their saved prices: the re-price effect stays quiet
      setPriceGroupId(c.priceGroupId);
      setLines(kept);
      setCustomer(initialCustomer ?? c.customer); // opened for a customer (?customer=): the cart is now theirs
      setDraftId(c.draftId);
      setDraftOrigin(c.draftOrigin);
      setDiscountType(c.discountType);
      setDiscountValue(c.discountValue);
      setOrderType(c.orderType);
      setPromisedMins(c.promisedMins);
      setLater(c.later);
      if (c.stationId != null && stations.some((st) => st.id === c.stationId)) setStationId(c.stationId);
      onRestore?.(kept.length);
    }
    setRestored(true);
  };
  useEffect(() => {
    const c = storageKey && !skipRestore ? readSavedCart(storageKey) : null;
    if (c && findItems) {
      // the catalogue is not the whole range: ask the server for the cart's items it does not hold, then restore
      const missing = [...new Set(c.lines.map((l) => l.variationId))].filter((id) => !catalog.items.some((i) => i.variationId === id));
      if (missing.length) { void findItems({ ids: missing }).catch(() => [] as Item[]).then((rows) => restoreCart(c, [...catalog.items, ...rows])); return; }
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the saved cart once on mount (the server cannot know it)
    restoreCart(c, catalog.items);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);
  useEffect(() => {
    if (!restored || !storageKey) return;
    try {
      if (!lines.length && draftId == null) { localStorage.removeItem(storageKey); return; }
      const c: SavedCart = { v: 1, at: Date.now(), cartKey: cartKey.current, lines, customer, priceGroupId, draftId, draftOrigin, discountType, discountValue, orderType, promisedMins, later, stationId };
      localStorage.setItem(storageKey, JSON.stringify(c));
    } catch { /* storage full or blocked: the cart simply is not kept */ }
  }, [restored, storageKey, lines, customer, priceGroupId, draftId, draftOrigin, discountType, discountValue, orderType, promisedMins, later, stationId]);

  const clear = useCallback(() => {
    cartKey.current = newCartKey(); // a new cart is a new bill: never answered with the last one
    setLines([]);
    setLastAddedId(null);
    setCustomer(null);
    setDraftId(null);
    setDraftOrigin(null);
    setDiscountType(defaultBillDiscount);
    setDiscountValue("");
    onClear?.();
    setOrderType(null);
    setLater(null);
    setMobilePane("products");
  }, [defaultBillDiscount, onClear]);

  /** Load a parked / office draft into the cart (prices and customer as saved). */
  const applyDraft = (d: LoadedDraft) => {
    setLastAddedId(null);
    setDraftId(d.id);
    setDraftOrigin(d.source ?? d.subType ?? "pos");
    // Saved lines keep their saved prices: mark the group as "already applied" so the re-price effect stays quiet.
    prevPg.current = d.priceGroupId ?? defaultPriceGroupId;
    setPriceGroupId(d.priceGroupId ?? defaultPriceGroupId);
    setOrderType(d.orderType ?? null);
    if (d.stationId) setStationId(d.stationId);
    setDiscountType((d.discountType as "" | "fixed" | "percentage") || defaultBillDiscount);
    setDiscountValue(Number(d.discountValue) ? String(Number(d.discountValue)) : "");
    setLines(
      d.lines.map((l, i) => ({
        key: `${l.variationId}-${i}`,
        variationId: l.variationId,
        name: l.name,
        sku: l.sku,
        unit: l.unit,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountType: (l.discountType as "" | "fixed" | "percentage") ?? "",
        discountValue: l.discountValue,
        taxCategoryId: l.taxCategoryId,
        taxRate: l.taxRate,
        soldByWeight: catalog.items.find((it) => it.variationId === l.variationId)?.soldByWeight ?? false,
        requiresProcessing: l.isKitchenItem || (catalog.items.find((it) => it.variationId === l.variationId)?.requiresProcessing ?? false),
        note: l.note ?? "",
      }))
    );
    // past the catalogue: fetch the bill's items it does not hold, for their weighed / kitchen flags and re-pricing
    const missing = findItems ? d.lines.map((l) => l.variationId).filter((id) => !catalog.items.some((i) => i.variationId === id)) : [];
    if (missing.length) void findItems!({ ids: missing }).then((rows) => {
      const by = new Map(rows.map((i) => [i.variationId, i]));
      setLines((ls) => ls.map((l) => { const it = by.get(l.variationId); return it ? { ...l, soldByWeight: !!it.soldByWeight, requiresProcessing: l.requiresProcessing || !!it.requiresProcessing } : l; }));
    }).catch(() => {});
    // The bill's own customer (never the previous cart's, never "whoever is in the first 12 of the list").
    setCustomer(d.customer ? { ...d.customer, due: "0", groupPriceGroupId: null, groupDiscount: null } : null);
  };

  return {
    lines, setLines, customer, setCustomer, priceGroupId, setPriceGroupId, draftId, draftOrigin,
    discountType, setDiscountType, discountValue, setDiscountValue, priceEdit, setPriceEdit,
    cat, setCat, q, setQ, groupVariants, setGroupVariants,
    orderType, setOrderType, promisedMins, setPromisedMins, later, setLater, stationId, setStationId,
    mobilePane, setMobilePane,
    isFuture, isKitchenCart, laterAt, now, laterLabel,
    variantsOf, items, searching, priceOf, add, addSerial, setLine, variantChoices, switchVariant, listPriceOf, commitPrice, onSearchEnter, lastAddedId,
    sub, tax, disc, total,
    clear, applyDraft, cartKey,
  };
}
