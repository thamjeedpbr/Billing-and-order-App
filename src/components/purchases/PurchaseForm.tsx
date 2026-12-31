"use client";
import { branchRepick, payChoices } from "@/lib/payments/branch-accounts";
import { MultiPayField, splitProblem, type SplitLine } from "@/components/payments/MultiPay";
import { splitTotal } from "@/lib/payments/multi-pay";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { checkSupplierBillAction, purchaseFormAction } from "@/lib/services/purchases";
import { counterBalance } from "@/lib/services/counter-money";
import type { SupplierBillRule } from "@/lib/supplier-bill";
import type { CustomerOption } from "@/lib/services/sale-options";
import { Alert, Button, Checkbox, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideMore, SideSection, Steps } from "@/components/ui/EditorLayout";
import { useMinimisable } from "@/components/ui/useMinimisable";
import { readFields, writeFields } from "@/components/ui/formFields";
import { Icon } from "@/components/shell/icons";
import { toast } from "@/components/ui/toast";
import { CustomerPicker } from "@/components/sales/CustomerPicker";
import type { PickedVariation } from "@/components/documents/ProductPicker";
import { LineGrid } from "@/components/documents/LineGrid";
import { BillPicker, uploadBills } from "./SupplierBills";
import type { ShrunkBill } from "./shrinkBill";
import { fmt, totalsMath, type EditLine } from "@/components/documents/money";
import { heldInFor, InvestorStakes, MoneyFrom, stakesReady, stakesTotal, useInvestCandidates, type StakeRow } from "@/components/investments/PayWithInvestors";
import type { InvestCandidate } from "@/lib/services/investment-deals";
import type { PaymentAccountOption, PaymentMethodOption } from "@/lib/payments/account-fit";
import { plainSigns } from "@/lib/currency-signs";

type Opt = { id: number; name: string };
type Supplier = Opt & { mobile?: string | null };
type Method = Opt & { kind?: string; defaultAccountId?: number | null; allowedInPurchase?: boolean; branches?: PaymentMethodOption["branches"] };
const NONE: never[] = [];
type Charge = { label: string; amount: string };
/** investors: modules/investments.md — investors' money pays all or part of it (Pay with investors on this save) */
type PayMode = "full" | "credit" | "custom" | "investors";
export type PurchaseInitial = { id: number; contactId: number | null; locationId: number | null; docDate: string; expectedAt: string | null; referenceNo: string | null; notes: string | null; discountType: string | null; discountValue: string; shippingCharges: string; otherCharges: Charge[]; lines: EditLine[] };

/** Dock snapshot: the controlled state, plus the plain inputs read from the form by name (see formFields.ts). */
const PLAIN_FIELDS = ["referenceNo", "locationId", "docDate", "expectedAt", "notes"] as const;
export type PurchaseDockState = { lines: EditLine[]; supplierId: string; arrived: boolean; payMode: PayMode; payMethodId: string; payAccountId: string; customPayAmount: string; split?: SplitLine[] | null; discountType: string; discountValue: string; shipping: string; other: Charge[]; showCharges: boolean; fields: Record<string, string> };

const MORE_COLS_KEY = "purchase.moreColumns";

/**
 * Buy stock (docs/mockups/simple-everyday.html, mock-up 1), laid out like the bill screen: who you bought from, what,
 * and how it is paid, then one button. A new purchase can bring the stock in and record the payment on the same save
 * (services/purchases.ts createPurchase); an edited one is still "ordered", so it only changes the order itself.
 */
export function PurchaseForm({ initial, suppliers, locations, taxCats, methods: allMethods = NONE, accounts: allAccounts = NONE, defaultLocationId, sym, billRule, canReceive = false, canPay = false, canAddProduct = false, canAttachBill = false, canInvest = false, received = false }: {
  /** investments.invest + purchase.add_payment, module on: offer Investors as a way of paying */
  canInvest?: boolean;
  /** purchase.attach_bill: photos / PDF of the supplier's bill, uploaded once the purchase is saved */
  canAttachBill?: boolean;
  /** product.create: a scanned barcode no item has can be added as a product right here */
  canAddProduct?: boolean;
  initial: PurchaseInitial | null; suppliers: Supplier[]; locations: Opt[]; taxCats: Array<Opt & { rate: number }>; methods?: Method[]; accounts?: Opt[]; defaultLocationId: number | null; sym: string; billRule?: SupplierBillRule;
  /** purchase.receive: may answer "Yes, it is here" so the stock comes in on save */
  canReceive?: boolean;
  /** purchase.add_payment: may pay the supplier while saving */
  canPay?: boolean;
  /** editing a purchase whose stock is already in: saving takes it out and brings it in again (editReceivedPurchaseTx) */
  received?: boolean;
}) {
  const id = initial?.id ?? null;
  const isNew = !id;
  const [state, formAction, pending] = useActionState(purchaseFormAction.bind(null, id), null);
  const router = useRouter();
  const [bills, setBills] = useState<ShrunkBill[]>([]);
  const [uploading, setUploading] = useState(false);
  useEffect(() => {
    if (!state?.ok) return;
    const no = state.data.docNo ?? "", pid = state.data.id;
    let live = true;
    (async () => {
      // the bill goes up after the purchase is saved; a failed upload keeps the purchase (add it again on its page)
      if (bills.length) {
        setUploading(true);
        const up = await uploadBills(pid, bills);
        if (!live) return;
        setUploading(false);
        if (up.failed) toast(`Purchase ${no} saved, but ${up.failed} bill file${up.failed > 1 ? "s" : ""} did not upload: ${up.error}. Add ${up.failed > 1 ? "them" : "it"} on the purchase page.`, "error");
        else setBills([]);
      }
      if (state.data.needsDetails) { toast(`Purchase ${no} saved. Type the batch or expiry to bring the stock in.`, "info"); router.push(`/purchases/${pid}/receive`); return; }
      const un = state.data.untracked ?? [];
      if (un.length) toast(`Purchase ${no} saved, but ${un.slice(0, 3).join(", ")}${un.length > 3 ? ` and ${un.length - 3} more` : ""} ${un.length === 1 ? "was" : "were"} not added to stock: Track stock is off.${state.data.dealNo ? ` Investors pay through ${state.data.dealNo}.` : ""}`, "error");
      else toast(id ? "Purchase updated" : `${state.data.received ? `Purchase ${no} saved, stock is in` : `Purchase ${no} saved`}${state.data.dealNo ? ` · investors pay through ${state.data.dealNo}` : ""}`);
      router.push(`/purchases/${pid}${!id && state.data.received ? "?received=1" : ""}`);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per save result
  }, [state]);
  const err = state && !state.ok ? state.error : null;
  useEffect(() => { if (err && err.code !== "VALIDATION") toast(err.message, "error"); }, [err]);
  const fe = err?.fieldErrors ?? {};

  // ---- who ----
  const [supList, setSupList] = useState<CustomerOption[]>(() => suppliers.map((s) => ({ id: s.id, name: s.name, mobile: s.mobile ?? null, isDefault: false, creditLimit: null, due: "0" })));
  const [supplierId, setSupplierId] = useState<string>(initial?.contactId ? String(initial.contactId) : "");
  const supplier = supList.find((s) => String(s.id) === supplierId) ?? null;
  // what we already owe them, shown under their name (needs payment.pay_contact_due; otherwise simply not shown)
  useEffect(() => {
    const sid = Number(supplierId); if (!sid) return;
    let live = true;
    counterBalance(sid, "out").then((b) => { if (live && b) setSupList((l) => l.map((s) => (s.id === sid ? { ...s, due: b.balance } : s))); }).catch(() => {});
    return () => { live = false; };
  }, [supplierId]);
  // Supplier bill number: warn about one already entered (same supplier, same year) before Save; the server checks again.
  const form = useRef<HTMLFormElement>(null);
  const [billWarn, setBillWarn] = useState<string | null>(null);
  const checkBill = (contact = supplierId) => {
    if (!billRule?.unique || !form.current) return;
    const fd = new FormData(form.current);
    const contactId = Number(contact || 0), referenceNo = String(fd.get("referenceNo") ?? ""), docDate = String(fd.get("docDate") ?? "");
    if (!contactId || !referenceNo.trim()) { setBillWarn(null); return; }
    checkSupplierBillAction({ contactId, referenceNo, docDate, excludeId: id }).then(setBillWarn, () => setBillWarn(null));
  };

  // ---- what ----
  const [lines, setLines] = useState<EditLine[]>(initial?.lines ?? []);
  // a product at its last purchase cost, or a custom (non-stock) line
  const makeLine = (v: PickedVariation): EditLine => ({ key: `${v.variationId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, variationId: v.variationId, name: v.name + (v.variation !== "DEFAULT" ? ` - ${v.variation}` : ""), sku: v.sku, unit: v.unit ?? "", quantity: "1", unitPrice: String(Number(v.purchasePriceExc ?? 0)), priceMode: "exclusive", discountType: "", discountValue: "0", taxCategoryId: v.taxCategoryId ? String(v.taxCategoryId) : "", taxRate: Number(v.taxRate ?? 0), sellPriceInc: "", note: "", trackBatches: !!v.trackBatches, trackExpiry: !!v.trackExpiry, noStock: v.manageStock === false, groupPrices: { "": String(Number(v.purchasePriceExc ?? 0)) } });
  const makeCustom = (name: string): EditLine => ({ key: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, variationId: 0, name: name.trim() || "Custom Item", sku: "CUSTOM", unit: "pc", quantity: "1", unitPrice: "0", priceMode: "exclusive", discountType: "", discountValue: "0", taxCategoryId: "", taxRate: 0, sellPriceInc: "", note: "", trackBatches: false, trackExpiry: false, isCustom: true });
  // Rarely used columns (tax in or out of the cost, a discount per item, a new selling price) stay off until asked for;
  // a purchase that already uses one shows them. The choice is remembered on this device.
  const usesMore = (initial?.lines ?? []).some((l) => l.priceMode === "inclusive" || Number(l.discountValue) > 0 || Number(l.sellPriceInc) > 0);
  const [moreCols, setMoreCols] = useState(usesMore);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the device preference once on mount
  useEffect(() => { try { if (localStorage.getItem(MORE_COLS_KEY) === "1") setMoreCols(true); } catch { /* not kept */ } }, []);
  const toggleMoreCols = (on: boolean) => { setMoreCols(on); try { localStorage.setItem(MORE_COLS_KEY, on ? "1" : "0"); } catch { /* not kept */ } };

  // ---- money ----
  const [discountType, setDiscountType] = useState(initial?.discountType ?? "");
  const [discountValue, setDiscountValue] = useState(initial ? String(Number(initial.discountValue || 0)) : "0");
  const [shipping, setShipping] = useState(String(Number(initial?.shippingCharges ?? 0)));
  const [other, setOther] = useState<Charge[]>((initial?.otherCharges ?? []).map((c) => ({ ...c, amount: String(Number(c.amount || 0)) })));
  const [showCharges, setShowCharges] = useState(() => Number(initial?.discountValue ?? 0) > 0 || Number(initial?.shippingCharges ?? 0) > 0 || (initial?.otherCharges?.length ?? 0) > 0);
  const t = totalsMath(lines, { discountType, discountValue, shippingCharges: shipping, other });
  const grand = t.grand.toNumber();

  // ---- has it arrived, and how is it paid (a new purchase only) ----
  const [arrived, setArrived] = useState(isNew && canReceive);
  const needsDetails = arrived && lines.some((l) => l.trackBatches || l.trackExpiry);
  const untracked = lines.filter((l) => l.noStock && !l.isCustom && l.variationId !== 0).map((l) => l.name);
  // "Pay later" is the credit choice, so only the methods that move money are offered
  // a branch with its own payment accounts shows only its ways of paying
  const [locationId, setLocationId] = useState(String(initial?.locationId ?? defaultLocationId ?? locations[0]?.id ?? ""));
  const { methods, accounts } = useMemo(() => payChoices(allMethods, allAccounts, Number(locationId) || null), [allMethods, allAccounts, locationId]);
  const payMethods = useMemo(() => methods.filter((m) => m.kind !== "credit" && m.allowedInPurchase !== false), [methods]);
  const offerPay = isNew && canPay && payMethods.length > 0;
  // starts on Pay later: nothing leaves the drawer unless the user says so, and the button always names what will happen
  const [payMode, setPayMode] = useState<PayMode>("credit");
  const [payMethodId, setPayMethodId] = useState(() => (payMethods[0] ? String(payMethods[0].id) : ""));
  const [payAccountId, setPayAccountId] = useState(() => (payMethods[0]?.defaultAccountId ? String(payMethods[0].defaultAccountId) : ""));
  const [customPayAmount, setCustomPayAmount] = useState("");
  const [split, setSplit] = useState<SplitLine[] | null>(null); // Multi-pay
  const choosePay = (m: PayMode) => { setPayMode(m); setSplit(null); };
  const pickMethod = (v: string) => { setPayMethodId(v); const m = payMethods.find((x) => String(x.id) === v); setPayAccountId(m?.defaultAccountId ? String(m.defaultAccountId) : ""); };
  const pickLocation = (v: string) => {
    setLocationId(v);
    const next = branchRepick(payChoices(allMethods, allAccounts, Number(v) || null).methods.filter((m) => m.kind !== "credit" && m.allowedInPurchase !== false), payMethodId);
    if (!next) return;
    setPayMethodId(next.method ? String(next.method.id) : ""); setPayAccountId(next.accountId ? String(next.accountId) : ""); setSplit(null);
  };
  const topMethods = payMethods.slice(0, 3), restMethods = payMethods.slice(3);
  // ---- investors' money (Pay with investors on this save) ----
  const investing = offerPay && canInvest && payMode === "investors";
  const [invRows, setInvRows] = useState<StakeRow[]>([]);
  const [invFrom, setInvFrom] = useState<{ m: number | null; a: number | null }>({ m: null, a: null });
  const [restNow, setRestNow] = useState(false);
  const [restFrom, setRestFrom] = useState<{ m: number | null; a: number | null }>({ m: null, a: null });
  // the investors who can put money in — loaded once the Investor way of paying is picked
  const [cands, setCands] = useState<InvestCandidate[] | null>(null);
  const invTotal = investing ? stakesTotal(invRows).toNumber() : 0;
  const invOver = invTotal > grand + 0.005;
  const invRest = Math.max(0, Math.round((grand - invTotal) * 100) / 100);
  const invReady = !investing || (stakesReady(invRows, cands, invFrom) && invTotal > 0 && !invOver && (!restNow || invRest <= 0.005 || !!restFrom.m));
  // left out, the server pays from the account their money came into
  const invHeld = investing ? heldInFor(invRows, cands) : null;
  const investJson = investing ? JSON.stringify({
    paymentMethodId: invHeld ? null : invFrom.m, accountId: invHeld ? null : invFrom.a, referenceNo: null, note: null,
    stakes: invRows.map((r) => ({ investorId: r.investorId, amount: r.amount, sharePct: r.sharePct })),
    rest: restNow && invRest > 0.005 ? { amount: invRest, paymentMethodId: restFrom.m, accountId: restFrom.a } : null,
  }) : "";
  const payNow = !offerPay || payMode === "credit" || payMode === "investors" ? 0 : split ? Math.min(splitTotal(split).toNumber(), grand) : payMode === "full" ? grand : Math.max(0, Math.min(Number(customPayAmount || 0), grand));
  const left = investing ? (restNow ? 0 : invRest) : Math.max(0, Math.round((grand - payNow) * 100) / 100);
  const owedAfter = supplier ? Number(supplier.due) + left : left;

  // The dock: controlled state is saved as is; the plain inputs are read from the form by name and written back on restore.
  const min = useMinimisable<PurchaseDockState>({
    title: id ? "Edit purchase" : "Buy stock", icon: "truck",
    subtitle: () => `${supplier?.name ?? "No supplier yet"}, ${lines.length} item${lines.length === 1 ? "" : "s"}, ${fmt(t.grand, sym)}`,
    getState: () => ({ lines, supplierId, arrived, payMode, payMethodId, payAccountId, customPayAmount, split, discountType, discountValue, shipping, other, showCharges, fields: readFields(form.current, PLAIN_FIELDS) }),
    applyState: (s) => {
      setLines(s.lines); setSupplierId(s.supplierId); setArrived(isNew && canReceive && (s.arrived ?? true)); setPayMode(s.payMode ?? "credit"); if (s.payMethodId) setPayMethodId(s.payMethodId); setPayAccountId(s.payAccountId ?? ""); setCustomPayAmount(s.customPayAmount ?? ""); setSplit(s.split ?? null);
      setDiscountType(s.discountType); setDiscountValue(s.discountValue); setShipping(s.shipping); setOther(s.other); setShowCharges(!!s.showCharges || Number(s.discountValue) > 0 || Number(s.shipping) > 0 || s.other.length > 0);
      if (s.fields.locationId) setLocationId(s.fields.locationId);
      writeFields(form.current, s.fields);
    },
  });

  const steps = [
    { label: "Supplier", done: supplierId !== "" },
    { label: "Items", done: lines.length > 0 },
    { label: "Payment", done: lines.length > 0 && supplierId !== "" && (payMode !== "custom" || !!split || customPayAmount !== "") },
  ];
  const num = "!h-[34px] !px-2 text-right tabular-nums";
  const locationName = locations.find((l) => String(l.id) === locationId)?.name ?? null;
  const moreBad = !!(fe.locationId || fe.docDate);
  const canSave = !pending && !uploading && lines.length > 0 && supplierId !== "" && invReady && !splitProblem(split, grand, sym, { part: true });
  const saveLabel = uploading ? "Uploading the bill…" : !isNew ? "Save changes"
    : pending ? "Saving"
    : investing ? (restNow && invRest > 0.005 ? `Save, pay ${fmt(invTotal + invRest, sym)} (investors ${fmt(invTotal, sym)})` : `Save purchase, investors pay ${fmt(invTotal, sym)}`)
    : payNow > 0 && left > 0.005 ? `Save purchase, pay ${fmt(payNow, sym)} now`
    : payNow > 0 ? `Save purchase and pay ${fmt(payNow, sym)}`
    : arrived ? "Save purchase" : "Save order";

  return (
    <form ref={form} action={formAction} data-hotkey-form className="contents">
      {isNew && arrived && <input type="hidden" name="receiveNow" value="on" />}
      <input type="hidden" name="payAmount" value={isNew ? String(payNow) : "0"} />
      <input type="hidden" name="paymentMethodId" value={payNow > 0 ? payMethodId : ""} />
      <input type="hidden" name="payAccountId" value={payNow > 0 ? payAccountId : ""} />
      <input type="hidden" name="paySplit" value={payNow > 0 && split ? JSON.stringify(split) : ""} />
      <input type="hidden" name="invest" value={investJson} />
      <EditorLayout backHref={id ? `/purchases/${id}` : "/purchases"} title={id ? "Edit purchase" : "Buy stock"}
        subtitle={id ? (received ? "Stock is in. Saving takes it out and brings it in again with these items, quantities and prices, on the purchase date, with the same batches." : "Not received yet. Stock comes in when you receive it.") : undefined}
        hints={[["F3", "Find item"], ["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        onMinimise={min.minimise} restored={min.restored}
        actions={isNew ? <Steps steps={steps} /> : undefined}
        side={<>
          <SideSection title="Supplier" step={1}>
            <CustomerPicker party="supplier" searchKind="supplier" customers={supList} value={supplierId} sym={sym} autoOpen={isNew}
              onAdded={(c) => setSupList((prev) => [c, ...prev])}
              onChange={(v) => { setSupplierId(v); checkBill(v); }} />
            {fe.contactId && <p className="text-[12.5px] text-stop">{fe.contactId.join(", ")}</p>}
            <Field label="Supplier's bill number" required={billRule?.required} hint={billRule?.required ? undefined : "If they gave you one"} error={fe.referenceNo ?? (billWarn ? [billWarn] : undefined)}>
              <Input name="referenceNo" defaultValue={initial?.referenceNo ?? ""} required={billRule?.required} onBlur={() => checkBill()} onChange={() => billWarn && setBillWarn(null)} />
            </Field>
            {canAttachBill && <BillPicker value={bills} onChange={setBills} />}
          </SideSection>

          <SideSection title="Purchase summary">
            <SumRow label={`Items (${lines.length})`} value={fmt(t.subtotal, sym)} />
            {t.tax.gt(0) && <SumRow label="Tax included" value={fmt(t.tax, sym)} />}
            {/* discount, transport and other charges: kept in the form while folded so the server always receives them */}
            <div className={showCharges ? "flex flex-col gap-2" : "hidden"}>
              <div className="flex items-center justify-between gap-2 text-[14px]">
                <span className="text-ink-soft">Discount{t.discount.gt(0) && <span className="ml-1.5 tabular-nums text-accent">-{fmt(t.discount, sym)}</span>}</span>
                <span className="flex items-center gap-1">
                  <Select name="discountType" value={discountType} onChange={(e) => setDiscountType(e.target.value)} className="!h-[34px] !w-[64px] !px-1.5 text-[13px]" aria-label="Discount type"><option value="">None</option><option value="percentage">%</option><option value="fixed">{plainSigns(sym)}</option></Select>
                  <Input name="discountValue" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} className={`${num} !w-[88px]`} inputMode="decimal" aria-label="Discount" />
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[14px]">
                <span className="text-ink-soft">Transport</span>
                <Input name="shippingCharges" value={shipping} onChange={(e) => setShipping(e.target.value)} className={`${num} !w-[120px]`} inputMode="decimal" aria-label="Transport charge" />
              </div>
              {other.map((o, i) => (
                <div key={i} className="flex items-center gap-1 text-[14px]">
                  <Input name={`other[${i}].label`} value={o.label} onChange={(e) => setOther((x) => x.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} placeholder="What for (loading, packing)" className="!h-[34px] flex-1" />
                  <Input name={`other[${i}].amount`} value={o.amount} onChange={(e) => setOther((x) => x.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} className={`${num} !w-[96px]`} inputMode="decimal" aria-label="Charge amount" />
                  <button type="button" onClick={() => setOther((x) => x.filter((_, j) => j !== i))} className="rounded-md p-1 text-ink-soft hover:bg-zebra hover:text-stop" aria-label="Remove charge"><Icon name="x" className="h-4 w-4" /></button>
                </div>
              ))}
              <button type="button" onClick={() => setOther((x) => [...x, { label: "", amount: "" }])} className="self-start text-[13.5px] font-semibold text-accent hover:underline">Add another charge</button>
              <p className="text-[12.5px] text-ink-soft">Transport and other charges are shared over the items, so each one&apos;s cost includes its part.</p>
            </div>
            {!showCharges && <button type="button" onClick={() => setShowCharges(true)} className="self-start text-[14px] font-semibold text-accent hover:underline">Add a discount, transport or another charge</button>}
            <div className="mt-1 rounded-[10px] bg-brand px-4 py-3 text-white">
              <div className="text-[13px] text-white/80">{id ? "New total" : "Total to pay"}</div>
              <div className="text-[30px] font-bold leading-tight tabular-nums">{fmt(t.grand, sym)}</div>
              {isNew && supplier && left > 0.005 && <div className="mt-1 text-[13px] text-white/80">{fmt(left, sym)} goes on {supplier.name}&apos;s account{Number(supplier.due) > 0.005 ? `. You will owe them ${fmt(owedAfter, sym)}.` : "."}</div>}
            </div>
          </SideSection>

          {isNew && canReceive && (
            <SideSection title="Has the stock arrived?">
              <div className="grid grid-cols-2 gap-2">
                <Choice on={arrived} onClick={() => setArrived(true)}>Yes, it is here</Choice>
                <Choice on={!arrived} onClick={() => setArrived(false)}>Not yet, it is coming</Choice>
              </div>
              <p className="text-[12.5px] text-ink-soft">
                {!arrived ? "Saved as an order. Receive it when the stock comes."
                  : needsDetails ? "Some items need a batch number or expiry date. You type them on the next screen, then the stock comes in."
                  : untracked.length && untracked.length === lines.length ? "The purchase is saved as received."
                  : "Stock goes up as soon as you save."}
              </p>
              {arrived && untracked.length > 0 && <p className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[12.5px]"><b>Not added to stock:</b> {untracked.join(", ")}. Track stock is off for {untracked.length === 1 ? "this product" : "these products"}. Turn it on in the product to count {untracked.length === 1 ? "it" : "them"}.</p>}
            </SideSection>
          )}

          {offerPay && (
            <SideSection title="How are you paying?" step={3}>
              <div className={`grid gap-2 ${canInvest ? "grid-cols-2" : "grid-cols-3"}`}>
                <Choice on={split ? left <= 0.005 : payMode === "full"} onClick={() => choosePay("full")}>Paid now</Choice>
                <Choice on={payMode === "credit"} onClick={() => choosePay("credit")}>Pay later</Choice>
                <Choice on={split ? left > 0.005 : payMode === "custom"} onClick={() => choosePay("custom")}>Part now</Choice>
                {canInvest && <Choice on={payMode === "investors"} onClick={() => choosePay("investors")}>Investor</Choice>}
              </div>
              {investing && <InvestorsPay cands={cands} setCands={setCands} rows={invRows} setRows={setInvRows} from={invFrom} setFrom={setInvFrom} restNow={restNow} setRestNow={setRestNow} restFrom={restFrom} setRestFrom={setRestFrom}
                grand={grand} total={invTotal} over={invOver} rest={invRest} supplierName={supplier?.name ?? null} methods={payMethods as PaymentMethodOption[]} accounts={accounts as PaymentAccountOption[]} sym={sym} />}
              {payMode !== "credit" && payMode !== "investors" && !split && (
                <div className="grid grid-cols-3 gap-2" role="group" aria-label="Paid by">
                  {topMethods.map((m) => <Choice key={m.id} on={payMethodId === String(m.id)} onClick={() => pickMethod(String(m.id))}><span className="truncate">{m.name}</span></Choice>)}
                  {restMethods.length > 0 && (
                    <Select value={topMethods.some((m) => String(m.id) === payMethodId) ? "" : payMethodId} onChange={(e) => e.target.value && pickMethod(e.target.value)} aria-label="Another way of paying"
                      className={`${restMethods.some((m) => String(m.id) === payMethodId) ? "!border-accent !bg-brand-soft font-medium !text-accent-2" : ""} ${topMethods.length >= 3 ? "col-span-3" : ""}`}>
                      <option value="">Another way</option>
                      {restMethods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </Select>
                  )}
                </div>
              )}
              {payMode !== "credit" && payMode !== "investors" && (grand > 0.005 || split) && (
                <MultiPayField split={split} onSplit={(l) => setSplit(l)} total={grand.toFixed(2)} sym={sym} methods={payMethods} accounts={accounts as PaymentAccountOption[]} paying part
                  typed={payMode === "custom" ? { methodId: Number(payMethodId), accountId: Number(payAccountId) || null, amount: customPayAmount } : null} />
              )}
              {split && left > 0.005 && <div className="flex items-center justify-between rounded-lg bg-zebra px-3 py-2 text-[14px]"><span>Still to pay</span><b className="tabular-nums text-accent">{fmt(left, sym)}</b></div>}
              {payMode === "custom" && !split && (
                <div className="flex flex-col gap-1.5 rounded-lg bg-zebra px-3 py-2 text-[14px]">
                  <div className="flex items-center justify-between gap-2">
                    <span>Paid now</span>
                    <Input value={customPayAmount} onChange={(e) => setCustomPayAmount(e.target.value.replace(/[^0-9.]/g, ""))} placeholder={String(grand)} inputMode="decimal" autoFocus className={`${num} !w-[120px] font-semibold`} aria-label="Amount paid now" />
                  </div>
                  <div className="flex items-center justify-between"><span>Still to pay</span><b className="tabular-nums text-accent">{fmt(left, sym)}</b></div>
                </div>
              )}
              {payMode === "credit" && <p className="rounded-lg bg-zebra px-3 py-2 text-[13.5px] text-ink-soft">Nothing is paid now. {supplier ? <>The whole <b className="text-ink">{fmt(grand, sym)}</b> goes on <b className="text-ink">{supplier.name}</b>&apos;s account.</> : "The whole amount goes on the supplier's account."}</p>}
              {payMode !== "credit" && payMode !== "investors" && !split && accounts.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Paid from"><Select value={payAccountId} onChange={(e) => setPayAccountId(e.target.value)} aria-label="Account it is paid from"><option value="">Usual account</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
                  <Field label="Payment reference"><Input name="payReferenceNo" placeholder="UTR or cheque no." /></Field>
                </div>
              )}
              {fe.paymentMethodId && <p className="text-[12.5px] text-stop">{fe.paymentMethodId.join(", ")}</p>}
            </SideSection>
          )}
          {isNew && !offerPay && <SideSection title="Payment"><p className="text-[13.5px] text-ink-soft">Saved as not paid. {canPay ? "Add a way of paying under Settings to pay while saving." : "Whoever pays suppliers can pay it from the purchase."}</p></SideSection>}

          <SideMore summary={[locationName, "date", !arrived || !isNew ? "expected on" : null, "notes, extra columns"].filter(Boolean).join(", ")} forceOpen={moreBad} defaultOpen={!!(initial?.notes || initial?.expectedAt)}>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Receive into" required error={fe.locationId}><Select name="locationId" value={locationId} onChange={(e) => pickLocation(e.target.value)} required>{locations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select></Field>
              <Field label="Date" required error={fe.docDate}><Input type="date" name="docDate" defaultValue={initial?.docDate ?? new Date().toISOString().slice(0, 10)} required onBlur={() => checkBill()} /></Field>
            </div>
            <div className={!arrived || !isNew ? "" : "hidden"}><Field label="Expected on"><Input type="date" name="expectedAt" defaultValue={initial?.expectedAt ?? ""} /></Field></div>
            <Field label="Notes"><Textarea name="notes" rows={2} defaultValue={initial?.notes ?? ""} placeholder="Anything to remember about this purchase" /></Field>
            <Checkbox label="Show discount, tax in price and new selling price columns" checked={moreCols} onChange={(e) => toggleMoreCols(e.target.checked)} />
          </SideMore>
        </>}
        footer={<div className="flex flex-col gap-2">
          <Button type="submit" variant="money" disabled={!canSave} hotkey="Ctrl+S" className="!h-[50px] w-full !text-[16px]">{saveLabel}</Button>
          <LinkButton href={id ? `/purchases/${id}` : "/purchases"} variant="ghost" hotkey="Esc" data-hotkey="cancel">Cancel</LinkButton>
          {!supplierId && lines.length > 0 && <p className="text-center text-[12.5px] text-ink-soft">Pick the supplier to save.</p>}
        </div>}>
        {err && <div className="mb-2"><Alert>{err.message}{fe.lines && `: ${fe.lines.join(", ")}`}</Alert></div>}
        <div data-step="2" className="contents">
        <LineGrid kind="purchase" lines={lines} setLines={setLines} sym={sym} taxCats={taxCats}
          cols={{ unitPrice: true, taxMode: moreCols, discount: moreCols, tax: taxCats.length > 0, sellInc: moreCols }}
          contactId={supplierId ? Number(supplierId) : null} makeLine={makeLine} makeCustom={makeCustom} autoFocus={!!id} phoneStart={isNew} canAddProduct={canAddProduct} />
        </div>
      </EditorLayout>
    </form>
  );
}

/** Buy stock's payment step, Investors' money: who puts in how much, and what happens to the rest. */
function InvestorsPay({ cands: loaded, setCands, rows, setRows, from, setFrom, restNow, setRestNow, restFrom, setRestFrom, grand, total, over, rest, supplierName, methods, accounts, sym }: {
  rows: StakeRow[]; setRows: (r: StakeRow[]) => void; from: { m: number | null; a: number | null }; setFrom: (v: { m: number | null; a: number | null }) => void;
  restNow: boolean; setRestNow: (v: boolean) => void; restFrom: { m: number | null; a: number | null }; setRestFrom: (v: { m: number | null; a: number | null }) => void;
  grand: number; total: number; over: boolean; rest: number; supplierName: string | null; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string;
  cands: InvestCandidate[] | null; setCands: (c: InvestCandidate[] | null) => void;
}) {
  const fresh = useInvestCandidates();
  // the form needs them too (where the investors' part is paid from), so they are kept there
  useEffect(() => { if (fresh) setCands(fresh); }, [fresh, setCands]);
  const cands = loaded ?? fresh;
  return (
    <div className="flex flex-col gap-2 text-[13.5px]">
      <p className="text-[12.5px] text-ink-soft">Their money is already in your accounts: it pays the supplier from the account that holds it, and comes back to them with their share of the profit when this stock sells.</p>
      <InvestorStakes cands={cands} rows={rows} setRows={setRows} inv={from} setInv={setFrom} due={grand} purchaseTotal={grand} methods={methods} accounts={accounts} sym={sym} />
      {!!cands?.length && (<>
        <div className="flex flex-col gap-1 rounded-lg bg-zebra px-3 py-2">
          <div className="flex justify-between"><span>Investors pay</span><b className={`tabular-nums ${over ? "text-stop" : "text-accent-2"}`}>{fmt(total, sym)}</b></div>
          <div className="flex justify-between"><span>The rest</span><b className="tabular-nums">{fmt(rest, sym)}</b></div>
          {over && <p className="text-[12px] text-stop">More than the purchase total.</p>}
        </div>
        {rest > 0.005 && (<>
          <Checkbox label={`Pay the rest (${fmt(rest, sym)}) now from the business's money`} checked={restNow} onChange={(e) => setRestNow(e.target.checked)} />
          {restNow ? <MoneyFrom label="Paid from" methods={methods} accounts={accounts} methodId={restFrom.m} accountId={restFrom.a} onChange={(m, a) => setRestFrom({ m, a })} />
            : <p className="text-[12.5px] text-ink-soft">The rest goes on {supplierName ?? "the supplier"}&apos;s account.</p>}
        </>)}
      </>)}
    </div>
  );
}

function SumRow({ label, value }: { label: string; value: string }) {
  return <div className="flex items-center justify-between text-[14px]"><span className="text-ink-soft">{label}</span><span className="font-semibold tabular-nums">{value}</span></div>;
}
