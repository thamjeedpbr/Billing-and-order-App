"use client";
import { NewOrdersNotice } from "@/components/orders/OrderAlerts";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { useRouter } from "next/navigation";
import type Decimal from "decimal.js";
import { fmt } from "@/components/documents/money";
import { setDeviceUiMode } from "../ui-mode";
import { setDevicePref, type DevicePrefs } from "../device-prefs";
import { useT } from "@/lib/i18n";
import { SimpleCatalog } from "./SimpleCatalog";
import { SimpleCart, type Ghost } from "./SimpleCart";
import { QtySheet } from "./QtySheet";
import { SimpleDiscountSheet } from "./SimpleDiscount";
import { PosSales } from "../PosSales";
import type { EditingOrder } from "../useCart";
import type { OrderCan, PosOrders } from "@/lib/pos-orders";
import { SimpleKept } from "./SimpleKept";
import { SimpleOrders, isReadyOrder } from "./SimpleOrders";
import { SimpleGuide } from "./SimpleGuide";
import { SimpleMoneySheet } from "./SimpleMoneySheet";
import { SimpleWeighSheet } from "./SimpleWeighSheet";
import { SimpleExpenseSheet } from "./SimpleExpenseSheet";
import { SimplePurchaseSheet } from "./SimplePurchaseSheet";
import { SimpleMakeSheet } from "./SimpleMakeSheet";
import { SimpleMore } from "./SimpleMore";
import { Sheet } from "../Sheet";
import { Icon } from "@/components/shell/icons";
import { toast } from "@/components/ui/toast";
import { useCanAutoPrint, useCounterPrinter } from "../receipt-print";
import type { BillDiscount, Catalog, Customer, Item, Line, Parked, Pending } from "../types";

export type SimpleTab = "orders" | "sell" | "sales" | "more";

/** Phones / small tablets: the layout below md (768 px), where the cart is a full screen of its own. */
const isNarrow = () => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
const WEIGHT_UNIT = /^(kg|kgs|g|gm|gms|l|ltr|litre|liter)$/i;
/** The browser's own online flag: enough for the chip on the phone band (the shop PC / sync status lives elsewhere). */
const subscribeOnline = (cb: () => void) => { window.addEventListener("online", cb); window.addEventListener("offline", cb); return () => { window.removeEventListener("online", cb); window.removeEventListener("offline", cb); }; };
const UNDO_MS = 6000;

/**
 * The Simple POS (docs/22 §4): three screens on a bottom bar — ORDERS, SELL, MORE — over the same cart hooks and
 * server actions as the Classic screen. Full-screen: it covers the app shell so nothing else competes for attention.
 */
export function SimplePos({
  uiLocked = false,
  printerLabel,
  onPrinter,
  screens = [],
  sym,
  locationName,
  register,
  locationId,
  canRegister,
  canMoney = { receive: false, pay: false, addCustomer: false },
  prefs,
  catalog,
  empty,
  items,
  cat,
  setCat,
  q,
  setQ,
  searchRef,
  onSearchEnter,
  variantsOf,
  priceOf,
  add,
  takeOne,
  onPickVariant,
  lines,
  setLines,
  setLine,
  customer,
  priceChoice,
  agentChoice,
  total,
  discount,
  isKitchenCart,
  isFuture,
  laterLabel,
  busy,
  canPark,
  ordersList,
  parkedList,
  onCustomer,
  onPay,
  onSend,
  onPark,
  onStartAgain,
  onDetails,
  onCollectOrder,
  onDeliverOrder,
  onCancelOrder,
  onResumeParked,
  onRemoveParked,
  practice,
  onRegister,
  onSignOut,
  posOrders,
  orderMode,
  editing: changing = null,
  onSaveEdit,
  onEditOrder,
  orderCan,
  onReadyOrder,
  canSales = false,
  registerClosed = false,
  canEditPrice = false,
  listPriceOf,
}: {
  /** The user's POS screen is set for them (Settings › Users): no "use the classic screen" here. */
  uiLocked?: boolean;
  /** "Printer for this counter" under More (PosScreen owns the panel). */
  printerLabel?: string;
  onPrinter?: () => void;
  /** Other screens this user may open, under MORE; each has "Back to POS". */
  screens?: Array<{ href: string; label: string; icon: string; group: string }>;
  sym: string;
  locationName: string;
  register: { id: number; opening: string; cash: string; sales: number } | null;
  locationId: number;
  canRegister: { open: boolean; close: boolean };
  /** Receive money (customer dues) / Pay money (supplier, expense) / Add expense from More — needs payment.create plus payment.pay_contact_due / expense.create.
   *  `addExpenseHead`: the "+ New" tile on Add expense (expense.categories.manage).
   *  `purchase`: Buy stock (purchase.create + purchase.receive); `purchasePay`: pay it now (purchase.add_payment); `addSupplier`: contact.supplier.create. */
  canMoney?: { receive: boolean; pay: boolean; paySupplier?: boolean; payStaff?: boolean; refund?: boolean; expense?: boolean; addCustomer?: boolean; addExpenseHead?: boolean; purchase?: boolean; purchasePay?: boolean; addSupplier?: boolean; addProduct?: boolean; attachBill?: boolean; makeStock?: boolean };
  /** Language, text size, sounds for this device (More tab). */
  prefs: DevicePrefs;
  catalog: Catalog;
  /** What to say when no tile matches: still looking on the server, a hint to type more, or nothing matches. */
  empty: "looking" | "hint" | "none";
  items: Item[];
  cat: number | null | "featured";
  setCat: (c: number | null | "featured") => void;
  q: string;
  setQ: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  onSearchEnter: (scanned?: string) => void;
  variantsOf: Map<number, Item[]>;
  priceOf: (i: Item) => number;
  /** pos.edit_price: the line sheet can change the price too. */
  canEditPrice?: boolean;
  /** The price a line would carry untouched (useCart.listPriceOf), shown struck through after a change. */
  listPriceOf?: (l: Line) => number;
  add: (i: Item, qty?: number) => void;
  /** Hold a tile in the cart: one fewer (useCart.takeOne). */
  takeOne: (variationIds: readonly number[]) => boolean;
  /** A tile with variants was tapped: open the picker for it. */
  onPickVariant: (i: Item) => void;
  lines: Line[];
  setLines: (f: (ls: Line[]) => Line[]) => void;
  setLine: (key: string, patch: Partial<Line>) => void;
  customer: Customer | null;
  priceChoice: React.ComponentProps<typeof SimpleCart>["priceChoice"];
  agentChoice: React.ComponentProps<typeof SimpleCart>["agentChoice"];
  total: Decimal;
  /** the bill discount in it (given here or on the pay sheet) */
  discount: BillDiscount;
  isKitchenCart: boolean;
  isFuture: boolean;
  laterLabel: string;
  busy: boolean;
  canPark: boolean;
  ordersList: Pending;
  parkedList: Parked;
  onCustomer: () => void;
  onPay: () => void;
  onSend: () => void;
  onPark: () => void;
  onStartAgain: () => void;
  /** Scan to add: "+ Add details" on a cart line (SimpleCart) */
  onDetails?: (l: Line) => (() => void) | null;
  /** Collect the balance for an order (opens the collect sheet). */
  onCollectOrder: (o: Pending[number]) => void;
  /** Hand over an order that is already billed. */
  onDeliverOrder: (o: Pending[number]) => void;
  /** Cancel with the reason the ORDERS sheet collected. */
  onCancelOrder: (o: Pending[number], reason: string) => void;
  onResumeParked: (id: number) => void;
  /** Remove a kept bill for good (already confirmed on the sheet). */
  onRemoveParked: (id: number) => void;
  /** Practice mode is on: banner, and nothing is saved. */
  practice: boolean;
  /** Open or close the cash register (PosScreen owns the panels) */
  onRegister: () => void;
  /** Sign out tapped: false = PosScreen asks about the open register first */
  onSignOut: () => boolean;
  /** Settings › POS settings */
  posOrders: PosOrders;
  /** ORDER for this cart (off for an item sold by its IMEI or from a chosen batch: those are paid at once) */
  orderMode: "beside" | "only" | null;
  /** an open order is being changed in the cart (ORDERS › Edit) */
  editing?: EditingOrder | null;
  /** save it on the same token; true = saved */
  onSaveEdit?: () => Promise<boolean>;
  /** put an order in the cart to change it; true = it is there. Absent = not allowed */
  onEditOrder?: (o: Pending[number]) => Promise<boolean>;
  orderCan: OrderCan;
  onReadyOrder: (o: Pending[number]) => void;
  /** sale.view_all / sale.view_own: the SALES tab */
  canSales?: boolean;
  /** Bills need an open cash register and this cashier has none: PAY becomes "Open the cash register". */
  registerClosed?: boolean;
}) {
  const router = useRouter();
  const t = useT();
  // Simple mode always groups variants under their core tile (the picker handles the choice); the Classic
  // "Separate" preference on this device does not apply here.
  // memoised: a new array each render would send the tile grid back to its first screenful (useGrowingList)
  const tiles = useMemo(() => {
    const shownIds = new Set(items.map((i) => i.variationId));
    return items.filter((i) => !i.baseVariationId || !shownIds.has(i.baseVariationId));
  }, [items]);
  const topCategories = useMemo(() => catalog.categories.filter((c) => !c.parentId), [catalog.categories]);
  // every kept bill, not only the newest ones loaded (sales.ts parkedSales)
  const keptTotal = Math.max(parkedList[0]?.total ?? 0, parkedList.length);
  const readyCount = ordersList.filter(isReadyOrder).length;
  // open on ORDERS when a token is already waiting to be collected (docs/22 §4.1)
  const [tab, setTab] = useState<SimpleTab>(() => (readyCount > 0 ? "orders" : "sell"));
  const [dueFirst, setDueFirst] = useState(false); // SALES opened from ORDERS: on the bills still to be paid
  const [editing, setEditing] = useState<string | null>(null); // cart line key in the quantity sheet
  // the five-step walkthrough: once per device, again from More
  const [guide, setGuide] = useState(!prefs.guideSeen);
  const [keptOpen, setKeptOpen] = useState(false);
  const [moneySheet, setMoneySheet] = useState<"in" | "out" | "expense" | "purchase" | "make" | null>(null);
  const [weighOrder, setWeighOrder] = useState<Pending[number] | null>(null); // ORDERS → Weigh: the counter confirms the kitchen weights
  const [clearing, setClearing] = useState(false); // "Start again?" — a big red / green pair, not a text dialog (docs/22 §4.5)
  const canAutoPrint = useCanAutoPrint(useCounterPrinter()); // not the Android app: the switch would do nothing there
  const saveEdit = () => { void onSaveEdit?.().then((ok) => { if (ok) { setCartOpen(false); setTab("orders"); } }); };
  const openRegister = () => (canRegister.open ? onRegister() : toast(t("Ask the manager to open the cash register"), "error"));
  const closeGuide = () => { setDevicePref("guide", "1"); setGuide(false); };
  const startPractice = () => { setDevicePref("guide", "1"); setDevicePref("practice", "1"); setGuide(false); router.refresh(); };
  const [discFor, setDiscFor] = useState<"bill" | "line" | null>(null); // the discount window: the whole bill, or the line being changed
  const editingLine = editing ? lines.find((l) => l.key === editing) ?? null : null;

  // ----- remove with Undo -----
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const ghostTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remove = (l: Line) => {
    const index = lines.findIndex((x) => x.key === l.key);
    setLines((ls) => ls.filter((x) => x.key !== l.key));
    setGhost({ line: l, index: Math.max(index, 0) });
    if (ghostTimer.current) clearTimeout(ghostTimer.current);
    ghostTimer.current = setTimeout(() => setGhost(null), UNDO_MS);
  };
  const undo = () => {
    if (!ghost) return;
    const g = ghost;
    setLines((ls) => { const next = ls.slice(); next.splice(Math.min(g.index, next.length), 0, g.line); return next; });
    setGhost(null);
    if (ghostTimer.current) clearTimeout(ghostTimer.current);
  };
  useEffect(() => () => { if (ghostTimer.current) clearTimeout(ghostTimer.current); }, []);

  // Phones (< 768 px): the cart opens full screen from the bar under the items, and closes when it empties (a bill done)
  const [cartOpen, setCartOpen] = useState(false);
  if (cartOpen && lines.length === 0 && !ghost) setCartOpen(false);
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  // quantity in the cart per tile (a variant counts on its core tile), for the badge on the tile
  const baseOf = new Map(catalog.items.map((i) => [i.variationId, i.baseVariationId ?? i.variationId]));
  const inCart = new Map<number, number>();
  for (const l of lines) { const b = baseOf.get(l.variationId) ?? l.variationId; inCart.set(b, (inCart.get(b) ?? 0) + l.quantity); }
  // Phones: an item sold by weight opens the weight keypad when tapped (docs/mockups/phone.html, screen 2) — added at
  // 1 first, then the sheet sets the real weight; one already in the cart just opens its sheet.
  const [weighing, setWeighing] = useState<number | null>(null);
  if (weighing != null) {
    const l = [...lines].reverse().find((x) => x.variationId === weighing);
    if (l) { setWeighing(null); setEditing(l.key); }
  }
  const onTile = (i: Item, vs: Item[]) => {
    if (vs.length) return onPickVariant(i);
    const weighed = i.soldByWeight || WEIGHT_UNIT.test((i.unit ?? "").trim());
    if (weighed && isNarrow()) {
      const there = lines.find((x) => x.variationId === i.variationId);
      if (there) return setEditing(there.key);
      add(i, 1); setWeighing(i.variationId); return;
    }
    add(i, 1);
  };
  const step = (l: Line, dir: 1 | -1) => {
    const weighed = l.soldByWeight || WEIGHT_UNIT.test(l.unit.trim());
    const by = weighed ? 0.5 : 1, min = weighed ? 0.1 : 1;
    const next = Math.round((l.quantity + dir * by) * 1000) / 1000;
    if (next < min) return remove(l);
    setLine(l.key, { qtyText: undefined, quantity: next });
  };

  /** One item's own discount: off the price of each piece / kg, so it follows the quantity (pos.discount, like the bill's). */
  const lineDiscount = (l: Line): BillDiscount => ({
    type: l.discountType, value: l.discountValue > 0 ? String(l.discountValue) : "", subtotal: String(l.unitPrice), roundToWhole: false, canEdit: discount.canEdit,
    onChange: (type, v) => setLine(l.key, Number(v) > 0 ? { discountType: type, discountValue: Number(v) } : { discountType: "", discountValue: 0 }),
  });

  const switchToClassic = () => { setDeviceUiMode("classic"); router.refresh(); };
  const pref = (name: Parameters<typeof setDevicePref>[0], value: string) => { setDevicePref(name, value); router.refresh(); };

  const tabBtn = (t: SimpleTab, label: string, badge?: number) => (
    <button
      type="button"
      onClick={() => { setDueFirst(false); setTab(t); }}
      aria-current={tab === t ? "page" : undefined}
      className={`relative flex h-16 flex-1 items-center justify-center gap-2 whitespace-nowrap px-1 text-[17px] font-bold tracking-wide transition max-sm:gap-1 max-sm:text-[14px] max-sm:tracking-normal ${tab === t ? "bg-brand text-white" : "text-ink-soft active:bg-zebra"}`}
    >
      {label}
      {badge != null && badge > 0 && (
        <span className={`rounded-full px-2.5 py-0.5 text-[14px] font-black max-sm:absolute max-sm:right-1 max-sm:top-1 max-sm:px-1.5 max-sm:py-0 max-sm:text-[12px] ${tab === t ? "bg-white text-brand" : t === "orders" && readyCount > 0 ? "animate-pulse bg-accent text-white" : "bg-line-soft text-ink"}`}>{badge}</span>
      )}
    </button>
  );

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-app text-ink">
      {practice && (
        <div className="flex shrink-0 items-center justify-center gap-3 bg-brand px-3 py-1.5 text-[15px] font-black text-white">
          🎓 {t("PRACTICE — nothing is saved")}
          <button type="button" onClick={() => pref("practice", "0")} className="rounded-full bg-white px-3 py-0.5 text-[13px] font-bold text-brand active:scale-95">{t("Turn off")}</button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {tab === "sell" && (
          <>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {/* Phones: the blue band of the mock-up — menu (= MORE), title, connection, customer */}
            <div className="flex h-14 shrink-0 items-center gap-1 bg-brand px-1.5 text-white sm:hidden">
              <button type="button" onClick={() => setTab("more")} aria-label={t("MORE")} className="grid h-11 w-11 place-items-center rounded-lg active:bg-white/15"><Icon name="menu" className="h-6 w-6" /></button>
              <span className="min-w-0 flex-1 leading-tight">
                <b className="block text-[19px] font-semibold">{t("Sell")}</b>
                <span className="block truncate text-[12px] text-white/70">{locationName}</span>
              </span>
              <span className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold ${online ? "bg-white/15" : "bg-white text-stop"}`}>
                <span className={`h-[7px] w-[7px] rounded-full ${online ? "bg-[#7FD1FF]" : "bg-stop"}`} />{online ? t("Online") : t("Offline")}
              </span>
              <button type="button" onClick={onCustomer} aria-label={customer?.name ?? t("Walk-in customer")} title={customer?.name ?? t("Walk-in customer")}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-lg active:bg-white/15">
                {customer ? <span className="grid h-8 w-8 place-items-center rounded-full bg-white text-[14px] font-bold text-brand">{customer.name[0]}</span> : <Icon name="user" className="h-6 w-6" />}
              </button>
            </div>
            <SimpleCatalog
              catalog={catalog}
              empty={empty}
              items={tiles}
              cat={cat}
              setCat={setCat}
              q={q}
              setQ={setQ}
              searchRef={searchRef}
              onSearchEnter={onSearchEnter}
              variantsOf={variantsOf}
              priceOf={priceOf}
              sym={sym}
              onTap={onTile}
              onTakeOne={takeOne}
              inCart={inCart}
            />
            {lines.length > 0 && (
              <div className="flex shrink-0 items-center gap-2 border-t border-line bg-brand p-2 pl-4 text-white md:hidden">
                <button type="button" onClick={() => setCartOpen(true)} className="flex min-w-0 flex-1 flex-col items-start text-left">
                  <span className="text-[13px] text-white/80">▲ {lines.length === 1 ? t("1 item · tap to see") : t("{n} items · tap to see", { n: lines.length })}</span>
                  <span className="text-[24px] font-black leading-tight tabular-nums">{fmt(total, sym)}</span>
                </button>
                {registerClosed ? (
                  <button type="button" onClick={openRegister} className="h-14 max-w-[46%] shrink-0 rounded-xl bg-white px-3 text-[14px] font-bold leading-tight text-stop active:scale-[.97]">{t("Open the cash register")}</button>
                ) : (
                <button type="button" disabled={busy} onClick={changing ? () => setCartOpen(true) : orderMode === "beside" ? () => setCartOpen(true) : isKitchenCart || orderMode ? onSend : onPay} className="h-14 shrink-0 rounded-xl bg-white px-5 text-[18px] font-black text-brand active:scale-[.97] disabled:opacity-50">
                  {changing ? t("SAVE") : orderMode === "beside" ? `${t("ORDER")} / ${t("PAY")}` : orderMode ? t("ORDER") : isKitchenCart ? (isFuture ? t("BOOK") : t("SEND")) : t("PAY")}
                </button>
                )}
              </div>
            )}
            </div>
            <div className={cartOpen ? "fixed inset-0 z-[110] flex flex-col bg-white md:contents" : "hidden md:contents"}>
            <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-brand px-2 text-white md:hidden">
              <button type="button" onClick={() => setCartOpen(false)} className="flex h-11 items-center gap-1 rounded-lg px-2 text-[16px] font-semibold active:bg-white/15">‹ {t("Back to items")}</button>
              <span className="ml-auto text-[16px] font-bold">{t("Cart")} · {lines.length}</span>
              <button type="button" disabled={!lines.length || busy} onClick={() => setClearing(true)} className="h-9 rounded-lg bg-white px-3 text-[14px] font-semibold text-stop active:scale-95 disabled:opacity-40">{t("Clear")}</button>
            </div>
            <SimpleCart
              lines={lines}
              ghost={ghost}
              sym={sym}
              customer={customer}
              priceChoice={priceChoice}
              agentChoice={agentChoice}
              total={total}
              discount={discount}
              onDiscount={() => setDiscFor("bill")}
              order={orderMode}
              changing={changing}
              onSave={saveEdit}
              isKitchenCart={isKitchenCart}
              isFuture={isFuture}
              laterLabel={laterLabel}
              busy={busy}
              canPark={canPark}
              onLineTap={(l) => setEditing(l.key)}
              onStep={step}
              onRemove={remove}
              onUndo={undo}
              onCustomer={onCustomer}
              onPay={onPay}
              onSend={onSend}
              onPark={onPark}
              onStartAgain={() => setClearing(true)}
              onDetails={onDetails}
              keptCount={keptTotal}
              onKept={() => setKeptOpen(true)}
              registerClosed={registerClosed}
              onOpenRegister={openRegister}
            />
            </div>
          </>
        )}
        {tab === "orders" && (
          <div className="flex min-w-0 flex-1 flex-col">
            {!practice && <div className="shrink-0 px-2 pt-2 empty:hidden"><NewOrdersNotice /></div>}
            <SimpleOrders sym={sym} orders={ordersList} parked={parkedList} busy={busy} onCollect={onCollectOrder} onDeliver={onDeliverOrder} onCancel={onCancelOrder} onResumeParked={(id) => { onResumeParked(id); setTab("sell"); }} onRemoveParked={onRemoveParked} cfg={posOrders} can={practice ? { weigh: false, readyKitchen: false, readyPlain: false, billEarly: true } : orderCan} onReady={onReadyOrder} onWeigh={setWeighOrder}
              onEdit={onEditOrder ? (o) => void onEditOrder(o).then((ok) => { if (ok) { setTab("sell"); setCartOpen(true); } }) : undefined}
              onDueBills={canSales ? () => { setDueFirst(true); setTab("sales"); } : undefined} />
          </div>
        )}
        {tab === "sales" && <div className="flex min-w-0 flex-1 flex-col bg-white"><PosSales sym={sym} locationId={locationId} big startDue={dueFirst} payBlocked={practice ? t("Practice — nothing is saved") : registerClosed ? t("Open the cash register first") : null} /></div>}
        {tab === "more" && (
          <SimpleMore sym={sym} locationId={locationId} locationName={locationName} register={register} canRegister={canRegister} onRegister={onRegister} onSignOut={onSignOut}
            canMoney={canMoney} onMoney={setMoneySheet} screens={screens} prefs={prefs} pref={pref} practice={practice} canEditPrice={canEditPrice} uiLocked={uiLocked}
            onClassic={switchToClassic} canAutoPrint={canAutoPrint} onGuide={() => setGuide(true)} sheetOpen={moneySheet !== null} printerLabel={printerLabel} onPrinter={onPrinter} />
        )}
      </div>
      <nav className={`grid shrink-0 ${canSales ? "grid-cols-4" : "grid-cols-3"} border-t-2 border-line bg-white`}>
        {tabBtn("orders", `🧾 ${t("ORDERS")}`, ordersList.length)}
        {tabBtn("sell", `🛒 ${t("SELL")}`, lines.length)}
        {canSales && tabBtn("sales", `📋 ${t("SALES")}`)}
        {tabBtn("more", `☰ ${t("MORE")}`)}
      </nav>
      {moneySheet === "expense" && <SimpleExpenseSheet sym={sym} locationId={locationId} methods={catalog.methods} accounts={catalog.accounts} canAddHead={canMoney.addExpenseHead === true} canAddCustomer={canMoney.addCustomer === true} onClose={() => setMoneySheet(null)} />}
      {moneySheet === "purchase" && <SimplePurchaseSheet sym={sym} locationId={locationId} methods={catalog.methods} accounts={catalog.accounts} categories={topCategories} canPay={canMoney.purchasePay === true} canAddSupplier={canMoney.addSupplier === true} canAddProduct={canMoney.addProduct === true} canAttachBill={canMoney.attachBill === true} onClose={() => setMoneySheet(null)} />}
      {moneySheet === "make" && <SimpleMakeSheet locationId={locationId} practice={practice} onClose={() => setMoneySheet(null)} />}
      {(moneySheet === "in" || moneySheet === "out") && <SimpleMoneySheet direction={moneySheet} sym={sym} locationId={locationId} methods={catalog.methods} accounts={catalog.accounts} canAddCustomer={canMoney.addCustomer === true}
        pay={{ supplier: canMoney.paySupplier, staff: canMoney.payStaff, refund: canMoney.refund }} onExpense={canMoney.expense ? () => setMoneySheet("expense") : undefined} onClose={() => setMoneySheet(null)} />}
      {keptOpen && (
        <Sheet title={`${t("Kept for later")} · ${keptTotal}`} onClose={() => setKeptOpen(false)} width="w-[560px]" zIndex="z-[160]">
          <div className="grid gap-3">
            <SimpleKept sym={sym} parked={parkedList} busy={busy} onResume={(id) => { setKeptOpen(false); onResumeParked(id); }} onRemove={onRemoveParked} />
            {parkedList.length === 0 && <p className="py-6 text-center text-[16px] text-ink-soft">{t("Nothing kept for later")}</p>}
            {keptTotal > parkedList.length && <p className="text-center text-[14px] text-ink-soft">{t("The newest {n} of {total}", { n: parkedList.length, total: keptTotal })}</p>}
          </div>
        </Sheet>
      )}
      {clearing && (
        <Sheet title={t(changing ? "Leave the order as it was?" : "Start again?")} onClose={() => setClearing(false)} width="w-[460px]" zIndex="z-[170]">
          <div className="mb-4 flex items-center gap-4">
            <span className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-stop-soft text-[34px]">🗑</span>
            <p className="text-[17px] leading-snug">{changing ? t("The changes to token #{n} are not saved.", { n: changing.token }) : t("Everything in the cart is removed.")} {lines.length === 1 ? t("1 item") : t("{n} items", { n: lines.length })} · <b className="tabular-nums">{fmt(total, sym)}</b></p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={() => setClearing(false)} className="h-16 rounded-2xl bg-accent text-[18px] font-black text-white active:scale-[.98]">{t(changing ? "✓ Go on changing" : "✓ Keep the cart")}</button>
            <button type="button" onClick={() => { setClearing(false); onStartAgain(); }} className="h-16 rounded-2xl bg-stop text-[18px] font-black text-white active:scale-[.98]">{t(changing ? "✕ Leave as it was" : "✕ Start again")}</button>
          </div>
        </Sheet>
      )}
      {weighOrder && <SimpleWeighSheet order={weighOrder} onClose={() => setWeighOrder(null)} onAllDone={(o) => { setWeighOrder(null); onCollectOrder(o); }} />}
      {guide && <SimpleGuide onClose={closeGuide} onPractice={startPractice} orders={!!orderMode} register={register != null || registerClosed} />}
      {discFor === "bill" && lines.length > 0 && <SimpleDiscountSheet discount={discount} sym={sym} onClose={() => setDiscFor(null)} />}
      {discFor === "line" && editingLine && <SimpleDiscountSheet discount={lineDiscount(editingLine)} item={editingLine} sym={sym} onClose={() => setDiscFor(null)} />}
      {editingLine && discFor !== "line" && (
        <QtySheet
          line={editingLine}
          sym={sym}
          canEditPrice={canEditPrice}
          startOnPrice={prefs.startOnPrice}
          listPrice={listPriceOf?.(editingLine)}
          onChange={(qty) => setLine(editingLine.key, { qtyText: undefined, quantity: qty })}
          onPrice={(unitPrice) => setLine(editingLine.key, { unitPrice })}
          discount={lineDiscount(editingLine)}
          onDiscount={() => setDiscFor("line")}
          onRemove={() => remove(editingLine)}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
