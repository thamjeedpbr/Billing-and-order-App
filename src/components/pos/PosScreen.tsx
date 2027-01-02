"use client";
import { isOldVersion, OLD_VERSION } from "@/lib/old-version";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PointsTag } from "@/components/loyalty/PointsTag";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Decimal from "decimal.js";
import { saveSale, loadDraftAction, deleteDraftAction, posItemsAction, getParkedSalesAction } from "@/lib/services/sales";
import { createSalesOrder, invoiceFromOrder, getPendingOrdersAction, cancelOrder, deliverOrder } from "@/lib/services/sales-orders";
import { loadOrderForEdit, updateSalesOrder } from "@/lib/services/order-edit";
import { useBillChoice } from "@/components/sales-orders/BillChoice";
import { Kbd, Select } from "@/components/ui";
import { Icon } from "@/components/shell/icons";
import { ScreensMenu } from "./ScreensMenu";
import { findSerialForSale, unitsForSaleAction } from "@/lib/services/serial-actions";
import { UnitPicker } from "@/components/inventory/UnitPicker";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { CollectPaymentModal as PaySheet } from "@/components/payments/CollectPaymentModal";
import { useConfirm } from "@/components/ui/useConfirm";
import { counterState, isBilled, isKitchenDone } from "@/lib/orders";
import { markOrderReady } from "@/lib/services/order-actions";
import { DEFAULT_POS_ORDERS, orderSlips, type OrderCan, type PosOrders } from "@/lib/pos-orders";
import type { ChangedOrder } from "@/lib/print-sale";
import { PosSales } from "./PosSales";
import { priceOptions } from "./price-options";
import { ORDER_LOOK } from "./order-look";
import { SimpleWeighSheet } from "./simple/SimpleWeighSheet";
import { SimpleCloseRegister, SimpleOpenRegister, SimpleRegisterReport } from "./simple/SimpleRegisterSheet";
import type { LiveChannel } from "@/lib/live";
import { KitchenPrintAlert } from "@/components/print/KitchenPrintAlert";
import { Sheet } from "./Sheet";
import { CustomerSheet } from "./CustomerSheet";
import { ZatcaFixModal } from "@/components/zatca/ZatcaFixModal";
import { isZatcaPreflight } from "@/lib/zatca/preflight-text";
import { SettleOrderSheet } from "./SettleOrderSheet";
import { DoneSheet } from "./DoneSheet";
import { BillsAndOrdersSheet } from "./BillsAndOrdersSheet";
import { emptyGrid } from "./catalogue-lookup";
import { useCart } from "./useCart";
import { CameraScan } from "@/components/shared/CameraScan";
import { QuickProductModal } from "@/components/products/QuickProductModal";
import { addScannedProductAction } from "@/lib/services/barcode-lookup";
import { useOrdersLive } from "./useOrdersLive";
import { PosCatalog } from "./PosCatalog";
import { CartLines } from "./CartLines";
import { CartFooter } from "./CartFooter";
import { SimplePos } from "./simple/SimplePos";
import { SimplePaySheet } from "./simple/SimplePaySheet";
import { SimpleDone } from "./simple/SimpleDone";
import { setDeviceUiMode, type PosUiMode } from "./ui-mode";
import { resolvePrefs, setDevicePref, TEXT_ZOOM, type DevicePrefs } from "./device-prefs";
import { I18nProvider, LANGS, registerDict, translate } from "@/lib/i18n";
import { playTick, setSoundPrefs } from "@/lib/pos-sounds";
import { CounterPrinterProvider, ReceiptPrintProvider, printReceipt, useCanAutoPrint } from "./receipt-print";
import { CounterPrinterModal, NotPrintedAlert, useCounterPrinterLabel, type CounterPrinterProps } from "./CounterPrinter";
import { D, saleHandOver, handOver, addDays, ymd } from "./types";
import type { BillDiscount, Catalog, Item, Parked, Pending, Stations, Customer, Pay, Done } from "./types";
import { PhoneText } from "@/components/phone/PhoneText";
import { itemName } from "@/lib/format";

export function PosScreen({
  catalog: pageCatalog,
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
  initialSerial = null,
  requireSerial = false,
  register,
  requireRegister,
  uiMode = "classic",
  uiLocked = false,
  screens = [],
  agents = [],
  prefs = resolvePrefs(() => undefined, null, null, uiMode === "simple"),
  dict = null,
  counterPrinter,
  posOrders = DEFAULT_POS_ORDERS,
}: {
  /** Settings › POS settings (docs/43): the ORDER button, what prints, the Weigh button. */
  posOrders?: PosOrders;
  /** "Printer for this counter": the network printers to pick from and the one chosen on this device. */
  counterPrinter: CounterPrinterProps;
  /** Language, text size, sounds, spoken total for this device (docs/22 §4.5). */
  prefs?: DevicePrefs;
  /** The words of prefs.lang (i18n/dicts.ts): only the language shown is sent to the browser */
  dict?: Record<string, string> | null;
  /** Classic (dense) or Simple (touch, docs/22) sell screen — Settings → Business, per-device override under More. */
  uiMode?: PosUiMode;
  /** The user's POS screen is set for them (Settings › Users): no switching between Simple and Classic here. */
  uiLocked?: boolean;
  /** Other screens this user may open (lib/auth/landing.ts allowedScreens); they come back with "Back to POS". */
  screens?: Array<{ href: string; label: string; icon: string; group: string }>;
  /** Sales agents who can earn the commission on a bill (modules/commissions.md); empty = the cashier earns. */
  agents?: Array<{ id: number; name: string }>;
  /** `openedBy`: first name of the cashier who opened it — the top band says "Register open, Cathy". */
  register: { id: number; openedAt: string; opening: string; cash: string; sales: number; openedBy?: string | null; /** opened on an earlier shop day and never closed */ stale?: boolean } | null;
  requireRegister: boolean;
  /** Live-update channel for this location (lib/live.ts). */
  liveTopic: LiveChannel;
  initialCustomer: Customer | null;
  initialDraftId?: number | null;
  /** `?imei=` (used phone page › Sell on POS): this unit goes into the cart on open. */
  initialSerial?: string | null;
  /** Settings › Business: a serial-tracked item can't be billed without its IMEI (the picker has no "without serial"). */
  requireSerial?: boolean;
  catalog: Catalog;
  parked: Parked;
  pendingOrders?: Pending;
  stations?: Stations;
  locationId: number;
  locationName: string;
  sym: string;
  can: { discount: boolean; editPrice: boolean; /** sale.choose_batch */ chooseBatch?: boolean; credit: boolean; park: boolean; changePriceGroup: boolean; openRegister?: boolean; closeRegister?: boolean; receiveMoney?: boolean; payMoney?: boolean; paySupplier?: boolean; payStaff?: boolean; refund?: boolean; addExpense?: boolean; addExpenseHead?: boolean; addCustomer?: boolean; purchase?: boolean; purchasePay?: boolean; addSupplier?: boolean; addProduct?: boolean; /** purchase.attach_bill */ attachBill?: boolean; makeStock?: boolean; /** kitchen.confirm_from_counter */ confirmWeight?: boolean;
    /** sales_order.create — Send / Book order */ sendOrder?: boolean; /** sales_order.update — change an open order */ editOrder?: boolean; /** sales_order.confirm — Hand over */ deliver?: boolean;
    /** cancel an unbilled order (sales_order.cancel / kitchen.cancel_sent) and a billed one (sale.cancel) */ cancelOrder?: boolean; cancelSale?: boolean; /** sale.print / pos.reprint */ print?: boolean;
    /** Ready on an order with / without kitchen items; billing before the kitchen is done; the SALES list */ readyKitchen?: boolean; readyPlain?: boolean; billEarly?: boolean; sales?: boolean };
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
  /**
   * Practice mode (Simple screen only): the sheets and the done screen run exactly as for a real sale, but nothing
   * reaches the server — no bill, no stock, no money. The change is worked out from what was "given".
   */
  const practice = uiMode === "simple" && prefs.practice;
  registerDict(prefs.lang, dict); // before anything below translates (same words on the server and in the browser)
  const tr = (text: string) => translate(prefs.lang, text);
  /** "Which unit?" for a serial-tracked item added without its IMEI (docs/25 M0 polish). */
  const [unitPick, setUnitPick] = useState<{ item: Item; qty: number } | null>(null);
  const onPickUnit = useCallback((item: Item, qty: number) => setUnitPick({ item, qty }), []);
  const onRestoreCart = useCallback((n: number) => toast(translate(prefs.lang, n === 1 ? "Your cart is back: 1 item" : "Your cart is back: {n} items", { n }), "info"), [prefs.lang]);
  // a big catalogue (posCatalog `more`): search / scan / a category finds the rest on the server
  const fetchItems = useCallback((by: { q?: string; categoryId?: number; ids?: number[] }) => posItemsAction(locationId, by), [locationId]);
  // Scan to add (modules/products.md): a barcode no item has is made a product in the background and goes in the cart;
  // its line offers "+ Add details" (price, tax…). The lists don't know it → the New product window opens instead.
  const [newCode, setNewCode] = useState<string | null>(null);
  /** variationId → the product a scan made here (and its barcode), for "+ Add details" on its cart line */
  const [scannedNew, setScannedNew] = useState<Map<number, { productId: number; code: string }>>(() => new Map());
  const [detailsFor, setDetailsFor] = useState<{ variationId: number; productId: number; code: string; price: number } | null>(null);
  const itemByCode = useCallback(async (code: string) => (await posItemsAction(locationId, { q: code }).catch(() => [] as Item[])).find((i) => i.barcode === code) ?? null, [locationId]);
  const canScanAdd = can.addProduct === true && !practice;
  const addUnknown = useCallback(async (code: string): Promise<Item | null> => {
    const r = await addScannedProductAction({ code });
    if (!r.ok) { toast(r.error.message, "error"); return null; }
    const d = r.data;
    if (d.status === "manual") { setNewCode(code); return null; }
    const it = await itemByCode(code);
    if (!it) { toast(translate(prefs.lang, "Couldn't add {code} — scan it again", { code }), "error"); return null; }
    if (d.status === "added") {
      setScannedNew((m) => new Map(m).set(it.variationId, { productId: d.productId, code }));
      toast(translate(prefs.lang, "Added {name} as a new product — tap + Add details to set its price", { name: it.name }));
    }
    return it;
  }, [itemByCode, prefs.lang]);
  const {
    lines, setLines, customer, setCustomer, priceGroupId, setPriceGroupId, draftId, draftOrigin,
    discountType, setDiscountType, discountValue, setDiscountValue, priceEdit, setPriceEdit,
    cat, setCat, q, setQ, looking, groupVariants, setGroupVariants,
    orderType, setOrderType, promisedMins, setPromisedMins, later, setLater, stationId, setStationId,
    mobilePane, setMobilePane,
    isFuture, isKitchenCart, laterAt, now, laterLabel,
    catalog, variantsOf, items, priceOf, add, upsertItem, takeOne, addSerial, setLine, variantChoices, switchVariant, listPriceOf, commitPrice, onSearchEnter, lastAddedId,
    sub, tax, disc, total,
    clear, applyDraft, cartKey, editing, applyOrder,
  } = useCart({ catalog: pageCatalog, fetchItems, stations, initialCustomer, defaultPriceGroupId, roundToWhole, defaultBillDiscount, discountNeedsItems: uiMode === "simple", onAdd, onClear: onClearCart,
    // the cart is kept on this device (per location) so a reload or another screen does not lose it; a practice cart is not
    storageKey: practice ? null : `pos.cart.${locationId}`, skipRestore: !!initialDraftId, onRestore: onRestoreCart,
    lookupSerial: (code) => findSerialForSale(code, locationId), onSerialRefused: (m) => toast(m, "error"), onPickUnit,
    addUnknown: canScanAdd ? addUnknown : undefined });
  const openDetails = (l: { variationId: number; unitPrice: number }) => { const n = scannedNew.get(l.variationId); if (n) setDetailsFor({ variationId: l.variationId, ...n, price: l.unitPrice }); };
  /** "Add details" saved: the item's new name, tax and price reach the list and its cart lines (a typed-over rate stays if no price was set). */
  const refreshScanned = async (code: string) => {
    const it = await itemByCode(code);
    if (!it) return;
    upsertItem(it);
    const price = priceOf(it);
    setLines((ls) => ls.map((l) => (l.variationId !== it.variationId || l.serial ? l : { ...l, name: itemName(it.name, it.variation), sku: it.sku, unit: it.unit ?? l.unit, taxCategoryId: it.taxCategoryId, taxRate: it.taxRate, unitPrice: price > 0 ? price : l.unitPrice })));
  };
  // Sell on POS from a used phone's page: its IMEI goes into the cart once, on open
  const serialDone = useRef(false);
  useEffect(() => {
    if (!initialSerial || serialDone.current) return;
    serialDone.current = true;
    void findSerialForSale(initialSerial, locationId).then((r) => {
      if (!r) { toast(`IMEI ${initialSerial} not found`, "error"); return; }
      if (!r.ok) { toast(r.message, "error"); return; }
      const it = catalog.items.find((i) => i.variationId === r.variationId);
      if (!it) { toast("This phone is not sold at this counter", "error"); return; }
      addSerial(it, r.serial, r.warrantyUntil, { price: r.price, label: r.label });
    }).catch(() => toast("Could not add the phone — scan its IMEI", "error"));
  }, [initialSerial, locationId, catalog.items, addSerial]);
  const { parkedList, ordersList, refreshParked, refreshOrders, refreshAll, setOrdersOverride } = useOrdersLive({ locationId, parked, pendingOrders, liveTopic, sym });
  const searchOrders = useCallback((q: string) => getPendingOrdersAction(locationId, q), [locationId]);
  const searchParked = useCallback((q: string) => getParkedSalesAction(locationId, q), [locationId]);
  // every kept bill at the location, not only the newest ones loaded (sales.ts parkedSales)
  const parkedTotal = Math.max(parkedList[0]?.total ?? 0, parkedList.length);

  /** Collect-balance sheet: `deliver` = opened from "Complete order" (hand over once paid), `force` = kitchen not finished. */
  const [settle, setSettle] = useState<{ order: Pending[number]; deliver: boolean; force: boolean } | null>(null);
  const [settleParked, setSettleParked] = useState<Parked[number] | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // sales agent for the bills rung up here; stays picked until changed (one agent usually works a counter)
  const [agentId, setAgentId] = useState<number | null>(null);
  const [drawerTab, setDrawerTab] = useState<"parked" | "orders">("parked");
  // The sheet follows the live order: when the kitchen confirms a weight while it is open, the amount to collect updates.
  const settleOrder = settle ? (ordersList.find((o) => o.id === settle.order.id) ?? settle.order) : null;

  // ----- actions -----

  /** What went wrong with the last attempt to pay, shown inside the pay sheet itself (a toast alone is easy to miss). */
  const [payError, setPayError] = useState<string | null>(null);
  // Saudi: a bill ZATCA would reject is stopped before saving — say what is missing and offer the fix (docs/36 C2)
  const [zatcaFix, setZatcaFix] = useState<string | null>(null);
  const fail = (message: string) => { if (isZatcaPreflight(message)) { setZatcaFix(message); return; } setPayError(message); toast(message, "error"); };
  const OFFLINE = "Could not reach the server. Check the connection and try again.";
  /**
   * One server step with the buttons off. Whatever happens — an error answer, a dropped connection — the buttons
   * come back on, so the counter never has to be reloaded to carry on.
   */
  const guard = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setPayError(null);
    try { await fn(); }
    catch (e) { console.error(e); fail(tr(isOldVersion(e) ? OLD_VERSION : OFFLINE)); }
    finally { setBusy(false); }
  };
  /** "Bills need an open register" is on and this cashier has none: said before the pay sheet, not after it. */
  const registerClosed = requireRegister && !register && !practice;
  /**
   * The cash register's panels, on both screens. Opening comes up by itself when the shop needs it before billing; one
   * left open since an earlier day, or signing out with it open, asks to close it, so its report covers one shift.
   */
  const mayRegister = register ? can.closeRegister === true : can.openRegister === true;
  const [registerSheet, setRegisterSheet] = useState(registerClosed && can.openRegister === true);
  const [registerAsk, setRegisterAsk] = useState<"stale" | "signout" | null>(requireRegister && register?.stale && can.closeRegister ? "stale" : null);
  const [closedReport, setClosedReport] = useState<number | null>(null);
  const openRegisterPanel = () => (mayRegister ? setRegisterSheet(true) : toast(tr(register ? "You cannot close the cash register" : "Ask the manager to open the cash register"), "error"));
  const onSignOut = () => { if (!requireRegister || !register || !can.closeRegister) return true; setRegisterAsk("signout"); return false; };
  const openPay = () => {
    if (editing) return void saveEdit();
    if (registerClosed) return toast(tr("Open the cash register first"), "error");
    setPayError(null);
    setPayOpen(true);
  };
  /** The receipt prints by itself after a bill, unless this device has that switched off or cannot do it (Android app). */
  const canAutoPrint = useCanAutoPrint(counterPrinter.chosen);
  const [printerOpen, setPrinterOpen] = useState(false);
  const printerLabel = useCounterPrinterLabel(counterPrinter.chosen);
  const printsReceipt = canAutoPrint && prefs.print;
  const slips = orderSlips(posOrders);
  /** The order bill and the kitchen slip of an order just taken, as Settings › POS settings says. */
  const printOrder = (id: number, hasKitchen: boolean, changed: ChangedOrder = null) => {
    if (!printsReceipt || (!slips.bill && !(slips.kot && changed !== "bill" && (hasKitchen || posOrders.kotItems === "all")))) return;
    printReceipt(id, tr("The receipt window did not open. Tap Print on the next screen."), { preview: prefs.preview, printer: counterPrinter.chosen, newOrder: true, changed, onClose: () => searchRef.current?.focus() });
  };
  const printBill = (id: number) => printReceipt(id, tr("The receipt window did not open. Tap Print on the next screen."), { preview: prefs.preview, printer: counterPrinter.chosen, onClose: () => searchRef.current?.focus() });
  /** After the money is taken: always, ask, or never (Settings › POS settings). */
  const autoPrint = (id: number) => {
    if (!printsReceipt || practice || can.print === false || posOrders.afterPay === "never") return;
    if (posOrders.afterPay === "always") return printBill(id);
    void ask({ title: tr("Print the bill?"), message: tr("The customer can have a printed bill."), confirmLabel: tr("Print"), danger: false }).then((yes) => { if (yes) printBill(id); });
  };

  const submitCart = async (
    status: "draft" | "final",
    payments: Pay[],
    overrideContactId?: number | null,
    mode: "sale" | "advance_order" = "sale",
    /** Pay & complete: bill as a direct sale and mark it delivered now (no kitchen ticket). */
    deliverNow = false,
    /** Paid from the customer's wallet (their advances) — direct sales only. */
    walletAmount = 0,
    /** Paid with the customer's loyalty points — direct sales only, as the wallet. */
    points = 0,
    /** DONE, NO PRINT on the pay sheet: the bill is made and nothing comes out. */
    noPrint = false
  ) => {
    if (!lines.length) return false;
    const hasKitchenItems = lines.some((l) => l.requiresProcessing);
    setBusy(true);
    setPayError(null);

    const activeContactId = overrideContactId !== undefined ? overrideContactId : (customer?.id ?? null);

    if (mode === "advance_order" && status === "final" && !deliverNow) {
      // Kitchen order with advance payments or direct send
      const r = await createSalesOrder({
        clientKey: cartKey.current,
        status: "confirmed",
        fromPos: true,
        locationId,
        contactId: activeContactId,
        priceGroupId,
        commissionAgentId: agentId,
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
        fail(msg);
        return;
      }
      toast(r.data.held ? `Order waits to be accepted · Token #${r.data.tokenNo ?? r.data.id}` : isFuture ? `Order booked for ${laterLabel} · Token #${r.data.tokenNo ?? r.data.id}` : hasKitchenItems ? `Order sent to kitchen · Token #${r.data.tokenNo ?? r.data.id}` : `Order taken · Token #${r.data.tokenNo ?? r.data.id}`);
      setDone({ id: r.data.id, docNo: r.data.docNo, change: r.data.change ?? "0.00", total: total.toFixed(2), tokenNo: r.data.tokenNo, isOrder: true, quick: posOrders.button !== "off" });
      if (!r.data.held) printOrder(r.data.id, hasKitchenItems);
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
      points: status === "final" ? points : 0,
      subType: "pos", commissionAgentId: agentId,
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
        layerId: l.serial ? null : l.layerId ?? null,
        serials: l.serial ? [l.serial] : undefined,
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
      fail(r.error.message);
      return;
    }
    if (status === "draft") {
      toast("Kept for later");
      clear();
      router.refresh();
      return true;
    }
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: r.data.change,
      total: r.data.grandTotal, due: "due" in r.data ? String(r.data.due) : undefined,
      tokenNo: r.data.tokenNo ?? null,
      isOrder: false,
      delivered: deliverNow,
      noPrint,
      ...saleHandOver(r.data, !hasKitchenItems),
    });
    if (deliverNow) toast("Order completed and delivered");
    for (const w of "warnings" in r.data ? r.data.warnings : []) toast(w, "info");
    if (!noPrint) autoPrint(r.data.id);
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
  const handleSubmit = async (...args: Parameters<typeof submitCart>): Promise<boolean> => {
    if (editing) return saveEdit(); // the cart is an order being changed: it is never billed or sent as another one
    if (inFlight.current) return false;
    if (args[3] === "advance_order" && can.sendOrder === false) { toast(tr("You cannot send orders"), "error"); return false; }
    if (registerClosed && args[0] === "final") { openRegisterPanel(); return false; }
    inFlight.current = true;
    try {
      return (await submitCart(...args)) === true; // a posted cart is cleared, which gives the next one a new key (useCart)
    } catch (e) {
      console.error(e);
      fail(`${tr(OFFLINE)} ${tr("The cart is still here.")}`);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  /** ORDERS › Edit: the order comes back into the cart, to be saved on the same token. True = it is there. */
  const editOrder = async (o: Pending[number]): Promise<boolean> => {
    if (can.editOrder === false) { toast(tr("You cannot change orders"), "error"); return false; }
    if (lines.length && editing?.id !== o.id && !(await ask({ title: tr("Replace the cart?"), message: tr("The cart has items. They are removed to change this order."), confirmLabel: tr("Replace cart") }))) return false;
    let there = false;
    await guard(async () => {
      const r = await loadOrderForEdit({ id: o.id });
      if (!r.ok) { fail(r.error.message); return refreshOrders(); }
      applyOrder(r.data);
      setDone(null);
      setDrawerOpen(false);
      there = true;
    });
    return there;
  };
  const saveEdit = async (): Promise<boolean> => {
    if (!editing || inFlight.current) return false;
    if (!lines.length) { toast(tr("Every item was taken off. Cancel the order from ORDERS instead."), "error"); return false; }
    if (lines.some((l) => l.serial || l.layerId)) { toast(tr("An item sold by its IMEI or from a chosen batch can't go on an order. Bill it on its own."), "error"); return false; }
    if (registerClosed) { openRegisterPanel(); return false; }
    inFlight.current = true;
    let saved = false;
    await guard(async () => {
      const r = await updateSalesOrder({
        id: editing.id, seen: editing.seen, contactId: customer?.id ?? null, priceGroupId, orderType,
        // not touched = the time it was promised for stays; a booked order brought back to "Now" is for today
        promisedAt: laterAt ? laterAt.toISOString() : editing.booked ? new Date(Date.now() + (promisedMins ?? 0) * 60_000).toISOString() : null,
        discountType: Number(discountValue) > 0 ? discountType || null : null, discountValue: discountType ? Number(discountValue || 0) : 0,
        lines: lines.map((l) => ({
          lineId: l.lineId ?? null, variationId: l.variationId, quantity: l.quantity, unitPrice: l.unitPrice, discountType: l.discountType || null, discountValue: l.discountValue,
          taxCategoryId: l.taxCategoryId, isKitchenItem: l.requiresProcessing, kitchenNote: l.note || null,
        })),
      });
      if (!r.ok) return fail("fieldErrors" in r.error && r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") : r.error.message);
      const d = r.data, n = editing.token;
      toast(d.changed ? translate(prefs.lang, "Token #{n} changed", { n }) : translate(prefs.lang, "Token #{n}: nothing was changed", { n }), d.changed ? "success" : "info");
      if (Number(d.giveBack) > 0) toast(translate(prefs.lang, "More was paid than the new total: {amount} goes back when the order is completed", { amount: fmt(d.giveBack, sym) }), "info");
      if (d.changed) printOrder(d.id, d.hasKitchen, d.kitchenChanged ? "all" : "bill");
      saved = true;
      clear();
      await refreshOrders();
      router.refresh();
    });
    inFlight.current = false;
    return saved;
  };

  const practiceSubmit: typeof handleSubmit = async (status, payments, _contact, mode = "sale", deliverNow = false) => {
    if (!lines.length) return false;
    if (status === "draft") { toast(translate(prefs.lang, "Practice — nothing is saved"), "info"); clear(); return true; }
    const paid = payments.reduce((a, p) => a.plus(D(p.amount)), new Decimal(0));
    const given = payments.reduce((a, p) => a.plus(D(p.tendered || p.amount)), new Decimal(0));
    const order = mode === "advance_order" && !deliverNow;
    setDone({ id: 0, docNo: null, change: Decimal.max(given.minus(paid), 0).toFixed(2), total: total.toFixed(2), tokenNo: order ? "P" : null, isOrder: order, quick: posOrders.button !== "off", delivered: deliverNow, practice: true });
    clear();
    return true;
  };
  const submit = practice ? practiceSubmit : handleSubmit;
  /** Practice mode: says so, and true = stop here */
  const notReal = () => { if (practice) toast(translate(prefs.lang, "Practice mode — real orders are not touched. Turn it off under MORE."), "info"); return practice; };

  const resume = async (id: number) => {
    if (lines.length && draftId !== id && !(await ask({ title: "Replace the cart?", message: "The cart has items. Replace it with the kept bill?\n\nKeep the current cart for later first if you want it back.", confirmLabel: "Replace cart" }))) return;
    await guard(async () => {
      const d = await loadDraftAction(id);
      if (!d) return toast("That kept bill is no longer there", "error");
      applyDraft(d);
      setDone(null);
      setDrawerOpen(false);
      toast(`Bill #${id} is back in the cart`);
    });
  };

  useEffect(() => {
    if (initialDraftId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void resume(initialDraftId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDraftId]);

  const handleParkClick = async () => {
    if (editing) return toast("Save the order or leave it as it was first", "info");
    if (lines.length > 0) {
      if (!can.park) {
        toast("You do not have permission to keep bills for later", "error");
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
    if (editing) return;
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

  /** Take a bill kept for later away for good. Another till may have billed or removed it meanwhile: said as it is. */
  const removeParked = (id: number) => guard(async () => {
    const { ok } = await deleteDraftAction(id);
    if (ok && draftId === id) clear(); // the cart was that bill — it no longer exists
    toast(ok ? tr("Kept bill removed") : tr("This bill is no longer kept for later"), ok ? "success" : "info");
    await refreshParked();
    router.refresh();
  });
  const handleRemoveParked = async (id: number) => {
    const p = parkedList.find((x) => x.id === id);
    if (await ask({ title: "Remove this kept bill?", message: `${p ? `${p.customer ?? "Walk-in customer"}, ${fmt(p.grandTotal, sym)}` : `Kept bill #${id}`}. It can't be brought back.`, confirmLabel: "Remove" })) await removeParked(id);
  };

  const handlePayParked = (p: Parked[number]) => {
    if (registerClosed) return toast(tr("Open the cash register first"), "error");
    setPayError(null);
    setDrawerOpen(false);
    setSettleParked(p);
  };

  const handleQuickCashParked = async (p: Parked[number]) => {
    if (!(await ask({ title: "Settle with cash", message: `Settle bill #${p.id} (${fmt(p.grandTotal, sym)}) with Cash now?`, confirmLabel: "Take cash", danger: false }))) return;
    const cashMethod = catalog.methods.find((m) => m.kind === "cash") ?? catalog.methods[0];
    if (!cashMethod) return toast("No cash payment method configured", "error");
    await guard(async () => {
    const d = await loadDraftAction(p.id);
    if (!d) return toast("That kept bill is no longer there", "error");
    const r = await saveSale({
      id: d.id,
      status: "final",
      subType: "pos", commissionAgentId: agentId,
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
    if (!r.ok) return fail(r.error.message);
    toast(`Bill #${r.data.docNo ?? r.data.id} finalized with Cash!`);
    setDrawerOpen(false);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal, due: "due" in r.data ? String(r.data.due) : undefined,
      tokenNo: r.data.tokenNo ?? null,
      ...saleHandOver(r.data, false),
    });
    await refreshParked();
    router.refresh();
    });
  };

  const finalizeCreditParked = (p: Parked[number], c: Customer) => guard(async () => {
    const d = await loadDraftAction(p.id);
    if (!d) return toast("That kept bill is no longer there", "error");
    const r = await saveSale({
      id: d.id,
      status: "final",
      subType: "pos", commissionAgentId: agentId,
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
    if (!r.ok) return fail(r.error.message);
    toast(`Bill #${r.data.docNo ?? r.data.id} marked as Credit to ${c.name}!`);
    setDrawerOpen(false);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal, due: "due" in r.data ? String(r.data.due) : undefined,
      tokenNo: r.data.tokenNo ?? null,
      ...saleHandOver(r.data, false),
    });
    await refreshParked();
    router.refresh();
  });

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
      points: null,
      pointsMin: null,
    };
    await finalizeCreditParked(p, dummyCust);
  };

  const handlePayOrder = (o: Pending[number]) => {
    if (registerClosed) return toast(tr("Open the cash register first"), "error");
    setPayError(null);
    setDrawerOpen(false);
    setSettle({ order: o, deliver: false, force: false });
  };

  const handleQuickCashOrder = async (o: Pending[number]) => {
    const balance = Decimal.max(D(o.grandTotal).minus(D(o.paidTotal)), 0);
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    if (!(await ask({ title: "Settle with cash", message: `Settle ${label} (${fmt(balance.toString(), sym)} due) with Cash now?`, confirmLabel: "Take cash", danger: false }))) return;
    const cashMethod = catalog.methods.find((m) => m.kind === "cash") ?? catalog.methods[0];
    if (!cashMethod && balance.gt(0.005)) return toast("No cash payment method configured", "error");
    await guard(async () => {
    const pick = await billChoice.choose(o.id);
    if (!pick) return;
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
    if (!r.ok) return fail(r.error.message);
    toast(r.data.appended ? `${label} added to ${r.data.docNo} (cash)` : `${label} finalized with Cash!`);
    setDrawerOpen(false);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal, due: "due" in r.data ? String(r.data.due) : undefined,
      tokenNo: o.tokenNo,
      ...handOver(o),
    });
    await refreshAll();
    router.refresh();
    });
  };

  const handleDeliverOrder = async (o: Pending[number]) => {
    if (can.deliver === false) return toast(tr("You cannot hand over orders"), "error");
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    const kitchenDone = isKitchenDone(o.kitchenStatus), wasBilled = isBilled(o.type, o.status);
    const made = counterState(o) === "ready_paid"; // green: one tap takes it off
    const question = kitchenDone
      ? `${label} is not marked ready yet. Complete it anyway?`
      : `Kitchen is still working on ${label}. Deliver it anyway?\n\nIt will be removed from the kitchen screen and billed at the current weight.`;
    if (!made && !(await ask({ title: kitchenDone ? "Not ready yet" : "Kitchen is still working", message: question, confirmLabel: "Complete", danger: !kitchenDone }))) return;
    await guard(async () => {
    const r = await deliverOrder({ orderId: o.id, forceKitchen: !kitchenDone });
    if (!r.ok) return fail(r.error.message);
    toast(`${label} completed`);
    // paid in advance: the bill is made now, so it shows (and prints) like any bill
    if (!wasBilled) { setDrawerOpen(false); autoPrint(r.data.id); setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal, due: "due" in r.data ? String(r.data.due) : undefined,
      tokenNo: o.tokenNo,
      isOrder: false,
      delivered: true,
    }); }
    await refreshAll();
    router.refresh();
    });
  };

  /** READY on an order card: the kitchen's items at the weight ordered (one still to weigh shows Weigh instead). */
  const handleReadyOrder = (o: Pending[number]) => guard(async () => {
    const r = await markOrderReady({ id: o.id });
    if (!r.ok) return fail(r.error.message);
    await refreshOrders();
  });
  const [weighOrder, setWeighOrder] = useState<Pending[number] | null>(null); // Classic: the counter types the weight
  const [salesOpen, setSalesOpen] = useState(false);
  /** the chosen customer's own price group (or their customer group's), if any */
  const specialPg = customer?.priceGroupId ?? customer?.groupPriceGroupId ?? null;
  const orderCan: OrderCan = { weigh: can.confirmWeight === true, readyKitchen: can.readyKitchen === true, readyPlain: can.readyPlain === true, billEarly: can.billEarly === true };
  // an item sold by its IMEI, or from a batch the cashier chose, is billed at once: an order doesn't keep which one
  const exactUnit = lines.some((l) => l.serial || l.layerId);
  const orderMode = posOrders.button === "off" || exactUnit || can.sendOrder === false ? null : posOrders.button;
  const sendOrder = () => void submit("final", [], undefined, "advance_order");

  /** Receipt popup → "Mark delivered" for an order that was just billed. */
  const handleDeliverFromDone = (orderId: number, force: boolean) => guard(async () => {
    if (can.deliver === false) return fail(tr("You cannot hand over orders"));
    const r = await deliverOrder({ orderId, forceKitchen: force });
    if (!r.ok) return fail(r.error.message);
    toast(`${done?.tokenNo ? `Token #${done.tokenNo}` : "Order"} delivered`);
    setDone((cur) => (cur ? { ...cur, delivered: true } : cur));
    await refreshAll();
    router.refresh();
  });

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
      if (registerClosed) return toast(tr("Open the cash register first"), "error");
      setPayError(null);
      setDone(null);
      setSettle({ order: o, deliver: true, force });
      return;
    }

    await guard(async () => {
    const r = await deliverOrder({ orderId, forceKitchen: force });
    if (!r.ok) return fail(r.error.message);
    toast(`${label} completed and delivered!`);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal, due: "due" in r.data ? String(r.data.due) : undefined,
      tokenNo: done?.tokenNo,
      isOrder: false,
      delivered: true,
    });
    await refreshAll();
    router.refresh();
    });
  };

  const finalizeCreditOrder = (o: Pending[number], c: Customer, deliver = false, force = false) => guard(async () => {
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    const pick = await billChoice.choose(o.id, c.id);
    if (!pick) return;
    const r = await invoiceFromOrder({
      orderId: o.id,
      contactId: c.id,
      appendTo: pick.appendTo,
      payments: [],
      markDelivered: deliver,
      forceKitchen: force,
    });
    if (!r.ok) return fail(r.error.message);
    toast(r.data.appended ? `${label} added to ${r.data.docNo} on credit` : `${label} marked as Credit to ${c.name}!`);
    setDrawerOpen(false);
    setDone({
      id: r.data.id,
      docNo: r.data.docNo,
      change: "0.00",
      total: r.data.grandTotal, due: "due" in r.data ? String(r.data.due) : undefined,
      tokenNo: o.tokenNo,
      ...handOver(o),
      delivered: deliver,
    });
    await refreshAll();
    router.refresh();
  });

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
      points: null,
      pointsMin: null,
    };
    await finalizeCreditOrder(o, dummyCust);
  };

  /** `reason` given = the Simple ORDERS sheet already asked and chose a reason; otherwise the classic confirm runs. */
  const handleCancelOrder = async (o: Pending[number], reason?: string) => {
    const label = o.tokenNo ? `Token #${o.tokenNo}` : `Order #${o.id}`;
    const billed = isBilled(o.type, o.status);
    if ((billed ? can.cancelSale : can.cancelOrder) === false) return toast(tr("You cannot cancel this"), "error");
    if (!reason && !(await ask({
      title: billed ? "Cancel the bill" : "Cancel the order",
      message: billed
        ? `Cancel the bill for ${label}? Stock goes back, its payments are voided (give the money back) and kitchen tickets are removed.`
        : `Cancel ${label}? This will void kitchen tickets and remove this order.`,
      confirmLabel: billed ? "Cancel bill" : "Cancel order",
    }))) return;
    await guard(async () => {
    const r = await cancelOrder({ id: o.id, reason: reason ?? "Cancelled by cashier in POS" });
    if (!r.ok) return fail(r.error.message);
    toast(`${label} cancelled`);
    setOrdersOverride((prev) => {
      const base = prev && prev.forOrders === pendingOrders ? prev.current : pendingOrders;
      return { forOrders: pendingOrders, current: base.filter((x) => x.id !== o.id) };
    });
    await refreshOrders();
    router.refresh();
    });
  };

  const handleParkClickRef = useRef(handleParkClick);
  useEffect(() => {
    handleParkClickRef.current = handleParkClick;
  });

  /** "Start again" (button and Esc): empty the cart after asking. */
  const startAgain = async () => {
    if (editing) { if (await ask({ title: "Leave the order as it was?", message: `The changes to token #${editing.token} are not saved.`, confirmLabel: "Leave as it was" })) clear(); return; }
    if (lines.length && (await ask({ title: "Start again?", message: "Everything in the cart is removed. Keep it for later first if you want it back.", confirmLabel: "Start again" }))) clear();
  };
  const startAgainRef = useRef(startAgain);
  const primaryRef = useRef(openPay); // F9: Pay, or Order when that is the only button
  useEffect(() => { startAgainRef.current = startAgain; primaryRef.current = orderMode === "only" && !editing ? sendOrder : openPay; });

  // ----- hotkeys -----
  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      // A guard is itself a <dialog>, so the cart hotkeys stay off while one is open.
      // …and while a quick window (Receive / Make payment, Add expense) is open over the counter: its keys are its own
      if (document.querySelector("dialog[open]") || document.querySelector("[data-hotkey-scope], [data-modal-top]")) return;
      // One sheet at a time: while any sheet is up (or a bill is posting) the cart hotkeys are off.
      const sheetOpen = payOpen || custOpen || settleOrder != null || settleParked != null || drawerOpen || registerSheet || registerAsk != null || closedReport != null || salesOpen || weighOrder != null || done != null || creditFlow != null || variantSheet != null;
      if ((sheetOpen || busy) && ["F9", "F4", "F6", "Escape"].includes(e.key)) { if (e.key !== "Escape") e.preventDefault(); return; }
      if (e.repeat) return;
      if (e.key === "F9") {
        e.preventDefault();
        if (lines.length) primaryRef.current();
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
        void startAgainRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lines.length, payOpen, custOpen, settleOrder, settleParked, drawerOpen, registerSheet, registerAsk, closedReport, salesOpen, weighOrder, done, creditFlow, variantSheet, busy, uiMode]);

  // variation id → qty in the cart, so the tile shows a ring and a qty pill
  const inCart = useMemo(() => {
    const m = new Map<number, { qty: number; unit: string }>();
    for (const l of lines) { const cur = m.get(l.variationId); m.set(l.variationId, { qty: +((cur?.qty ?? 0) + l.quantity).toFixed(3), unit: l.unit }); }
    return m;
  }, [lines]);

  const empty = emptyGrid({ more: catalog.more, looking, q });
  const mainCatalog = (
    <PosCatalog
      mobilePane={mobilePane}
      items={items}
      draftId={draftId}
      catalog={catalog}
      empty={empty}
      cat={cat}
      setCat={setCat}
      variantsOf={variantsOf}
      groupVariants={groupVariants}
      setGroupVariants={setGroupVariants}
      add={add}
      takeOne={takeOne}
      priceOf={priceOf}
      sym={sym}
      onMoreVariants={setVariantSheet}
      inCart={inCart}
    />
  );

  /** Translucent chip on the deep-blue band (register state, kept bills, orders). */
  const chip = "inline-flex h-[34px] shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-white/10 px-3 text-[14px] font-medium text-white hover:bg-white/15 active:translate-y-px";

  const cart = (
    <aside className={`${mobilePane === "cart" ? "flex" : "hidden"} w-full min-w-0 flex-col bg-white md:flex md:w-[420px] md:shrink-0 md:border-l md:border-line`}>
      {editing && <div className="flex items-center justify-between gap-2 bg-brand px-3.5 py-2 text-[14px] font-semibold text-white"><span>Changing token #{editing.token}</span>{Number(editing.paid) > 0 && <span className="font-normal">{fmt(editing.paid, sym)} paid</span>}</div>}
      {/* Customer strip */}
      <div className="flex items-center gap-2 border-b border-line py-2 pl-3.5 pr-2.5">
        <button type="button" onClick={() => setCustOpen(true)} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-0.5 text-left hover:bg-zebra" title="Pick or add a customer (F4)">
          {customer ? (
            <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full border border-line-soft bg-brand-soft text-[12.5px] font-semibold text-brand">{customer.name[0]}</span>
          ) : (
            <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full border border-line-soft bg-zebra text-ink-soft"><Icon name="user" className="h-[18px] w-[18px]" /></span>
          )}
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[14px] font-semibold">{customer?.name ?? "Walk-in customer"}</b>
            <span className="block truncate text-[13px] text-ink-soft">{customer ? <><PhoneText value={customer.mobile} />{Number(customer.due) > 0.005 ? ` · owes ${fmt(customer.due, sym)}` : Number(customer.due) < -0.005 ? ` · advance ${fmt(Math.abs(Number(customer.due)), sym)}` : ""}<PointsTag points={customer.points} min={customer.pointsMin} /></> : "Tap to add a name or phone number"}</span>
          </span>
          <span className="text-[14px] font-semibold text-accent">Change</span>
          <Kbd>F4</Kbd>
        </button>
        {agents.length > 0 && (
          <Select value={agentId ?? ""} onChange={(e) => setAgentId(Number(e.target.value) || null)} className="!h-8 !w-32 !text-[12.5px]" aria-label="Sales agent" title="Sales agent — earns the commission on this bill">
            <option value="">Agent: me</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        )}
      </div>

      {/* How it goes out: Dine-in / Takeaway / Delivery, the station, now or later */}
      <div className="flex flex-col gap-1.5 border-b border-line-soft bg-zebra px-3.5 py-2 text-[13px]">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex h-8 items-center rounded-lg border border-line bg-white p-[2px] text-[13px] font-medium">
            {(["dine_in", "takeaway", "delivery"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setOrderType(orderType === t ? null : t)}
                className={`h-full rounded-md px-2.5 ${orderType === t ? "bg-brand text-white" : "text-ink-soft hover:text-ink"}`}
              >
                {t === "dine_in" ? "Dine-in" : t === "takeaway" ? "Takeaway" : "Delivery"}
              </button>
            ))}
          </div>
          <span className="flex min-w-0 items-center gap-1.5">
            {isKitchenCart && stations.length > 1 && (
              <Select value={stationId ?? ""} onChange={(e) => setStationId(Number(e.target.value) || null)} className="!h-8 !w-28 !text-[13px]" aria-label="Station">
                {stations.map((st) => (
                  <option key={st.id} value={st.id}>{st.name}</option>
                ))}
              </Select>
            )}
            {can.changePriceGroup && (
              <Select value={priceGroupId ?? ""} onChange={(e) => setPriceGroupId(e.target.value ? Number(e.target.value) : null)} className="!h-8 !w-[118px] !text-[13px]" title="Price group" aria-label="Price group">
                <option value="">Normal price</option>
                {catalog.priceGroups.map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </Select>
            )}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-ink-soft">
          <span>Deliver</span>
          <button type="button" onClick={() => setLater(null)} className={`h-7 rounded-md px-2 ${!later ? "bg-brand-soft font-semibold text-accent-2" : "hover:bg-white hover:text-ink"}`}>Now</button>
          <button type="button" onClick={() => setLater({ date: ymd(addDays(new Date(), 1)), time: later?.time ?? "10:00" })} className={`h-7 rounded-md px-2 ${later && later.date === ymd(addDays(new Date(), 1)) ? "bg-brand-soft font-semibold text-accent-2" : "hover:bg-white hover:text-ink"}`}>Tomorrow</button>
          <input type="date" min={ymd(new Date())} value={later?.date ?? ""} onChange={(e) => setLater(e.target.value ? { date: e.target.value, time: later?.time ?? "10:00" } : null)} aria-label="Delivery date" title="Book for a later date" className="h-7 rounded-md border border-line bg-white px-1.5 text-[12.5px] text-ink" />
          {later && <input type="time" value={later.time} onChange={(e) => setLater({ ...later, time: e.target.value || "10:00" })} aria-label="Delivery time" className="h-7 rounded-md border border-line bg-white px-1.5 text-[12.5px] text-ink" />}
          {!later && isKitchenCart && (!editing || editing.booked) && (<>
            <span className="ml-1">ready in</span>
            {[10, 20, 30, 60].map((m) => (
              <button key={m} type="button" onClick={() => setPromisedMins(m)} className={`h-7 rounded-md px-2 tabular-nums ${promisedMins === m ? "bg-brand-soft font-semibold text-accent-2" : "hover:bg-white hover:text-ink"}`}>+{m}m</button>
            ))}
          </>)}
        </div>
        {later && laterAt && laterAt.getTime() < now - 15 * 60000 && <div className="text-[13px] font-semibold text-stop">That time has passed — pick a later time.</div>}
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
        highlightVariationId={lastAddedId}
        batchAt={can.chooseBatch && !practice ? locationId : null}
        onDetails={(l) => (scannedNew.has(l.variationId) && !l.serial ? () => openDetails(l) : null)}
      />

      {/* Empty cart: the orders waiting and the bills kept for later, one tap away */}
      {(ordersList.length > 0 || parkedList.length > 0) && lines.length === 0 && (
        <div className="max-h-48 overflow-auto border-t border-line-soft px-3.5 py-2.5">
          {ordersList.length > 0 && (
            <div className="mb-2">
              <div className="mb-1 text-[12.5px] font-semibold text-ink-soft">Orders waiting</div>
              <div className="flex flex-wrap gap-1.5">
                {ordersList.map((p) => {
                  const look = ORDER_LOOK[counterState(p)];
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => { setDrawerTab("orders"); setDrawerOpen(true); }}
                      className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2 text-left text-[13px] active:translate-y-px ${look.card}`}
                    >
                      <span className="font-bold tabular-nums">#{p.tokenNo ?? p.id}</span>
                      <span className="max-w-[80px] truncate">{p.customer ?? "Walk-in"}</span>
                      <span className="tabular-nums">{fmt(p.grandTotal, sym)}</span>
                      <span className={`rounded-full px-1.5 text-[11.5px] font-semibold ${look.pill}`}>{look.label.charAt(0) + look.label.slice(1).toLowerCase()}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {parkedList.length > 0 && (
            <div>
              <div className="mb-1 text-[12.5px] font-semibold text-ink-soft">Kept for later</div>
              <div className="flex flex-wrap gap-1.5">
                {parkedList.map((p) => (
                  <span key={p.id} className="inline-flex h-8 items-center rounded-lg border border-line bg-white text-[13px] hover:border-accent">
                    <button type="button" onClick={() => void resume(p.id)} className="flex h-full items-center gap-1.5 pl-2 pr-1.5 font-medium text-ink" title="Bring this bill back to the cart">
                      <Icon name="pause" className="h-3.5 w-3.5 text-ink-soft" />
                      {p.customer ?? "Walk-in"} · <span className="tabular-nums">{fmt(p.grandTotal, sym)}</span>
                    </button>
                    <button type="button" onClick={() => void handleRemoveParked(p.id)} className="grid h-full w-7 place-items-center rounded-r-lg text-ink-soft hover:bg-stop-soft hover:text-stop" title="Remove" aria-label={`Remove kept bill #${p.id}`}>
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
        parkedCount={parkedTotal}
        customer={customer}
        onPark={() => void handleParkClick()}
        editing={editing?.token ?? null}
        onSave={() => void saveEdit()}
        order={orderMode}
        onSend={sendOrder}
        onCredit={() => void handleDirectCredit()}
        onPay={openPay}
        registerClosed={registerClosed}
        onOpenRegister={openRegisterPanel}
        onStartAgain={() => void startAgain()}
      />
    </aside>
  );

  // the cart's bill discount, given on the Simple cart or its pay sheet
  const billDiscount: BillDiscount = { type: discountType, value: discountValue, subtotal: sub.toFixed(2), roundToWhole, canEdit: can.discount, onChange: (k, v) => { setDiscountType(k); setDiscountValue(v); } };
  // Simple mode swaps the pay and done sheets for the big-type versions; the posting code behind them is the same.
  const Pay = uiMode === "simple" ? SimplePaySheet : PaySheet;
  const DoneView = uiMode === "simple" ? SimpleDone : DoneSheet;

  return (
    <I18nProvider lang={prefs.lang}>
    <ReceiptPrintProvider value={printsReceipt && posOrders.afterPay === "always"}>
    <CounterPrinterProvider value={counterPrinter.chosen}>
    <NotPrintedAlert />
    {printerOpen && <CounterPrinterModal {...counterPrinter} onClose={() => setPrinterOpen(false)} />}
    <div className="-m-3 flex h-[calc(100%+1.5rem)] min-h-0 flex-col sm:-m-4 sm:h-[calc(100%+2rem)]" style={uiMode === "simple" && prefs.textSize !== "normal" ? { zoom: TEXT_ZOOM[prefs.textSize] } : undefined}>
      {billChoice.dialog}
      <KitchenPrintAlert channel={liveTopic} locationId={locationId} />
      {uiMode === "simple" ? (
        <SimplePos
          agentChoice={agents.length ? { agents, value: agentId, onChange: setAgentId } : null}
          priceChoice={{ options: priceOptions(catalog.priceGroups, { own: specialPg, normal: defaultPriceGroupId, current: priceGroupId, any: can.changePriceGroup }), value: priceGroupId, onChange: setPriceGroupId }}
              uiLocked={uiLocked}
              printerLabel={printerLabel}
              onPrinter={can.print !== false ? () => setPrinterOpen(true) : undefined}
          screens={screens}
          sym={sym}
          locationName={locationName}
          register={register}
          locationId={locationId}
          canRegister={{ open: can.openRegister === true, close: can.closeRegister === true }}
          canMoney={{ receive: can.receiveMoney === true, pay: can.payMoney === true, paySupplier: can.paySupplier === true, payStaff: can.payStaff === true, refund: can.refund === true, expense: can.addExpense === true, addCustomer: can.addCustomer === true, addExpenseHead: can.addExpenseHead === true, purchase: can.purchase === true, purchasePay: can.purchasePay === true, addSupplier: can.addSupplier === true, addProduct: can.addProduct === true, attachBill: can.attachBill === true, makeStock: can.makeStock === true }}
          prefs={prefs}
          catalog={catalog}
          empty={empty}
          items={items}
          cat={cat}
          setCat={setCat}
          q={q}
          setQ={setQ}
          searchRef={searchRef}
          onSearchEnter={onSearchEnter}
          variantsOf={variantsOf}
          priceOf={priceOf}
          canEditPrice={can.editPrice}
          listPriceOf={listPriceOf}
          add={add}
          takeOne={takeOne}
          onPickVariant={setVariantSheet}
          lines={lines}
          setLines={setLines}
          setLine={setLine}
          customer={customer}
          total={total}
          discount={billDiscount}
          isKitchenCart={isKitchenCart}
          isFuture={isFuture}
          laterLabel={laterLabel}
          busy={busy}
          canPark={can.park}
          ordersList={ordersList}
          parkedList={parkedList}
          onCustomer={() => setCustOpen(true)}
          onPay={openPay}
          onRegister={openRegisterPanel}
          onSignOut={onSignOut}
          registerClosed={registerClosed}
          onSend={sendOrder}
          onPark={() => { if (practice) void practiceSubmit("draft", []); else void (async () => { if (!can.park) return toast(translate(prefs.lang, "You cannot keep bills for later"), "error"); if (await handleSubmit("draft", [])) await refreshParked(); })(); }}
          practice={practice}
          posOrders={posOrders}
          orderMode={orderMode}
          editing={editing}
          onSaveEdit={saveEdit}
          onEditOrder={can.editOrder ? async (o) => !notReal() && editOrder(o) : undefined}
          orderCan={orderCan}
          onReadyOrder={(o) => { if (!notReal()) void handleReadyOrder(o); }}
          canSales={can.sales === true}
          onStartAgain={clear} // SimplePos asks first, with its own red / green sheet
          onDetails={(l) => (scannedNew.has(l.variationId) && !l.serial ? () => openDetails(l) : null)}
          onCollectOrder={(o) => { if (notReal()) return; if (isBilled(o.type, o.status)) void handleDeliverOrder(o); else handlePayOrder(o); }}
          onDeliverOrder={(o) => { if (!notReal()) void handleDeliverOrder(o); }}
          onCancelOrder={(o, reason) => { if (!notReal()) void handleCancelOrder(o, reason); }}
          onResumeParked={(id) => { if (!notReal()) void resume(id); }}
          onRemoveParked={(id) => { if (!notReal()) void removeParked(id); }}
        />
      ) : (
        <>
      {/* Top band: Home · search / scan · register, kept bills, orders */}
      <header className="flex shrink-0 items-center gap-2.5 bg-brand px-3 text-white max-sm:flex-wrap max-sm:gap-y-2 max-sm:py-2 sm:h-[52px] sm:gap-4 sm:px-5">
        <ScreensMenu onSignOut={onSignOut} screens={screens} locationName={locationName} print={prefs.print} onPrint={canAutoPrint ? (on) => { setDevicePref("print", on ? "1" : "0"); router.refresh(); } : undefined}
          preview={prefs.preview} onPreview={(on) => { setDevicePref("preview", on ? "1" : "0"); router.refresh(); }}
          printerLabel={printerLabel} onPrinter={can.print !== false ? () => setPrinterOpen(true) : undefined} />
        <div className="relative min-w-0 flex-1 sm:max-w-[520px]">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none absolute left-3 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-white/75">
            <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M11 8v8M15 8v8" />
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
            placeholder="Search or scan a product"
            title="Search or scan a product — Enter adds the first match"
            aria-label="Search or scan a product"
            className="h-10 w-full rounded-lg border border-white/20 bg-white/10 pl-10 pr-11 max-sm:h-11 max-sm:pr-3 max-sm:text-[16px] text-[15px] text-white placeholder:text-white/75 focus:border-white/50 focus:bg-white/15 focus:outline-none"
          />
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-white max-sm:hidden [&>.kbd]:opacity-100"><Kbd>F3</Kbd></span>
        </div>
        <CameraScan label="" title="Scan a barcode with the camera" onScan={(code) => void onSearchEnter(code)}
          className="!h-10 !w-10 shrink-0 justify-center !border-white/25 !bg-white/10 !text-white hover:!bg-white/20" />
        {draftId && (
          <Link href={`/sales/${draftId}/edit`} className={`${chip} hidden lg:inline-flex max-sm:!hidden`} title="This cart is a kept bill — open it in the detailed bill screen">
            <Icon name="pause" className="h-4 w-4" />
            {draftOrigin === "invoice" ? "Kept from the office" : "Kept bill"} #{draftId} ↗
          </Link>
        )}
        <span className="flex-1 max-sm:hidden" />
        {/* shop-type counters (docs/25 M4): take a phone in for repair, buy a used phone, start a rental — only when the module is on and allowed */}
        {screens.filter((x) => x.href === "/repairs/new" || x.href === "/used-devices/buy" || x.href === "/rentals/new").map((x) => (
          <Link key={x.href} href={x.href} className={`${chip} hidden xl:inline-flex max-sm:!hidden`} title={x.label}>
            <Icon name={x.icon} className="h-4 w-4" />
            {x.href === "/repairs/new" ? "New job" : x.href === "/used-devices/buy" ? "Buy device" : "New rental"}
          </Link>
        ))}
        {/* docs/30 §5 trade-in: buy the customer's old device from this counter (the seller is the bill's customer) */}
        {customer && !customer.isDefault && customer.mobile && screens.some((x) => x.href === "/used-devices/buy") && (
          <Link href={`/used-devices/buy?mobile=${encodeURIComponent(customer.mobile)}&back=pos`} className={`${chip} hidden xl:inline-flex max-sm:!hidden`} title={`Buy ${customer.name ?? "the customer"}'s old device (trade-in)`}>
            <Icon name="cash" className="h-4 w-4" />Trade-in
          </Link>
        )}
        <div className="flex shrink-0 items-center gap-2 max-sm:w-full max-sm:[&>*]:flex-1 max-sm:[&>*]:justify-center">
          <button type="button" onClick={() => (mayRegister ? setRegisterSheet(true) : router.push("/register"))} className={chip} title={register ? `Register #${register.id} · ${register.sales} bills · drawer ${fmt(register.cash, sym)}` : "Cash register"}>
            <span className={`h-2 w-2 rounded-full ${register ? "bg-[#8FB8FF]" : "bg-stop"}`} />
            {register ? (
              <>
                <span className="sm:hidden">Open</span>
                <span className="hidden sm:inline">Register open{register.openedBy ? `, ${register.openedBy}` : ""}</span>
              </>
            ) : (
              <>
                <span className="sm:hidden">Closed</span>
                <span className="hidden sm:inline">{requireRegister ? "Register closed — open to bill" : "Register closed"}</span>
              </>
            )}
          </button>
          {can.park && (
            <button
              type="button"
              onClick={() => {
                setDrawerTab("parked");
                setDrawerOpen(true);
              }}
              className={chip}
              title="Bills kept for later (F6)"
            >
              <Icon name="pause" className="h-4 w-4" />
              <span className="tabular-nums">{parkedTotal}</span>
              <span className="hidden md:inline">kept for later</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setDrawerTab("orders");
              setDrawerOpen(true);
            }}
            className={chip}
            title="Orders waiting at the station or to be handed over"
          >
            <Icon name="tv" className="h-4 w-4" />
            Orders <b className="tabular-nums">{Math.max(ordersList[0]?.openTotal ?? 0, ordersList.length)}</b>
          </button>
          {can.sales && (
            <button type="button" onClick={() => setSalesOpen(true)} className={chip} title="The bills made here, latest first: print again, change payment, edit, return">
              <Icon name="receipt" className="h-4 w-4" />Sales
            </button>
          )}
          {!uiLocked && (
            <button type="button" onClick={() => { setDeviceUiMode("simple"); router.refresh(); }} className={`${chip} hidden text-white/80 lg:inline-flex max-sm:!hidden`} title="Big tiles, one button per step — for touch / new staff (docs/22)">
              Simple screen
            </button>
          )}
        </div>
        <span className="hidden gap-3 text-[12px] text-white/70 2xl:flex">
          <span><Kbd>F4</Kbd> Customer</span>
          <span><Kbd>F6</Kbd> Keep</span>
          <span><Kbd>F9</Kbd> Pay</span>
          <span><Kbd>Esc</Kbd> Start again</span>
        </span>
      </header>
      <div className="flex min-h-0 flex-1">
        {mainCatalog}
        {cart}
      </div>
      {/* Phones: a bar with the total under the items (tap = cart, Pay = straight to payment); the cart has a way back */}
      {mobilePane === "products" ? (
        lines.length > 0 && (
          <div className="flex shrink-0 items-center gap-2 bg-brand p-2 pl-4 text-white md:hidden">
            <button type="button" onClick={() => setMobilePane("cart")} className="flex min-w-0 flex-1 flex-col items-start text-left">
              <span className="text-[12.5px] text-white/80">▲ {lines.length} item{lines.length === 1 ? "" : "s"} · tap to see</span>
              <span className="text-[21px] font-bold leading-tight tabular-nums">{fmt(total, sym)}</span>
            </button>
            {/* an order (kitchen / later) has two ways out — Send or take money — so it opens the cart to choose */}
            <button type="button" disabled={busy} onClick={() => (isKitchenCart || orderMode || editing ? setMobilePane("cart") : openPay())} className="h-12 shrink-0 rounded-xl bg-white px-5 text-[16px] font-semibold text-brand active:translate-y-px disabled:opacity-50">
              {editing ? "Save ›" : orderMode ? "Order ›" : isKitchenCart ? "Send ›" : "Bill"}
            </button>
          </div>
        )
      ) : (
        <nav className="flex shrink-0 border-t border-line bg-white md:hidden">
          <button type="button" onClick={() => setMobilePane("products")} className="flex h-12 flex-1 items-center justify-center gap-1 text-[15px] font-semibold text-brand">‹ Add more items</button>
        </nav>
      )}
        </>
      )}
      {payOpen && (
        <Pay
          {...(uiMode === "simple" ? { discount: billDiscount } : {})}
          total={total.toFixed(2)}
          sym={sym}
          methods={catalog.methods}
          accounts={catalog.accounts}
          customer={customer}
          canCredit={can.credit}
          busy={busy}
          error={payError}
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
          // Kitchen cart paid first = an advance on the order: the kitchen confirms the real weight and the bill is raised
          // at hand-over for that weight (balance collected / excess refunded). "Pay & complete" still bills right now.
          wallet={!isFuture && !isKitchenCart}
          points={!isFuture && !isKitchenCart && !practice ? { billTotal: total.toFixed(2) } : null}
          onConfirm={(pays, meta) => void submit("final", pays, undefined, isKitchenCart ? "advance_order" : "sale", false, isKitchenCart ? 0 : meta.wallet, isKitchenCart ? 0 : meta.points ?? 0, meta.noPrint)}
          payOnly={!isKitchenCart && !isFuture && !practice}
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
          error={payError}
          deliver={settle!.deliver}
          simple={uiMode === "simple"}
          onClose={() => setSettle(null)}
          onRequestCustomer={() => {
            const cur = settleOrder;
            setSettle(null);
            setCreditFlow({ type: "order", order: cur, deliver: settle!.deliver, force: settle!.force });
            setCustOpen(true);
          }}
          onConfirm={(pays, meta) => void guard(async () => {
            const pick = await billChoice.choose(settleOrder.id);
            if (!pick) return;
            const r = await invoiceFromOrder({
              orderId: settleOrder.id,
              appendTo: pick.appendTo,
              walletAmount: meta?.wallet ?? 0,
              points: meta?.points ?? 0,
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
            if (!r.ok) {
              if (r.error.message.includes("Walk-in customers must pay in full")) {
                toast("Walk-in customers must pay in full. Select or add a customer to bill on credit.", "info");
                const cur = settleOrder;
                setSettle(null);
                setCreditFlow({ type: "order", order: cur, deliver: settle!.deliver, force: settle!.force });
                setCustOpen(true);
                return;
              }
              return fail(r.error.message);
            }
            toast(settle!.deliver
              ? `Token #${settleOrder.tokenNo ?? settleOrder.id} paid and delivered`
              : `Bill finalized for Token #${settleOrder.tokenNo ?? settleOrder.id}`);
            setSettle(null);
            setDone({
              id: r.data.id,
              docNo: r.data.docNo,
              change: r.data.change ?? "0.00",
              total: r.data.grandTotal, due: "due" in r.data ? String(r.data.due) : undefined,
              tokenNo: settleOrder.tokenNo,
              ...handOver(settleOrder),
              delivered: settle!.deliver,
              noPrint: meta?.noPrint,
            });
            if (!meta?.noPrint) autoPrint(r.data.id);
            router.refresh();
          })}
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
          error={payError}
          title={`Collect payment, kept bill #${settleParked.id}`}
          subtitle={`Customer: ${settleParked.customer ?? "Walk-in"}`}
          onClose={() => setSettleParked(null)}
          onRequestCustomer={() => {
            const cur = settleParked;
            setSettleParked(null);
            setCreditFlow({ type: "parked", bill: cur });
            setCustOpen(true);
          }}
          wallet
          points={{ billTotal: settleParked.grandTotal }}
          payOnly
          onConfirm={(pays, meta) => void guard(async () => {
            const d = await loadDraftAction(settleParked.id);
            if (!d) {
              toast("That kept bill is no longer there", "error");
              setSettleParked(null);
              return;
            }
            const r = await saveSale({
              id: d.id,
              status: "final",
              walletAmount: meta.wallet,
              points: meta.points ?? 0,
              subType: "pos", commissionAgentId: agentId,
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
            if (!r.ok) return fail(r.error.message);
            toast(`Bill #${r.data.docNo ?? r.data.id} finalized!`);
            setSettleParked(null);
            setDone({
              id: r.data.id,
              docNo: r.data.docNo,
              change: r.data.change ?? "0.00",
              total: r.data.grandTotal, due: "due" in r.data ? String(r.data.due) : undefined,
              tokenNo: r.data.tokenNo ?? null,
              noPrint: meta.noPrint,
              ...saleHandOver(r.data, false),
            });
            if (!meta.noPrint) autoPrint(r.data.id);
            await refreshParked();
            router.refresh();
          })}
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
          onRemoveParked={(id) => void handleRemoveParked(id)}
          onPayParked={handlePayParked}
          onQuickCashParked={(p) => void handleQuickCashParked(p)}
          onCreditParked={(p) => void handleCreditParked(p)}
          onSettleOrder={handlePayOrder}
          onQuickCashOrder={(o) => void handleQuickCashOrder(o)}
          onCreditOrder={(o) => void handleCreditOrder(o)}
          onCancelOrder={(o) => void handleCancelOrder(o)}
          onDeliverOrder={(o) => void handleDeliverOrder(o)}
          onSearchOrders={searchOrders}
          onSearchParked={searchParked}
          cfg={posOrders}
          orderCan={orderCan}
          onReadyOrder={(o) => void handleReadyOrder(o)}
          onWeighOrder={setWeighOrder}
          onEditOrder={can.editOrder ? (o) => void editOrder(o) : undefined}
        />
      )}
      {weighOrder && <SimpleWeighSheet order={weighOrder} onClose={() => { setWeighOrder(null); void refreshOrders(); }} onAllDone={(o) => { setWeighOrder(null); if (isBilled(o.type, o.status)) void refreshOrders(); else handlePayOrder(o); }} />}
      {salesOpen && <Sheet title="Sales" onClose={() => setSalesOpen(false)} width="w-[980px]" zIndex="z-[160]"><PosSales sym={sym} locationId={locationId} payBlocked={registerClosed ? tr("Open the cash register first") : null} /></Sheet>}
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
        <Sheet title={uiMode === "simple" ? variantSheet.name : `${variantSheet.name} — which one?`} onClose={() => setVariantSheet(null)} width={uiMode === "simple" ? "w-[560px]" : "w-[460px]"}>
          <div className={`grid grid-cols-2 gap-2 ${uiMode === "simple" ? "[&>button]:min-h-[88px] [&>button]:rounded-2xl [&>button]:border-2 [&>button]:p-4 [&_span:first-child]:!text-[19px] [&_span:last-child]:!text-[16px]" : ""}`}>
            {[variantSheet, ...(variantsOf.get(variantSheet.variationId) ?? [])].map((v) => {
              const vOut = v.manageStock && v.stock <= 0;
              return (
                <button
                  key={v.variationId}
                  type="button"
                  onClick={() => { add(v, 1); setVariantSheet(null); }}
                  className={`flex min-h-[56px] flex-col items-start justify-center gap-0.5 rounded-lg border bg-white p-2.5 text-left hover:border-accent hover:bg-brand-soft active:scale-[.98] ${v.baseVariationId ? "border-line" : "border-dashed border-accent/40"} ${vOut ? "opacity-60" : ""}`}
                >
                  <span className="text-[15px] font-semibold">{v.baseVariationId ? v.variation : `${v.name} (plain)`}</span>
                  <span className="text-[13px] tabular-nums text-accent-2">{fmt(priceOf(v), sym)} per {v.unit}{v.manageStock ? <span className={vOut ? "font-semibold text-stop" : "text-ink-soft"}> · {vOut ? "Out" : `${v.stock} ${v.unit}`}</span> : null}</span>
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
      {unitPick && (
        <UnitPicker title={`Which unit? · ${unitPick.item.name}${unitPick.item.variation && unitPick.item.variation !== "DEFAULT" ? ` - ${unitPick.item.variation}` : ""}`}
          need={0} max={Math.max(unitPick.qty, 50)} exclude={lines.flatMap((l) => (l.serial ? [l.serial] : []))}
          load={(q) => unitsForSaleAction(unitPick.item.variationId, locationId, q)}
          onPick={(units) => { const it = unitPick.item; setUnitPick(null); for (const u of units) addSerial(it, u.serialNumber, null, { price: u.price, label: u.label }); searchRef.current?.focus(); }}
          onSkip={requireSerial ? undefined : () => { const { item, qty } = unitPick; setUnitPick(null); setLines((ls) => [...ls, { key: `${item.variationId}-${Date.now()}`, variationId: item.variationId, name: item.variation && item.variation !== "DEFAULT" ? `${item.name} - ${item.variation}` : item.name, sku: item.sku, unit: item.unit ?? "", quantity: qty, unitPrice: priceOf(item), discountType: "", discountValue: 0, taxCategoryId: item.taxCategoryId, taxRate: item.taxRate, soldByWeight: !!item.soldByWeight, requiresProcessing: !!item.requiresProcessing, note: "" }]); }}
          onClose={() => { setUnitPick(null); searchRef.current?.focus(); }} />
      )}
      {/* Scan to add: the lists don't know the barcode → make the product by hand, then it goes in the cart */}
      {newCode && (
        <QuickProductModal code={newCode} kind="sale" onClose={() => { setNewCode(null); searchRef.current?.focus(); }}
          onSaved={() => { const code = newCode; setNewCode(null); searchRef.current?.focus();
            void itemByCode(code).then((it) => { if (it) { upsertItem(it); add(it); } else toast(translate(prefs.lang, "Couldn't add {code} — scan it again", { code }), "error"); }); }} />
      )}
      {detailsFor && (
        <QuickProductModal productId={detailsFor.productId} kind="sale" prefill={detailsFor.price > 0 ? { price: String(detailsFor.price) } : undefined}
          onClose={() => { setDetailsFor(null); searchRef.current?.focus(); }}
          onSaved={() => { const code = detailsFor.code; setDetailsFor(null); toast(translate(prefs.lang, "Product updated")); searchRef.current?.focus(); void refreshScanned(code); }} />
      )}
      {registerSheet && (register
        ? <SimpleCloseRegister register={register} sym={sym} onClose={() => setRegisterSheet(false)} onClosed={(id) => { setRegisterSheet(false); setClosedReport(id); }} />
        : <SimpleOpenRegister locationId={locationId} sym={sym} onClose={() => setRegisterSheet(false)} />)}
      {closedReport != null && <SimpleRegisterReport registerId={closedReport} sym={sym} onClose={() => setClosedReport(null)} />}
      {registerAsk && (
        <Sheet title={tr("The cash register is still open")} onClose={() => setRegisterAsk(null)} width="w-[480px]" zIndex="z-[160]">
          <p className="mb-4 text-[16px]">{registerAsk === "stale" ? tr("It was opened on an earlier day. Close it to get that day's report, then open a new one.") : tr("Close it first to get the report of this shift.")}</p>
          <div className="grid gap-2">
            <button type="button" onClick={() => { setRegisterAsk(null); setRegisterSheet(true); }} className="h-14 rounded-xl bg-accent text-[17px] font-bold text-white active:translate-y-px">{tr("Close the cash register")}</button>
            {registerAsk === "signout"
              ? <a href="/logout" className="grid h-12 place-items-center rounded-xl border border-line text-[16px] font-semibold">{tr("Sign out and leave it open")}</a>
              : <button type="button" onClick={() => setRegisterAsk(null)} className="h-12 rounded-xl border border-line text-[16px] font-semibold">{tr("Later")}</button>}
          </div>
        </Sheet>
      )}
      {confirmDialog}
      {/* last, so it opens above the payment window that sent the bill */}
      {zatcaFix && <ZatcaFixModal message={zatcaFix} contactId={customer?.id ?? null} onWalkIn={() => { setCustomer(null); setPriceGroupId(defaultPriceGroupId); setZatcaFix(null); }} onClose={() => setZatcaFix(null)} />}
    </div>
    </CounterPrinterProvider>
    </ReceiptPrintProvider>
    </I18nProvider>
  );
}

