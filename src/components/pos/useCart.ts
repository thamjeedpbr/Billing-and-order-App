"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Decimal from "decimal.js";
import type { loadDraftAction } from "@/lib/services/sales";
import { useNow } from "@/components/ui/useNow";
import { itemName } from "@/lib/format";
import { D, lineMath, whenLabel } from "./types";
import type { Catalog, Item, Stations, Customer, Line } from "./types";

type LoadedDraft = NonNullable<Awaited<ReturnType<typeof loadDraftAction>>>;

/**
 * Everything the cashier is building before a bill is posted: the lines, the customer, prices, discounts,
 * the order-mode fields (type, station, later date) and the derived totals. No I/O — posting lives in PosScreen.
 */
export function useCart({
  catalog,
  stations,
  initialCustomer,
  defaultPriceGroupId,
  roundToWhole,
  defaultBillDiscount,
  onAdd,
  onClear,
}: {
  catalog: Catalog;
  stations: Stations;
  initialCustomer: Customer | null;
  defaultPriceGroupId: number | null;
  roundToWhole: boolean;
  defaultBillDiscount: "" | "fixed" | "percentage";
  /** Runs after a line is added (PosScreen closes the receipt popup). */
  onAdd?: () => void;
  /** Runs when the cart is reset (PosScreen closes the pay sheet). */
  onClear?: () => void;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(initialCustomer);
  const [priceGroupId, setPriceGroupId] = useState<number | null>(
    initialCustomer ? initialCustomer.priceGroupId ?? initialCustomer.groupPriceGroupId ?? defaultPriceGroupId : defaultPriceGroupId
  );
  const [draftId, setDraftId] = useState<number | null>(null);
  const [draftOrigin, setDraftOrigin] = useState<string | null>(null);
  const [discountType, setDiscountType] = useState<"" | "fixed" | "percentage">(defaultBillDiscount);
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
  const [orderType, setOrderType] = useState<"dine_in" | "takeaway" | "delivery" | null>(null);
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
      setLastAddedId(i.variationId);
      setLines((ls) => {
        const ex = ls.find((l) => l.variationId === i.variationId);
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
    [priceOf, onAdd]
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
  const onSearchEnter = () => {
    const exact = catalog.items.find((i) => i.barcode && i.barcode === q.trim());
    const pick = exact ?? items[0];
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

  const clear = useCallback(() => {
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
    variantsOf, items, priceOf, add, setLine, variantChoices, switchVariant, listPriceOf, commitPrice, onSearchEnter, lastAddedId,
    sub, tax, disc, total,
    clear, applyDraft,
  };
}
