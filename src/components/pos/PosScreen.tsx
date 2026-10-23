"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Decimal from "decimal.js";
import { saveSale, searchCustomersAction, quickAddCustomerAction, loadDraftAction, deleteDraftAction, getParkedSalesAction } from "@/lib/services/sales";
import { createSalesOrder, invoiceFromOrder, getPendingOrdersAction, cancelOrder, deliverOrder } from "@/lib/services/sales-orders";
import { useBillChoice } from "@/components/sales-orders/BillChoice";
import type { posCatalog, parkedSales } from "@/lib/services/sales";
import type { pendingOrders, listKitchenStations } from "@/lib/services/sales-orders";
import { Badge, Button, Input, Kbd, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { Icon } from "@/components/shell/icons";
import { fmt } from "@/components/documents/money";
import { CollectPaymentModal, type PaymentLineItem } from "@/components/payments/CollectPaymentModal";
import { useConfirm } from "@/components/ui/useConfirm";
import { isBilled, isKitchenDone } from "@/lib/orders";
import { useCoalesced, useLiveUpdates } from "@/lib/live-client";
import type { LiveChannel } from "@/lib/live";
import { KitchenPrintAlert } from "@/components/print/KitchenPrintAlert";
import { useNow } from "@/components/ui/useNow";
import { itemName } from "@/lib/format";

type Catalog = Awaited<ReturnType<typeof posCatalog>>;
type Item = Catalog["items"][number];
type Parked = Awaited<ReturnType<typeof parkedSales>>;
type Pending = Awaited<ReturnType<typeof pendingOrders>>;
type Stations = Awaited<ReturnType<typeof listKitchenStations>>;
type Customer = Awaited<ReturnType<typeof searchCustomersAction>>[number];
type Line = {
  key: string;
  variationId: number;
  name: string;
  sku: string;
  unit: string;
  quantity: number;
  qtyText?: string; // raw text while the cashier is typing ("1." / "1.5") so decimals can be entered
  unitPrice: number;
  discountType: "" | "fixed" | "percentage";
  discountValue: number;
  taxCategoryId: number | null;
  taxRate: number;
  soldByWeight: boolean;
  requiresProcessing: boolean;
  note: string;
};
type Pay = PaymentLineItem;
const newCartKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** Tolerant: half-typed input ("." / "5," / "-") is 0, never a render crash. */
const D = (v: number | string) => { try { const d = new Decimal(v || 0); return d.isFinite() ? d : new Decimal(0); } catch { return new Decimal(0); } };
function lineMath(l: Line) {
  const before = D(l.unitPrice);
  const disc = l.discountType === "percentage" ? before.mul(l.discountValue).div(100) : D(l.discountValue);
  const inc = Decimal.max(before.minus(disc), 0);
  const exc = inc.div(D(l.taxRate).div(100).plus(1));
  return { inc, exc, total: inc.mul(l.quantity), tax: inc.minus(exc).mul(l.quantity) };
}

export function PosScreen({
  catalog,
  parked,
  pendingOrders = [],
  stations = [],
  locationId,
  locationName,
  sym,
  can,
  defaultPriceGroupId,
  roundToWhole,
  defaultBillDiscount = "fixed",
  liveTopic,
  initialCustomer,
  initialDraftId,
  register,
  requireRegister,
}: {
  register: { id: number; openedAt: string; cash: string; sales: number } | null;
  requireRegister: boolean;
  /** Live-update channel for this location (lib/live.ts). */
  liveTopic: LiveChannel;
  initialCustomer: Customer | null;
  initialDraftId?: number | null;
  catalog: Catalog;
  parked: Parked;
  pendingOrders?: Pending;
  stations?: Stations;
  locationId: number;
  locationName: string;
  sym: string;
  can: { discount: boolean; editPrice: boolean; credit: boolean; park: boolean; changePriceGroup: boolean };
  defaultPriceGroupId: number | null;
  roundToWhole: boolean;
  /** Settings → Sale screen: the bill discount type a new POS bill starts with. */
  defaultBillDiscount?: "" | "fixed" | "percentage";
}) {
  const router = useRouter();
  // Guards are the app's own modal, not window.confirm — see useConfirm.
  const { ask, confirmDialog } = useConfirm();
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
  // ★ Featured (products.md §Featured) is the opening tab when anything is featured; null = All
  const [cat, setCat] = useState<number | null | "featured">(() => (catalog.items.some((i) => i.isFeatured) ? "featured" : null));
  const [q, setQ] = useState("");
  // Product variants (modules/products.md §Variants): grouped = one tile per product with its variants as chips;
  // separate = every variant is its own tile ("Broiler - Alpha"). Remembered per device.
  const [groupVariants, setGroupVariantsState] = useState(true);
  useEffect(() => { try { if (localStorage.getItem("pos.variants") === "separate") setGroupVariantsState(false); } catch {} }, []);
  const setGroupVariants = (v: boolean) => { setGroupVariantsState(v); try { localStorage.setItem("pos.variants", v ? "grouped" : "separate"); } catch {} };
  const [variantSheet, setVariantSheet] = useState<Item | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [custOpen, setCustOpen] = useState(false);
  const [creditFlow, setCreditFlow] = useState<
    | { type: "pos"; pays: Pay[]; mode?: "sale" | "advance_order"; complete?: boolean }
    | { type: "parked"; bill: Parked[number] }
    | { type: "order"; order: Pending[number]; deliver?: boolean; force?: boolean }
    | null
  >(null);
  const [busy, setBusy] = useState(false);
  const billChoice = useBillChoice(sym); // running bill: add an order to the customer's bill from today?
  const [done, setDone] = useState<Done | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Kitchen & Order Mode state
  const [orderType, setOrderType] = useState<"dine_in" | "takeaway" | "delivery" | null>(null);
  const [promisedMins, setPromisedMins] = useState<number>(10);
  /** An order for later today / tomorrow / any future day: any product can be booked; null = now. */
  const [later, setLater] = useState<{ date: string; time: string } | null>(null);
  const [stationId, setStationId] = useState<number | null>(stations[0]?.id ?? null);
  /** Collect-balance sheet: `deliver` = opened from "Complete order" (hand over once paid), `force` = kitchen not finished. */
  const [settle, setSettle] = useState<{ order: Pending[number]; deliver: boolean; force: boolean } | null>(null);
  const [settleParked, setSettleParked] = useState<Parked[number] | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** Phones / small tablets (< md) show one pane at a time: the product grid or the cart. */
  const [mobilePane, setMobilePane] = useState<"products" | "cart">("products");
  const [drawerTab, setDrawerTab] = useState<"parked" | "orders">("parked");
  const [parkedOverride, setParkedOverride] = useState<{ forParked: Parked; current: Parked } | null>(null);
  const parkedList = parkedOverride && parkedOverride.forParked === parked ? parkedOverride.current : parked;

  const [ordersOverride, setOrdersOverride] = useState<{ forOrders: Pending; current: Pending } | null>(null);
  const ordersList = ordersOverride && ordersOverride.forOrders === pendingOrders ? ordersOverride.current : pendingOrders;
  // The sheet follows the live order: when the cutter confirms a weight while it is open, the amount to collect updates.
  const settleOrder = settle ? (ordersList.find((o) => o.id === settle.order.id) ?? settle.order) : null;

  const refreshParked = useCallback(async () => {
    try {
      const fresh = await getParkedSalesAction(locationId);
      setParkedOverride({ forParked: parked, current: fresh });
    } catch {
      // ignore
    }
  }, [locationId, parked]);

  const refreshOrders = useCoalesced(async () => {
    try {
      const fresh = await getPendingOrdersAction(locationId);
      setOrdersOverride({ forOrders: pendingOrders, current: fresh });
    } catch {
      // ignore
    }
  });

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshParked(), refreshOrders()]);
  }, [refreshParked, refreshOrders]);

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
      setDone(null);
    },
    [priceOf]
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

  // ----- actions -----
  const clear = useCallback(() => {
    setLines([]);
    setCustomer(null);
    setDraftId(null);
    setDraftOrigin(null);
    setDiscountType(defaultBillDiscount);
    setDiscountValue("");
    setPayOpen(false);
    setOrderType(null);
    setLater(null);
    setMobilePane("products");
  }, [defaultBillDiscount]);

  const submitCart = async (
    status: "draft" | "final",
    payments: Pay[],
    overrideContactId?: number | null,
    mode: "sale" | "advance_order" = "sale",
    /** Pay & complete: bill as a direct sale and mark it delivered now (no kitchen ticket). */
    deliverNow = false,
    /** Paid from the customer's wallet (their advances) — direct sales only. */
    walletAmount = 0
  ) => {
    if (!lines.length) return false;
    const hasKitchenItems = lines.some((l) => l.requiresProcessing);
    setBusy(true);

    const activeContactId = overrideContactId !== undefined ? overrideContactId : (customer?.id ?? null);

    if (mode === "advance_order" && status === "final" && !deliverNow) {
      // Kitchen order with advance payments or direct send
      const r = await createSalesOrder({
        clientKey: cartKey.current,
        status: "confirmed",
        locationId,
        contactId: activeContactId,
        priceGroupId,
        orderType: orderType ?? "takeaway",
        promisedMins,
        promisedAt: laterAt ? laterAt.toISOString() : null,
        stationId,
        tableId: null,
        covers: null,
        notes: null,
        staffNote: null,
        discountType: discountType || null,
        discountValue: Number(discountValue || 0),
        shippingCharges: 0,
        lines: lines.map((l) => ({
          variationId: l.variationId,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          priceMode: "inclusive",
          discountType: l.discountType || null,
          discountValue: l.discountValue,
          taxCategoryId: l.taxCategoryId,
          isKitchenItem: l.requiresProcessing,
          kitchenNote: l.note || null,
        })),
        payments: payments
          .filter((p) => Number(p.amount) > 0)
          .map((p) => ({
            paymentMethodId: p.paymentMethodId,
            accountId: p.accountId,
            amount: Number(p.amount),
            referenceNo: p.referenceNo || null,
            tendered: p.tendered ? Number(p.tendered) : null,
          })),
      });
      setBusy(false);
      if (!r.ok) {
        if (r.error.message.includes("Walk-in customers must pay in full")) {
          toast("Walk-in customers must pay in full. Select or add a customer to bill on credit.", "info");
          setCreditFlow({ type: "pos", pays: payments, mode: "advance_order", complete: false });
          setCustOpen(true);
          return;
        }
        let msg = r.error.message;
        if ("fieldErrors" in r.error && r.error.fieldErrors) {
          const details = Object.entries(r.error.fieldErrors)
            .map(([k, v]) => `${k}: ${(v as string[]).join(", ")}`)
            .join("; ");
          if (details) msg = `${msg} (${details})`;
        }
        console.error("createSalesOrder error:", r.error);
        toast(msg, "error");
        return;
      }
      toast(isFuture ? `Order booked for ${laterLabel} · Token #${r.data.tokenNo ?? r.data.id}` : `Order sent to kitchen · Token #${r.data.tokenNo ?? r.data.id}`);
      setDone({ id: r.data.id, docNo: r.data.docNo, change: r.data.change ?? "0.00", total: total.toFixed(2), tokenNo: r.data.tokenNo, isOrder: true });
      clear();
      router.refresh();
      return true;
    }

    // Direct sale (standard POS or completed kitchen sale)
    const r = await saveSale({
      clientKey: cartKey.current,
      id: draftId,
      status,
      walletAmount: status === "final" ? walletAmount : 0,
      subType: "pos",
      contactId: activeContactId,
      locationId,
      priceGroupId,
      docDate: null,
      referenceNo: null,
      notes: null,
      discountType: discountType || null,
      discountValue: Number(discountValue || 0),
      shippingCharges: 0,
      otherCharges: [],
      orderType: orderType ?? null,
      stationId: stationId ?? null,
      tableId: null,
      covers: null,
      promisedMins: promisedMins ?? null,
      staffNote: null,
      deliverNow: deliverNow && status === "final",
      lines: lines.map((l) => ({
        variationId: l.variationId,
        name: l.name || null,
        description: l.name || null,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        priceMode: "inclusive",
        discountType: l.discountType || null,
        discountValue: l.discountValue,
        taxCategoryId: l.taxCategoryId,
        layerId: null,
        note: l.note || null,
        isKitchenItem: l.requiresProcessing,
        kitchenNote: l.note || null,
      })),
      payments: payments
        .filter((p) => Number(p.amount) > 0)
        .map((p) => ({
          paymentMethodId: p.paymentMethodId,
          accountId: p.accountId,
          amount: Number(p.amount),
          referenceNo: p.referenceNo || null,
          tendered: p.tendered ? Number(p.tendered) : null,
        })),
    });
    setBusy(false);
    if (!r.ok) {
      if (r.error.message.includes("Walk-in customers must pay in full")) {
        toast("Walk-in customers must pay in full. Select or add a customer to bill on credit.", "info");
        setCreditFlow({ type: "pos", pays: payments, mode, complete: deliverNow });
        setCustOpen(true);
        return;
      }
      toast(r.error.message, "error");
      return;
    }
    if (status === "draft") {
      toast("Parked");
      clear();
      router.refresh();
      return true;
    }
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: r.data.change,
      total: r.data.grandTotal,
      tokenNo: r.data.tokenNo ?? null,
      isOrder: false,
      delivered: deliverNow,
      ...saleHandOver(r.data, !hasKitchenItems),
    });
    if (deliverNow) toast("Order completed and delivered");
    clear();
    router.refresh();
    return true;
  };

  /**
   * One submit at a time, and the POS never locks up: a dropped connection re-enables the buttons and keeps the cart.
   * `cartKey` travels with every attempt of the same cart, so a retry after a lost response returns the bill that was
   * already posted instead of creating a second one. Returns whether the cart was posted / parked.
   */
  const inFlight = useRef(false);
  const cartKey = useRef(newCartKey());
  const handleSubmit = async (...args: Parameters<typeof submitCart>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    try {
      const ok = (await submitCart(...args)) === true;
      if (ok) cartKey.current = newCartKey();
      return ok;
    } catch (e) {
      console.error(e);
      toast("Could not reach the server — check the connection and try again. The cart is still here.", "error");
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const resume = async (id: number) => {
    if (lines.length && draftId !== id && !(await ask({ title: "Replace the cart?", message: "The cart has items. Replace it with the parked bill?\n\nPark the current cart first if you want to keep it.", confirmLabel: "Replace cart" }))) return;
    const d = await loadDraftAction(id);
    if (!d) return toast("That parked bill is no longer there", "error");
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
    setDone(null);
    setDrawerOpen(false);
    toast(`Resumed parked bill #${id}`);
  };

  useEffect(() => {
    if (initialDraftId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void resume(initialDraftId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDraftId]);

  const handleParkClick = async () => {
    if (lines.length > 0) {
      if (!can.park) {
        toast("You do not have permission to park bills", "error");
        return;
      }
      if (!(await handleSubmit("draft", []))) return;
      await refreshParked();
      setDrawerTab("parked");
      setDrawerOpen(true);
    } else {
      setDrawerTab("parked");
      setDrawerOpen(true);
    }
  };

  const handleDirectCredit = async () => {
    if (!lines.length) return;
    if (!can.credit) {
      toast("You do not have permission for credit sales", "error");
      return;
    }
    if (!customer || customer.isDefault) {
      toast("Walk-in customers must pay in full. Select or add a customer to bill on credit.", "info");
      setCreditFlow({ type: "pos", pays: [], mode: "sale" });
      setCustOpen(true);
      return;
    }
    if (!(await ask({ title: "Bill on credit", message: `Bill ${fmt(total.toFixed(2), sym)} on credit to ${customer.name}?`, confirmLabel: "Bill on credit", danger: false }))) return;
    await handleSubmit("final", [], customer.id, "sale");
  };

  const handleDiscard = async (id: number) => {
    if (!(await ask({ title: "Discard parked bill", message: `Discard parked bill #${id}? The cart on it is lost.`, confirmLabel: "Discard" }))) return;
    await deleteDraftAction(id);
    if (draftId === id) clear(); // the cart was that bill — it no longer exists
    toast(`Bill #${id} discarded`);
    await refreshParked();
    router.refresh();
  };

  const handlePayParked = (p: Parked[number]) => {
    setDrawerOpen(false);
    setSettleParked(p);
  };

  const handleQuickCashParked = async (p: Parked[number]) => {
    if (!(await ask({ title: "Settle with cash", message: `Settle bill #${p.id} (${fmt(p.grandTotal, sym)}) with Cash now?`, confirmLabel: "Take cash", danger: false }))) return;
    const cashMethod = catalog.methods.find((m) => m.kind === "cash") ?? catalog.methods[0];
    if (!cashMethod) return toast("No cash payment method configured", "error");
    setBusy(true);
    const d = await loadDraftAction(p.id);
    if (!d) {
      setBusy(false);
      return toast("Parked bill no longer exists", "error");
    }
    const r = await saveSale({
      id: d.id,
      status: "final",
      subType: "pos",
      contactId: d.contactId,
      locationId,
      priceGroupId: d.priceGroupId,
      discountType: (d.discountType as "fixed" | "percentage") || null,
      discountValue: Number(d.discountValue || 0),
      lines: d.lines.map((l) => ({
        variationId: l.variationId,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        priceMode: "inclusive",
        discountType: (l.discountType as "fixed" | "percentage") || null,
        discountValue: l.discountValue,
        taxCategoryId: l.taxCategoryId,
        note: l.note || null,
      })),
      payments: [
        {
          paymentMethodId: cashMethod.id,
          accountId: cashMethod.defaultAccountId ?? null,
          amount: Number(p.grandTotal),
          tendered: null,
          referenceNo: null,
        },
      ],
    });
    setBusy(false);
    if (!r.ok) return toast(r.error.message, "error");
    toast(`Bill #${r.data.docNo ?? r.data.id} finalized with Cash!`);
    setDrawerOpen(false);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal,
      tokenNo: r.data.tokenNo ?? null,
      ...saleHandOver(r.data, false),
    });
    await refreshParked();
    router.refresh();
  };

  const finalizeCreditParked = async (p: Parked[number], c: Customer) => {
    setBusy(true);
    const d = await loadDraftAction(p.id);
    if (!d) {
      setBusy(false);
      toast("Parked bill no longer exists", "error");
      return;
    }
    const r = await saveSale({
      id: d.id,
      status: "final",
      subType: "pos",
      contactId: c.id,
      locationId,
      priceGroupId: d.priceGroupId,
      discountType: (d.discountType as "fixed" | "percentage") || null,
      discountValue: Number(d.discountValue || 0),
      lines: d.lines.map((l) => ({
        variationId: l.variationId,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        priceMode: "inclusive",
        discountType: (l.discountType as "fixed" | "percentage") || null,
        discountValue: l.discountValue,
        taxCategoryId: l.taxCategoryId,
        note: l.note || null,
      })),
      payments: [],
    });
    setBusy(false);
    if (!r.ok) {
      toast(r.error.message, "error");
      return;
    }
    toast(`Bill #${r.data.docNo ?? r.data.id} marked as Credit to ${c.name}!`);
    setDrawerOpen(false);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal,
      tokenNo: r.data.tokenNo ?? null,
      ...saleHandOver(r.data, false),
    });
    await refreshParked();
    router.refresh();
  };

  const handleCreditParked = async (p: Parked[number]) => {
    if (!can.credit) {
      toast("You do not have permission for credit sales", "error");
      return;
    }
    const isWalkIn = !p.customer || p.customer.toLowerCase().includes("walk-in") || !p.contactId;
    if (isWalkIn) {
      toast("Walk-in customers must pay in full. Select or add a customer to bill on credit.", "info");
      setCreditFlow({ type: "parked", bill: p });
      setCustOpen(true);
      return;
    }
    if (!(await ask({ title: "Bill on credit", message: `Mark parked bill #${p.id} (${fmt(p.grandTotal, sym)}) as Credit to ${p.customer}?`, confirmLabel: "Bill on credit", danger: false }))) return;
    const dummyCust: Customer = {
      id: p.contactId!,
      name: p.customer!,
      mobile: "",
      code: null,
      isDefault: false,
      priceGroupId: null,
      customerGroupId: null,
      creditLimit: null,
      groupPriceGroupId: null,
      groupDiscount: null,
      due: "0",
    };
    await finalizeCreditParked(p, dummyCust);
  };

  const handlePayOrder = (o: Pending[number]) => {
    setDrawerOpen(false);
    setSettle({ order: o, deliver: false, force: false });
  };

  const handleQuickCashOrder = async (o: Pending[number]) => {
    const balance = Decimal.max(D(o.grandTotal).minus(D(o.paidTotal)), 0);
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    if (!(await ask({ title: "Settle with cash", message: `Settle ${label} (${fmt(balance.toString(), sym)} due) with Cash now?`, confirmLabel: "Take cash", danger: false }))) return;
    const cashMethod = catalog.methods.find((m) => m.kind === "cash") ?? catalog.methods[0];
    if (!cashMethod && balance.gt(0.005)) return toast("No cash payment method configured", "error");
    setBusy(true);
    const pick = await billChoice.choose(o.id);
    if (!pick) { setBusy(false); return; }
    const r = await invoiceFromOrder({
      orderId: o.id,
      appendTo: pick.appendTo,
      payments: balance.gt(0.005) && cashMethod ? [
        {
          paymentMethodId: cashMethod.id,
          accountId: cashMethod.defaultAccountId ?? null,
          amount: Number(balance.toFixed(2)),
          tendered: null,
          referenceNo: null,
        }
      ] : []
    });
    setBusy(false);
    if (!r.ok) return toast(r.error.message, "error");
    toast(r.data.appended ? `${label} added to ${r.data.docNo} (cash)` : `${label} finalized with Cash!`);
    setDrawerOpen(false);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal,
      tokenNo: o.tokenNo,
      ...handOver(o),
    });
    await refreshAll();
    router.refresh();
  };

  const handleDeliverOrder = async (o: Pending[number]) => {
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    const kitchenDone = isKitchenDone(o.kitchenStatus);
    const question = kitchenDone
      ? `Mark ${label} as Delivered and complete?`
      : `Kitchen is still working on ${label}. Deliver it anyway?\n\nIt will be removed from the kitchen screen and billed at the current weight.`;
    if (!(await ask({ title: kitchenDone ? "Hand over the order" : "Kitchen is still working", message: question, confirmLabel: "Deliver", danger: !kitchenDone }))) return;
    setBusy(true);
    const r = await deliverOrder({ orderId: o.id, forceKitchen: !kitchenDone });
    setBusy(false);
    if (!r.ok) return toast(r.error.message, "error");
    toast(`${label} marked as Delivered!`);
    setDrawerOpen(false);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal,
      tokenNo: o.tokenNo,
      isOrder: false,
    });
    await refreshAll();
    router.refresh();
  };

  /** Receipt popup → "Mark delivered" for an order that was just billed. */
  const handleDeliverFromDone = async (orderId: number, force: boolean) => {
    const r = await deliverOrder({ orderId, forceKitchen: force });
    if (!r.ok) {
      toast(r.error.message, "error");
      return;
    }
    toast(`${done?.tokenNo ? `Token #${done.tokenNo}` : "Order"} delivered`);
    setDone((cur) => (cur ? { ...cur, delivered: true } : cur));
    await refreshAll();
    router.refresh();
  };

  /**
   * Receipt popup → "Complete order": kitchen must be finished; if money is still due the payment sheet opens,
   * and paying there bills and delivers in one step. Fully paid orders are billed + delivered straight away.
   */
  const handleCompleteDoneOrder = async (orderId: number) => {
    const fresh = await getPendingOrdersAction(locationId).catch(() => null);
    if (fresh) setOrdersOverride({ forOrders: pendingOrders, current: fresh });
    const o = fresh?.find((x) => x.id === orderId);
    const label = done?.tokenNo ? `Token #${done.tokenNo}` : `Order #${orderId}`;
    if (!o) return toast(`${label} is no longer open`, "error");
    const kitchenDone = isKitchenDone(o.kitchenStatus);
    // Counter override: complete now; open items are handed over as they are and leave the station screen.
    if (!kitchenDone && !(await ask({ title: "Kitchen is still working", message: `Kitchen is still working on ${label}. Complete it anyway?\n\nIt will be removed from the kitchen screen and billed at the current weight.`, confirmLabel: "Complete anyway" }))) return;
    const force = !kitchenDone;

    const balance = Decimal.max(D(o.grandTotal).minus(D(o.paidTotal)), 0);
    const billed = isBilled(o.type, o.status);
    if (balance.gt(0.005) && !billed) {
      setDone(null);
      setSettle({ order: o, deliver: true, force });
      return;
    }

    setBusy(true);
    const r = await deliverOrder({ orderId, forceKitchen: force });
    setBusy(false);
    if (!r.ok) {
      toast(r.error.message, "error");
      return;
    }
    toast(`${label} completed and delivered!`);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal,
      tokenNo: done?.tokenNo,
      isOrder: false,
      delivered: true,
    });
    await refreshAll();
    router.refresh();
  };

  const finalizeCreditOrder = async (o: Pending[number], c: Customer, deliver = false, force = false) => {
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    setBusy(true);
    const pick = await billChoice.choose(o.id, c.id);
    if (!pick) { setBusy(false); return; }
    const r = await invoiceFromOrder({
      orderId: o.id,
      contactId: c.id,
      appendTo: pick.appendTo,
      payments: [],
      markDelivered: deliver,
      forceKitchen: force,
    });
    setBusy(false);
    if (!r.ok) {
      toast(r.error.message, "error");
      return;
    }
    toast(r.data.appended ? `${label} added to ${r.data.docNo} on credit` : `${label} marked as Credit to ${c.name}!`);
    setDrawerOpen(false);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal,
      tokenNo: o.tokenNo,
      ...handOver(o),
      delivered: deliver,
    });
    await refreshAll();
    router.refresh();
  };

  const handleCreditOrder = async (o: Pending[number]) => {
    if (!can.credit) {
      toast("You do not have permission for credit sales", "error");
      return;
    }
    const isWalkIn = !o.customer || o.customer.toLowerCase().includes("walk-in") || !o.contactId;
    if (isWalkIn) {
      toast("Walk-in customers must pay in full. Select or add a customer to bill on credit.", "info");
      setCreditFlow({ type: "order", order: o });
      setCustOpen(true);
      return;
    }
    const balance = Decimal.max(D(o.grandTotal).minus(D(o.paidTotal)), 0);
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    if (!(await ask({ title: "Bill on credit", message: `Mark ${label} (${fmt(balance.toString(), sym)} balance) as Credit to ${o.customer}?`, confirmLabel: "Bill on credit", danger: false }))) return;
    const dummyCust: Customer = {
      id: o.contactId!,
      name: o.customer!,
      mobile: o.mobile ?? "",
      code: null,
      isDefault: false,
      priceGroupId: null,
      customerGroupId: null,
      creditLimit: null,
      groupPriceGroupId: null,
      groupDiscount: null,
      due: "0",
    };
    await finalizeCreditOrder(o, dummyCust);
  };

  const handleCancelOrder = async (o: Pending[number]) => {
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    const billed = isBilled(o.type, o.status);
    if (!(await ask({
      title: billed ? "Cancel the bill" : "Cancel the order",
      message: billed
        ? `Cancel the bill for ${label}? Stock goes back, its payments are voided (give the money back) and kitchen tickets are removed.`
        : `Cancel ${label}? This will void kitchen tickets and remove this order.`,
      confirmLabel: billed ? "Cancel bill" : "Cancel order",
    }))) return;
    setBusy(true);
    const r = await cancelOrder({ id: o.id, reason: "Cancelled by cashier in POS" });
    setBusy(false);
    if (!r.ok) return toast(r.error.message, "error");
    toast(`${label} cancelled`);
    setOrdersOverride((prev) => {
      const base = prev && prev.forOrders === pendingOrders ? prev.current : pendingOrders;
      return { forOrders: pendingOrders, current: base.filter((x) => x.id !== o.id) };
    });
    await refreshOrders();
    router.refresh();
  };

  // Keep the pending-orders panel live: poll every 5 s while the tab is visible and tell the cashier when the
  // kitchen finishes an order (kitchen-orders.md §5 — no Realtime yet, polling like the KDS).
  // Orders list refreshes when the kitchen / another counter changes something at this location (live ping).
  useLiveUpdates(liveTopic, () => void refreshOrders());
  const readyTokens = useRef<Set<number>>(new Set(pendingOrders.filter((p) => p.status === "ready" || p.kitchenStatus === "ready").map((p) => p.id)));
  useEffect(() => {
    for (const p of ordersList) {
      if ((p.status === "ready" || p.kitchenStatus === "ready") && !readyTokens.current.has(p.id)) { readyTokens.current.add(p.id); const owed = Math.max(Number(p.grandTotal) - Number(p.paidTotal), 0); toast(`Token #${p.tokenNo ?? p.id} is ready — ${owed > 0.005 ? `${fmt(owed.toFixed(2), sym)} to collect` : "already paid"}`); }
    }
  }, [ordersList, sym]);

  const handleParkClickRef = useRef(handleParkClick);
  useEffect(() => {
    handleParkClickRef.current = handleParkClick;
  });

  // ----- hotkeys -----
  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      // A guard is itself a <dialog>, so the cart hotkeys stay off while one is open.
      if (document.querySelector("dialog[open]")) return;
      // One sheet at a time: while any sheet is up (or a bill is posting) the cart hotkeys are off.
      const sheetOpen = payOpen || custOpen || settleOrder != null || settleParked != null || drawerOpen || done != null || creditFlow != null || variantSheet != null;
      if ((sheetOpen || busy) && ["F9", "F4", "F6", "Escape"].includes(e.key)) { if (e.key !== "Escape") e.preventDefault(); return; }
      if (e.repeat) return;
      if (e.key === "F9") {
        e.preventDefault();
        if (lines.length) {
          setPayOpen(true);
        }
      } else if (e.key === "F4") {
        e.preventDefault();
        setCustOpen(true);
      } else if (e.key === "F6") {
        e.preventDefault();
        void handleParkClickRef.current();
      } else if (e.key === "F3") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === "Escape") {
        e.preventDefault();
        if (lines.length && (await ask({ title: "Clear the cart?", message: "Everything in the cart is removed. Park it first if you want it back.", confirmLabel: "Clear cart" }))) clear();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lines.length, payOpen, custOpen, settleOrder, settleParked, drawerOpen, done, creditFlow, variantSheet, busy, clear, ask]);

  const topCats = catalog.categories.filter((c) => !c.parentId);

  const mainCatalog = (
    <section className={`${mobilePane === "products" ? "flex" : "hidden"} min-w-0 flex-1 flex-col border-line bg-app md:flex md:border-r`}>
      <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-2">
        <div className="relative flex-1">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft">
            <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
          </svg>
          <input
            ref={searchRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onSearchEnter();
              }
            }}
            autoFocus
            placeholder="Search or scan barcode…"
            title="Search or scan barcode — Enter adds the first match"
            className="h-10 w-full rounded-md border border-line bg-white pl-8 pr-12 text-[14px] focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
          />
          <span className="absolute right-2 top-1/2 -translate-y-1/2">
            <Kbd>F3</Kbd>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden text-[12px] text-ink-soft sm:inline">{items.length} items</span>
          <Link
            href={draftId ? `/sales/${draftId}/edit` : "/sales/new"}
            className="flex items-center gap-1.5 rounded-md border border-line bg-zinc-50 px-2.5 py-1 text-xs font-medium text-ink transition hover:border-brand hover:bg-brand-soft hover:text-brand"
            title={draftId ? "Open this parked bill in the detailed bill screen" : "Switch to the detailed bill screen"}
          >
            <span className="text-[13px]">📄</span>
            <span className="hidden sm:inline">{draftId ? "Edit in detail" : "Detailed bill"}</span>
          </Link>
        </div>
      </div>
      <div className="flex gap-1 overflow-x-auto border-b border-line bg-white px-3 py-1.5">
        {catalog.items.some((i) => i.isFeatured) && (
          <button onClick={() => setCat("featured")} title="Featured items" className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium ${cat === "featured" ? "bg-amber-500 text-white" : "bg-amber-50 text-amber-700 hover:bg-amber-100"}`}>
            ★ Featured
          </button>
        )}
        <button onClick={() => setCat(null)} className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium ${cat == null ? "bg-brand text-white" : "bg-zebra hover:bg-line-soft"}`}>
          All
        </button>
        {topCats.map((c) => (
          <button key={c.id} onClick={() => setCat(c.id)} className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium ${cat === c.id ? "bg-brand text-white" : "bg-zebra hover:bg-line-soft"}`}>
            {c.name}
          </button>
        ))}
        {variantsOf.size > 0 && (
          <div className="ml-auto flex shrink-0 items-center rounded-full bg-zebra p-0.5 text-[12px] font-medium" title="How variants (e.g. Broiler - Alpha) show">
            <span className="px-2 text-ink-soft">Variants</span>
            {([[true, "Grouped"], [false, "Separate"]] as const).map(([v, label]) => (
              <button key={label} onClick={() => setGroupVariants(v)} className={`rounded-full px-2.5 py-0.5 ${groupVariants === v ? "bg-brand text-white" : "text-ink-soft hover:text-ink"}`}>{label}</button>
            ))}
          </div>
        )}
      </div>
      <div className="grid flex-1 auto-rows-min grid-cols-2 gap-2 overflow-auto p-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {items.map((i) => {
          const out = i.manageStock && i.stock <= 0;
          const vs = groupVariants && !i.baseVariationId ? variantsOf.get(i.variationId) ?? [] : [];
          const MAX_CHIPS = 4;
          return (
            <div
              key={i.variationId}
              className={`flex flex-col rounded-lg border border-line bg-white shadow-[var(--shadow)] hover:border-brand ${out && !vs.length ? "opacity-60" : ""}`}
            >
              <button
                onClick={() => add(i, 1)}
                title={vs.length ? `Add ${i.name} (no variant) — or tap a variant below` : undefined}
                className={`group flex h-24 flex-col justify-between rounded-lg p-2.5 text-left hover:bg-brand-soft active:scale-[.98] ${vs.length ? "rounded-b-none" : ""} ${out && vs.length ? "opacity-60" : ""}`}
              >
                <div className="line-clamp-2 text-[13px] font-semibold leading-tight">
                  {i.name}
                  {i.variation !== "DEFAULT" && <span className="font-normal text-ink-soft"> - {i.variation}</span>}
                </div>
                <div className="flex items-end justify-between">
                  <span className="text-[15px] font-bold tabular-nums text-brand-2">
                    {fmt(priceOf(i), sym)}
                    <span className="text-[10.5px] font-medium text-ink-soft">/{i.unit}</span>
                  </span>
                  <span className="text-[10.5px] text-ink-soft">
                    {i.manageStock ? out ? <Badge tone="red">out</Badge> : `${i.stock} ${i.unit}` : ""}
                    {i.requiresProcessing ? " ✂" : ""}
                  </span>
                </div>
              </button>
              {vs.length > 0 && (
                <div className="flex flex-wrap gap-1 border-t border-dashed border-line px-1.5 py-1.5">
                  {vs.slice(0, vs.length > MAX_CHIPS ? MAX_CHIPS - 1 : MAX_CHIPS).map((v) => {
                    const vOut = v.manageStock && v.stock <= 0;
                    const own = Math.abs(priceOf(v) - priceOf(i)) > 0.00005;
                    return (
                      <button
                        key={v.variationId}
                        onClick={() => add(v, 1)}
                        title={`Add ${itemName(v.name, v.variation)} · ${fmt(priceOf(v), sym)}`}
                        className={`max-w-full truncate rounded-full border border-brand/30 bg-brand-soft px-2 py-0.5 text-[11.5px] font-medium text-brand-2 hover:bg-brand hover:text-white active:scale-95 ${vOut ? "opacity-50" : ""}`}
                      >
                        {v.variation}
                        {own && <span className="ml-1 tabular-nums opacity-75">{fmt(priceOf(v), sym)}</span>}
                      </button>
                    );
                  })}
                  {vs.length > MAX_CHIPS && (
                    <button onClick={() => setVariantSheet(i)} className="rounded-full border border-line bg-zebra px-2 py-0.5 text-[11.5px] font-medium text-ink-soft hover:border-brand hover:text-brand">
                      +{vs.length - (MAX_CHIPS - 1)} more
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {items.length === 0 && <div className="col-span-full py-10 text-center text-ink-soft">No products match.</div>}
      </div>
    </section>
  );

  const cart = (
    <aside className={`${mobilePane === "cart" ? "flex" : "hidden"} w-full min-w-0 flex-col bg-white md:flex md:w-[clamp(300px,40%,440px)] md:shrink-0`}>
      {/* Customer + Price group header */}
      <div className="flex items-center gap-2 border-b border-line p-2">
        <button onClick={() => setCustOpen(true)} className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-line px-2.5 py-1.5 text-left hover:bg-zebra">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[12px] font-bold text-brand-2">{(customer?.name ?? "W")[0]}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold">{customer?.name ?? "Walk-in customer"}</span>
            <span className="block truncate text-[11px] text-ink-soft">{customer ? `${customer.mobile}${Number(customer.due) > 0.005 ? ` · due ${fmt(customer.due, sym)}` : Number(customer.due) < -0.005 ? ` · advance ${fmt(Math.abs(Number(customer.due)), sym)}` : ""}` : "tap to pick a customer"}</span>
          </span>
          <Kbd>F4</Kbd>
        </button>
        {can.changePriceGroup && (
          <Select value={priceGroupId ?? ""} onChange={(e) => setPriceGroupId(e.target.value ? Number(e.target.value) : null)} className="!h-[38px] !w-28 !px-1.5" title="Price group">
            <option value="">Default price</option>
            {catalog.priceGroups.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </Select>
        )}
      </div>

      {/* Order Mode selector: Dine-in, Takeaway, Delivery + Station */}
      <div className="flex flex-col gap-1.5 border-b border-line bg-zebra/50 px-3 py-2 text-[12px]">
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1 font-medium text-ink-soft">
            <span>Type:</span>
            {(["dine_in", "takeaway", "delivery"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setOrderType(orderType === t ? null : t)}
                className={`rounded px-2 py-0.5 font-medium transition ${
                  orderType === t ? "bg-brand text-white" : "bg-white text-ink border border-line hover:bg-line-soft"
                }`}
              >
                {t === "dine_in" ? "Dine-in" : t === "takeaway" ? "Takeaway" : "Delivery"}
              </button>
            ))}
          </div>
          {isKitchenCart && stations.length > 1 && (
            <Select value={stationId ?? ""} onChange={(e) => setStationId(Number(e.target.value) || null)} className="!h-6 !text-[11px] !w-28">
              {stations.map((st) => (
                <option key={st.id} value={st.id}>{st.name}</option>
              ))}
            </Select>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-soft">
          <span>Deliver:</span>
          <button onClick={() => setLater(null)} className={`rounded px-1.5 py-0.5 ${!later ? "bg-brand/10 font-bold text-brand" : "hover:underline"}`}>Now</button>
          <button onClick={() => setLater({ date: ymd(addDays(new Date(), 1)), time: later?.time ?? "10:00" })} className={`rounded px-1.5 py-0.5 ${later && later.date === ymd(addDays(new Date(), 1)) ? "bg-amber-100 font-bold text-amber-800" : "hover:underline"}`}>Tomorrow</button>
          <input type="date" min={ymd(new Date())} value={later?.date ?? ""} onChange={(e) => setLater(e.target.value ? { date: e.target.value, time: later?.time ?? "10:00" } : null)} aria-label="Delivery date" title="Book for a later date" className="h-6 rounded border border-line bg-white px-1 text-[11px] text-ink" />
          {later && <input type="time" value={later.time} onChange={(e) => setLater({ ...later, time: e.target.value || "10:00" })} aria-label="Delivery time" className="h-6 rounded border border-line bg-white px-1 text-[11px] text-ink" />}
          {!later && isKitchenCart && (<>
            <span className="ml-1">ready in</span>
            {[10, 20, 30, 60].map((m) => (
              <button key={m} onClick={() => setPromisedMins(m)} className={`rounded px-1.5 py-0.5 ${promisedMins === m ? "bg-brand/10 font-bold text-brand" : "hover:underline"}`}>+{m}m</button>
            ))}
          </>)}
        </div>
        {later && laterAt && laterAt.getTime() < now - 15 * 60000 && <div className="text-[11px] font-semibold text-red-700">That time has passed — pick a later time.</div>}
      </div>

      {/* Cart lines */}
      <div className="min-h-0 flex-1 overflow-auto">
        {lines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-ink-soft p-4 text-center">
            <Icon name="pos" className="h-8 w-8 text-line" />
            <p className="text-[13px]">Cart is empty — tap a product or scan.</p>
            {ordersList.length > 0 && <p className="text-[12px] font-medium text-brand">{ordersList.length} pending kitchen order(s) below.</p>}
          </div>
        ) : (
          <table className="dt">
            <tbody>
              {lines.map((l) => {
                const m = lineMath(l);
                return (
                  <tr key={l.key}>
                    <td className="!py-1.5">
                      <div className="flex items-center gap-1 text-[13px] font-medium leading-tight">
                        <span>{l.name}</span>
                        {l.requiresProcessing && <Badge tone="amber">kitchen</Badge>}
                      </div>
                      {(() => {
                        const choices = variantChoices(l.variationId);
                        if (!choices.length) return null;
                        return (
                          <div className="my-1 flex flex-wrap gap-1.5">
                            {choices.map((c) => (
                              <button
                                key={c.variationId}
                                type="button"
                                onClick={() => c.variationId !== l.variationId && switchVariant(l, c)}
                                className={`min-h-[24px] rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${c.variationId === l.variationId ? "bg-brand text-white" : "bg-zebra text-ink-soft hover:bg-brand-soft hover:text-brand"}`}
                              >
                                {c.baseVariationId ? c.variation : "Plain"}
                              </button>
                            ))}
                          </div>
                        );
                      })()}
                      <div className="flex flex-wrap items-center gap-x-1 text-[11px] text-ink-soft">
                        {priceEdit?.key === l.key ? (
                          <span className="inline-flex items-center gap-1">
                            <span className="text-ink">{sym}</span>
                            <input
                              autoFocus
                              value={priceEdit.text}
                              onChange={(e) => setPriceEdit({ key: l.key, text: e.target.value.replace(/[^0-9.]/g, "") })}
                              onFocus={(e) => e.target.select()}
                              onBlur={commitPrice}
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitPrice(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setPriceEdit(null); } }}
                              inputMode="decimal"
                              aria-label={`Rate for ${l.name}`}
                              className="h-6 w-20 rounded border border-brand px-1.5 text-right text-[12px] font-semibold tabular-nums text-ink outline-none ring-2 ring-brand/20"
                            />
                            <span>/{l.unit}</span>
                          </span>
                        ) : can.editPrice ? (
                          <button
                            type="button"
                            onClick={() => setPriceEdit({ key: l.key, text: String(l.unitPrice) })}
                            title="Change rate"
                            className="group inline-flex items-center gap-1 rounded border border-dashed border-line px-1 py-px hover:border-brand hover:bg-sel hover:text-brand"
                          >
                            <span className="tabular-nums">{fmt(l.unitPrice, sym)}/{l.unit}</span>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="h-3 w-3 opacity-60 group-hover:opacity-100"><path strokeLinecap="round" strokeLinejoin="round" d="m16.9 4.1 3 3L8 19H5v-3L16.9 4.1Z" /></svg>
                          </button>
                        ) : (
                          <span>{fmt(l.unitPrice, sym)}/{l.unit}</span>
                        )}
                        {priceEdit?.key !== l.key && Math.abs(l.unitPrice - listPriceOf(l)) > 0.00005 && (
                          <span className="inline-flex items-center gap-1">
                            <s className="tabular-nums">{fmt(listPriceOf(l), sym)}</s>
                            <Badge tone="amber">rate changed</Badge>
                          </span>
                        )}
                        {l.discountValue > 0 && ` · −${l.discountValue}${l.discountType === "percentage" ? "%" : ""}`}
                        {l.taxRate ? ` · GST ${l.taxRate}%` : ""}
                      </div>
                    </td>
                    <td className="w-32 !py-1.5">
                      <div className="flex items-center gap-1">
                        <button onClick={() => setLine(l.key, { qtyText: undefined, quantity: Math.max(l.soldByWeight ? 0.1 : 1, +(l.quantity - (l.soldByWeight ? 0.5 : 1)).toFixed(3)) })} className="h-7 w-7 rounded-md border border-line hover:bg-zebra">
                          −
                        </button>
                        <input
                          value={l.qtyText ?? l.quantity}
                          onChange={(e) => { const t = e.target.value.replace(/[^0-9.]/g, ""); const num = Number(t); setLine(l.key, { qtyText: t, quantity: t === "" || Number.isNaN(num) ? 0 : num }); }}
                          onBlur={() => setLine(l.key, { qtyText: undefined, quantity: l.quantity || (l.soldByWeight ? 0.1 : 1) })}
                          onFocus={(e) => e.target.select()}
                          inputMode="decimal"
                          className="h-7 w-14 rounded-md border border-line text-center text-[13px] font-semibold tabular-nums"
                        />
                        <button onClick={() => setLine(l.key, { qtyText: undefined, quantity: +(l.quantity + (l.soldByWeight ? 0.5 : 1)).toFixed(3) })} className="h-7 w-7 rounded-md border border-line hover:bg-zebra">
                          +
                        </button>
                      </div>
                    </td>
                    <td className="w-24 !py-1.5 text-right font-semibold tabular-nums">{fmt(m.total, sym)}</td>
                    <td className="w-8 !px-1 !py-1.5 text-center">
                      <button onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="rounded px-1 text-ink-soft hover:bg-red-50 hover:text-red-700">
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pending bills & parked bills panel */}
      {(ordersList.length > 0 || parkedList.length > 0) && lines.length === 0 && (
        <div className="border-t border-line p-2.5 max-h-48 overflow-auto">
          {ordersList.length > 0 && (
            <div className="mb-2">
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-brand">Pending kitchen orders</div>
              <div className="flex flex-wrap gap-1.5">
                {ordersList.map((p) => {
                  const isReady = p.status === "ready" || p.kitchenStatus === "ready" || p.kitchenStatus === "served";
                  return (
                    <button
                      key={p.id}
                      onClick={() => (isBilled(p.type, p.status) ? void handleDeliverOrder(p) : handlePayOrder(p))}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] text-left transition hover:scale-[1.02] ${
                        isReady ? "border-green-300 bg-green-50 text-green-900 font-bold" : "border-line bg-zebra text-ink"
                      }`}
                    >
                      <span className="font-mono font-bold">#{p.tokenNo ?? p.id}</span>
                      <span>·</span>
                      <span className="truncate max-w-[80px]">{p.customer ?? "Walk-in"}</span>
                      <span>·</span>
                      <span className="tabular-nums">{fmt(p.grandTotal, sym)}</span>
                      <Badge tone={isReady ? "green" : p.kitchenStatus === "preparing" ? "amber" : "blue"}>
                        {isReady ? "Ready" : p.kitchenStatus === "preparing" ? "In process" : "Sent"}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {parkedList.length > 0 && (
            <div>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-soft">Parked sales</div>
              <div className="flex flex-wrap gap-1.5">
                {parkedList.map((p) => (
                  <span key={p.id} className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 text-[12px]">
                    <button onClick={() => void resume(p.id)} className="px-2 py-1 font-medium text-amber-800 hover:underline">
                      {p.customer ?? "Walk-in"} · {fmt(p.grandTotal, sym)}
                    </button>
                    <button
                      onClick={() => void handleDiscard(p.id)}
                      className="px-1.5 text-amber-700 hover:text-red-700"
                      title="Discard"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Cart footer */}
      <div className="border-t border-line bg-zebra p-3">
        <div className="mb-1 flex items-center justify-between text-[12.5px] text-ink-soft">
          <span>Subtotal · {lines.length} {lines.length === 1 ? "item" : "items"}</span>
          <span className="tabular-nums">{fmt(sub, sym)}</span>
        </div>
        <div className="mb-1 flex items-center justify-between text-[12.5px] text-ink-soft">
          <span>Tax included</span>
          <span className="tabular-nums">{fmt(tax, sym)}</span>
        </div>
        {can.discount && (
          <div className="mb-1 flex items-center justify-between gap-2 text-[12.5px] text-ink-soft">
            <span>Discount</span>
            <span className="flex items-center gap-1">
              <Select value={discountType} onChange={(e) => setDiscountType(e.target.value as "" | "fixed" | "percentage")} className="!h-7 !w-14 !px-1 !text-[12px]">
                <option value="">—</option>
                <option value="percentage">%</option>
                <option value="fixed">{sym}</option>
              </Select>
              <Input value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} className="!h-7 !w-16 text-right !text-[12px]" inputMode="decimal" disabled={!discountType} />
              <span className="w-16 text-right tabular-nums text-green-700">−{fmt(disc, sym)}</span>
            </span>
          </div>
        )}
        <div className="mt-1 flex items-end justify-between">
          <span className="text-[13px] font-semibold text-ink-soft">{isFuture ? `ORDER FOR ${laterLabel.toUpperCase()}` : isKitchenCart ? "EST. TOTAL" : "TOTAL"}</span>
          <span className="text-[30px] font-bold leading-none tabular-nums text-ink">{fmt(total, sym)}</span>
        </div>

        {/* Buttons: Park / Credit / Pay or Send */}
        {isKitchenCart ? (
          <div className="mt-3 flex flex-col gap-1.5">
            {/* Row 1: Send to kitchen, pay after cutting */}
            <div className="grid grid-cols-5 gap-1.5">
              {can.park ? (
                <Button
                  variant="secondary"
                  className="col-span-1 !h-10 !gap-1 !px-1 !text-[13px] font-bold"
                  disabled={busy}
                  onClick={handleParkClick}
                  title="Park cart or view parked bills (F6)"
                  aria-keyshortcuts="F6"
                >
                  Park
                  {parkedList.length > 0 && (
                    <span className="rounded-full bg-amber-200 px-1.5 text-[11px] font-extrabold leading-4 text-amber-900">{parkedList.length}</span>
                  )}
                </Button>
              ) : (
                <span className="col-span-1" />
              )}
              <Button
                variant="primary"
                className="col-span-4 !h-10 !text-[13px] font-medium"
                disabled={!lines.length || busy}
                onClick={() => void handleSubmit("final", [], undefined, "advance_order")}
                title={isFuture ? `Book the order for ${laterLabel}; cutting items go to the kitchen now with the delivery date` : "Send cutting items to the kitchen now; collect payment on the actual weight when it is ready"}
              >
                {isFuture ? "Book order — pay on delivery" : "Send (KOT) — pay after cutting"}
              </Button>
            </div>

            {/* Row 2: Direct Final Sale Actions (Complete Sale Immediately) */}
            <div className="grid grid-cols-5 gap-1.5">
              {can.credit && !isFuture ? (
                <>
                  <Button
                    variant="secondary"
                    className="col-span-2 !h-11 !text-[13px] font-bold border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 transition"
                    disabled={!lines.length || busy}
                    onClick={handleDirectCredit}
                    title={customer && !customer.isDefault ? `Bill directly on credit to ${customer.name}` : "Bill on credit (select customer)"}
                  >
                    Credit
                  </Button>
                  <Button
                    variant="money"
                    className="col-span-3 !h-11 !text-[14px] font-bold"
                    disabled={!lines.length || busy}
                    onClick={() => {
                      setPayOpen(true);
                    }}
                    hotkey="F9"
                    title="Take the payment now as an advance and send to the kitchen; the bill is raised at the actual weight"
                  >
                    Pay {fmt(total, sym)}
                  </Button>
                </>
              ) : (
                <Button
                  variant="money"
                  className="col-span-5 !h-11 !text-[15px] font-bold"
                  disabled={!lines.length || busy}
                  onClick={() => {
                    setPayOpen(true);
                  }}
                  hotkey="F9"
                  title="Take the payment now as an advance and send to the kitchen; the bill is raised at the actual weight"
                >
                  {isFuture ? "Take advance / pay" : `Pay ${fmt(total, sym)}`}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-5 gap-2">
            {can.park ? (
              <Button
                variant="secondary"
                className="col-span-1 !h-11 !gap-1 !px-1 !text-[13px] font-bold"
                disabled={busy}
                onClick={handleParkClick}
                title="Park cart or view parked bills (F6)"
                aria-keyshortcuts="F6"
              >
                Park
                {parkedList.length > 0 && (
                  <span className="rounded-full bg-amber-200 px-1.5 text-[11px] font-extrabold leading-4 text-amber-900">{parkedList.length}</span>
                )}
              </Button>
            ) : (
              <span className="col-span-1" />
            )}

            {can.credit ? (
              <>
                <Button
                  variant="secondary"
                  className="col-span-2 !h-11 !text-[12.5px] font-bold border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 transition"
                  disabled={!lines.length || busy}
                  onClick={handleDirectCredit}
                  title={customer && !customer.isDefault ? `Bill directly on credit to ${customer.name}` : "Bill on credit (select customer)"}
                >
                  Credit
                </Button>
                <Button
                  variant="money"
                  className="col-span-2 !h-11 !text-[14px]"
                  disabled={!lines.length || busy}
                  onClick={() => {
                    setPayOpen(true);
                  }}
                  hotkey="F9"
                >
                  Pay {fmt(total, sym)}
                </Button>
              </>
            ) : (
              <Button
                variant="money"
                className="col-span-4 !h-11 !text-[15px]"
                disabled={!lines.length || busy}
                onClick={() => {
                  setPayOpen(true);
                }}
                hotkey="F9"
              >
                Pay {fmt(total, sym)}
              </Button>
            )}
          </div>
        )}
      </div>
    </aside>
  );

  return (
    <div className="-m-2 flex h-[calc(100%+1rem)] min-h-0 flex-col sm:-m-4 sm:h-[calc(100%+2rem)]">
      {billChoice.dialog}
      <KitchenPrintAlert channel={liveTopic} locationId={locationId} />
      <header className="flex h-10 shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-line bg-white px-3 shadow-[var(--shadow)] sm:gap-3">
        <span className="text-[14px] font-semibold tracking-tight">Sell</span>
        <span className="hidden text-[12px] text-ink-soft sm:inline">{locationName}</span>
        {draftId && (
          <div className="flex items-center gap-1.5">
            <Badge tone="amber">
              {draftOrigin === "invoice" ? "📄 Parked (office)" : "🖥️ Parked"} #{draftId}
            </Badge>
            <Link
              href={`/sales/${draftId}/edit`}
              className="text-[11px] font-medium text-brand hover:underline"
              title="Open this parked bill in the detailed bill screen"
            >
              Open in Table ↗
            </Link>
          </div>
        )}
        {can.park && (
          <button
            type="button"
            onClick={() => {
              setDrawerTab("parked");
              setDrawerOpen(true);
            }}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-[12px] font-semibold transition ${
              parkedList.length > 0
                ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                : "border-line bg-white text-ink-soft hover:bg-zebra hover:text-ink"
            }`}
            title="View all parked sales"
          >
            <span>Parked</span>
            <span
              className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold ${
                parkedList.length > 0 ? "bg-amber-200 text-amber-950" : "bg-zinc-200 text-zinc-700"
              }`}
            >
              {parkedList.length}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setDrawerTab("orders");
            setDrawerOpen(true);
          }}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-[12px] font-semibold transition ${
            ordersList.length > 0
              ? "border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100"
              : "border-line bg-white text-ink-soft hover:bg-zebra hover:text-ink"
          }`}
          title="View kitchen orders"
        >
          <span>Orders</span>
          <span
            className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold ${
              ordersList.length > 0 ? "bg-sky-200 text-sky-950" : "bg-zinc-200 text-zinc-700"
            }`}
          >
            {ordersList.length}
          </span>
        </button>
        <a href="/register" className="ml-1 inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-0.5 text-[12px] hover:bg-zebra" title="Cash register">
          {register ? (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              <span className="sm:hidden">#{register.id}</span>
              <span className="hidden sm:inline">Register #{register.id} · {register.sales} bills · drawer {fmt(register.cash, sym)}</span>
            </>
          ) : (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
              <span className="sm:hidden">Register</span>
              <span className="hidden sm:inline">{requireRegister ? "Register closed — open to bill" : "No register open"}</span>
            </>
          )}
        </a>
        <span className="flex-1" />
        <span className="hidden gap-3 text-[11px] text-ink-soft xl:flex">
          <span><Kbd>F3</Kbd> Search</span>
          <span><Kbd>F4</Kbd> Customer</span>
          <span><Kbd>F6</Kbd> Park</span>
          <span><Kbd>F9</Kbd> Pay</span>
          <span><Kbd>Esc</Kbd> Clear</span>
        </span>
      </header>
      <div className="flex min-h-0 flex-1">
        {mainCatalog}
        {cart}
      </div>
      {/* Phones: switch between products and cart */}
      <nav className="grid shrink-0 grid-cols-2 border-t border-line bg-white md:hidden">
        <button type="button" onClick={() => setMobilePane("products")} className={`h-12 text-[14px] font-semibold ${mobilePane === "products" ? "bg-brand-soft text-brand-2" : "text-ink-soft"}`}>
          Products
        </button>
        <button type="button" onClick={() => setMobilePane("cart")} className={`flex h-12 items-center justify-center gap-2 text-[14px] font-semibold ${mobilePane === "cart" ? "bg-brand-soft text-brand-2" : "text-ink-soft"}`}>
          Cart
          {lines.length > 0 && <span className="rounded-full bg-brand px-2 py-0.5 text-[12px] text-white tabular-nums">{lines.length} · {fmt(total, sym)}</span>}
        </button>
      </nav>
      {payOpen && (
        <PaySheet
          total={total.toFixed(2)}
          sym={sym}
          methods={catalog.methods}
          accounts={catalog.accounts}
          customer={customer}
          canCredit={can.credit}
          busy={busy}
          title={
            isFuture
              ? `Advance for the order on ${laterLabel} (optional)`
              : isKitchenCart
                ? "Take payment now — bill at the actual weight"
                : "Collect payment"
          }
          confirmLabel={isFuture ? "Book order" : isKitchenCart ? "Take payment & send to kitchen" : undefined}
          allowPartial={isFuture}
          onClose={() => setPayOpen(false)}
          onRequestCustomer={(opts) => {
            setPayOpen(false);
            setCreditFlow({ type: "pos", pays: [], mode: isKitchenCart && !opts?.complete ? "advance_order" : "sale", complete: opts?.complete });
            setCustOpen(true);
          }}
          // Kitchen cart paid first = an advance on the order: the cutter confirms the real weight and the bill is raised
          // at hand-over for that weight (balance collected / excess refunded). "Pay & complete" still bills right now.
          wallet={!isFuture && !isKitchenCart}
          onConfirm={(pays, meta) => void handleSubmit("final", pays, undefined, isKitchenCart ? "advance_order" : "sale", false, isKitchenCart ? 0 : meta.wallet)}
          onConfirmComplete={
            isKitchenCart && !isFuture
              ? (pays) => void handleSubmit("final", pays, undefined, "sale", true)
              : undefined
          }
        />
      )}
      {settleOrder && (
        <SettleOrderSheet
          order={settleOrder}
          sym={sym}
          methods={catalog.methods}
          accounts={catalog.accounts}
          canCredit={can.credit}
          busy={busy}
          deliver={settle!.deliver}
          onClose={() => setSettle(null)}
          onRequestCustomer={() => {
            const cur = settleOrder;
            setSettle(null);
            setCreditFlow({ type: "order", order: cur, deliver: settle!.deliver, force: settle!.force });
            setCustOpen(true);
          }}
          onConfirm={async (pays, meta) => {
            setBusy(true);
            const pick = await billChoice.choose(settleOrder.id);
            if (!pick) { setBusy(false); return; }
            const r = await invoiceFromOrder({
              orderId: settleOrder.id,
              appendTo: pick.appendTo,
              walletAmount: meta?.wallet ?? 0,
              markDelivered: settle!.deliver,
              forceKitchen: settle!.force,
              payments: pays
                .filter((p) => Number(p.amount) > 0)
                .map((p) => ({
                  paymentMethodId: p.paymentMethodId,
                  accountId: p.accountId,
                  amount: Number(p.amount),
                  referenceNo: p.referenceNo || null,
                  tendered: p.tendered ? Number(p.tendered) : null,
                })),
            });
            setBusy(false);
            if (!r.ok) {
              if (r.error.message.includes("Walk-in customers must pay in full")) {
                toast("Walk-in customers must pay in full. Select or add a customer to bill on credit.", "info");
                const cur = settleOrder;
                setSettle(null);
                setCreditFlow({ type: "order", order: cur, deliver: settle!.deliver, force: settle!.force });
                setCustOpen(true);
                return;
              }
              toast(r.error.message, "error");
              return;
            }
            toast(settle!.deliver
              ? `Token #${settleOrder.tokenNo ?? settleOrder.id} paid and delivered`
              : `Bill finalized for Token #${settleOrder.tokenNo ?? settleOrder.id}`);
            setSettle(null);
            setDone({
              id: r.data.id,
              docNo: r.data.docNo,
              change: r.data.change ?? "0.00",
              total: r.data.grandTotal,
              tokenNo: settleOrder.tokenNo,
              ...handOver(settleOrder),
              delivered: settle!.deliver,
            });
            router.refresh();
          }}
        />
      )}
      {settleParked && (
        <PaySheet
          total={settleParked.grandTotal}
          sym={sym}
          methods={catalog.methods}
          accounts={catalog.accounts}
          customer={
            settleParked.customer && !settleParked.customer.toLowerCase().includes("walk-in")
              ? {
                  id: settleParked.contactId ?? 0,
                  name: settleParked.customer,
                  mobile: "",
                  code: null,
                  isDefault: false,
                  priceGroupId: null,
                  customerGroupId: null,
                  creditLimit: null,
                  groupPriceGroupId: null,
                  groupDiscount: null,
                  due: "0",
                }
              : null
          }
          canCredit={can.credit}
          busy={busy}
          title={`Collect Payment · Bill #${settleParked.id}`}
          subtitle={`Parked Bill #${settleParked.id} · Customer: ${settleParked.customer ?? "Walk-in"}`}
          onClose={() => setSettleParked(null)}
          onRequestCustomer={() => {
            const cur = settleParked;
            setSettleParked(null);
            setCreditFlow({ type: "parked", bill: cur });
            setCustOpen(true);
          }}
          wallet
          onConfirm={async (pays, meta) => {
            setBusy(true);
            const d = await loadDraftAction(settleParked.id);
            if (!d) {
              setBusy(false);
              toast("Parked bill no longer exists", "error");
              setSettleParked(null);
              return;
            }
            const r = await saveSale({
              id: d.id,
              status: "final",
              walletAmount: meta.wallet,
              subType: "pos",
              contactId: d.contactId,
              locationId,
              priceGroupId: d.priceGroupId,
              discountType: (d.discountType as "fixed" | "percentage") || null,
              discountValue: Number(d.discountValue || 0),
              lines: d.lines.map((l) => ({
                variationId: l.variationId,
                quantity: l.quantity,
                unitPrice: l.unitPrice,
                priceMode: "inclusive",
                discountType: (l.discountType as "fixed" | "percentage") || null,
                discountValue: l.discountValue,
                taxCategoryId: l.taxCategoryId,
                note: l.note || null,
              })),
              payments: pays
                .filter((p) => Number(p.amount) > 0)
                .map((p) => ({
                  paymentMethodId: p.paymentMethodId,
                  accountId: p.accountId,
                  amount: Number(p.amount),
                  referenceNo: p.referenceNo || null,
                  tendered: p.tendered ? Number(p.tendered) : null,
                })),
            });
            setBusy(false);
            if (!r.ok) {
              toast(r.error.message, "error");
              return;
            }
            toast(`Bill #${r.data.docNo ?? r.data.id} finalized!`);
            setSettleParked(null);
            setDone({
              id: r.data.id,
              docNo: r.data.docNo,
              change: r.data.change ?? "0.00",
              total: r.data.grandTotal,
              tokenNo: r.data.tokenNo ?? null,
              ...saleHandOver(r.data, false),
            });
            await refreshParked();
            router.refresh();
          }}
        />
      )}
      {drawerOpen && (
        <BillsAndOrdersSheet
          activeTab={drawerTab}
          onTabChange={setDrawerTab}
          parked={parkedList}
          orders={ordersList}
          sym={sym}
          canCredit={can.credit}
          onClose={() => setDrawerOpen(false)}
          onResumeParked={(id) => void resume(id)}
          onDiscardParked={(id) => void handleDiscard(id)}
          onPayParked={handlePayParked}
          onQuickCashParked={(p) => void handleQuickCashParked(p)}
          onCreditParked={(p) => void handleCreditParked(p)}
          onSettleOrder={handlePayOrder}
          onQuickCashOrder={(o) => void handleQuickCashOrder(o)}
          onCreditOrder={(o) => void handleCreditOrder(o)}
          onCancelOrder={(o) => void handleCancelOrder(o)}
          onDeliverOrder={(o) => void handleDeliverOrder(o)}
        />
      )}
      {custOpen && (
        <CustomerSheet
          current={customer}
          title={creditFlow ? "Select Customer for Credit" : "Customer"}
          promptMessage={
            creditFlow
              ? "Walk-in customers must pay in full. Select or add a customer to bill on credit."
              : undefined
          }
          onClose={() => {
            setCustOpen(false);
            setCreditFlow(null);
          }}
          onPick={async (c) => {
            setCustOpen(false);
            const chosen = c && !c.isDefault ? c : null;
            if (chosen) {
              setCustomer(chosen);
              setPriceGroupId(chosen.priceGroupId ?? chosen.groupPriceGroupId ?? defaultPriceGroupId);
            } else {
              setCustomer(null);
              setPriceGroupId(defaultPriceGroupId);
            }
            if (creditFlow) {
              const flow = creditFlow;
              setCreditFlow(null);
              if (!chosen) {
                toast("Walk-in customers must pay in full. Select or add a customer to bill on credit.", "error");
                return;
              }
              if (flow.type === "pos") {
                await handleSubmit("final", flow.pays, chosen.id, flow.mode ?? "sale", flow.complete ?? false);
              } else if (flow.type === "parked") {
                await finalizeCreditParked(flow.bill, chosen);
              } else if (flow.type === "order") {
                await finalizeCreditOrder(flow.order, chosen, flow.deliver ?? false, flow.force ?? false);
              }
            }
          }}
          sym={sym}
        />
      )}
      {variantSheet && (
        <Sheet title={`${variantSheet.name} — pick a variant`} onClose={() => setVariantSheet(null)} width="w-[460px]">
          <div className="grid grid-cols-2 gap-2">
            {[variantSheet, ...(variantsOf.get(variantSheet.variationId) ?? [])].map((v) => {
              const vOut = v.manageStock && v.stock <= 0;
              return (
                <button
                  key={v.variationId}
                  onClick={() => { add(v, 1); setVariantSheet(null); }}
                  className={`flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-left hover:border-brand hover:bg-brand-soft active:scale-[.98] ${v.baseVariationId ? "border-line" : "border-dashed border-brand/40"} ${vOut ? "opacity-60" : ""}`}
                >
                  <span className="text-[13.5px] font-semibold">{v.baseVariationId ? v.variation : `${v.name} (plain)`}</span>
                  <span className="text-[12px] tabular-nums text-brand-2">{fmt(priceOf(v), sym)}/{v.unit}{v.manageStock ? <span className="text-ink-soft"> · {vOut ? "out" : `${v.stock} ${v.unit}`}</span> : null}</span>
                </button>
              );
            })}
          </div>
        </Sheet>
      )}
      {done && (
        <DoneSheet
          done={done}
          sym={sym}
          onNew={() => {
            setDone(null);
            searchRef.current?.focus();
          }}
          onCompleteOrder={handleCompleteDoneOrder}
          onDeliver={handleDeliverFromDone}
        />
      )}
      {confirmDialog}
    </div>
  );
}

function Sheet({
  title,
  children,
  onClose,
  width = "w-[520px]",
  zIndex = "z-[150]",
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  width?: string;
  zIndex?: string;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);
  return (
    <div
      className={`fixed inset-0 ${zIndex} flex items-center justify-center bg-title/40 p-4`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`${width} max-h-[92vh] overflow-auto rounded-lg border border-line bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)]`}>
        <header className="flex h-10 items-center justify-between border-b border-line-soft px-4 text-[14px] font-semibold">
          {title}
          <button onClick={onClose} className="rounded px-1.5 text-ink-soft hover:bg-zebra">✕</button>
        </header>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

function CustomerSheet({
  current,
  onClose,
  onPick,
  sym,
  title = "Customer",
  promptMessage,
  zIndex = "z-[200]",
}: {
  current: Customer | null;
  onClose: () => void;
  onPick: (c: Customer | null) => void;
  sym: string;
  title?: string;
  promptMessage?: string;
  zIndex?: string;
}) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Customer[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  useEffect(() => {
    let on = true;
    const t = setTimeout(async () => {
      const r = await searchCustomersAction(q);
      if (on) setRows(r);
    }, q ? 150 : 0);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <Sheet title={title} onClose={onClose} zIndex={zIndex}>
      {promptMessage && (
        <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-[12.5px] text-amber-900 font-medium">
          {promptMessage}
        </div>
      )}
      <Input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search mobile number or name…"
        inputMode="tel"
        className="!h-10 mb-2 !text-[14px]"
        onKeyDown={(e) => {
          if (e.key === "Enter" && rows[0]) onPick(rows[0]);
        }}
      />
      <ul className="max-h-64 divide-y divide-line-soft overflow-auto rounded-md border border-line">
        {rows.map((c) => (
          <li key={c.id}>
            <button
              onClick={() => onPick(c)}
              className={`flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-brand-soft ${current?.id === c.id ? "bg-brand-soft" : ""}`}
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-zebra text-[12px] font-bold">{c.name[0]}</span>
              <span className="flex-1">
                <span className="block text-[13px] font-medium">
                  {c.name}
                  {c.isDefault && <Badge tone="blue">walk-in</Badge>}
                </span>
                <span className="block text-[11px] text-ink-soft">
                  {c.mobile}
                  {c.code ? ` · ${c.code}` : ""}
                </span>
              </span>
              {Number(c.due) > 0.005 && <span className="text-[12px] tabular-nums text-amber-700">due {fmt(c.due, sym)}</span>}
              {Number(c.due) < -0.005 && <span className="text-[12px] tabular-nums text-emerald-700">advance {fmt(Math.abs(Number(c.due)), sym)}</span>}
            </button>
          </li>
        ))}
        {rows.length === 0 && (
          <li className="px-3 py-3 text-[12.5px] text-ink-soft">
            {q.trim() ? "No matching customer found. Add them with just name & mobile below." : "No customers yet."}
          </li>
        )}
      </ul>
      {!adding ? (
        <div className="mt-3 flex items-center justify-between border-t border-line-soft pt-2.5">
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              if (/^\d{6,}$/.test(q.trim())) {
                setMobile(q.trim());
                setName("");
              } else {
                setName(q.trim());
                setMobile("");
              }
            }}
            className="text-[13px] font-semibold text-brand hover:underline"
          >
            + New customer {q.trim() ? `"${q.trim()}"` : ""}
          </button>
          <span className="text-[11px] text-ink-soft">Just name &amp; mobile</span>
        </div>
      ) : (
        <form
          className="mt-3 rounded-md border border-line bg-zebra p-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const trimmedMobile = mobile.trim();
            const trimmedName = name.trim();
            if (trimmedMobile.length < 6) {
              return toast("Mobile number must be at least 6 digits", "error");
            }
            if (!trimmedName) {
              return toast("Customer name is required", "error");
            }
            const r = await quickAddCustomerAction({ name: trimmedName, mobile: trimmedMobile });
            if (!r.ok) {
              const msg = r.error.fieldErrors
                ? Object.values(r.error.fieldErrors).flat().join(", ")
                : r.error.message;
              return toast(msg || "Could not add customer", "error");
            }
            const found = await searchCustomersAction(trimmedMobile);
            const c = found.find((x) => x.id === r.data.id) ?? {
              id: r.data.id,
              name: trimmedName,
              mobile: trimmedMobile,
              code: null,
              isDefault: false,
              priceGroupId: null,
              customerGroupId: null,
              creditLimit: null,
              groupPriceGroupId: null,
              groupDiscount: null,
              due: "0",
            };
            onPick(c);
            toast(`Customer "${trimmedName}" created and selected`);
          }}
        >
          <div className="mb-2 text-xs font-semibold text-ink">Add New Customer (Name &amp; Mobile)</div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11.5px] text-ink-soft">
              Name
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer name" required autoFocus />
            </label>
            <label className="text-[11.5px] text-ink-soft">
              Mobile
              <Input value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="Mobile no." inputMode="tel" required />
            </label>
          </div>
          <div className="mt-2.5 flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" className="!h-8 !text-xs" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button type="submit" className="!h-8 !text-xs font-semibold">
              Add Customer
            </Button>
          </div>
        </form>
      )}
    </Sheet>
  );
}

const PaySheet = CollectPaymentModal;

function SettleOrderSheet({
  order,
  sym,
  methods,
  accounts,
  canCredit,
  busy,
  onClose,
  onConfirm,
  onRequestCustomer,
  deliver = false,
}: {
  deliver?: boolean;
  order: Pending[number];
  sym: string;
  methods: Catalog["methods"];
  accounts: Catalog["accounts"];
  canCredit: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: (payments: Pay[], meta?: { wallet: number }) => void;
  onRequestCustomer?: () => void;
}) {
  const balance = Decimal.max(D(order.grandTotal).minus(D(order.paidTotal)), 0);
  const isWalkIn = !order.customer || order.customer.toLowerCase().includes("walk-in") || !order.contactId;

  if (balance.lte(0.005)) {
    return (
      <Sheet title={`Collect & Bill — Token #${order.tokenNo ?? order.id}`} onClose={onClose} width="w-[520px]">
        <div className="mb-3 rounded-md bg-zebra p-3 text-[13px]">
          <div className="flex justify-between font-semibold">
            <span>Customer: {order.customer ?? "Walk-in"}</span>
            <span className="font-mono">Token #{order.tokenNo ?? order.id}</span>
          </div>
          <div className="mt-2 flex justify-between text-ink-soft">
            <span>Order total:</span>
            <span className="tabular-nums font-semibold text-ink">{fmt(order.grandTotal, sym)}</span>
          </div>
          {Number(order.paidTotal) > 0 && (
            <div className="flex justify-between text-green-700">
              <span>Advance already paid:</span>
              <span className="tabular-nums">−{fmt(order.paidTotal, sym)}</span>
            </div>
          )}
        </div>
        <div className="mb-4 rounded-md border border-green-200 bg-green-50 p-3 text-[13px] text-green-800">
          ✓ Order is already fully prepaid. Click <b>Finalize bill</b> to print the receipt and mark it billed.
        </div>
        <div className="grid grid-cols-5 gap-2">
          <Button variant="secondary" className="col-span-2 !h-11" onClick={onClose}>Cancel</Button>
          <Button variant="money" className="col-span-3 !h-11 font-bold" disabled={busy} onClick={() => onConfirm([])}>
            {busy ? "Finalizing…" : deliver ? "Complete & deliver" : "Finalize bill & print"}
          </Button>
        </div>
      </Sheet>
    );
  }

  return (
    <PaySheet
      total={balance.toFixed(2)}
      sym={sym}
      methods={methods}
      accounts={accounts}
      customer={
        !isWalkIn
          ? {
              id: order.contactId ?? 0,
              name: order.customer!,
              mobile: order.mobile ?? "",
              code: null,
              isDefault: false,
              priceGroupId: null,
              customerGroupId: null,
              creditLimit: null,
              groupPriceGroupId: null,
              groupDiscount: null,
              due: "0",
            }
          : null
      }
      canCredit={canCredit}
      busy={busy}
      title={`${deliver ? "Pay & complete" : "Collect balance"} — Token #${order.tokenNo ?? order.id}`}
      confirmLabel={deliver ? "Pay & deliver" : undefined}
      subtitle={`Order Total: ${fmt(order.grandTotal, sym)}${Number(order.paidTotal) > 0 ? ` · Advance paid: ${fmt(order.paidTotal, sym)}` : ""} · Customer: ${order.customer ?? "Walk-in"}`}
      onClose={onClose}
      onRequestCustomer={onRequestCustomer}
      onConfirm={onConfirm}
      wallet
    />
  );
}

type Done = {
  id: number; docNo: string | null; change: string; total: string; tokenNo?: string | null; isOrder?: boolean;
  /** Billed order that can be handed over from the receipt popup. */
  deliverOrderId?: number | null;
  /** Kitchen finished (or nothing to cook) when it was billed. */
  kitchenDone?: boolean;
  delivered?: boolean;
};

/** Paid POS sale with a token (kitchen / order type): it can be handed over from the receipt popup too. */
function saleHandOver(r: { id: number; tokenNo?: string | null }, kitchenDone: boolean): Pick<Done, "deliverOrderId" | "kitchenDone"> {
  return r.tokenNo ? { deliverOrderId: r.id, kitchenDone } : {};
}

/** Delivery info for the receipt popup after billing an order from the Orders list. */
function handOver(o: Pending[number]): Pick<Done, "deliverOrderId" | "kitchenDone"> {
  return { deliverOrderId: o.id, kitchenDone: isKitchenDone(o.kitchenStatus) };
}

function DoneSheet({
  done,
  sym,
  onNew,
  onCompleteOrder,
  onDeliver,
}: {
  done: Done;
  sym: string;
  onNew: () => void;
  onCompleteOrder?: (orderId: number) => Promise<void>;
  onDeliver?: (orderId: number, force: boolean) => Promise<void>;
}) {
  const [completing, setCompleting] = useState(false);
  const [delivering, setDelivering] = useState(false);
  const { ask, confirmDialog } = useConfirm();

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onNew();
      } else if (e.key === "Enter" && !done.isOrder) {
        e.preventDefault();
        onNew();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onNew, done.isOrder]);

  return (
    <Sheet title={done.tokenNo ? `Order Token #${done.tokenNo}` : "Sale complete"} onClose={onNew} width="w-[420px]" zIndex="z-[210]">
      <div className="text-center">
        <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-green-50 text-2xl text-accent">✓</div>
        {done.tokenNo ? (
          <div className="mb-2">
            <span className="text-[12px] uppercase tracking-wider text-ink-soft">Token Number</span>
            <div className="text-[44px] font-black text-brand leading-none">#{done.tokenNo}</div>
          </div>
        ) : (
          <div className="font-mono text-[15px] font-semibold">{done.docNo}</div>
        )}
        <div className="mt-1 text-[28px] font-bold tabular-nums">{fmt(done.total, sym)}</div>
        {Number(done.change) > 0 && (
          <div className="mt-1 text-[15px] text-accent">
            Change to return: <b className="tabular-nums">{fmt(done.change, sym)}</b>
          </div>
        )}
      </div>

      {done.delivered && (
        <div className="mt-4 rounded-md border border-green-200 bg-green-50 p-2.5 text-center text-[14px] font-bold text-green-800">
          ✓ Delivered to customer
        </div>
      )}

      {!done.delivered && done.deliverOrderId != null && onDeliver && (
        <div className="mt-4">
          <Button
            variant="money"
            className="w-full py-2.5 text-[15px] font-bold shadow-sm"
            disabled={delivering}
            title={done.kitchenDone ? "Hand the order to the customer" : "The kitchen is still working — this completes it anyway"}
            onClick={async () => {
              setDelivering(true);
              try {
                if (!done.kitchenDone && !(await ask({ title: "Kitchen is still working", message: "Kitchen is still working on this order. Deliver it anyway?\n\nIt will be removed from the kitchen screen.", confirmLabel: "Deliver anyway" }))) return;
                await onDeliver(done.deliverOrderId!, !done.kitchenDone);
              } finally {
                setDelivering(false);
              }
            }}
          >
            {delivering ? "Saving…" : "✓ Mark delivered"}
          </Button>
          {!done.kitchenDone && (
            <p className="mt-1 text-center text-[12px] text-ink-soft">Kitchen is still working — delivering now clears it from the kitchen screen.</p>
          )}
        </div>
      )}

      {done.isOrder && onCompleteOrder && (
        <div className="mt-4">
          <Button
            variant="money"
            className="w-full py-2.5 text-[15px] font-bold shadow-sm"
            disabled={completing}
            onClick={async () => {
              setCompleting(true);
              try {
                await onCompleteOrder(done.id);
              } finally {
                setCompleting(false);
              }
            }}
          >
            {completing ? "Completing order..." : "✓ Complete Order"}
          </Button>
        </div>
      )}

      <div className="mt-3 grid grid-cols-3 gap-2">
        <Button variant="secondary" onClick={() => window.open(`/print/sales/${done.id}`, "_blank", "width=420,height=700")}>
          Print
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            const url = done.isOrder ? `/sales/orders/${done.id}` : `/sales/${done.id}`;
            window.open(url, "_self");
          }}
        >
          {done.isOrder ? "View order" : "View"}
        </Button>
        <Button onClick={onNew} hotkey={done.isOrder ? undefined : "Enter"}>
          New sale
        </Button>
      </div>
      {confirmDialog}
    </Sheet>
  );
}

function BillsAndOrdersSheet({
  activeTab,
  onTabChange,
  parked,
  orders,
  sym,
  canCredit,
  onClose,
  onResumeParked,
  onDiscardParked,
  onPayParked,
  onQuickCashParked,
  onCreditParked,
  onSettleOrder,
  onQuickCashOrder,
  onCreditOrder,
  onCancelOrder,
  onDeliverOrder,
}: {
  activeTab: "parked" | "orders";
  onTabChange: (tab: "parked" | "orders") => void;
  parked: Parked;
  orders: Pending;
  sym: string;
  canCredit: boolean;
  onClose: () => void;
  onResumeParked: (id: number) => void;
  onDiscardParked: (id: number) => void;
  onPayParked: (p: Parked[number]) => void;
  onQuickCashParked: (p: Parked[number]) => void;
  onCreditParked: (p: Parked[number]) => void;
  onSettleOrder: (o: Pending[number]) => void;
  onQuickCashOrder: (o: Pending[number]) => void;
  onCreditOrder: (o: Pending[number]) => void;
  onCancelOrder: (o: Pending[number]) => void;
  onDeliverOrder: (o: Pending[number]) => void;
}) {
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();

  const filteredParked = useMemo(() => {
    if (!q) return parked;
    return parked.filter((p) => {
      const name = (p.customer ?? "").toLowerCase();
      const idStr = String(p.id);
      const items = (p.itemsSummary ?? "").toLowerCase();
      return name.includes(q) || idStr.includes(q) || items.includes(q);
    });
  }, [parked, q]);

  const filteredOrders = useMemo(() => {
    if (!q) return orders;
    return orders.filter((o) => {
      const name = (o.customer ?? "").toLowerCase();
      const mob = (o.mobile ?? "").toLowerCase();
      const token = (o.tokenNo ?? "").toLowerCase();
      const doc = (o.docNo ?? "").toLowerCase();
      const idStr = String(o.id);
      const items = (o.itemsSummary ?? "").toLowerCase();
      return (
        name.includes(q) ||
        mob.includes(q) ||
        token.includes(q) ||
        doc.includes(q) ||
        idStr.includes(q) ||
        items.includes(q)
      );
    });
  }, [orders, q]);

  return (
    <Sheet
      title={activeTab === "parked" ? `Parked Bills (${parked.length})` : `Kitchen Orders (${orders.length})`}
      onClose={onClose}
      width="w-[620px]"
    >
      {/* Top Segmented Tabs & Search */}
      <div className="flex items-center justify-between gap-2 border-b border-line pb-3 mb-3">
        <div className="flex items-center rounded-lg bg-zinc-100 p-1">
          <button
            type="button"
            onClick={() => onTabChange("parked")}
            className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === "parked"
                ? "bg-white text-ink shadow-sm"
                : "text-ink-soft hover:text-ink"
            }`}
          >
            <span>Parked Bills</span>
            <span
              className={`inline-flex items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                activeTab === "parked" ? "bg-amber-100 text-amber-900" : "bg-zinc-200 text-zinc-600"
              }`}
            >
              {parked.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange("orders")}
            className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === "orders"
                ? "bg-white text-ink shadow-sm"
                : "text-ink-soft hover:text-ink"
            }`}
          >
            <span>Kitchen &amp; Orders</span>
            <span
              className={`inline-flex items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                activeTab === "orders" ? "bg-brand-soft text-brand-2" : "bg-zinc-200 text-zinc-600"
              }`}
            >
              {orders.length}
            </span>
          </button>
        </div>

        {/* Quick Search */}
        <div className="relative flex-1 max-w-[200px]">
          <input
            type="text"
            placeholder="Search..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-md border border-line bg-white px-2.5 py-1 text-xs text-ink placeholder:text-ink-soft/60 focus:border-brand focus:outline-none"
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-ink-soft hover:text-ink"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: Parked Bills */}
      {activeTab === "parked" && (
        <>
          {filteredParked.length === 0 ? (
            <div className="py-12 text-center text-ink-soft">
              <div className="mb-2 text-xl font-bold text-ink">
                {search ? "No matching parked bills" : "No parked bills"}
              </div>
              <p className="text-[13px]">
                {search
                  ? "Try adjusting your search keywords."
                  : "When a customer needs time, click \u201cPark\u201d to save their cart and serve the next person."}
              </p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[68vh] overflow-y-auto pr-1">
              {filteredParked.map((p) => {
                const items = p.itemsSummary ? p.itemsSummary.split(", ") : [];
                const timeStr = p.createdAt
                  ? new Date(p.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                  : "";
                return (
                  <div
                    key={p.id}
                    className="rounded-lg border border-line bg-white p-3.5 shadow-sm transition hover:border-brand hover:shadow-md"
                  >
                    <div className="flex items-start justify-between gap-3 border-b border-line-soft pb-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-soft text-[12px] font-bold text-brand-2">
                            {(p.customer ?? "W")[0]}
                          </span>
                          <div>
                            <div className="font-semibold text-[14px] text-ink truncate">
                              {p.customer ?? "Walk-in customer"}
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-ink-soft">
                              <span className="font-mono font-medium">#{p.id}</span>
                              {timeStr && (
                                <>
                                  <span>·</span>
                                  <span>{timeStr}</span>
                                </>
                              )}
                              <span>·</span>
                              <span className="font-medium text-ink">
                                {p.lines} {p.lines === 1 ? "item" : "items"}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="text-right flex flex-col items-end gap-1">
                        <div className="text-[18px] font-bold tabular-nums text-brand-2">
                          {fmt(p.grandTotal, sym)}
                        </div>
                        <div className="flex items-center gap-1">
                          <Badge tone="amber">Parked</Badge>
                          <Badge tone={p.subType === "pos" || p.source === "pos" ? "blue" : "neutral"}>
                            {p.subType === "pos" || p.source === "pos" ? "🖥️ POS" : "📄 Table"}
                          </Badge>
                        </div>
                      </div>
                    </div>

                    {/* Items list preview as badges */}
                    {items.length > 0 && (
                      <div className="my-2.5 flex flex-wrap gap-1.5">
                        {items.map((item, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-[11.5px] font-medium text-zinc-800"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* One line: a cashier reads this row left to right, and wrapped buttons jump under the thumb.
                        Too narrow to fit scrolls sideways rather than reflowing. */}
                    <div className="mt-2.5 flex flex-nowrap items-center justify-end gap-2 overflow-x-auto pt-2 border-t border-line-soft">
                      <Button
                        variant="secondary"
                        className="!h-8 shrink-0 !text-[12px] text-red-600 hover:bg-red-50 hover:text-red-700"
                        onClick={() => onDiscardParked(p.id)}
                      >
                        Discard
                      </Button>
                      <Button
                        variant="secondary"
                        className="!h-8 shrink-0 !text-[12px] px-2.5"
                        onClick={() => onResumeParked(p.id)}
                      >
                        Resume in POS
                      </Button>
                      <Link
                        href={`/sales/${p.id}/edit`}
                        className="!h-8 shrink-0 !text-[12px] px-2.5 inline-flex items-center justify-center rounded-md border border-line bg-white hover:bg-zinc-50 text-ink font-medium transition"
                        title="Open this parked bill in the detailed bill screen"
                      >
                        📄 Edit in Table
                      </Link>
                      <Button
                        type="button"
                        variant="secondary"
                        className="!h-8 shrink-0 !text-[12px] px-2.5 font-medium border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                        onClick={() => onQuickCashParked(p)}
                      >
                        Quick Cash
                      </Button>
                      {canCredit && (
                        <Button
                          type="button"
                          variant="secondary"
                          className="!h-8 shrink-0 !text-[12px] px-2.5 font-medium border-amber-300 text-amber-900 hover:bg-amber-50"
                          onClick={() => onCreditParked(p)}
                          title={p.customer ? `Mark as credit to ${p.customer}` : "Mark as credit (requires customer)"}
                        >
                          Credit
                        </Button>
                      )}
                      <Button
                        variant="money"
                        className="!h-8 shrink-0 !text-[12.5px] px-3 font-semibold"
                        onClick={() => onPayParked(p)}
                      >
                        Pay {fmt(p.grandTotal, sym)}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Tab 2: Kitchen & Orders */}
      {activeTab === "orders" && (
        <>
          {filteredOrders.length === 0 ? (
            <div className="py-12 text-center text-ink-soft">
              <div className="mb-2 text-xl font-bold text-ink">
                {search ? "No matching orders" : "No active kitchen orders"}
              </div>
              <p className="text-[13px]">
                {search
                  ? "Try adjusting your search keywords."
                  : "Confirmed orders sent to the kitchen will show up here for live tracking and settlement."}
              </p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[68vh] overflow-y-auto pr-1">
              {filteredOrders.map((o) => {
                const isReady = o.status === "ready" || o.kitchenStatus === "ready";
                const isCooking = o.kitchenStatus === "preparing";
                const items = o.itemsSummary ? o.itemsSummary.split(", ") : [];
                const timeStr = o.createdAt
                  ? new Date(o.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                  : "";
                const grand = Number(o.grandTotal ?? 0);
                const paid = Number(o.paidTotal ?? 0);
                const due = Math.max(0, grand - paid);
                const settled = isBilled(o.type, o.status) || due <= 0.005;

                return (
                  <div
                    key={o.id}
                    className={`rounded-lg border p-3.5 shadow-sm transition hover:shadow-md ${
                      isReady
                        ? "border-emerald-300 bg-emerald-50/20"
                        : "border-line bg-white hover:border-brand"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3 border-b border-line-soft pb-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`flex h-8 items-center justify-center rounded-lg px-2 text-[13px] font-black tracking-tight ${
                              isReady
                                ? "bg-emerald-600 text-white"
                                : "bg-brand text-white"
                            }`}
                          >
                            {o.tokenNo ? `#${o.tokenNo}` : `Order ${o.id}`}
                          </span>
                          <div>
                            <div className="font-semibold text-[14px] text-ink truncate flex items-center gap-1.5">
                              <span>{o.customer ?? "Walk-in customer"}</span>
                              {o.mobile && (
                                <span className="text-[11px] font-normal text-ink-soft">
                                  ({o.mobile})
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-ink-soft">
                              {o.docNo && <span className="font-mono">{o.docNo}</span>}
                              {timeStr && (
                                <>
                                  <span>·</span>
                                  <span>{timeStr}</span>
                                </>
                              )}
                              <span>·</span>
                              <span className="font-medium text-ink">
                                {o.lines} {o.lines === 1 ? "item" : "items"}
                              </span>
                              {o.orderType && (
                                <>
                                  <span>·</span>
                                  <span className="capitalize font-medium text-brand-2">
                                    {o.orderType.replace("_", " ")}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="text-[18px] font-bold tabular-nums text-brand-2">
                          {fmt(o.grandTotal, sym)}
                        </div>
                        <div className="flex items-center justify-end gap-1.5 mt-0.5">
                          {paid > 0 && due > 0 && (
                            <span className="text-[10.5px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">
                              Due: {fmt(due, sym)}
                            </span>
                          )}
                          {due <= 0.005 && paid > 0 && (
                            <span className="text-[10.5px] font-bold text-emerald-700 bg-emerald-100/80 px-1.5 py-0.5 rounded">
                              ✓ Paid
                            </span>
                          )}
                          <Badge tone={isReady ? "green" : isCooking ? "amber" : "blue"}>
                            {isReady ? "Ready" : isCooking ? "Cooking" : "In Kitchen"}
                          </Badge>
                        </div>
                      </div>
                    </div>

                    {/* Items chips preview */}
                    {items.length > 0 && (
                      <div className="my-2.5 flex flex-wrap gap-1.5">
                        {items.map((item, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-[11.5px] font-medium text-zinc-800"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* One line: a cashier reads this row left to right, and wrapped buttons jump under the thumb.
                        Too narrow to fit scrolls sideways rather than reflowing. */}
                    <div className="mt-2.5 flex flex-nowrap items-center justify-end gap-2 overflow-x-auto pt-2 border-t border-line-soft">
                      <Button
                        variant="secondary"
                        className="!h-8 shrink-0 !text-[12px] text-red-600 hover:bg-red-50 hover:text-red-700"
                        onClick={() => onCancelOrder(o)}
                      >
                        Cancel
                      </Button>
                      {settled ? (
                        <Button
                          variant="money"
                          className="!h-8 shrink-0 !text-[12.5px] px-4 font-bold bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm flex items-center gap-1.5"
                          onClick={() => onDeliverOrder(o)}
                          title="Order is already paid in full. Handover and complete order."
                        >
                          <span className="text-base leading-none">✓</span>
                          <span>Deliver now</span>
                        </Button>
                      ) : (
                        <>
                          <Button
                            type="button"
                            variant="secondary"
                            className="!h-8 shrink-0 !text-[12px] px-2.5 font-medium border-emerald-300 text-emerald-800 hover:bg-emerald-50"
                            onClick={() => onQuickCashOrder(o)}
                          >
                            Quick Cash
                          </Button>
                          {canCredit && (
                            <Button
                              type="button"
                              variant="secondary"
                              className="!h-8 shrink-0 !text-[12px] px-2.5 font-medium border-amber-300 text-amber-900 hover:bg-amber-50"
                              onClick={() => onCreditOrder(o)}
                              title={o.customer ? `Mark as credit to ${o.customer}` : "Mark as credit (requires customer)"}
                            >
                              Credit
                            </Button>
                          )}
                          <Button
                            variant="money"
                            className="!h-8 shrink-0 !text-[12.5px] px-3 font-semibold"
                            onClick={() => onSettleOrder(o)}
                          >
                            {isReady ? "Collect & Settle" : "Collect & Bill"} ({fmt(due, sym)})
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}

const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
/** Local calendar date as YYYY-MM-DD (what <input type="date"> uses). */
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** "today 4:30 pm" / "tomorrow 10:00 am" / "Sat 28 Sep, 10:00 am". */
function whenLabel(d: Date) {
  const days = Math.round((new Date(d.toDateString()).getTime() - new Date(new Date().toDateString()).getTime()) / 86400000);
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  return days === 0 ? `today ${time}` : days === 1 ? `tomorrow ${time}` : `${d.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short" })}, ${time}`;
}
