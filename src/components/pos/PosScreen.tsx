"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Decimal from "decimal.js";
import { saveSale, loadDraftAction, deleteDraftAction } from "@/lib/services/sales";
import { createSalesOrder, invoiceFromOrder, getPendingOrdersAction, cancelOrder, deliverOrder } from "@/lib/services/sales-orders";
import { useBillChoice } from "@/components/sales-orders/BillChoice";
import { Badge, Kbd, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { CollectPaymentModal as PaySheet } from "@/components/payments/CollectPaymentModal";
import { useConfirm } from "@/components/ui/useConfirm";
import { isBilled, isKitchenDone } from "@/lib/orders";
import type { LiveChannel } from "@/lib/live";
import { KitchenPrintAlert } from "@/components/print/KitchenPrintAlert";
import { Sheet } from "./Sheet";
import { CustomerSheet } from "./CustomerSheet";
import { SettleOrderSheet } from "./SettleOrderSheet";
import { DoneSheet } from "./DoneSheet";
import { BillsAndOrdersSheet } from "./BillsAndOrdersSheet";
import { useCart } from "./useCart";
import { useOrdersLive } from "./useOrdersLive";
import { PosCatalog } from "./PosCatalog";
import { CartLines } from "./CartLines";
import { CartFooter } from "./CartFooter";
import { SimplePos } from "./simple/SimplePos";
import { SimplePaySheet } from "./simple/SimplePaySheet";
import { SimpleDone } from "./simple/SimpleDone";
import { setDeviceUiMode, type PosUiMode } from "./ui-mode";
import { resolvePrefs, TEXT_ZOOM, type DevicePrefs } from "./device-prefs";
import { I18nProvider, LANGS, translate } from "@/lib/i18n";
import { playTick, setSoundPrefs } from "@/lib/pos-sounds";
import { D, newCartKey, saleHandOver, handOver, addDays, ymd } from "./types";
import type { Catalog, Item, Parked, Pending, Stations, Customer, Pay, Done } from "./types";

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
  uiMode = "classic",
  prefs = resolvePrefs(() => undefined, null, null, uiMode === "simple"),
}: {
  /** Language, text size, sounds, spoken total for this device (docs/22 §4.5). */
  prefs?: DevicePrefs;
  /** Classic (dense) or Simple (touch, docs/22) sell screen — Settings → Business, per-device override under More. */
  uiMode?: PosUiMode;
  register: { id: number; openedAt: string; opening: string; cash: string; sales: number } | null;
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
  can: { discount: boolean; editPrice: boolean; credit: boolean; park: boolean; changePriceGroup: boolean; openRegister?: boolean; closeRegister?: boolean };
  defaultPriceGroupId: number | null;
  roundToWhole: boolean;
  /** Settings → Sale screen: the bill discount type a new POS bill starts with. */
  defaultBillDiscount?: "" | "fixed" | "percentage";
}) {
  const router = useRouter();
  // Guards are the app's own modal, not window.confirm — see useConfirm.
  const { ask, confirmDialog } = useConfirm();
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

  const onAdd = useCallback(() => { setDone(null); playTick(); }, []);
  useEffect(() => { setSoundPrefs({ sound: prefs.sound, speak: prefs.speak, speech: LANGS.find((l) => l.code === prefs.lang)?.speech ?? "en-IN" }); }, [prefs.sound, prefs.speak, prefs.lang]);
  const onClearCart = useCallback(() => setPayOpen(false), []);
  const {
    lines, setLines, customer, setCustomer, priceGroupId, setPriceGroupId, draftId, draftOrigin,
    discountType, setDiscountType, discountValue, setDiscountValue, priceEdit, setPriceEdit,
    cat, setCat, q, setQ, groupVariants, setGroupVariants,
    orderType, setOrderType, promisedMins, setPromisedMins, later, setLater, stationId, setStationId,
    mobilePane, setMobilePane,
    isFuture, isKitchenCart, laterAt, now, laterLabel,
    variantsOf, items, priceOf, add, setLine, variantChoices, switchVariant, listPriceOf, commitPrice, onSearchEnter,
    sub, tax, disc, total,
    clear, applyDraft,
  } = useCart({ catalog, stations, initialCustomer, defaultPriceGroupId, roundToWhole, defaultBillDiscount, onAdd, onClear: onClearCart });
  const { parkedList, ordersList, refreshParked, refreshOrders, refreshAll, setOrdersOverride } = useOrdersLive({ locationId, parked, pendingOrders, liveTopic, sym });

  /** Collect-balance sheet: `deliver` = opened from "Complete order" (hand over once paid), `force` = kitchen not finished. */
  const [settle, setSettle] = useState<{ order: Pending[number]; deliver: boolean; force: boolean } | null>(null);
  const [settleParked, setSettleParked] = useState<Parked[number] | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"parked" | "orders">("parked");
  // The sheet follows the live order: when the cutter confirms a weight while it is open, the amount to collect updates.
  const settleOrder = settle ? (ordersList.find((o) => o.id === settle.order.id) ?? settle.order) : null;

  // ----- actions -----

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

  /**
   * Practice mode (Simple screen only): the sheets and the done screen run exactly as for a real sale, but nothing
   * reaches the server — no bill, no stock, no money. The change is worked out from what was "given".
   */
  const practice = uiMode === "simple" && prefs.practice;
  const practiceSubmit: typeof handleSubmit = async (status, payments, _contact, mode = "sale", deliverNow = false) => {
    if (!lines.length) return false;
    if (status === "draft") { toast(translate(prefs.lang, "Practice — nothing is saved"), "info"); clear(); return true; }
    const paid = payments.reduce((a, p) => a.plus(D(p.amount)), new Decimal(0));
    const given = payments.reduce((a, p) => a.plus(D(p.tendered || p.amount)), new Decimal(0));
    const order = mode === "advance_order" && !deliverNow;
    setDone({ id: 0, docNo: null, change: Decimal.max(given.minus(paid), 0).toFixed(2), total: total.toFixed(2), tokenNo: order ? "P" : null, isOrder: order, delivered: deliverNow, practice: true });
    clear();
    return true;
  };
  const submit = practice ? practiceSubmit : handleSubmit;
  const realOnly = <A extends unknown[]>(fn: (...a: A) => void) => (practice ? () => toast(translate(prefs.lang, "Practice mode — real orders are not touched. Turn it off under MORE."), "info") : fn);

  const resume = async (id: number) => {
    if (lines.length && draftId !== id && !(await ask({ title: "Replace the cart?", message: "The cart has items. Replace it with the parked bill?\n\nPark the current cart first if you want to keep it.", confirmLabel: "Replace cart" }))) return;
    const d = await loadDraftAction(id);
    if (!d) return toast("That parked bill is no longer there", "error");
    applyDraft(d);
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

  /** `reason` given = the Simple ORDERS sheet already asked and chose a reason; otherwise the classic confirm runs. */
  const handleCancelOrder = async (o: Pending[number], reason?: string) => {
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    const billed = isBilled(o.type, o.status);
    if (!reason && !(await ask({
      title: billed ? "Cancel the bill" : "Cancel the order",
      message: billed
        ? `Cancel the bill for ${label}? Stock goes back, its payments are voided (give the money back) and kitchen tickets are removed.`
        : `Cancel ${label}? This will void kitchen tickets and remove this order.`,
      confirmLabel: billed ? "Cancel bill" : "Cancel order",
    }))) return;
    setBusy(true);
    const r = await cancelOrder({ id: o.id, reason: reason ?? "Cancelled by cashier in POS" });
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
      } else if (e.key === "Escape" && uiMode !== "simple") {
        // Simple mode has its own "Start again" button; a stray Esc from a scanner keyboard must not ask anything.
        e.preventDefault();
        if (lines.length && (await ask({ title: "Clear the cart?", message: "Everything in the cart is removed. Park it first if you want it back.", confirmLabel: "Clear cart" }))) clear();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lines.length, payOpen, custOpen, settleOrder, settleParked, drawerOpen, done, creditFlow, variantSheet, busy, clear, ask, uiMode]);

  const mainCatalog = (
    <PosCatalog
      mobilePane={mobilePane}
      searchRef={searchRef}
      q={q}
      setQ={setQ}
      onSearchEnter={onSearchEnter}
      items={items}
      draftId={draftId}
      catalog={catalog}
      cat={cat}
      setCat={setCat}
      variantsOf={variantsOf}
      groupVariants={groupVariants}
      setGroupVariants={setGroupVariants}
      add={add}
      priceOf={priceOf}
      sym={sym}
      onMoreVariants={setVariantSheet}
    />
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
      <CartLines
        lines={lines}
        pendingCount={ordersList.length}
        sym={sym}
        can={can}
        priceEdit={priceEdit}
        setPriceEdit={setPriceEdit}
        commitPrice={commitPrice}
        setLine={setLine}
        onRemove={(key) => setLines((ls) => ls.filter((x) => x.key !== key))}
        variantChoices={variantChoices}
        switchVariant={switchVariant}
        listPriceOf={listPriceOf}
      />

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
      <CartFooter
        lineCount={lines.length}
        sub={sub}
        tax={tax}
        disc={disc}
        total={total}
        sym={sym}
        can={can}
        discountType={discountType}
        setDiscountType={setDiscountType}
        discountValue={discountValue}
        setDiscountValue={setDiscountValue}
        isFuture={isFuture}
        laterLabel={laterLabel}
        isKitchenCart={isKitchenCart}
        busy={busy}
        parkedCount={parkedList.length}
        customer={customer}
        onPark={() => void handleParkClick()}
        onSend={() => void handleSubmit("final", [], undefined, "advance_order")}
        onCredit={() => void handleDirectCredit()}
        onPay={() => setPayOpen(true)}
      />
    </aside>
  );

  // Simple mode swaps the pay and done sheets for the big-type versions; the posting code behind them is the same.
  const Pay = uiMode === "simple" ? SimplePaySheet : PaySheet;
  const DoneView = uiMode === "simple" ? SimpleDone : DoneSheet;

  return (
    <I18nProvider lang={prefs.lang}>
    <div className="-m-2 flex h-[calc(100%+1rem)] min-h-0 flex-col sm:-m-4 sm:h-[calc(100%+2rem)]" style={uiMode === "simple" && prefs.textSize !== "normal" ? { zoom: TEXT_ZOOM[prefs.textSize] } : undefined}>
      {billChoice.dialog}
      <KitchenPrintAlert channel={liveTopic} locationId={locationId} />
      {uiMode === "simple" ? (
        <SimplePos
          sym={sym}
          locationName={locationName}
          register={register}
          locationId={locationId}
          canRegister={{ open: can.openRegister === true, close: can.closeRegister === true }}
          prefs={prefs}
          catalog={catalog}
          items={items}
          cat={cat}
          setCat={setCat}
          q={q}
          setQ={setQ}
          searchRef={searchRef}
          onSearchEnter={onSearchEnter}
          variantsOf={variantsOf}
          priceOf={priceOf}
          add={add}
          onPickVariant={setVariantSheet}
          lines={lines}
          setLines={setLines}
          setLine={setLine}
          customer={customer}
          total={total}
          isKitchenCart={isKitchenCart}
          isFuture={isFuture}
          laterLabel={laterLabel}
          busy={busy}
          canPark={can.park}
          ordersList={ordersList}
          parkedList={parkedList}
          onCustomer={() => setCustOpen(true)}
          onPay={() => setPayOpen(true)}
          onSend={() => void submit("final", [], undefined, "advance_order")}
          onPark={() => { if (practice) void practiceSubmit("draft", []); else void (async () => { if (!can.park) return toast(translate(prefs.lang, "You cannot keep bills for later"), "error"); if (await handleSubmit("draft", [])) await refreshParked(); })(); }}
          practice={practice}
          onStartAgain={async () => { if (await ask({ title: translate(prefs.lang, "Start again?"), message: translate(prefs.lang, "Everything in the cart is removed."), confirmLabel: translate(prefs.lang, "Start again") })) clear(); }}
          onCollectOrder={realOnly((o) => (isBilled(o.type, o.status) ? void handleDeliverOrder(o) : handlePayOrder(o)))}
          onDeliverOrder={realOnly((o) => void handleDeliverOrder(o))}
          onCancelOrder={realOnly((o, reason) => void handleCancelOrder(o, reason))}
          onResumeParked={realOnly((id) => void resume(id))}
        />
      ) : (
        <>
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
        <button type="button" onClick={() => { setDeviceUiMode("simple"); router.refresh(); }} className="rounded-md border border-line px-2 py-0.5 text-[11px] font-medium text-ink-soft hover:bg-zebra hover:text-ink" title="Big tiles, one button per step — for touch / new staff (docs/22)">
          Simple screen
        </button>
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
        </>
      )}
      {payOpen && (
        <Pay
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
          onConfirm={(pays, meta) => void submit("final", pays, undefined, isKitchenCart ? "advance_order" : "sale", false, isKitchenCart ? 0 : meta.wallet)}
          onConfirmComplete={
            isKitchenCart && !isFuture
              ? (pays) => void submit("final", pays, undefined, "sale", true)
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
          simple={uiMode === "simple"}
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
        <Pay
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
                await submit("final", flow.pays, chosen.id, flow.mode ?? "sale", flow.complete ?? false);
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
        <Sheet title={uiMode === "simple" ? variantSheet.name : `${variantSheet.name} — pick a variant`} onClose={() => setVariantSheet(null)} width={uiMode === "simple" ? "w-[560px]" : "w-[460px]"}>
          <div className={`grid grid-cols-2 gap-2 ${uiMode === "simple" ? "[&>button]:min-h-[88px] [&>button]:rounded-2xl [&>button]:border-2 [&>button]:p-4 [&_span:first-child]:!text-[19px] [&_span:last-child]:!text-[16px]" : ""}`}>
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
        <DoneView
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
    </I18nProvider>
  );
}

