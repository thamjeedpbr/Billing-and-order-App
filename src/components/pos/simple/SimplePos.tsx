"use client";
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type Decimal from "decimal.js";
import { fmt } from "@/components/documents/money";
import { setDeviceUiMode } from "../ui-mode";
import { setDevicePref, TEXT_ZOOM, type DevicePrefs, type TextSize } from "../device-prefs";
import { LANGS, useT } from "@/lib/i18n";
import { SimpleCatalog } from "./SimpleCatalog";
import { SimpleCart, type Ghost } from "./SimpleCart";
import { QtySheet } from "./QtySheet";
import { SimpleOrders, isReadyOrder, itemLines, when } from "./SimpleOrders";
import { SimpleGuide } from "./SimpleGuide";
import { SimpleOpenRegister, SimpleCloseRegister, SimpleRegisterReport } from "./SimpleRegisterSheet";
import { SimpleMoneySheet } from "./SimpleMoneySheet";
import { SimpleWeighSheet } from "./SimpleWeighSheet";
import { SimpleExpenseSheet } from "./SimpleExpenseSheet";
import { SimplePurchaseSheet } from "./SimplePurchaseSheet";
import { SimpleMakeSheet } from "./SimpleMakeSheet";
import { Sheet } from "../Sheet";
import { Icon } from "@/components/shell/icons";
import { toast } from "@/components/ui/toast";
import { useCanAutoPrint } from "../receipt-print";
import type { Catalog, Customer, Item, Line, Parked, Pending } from "../types";

export type SimpleTab = "orders" | "sell" | "more";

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
  screens = [],
  sym,
  locationName,
  register,
  locationId,
  canRegister,
  canMoney = { receive: false, pay: false, addCustomer: false },
  prefs,
  catalog,
  items,
  searching,
  cat,
  setCat,
  q,
  setQ,
  searchRef,
  onSearchEnter,
  variantsOf,
  priceOf,
  add,
  onPickVariant,
  lines,
  setLines,
  setLine,
  customer,
  total,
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
  onCollectOrder,
  onDeliverOrder,
  onCancelOrder,
  onResumeParked,
  practice,
  canWeigh = false,
  registerClosed = false,
}: {
  /** The user's POS screen is set for them (Settings › Users): no "use the classic screen" here. */
  uiLocked?: boolean;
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
  canMoney?: { receive: boolean; pay: boolean; expense?: boolean; addCustomer?: boolean; addExpenseHead?: boolean; purchase?: boolean; purchasePay?: boolean; addSupplier?: boolean; addProduct?: boolean; attachBill?: boolean; makeStock?: boolean };
  /** Language, text size, sounds for this device (More tab). */
  prefs: DevicePrefs;
  catalog: Catalog;
  items: Item[];
  searching?: boolean;
  cat: number | null | "featured";
  setCat: (c: number | null | "featured") => void;
  q: string;
  setQ: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  onSearchEnter: (scanned?: string) => void;
  variantsOf: Map<number, Item[]>;
  priceOf: (i: Item) => number;
  add: (i: Item, qty?: number) => void;
  /** A tile with variants was tapped: open the picker for it. */
  onPickVariant: (i: Item) => void;
  lines: Line[];
  setLines: (f: (ls: Line[]) => Line[]) => void;
  setLine: (key: string, patch: Partial<Line>) => void;
  customer: Customer | null;
  total: Decimal;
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
  /** Collect the balance for an order (opens the collect sheet). */
  onCollectOrder: (o: Pending[number]) => void;
  /** Hand over an order that is already billed. */
  onDeliverOrder: (o: Pending[number]) => void;
  /** Cancel with the reason the ORDERS sheet collected. */
  onCancelOrder: (o: Pending[number], reason: string) => void;
  onResumeParked: (id: number) => void;
  /** Practice mode is on: banner, and nothing is saved. */
  practice: boolean;
  /** kitchen.confirm_from_counter: Weigh on the ORDERS cards (the counter types the weight for a printer-only kitchen). */
  canWeigh?: boolean;
  /** Bills need an open cash register and this cashier has none: PAY becomes "Open the cash register". */
  registerClosed?: boolean;
}) {
  const router = useRouter();
  const t = useT();
  // Simple mode always groups variants under their core tile (the picker handles the choice); the Classic
  // "Separate" preference on this device does not apply here.
  // every kept bill, not only the newest ones loaded (sales.ts parkedSales)
  const keptTotal = Math.max(parkedList[0]?.total ?? 0, parkedList.length);
  const shownIds = new Set(items.map((i) => i.variationId));
  const tiles = items.filter((i) => !i.baseVariationId || !shownIds.has(i.baseVariationId));
  const readyCount = ordersList.filter(isReadyOrder).length;
  // open on ORDERS when a token is already waiting to be collected (docs/22 §4.1)
  const [tab, setTab] = useState<SimpleTab>(() => (readyCount > 0 ? "orders" : "sell"));
  const [editing, setEditing] = useState<string | null>(null); // cart line key in the quantity sheet
  // the five-step walkthrough: once per device, again from More
  const [guide, setGuide] = useState(!prefs.guideSeen);
  const [keptOpen, setKeptOpen] = useState(false);
  const [moneySheet, setMoneySheet] = useState<"in" | "out" | "expense" | "purchase" | "make" | null>(null);
  const [registerSheet, setRegisterSheet] = useState(false); // open / close the cash register from More // bills kept for later, from the chip on SELL
  const [weighOrder, setWeighOrder] = useState<Pending[number] | null>(null); // ORDERS → Weigh: the counter confirms the kitchen weights
  const [clearing, setClearing] = useState(false); // "Start again?" — a big red / green pair, not a text dialog (docs/22 §4.5)
  const [closedReport, setClosedReport] = useState<number | null>(null); // the day report shown right after closing the register
  const canAutoPrint = useCanAutoPrint(); // not the Android app: the switch would do nothing there
  const openRegister = () => (canRegister.open ? setRegisterSheet(true) : toast(t("Ask the manager to open the cash register"), "error"));
  const closeGuide = () => { setDevicePref("guide", "1"); setGuide(false); };
  const startPractice = () => { setDevicePref("guide", "1"); setDevicePref("practice", "1"); setGuide(false); router.refresh(); };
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

  const switchToClassic = () => { setDeviceUiMode("classic"); router.refresh(); };
  const pref = (name: Parameters<typeof setDevicePref>[0], value: string) => { setDevicePref(name, value); router.refresh(); };
  const chip = (active: boolean) => `h-12 rounded-full px-5 text-[16px] font-semibold active:scale-95 ${active ? "bg-brand text-white" : "bg-white ring-1 ring-line"}`;
  const toggle = (on: boolean) => `flex h-12 min-w-[88px] items-center justify-center rounded-full text-[16px] font-bold ${on ? "bg-accent text-white" : "bg-line-soft text-ink-soft"}`;

  const tabBtn = (t: SimpleTab, label: string, badge?: number) => (
    <button
      type="button"
      onClick={() => setTab(t)}
      aria-current={tab === t ? "page" : undefined}
      className={`relative flex h-16 flex-1 items-center justify-center gap-2 whitespace-nowrap px-1 text-[17px] font-bold tracking-wide transition max-sm:gap-1 max-sm:text-[14px] max-sm:tracking-normal ${tab === t ? "bg-brand text-white" : "text-ink-soft active:bg-zebra"}`}
    >
      {label}
      {badge != null && badge > 0 && (
        <span className={`rounded-full px-2.5 py-0.5 text-[14px] font-black ${tab === t ? "bg-white text-brand" : t === "orders" && readyCount > 0 ? "animate-pulse bg-accent text-white" : "bg-line-soft text-ink"}`}>{badge}</span>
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
            <div className="flex min-w-0 flex-1 flex-col">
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
              items={tiles}
              searching={searching}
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
              inCart={inCart}
            />
            {lines.length > 0 && (
              <div className="flex shrink-0 items-center gap-2 border-t border-line bg-brand p-2 pl-4 text-white md:hidden">
                <button type="button" onClick={() => setCartOpen(true)} className="flex min-w-0 flex-1 flex-col items-start text-left">
                  <span className="text-[13px] text-white/80">▲ {lines.length === 1 ? t("1 item · tap to see") : t("{n} items · tap to see", { n: lines.length })}</span>
                  <span className="text-[24px] font-black leading-tight tabular-nums">{fmt(total, sym)}</span>
                </button>
                {registerClosed && !isKitchenCart ? (
                  <button type="button" onClick={openRegister} className="h-14 max-w-[46%] shrink-0 rounded-xl bg-white px-3 text-[14px] font-bold leading-tight text-stop active:scale-[.97]">{t("Open the cash register")}</button>
                ) : (
                <button type="button" disabled={busy} onClick={isKitchenCart ? onSend : onPay} className="h-14 shrink-0 rounded-xl bg-white px-5 text-[18px] font-black text-brand active:scale-[.97] disabled:opacity-50">
                  {isKitchenCart ? (isFuture ? t("BOOK") : t("✂ SEND")) : t("PAY")}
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
              total={total}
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
              keptCount={keptTotal}
              onKept={() => setKeptOpen(true)}
              registerClosed={registerClosed}
              onOpenRegister={openRegister}
            />
            </div>
          </>
        )}
        {tab === "orders" && (
          <SimpleOrders sym={sym} orders={ordersList} parked={parkedList} busy={busy} onCollect={onCollectOrder} onDeliver={onDeliverOrder} onCancel={onCancelOrder} onResumeParked={(id) => { onResumeParked(id); setTab("sell"); }} canWeigh={canWeigh && !practice} onWeigh={setWeighOrder} />
        )}
        {tab === "more" && (
          <section className="flex-1 overflow-auto p-5">
            <h2 className="mb-4 text-[22px] font-bold">{locationName}</h2>
            <div className="grid gap-4 md:grid-cols-2 md:items-start">
              <div className="grid gap-3">
              {(register ? canRegister.close : canRegister.open) ? (
                <button type="button" onClick={() => setRegisterSheet(true)} className="flex min-h-[72px] items-center justify-between rounded-2xl bg-white px-5 text-left ring-1 ring-line active:bg-zebra">
                  <span>
                    <span className="block text-[18px] font-semibold">{register ? t("Cash register is open") : t("Cash register is closed")}</span>
                    <span className="block text-[14px] text-ink-soft">{register ? t("{n} bills today · {cash} in the drawer", { n: register.sales, cash: fmt(register.cash, sym) }) : t("Open it before you start the day")}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    <span className={`rounded-full px-4 py-2 text-[15px] font-bold ${register ? "bg-white text-stop ring-1 ring-line" : "bg-accent text-white"}`}>{register ? t("Close") : t("Open")}</span>
                    <span className={`h-4 w-4 rounded-full ${register ? "bg-accent" : "bg-stop"}`} />
                  </span>
                </button>
              ) : (
              <Link href="/register" className="flex min-h-[72px] items-center justify-between rounded-2xl bg-white px-5 ring-1 ring-line active:bg-zebra">
                <span>
                  <span className="block text-[18px] font-semibold">{register ? t("Cash register is open") : t("Cash register is closed")}</span>
                  <span className="block text-[14px] text-ink-soft">{register ? t("{n} bills today · {cash} in the drawer", { n: register.sales, cash: fmt(register.cash, sym) }) : t("Open it before you start the day")}</span>
                </span>
                <span className={`h-4 w-4 rounded-full ${register ? "bg-accent" : "bg-stop"}`} />
              </Link>
              )}
              {(canMoney.receive || canMoney.pay || canMoney.expense || canMoney.purchase || canMoney.makeStock) && (
                <div className={`grid gap-3 ${["grid-cols-1", "grid-cols-2", "grid-cols-3", "grid-cols-2", "grid-cols-3"][[canMoney.receive, canMoney.pay, canMoney.expense, canMoney.purchase, canMoney.makeStock].filter(Boolean).length - 1]}`}>
                  {canMoney.receive && (
                    <button type="button" onClick={() => setMoneySheet("in")} className="flex min-h-[88px] flex-col items-center justify-center rounded-2xl bg-white px-3 py-3 text-center ring-1 ring-line active:bg-brand-soft">
                      <span className="text-[26px] leading-none text-brand">↙</span>
                      <span className="mt-1 block text-[18px] font-semibold">{t("Receive money")}</span>
                      <span className="block text-[13px] text-ink-soft">{t("Customer pays dues")}</span>
                    </button>
                  )}
                  {canMoney.pay && (
                    <button type="button" onClick={() => setMoneySheet("out")} className="flex min-h-[88px] flex-col items-center justify-center rounded-2xl bg-white px-3 py-3 text-center ring-1 ring-line active:bg-brand-soft">
                      <span className="text-[26px] leading-none text-brand">↗</span>
                      <span className="mt-1 block text-[18px] font-semibold">{t("Pay money")}</span>
                      <span className="block text-[13px] text-ink-soft">{t("Supplier, expense or salary")}</span>
                    </button>
                  )}
                  {canMoney.expense && (
                    <button type="button" onClick={() => setMoneySheet("expense")} className="flex min-h-[88px] flex-col items-center justify-center rounded-2xl bg-white px-3 py-3 text-center ring-1 ring-line active:bg-brand-soft">
                      <span className="text-[26px] leading-none text-brand">🧾</span>
                      <span className="mt-1 block text-[18px] font-semibold">{t("Add expense")}</span>
                      <span className="block text-[13px] text-ink-soft">{t("Tea, transport, rent…")}</span>
                    </button>
                  )}
                  {canMoney.purchase && (
                    <button type="button" onClick={() => setMoneySheet("purchase")} className="flex min-h-[88px] flex-col items-center justify-center rounded-2xl bg-white px-3 py-3 text-center ring-1 ring-line active:bg-brand-soft">
                      <span className="text-[26px] leading-none text-brand">📦</span>
                      <span className="mt-1 block text-[18px] font-semibold">{t("Buy stock")}</span>
                      <span className="block text-[13px] text-ink-soft">{t("From a supplier")}</span>
                    </button>
                  )}
                  {canMoney.makeStock && (
                    <button type="button" onClick={() => setMoneySheet("make")} className="flex min-h-[88px] flex-col items-center justify-center rounded-2xl bg-white px-3 py-3 text-center ring-1 ring-line active:bg-brand-soft">
                      <span className="text-[26px] leading-none text-brand">🔪</span>
                      <span className="mt-1 block text-[18px] font-semibold">{t("Make stock")}</span>
                      <span className="block text-[13px] text-ink-soft">{t("Cut, mix or pack")}</span>
                    </button>
                  )}
                </div>
              )}
              <button type="button" onClick={() => setGuide(true)} className="flex min-h-[72px] items-center justify-between rounded-2xl bg-white px-5 text-left ring-1 ring-line active:bg-zebra">
                <span>
                  <span className="block text-[18px] font-semibold">{t("Show me how")}</span>
                  <span className="block text-[14px] text-ink-soft">{t("The five steps of a sale, one screen each")}</span>
                </span>
                <span className="text-[28px]">🎬</span>
              </button>
              <div className="flex items-center justify-between gap-4 rounded-2xl bg-white px-5 py-4 ring-1 ring-line">
                <span>
                  <span className="block text-[18px] font-semibold">{t("Practice mode")}</span>
                  <span className="block text-[14px] text-ink-soft">{t("Try selling without saving anything — no bills, no stock, no money")}</span>
                </span>
                <button type="button" onClick={() => pref("practice", practice ? "0" : "1")} className={toggle(practice)} aria-pressed={practice}>{practice ? t("On") : t("Off")}</button>
              </div>
              {!uiLocked && (
              <button type="button" onClick={switchToClassic} className="flex min-h-[72px] items-center justify-between rounded-2xl bg-white px-5 text-left ring-1 ring-line active:bg-zebra">
                <span>
                  <span className="block text-[18px] font-semibold">{t("Use the classic screen on this device")}</span>
                  <span className="block text-[14px] text-ink-soft">{t("Dense layout with keyboard hotkeys. Switch back any time from its top bar.")}</span>
                </span>
                <span className="text-[22px] text-ink-soft">›</span>
              </button>
              )}
              {screens.length > 0 && (
                <div className="rounded-2xl bg-white px-5 py-4 ring-1 ring-line">
                  <div className="text-[18px] font-semibold">{t("Other screens")}</div>
                  <div className="mb-3 text-[14px] text-ink-soft">{t("Each one has a Back to POS button at the top")}</div>
                  <div className="grid grid-cols-2 gap-2">
                    {screens.map((s) => (
                      <Link key={s.href} href={s.href} className="flex min-h-[56px] items-center gap-2 rounded-xl px-3 text-[16px] font-semibold ring-1 ring-line active:bg-brand-soft">
                        <Icon name={s.icon} className="h-5 w-5 shrink-0 text-brand" /><span className="min-w-0 leading-tight">{t(s.label)}</span>
                      </Link>
                    ))}
                  </div>
                </div>
              )}
              <a href="/logout" className="flex min-h-[64px] items-center rounded-2xl bg-white px-5 text-[18px] font-semibold text-ink ring-1 ring-line active:bg-zebra">{t("Sign out")}</a>
              </div>
              <div className="grid gap-3">
              <div className="rounded-2xl bg-white px-5 py-4 ring-1 ring-line">
                <div className="mb-2 text-[18px] font-semibold">{t("Language")}</div>
                <div className="flex flex-wrap gap-2">
                  {LANGS.map((l) => <button key={l.code} type="button" onClick={() => pref("lang", l.code)} className={chip(prefs.lang === l.code)}>{l.label}</button>)}
                </div>
              </div>
              <div className="rounded-2xl bg-white px-5 py-4 ring-1 ring-line">
                <div className="mb-2 text-[18px] font-semibold">{t("Text size")}</div>
                <div className="flex flex-wrap gap-2">
                  {(["normal", "large", "xl"] as TextSize[]).map((sz) => (
                    <button key={sz} type="button" onClick={() => pref("textSize", sz)} className={chip(prefs.textSize === sz)} style={{ fontSize: `${16 * TEXT_ZOOM[sz]}px` }}>{sz === "normal" ? t("Normal") : sz === "large" ? t("Large") : t("Extra large")}</button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between gap-4 rounded-2xl bg-white px-5 py-4 ring-1 ring-line">
                <span>
                  <span className="block text-[18px] font-semibold">{t("Sounds")}</span>
                  <span className="block text-[14px] text-ink-soft">{t("A tick when an item is added and a chime when a token is ready")}</span>
                </span>
                <button type="button" onClick={() => pref("sound", prefs.sound ? "0" : "1")} className={toggle(prefs.sound)} aria-pressed={prefs.sound}>{prefs.sound ? t("On") : t("Off")}</button>
              </div>
              <div className="flex items-center justify-between gap-4 rounded-2xl bg-white px-5 py-4 ring-1 ring-line">
                <span>
                  <span className="block text-[18px] font-semibold">{t("Speak the total")}</span>
                  <span className="block text-[14px] text-ink-soft">{t("After each bill the tablet says the change or the total out loud")}</span>
                </span>
                <button type="button" onClick={() => pref("speak", prefs.speak ? "0" : "1")} className={toggle(prefs.speak)} aria-pressed={prefs.speak}>{prefs.speak ? t("On") : t("Off")}</button>
              </div>
              {canAutoPrint && (
              <div className="flex items-center justify-between gap-4 rounded-2xl bg-white px-5 py-4 ring-1 ring-line">
                <span>
                  <span className="block text-[18px] font-semibold">{t("Print the receipt")}</span>
                  <span className="block text-[14px] text-ink-soft">{t("After each bill the receipt prints by itself")}</span>
                </span>
                <button type="button" onClick={() => pref("print", prefs.print ? "0" : "1")} className={toggle(prefs.print)} aria-pressed={prefs.print}>{prefs.print ? t("On") : t("Off")}</button>
              </div>
              )}
              </div>
            </div>
          </section>
        )}
      </div>
      <nav className="grid shrink-0 grid-cols-3 border-t-2 border-line bg-white">
        {tabBtn("orders", `🧾 ${t("ORDERS")}`, ordersList.length)}
        {tabBtn("sell", `🛒 ${t("SELL")}`, lines.length)}
        {tabBtn("more", `☰ ${t("MORE")}`)}
      </nav>
      {moneySheet === "expense" && <SimpleExpenseSheet sym={sym} locationId={locationId} methods={catalog.methods} accounts={catalog.accounts} canAddHead={canMoney.addExpenseHead === true} canAddCustomer={canMoney.addCustomer === true} onClose={() => setMoneySheet(null)} />}
      {moneySheet === "purchase" && <SimplePurchaseSheet sym={sym} locationId={locationId} methods={catalog.methods} accounts={catalog.accounts} canPay={canMoney.purchasePay === true} canAddSupplier={canMoney.addSupplier === true} canAddProduct={canMoney.addProduct === true} canAttachBill={canMoney.attachBill === true} onClose={() => setMoneySheet(null)} />}
      {moneySheet === "make" && <SimpleMakeSheet locationId={locationId} practice={practice} onClose={() => setMoneySheet(null)} />}
      {(moneySheet === "in" || moneySheet === "out") && <SimpleMoneySheet direction={moneySheet} sym={sym} locationId={locationId} methods={catalog.methods} accounts={catalog.accounts} canAddCustomer={canMoney.addCustomer === true} onClose={() => setMoneySheet(null)} />}
      {closedReport != null && <SimpleRegisterReport registerId={closedReport} sym={sym} onClose={() => setClosedReport(null)} />}
      {registerSheet && (register ? <SimpleCloseRegister register={register} sym={sym} onClose={() => setRegisterSheet(false)} onClosed={(id) => { setRegisterSheet(false); setClosedReport(id); }} /> : <SimpleOpenRegister locationId={locationId} sym={sym} onClose={() => setRegisterSheet(false)} />)}
      {keptOpen && (
        <Sheet title={`${t("Kept for later")} · ${keptTotal}`} onClose={() => setKeptOpen(false)} width="w-[560px]" zIndex="z-[160]">
          <div className="grid gap-3">
            {parkedList.map((p) => (
              <button key={p.id} type="button" onClick={() => { setKeptOpen(false); onResumeParked(p.id); }} className="flex min-h-[72px] items-start justify-between gap-3 rounded-2xl border-2 border-line bg-white px-4 py-3 text-left active:bg-brand-soft">
                <span className="min-w-0">
                  <span className="block text-[17px] font-semibold">{p.customer ?? t("Walk-in")}</span>
                  {p.itemsSummary && <span className="block text-[14px] leading-snug text-ink">{itemLines(p.itemsSummary, 3).map((line, i) => <span key={i} className={`block ${line.startsWith("+") ? "text-ink-soft" : ""}`}>{line.startsWith("+") ? t("{n} more", { n: line.slice(1) }) : `• ${line}`}</span>)}</span>}
                  <span className="block text-[13px] font-semibold text-ink-soft">🕒 {when(p.createdAt, t)}</span>
                </span>
                <span className="shrink-0 text-[19px] font-bold tabular-nums">{fmt(p.grandTotal, sym)}</span>
              </button>
            ))}
            {parkedList.length === 0 && <p className="py-6 text-center text-[16px] text-ink-soft">{t("Nothing kept for later")}</p>}
            {keptTotal > parkedList.length && <p className="text-center text-[14px] text-ink-soft">{t("The newest {n} of {total}", { n: parkedList.length, total: keptTotal })}</p>}
          </div>
        </Sheet>
      )}
      {clearing && (
        <Sheet title={t("Start again?")} onClose={() => setClearing(false)} width="w-[460px]" zIndex="z-[170]">
          <div className="mb-4 flex items-center gap-4">
            <span className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-stop-soft text-[34px]">🗑</span>
            <p className="text-[17px] leading-snug">{t("Everything in the cart is removed.")} {lines.length === 1 ? t("1 item") : t("{n} items", { n: lines.length })} · <b className="tabular-nums">{fmt(total, sym)}</b></p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={() => setClearing(false)} className="h-16 rounded-2xl bg-accent text-[18px] font-black text-white active:scale-[.98]">{t("✓ Keep the cart")}</button>
            <button type="button" onClick={() => { setClearing(false); onStartAgain(); }} className="h-16 rounded-2xl bg-stop text-[18px] font-black text-white active:scale-[.98]">{t("✕ Start again")}</button>
          </div>
        </Sheet>
      )}
      {weighOrder && <SimpleWeighSheet order={weighOrder} onClose={() => setWeighOrder(null)} onAllDone={(o) => { setWeighOrder(null); onCollectOrder(o); }} />}
      {guide && <SimpleGuide onClose={closeGuide} onPractice={startPractice} />}
      {editingLine && (
        <QtySheet
          line={editingLine}
          sym={sym}
          onChange={(qty) => setLine(editingLine.key, { qtyText: undefined, quantity: qty })}
          onRemove={() => remove(editingLine)}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
