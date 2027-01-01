"use client";
import { branchRepick, payChoices } from "@/lib/payments/branch-accounts";
import { positionIfAllowed } from "@/lib/geo";
import { keepFields } from "@/lib/keep-form";
import { useActionState, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { onPhone } from "@/lib/phone-sale";
import { itemName } from "@/lib/format";
import type { SaleUiSettings } from "@/lib/sale-settings";
import Decimal from "decimal.js";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { saleFormAction } from "@/lib/services/sales";
import { Alert, Button, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection, Steps } from "@/components/ui/EditorLayout";
import { useMinimisable } from "@/components/ui/useMinimisable";
import { Icon } from "@/components/shell/icons";
import { toast } from "@/components/ui/toast";
import type { PickedVariation } from "@/components/documents/ProductPicker";
import { LineGrid } from "@/components/documents/LineGrid";
import { fmt, totalsMath, type EditLine } from "@/components/documents/money";
import type { CustomerOption } from "@/lib/services/sale-options";
import { CustomerPicker } from "./CustomerPicker";
import type { PaymentMethodOption, PaymentAccountOption } from "@/components/payments/CollectPaymentModal";
import { PointsRow, pointsProblem, pointsWorth, usePointsOffer } from "@/components/loyalty/UsePoints";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { customerWallet } from "@/lib/services/sales";
import { openSalePrint } from "@/lib/print-sale";
import { useNow } from "@/components/ui/useNow";
import { DEFAULT_ACCEPT } from "@/lib/order-alerts";

const noSubscribe = () => () => {};
type Opt = { id: number; name: string };
export type SaleInitial = {
  id: number;
  subType?: string | null;
  source?: string | null;
  contactId: number | null;
  locationId: number | null;
  priceGroupId: number | null;
  docDate: string;
  referenceNo: string | null;
  notes: string | null;
  /** modules/commissions.md: the sales agent picked on the bill */
  commissionAgentId?: number | null;
  discountType: string | null;
  discountValue: string;
  shippingCharges: string;
  otherCharges: Array<{ label: string; amount: string }>;
  lines: EditLine[];
};

/** Van sales: the round this bill is being raised on, carried through to documents.lane_id / trip_id. */
export type LaneStamp = { laneId: number; tripId: number | null; laneName: string; contactName: string | null };

type PayMode = "full" | "credit" | "custom" | "multi";
type OrderType = "takeaway" | "delivery" | "dine_in";
type Charge = { label: string; amount: string };

/** Everything the dock keeps when the screen is minimised, so it comes back exactly as it was (useMinimisable). */
export type SaleDockState = {
  lines: EditLine[];
  asOrder: boolean; orderDate: string; orderTime: string; orderType: OrderType;
  contactId: string;
  discountType: string; discountValue: string; shipping: string; other: Charge[];
  payMode: PayMode; payMethodId: string; payAccountId: string; customPayAmount: string; payReferenceNo: string;
  multiPayments: SplitLine[]; useWallet: boolean; tendered: string; usePoints?: { contactId: string; points: string } | null;
  notes: string; referenceNo: string; locationId: string; docDate: string; priceGroup: string;
  showCharges: boolean; showMore: boolean;
};

export function SaleForm({
  initial,
  customers,
  locations,
  taxCats,
  methods: allMethods,
  accounts: allAccounts,
  priceGroups,
  defaultLocationId,
  walkInId,
  sym,
  lane = null,
  prefillContactId = null,
  scanFirst = null,
  editFinal = null,
  ui,
  startAsOrder = false,
  agents = [],
  perms = { price: true, discount: true, date: true, batch: false },
}: {
  /** what this user may change: line rates, discounts, the bill date (the server checks the same keys) */
  perms?: { price: boolean; discount: boolean; date: boolean; batch?: boolean; /** product.create: Scan to add */ addProduct?: boolean };
  initial: SaleInitial | null;
  customers: CustomerOption[];
  locations: Opt[];
  taxCats: Array<Opt & { rate: number }>;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  priceGroups: Opt[];
  defaultLocationId: number | null;
  walkInId: number | null;
  sym: string;
  lane?: LaneStamp | null;
  prefillContactId?: number | null;
  /** an IMEI / serial put on the bill as it opens (a used device's Sell, on phones) */
  scanFirst?: string | null;
  /**
   * Editing an already-billed invoice: same number, stock re-posted, payments kept (any excess becomes the customer's
   * advance). No payment section; customer and location are locked because the payments belong to them.
   */
  editFinal?: { docNo: string | null; paid: string; walkIn: boolean } | null;
  /** Settings → Business profile → Sale screen: visible columns and default discount types. */
  ui: SaleUiSettings;
  /** Open in "Take order" mode (from the orders board: /sales/new?order=1). */
  startAsOrder?: boolean;
  /** Sales agents who can earn the commission on this bill (empty = the biller earns; services/commissions.ts agentOptions). */
  agents?: Opt[];
}) {
  const id = initial?.id ?? null;
  const [state, formAction, pending] = useActionState(saleFormAction.bind(null, id), null);
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();

  const [lines, setLines] = useState<EditLine[]>(() =>
    (initial?.lines ?? []).map((l) => (l.discountType && Number(l.discountValue) > 0) || !ui.columns.discount ? l : { ...l, discountType: ui.lineDiscount })
  );
  // "Take order": the same cart becomes a sales order for a delivery date instead of an invoice now (new sales only)
  const canOrder = !editFinal && !initial?.id;
  const [asOrder, setAsOrder] = useState(canOrder && startAsOrder);
  const [pickedDate, setOrderDate] = useState<string | null>(null);
  const [pickedTime, setOrderTime] = useState<string | null>(null);
  const [orderType, setOrderType] = useState<OrderType>("takeaway");
  const phone = useSyncExternalStore(noSubscribe, onPhone, () => false);
  const now = useNow(); // render stays pure: the clock is state, refreshed every minute
  // Orders › + on a phone: an order wanted now (today, no advance) until something else is picked; elsewhere tomorrow
  const wantedNow = phone && startAsOrder;
  const soon = new Date(now + DEFAULT_ACCEPT.minutes * 60_000), tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const orderDate = pickedDate ?? localYmd(wantedNow ? soon : tomorrow);
  const orderTime = pickedTime ?? (orderDate === localYmd(soon) ? `${String(soon.getHours()).padStart(2, "0")}:${String(soon.getMinutes()).padStart(2, "0")}` : "10:00");
  const orderAt = new Date(`${orderDate}T${orderTime || "10:00"}`);
  const orderPast = asOrder && orderAt.getTime() < now - 15 * 60000;
  // columns chosen in Settings → Sale screen; a custom item has no list price, so its price column always shows
  const col = { ...ui.columns, unit_price: ui.columns.unit_price || lines.some((l) => l.isCustom || l.variationId === 0) };
  const [custList, setCustList] = useState<CustomerOption[]>(customers);
  const [contactId, setContactId] = useState<string>(
    // A sale started from a lane stop opens on that shop, not on walk-in.
    initial?.contactId ? String(initial.contactId) : prefillContactId ? String(prefillContactId) : walkInId ? String(walkInId) : ""
  );
  // bill discount type a new invoice starts with comes from Settings → Sale screen
  // a saved discount keeps its type; no discount yet (new or saved without one) starts on the default
  const [discountType, setDiscountType] = useState<string>(initial?.discountType && Number(initial.discountValue) > 0 ? initial.discountType : ui.billDiscount);
  const [discountValue, setDiscountValue] = useState(initial ? String(Number(initial.discountValue || 0)) : "0");
  const [shipping, setShipping] = useState(String(Number(initial?.shippingCharges ?? 0)));
  const [other, setOther] = useState<Charge[]>((initial?.otherCharges ?? []).map((c) => ({ ...c, amount: String(Number(c.amount || 0)) })));
  // delivery / other charges stay folded until one is used
  const [showCharges, setShowCharges] = useState(() => Number(initial?.shippingCharges ?? 0) !== 0 || (initial?.otherCharges?.length ?? 0) > 0);
  const [showMore, setShowMore] = useState(false);

  // Fields that used to be plain inputs are state now, so the dock can save and restore them.
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [referenceNo, setReferenceNo] = useState(initial?.referenceNo ?? "");
  // controlled now (the dock saves it); with no default the first location is picked, as the browser used to do
  const [locationId, setLocationId] = useState<string>(String(initial?.locationId ?? defaultLocationId ?? locations[0]?.id ?? ""));
  const [docDate, setDocDate] = useState(() => initial?.docDate ?? new Date().toISOString().slice(0, 10));

  // Submit status: 'draft' or 'final'; "Save and print" opens the print view once the invoice is saved
  const [submitStatus, setSubmitStatus] = useState<"draft" | "final">("final");
  const [printAfter, setPrintAfter] = useState(true);

  // Payment mode: 'full' (immediate full payment), 'credit' (0 payment, pay later), 'custom' (partial payment), 'multi' (split payments)
  // "Pay later" is the credit choice, so the method row only lists the methods that move money.
  // a branch with its own payment accounts shows only its ways of paying
  const { methods, accounts } = useMemo(() => payChoices(allMethods, allAccounts, Number(locationId) || null), [allMethods, allAccounts, locationId]);
  const payMethods = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  const [pickedPay, setPayMode] = useState<PayMode | null>(null);
  const payMode: PayMode = pickedPay ?? (wantedNow && asOrder ? "credit" : "full");
  const [payMethodId, setPayMethodId] = useState<string>(() => { const m = payMethods[0] ?? methods[0]; return m ? String(m.id) : ""; });
  const [payAccountId, setPayAccountId] = useState<string>(() => { const own = branchRepick(payMethods, null)?.accountId ?? accounts[0]?.id; return own ? String(own) : ""; });
  const [customPayAmount, setCustomPayAmount] = useState<string>("");
  const [payReferenceNo, setPayReferenceNo] = useState<string>("");
  const [multiPayments, setMultiPayments] = useState<SplitLine[]>([]);
  // cash counted at the counter: screen-only, works out the change to give back (not posted)
  const [tendered, setTendered] = useState("");

  const t = totalsMath(lines, { discountType, discountValue, shippingCharges: shipping, other });
  const grandTotalNumber = t.grand.toNumber();

  const selectedCustomer = useMemo(
    () => custList.find((c) => String(c.id) === contactId) ?? null,
    [custList, contactId]
  );
  const isWalkIn = selectedCustomer?.isDefault ?? false;
  // Wallet (customer advances): used first by default; the payment options below settle what is left.
  const [wallet, setWallet] = useState<{ contactId: number; avail: number } | null>(null);
  const [saleGeo, setSaleGeo] = useState<{ lat: number; lng: number } | null>(null);
  useEffect(() => { if (lane && !id) positionIfAllowed().then((p) => p && setSaleGeo(p)); }, [lane, id]);
  const [useWallet, setUseWallet] = useState(true);
  const walletCustomerId = !editFinal && !asOrder && selectedCustomer && !isWalkIn ? Number(selectedCustomer.id) : null;
  useEffect(() => {
    if (!walletCustomerId) return;
    let live = true;
    customerWallet(walletCustomerId).then((v) => { if (live) setWallet({ contactId: walletCustomerId, avail: Number(v) }); }).catch(() => {});
    return () => { live = false; };
  }, [walletCustomerId]);
  const walletAvail = wallet && wallet.contactId === walletCustomerId ? wallet.avail : 0;
  // editing a billed invoice: only a walk-in bill may move onto a customer's account
  const lockCustomer = !!editFinal && !editFinal.walkIn;

  const multiPaidSum = useMemo(() => multiPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0), [multiPayments]);

  const walletUse = useWallet && walletAvail > 0.005 ? Math.min(walletAvail, grandTotalNumber) : 0;
  // Points: after the wallet, and only when the customer asks for it. The tick belongs to one customer: picking another clears it.
  const offer = usePointsOffer(walletCustomerId ? { billTotal: grandTotalNumber.toFixed(2) } : null, selectedCustomer);
  const [pickedPoints, setUsePoints] = useState<{ contactId: string; points: string } | null>(null);
  const usePoints = offer && pickedPoints?.contactId === contactId ? pickedPoints : null;
  const pointsDue = Decimal.max(new Decimal(grandTotalNumber).minus(walletUse), 0).toFixed(2);
  const pointsBad = !!offer && !!usePoints && pointsProblem(offer, usePoints.points, pointsDue) !== null;
  const pointsUse = offer && usePoints && !pointsBad ? Decimal.min(pointsWorth(offer, usePoints.points), pointsDue).toNumber() : 0;
  const payableNumber = Decimal.max(new Decimal(pointsDue).minus(pointsUse), 0).toNumber(); // what money / credit must cover

  // Effective payment amount
  const actualPayAmount =
    payMode === "credit"
      ? 0
      : payMode === "custom"
      ? Math.max(0, Math.min(Number(customPayAmount || 0), payableNumber))
      : payMode === "multi"
      ? Math.max(0, Math.min(multiPaidSum, payableNumber))
      : Math.max(0, payableNumber);

  const dueAmount = Math.max(0, payableNumber - actualPayAmount);

  const payMethod = methods.find((m) => String(m.id) === payMethodId) ?? null;
  const isCash = payMethod?.kind === "cash" || payMethod?.code === "cash";
  const giveBack = Math.max(0, Number(tendered || 0) - actualPayAmount);

  // editing a billed invoice: the extra over what was paid can be collected right here
  const [collectText, setCollectText] = useState<string | null>(null); // null = collect the whole extra
  const extraDue = editFinal ? Math.max(0, Math.round((grandTotalNumber - Number(editFinal.paid)) * 100) / 100) : 0;
  const collectNow = editFinal ? payMode === "multi" ? Math.min(extraDue, multiPaidSum) : Math.min(extraDue, Math.max(0, Number(collectText ?? extraDue) || 0)) : 0;
  const leftDue = Math.max(0, extraDue - collectNow);
  const editBlocked = !!editFinal && isWalkIn && leftDue > 0.005;

  useEffect(() => {
    if (state?.ok) {
      if (state.data.order) {
        toast(`Order ${state.data.docNo ?? ""} booked`);
        router.push(`/sales/orders/${state.data.id}`);
        return;
      }
      toast(id ? "Bill updated" : `Bill ${state.data.docNo ?? ""} saved`);
      // allowed, but worth knowing: over the credit limit, stock now below zero
      for (const w of "warnings" in state.data && Array.isArray(state.data.warnings) ? state.data.warnings : []) toast(w, "info");
      // "Save and print": the A4 invoice opens in its own window, then the invoice page shows as usual
      if (printAfter && submitStatus === "final") openSalePrint(state.data.id, "a4");
      // Billed from a round: back to the round, on this shop, with the bill a tap away (Quikpair returns to the lane).
      if (lane && !id) {
        const back = lane.tripId ? `/lanes/trips/${lane.tripId}` : `/lanes/${lane.laneId}`;
        router.push(`${back}?focus=${contactId}&bill=${state.data.id}${state.data.docNo ? `&billNo=${encodeURIComponent(state.data.docNo)}` : ""}`);
        return;
      }
      router.push(`/sales/${state.data.id}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, router, id]);

  const err = state && !state.ok ? state.error : null;
  useEffect(() => {
    if (err && err.code !== "VALIDATION") toast(err.message, "error");
  }, [err]);

  // Price group of the bill: new lines take its price; changing it re-prices lines whose rate wasn't changed by hand.
  const [priceGroup, setPriceGroup] = useState<string>(initial?.priceGroupId != null ? String(initial.priceGroupId) : "");
  const listPrice = (gp: Record<string, string> | null | undefined, sell: string | number | null | undefined, group = priceGroup) =>
    String(Number((group && gp?.[group]) || sell || 0));
  const changePriceGroup = (next: string) => {
    setPriceGroup(next);
    setLines((ls) => ls.map((l) => {
      if (!l.groupPrices) return l;
      const base = l.groupPrices[""] ?? l.sellPriceInc;
      const before = listPrice(l.groupPrices, base, priceGroup), after = listPrice(l.groupPrices, base, next);
      return Number(l.unitPrice) === Number(before) ? { ...l, unitPrice: after, sellPriceInc: after } : { ...l, sellPriceInc: after };
    }));
  };

  // Line builders for the grid: a product line (bill's price group decides the rate) or a custom, non-stock line.
  const makeLine = (v: PickedVariation): EditLine => ({
    key: `${v.variationId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    variationId: v.variationId,
    name: itemName(v.name, v.variation),
    sku: v.sku,
    unit: v.unit ?? "",
    quantity: "1",
    unitPrice: listPrice(v.groupPrices, v.sellPriceInc),
    priceMode: "inclusive",
    discountType: col.discount ? ui.lineDiscount : "",
    discountValue: "0",
    taxCategoryId: v.taxCategoryId ? String(v.taxCategoryId) : "",
    taxRate: Number(v.taxRate ?? 0),
    sellPriceInc: listPrice(v.groupPrices, v.sellPriceInc),
    groupPrices: { ...(v.groupPrices ?? {}), "": String(Number(v.sellPriceInc ?? 0)) }, // "" = default price
    note: "",
    trackBatches: !!v.trackBatches,
    trackExpiry: !!v.trackExpiry,
    serialised: !!v.serialised,
    serials: [],
  });
  const makeCustom = (customName: string): EditLine => ({
    key: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    variationId: 0,
    name: customName.trim() || "Custom Item",
    sku: "CUSTOM",
    unit: "pc",
    quantity: "1",
    unitPrice: "0",
    priceMode: "inclusive",
    discountType: col.discount ? ui.lineDiscount : "",
    discountValue: "0",
    taxCategoryId: "",
    taxRate: 0,
    sellPriceInc: "0",
    note: "",
    trackBatches: false,
    trackExpiry: false,
    isCustom: true,
  });

  // ---- the dock: minimise this screen and come back to it later exactly as it was ----
  const title = editFinal ? `Edit bill ${editFinal.docNo ?? ""}`.trim() : id ? "Edit bill" : asOrder ? "Take order" : "New bill";
  const dockHref = useMemo(() => {
    const q = new URLSearchParams(sp.toString()); q.delete("restore");
    if (startAsOrder) q.set("order", "1");
    const s = q.toString();
    return s ? `${path}?${s}` : path;
  }, [sp, path, startAsOrder]);
  const min = useMinimisable<SaleDockState>({
    title, icon: "invoice", href: dockHref,
    subtitle: () => `${selectedCustomer?.name ?? "No customer"}, ${lines.length} item${lines.length === 1 ? "" : "s"}, ${fmt(t.grand, sym)}`,
    getState: () => ({
      lines, asOrder, orderDate, orderTime, orderType, contactId, discountType, discountValue, shipping, other,
      payMode, payMethodId, payAccountId, customPayAmount, payReferenceNo, multiPayments, useWallet, tendered, usePoints,
      notes, referenceNo, locationId, docDate, priceGroup, showCharges, showMore,
    }),
    applyState: (s) => {
      setLines(s.lines); setAsOrder(canOrder && s.asOrder); setOrderDate(s.orderDate); setOrderTime(s.orderTime); setOrderType(s.orderType);
      setContactId(s.contactId); setDiscountType(s.discountType); setDiscountValue(s.discountValue); setShipping(s.shipping); setOther(s.other);
      setPayMode(s.payMode === "multi" && !s.multiPayments.length ? "full" : s.payMode); setPayMethodId(s.payMethodId); setPayAccountId(s.payAccountId); setCustomPayAmount(s.customPayAmount);
      setPayReferenceNo(s.payReferenceNo); setMultiPayments(s.multiPayments); setUseWallet(s.useWallet); setTendered(s.tendered); setUsePoints(s.usePoints ?? null);
      setNotes(s.notes); setReferenceNo(s.referenceNo); setLocationId(s.locationId); setDocDate(s.docDate); setPriceGroup(s.priceGroup);
      setShowCharges(s.showCharges || Number(s.shipping) !== 0 || s.other.length > 0); setShowMore(s.showMore);
    },
  });

  // ---- derived bits for the screen ----
  const paymentChosen = lines.length > 0 && (!!editFinal || payMode === "full" || payMode === "credit" || (payMode === "custom" && customPayAmount !== "") || (payMode === "multi" && multiPayments.length > 0));
  const steps = [
    { label: "Customer", done: contactId !== "" },
    { label: "Items", done: lines.length > 0 },
    { label: asOrder ? "Advance" : "Payment", done: paymentChosen },
  ];
  const priceGroupName = priceGroups.find((g) => String(g.id) === priceGroup)?.name ?? null;
  const locationName = locations.find((l) => String(l.id) === locationId)?.name ?? null;
  const moreOpen = showMore || !!err?.fieldErrors?.locationId;
  // the amounts were entered for the total as it was then: the bill may have changed since
  const splitWrong = payMode === "multi" ? splitProblem(multiPayments, editFinal ? extraDue : payableNumber, sym, { part: asOrder || !isWalkIn }) : null;
  // cash typed in that does not cover the bill: the rest has to be paid another way (or go on account with Part now)
  const cashShort = !editFinal && payMode === "full" && isCash && Number(tendered || 0) > 0 && Number(tendered) < actualPayAmount - 0.005;
  const primaryDisabled = pending || !lines.length || !!splitWrong || cashShort || pointsBad || (asOrder ? orderPast : dueAmount > 0 && isWalkIn);
  const covered = [walletUse > 0 && `${fmt(walletUse, sym)} from the wallet`, pointsUse > 0 && `${fmt(pointsUse, sym)} in points`].filter(Boolean).join(" and ");
  const topMethods = payMethods.slice(0, 3), restMethods = payMethods.slice(3);
  const pickMethod = (v: string) => {
    setPayMethodId(v);
    const m = methods.find((x) => String(x.id) === v);
    if (m?.defaultAccountId) setPayAccountId(String(m.defaultAccountId));
  };
  const pickLocation = (v: string) => {
    setLocationId(v);
    const next = branchRepick(payChoices(allMethods, allAccounts, Number(v) || null).methods.filter((m) => m.kind !== "credit" && m.code !== "credit"), payMethodId);
    if (!next) return;
    setPayMethodId(next.method ? String(next.method.id) : ""); setPayAccountId(next.accountId ? String(next.accountId) : "");
    if (payMode === "multi") setPayMode("full");
    setMultiPayments([]);
  };
  const choosePay = (mode: Exclude<PayMode, "multi">) => { setPayMode(mode); setMultiPayments([]); };
  const num = "!h-[34px] !px-2 text-right tabular-nums";

  // Customer: in the side panel, like every other choice on the bill (search, balance, add on the spot)
  const customerSection = (
    <SideSection title="Customer" step={1}>
      {editFinal?.walkIn && <p className="text-[13px] text-ink-soft">Walk-in bill. Pick a customer to move it, with its payments, onto their account.</p>}
      <CustomerPicker
        customers={custList} value={contactId} sym={sym} priceGroupName={priceGroupName} searchKind="customer"
        locked={lockCustomer} lockedHint={lockCustomer ? "The customer can't change once a bill is made: its payments belong to them" : undefined}
        autoOpen={!id && !prefillContactId && !walkInId}
        onAdded={(c) => setCustList((prev) => [c, ...prev])}
        onChange={(v, picked) => {
          setContactId(v);
          // like the POS: the bill takes the customer's price group (lines with a hand-typed rate keep it)
          const pg = (picked ?? custList.find((c) => String(c.id) === v))?.priceGroupId;
          const next = pg != null && priceGroups.some((g) => g.id === Number(pg)) ? String(pg) : "";
          if (next !== priceGroup) changePriceGroup(next);
        }}
      />
    </SideSection>
  );

  return (
    <form onSubmit={keepFields(formAction)} data-hotkey-form className="contents">
      <input type="hidden" name="status" value={submitStatus} />
      {/* The round this sale belongs to. The server re-checks both against the session before stamping them. */}
      {lane && <>
        <input type="hidden" name="laneId" value={lane.laneId} />
        {lane.tripId && <input type="hidden" name="tripId" value={lane.tripId} />}
        {/* Where the bill was made (Quikpair sale_latitude/longitude): best effort, never a prompt on the bill. */}
        {saleGeo && <><input type="hidden" name="geoLatitude" value={saleGeo.lat.toFixed(7)} /><input type="hidden" name="geoLongitude" value={saleGeo.lng.toFixed(7)} /></>}
      </>}
      <input type="hidden" name="payAmount" value={editFinal ? String(collectNow) : submitStatus === "final" ? String(actualPayAmount) : "0"} />
      {editFinal && <input type="hidden" name="editFinal" value="1" />}
      {/* phones have no POS: cash taken here belongs to the cashier's open register, as it does at the counter */}
      {phone && <input type="hidden" name="atCounter" value="1" />}
      {asOrder && <>
        <input type="hidden" name="asOrder" value="1" />
        <input type="hidden" name="promisedAt" value={Number.isNaN(orderAt.getTime()) ? "" : orderAt.toISOString()} />
        <input type="hidden" name="orderType" value={orderType} />
      </>}
      <input type="hidden" name="paymentMethodId" value={payMethodId} />
      <input type="hidden" name="payAccountId" value={payAccountId} />
      <input type="hidden" name="payReferenceNo" value={payReferenceNo} />
      <input type="hidden" name="paymentsJson" value={payMode === "multi" && multiPayments.length > 0 ? JSON.stringify(multiPayments) : ""} />
      <input type="hidden" name="walletAmount" value={!editFinal && submitStatus === "final" && !asOrder ? String(walletUse) : "0"} />
      <input type="hidden" name="points" value={submitStatus === "final" && usePoints && pointsUse > 0 ? usePoints.points : "0"} />

      <EditorLayout
        backHref={id ? `/sales/${id}` : "/sales"}
        title={title}
        subtitle={editFinal?.docNo ? editFinal.docNo : id ? `Draft ${id}${initial?.source === "pos" || initial?.subType === "pos" ? ", started at the counter" : ""}` : undefined}
        hints={[
          ["F3", "Find product"],
          ["Ctrl+S", asOrder ? "Send order" : editFinal ? "Save" : "Save and print"],
          ["Esc", "Cancel"],
        ]}
        onMinimise={min.minimise}
        restored={min.restored}
        actions={<>
          <Steps steps={steps} />
          {!editFinal && (
            <LinkButton
              href={id ? `/pos?draftId=${id}` : "/pos"}
              variant="secondary"
              className="!h-[34px] !text-[13px] max-sm:!hidden"
              title={id ? "Switch to POS and continue editing this bill" : "Switch to POS mode"}
            >
              <Icon name="pos" className="h-4 w-4" />
              {id ? "Edit in POS" : "Switch to POS"}
            </LinkButton>
          )}
        </>}
        side={
          <>
            {customerSection}
            {canOrder && (
              <SideSection title="Bill or order">
                <div className="grid grid-cols-2 gap-2">
                  {([[false, "Bill now"], [true, "Take order"]] as const).map(([v, label]) => (
                    <Choice key={label} on={asOrder === v} onClick={() => setAsOrder(v)}>{label}</Choice>
                  ))}
                </div>
                {asOrder && (<>
                  <div className="grid grid-cols-[1fr_104px] gap-2">
                    <Field label="Deliver on" required><Input type="date" value={orderDate} min={localYmd(new Date())} onChange={(e) => setOrderDate(e.target.value)} /></Field>
                    <Field label="Time"><Input type="time" value={orderTime} onChange={(e) => setOrderTime(e.target.value)} /></Field>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[13px]">
                    {[["Today", 0], ["Tomorrow", 1], ["Day after", 2]].map(([label, n]) => {
                      const d = new Date(); d.setDate(d.getDate() + (n as number)); const v = localYmd(d);
                      return <button key={label as string} type="button" onClick={() => setOrderDate(v)} className={`rounded-md px-2 py-0.5 ${orderDate === v ? "bg-brand-soft font-semibold text-accent-2" : "text-ink-soft hover:bg-zebra hover:text-ink"}`}>{label as string}</button>;
                    })}
                  </div>
                  <Field label="Order type">
                    <Select value={orderType} onChange={(e) => setOrderType(e.target.value as OrderType)}>
                      <option value="takeaway">Pickup or takeaway</option>
                      <option value="delivery">Delivery</option>
                      <option value="dine_in">Dine-in</option>
                    </Select>
                  </Field>
                  {orderPast
                    ? <p className="text-[13px] font-semibold text-stop">That time has passed. Pick a later date or time.</p>
                    : <p className="text-[13px] text-ink-soft">Kitchen items go to the kitchen now with this delivery date. The bill is made from the order on the day; any advance below is set against it.</p>}
                </>)}
              </SideSection>
            )}

            <SideSection title="Bill summary">
              <SumRow label={`Items (${lines.length})`} value={fmt(t.subtotal, sym)} />
              <SumRow label="Tax included" value={fmt(t.tax, sym)} />
              <div className="flex items-center justify-between gap-2 text-[14px]">
                <span className="text-ink-soft">Discount{t.discount.gt(0) && <span className="ml-1.5 tabular-nums text-accent">-{fmt(t.discount, sym)}</span>}</span>
                <span className="flex items-center gap-1">
                  <Select name="discountType" value={discountType} onChange={(e) => setDiscountType(e.target.value)} disabled={!perms.discount} className="!h-[34px] !w-[64px] !px-1.5 text-[13px]" aria-label="Discount type">
                    <option value="">None</option>
                    <option value="percentage">%</option>
                    <option value="fixed">{sym}</option>
                  </Select>
                  <Input name="discountValue" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} readOnly={!perms.discount} title={perms.discount ? undefined : "You can't give a discount"} className={`${num} !w-[88px]`} inputMode="decimal" aria-label="Discount" />
                </span>
              </div>
              {/* delivery and other charges: kept in the form while folded so the server always receives them */}
              <div className={showCharges ? "flex flex-col gap-2" : "hidden"}>
                <div className="flex items-center justify-between gap-2 text-[14px]">
                  <span className="text-ink-soft">Delivery</span>
                  <Input name="shippingCharges" value={shipping} onChange={(e) => setShipping(e.target.value)} className={`${num} !w-[120px]`} inputMode="decimal" aria-label="Delivery charge" />
                </div>
                {other.map((o, i) => (
                  <div key={i} className="flex items-center gap-1 text-[14px]">
                    <Input name={`other[${i}].label`} value={o.label} onChange={(e) => setOther((x) => x.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} placeholder="What for (packing, labour)" className="!h-[34px] flex-1" />
                    <Input name={`other[${i}].amount`} value={o.amount} onChange={(e) => setOther((x) => x.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} className={`${num} !w-[96px]`} inputMode="decimal" aria-label="Charge amount" />
                    <button type="button" onClick={() => setOther((x) => x.filter((_, j) => j !== i))} className="rounded-md p-1 text-ink-soft hover:bg-zebra hover:text-stop" aria-label="Remove charge"><Icon name="x" className="h-4 w-4" /></button>
                  </div>
                ))}
                <button type="button" onClick={() => setOther((x) => [...x, { label: "", amount: "" }])} className="self-start text-[13.5px] font-semibold text-accent hover:underline">Add another charge</button>
              </div>
              {!showCharges && (
                <button type="button" onClick={() => setShowCharges(true)} className="self-start text-[14px] font-semibold text-accent hover:underline">Add delivery or another charge</button>
              )}
              <div className="mt-1 rounded-[10px] bg-brand px-4 py-3 text-white">
                <div className="text-[13px] text-white/80">{editFinal ? "New total" : "Total to pay"}</div>
                <div className="text-[30px] font-bold leading-tight tabular-nums">{fmt(t.grand, sym)}</div>
                {(walletUse > 0 || pointsUse > 0) && <div className="mt-1 text-[13px] text-white/80">{covered}, {fmt(payableNumber, sym)} left to pay</div>}
                {!editFinal && !asOrder && dueAmount > 0.005 && (
                  <div className="mt-1 text-[13px] text-white/80">{isWalkIn ? `${fmt(dueAmount, sym)} unpaid. A walk-in bill must be paid in full.` : `${fmt(dueAmount, sym)} goes on ${selectedCustomer?.name ?? "the customer"}'s account`}</div>
                )}
                {!editFinal && asOrder && actualPayAmount > 0 && <div className="mt-1 text-[13px] text-white/80">{fmt(actualPayAmount, sym)} advance now, the rest on the day</div>}
              </div>
            </SideSection>

            {!editFinal && (
              <SideSection title={asOrder ? "Any advance now?" : "How is the customer paying?"} step={3}>
                {walletAvail > 0.005 && !asOrder && (
                  <label className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 ${useWallet ? "border-accent bg-brand-soft" : "border-line"}`}>
                    <input type="checkbox" checked={useWallet} onChange={(e) => setUseWallet(e.target.checked)} className="h-4 w-4 accent-accent" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-semibold">Use the wallet first</span>
                      <span className="block text-[12.5px] text-ink-soft">{fmt(walletAvail, sym)} advance already with us</span>
                    </span>
                    {useWallet && <span className="text-[14px] font-semibold tabular-nums text-accent-2">-{fmt(walletUse, sym)}</span>}
                  </label>
                )}
                {offer && <PointsRow offer={offer} due={pointsDue} on={!!usePoints} points={usePoints?.points ?? ""} sym={sym} onChange={(on, points) => setUsePoints(on ? { contactId, points } : null)} />}
                <div className="grid grid-cols-3 gap-2">
                  <Choice on={payMode === "full" || (payMode === "multi" && dueAmount <= 0.005)} onClick={() => choosePay("full")}>{asOrder ? "Full advance" : "Paid now"}</Choice>
                  <Choice on={payMode === "credit"} onClick={() => choosePay("credit")}>{asOrder ? "No advance" : "Pay later"}</Choice>
                  <Choice on={payMode === "custom" || (payMode === "multi" && dueAmount > 0.005)} onClick={() => choosePay("custom")}>{asOrder ? "Part advance" : "Part now"}</Choice>
                </div>

                {(payMode === "full" || payMode === "custom") && payMethods.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    {topMethods.map((m) => (
                      <Choice key={m.id} on={payMethodId === String(m.id)} onClick={() => pickMethod(String(m.id))}>
                        <Icon name={methodIcon(m.kind)} className="h-4 w-4 shrink-0" /><span className="truncate">{m.name}</span>
                      </Choice>
                    ))}
                    {restMethods.length > 0 && (
                      <Select
                        value={topMethods.some((m) => String(m.id) === payMethodId) ? "" : payMethodId}
                        onChange={(e) => e.target.value && pickMethod(e.target.value)}
                        aria-label="Other payment method"
                        className={`${restMethods.some((m) => String(m.id) === payMethodId) ? "!border-accent !bg-brand-soft font-medium !text-accent-2" : ""} ${topMethods.length >= 3 ? "col-span-3" : ""}`}
                      >
                        <option value="">Other method</option>
                        {restMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                      </Select>
                    )}
                  </div>
                )}

                {payMode === "custom" && (
                  <div className="flex flex-col gap-1.5 rounded-lg bg-zebra px-3 py-2 text-[14px]">
                    <div className="flex items-center justify-between gap-2">
                      <span>{asOrder ? "Advance now" : "Paid now"}</span>
                      <Input value={customPayAmount} onChange={(e) => setCustomPayAmount(e.target.value)} placeholder={String(payableNumber)} inputMode="decimal" autoFocus className={`${num} !w-[120px] font-semibold`} aria-label="Amount paid now" />
                    </div>
                    <div className="flex items-center justify-between">
                      <span>{asOrder ? "Left for the day" : "Still owed"}</span>
                      <b className="tabular-nums text-accent">{fmt(dueAmount, sym)}</b>
                    </div>
                  </div>
                )}

                {payMode === "full" && isCash && (
                  <div className="flex flex-col gap-1.5 rounded-lg bg-zebra px-3 py-2 text-[14px]">
                    <div className="flex items-center justify-between gap-2">
                      <span>Cash received</span>
                      <Input value={tendered} onChange={(e) => setTendered(e.target.value.replace(/[^0-9.]/g, ""))} placeholder={fmt(actualPayAmount, sym)} inputMode="decimal" className={`${num} !w-[120px] font-semibold`} aria-label="Cash received" />
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Give back</span>
                      <b className="tabular-nums text-accent">{fmt(giveBack, sym)}</b>
                    </div>
                  </div>
                )}

                {payMode !== "credit" && (payableNumber > 0.005 || payMode === "multi") && (
                  <MultiPayField
                    split={payMode === "multi" ? multiPayments : null} onSplit={(l) => { setMultiPayments(l ?? []); setPayMode(l ? "multi" : "full"); }}
                    total={payableNumber.toFixed(2)} sym={sym} methods={payMethods} accounts={accounts}
                    part={asOrder || !isWalkIn} partLabel={asOrder ? "due" : "credit"} partName={selectedCustomer?.name}
                    typed={payMode === "custom" ? { methodId: Number(payMethodId), accountId: Number(payAccountId) || null, amount: customPayAmount } : isCash ? { methodId: Number(payMethodId), accountId: Number(payAccountId) || null, amount: tendered } : null}
                    askRest={payMode === "full"}
                  />
                )}

                {payMode === "credit" && (
                  <div className={`rounded-lg px-3 py-2 text-[13.5px] ${!asOrder && isWalkIn ? "bg-stop-soft text-stop" : "bg-zebra text-ink-soft"}`}>
                    {asOrder
                      ? "No advance now. The whole amount is collected when the order is billed on the delivery day."
                      : isWalkIn
                      ? "A walk-in customer cannot pay later. Pick or add a customer above."
                      : <>{walletUse > 0 || pointsUse > 0 ? <>After {covered}, <b className="text-ink">{fmt(payableNumber, sym)}</b></> : <>The whole <b className="text-ink">{fmt(grandTotalNumber, sym)}</b></>} goes on <b className="text-ink">{selectedCustomer?.name}</b>&apos;s account to be paid later.</>}
                  </div>
                )}

                {(payMode === "full" || payMode === "custom") && (
                  <div className="grid grid-cols-2 gap-2">
                    {accounts.length > 0 && (
                      <Field label="Into account">
                        <Select value={payAccountId} onChange={(e) => setPayAccountId(e.target.value)}>
                          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </Select>
                      </Field>
                    )}
                    <Field label="Payment reference">
                      <Input value={payReferenceNo} onChange={(e) => setPayReferenceNo(e.target.value)} placeholder="UTR, cheque or slip no." />
                    </Field>
                  </div>
                )}

              </SideSection>
            )}

            {/* Rarely changed: folded, but always in the form so the server receives every field. */}
            <section className="flex flex-col border-b border-line-soft p-3">
              <button type="button" onClick={() => setShowMore((v) => !v)} aria-expanded={moreOpen} className="flex w-full items-center justify-between text-left text-[14px] font-semibold text-ink">
                <span>More options</span>
                <Icon name="chevron" className={`h-4 w-4 text-ink-soft transition-transform ${moreOpen ? "rotate-180" : ""}`} />
              </button>
              {!moreOpen && (
                <p className="mt-0.5 truncate text-[12.5px] text-ink-soft">
                  {[locationName, prettyYmd(docDate), referenceNo ? `ref ${referenceNo}` : null, notes ? "notes" : null].filter(Boolean).join(", ")}
                </p>
              )}
              <div className={moreOpen ? "mt-2 flex flex-col gap-2" : "hidden"}>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Location" required error={err?.fieldErrors?.locationId}>
                    {editFinal && <input type="hidden" name="locationId" value={initial?.locationId ?? ""} />}
                    <Select name={editFinal ? undefined : "locationId"} value={locationId} onChange={(e) => pickLocation(e.target.value)} required disabled={!!editFinal}>
                      {locations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </Select>
                  </Field>
                  <Field label="Bill date" required>
                    <Input type="date" name="docDate" value={docDate} onChange={(e) => setDocDate(e.target.value)} readOnly={!perms.date} title={perms.date ? undefined : "You can't change the bill date"} required />
                  </Field>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {priceGroups.length > 0 ? (
                    <Field label="Price group">
                      <Select name="priceGroupId" value={priceGroup} onChange={(e) => changePriceGroup(e.target.value)}>
                        <option value="">Standard</option>
                        {priceGroups.map((pg) => <option key={pg.id} value={pg.id}>{pg.name}</option>)}
                      </Select>
                    </Field>
                  ) : <div />}
                  <Field label="Reference or PO no.">
                    <Input name="referenceNo" value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} placeholder="PO-8821" />
                  </Field>
                </div>
                {agents.length > 0 && (
                  <Field label="Sales agent" hint="Earns the commission on this bill" error={err?.fieldErrors?.commissionAgentId}>
                    <Select name="commissionAgentId" defaultValue={initial?.commissionAgentId ?? ""}>
                      <option value="">— the person billing —</option>
                      {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </Select>
                  </Field>
                )}
                <Field label="Notes">
                  <Textarea name="notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Printed on the bill" />
                </Field>
              </div>
            </section>
          </>
        }
        footer={editFinal ? (
          <div className="flex flex-col gap-2">
            {extraDue > 0.005 && (
              <div className="rounded-lg border border-line bg-zebra px-3 py-2">
                <div className="mb-1.5 flex items-center justify-between text-[13px]">
                  <span className="font-semibold text-ink">Collect now</span>
                  <span className="text-ink-soft">extra <b className="tabular-nums text-ink">{fmt(extraDue, sym)}</b></span>
                </div>
                {payMode !== "multi" && <div className="mb-1.5 grid grid-cols-[1fr_1fr_96px] gap-1.5">
                  <Select value={payMethodId} onChange={(e) => setPayMethodId(e.target.value)} className="!h-[34px] text-[13px]" aria-label="Payment method">
                    {methods.filter((m) => m.kind !== "credit").map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </Select>
                  <Select value={payAccountId} onChange={(e) => setPayAccountId(e.target.value)} className="!h-[34px] text-[13px]" aria-label="Account">
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </Select>
                  <Input value={collectText ?? String(extraDue)} onChange={(e) => setCollectText(e.target.value.replace(/[^0-9.]/g, ""))} onFocus={(e) => e.target.select()} inputMode="decimal" aria-label="Amount collected now" className="!h-[34px] text-right text-[13.5px] font-semibold tabular-nums" />
                </div>}
                <MultiPayField split={payMode === "multi" ? multiPayments : null} onSplit={(l) => { setMultiPayments(l ?? []); setPayMode(l ? "multi" : "full"); }}
                  total={extraDue.toFixed(2)} sym={sym} methods={payMethods} accounts={accounts} part={!isWalkIn} partLabel="credit" partName={selectedCustomer?.name}
                  typed={{ methodId: Number(payMethodId), accountId: Number(payAccountId) || null, amount: collectText ?? "" }} />
              </div>
            )}
            <div className={`rounded-lg border px-3 py-2 text-[13px] leading-snug ${editBlocked ? "border-[#f3c6c6] bg-stop-soft text-stop" : "border-line bg-zebra text-ink-soft"}`}>
              Already paid <b className="text-ink">{fmt(editFinal.paid, sym)}</b>.{" "}
              {extraDue > 0.005
                ? isWalkIn
                  ? leftDue > 0.005
                    ? <>A walk-in bill must be paid in full: collect <b>{fmt(extraDue, sym)}</b> now, or pick the customer&apos;s account.</>
                    : <>The extra <b>{fmt(extraDue, sym)}</b> is collected now.</>
                  : leftDue > 0.005
                    ? <>{collectNow > 0 ? <>{fmt(collectNow, sym)} collected now; </> : null}<b className="text-accent">{fmt(leftDue, sym)}</b> becomes due on the customer&apos;s account.</>
                    : <>The extra <b>{fmt(extraDue, sym)}</b> is collected now.</>
                : t.grand.lt(Number(editFinal.paid) - 0.005)
                ? isWalkIn
                  ? <>Hand back <b className="text-ink">{fmt(new Decimal(editFinal.paid).minus(t.grand), sym)}</b> to the customer; it is taken off the payment.</>
                  : <>The difference <b className="text-ink">{fmt(new Decimal(editFinal.paid).minus(t.grand), sym)}</b> is kept as the customer&apos;s advance.</>
                : <>Payments stay as they are.</>}
              {err && !pending && <div className="mt-1 font-semibold text-stop">{err.message}</div>}
            </div>
            <Button type="submit" variant="money" disabled={pending || !lines.length || editBlocked} hotkey="Ctrl+S" onClick={() => { setSubmitStatus("final"); setPrintAfter(false); }} className="!h-[50px] w-full !text-[16px]">
              {pending ? "Saving" : collectNow > 0 ? `Save and collect ${fmt(collectNow, sym)}` : "Save changes"}
            </Button>
            <LinkButton href={`/sales/${id}`} variant="ghost" hotkey="Esc" data-hotkey="cancel">Cancel</LinkButton>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Button
              type="submit"
              variant="money"
              disabled={primaryDisabled}
              hotkey="Ctrl+S"
              onClick={() => { setSubmitStatus("final"); setPrintAfter(!asOrder); }}
              className="!h-[50px] w-full !text-[16px]"
            >
              {pending && submitStatus === "final" && printAfter ? "Saving" : asOrder ? "Send order" : <><Icon name="print" className="h-[18px] w-[18px]" />Save and print</>}
            </Button>
            <div className={`grid gap-2 ${asOrder ? "grid-cols-1" : "grid-cols-3"}`}>
              {!asOrder && (
                <Button type="submit" variant="secondary" disabled={primaryDisabled} onClick={() => { setSubmitStatus("final"); setPrintAfter(false); }}>
                  {pending && submitStatus === "final" && !printAfter ? "Saving" : "Save only"}
                </Button>
              )}
              {!asOrder && (
                <Button type="submit" variant="secondary" disabled={pending || !lines.length} onClick={() => { setSubmitStatus("draft"); setPrintAfter(false); }} title="Save as a draft and finish it later">
                  {pending && submitStatus === "draft" ? "Saving" : "Keep for later"}
                </Button>
              )}
              <LinkButton href={id ? `/sales/${id}` : "/sales"} variant="ghost" hotkey="Esc" data-hotkey="cancel">Cancel</LinkButton>
            </div>
            {asOrder && !orderPast && !Number.isNaN(orderAt.getTime()) && (
              <p className="text-center text-[12.5px] text-ink-soft">For {prettyYmd(orderDate)} at {orderTime || "10:00"}{actualPayAmount > 0 ? `, ${fmt(actualPayAmount, sym)} advance` : ""}</p>
            )}
          </div>
        )}
      >
        {lane && (
          <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-[#c9d9f8] bg-brand-soft px-3 py-1.5 text-[13px] text-accent-2">
            <Icon name="truck" className="h-4 w-4" />
            <span className="font-semibold">On the round: {lane.laneName}</span>
            {lane.tripId
              ? <a href={`/lanes/trips/${lane.tripId}`} className="underline">back to the trip</a>
              : <span>no trip running, so the bill is tagged to the lane only</span>}
          </div>
        )}
        {err && (
          <div className="mb-2">
            <Alert>
              {err.message}
              {err.fieldErrors?.lines && `: ${err.fieldErrors.lines.join(", ")}`}
            </Alert>
          </div>
        )}

        <div data-step="2" className="contents">
        <LineGrid
          kind="sale" lines={lines} setLines={setLines} sym={sym} taxCats={taxCats}
          cols={{ unitPrice: col.unit_price, taxMode: col.tax_mode, discount: col.discount && perms.discount, tax: col.tax }} lockPrice={!perms.price}
          contactId={contactId && !isWalkIn ? Number(contactId) : null}
          priceGroups={priceGroups} makeLine={makeLine} makeCustom={makeCustom} autoFocus={!id} phoneStart={!id && !scanFirst} scanFirst={scanFirst}
          locationId={locationId ? Number(locationId) : null} priceGroupId={priceGroup ? Number(priceGroup) : null}
          chooseBatch={!!perms.batch} batchDocId={editFinal ? id : null} canAddProduct={!!perms.addProduct}
        />
        </div>
      </EditorLayout>
    </form>
  );
}

function SumRow({ label, value }: { label: string; value: string }) {
  return <div className="flex items-center justify-between text-[14px]"><span className="text-ink-soft">{label}</span><span className="font-semibold tabular-nums">{value}</span></div>;
}

const methodIcon = (kind: string) => ({ cash: "cash", card: "wallet", upi: "coins", bank: "bank", cheque: "doc", wallet: "wallet" } as Record<string, string>)[kind] ?? "coins";


/** Local calendar date as YYYY-MM-DD (what <input type="date"> uses). */
function localYmd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** "2026-11-03" as "3 Nov 2026" without touching the locale (same text on server and client). */
function prettyYmd(ymd: string) {
  const [y, m, d] = ymd.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return y && m && d ? `${d} ${months[m - 1]} ${y}` : ymd;
}
