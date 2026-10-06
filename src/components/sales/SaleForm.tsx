"use client";
import { useActionState, useCallback, useEffect, useMemo, useState } from "react";
import { itemName } from "@/lib/format";
import { SALE_COLUMNS, type SaleUiSettings } from "@/lib/sale-settings";
import Decimal from "decimal.js";
import { useRouter } from "next/navigation";
import { saleFormAction } from "@/lib/services/sales";
import { Alert, Badge, Button, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { ProductPicker, type PickedVariation } from "@/components/documents/ProductPicker";
import { fmt, lineMath, totalsMath, type EditLine } from "@/components/documents/money";
import type { CustomerOption } from "@/lib/services/sale-options";
import {
  CollectPaymentModal,
  type PaymentMethodOption,
  type PaymentAccountOption,
  type PaymentLineItem,
} from "@/components/payments/CollectPaymentModal";
import { customerWallet } from "@/lib/services/sales";
import { useNow } from "@/components/ui/useNow";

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
  discountType: string | null;
  discountValue: string;
  shippingCharges: string;
  otherCharges: Array<{ label: string; amount: string }>;
  lines: EditLine[];
};

/** Van sales: the round this bill is being raised on, carried through to documents.lane_id / trip_id. */
export type LaneStamp = { laneId: number; tripId: number | null; laneName: string; contactName: string | null };

export function SaleForm({
  initial,
  customers,
  locations,
  taxCats,
  methods,
  accounts,
  priceGroups,
  defaultLocationId,
  walkInId,
  sym,
  lane = null,
  prefillContactId = null,
  editFinal = null,
  ui,
  startAsOrder = false,
}: {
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
  /**
   * Editing an already-billed invoice: same number, stock re-posted, payments kept (any excess becomes the customer's
   * advance). No payment section; customer and location are locked because the payments belong to them.
   */
  editFinal?: { docNo: string | null; paid: string; walkIn: boolean } | null;
  /** Settings → Business profile → Sale screen: visible columns and default discount types. */
  ui: SaleUiSettings;
  /** Open in "Take order" mode (from the orders board: /sales/new?order=1). */
  startAsOrder?: boolean;
}) {
  const id = initial?.id ?? null;
  const [state, formAction, pending] = useActionState(saleFormAction.bind(null, id), null);
  const router = useRouter();

  const [lines, setLines] = useState<EditLine[]>(() =>
    (initial?.lines ?? []).map((l) => (l.discountType && Number(l.discountValue) > 0) || !ui.columns.discount ? l : { ...l, discountType: ui.lineDiscount })
  );
  // "Take order": the same cart becomes a sales order for a delivery date instead of an invoice now (new sales only)
  const canOrder = !editFinal && !initial?.id;
  const [asOrder, setAsOrder] = useState(canOrder && startAsOrder);
  const [orderDate, setOrderDate] = useState(() => { const d = new Date(); d.setDate(d.getDate() + 1); return localYmd(d); });
  const [orderTime, setOrderTime] = useState("10:00");
  const [orderType, setOrderType] = useState<"takeaway" | "delivery" | "dine_in">("takeaway");
  const orderAt = new Date(`${orderDate}T${orderTime || "10:00"}`);
  const now = useNow(); // render stays pure: the clock is state, refreshed every minute
  const orderPast = asOrder && orderAt.getTime() < now - 15 * 60000;
  // columns chosen in Settings → Sale screen; a custom item has no list price, so its price column always shows
  const col = { ...ui.columns, unit_price: ui.columns.unit_price || lines.some((l) => l.isCustom || l.variationId === 0) };
  const colCount = 5 + SALE_COLUMNS.filter((c) => col[c.key]).length; // # · item · qty · total · remove + optional ones
  const [custList, setCustList] = useState<CustomerOption[]>(customers);
  const [showAddCust, setShowAddCust] = useState(false);
  const [newCustName, setNewCustName] = useState("");
  const [newCustMobile, setNewCustMobile] = useState("");
  const [contactId, setContactId] = useState<string>(
    // A sale started from a lane stop opens on that shop, not on walk-in.
    initial?.contactId ? String(initial.contactId) : prefillContactId ? String(prefillContactId) : walkInId ? String(walkInId) : ""
  );
  // bill discount type a new invoice starts with comes from Settings → Sale screen
  // a saved discount keeps its type; no discount yet (new or saved without one) starts on the default
  const [discountType, setDiscountType] = useState<string>(initial?.discountType && Number(initial.discountValue) > 0 ? initial.discountType : ui.billDiscount);
  const [discountValue, setDiscountValue] = useState(initial ? String(Number(initial.discountValue || 0)) : "0");
  const [shipping, setShipping] = useState(String(Number(initial?.shippingCharges ?? 0)));
  const [other, setOther] = useState<Array<{ label: string; amount: string }>>((initial?.otherCharges ?? []).map((c) => ({ ...c, amount: String(Number(c.amount || 0)) })));

  // Submit status: 'draft' or 'final'
  const [submitStatus, setSubmitStatus] = useState<"draft" | "final">("final");

  // Payment mode: 'full' (immediate full payment), 'credit' (0 payment, pay later), 'custom' (partial payment), 'multi' (split payments)
  const [payMode, setPayMode] = useState<"full" | "credit" | "custom" | "multi">("full");
  const [payMethodId, setPayMethodId] = useState<string>(methods[0]?.id ? String(methods[0].id) : "");
  const [payAccountId, setPayAccountId] = useState<string>(accounts[0]?.id ? String(accounts[0].id) : "");
  const [customPayAmount, setCustomPayAmount] = useState<string>("");
  const [payReferenceNo, setPayReferenceNo] = useState<string>("");
  const [multiPayments, setMultiPayments] = useState<PaymentLineItem[]>([]);
  const [payModalOpen, setPayModalOpen] = useState(false);

  const t = totalsMath(lines, { discountType, discountValue, shippingCharges: shipping, other });
  const grandTotalNumber = t.grand.toNumber();

  const selectedCustomer = useMemo(
    () => custList.find((c) => String(c.id) === contactId) ?? null,
    [custList, contactId]
  );
  const isWalkIn = selectedCustomer?.isDefault ?? false;
  // Wallet (customer advances): used first by default; the payment options below settle what is left.
  const [wallet, setWallet] = useState<{ contactId: number; avail: number } | null>(null);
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

  const isCreditMethod = useCallback(
    (methodId: number) => {
      const m = methods.find((x) => x.id === methodId);
      return m?.kind === "credit" || m?.code === "credit";
    },
    [methods]
  );

  const multiPaidSum = useMemo(() => {
    return multiPayments
      .filter((p) => !isCreditMethod(p.paymentMethodId))
      .reduce((sum, p) => sum + Number(p.amount || 0), 0);
  }, [multiPayments, isCreditMethod]);

  const walletUse = useWallet && walletAvail > 0.005 ? Math.min(walletAvail, grandTotalNumber) : 0;
  const payableNumber = Math.max(0, grandTotalNumber - walletUse); // what money / credit must cover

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

  // editing a billed invoice: the extra over what was paid can be collected right here
  const [collectText, setCollectText] = useState<string | null>(null); // null = collect the whole extra
  const extraDue = editFinal ? Math.max(0, Math.round((grandTotalNumber - Number(editFinal.paid)) * 100) / 100) : 0;
  const collectNow = editFinal ? Math.min(extraDue, Math.max(0, Number(collectText ?? extraDue) || 0)) : 0;
  const leftDue = Math.max(0, extraDue - collectNow);
  const editBlocked = !!editFinal && isWalkIn && leftDue > 0.005;

  useEffect(() => {
    if (state?.ok) {
      if (state.data.order) {
        toast(`Order ${state.data.docNo ?? ""} booked`);
        router.push(`/sales/orders/${state.data.id}`);
        return;
      }
      toast(id ? "Invoice updated" : `Invoice ${state.data.docNo ?? ""} saved`);
      router.push(`/sales/${state.data.id}`);
    }
  }, [state, router, id]);

  const err = state && !state.ok ? state.error : null;
  useEffect(() => {
    if (err && err.code !== "VALIDATION") toast(err.message, "error");
  }, [err]);

  const set = (k: string, patch: Partial<EditLine>) =>
    setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));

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

  const add = (v: PickedVariation) =>
    setLines((ls) => {
      const ex = ls.find((l) => l.variationId === v.variationId);
      if (ex) {
        return ls.map((l) => (l === ex ? { ...l, quantity: String(Number(l.quantity || 0) + 1) } : l));
      }
      return [
        ...ls,
        {
          key: `${v.variationId}-${Date.now()}`,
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
        },
      ];
    });

  const addCustom = (customName?: string) => {
    const name = customName?.trim() || "Custom Item";
    const key = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setLines((ls) => [
      ...ls,
      {
        key,
        variationId: 0,
        name,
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
      },
    ]);
  };

  const num = "h-[28px] !px-1.5 text-right tabular-nums";

  return (
    <form action={formAction} data-hotkey-form className="contents">
      <input type="hidden" name="status" value={submitStatus} />
      {/* The round this sale belongs to. The server re-checks both against the session before stamping them. */}
      {lane && <>
        <input type="hidden" name="laneId" value={lane.laneId} />
        {lane.tripId && <input type="hidden" name="tripId" value={lane.tripId} />}
        {/* Say so on screen: a rep billing from a van needs to see the bill is going against the round, not the counter. */}
        <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-green-200 bg-green-50 px-3 py-1.5 text-[12.5px] text-green-800">
          <span className="font-semibold">On the round: {lane.laneName}</span>
          {lane.tripId
            ? <a href={`/lanes/trips/${lane.tripId}`} className="underline">back to the trip</a>
            : <span className="text-green-700">no trip running — the bill is tagged to the lane only</span>}
        </div>
      </>}
      <input type="hidden" name="payAmount" value={editFinal ? String(collectNow) : submitStatus === "final" ? String(actualPayAmount) : "0"} />
      {editFinal && <input type="hidden" name="editFinal" value="1" />}
      {asOrder && <>
        <input type="hidden" name="asOrder" value="1" />
        <input type="hidden" name="promisedAt" value={Number.isNaN(orderAt.getTime()) ? "" : orderAt.toISOString()} />
        <input type="hidden" name="orderType" value={orderType} />
      </>}
      <input type="hidden" name="paymentMethodId" value={payMethodId} />
      <input type="hidden" name="payAccountId" value={payAccountId} />
      <input type="hidden" name="payReferenceNo" value={payReferenceNo} />

      <EditorLayout
        backHref={id ? `/sales/${id}` : "/sales"}
        title={editFinal ? `Edit invoice ${editFinal.docNo ?? ""}` : id ? "Edit invoice" : asOrder ? "New order" : "New sale invoice"}
        subtitle={
          editFinal
            ? "Billed invoice — saving re-posts its stock and keeps its number and payments"
            : id
            ? `Draft #${id} · Origin: ${
                initial?.source === "pos" || initial?.subType === "pos"
                  ? "🖥️ POS"
                  : "📄 Detailed bill"
              }`
            : asOrder
            ? "Book an order for today or a later date — billed from the order on the day"
            : "Table view: add items line-by-line with instant pricing and credit options"
        }
        hints={[
          ["F3", "Find product"],
          ["Ctrl+S", "Save / Bill"],
          ["Esc", "Cancel"],
        ]}
        actions={editFinal ? undefined : (
          <LinkButton
            href={id ? `/pos?draftId=${id}` : "/pos"}
            variant="secondary"
            className="!h-7 !text-[12px] flex items-center gap-1.5"
            title={id ? "Switch to POS and continue editing this bill" : "Switch to POS mode"}
          >
            <span>🖥️</span>
            <span>{id ? "Edit in POS" : "Switch to POS"}</span>
          </LinkButton>
        )}
        side={
          <>
            {canOrder && (
              <SideSection title="Bill or order">
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-slate-100/90 p-0.5">
                  {([[false, "Bill now"], [true, "Take order"]] as const).map(([v, label]) => (
                    <button key={label} type="button" onClick={() => setAsOrder(v)}
                      className={`rounded-md py-1.5 text-[12.5px] font-semibold transition ${asOrder === v ? "bg-white text-brand-2 shadow-sm" : "text-ink-soft hover:text-ink"}`}>
                      {label}
                    </button>
                  ))}
                </div>
                {asOrder && (<>
                  <div className="grid grid-cols-[1fr_96px] gap-2">
                    <Field label="Deliver on" required><Input type="date" value={orderDate} min={localYmd(new Date())} onChange={(e) => setOrderDate(e.target.value)} /></Field>
                    <Field label="Time"><Input type="time" value={orderTime} onChange={(e) => setOrderTime(e.target.value)} /></Field>
                  </div>
                  <div className="flex flex-wrap gap-1 text-[11.5px]">
                    {[["Today", 0], ["Tomorrow", 1], ["Day after", 2]].map(([label, n]) => {
                      const d = new Date(); d.setDate(d.getDate() + (n as number)); const v = localYmd(d);
                      return <button key={label as string} type="button" onClick={() => setOrderDate(v)} className={`rounded px-2 py-0.5 ${orderDate === v ? "bg-amber-100 font-bold text-amber-800" : "text-ink-soft hover:bg-zebra hover:text-ink"}`}>{label as string}</button>;
                    })}
                  </div>
                  <Field label="Order type">
                    <Select value={orderType} onChange={(e) => setOrderType(e.target.value as typeof orderType)}>
                      <option value="takeaway">Pickup / takeaway</option>
                      <option value="delivery">Delivery</option>
                      <option value="dine_in">Dine-in</option>
                    </Select>
                  </Field>
                  {orderPast
                    ? <p className="text-[11.5px] font-semibold text-red-700">That time has passed — pick a later date or time.</p>
                    : <p className="text-[11.5px] text-ink-soft">Cutting / kitchen items go to the kitchen now with this delivery date. The bill is made from the order on the day; any advance below is set against it.</p>}
                </>)}
              </SideSection>
            )}
            <SideSection title="Customer">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[12px] font-semibold text-ink-soft">Customer *</span>
                {!editFinal && <button
                  type="button"
                  onClick={() => setShowAddCust((v) => !v)}
                  className="text-[11.5px] font-medium text-brand hover:underline"
                >
                  {showAddCust ? "Cancel" : "+ Quick add customer"}
                </button>}
              </div>

              {showAddCust && (
                <div className="mb-2 space-y-1.5 rounded-md border border-line bg-zebra p-2">
                  <div className="text-[11.5px] font-medium text-ink">New Customer</div>
                  <Input
                    placeholder="Customer name"
                    value={newCustName}
                    onChange={(e) => setNewCustName(e.target.value)}
                    className="!h-7 text-[12px]"
                  />
                  <Input
                    placeholder="Mobile number (min 6 digits)"
                    value={newCustMobile}
                    onChange={(e) => setNewCustMobile(e.target.value)}
                    className="!h-7 text-[12px]"
                    inputMode="tel"
                  />
                  <Button
                    type="button"
                    className="!h-7 !text-[11.5px] w-full"
                    onClick={async () => {
                      if (!newCustName.trim()) return toast("Customer name is required", "error");
                      if (newCustMobile.trim().length < 6) return toast("Mobile number must be at least 6 digits", "error");
                      const { quickAddCustomerAction } = await import("@/lib/services/sales");
                      const r = await quickAddCustomerAction({ name: newCustName.trim(), mobile: newCustMobile.trim() });
                      if (!r.ok) {
                        const msg = r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(", ") : r.error.message;
                        return toast(msg || "Could not add customer", "error");
                      }
                      const newOpt: CustomerOption = {
                        id: r.data.id,
                        name: newCustName.trim(),
                        mobile: newCustMobile.trim(),
                        isDefault: false,
                        creditLimit: null,
                        due: "0",
                      };
                      setCustList((prev) => [newOpt, ...prev]);
                      setContactId(String(r.data.id));
                      setShowAddCust(false);
                      setNewCustName("");
                      setNewCustMobile("");
                      toast(`Customer "${newCustName.trim()}" added & selected`);
                    }}
                  >
                    Save & Select Customer
                  </Button>
                </div>
              )}

              {lockCustomer && <input type="hidden" name="contactId" value={contactId} />}
              <Select
                name={lockCustomer ? undefined : "contactId"}
                value={contactId}
                onChange={(e) => setContactId(e.target.value)}
                required
                autoFocus={!id}
                disabled={lockCustomer}
                title={lockCustomer ? "The customer can't change on a billed invoice — its payments belong to them" : undefined}
              >
                <option value="">— pick customer —</option>
                {custList.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} {o.mobile ? `(${o.mobile})` : ""} {o.isDefault ? "[Walk-in]" : ""}
                  </option>
                ))}
              </Select>
              {editFinal?.walkIn && <p className="text-[11.5px] text-ink-soft">Walk-in bill — pick a customer to move it (and its payments) onto their account.</p>}
              {selectedCustomer && !isWalkIn && (
                <div className="flex flex-wrap gap-2 text-[11.5px]">
                  <span className="text-ink-soft">
                    {/* account balance (= statement): negative = money we hold for them */}
                    {Number(selectedCustomer.due) < -0.005 ? "Advance:" : "Outstanding due:"}{" "}
                    <strong className={Number(selectedCustomer.due) > 0.005 ? "text-red-700" : "text-emerald-700"}>
                      {fmt(Math.abs(Number(selectedCustomer.due)), sym)}
                    </strong>
                  </span>
                  {selectedCustomer.creditLimit && (
                    <span className="text-ink-soft">
                      Credit limit: <strong>{fmt(selectedCustomer.creditLimit, sym)}</strong>
                    </span>
                  )}
                </div>
              )}
            </SideSection>

            {!editFinal && (<SideSection title={asOrder ? "Advance (optional)" : "Payment Options"}>
              {walletAvail > 0.005 && !asOrder && (
                <label className={`mb-2 flex cursor-pointer items-center gap-2.5 rounded-md border px-2.5 py-2 ${useWallet ? "border-emerald-300 bg-emerald-50/70" : "border-line"}`}>
                  <input type="checkbox" checked={useWallet} onChange={(e) => setUseWallet(e.target.checked)} className="h-4 w-4 accent-emerald-600" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12.5px] font-semibold">💳 Pay from wallet</span>
                    <span className="block text-[11px] text-ink-soft">{fmt(walletAvail, sym)} available — advance already received</span>
                  </span>
                  {useWallet && <span className="text-[13px] font-bold tabular-nums text-emerald-700">−{fmt(walletUse, sym)}</span>}
                </label>
              )}
              <input type="hidden" name="walletAmount" value={submitStatus === "final" && !asOrder ? String(walletUse) : "0"} />
              <div className="grid grid-cols-4 gap-1 p-0.5 rounded-lg bg-slate-100/90 border border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setPayMode("full");
                    setMultiPayments([]);
                  }}
                  className={`h-8 rounded-md text-[12px] font-semibold transition-all shadow-2xs ${
                    payMode === "full"
                      ? "bg-emerald-600 text-white shadow-xs"
                      : "text-slate-700 hover:bg-white/80"
                  }`}
                >
                  {asOrder ? "Full" : "Paid Full"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPayMode("credit");
                    setMultiPayments([]);
                  }}
                  className={`h-8 rounded-md text-[12px] font-semibold transition-all shadow-2xs ${
                    payMode === "credit"
                      ? "bg-amber-600 text-white shadow-xs"
                      : "text-slate-700 hover:bg-white/80"
                  }`}
                >
                  {asOrder ? "None" : "Credit"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPayMode("custom");
                    setMultiPayments([]);
                  }}
                  className={`h-8 rounded-md text-[12px] font-semibold transition-all shadow-2xs ${
                    payMode === "custom"
                      ? "bg-blue-600 text-white shadow-xs"
                      : "text-slate-700 hover:bg-white/80"
                  }`}
                >
                  {asOrder ? "Part" : "Partial"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPayMode("multi");
                    setPayModalOpen(true);
                  }}
                  className={`h-8 rounded-md text-[12px] font-semibold transition-all shadow-2xs flex items-center justify-center gap-1 ${
                    payMode === "multi"
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "text-slate-700 hover:bg-white/80"
                  }`}
                  title="Split payment across multiple methods"
                >
                  <span>Multi-Pay</span>
                  {multiPayments.length > 0 && (
                    <span className="h-4 min-w-[16px] px-1 rounded-full bg-white/25 text-[10px] flex items-center justify-center font-bold">
                      {multiPayments.length}
                    </span>
                  )}
                </button>
              </div>

              {/* Hidden inputs for form submission */}
              <input
                type="hidden"
                name="paymentsJson"
                value={payMode === "multi" && multiPayments.length > 0 ? JSON.stringify(multiPayments) : ""}
              />
              <input
                type="hidden"
                name="payAmount"
                value={String(actualPayAmount)}
              />

              {payMode === "full" && (
                <div className="space-y-2 pt-1">
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Method">
                      <Select
                        name="paymentMethodId"
                        value={payMethodId}
                        onChange={(e) => {
                          setPayMethodId(e.target.value);
                          const m = methods.find((x) => String(x.id) === e.target.value);
                          if (m?.defaultAccountId) setPayAccountId(String(m.defaultAccountId));
                        }}
                      >
                        {methods.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    {accounts.length > 0 && (
                      <Field label="Account">
                        <Select
                          name="payAccountId"
                          value={payAccountId}
                          onChange={(e) => setPayAccountId(e.target.value)}
                        >
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    )}
                  </div>

                  <div className="flex items-center justify-between rounded-md bg-emerald-50 px-2.5 py-1.5 text-[12.5px] border border-emerald-200">
                    <span className="text-emerald-800 font-medium">Paying full now:</span>
                    <span className="font-bold text-emerald-700 tabular-nums">{fmt(actualPayAmount, sym)}</span>
                  </div>

                  <Field label="Payment reference (optional)">
                    <Input
                      name="payReferenceNo"
                      value={payReferenceNo}
                      onChange={(e) => setPayReferenceNo(e.target.value)}
                      placeholder="Transaction / Cheque / UTR no."
                    />
                  </Field>
                </div>
              )}

              {payMode === "credit" && asOrder && (
                <div className="mt-1 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[12px] text-ink-soft">
                  No advance now — the whole amount is collected when the order is billed on the delivery day.
                </div>
              )}
              {payMode === "credit" && !asOrder && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/90 p-2.5 text-[12px] text-amber-900 mt-1">
                  {isWalkIn ? (
                    <span className="font-medium text-red-700 flex items-center gap-1">
                      <span>⚠️</span>
                      <span>Walk-in customers cannot purchase on credit. Please pick or add a customer above.</span>
                    </span>
                  ) : (
                    <div className="space-y-1">
                      <div className="font-semibold text-amber-950 flex items-center gap-1">
                        <span>📋</span>
                        <span>Recorded as Customer Credit</span>
                      </div>
                      <div>
                        {walletUse > 0 ? <>After {fmt(walletUse, sym)} from the wallet, <strong>{fmt(payableNumber, sym)}</strong></> : <>Full bill <strong>{fmt(grandTotalNumber, sym)}</strong></>} will be recorded as receivable in{" "}
                        <strong>{selectedCustomer?.name}</strong>&apos;s account ledger.
                      </div>
                    </div>
                  )}
                </div>
              )}

              {payMode === "custom" && (
                <div className="space-y-2 pt-1">
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="Paid amount now">
                      <Input
                        value={customPayAmount}
                        onChange={(e) => setCustomPayAmount(e.target.value)}
                        placeholder={String(payableNumber)}
                        inputMode="decimal"
                        autoFocus
                      />
                    </Field>
                    <Field label="Method">
                      <Select
                        name="paymentMethodId"
                        value={payMethodId}
                        onChange={(e) => {
                          setPayMethodId(e.target.value);
                          const m = methods.find((x) => String(x.id) === e.target.value);
                          if (m?.defaultAccountId) setPayAccountId(String(m.defaultAccountId));
                        }}
                      >
                        {methods.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>

                  {accounts.length > 0 && (
                    <Field label="Deposit Account">
                      <Select
                        name="payAccountId"
                        value={payAccountId}
                        onChange={(e) => setPayAccountId(e.target.value)}
                      >
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}

                  <div className="flex flex-col gap-1 rounded-md bg-slate-50 p-2 border border-slate-200 text-[12px]">
                    <div className="flex items-center justify-between">
                      <span className="text-ink-soft">Paying now:</span>
                      <span className="font-semibold text-emerald-700">{fmt(actualPayAmount, sym)}</span>
                    </div>
                    <div className="flex items-center justify-between border-t border-slate-200/80 pt-1">
                      <span className="text-ink-soft">Balance on Credit (Due):</span>
                      <span className="font-bold text-red-700">{fmt(dueAmount, sym)}</span>
                    </div>
                  </div>

                  <Field label="Payment reference (optional)">
                    <Input
                      name="payReferenceNo"
                      value={payReferenceNo}
                      onChange={(e) => setPayReferenceNo(e.target.value)}
                      placeholder="Transaction / Cheque / UTR no."
                    />
                  </Field>
                </div>
              )}

              {payMode === "multi" && (
                <div className="space-y-2 pt-1">
                  {multiPayments.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-indigo-300 bg-indigo-50/50 p-3 text-center">
                      <p className="text-[12.5px] font-medium text-indigo-900">No split payments configured yet</p>
                      <button
                        type="button"
                        onClick={() => setPayModalOpen(true)}
                        className="mt-2 inline-flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-1 text-[12px] font-semibold text-white hover:bg-indigo-700 shadow-xs"
                      >
                        + Configure Split Payments
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-1.5 rounded-lg border border-indigo-200 bg-indigo-50/40 p-2 text-[12px]">
                      <div className="flex items-center justify-between font-semibold text-indigo-950">
                        <span>Configured Split ({multiPayments.length})</span>
                        <button
                          type="button"
                          onClick={() => setPayModalOpen(true)}
                          className="text-[11px] font-semibold text-indigo-600 hover:underline"
                        >
                          ✏️ Edit split
                        </button>
                      </div>
                      <div className="space-y-1">
                        {multiPayments.map((p, idx) => {
                          const isCred = isCreditMethod(p.paymentMethodId);
                          const m = methods.find((m) => m.id === p.paymentMethodId);
                          const mName = isCred ? "Credit (Due)" : m?.name ?? "Payment";
                          return (
                            <div key={idx} className="flex items-center justify-between bg-white px-2 py-1 rounded border border-indigo-100">
                              <span className="font-medium text-slate-700">
                                {isCred ? "📋 " : "💳 "}
                                {mName}
                              </span>
                              <span className="font-bold text-slate-900 tabular-nums">
                                {fmt(p.amount, sym)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex items-center justify-between border-t border-indigo-100 pt-1 text-[11.5px]">
                        <span className="text-slate-600">Total Collected:</span>
                        <span className="font-bold text-emerald-700">{fmt(actualPayAmount, sym)}</span>
                      </div>
                      {dueAmount > 0 && (
                        <div className="flex items-center justify-between text-[11.5px]">
                          <span className="text-slate-600">Balance on Credit:</span>
                          <span className="font-bold text-amber-700">{fmt(dueAmount, sym)}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </SideSection>)}

            <SideSection title="Invoice Summary">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-ink-soft">
                  Subtotal ({lines.length} {lines.length === 1 ? "line" : "lines"})
                </span>
                <span className="font-semibold tabular-nums">{fmt(t.subtotal, sym)}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[13px]">
                <span className="text-ink-soft">Bill discount</span>
                <span className="flex items-center gap-1">
                  <Select
                    name="discountType"
                    value={discountType}
                    onChange={(e) => setDiscountType(e.target.value)}
                    className="!h-[28px] !w-16 !px-1"
                  >
                    <option value="">—</option>
                    <option value="percentage">%</option>
                    <option value="fixed">{sym}</option>
                  </Select>
                  <Input
                    name="discountValue"
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    className={`${num} !w-20`}
                    inputMode="decimal"
                  />
                  <span className="w-20 text-right tabular-nums text-emerald-700">−{fmt(t.discount, sym)}</span>
                </span>
              </div>
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-ink-soft">Tax (in lines)</span>
                <span className="tabular-nums">{fmt(t.tax, sym)}</span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[13px]">
                <span className="text-ink-soft">Shipping</span>
                <Input
                  name="shippingCharges"
                  value={shipping}
                  onChange={(e) => setShipping(e.target.value)}
                  className={`${num} !w-28`}
                  inputMode="decimal"
                />
              </div>
              {other.map((o, i) => (
                <div key={i} className="flex items-center gap-1 text-[13px]">
                  <Input
                    name={`other[${i}].label`}
                    value={o.label}
                    onChange={(e) =>
                      setOther((x) => x.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))
                    }
                    placeholder="Charge label"
                    className="!h-[28px] flex-1"
                  />
                  <Input
                    name={`other[${i}].amount`}
                    value={o.amount}
                    onChange={(e) =>
                      setOther((x) => x.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))
                    }
                    className={`${num} !w-24`}
                    inputMode="decimal"
                  />
                  <button
                    type="button"
                    onClick={() => setOther((x) => x.filter((_, j) => j !== i))}
                    className="px-1 text-red-700 hover:font-bold"
                  >
                    ✕
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => setOther((x) => [...x, { label: "", amount: "" }])}
                className="self-start text-[12px] font-medium text-brand hover:underline"
              >
                + Other charge (packing, labor…)
              </button>
            </SideSection>

            {/* Lower row: Billing Location & Invoice Date */}
            <SideSection title="Location & Invoice Date">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Billing Location" required error={err?.fieldErrors?.locationId}>
                  {editFinal && <input type="hidden" name="locationId" value={initial?.locationId ?? ""} />}
                  <Select name={editFinal ? undefined : "locationId"} defaultValue={initial?.locationId ?? defaultLocationId ?? ""} required disabled={!!editFinal}>
                    {locations.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Invoice Date" required>
                  <Input
                    type="date"
                    name="docDate"
                    defaultValue={initial?.docDate ?? new Date().toISOString().slice(0, 10)}
                    required
                  />
                </Field>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {priceGroups.length > 0 ? (
                  <Field label="Price group">
                    <Select name="priceGroupId" value={priceGroup} onChange={(e) => changePriceGroup(e.target.value)}>
                      <option value="">Standard</option>
                      {priceGroups.map((pg) => (
                        <option key={pg.id} value={pg.id}>
                          {pg.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ) : (
                  <div />
                )}
                <Field label="Reference / PO no.">
                  <Input name="referenceNo" defaultValue={initial?.referenceNo ?? ""} placeholder="e.g. PO-8821" />
                </Field>
              </div>
            </SideSection>

            <SideSection title="Notes">
              <Textarea
                name="notes"
                rows={2}
                defaultValue={initial?.notes ?? ""}
                placeholder="Printed on customer invoice / notes for staff"
              />
            </SideSection>
          </>
        }
        footer={editFinal ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-end justify-between">
              <span className="text-[12px] font-semibold text-ink-soft">New total</span>
              <span className="text-[26px] font-bold leading-none tabular-nums text-brand-2">{fmt(t.grand, sym)}</span>
            </div>
            {extraDue > 0.005 && (
              <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2">
                <div className="mb-1.5 flex items-center justify-between text-[12px]">
                  <span className="font-semibold text-amber-800">Collect now</span>
                  <span className="text-amber-800">extra <b className="tabular-nums">{fmt(extraDue, sym)}</b></span>
                </div>
                <div className="grid grid-cols-[1fr_1fr_88px] gap-1.5">
                  <Select value={payMethodId} onChange={(e) => setPayMethodId(e.target.value)} className="!h-8 text-[12px]" aria-label="Payment method">
                    {methods.filter((m) => m.kind !== "credit").map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </Select>
                  <Select value={payAccountId} onChange={(e) => setPayAccountId(e.target.value)} className="!h-8 text-[12px]" aria-label="Account">
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </Select>
                  <Input value={collectText ?? String(extraDue)} onChange={(e) => setCollectText(e.target.value.replace(/[^0-9.]/g, ""))} onFocus={(e) => e.target.select()} inputMode="decimal" aria-label="Amount collected now" className="!h-8 text-right text-[12.5px] font-semibold tabular-nums" />
                </div>
              </div>
            )}
            <div className={`rounded-md border px-3 py-2 text-[12px] leading-snug ${editBlocked ? "border-red-200 bg-red-50 text-red-800" : "border-line bg-zebra text-ink-soft"}`}>
              Already paid <b className="text-ink">{fmt(editFinal.paid, sym)}</b>.{" "}
              {extraDue > 0.005
                ? isWalkIn
                  ? leftDue > 0.005
                    ? <>A walk-in bill must be paid in full — collect <b>{fmt(extraDue, sym)}</b> now, or pick the customer&apos;s account.</>
                    : <>The extra <b>{fmt(extraDue, sym)}</b> is collected now.</>
                  : leftDue > 0.005
                    ? <>{collectNow > 0 ? <>{fmt(collectNow, sym)} collected now; </> : null}<b className="text-amber-700">{fmt(leftDue, sym)}</b> becomes due on the customer&apos;s account.</>
                    : <>The extra <b>{fmt(extraDue, sym)}</b> is collected now.</>
                : t.grand.lt(Number(editFinal.paid) - 0.005)
                ? isWalkIn
                  ? <>Hand back <b className="text-green-700">{fmt(new Decimal(editFinal.paid).minus(t.grand), sym)}</b> to the customer — it is taken off the payment.</>
                  : <>The difference <b className="text-green-700">{fmt(new Decimal(editFinal.paid).minus(t.grand), sym)}</b> is kept as the customer&apos;s advance.</>
                : <>Payments stay as they are.</>}
              {err && !pending && <div className="mt-1 font-semibold text-red-700">{err.message}</div>}
            </div>
            <div className="grid grid-cols-5 gap-2">
              <LinkButton href={`/sales/${id}`} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton>
              <Button type="submit" disabled={pending || !lines.length || editBlocked} hotkey="Ctrl+S" onClick={() => setSubmitStatus("final")} className="col-span-3 font-bold">
                {pending ? "Saving…" : collectNow > 0 ? `Save & collect ${fmt(collectNow, sym)}` : "Save changes"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-end justify-between">
              <div className="flex flex-col">
                <span className="text-[12px] font-semibold text-ink-soft">Grand total</span>
                {dueAmount > 0 && (
                  <span className="text-[11.5px] font-bold text-red-600 flex items-center gap-1">
                    <span>Due:</span>
                    <span>{fmt(dueAmount, sym)}</span>
                  </span>
                )}
              </div>
              <div className="text-right">
                <span className="text-[26px] font-bold leading-none tabular-nums text-brand-2">
                  {fmt(t.grand, sym)}
                </span>
                {payMode === "multi" && multiPayments.length > 0 && (
                  <div className="text-[11px] font-semibold text-indigo-600 mt-0.5">
                    ✓ {multiPayments.length} split payments
                  </div>
                )}
              </div>
            </div>

            {/* Dedicated Multiple Payment Option directly in the Sale Bar */}
            <button
              type="button"
              onClick={() => {
                setPayMode("multi");
                setPayModalOpen(true);
              }}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-indigo-300 bg-indigo-50/90 hover:bg-indigo-100 hover:border-indigo-400 text-indigo-800 text-[12.5px] font-bold transition-all shadow-2xs active:scale-[0.99]"
              title="Open multiple payment / split payment modal"
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[11px] text-white">
                ⚡
              </span>
              <span>Multiple Payment / Split</span>
              {multiPayments.length > 0 && (
                <span className="rounded-full bg-indigo-600 px-1.5 py-0.2 text-[10px] font-bold text-white">
                  {multiPayments.length} methods
                </span>
              )}
            </button>

            {/* primary action gets its own row so its label and hotkey never clip in the side panel */}
            <div className="grid grid-cols-2 gap-2">
              <LinkButton
                href={id ? `/sales/${id}` : "/sales"}
                variant="secondary"
                hotkey="Esc"
                data-hotkey="cancel"
              >
                Cancel
              </LinkButton>
              {asOrder ? <span /> : (
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={pending || !lines.length}
                  onClick={() => setSubmitStatus("draft")}
                >
                  {pending && submitStatus === "draft" ? "Saving…" : "Save draft"}
                </Button>
              )}
            </div>
            <Button
              type="submit"
              disabled={pending || !lines.length || (asOrder ? orderPast : dueAmount > 0 && isWalkIn)}
              hotkey="Ctrl+S"
              onClick={() => setSubmitStatus("final")}
              className="w-full font-bold"
            >
              {pending && submitStatus === "final"
                ? "Processing…"
                : asOrder
                ? `Book order · ${orderAt.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short" })}${actualPayAmount > 0 ? ` · ${fmt(actualPayAmount, sym)} advance` : ""}`
                : dueAmount > 0 && actualPayAmount === 0
                ? "Bill on Credit"
                : dueAmount > 0
                ? "Bill & Due"
                : "Bill & Finalise"}
            </Button>
          </div>
        )}
      >
        {err && (
          <div className="mb-3">
            <Alert>
              {err.message}
              {err.fieldErrors?.lines && ` — ${err.fieldErrors.lines.join(", ")}`}
            </Alert>
          </div>
        )}

        <div className="mb-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <div className="flex-1 min-w-0">
            <ProductPicker
              onPick={add}
              onAddCustom={addCustom}
              priceKind="sale"
              autoFocus={!id}
              placeholder="Search product by name, SKU, or barcode (or type name & press Enter to add)…"
            />
          </div>
          <button
            type="button"
            onClick={() => addCustom("")}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/80 px-4 text-[13px] font-semibold text-indigo-700 hover:bg-indigo-100 hover:border-indigo-300 active:scale-[0.98] transition-all shadow-xs"
          >
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white shadow-xs">
              +
            </span>
            <span>Add Custom Item</span>
          </button>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200/90 bg-white shadow-xs">
          <table className="w-full min-w-[720px] border-collapse text-[13px]">
            <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="w-10 px-3 py-3 text-center">#</th>
                <th className="min-w-[220px] px-3 py-3 text-left">Product / Item</th>
                <th className="w-24 px-3 py-3 text-right">Qty</th>
                {col.unit_price && <th className="w-28 px-3 py-3 text-right">Unit Price</th>}
                {col.tax_mode && <th className="w-20 px-2 py-3 text-center">Tax Mode</th>}
                {col.discount && <th className="w-36 px-2 py-3 text-right">Discount</th>}
                {col.tax && <th className="w-32 px-2 py-3 text-left">Tax</th>}
                <th className="w-32 px-3 py-3 text-right">Line Total</th>
                <th className="w-10 px-2 py-3 text-center"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lines.length === 0 && (
                <tr>
                  <td colSpan={colCount} className="py-14 text-center">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-indigo-50 text-indigo-600 mb-3">
                      <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
                      </svg>
                    </div>
                    <p className="text-[14px] font-semibold text-slate-900">No items added to this invoice</p>
                    <p className="text-[12.5px] text-slate-500 max-w-sm mx-auto mt-1 mb-4">
                      Search products from your catalog above, or click below to enter an ad-hoc custom item.
                    </p>
                    <button
                      type="button"
                      onClick={() => addCustom("")}
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-[12.5px] font-semibold text-white shadow-sm hover:bg-indigo-700 active:scale-[0.98] transition-all"
                    >
                      <span>+ Add Custom Item</span>
                    </button>
                  </td>
                </tr>
              )}
              {lines.map((l, i) => {
                const m = lineMath(l);
                const isCustomLine = l.isCustom || l.variationId === 0;
                return (
                  <tr key={l.key} className={`transition-colors ${isCustomLine ? "bg-indigo-50/20 hover:bg-indigo-50/40" : "hover:bg-slate-50/60"}`}>
                    <td className="px-3 py-2.5 text-center text-[12px] font-medium text-slate-400">
                      {i + 1}
                      <input type="hidden" name={`lines[${i}].variationId`} value={l.variationId} />
                      <input type="hidden" name={`lines[${i}].name`} value={l.name} />
                      <input type="hidden" name={`lines[${i}].description`} value={l.name} />
                      <input type="hidden" name={`lines[${i}].note`} value={l.note} />
                      {!col.unit_price && <input type="hidden" name={`lines[${i}].unitPrice`} value={l.unitPrice} />}
                      {!col.tax_mode && <input type="hidden" name={`lines[${i}].priceMode`} value={l.priceMode} />}
                      {!col.discount && <><input type="hidden" name={`lines[${i}].discountType`} value={l.discountType} /><input type="hidden" name={`lines[${i}].discountValue`} value={l.discountValue} /></>}
                      {!col.tax && <input type="hidden" name={`lines[${i}].taxCategoryId`} value={l.taxCategoryId} />}
                    </td>
                    <td className="px-3 py-2.5">
                      {isCustomLine ? (
                        <div className="space-y-1">
                          <input
                              type="text"
                              value={l.name}
                              onChange={(e) => set(l.key, { name: e.target.value })}
                              placeholder="Enter item name…"
                              className="h-8 w-full rounded-md border border-indigo-300 bg-white px-2.5 text-[12.5px] font-medium text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 transition-colors"
                              autoFocus={l.name === "Custom Item" || !l.name}
                            />
                          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                            <span className="inline-flex items-center rounded-full bg-indigo-100 px-1.5 py-px text-[10px] font-semibold text-indigo-700">Custom</span>
                            <span>No stock deduction</span>
                          </div>
                          <LineDescription value={l.note} onChange={(v) => set(l.key, { note: v })} />
                        </div>
                      ) : (
                        <div className="space-y-0.5">
                          <div className="font-semibold text-slate-900 leading-snug">{l.name}</div>
                          <div className="font-mono text-[11px] text-slate-400 flex items-center gap-1.5">
                            <span>{l.sku}</span>
                            {l.unit && <span>· {l.unit}</span>}
                            {l.trackBatches && <Badge tone="blue">batch</Badge>}
                          </div>
                          <LineDescription value={l.note} onChange={(v) => set(l.key, { note: v })} />
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2.5">
                      <Input
                        name={`lines[${i}].quantity`}
                        value={l.quantity}
                        onChange={(e) => set(l.key, { quantity: e.target.value })}
                        className="h-8 !px-2 text-right font-medium tabular-nums text-[13px]"
                        inputMode="decimal"
                        onFocus={(e) => e.target.select()}
                      />
                    </td>
                    {col.unit_price && (
                    <td className="px-2 py-2.5">
                      <Input
                        name={`lines[${i}].unitPrice`}
                        value={l.unitPrice}
                        onChange={(e) => set(l.key, { unitPrice: e.target.value })}
                        className="h-8 !px-2 text-right font-medium tabular-nums text-[13px]"
                        inputMode="decimal"
                        onFocus={(e) => e.target.select()}
                      />
                    </td>
                    )}
                    {col.tax_mode && (
                    <td className="px-1.5 py-2.5">
                      <Select
                        name={`lines[${i}].priceMode`}
                        value={l.priceMode}
                        onChange={(e) =>
                          set(l.key, { priceMode: e.target.value as "inclusive" | "exclusive" })
                        }
                        className="!h-8 !px-1.5 text-[12px]"
                      >
                        <option value="inclusive">Inc</option>
                        <option value="exclusive">Exc</option>
                      </Select>
                    </td>
                    )}
                    {col.discount && (
                    <td className="px-1.5 py-2.5">
                      <div className="flex gap-1">
                        <Select
                          name={`lines[${i}].discountType`}
                          value={l.discountType}
                          onChange={(e) =>
                            set(l.key, { discountType: e.target.value as EditLine["discountType"] })
                          }
                          className="!h-8 !w-13 !px-1 text-[12px]"
                        >
                          <option value="">—</option>
                          <option value="percentage">%</option>
                          <option value="fixed">{sym}</option>
                        </Select>
                        <Input
                          name={`lines[${i}].discountValue`}
                          value={l.discountValue}
                          onChange={(e) => set(l.key, { discountValue: e.target.value })}
                          className="!h-8 !w-16 !px-1.5 text-right tabular-nums text-[12px]"
                          inputMode="decimal"
                        />
                      </div>
                    </td>
                    )}
                    {col.tax && (
                    <td className="px-1.5 py-2.5">
                      <Select
                        name={`lines[${i}].taxCategoryId`}
                        value={l.taxCategoryId}
                        onChange={(e) => {
                          const c = taxCats.find((x) => String(x.id) === e.target.value);
                          set(l.key, { taxCategoryId: e.target.value, taxRate: c?.rate ?? 0 });
                        }}
                        className="!h-8 !px-1.5 text-[12px]"
                      >
                        <option value="">0% (None)</option>
                        {taxCats.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.rate}%)
                          </option>
                        ))}
                      </Select>
                    </td>
                    )}
                    <td className="px-3 py-2.5 text-right">
                      <div className="font-semibold text-slate-900 tabular-nums text-[13.5px]">
                        {fmt(m.total, sym)}
                      </div>
                      {m.tax.gt(0) && (
                        <div className="text-[10.5px] text-slate-400 tabular-nums">
                          tax {fmt(m.tax, sym)}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-center">
                      <button
                        type="button"
                        onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600 transition-colors"
                        title="Remove line"
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {lines.length > 0 && (
              <tfoot className="border-t-2 border-slate-200 bg-slate-50/80 text-[12.5px] font-medium text-slate-600">
                <tr>
                  <td colSpan={2} className="px-3 py-2.5">
                    <span className="font-semibold text-slate-900">{lines.length}</span>{" "}
                    {lines.length === 1 ? "item" : "items"}
                  </td>
                  <td className="px-2 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {lines.reduce((a, l) => a + Number(l.quantity || 0), 0)}
                  </td>
                  <td colSpan={Math.max(1, colCount - 5)} className="px-2 py-2.5 text-right text-slate-500">
                    Subtotal (excl. invoice disc):
                  </td>
                  <td className="px-3 py-2.5 text-right font-bold text-slate-900 tabular-nums text-[13.5px]">
                    {fmt(t.subtotal, sym)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </EditorLayout>
      {payModalOpen && (
        <CollectPaymentModal
          title={`Collect Payment — ${id ? `Draft #${id}` : "Sale Invoice"}`}
          total={payableNumber.toFixed(2)}
          subtitle={walletUse > 0 ? `Bill ${fmt(grandTotalNumber, sym)} − ${fmt(walletUse, sym)} from wallet` : undefined}
          sym={sym}
          methods={methods}
          accounts={accounts}
          customer={selectedCustomer}
          canCredit={!isWalkIn}
          confirmLabel="Apply Split to Invoice"
          onClose={() => setPayModalOpen(false)}
          onConfirm={(pays: PaymentLineItem[]) => {
            setMultiPayments(pays);
            setPayMode("multi");
            setPayModalOpen(false);
            const paid = pays
              .filter((p) => !isCreditMethod(p.paymentMethodId))
              .reduce((sum, p) => sum + Number(p.amount || 0), 0);
            const cred = pays
              .filter((p) => isCreditMethod(p.paymentMethodId))
              .reduce((sum, p) => sum + Number(p.amount || 0), 0);
            toast(`Applied split: ${fmt(paid, sym)} collected${cred > 0 ? `, ${fmt(cred, sym)} on credit` : ""}`);
          }}
        />
      )}
    </form>
  );
}

/**
 * Per-line description (stored as the line's note): printed under the item on the bill, the shared invoice and the PDF.
 * Collapsed to a small "+ Description" link until used, so the grid stays compact.
 */
function LineDescription({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(!!value);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-0.5 text-[11px] font-medium text-indigo-600 hover:text-indigo-800 hover:underline">
        + Description
      </button>
    );
  }
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => { if (!value.trim()) setOpen(false); }}
      autoFocus={!value}
      rows={value.includes("\n") ? 2 : 1}
      maxLength={500}
      placeholder="Description — size, colour, serial, work done…"
      aria-label="Item description"
      className="mt-1 block w-full resize-y rounded-md border border-slate-200 bg-white px-2 py-1 text-[12px] leading-snug text-slate-700 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
    />
  );
}

/** Local calendar date as YYYY-MM-DD (what <input type="date"> uses). */
function localYmd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
