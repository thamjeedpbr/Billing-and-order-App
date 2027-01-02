"use client";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Decimal from "decimal.js";
import { lookupKey, settleRestored } from "./catalogue-lookup";
import type { loadDraftAction } from "@/lib/services/sales";
import type { loadOrderForEdit } from "@/lib/services/order-edit";
import { useNow } from "@/components/ui/useNow";
import { itemName } from "@/lib/format";
import { resolveScan, scaleQuantity } from "@/lib/barcode/scan";
import { billMath, lineMath, newCartKey, whenLabel, ymd } from "./types";
import type { Catalog, Item, Stations, Customer, Line } from "./types";
import type { SerialPick } from "@/lib/services/line-scan";

type LoadedDraft = NonNullable<Awaited<ReturnType<typeof loadDraftAction>>>;
type LoadedOrder = Extract<Awaited<ReturnType<typeof loadOrderForEdit>>, { ok: true }>["data"];
/** The cart is an order being changed: saved on the same order and token (order-edit.ts). `seen` = as it was opened. */
export type EditingOrder = { id: number; token: string; seen: string; paid: string; /** it was booked for another day */ booked: boolean };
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
  editing?: EditingOrder | null;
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
  catalog: baseCatalog,
  stations,
  initialCustomer,
  defaultPriceGroupId,
  roundToWhole,
  defaultBillDiscount,
  discountNeedsItems = false,
  onAdd,
  onClear,
  storageKey = null,
  skipRestore = false,
  onRestore,
  lookupSerial,
  onSerialRefused,
  onPickUnit,
  fetchItems,
  addUnknown,
}: {
  catalog: Catalog;
  stations: Stations;
  initialCustomer: Customer | null;
  defaultPriceGroupId: number | null;
  roundToWhole: boolean;
  defaultBillDiscount: "" | "fixed" | "percentage";
  /** Simple screen: the first item of a cart starts without a bill discount, so one left from a cart emptied line by line never reaches the next customer. */
  discountNeedsItems?: boolean;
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
  /** The page carried only part of a big catalogue (`catalog.more`): search / scan / a category asks the server for the rest. */
  fetchItems?: (by: { q?: string; categoryId?: number; ids?: number[] }) => Promise<Item[]>;
  /**
   * Scan to add (modules/products.md): a barcode no item has — PosScreen makes the product (or opens the New product
   * window) and hands back the new item for the cart; null = nothing to add now.
   */
  addUnknown?: (code: string) => Promise<Item | null>;
}) {
  // ----- items found on the server (a business with more items than the page carries) -----
  const [extra, setExtra] = useState<Item[]>([]);
  const catalog = useMemo(() => {
    if (!extra.length) return baseCatalog;
    const ids = new Set(baseCatalog.items.map((i) => i.variationId));
    const add = extra.filter((i) => !ids.has(i.variationId));
    return add.length ? { ...baseCatalog, items: [...baseCatalog.items, ...add] } : baseCatalog;
  }, [baseCatalog, extra]);
  const asked = useRef(new Set<string>());
  /** null = the server could not be asked (offline): not the same as "nothing found". */
  const ask = useCallback(async (by: { q?: string; categoryId?: number; ids?: number[] }): Promise<Item[] | null> => {
    if (!baseCatalog.more || !fetchItems) return [];
    const found = await fetchItems(by).catch(() => null);
    if (!found) return null;
    if (found.length) setExtra((ex) => { const have = new Set(ex.map((i) => i.variationId)); const add = found.filter((i) => !have.has(i.variationId)); return add.length ? [...ex, ...add] : ex; });
    return found;
  }, [baseCatalog.more, fetchItems]);
  /** An item made or changed at the counter (Scan to add / Add details): it joins the list, replacing its old copy. */
  const upsertItem = useCallback((it: Item) => setExtra((ex) => [...ex.filter((i) => i.variationId !== it.variationId), it]), []);
  const [lines, setLines] = useState<Line[]>([]);
  /** Travels with every attempt to post this cart, so a retry after a lost answer returns the bill already made. */
  const cartKey = useRef(newCartKey());
  const [customer, setCustomer] = useState<Customer | null>(initialCustomer);
  const [priceGroupId, setPriceGroupId] = useState<number | null>(
    initialCustomer ? initialCustomer.priceGroupId ?? initialCustomer.groupPriceGroupId ?? defaultPriceGroupId : defaultPriceGroupId
  );
  const [draftId, setDraftId] = useState<number | null>(null);
  const [draftOrigin, setDraftOrigin] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditingOrder | null>(null);
  const [discountType, setDiscountType] = useState<Discount>(defaultBillDiscount);
  const [discountValue, setDiscountValue] = useState("");
  /** Cart line whose rate is being typed over (needs `pos.edit_price`); `text` is the raw input. */
  const [priceEdit, setPriceEdit] = useState<{ key: string; text: string } | null>(null);
  /** Variation most recently added (tap or scan): its cart line is highlighted. */
  const [lastAddedId, setLastAddedId] = useState<number | null>(null);
  // ★ Featured (products.md §Featured) is the opening tab when anything is featured; null = All
  const [cat, setCat] = useState<number | null | "featured">(() => (catalog.items.some((i) => i.isFeatured) ? "featured" : null));
  const [q, setQ] = useState("");
  // a big catalogue: what the cashier types (after a pause) and each category tab also look on the server, once each
  const lookup = baseCatalog.more ? lookupKey(q, cat) : null;
  /** Lookups the server has answered (or could not): until then an empty grid says it is still looking. */
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const looking = lookup != null && !answered.has(lookup);
  useEffect(() => {
    if (!lookup || asked.current.has(lookup)) return;
    const typed = lookup.startsWith("q:");
    const timer = setTimeout(async () => {
      asked.current.add(lookup);
      const found = await ask(typed ? { q: lookup.slice(2) } : { categoryId: Number(lookup.slice(2)) });
      if (!found) asked.current.delete(lookup); // offline: typing it again asks again
      setAnswered((a) => new Set(a).add(lookup));
    }, typed ? 250 : 0);
    return () => clearTimeout(timer);
  }, [lookup, ask]);
  // Product variants (modules/products.md §Variants): grouped = one tile per product with its variants as chips;
  // separate = every variant is its own tile ("Broiler - Alpha"). Remembered per device.
  const [groupVariants, setGroupVariantsState] = useState(true);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the device preference once on mount (pre-dates the split)
  useEffect(() => { try { if (localStorage.getItem("pos.variants") === "separate") setGroupVariantsState(false); } catch {} }, []);
  const setGroupVariants = useCallback((v: boolean) => { setGroupVariantsState(v); try { localStorage.setItem("pos.variants", v ? "grouped" : "separate"); } catch {} }, []);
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
  // each item's lower-case name / Arabic name / SKU, built once per catalogue rather than on every key press
  // ("\0" between them: a search term never spans two)
  const searchKey = useMemo(() => new Map(catalog.items.map((i) => [i, `${itemName(i.name, i.variation)}\0${i.nameAr ?? ""}\0${i.sku}`.toLowerCase()])), [catalog.items]);
  const visible = useCallback((raw: string) => {
    const t = raw.trim().toLowerCase();
    const shown = catalog.items.filter(
      // a search looks through everything, not just the Featured tab
      (i) => (cat == null || (cat === "featured" ? !!t || i.isFeatured : i.categoryId === cat)) && (!t || !!searchKey.get(i)?.includes(t) || i.barcode === raw.trim())
    );
    if (!groupVariants) return shown;
    // grouped: a variant rides on its core item's tile; it gets a tile of its own only when the search found it but not its core ("alpha")
    const ids = new Set(shown.map((i) => i.variationId));
    return shown.filter((i) => !i.baseVariationId || !ids.has(i.baseVariationId));
  }, [catalog.items, searchKey, cat, groupVariants]);
  // the grid follows the search box a beat behind on a slow tablet: typing (or a scanner's burst) stays responsive
  const shownQ = useDeferredValue(q);
  const items = useMemo(() => visible(shownQ), [visible, shownQ]);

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

  const linesRef = useRef(lines);
  useEffect(() => { linesRef.current = lines; }, [lines]);
  const startDiscount = useCallback(() => { if (discountNeedsItems && !linesRef.current.length) setDiscountValue(""); }, [discountNeedsItems]);
  const add = useCallback(
    (i: Item, qty = 1) => {
      if (i.serialised && onPickUnit) { onPickUnit(i, Math.max(1, Math.round(qty))); return; }
      startDiscount();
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
    [priceOf, onAdd, onPickUnit, startDiscount]
  );

  /** Hold a tile: one fewer of that item (the line added last), the line goes at 0. Returns whether any is left to take off. */
  const takeOne = useCallback((variationIds: readonly number[]) => {
    const ls = linesRef.current;
    let idx = -1;
    for (let k = ls.length - 1; k >= 0; k--) if (variationIds.includes(ls[k]!.variationId)) { idx = k; break; }
    if (idx < 0) return false;
    const q = +(ls[idx]!.quantity - 1).toFixed(3);
    const next = q > 0 ? ls.map((l, k) => (k === idx ? { ...l, quantity: q, qtyText: undefined } : l)) : ls.filter((_, k) => k !== idx);
    linesRef.current = next;
    setLines(next);
    return next.some((l) => variationIds.includes(l.variationId));
  }, []);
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
    startDiscount();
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
    // not among the items this page carries: a big catalogue looks the code up on the server first
    let found: Item[] = [];
    if (!hit && baseCatalog.more) { found = (await ask({ q: code })) ?? []; hit = resolveScan(code, found, catalog.scaleBarcode); }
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
        const it = catalog.items.find((i) => i.variationId === r.variationId);
        if (it) { addSerial(it, r.serial, r.warrantyUntil, { price: r.price, label: r.label }); setQ(""); return; }
        onSerialRefused?.("This phone is not sold at this counter");
        return;
      }
      if (r && !r.ok) { onSerialRefused?.(r.message); return; }
    }
    // a product barcode no item has: Scan to add makes it a product and puts it in the cart
    if (addUnknown && /^\d{8,14}$/.test(code)) {
      setQ("");
      const it = await addUnknown(code);
      if (it) { upsertItem(it); add(it); }
      return;
    }
    // a camera code that is not a barcode / SKU / IMEI: put it in the search box so the list shows what matches
    if (typeof scanned === "string") { setQ(code); return; }
    // the name search; the list above also matches part of a SKU, but Enter only takes a name match
    const lc = code.toLowerCase();
    const byName = (i: Item) => itemName(i.name, i.variation).toLowerCase().includes(lc) || !!i.nameAr?.toLowerCase().includes(lc);
    const pick = visible(code).find(byName) ?? found.find(byName); // what the box says now, not the grid a beat behind
    if (pick) {
      add(pick);
      setQ("");
    }
  };

  // ----- totals -----
  const sub = lines.reduce((a, l) => a.plus(lineMath(l).total), new Decimal(0));
  const tax = lines.reduce((a, l) => a.plus(lineMath(l).tax), new Decimal(0));
  const { disc, total } = billMath(sub, discountType, discountValue, roundToWhole);

  // ----- kept on this device -----
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const c = storageKey && !skipRestore ? readSavedCart(storageKey) : null;
    // items no longer sold here are dropped; a kept bill's own lines are left as they were saved. A big catalogue's
    // page does not carry every item: the ones it lacks stay, and the server says below which are still sold
    const known = new Set(catalog.items.map((i) => i.variationId));
    const ownBill = c != null && (c.draftId != null || c.editing != null);
    const kept = c ? c.lines.filter((l) => ownBill || baseCatalog.more || known.has(l.variationId)).map((l) => ({ ...l, qtyText: undefined })) : [];
    /* eslint-disable react-hooks/set-state-in-effect -- reads the saved cart once on mount (the server cannot know it) */
    if (c && kept.length) {
      cartKey.current = c.cartKey || cartKey.current;
      prevPg.current = c.priceGroupId; // saved lines keep their saved prices: the re-price effect stays quiet
      const opened = c.editing ? null : initialCustomer; // an order being changed stays its own customer's
      // opened for a customer: their price group, and the effect below re-prices the kept lines
      const pg = opened && c.draftId == null ? opened.priceGroupId ?? opened.groupPriceGroupId ?? defaultPriceGroupId : c.priceGroupId;
      setPriceGroupId(pg);
      setLines(kept);
      setCustomer(opened ?? c.customer); // opened for a customer (?customer=): the cart is now theirs
      setDraftId(c.draftId);
      setDraftOrigin(c.draftOrigin);
      setEditing(c.editing ?? null);
      setDiscountType(c.discountType);
      setDiscountValue(c.discountValue);
      setOrderType(c.orderType);
      setPromisedMins(c.promisedMins);
      setLater(c.later);
      if (c.stationId != null && stations.some((st) => st.id === c.stationId)) setStationId(c.stationId);
      const ids = [...new Set(kept.map((l) => l.variationId).filter((id) => !known.has(id)))].slice(0, 300); // one answer's worth
      if (!baseCatalog.more || !ids.length) onRestore?.(kept.length);
      else void ask({ ids }).then((found) => {
        if (!found) return onRestore?.(kept.length); // offline: the cart stays as it was; the bill itself is checked when it is posted
        const prices = new Map(found.map((i) => [i.variationId, priceOf(i, pg)]));
        const how = { asked: new Set(ids), prices, saved: kept, keepAll: ownBill, reprice: !ownBill && pg !== c.priceGroupId };
        setLines((ls) => settleRestored(ls, how));
        const back = settleRestored(kept, how).length;
        if (back) onRestore?.(back);
      });
    }
    setRestored(true);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);
  // Kept a moment after the last change, not on every key press (a big cart is a big synchronous write); a page being
  // closed or hidden writes at once.
  const pendingSave = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!restored || !storageKey) return;
    const save = () => {
      pendingSave.current = null;
      try {
        if (!lines.length && draftId == null && !editing) { localStorage.removeItem(storageKey); return; }
        const c: SavedCart = { v: 1, at: Date.now(), cartKey: cartKey.current, lines, customer, priceGroupId, draftId, draftOrigin, discountType, discountValue, orderType, promisedMins, later, stationId, editing };
        localStorage.setItem(storageKey, JSON.stringify(c));
      } catch { /* storage full or blocked: the cart simply is not kept */ }
    };
    pendingSave.current = save;
    const t = setTimeout(save, 300);
    return () => clearTimeout(t);
  }, [restored, storageKey, lines, customer, priceGroupId, draftId, draftOrigin, discountType, discountValue, orderType, promisedMins, later, stationId, editing]);
  useEffect(() => {
    const flush = () => pendingSave.current?.();
    const onHide = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => { flush(); window.removeEventListener("pagehide", flush); document.removeEventListener("visibilitychange", onHide); };
  }, []);

  const clear = useCallback(() => {
    cartKey.current = newCartKey(); // a new cart is a new bill: never answered with the last one
    setLines([]);
    setLastAddedId(null);
    setCustomer(null);
    setPriceGroupId(defaultPriceGroupId); // a customer's price group leaves with the customer
    setDraftId(null);
    setDraftOrigin(null);
    setEditing(null);
    setDiscountType(defaultBillDiscount);
    setDiscountValue("");
    onClear?.();
    setOrderType(null);
    setLater(null);
    setMobilePane("products");
  }, [defaultBillDiscount, defaultPriceGroupId, onClear]);

  /** Load a parked / office draft into the cart (prices and customer as saved). */
  const applyDraft = (d: LoadedDraft) => {
    setLastAddedId(null);
    setDraftId(d.id);
    setEditing(null);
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
    // The bill's own customer (never the previous cart's, never "whoever is in the first 12 of the list").
    setCustomer(d.customer ? { ...d.customer, due: "0", groupPriceGroupId: null, groupDiscount: null, points: null, pointsMin: null } : null);
  };

  /** An open order back in the cart to be changed: its items, prices, discounts and customer as they are on it. */
  const applyOrder = (o: LoadedOrder) => {
    setLastAddedId(null);
    setDraftId(null);
    setDraftOrigin(null);
    prevPg.current = o.priceGroupId ?? defaultPriceGroupId; // as a kept bill: the saved prices stay
    setPriceGroupId(o.priceGroupId ?? defaultPriceGroupId);
    setOrderType(o.orderType);
    // booked for another day: the cart says which
    const at = o.promisedAt ? new Date(o.promisedAt) : null;
    const booked = !!at && ymd(at) > ymd(new Date());
    setEditing({ id: o.id, token: o.tokenNo ?? String(o.id), seen: o.seen, paid: o.paid, booked });
    setLater(at && booked ? { date: ymd(at), time: `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` } : null);
    if (o.stationId) setStationId(o.stationId);
    setDiscountType((o.discountType as Discount) || defaultBillDiscount);
    setDiscountValue(o.discountValue ? String(o.discountValue) : "");
    setLines(o.lines.map((l) => ({
      key: `order-${l.lineId}`, lineId: l.lineId, variationId: l.variationId, name: l.name, sku: l.sku, unit: l.unit, quantity: l.quantity, unitPrice: l.unitPrice,
      discountType: l.discountType ?? "", discountValue: l.discountValue, taxCategoryId: l.taxCategoryId, taxRate: l.taxRate, soldByWeight: l.soldByWeight,
      requiresProcessing: l.isKitchenItem, note: l.note,
    })));
    setCustomer(o.customer ? { ...o.customer, due: "0", groupPriceGroupId: o.groupPriceGroupId, groupDiscount: null, points: null, pointsMin: null } : null);
    setMobilePane("cart");
  };

  return {
    editing, applyOrder,
    lines, setLines, customer, setCustomer, priceGroupId, setPriceGroupId, draftId, draftOrigin,
    discountType, setDiscountType, discountValue, setDiscountValue, priceEdit, setPriceEdit,
    cat, setCat, q, setQ, looking, groupVariants, setGroupVariants,
    orderType, setOrderType, promisedMins, setPromisedMins, later, setLater, stationId, setStationId,
    mobilePane, setMobilePane,
    isFuture, isKitchenCart, laterAt, now, laterLabel,
    catalog, variantsOf, items, priceOf, add, upsertItem, takeOne, addSerial, setLine, variantChoices, switchVariant, listPriceOf, commitPrice, onSearchEnter, lastAddedId,
    sub, tax, disc, total,
    clear, applyDraft, cartKey,
  };
}
