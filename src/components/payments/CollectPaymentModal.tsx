"use client";
import { customerWallet } from "@/lib/services/sales";
import { supplierWallet } from "@/lib/services/purchases";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "@/components/ui/toast";
import Decimal from "decimal.js";
import { Button, Input } from "@/components/ui";
import { fmt, nowLocal } from "@/components/documents/money";
import { useReceiptPrint } from "@/components/pos/receipt-print";
import { displayTimeZone } from "@/lib/format";
import type { SplitLine } from "@/lib/payments/multi-pay";
import { PointsRow, pointsProblem, pointsWorth, usePointsOffer, type PointsAsk, type PointsOffer } from "@/components/loyalty/UsePoints";
import { methodIcon, MultiPay, PayTheRest } from "./MultiPay";

const D = (v: string | number | null | undefined | Decimal) => {
  if (v instanceof Decimal) return v;
  if (v === "" || v == null) return new Decimal(0);
  try {
    const d = new Decimal(v);
    return d.isNaN() ? new Decimal(0) : d;
  } catch {
    return new Decimal(0);
  }
};

export { getAccountsForMethod, type PaymentMethodOption, type PaymentAccountOption } from "@/lib/payments/account-fit";
import { getAccountsForMethod, type PaymentMethodOption, type PaymentAccountOption } from "@/lib/payments/account-fit";

export type PaymentLineItem = {
  key: string;
  paymentMethodId: number;
  accountId: number | null;
  amount: string;
  tendered: string;
  referenceNo: string;
};

export type PaymentCustomerInfo = {
  id?: number;
  name: string;
  mobile?: string | null;
  isDefault?: boolean;
  due?: string | null;
  [key: string]: unknown;
};

export interface CollectPaymentModalProps {
  title?: string;
  subtitle?: string;
  total: string | number;
  sym: string;
  methods: PaymentMethodOption[];
  accounts: PaymentAccountOption[];
  customer?: PaymentCustomerInfo | null;
  canCredit?: boolean;
  busy?: boolean;
  /** What went wrong with the last attempt, shown above the buttons until the next try. */
  error?: string | null;
  confirmLabel?: string;
  zIndex?: string;
  onClose: () => void;
  /** `meta.paidAt` is set when `dated` (ISO string); otherwise the payment is "now". */
  onConfirm: (payments: PaymentLineItem[], meta: { paidAt: string; note: string | null; wallet: number; /** loyalty points to use; only with `points` */ points?: number; /** only with `payOnly`: the cashier chose no print */ noPrint?: boolean }) => void;
  /** The POS: a second button takes the money without printing the bill. Shown while the bill prints by itself. */
  payOnly?: boolean;
  /** Credit needs a named customer; `complete` = the request came from the complete button. */
  onRequestCustomer?: (opts?: { complete?: boolean }) => void;
  /** Shows a second action: pay and hand the order over now (delivered). */
  onConfirmComplete?: (payments: PaymentLineItem[], meta?: { wallet: number }) => void;
  completeLabel?: string;
  /** Collecting dues rather than settling a bill: any amount may be taken and the rest simply stays due. */
  allowPartial?: boolean;
  /** "pay" = money going out (supplier, purchase, expense): To pay / Paid now, no cash tendered or change. */
  mode?: "collect" | "pay";
  /** Show a "Paid on" date so a payment made earlier can be recorded. */
  dated?: boolean;
  /** Paying into an account (a contact's balance): more than is due is fine — the rest is kept as an advance. */
  allowAdvance?: boolean;
  /** Show a free-text description ("advance for Onam order", "settled in cash at shop") — arrives as `meta.note`. */
  withNote?: boolean;
  /** Extra controls shown under the subtitle (e.g. the opening-balance / invoices switch on a contact payment). */
  extra?: ReactNode;
  /** Offer the contact's wallet — a customer's advances (true / "customer") or what we paid a supplier ahead
   *  ("supplier", with mode="pay"). The amount used arrives as `meta.wallet`. */
  wallet?: boolean | "customer" | "supplier";
  /** The most the wallet may cover here (a contact payment: only open bills can take wallet money). */
  walletCap?: string | number;
  /** Offer the customer's loyalty points: what they are worth comes off the amount; the number arrives as `meta.points`. */
  points?: PointsOffer | PointsAsk | null;
  /** No fixed amount (a wallet top-up): the banner shows what is typed under this label. Pass total "0". */
  openAmount?: string;
  /** Editing a recorded payment: the sheet opens with its method, account, amount, reference, date and note. */
  initial?: { paymentMethodId: number; accountId: number | null; amount: string; referenceNo: string | null; paidAt: string; note: string | null };
  /** One payment only — no Multi-pay (an edit changes that one payment). */
  single?: boolean;
}

export function CollectPaymentModal({
  title = "Collect Payment",
  subtitle,
  total,
  sym,
  methods,
  accounts,
  customer = null,
  canCredit = true,
  busy = false,
  error = null,
  confirmLabel,
  zIndex = "z-[150]",
  onClose,
  onConfirm,
  onRequestCustomer,
  onConfirmComplete,
  payOnly = false,
  completeLabel = "✓ Pay & complete — hand over now",
  allowPartial = false,
  mode = "collect",
  dated = false,
  allowAdvance = false,
  withNote = false,
  extra,
  wallet = false,
  walletCap,
  points: pointsProp = null,
  openAmount,
  initial,
  single = false,
}: CollectPaymentModalProps) {
  const printsReceipt = useReceiptPrint(); // the counter's "Print the receipt" switch: the button only promises what happens
  const [note, setNote] = useState(initial?.note ?? "");
  const paying = mode === "pay";
  const [paidAtLocal, setPaidAtLocal] = useState(() => {
    if (!initial) return nowLocal();
    const d = new Date(initial.paidAt); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16);
  });
  const billStr = typeof total === "number" ? total.toFixed(2) : String(total);
  // Wallet (customer advances): what it covers comes off the bill; the payment below is for the rest.
  const [walletAvail, setWalletAvail] = useState<Decimal | null>(null);
  const [useWallet, setUseWallet] = useState(false);
  const [walletAmt, setWalletAmt] = useState("");
  const walletSide = wallet === "supplier" ? "supplier" : wallet ? "customer" : null;
  const walletOn = !!walletSide && (walletSide === "supplier" ? paying : !paying) && !!customer?.id && !customer?.isDefault;
  const walletUse = useWallet && walletAvail ? Decimal.max(Decimal.min(D(walletAmt), walletAvail, D(billStr)), 0) : new Decimal(0);
  // Points: as the wallet, what they are worth comes off the bill (never ticked by itself: the customer decides)
  const points = usePointsOffer(pointsProp, customer);
  const [usePts, setUsePts] = useState(false);
  const [pts, setPts] = useState("");
  const ptsDue = Decimal.max(D(billStr).minus(walletUse), 0).toFixed(2);
  const ptsBad = !!points && usePts && pointsProblem(points, pts, ptsDue) !== null;
  const ptsUse = points && usePts && !ptsBad ? Decimal.min(pointsWorth(points, pts), D(ptsDue)) : new Decimal(0);
  const totalStr = Decimal.max(D(billStr).minus(walletUse).minus(ptsUse), 0).toFixed(2);

  const isCreditMethod = (mid: number) => {
    const m = methods.find((x) => x.id === mid);
    return m?.kind === "credit" || m?.code === "credit";
  };

  const getAccId = (mid: number) => {
    const m = methods.find((x) => x.id === mid);
    if (m?.defaultAccountId) return m.defaultAccountId;
    if (!m) return accounts[0]?.id ?? null;
    const matching = getAccountsForMethod(m, accounts);
    return matching[0]?.id ?? accounts[0]?.id ?? null;
  };

  const cashId = methods.find((m) => m.kind === "cash")?.id ?? methods[0]?.id ?? 0;

  // Filter methods: Cash is always available, Credit is available if canCredit,
  // other methods (UPI, Card, Bank) ONLY appear if there is at least one active account related to them.
  const visibleMethods = useMemo(() => {
    return methods.filter((m) => {
      if (m.kind === "credit") return canCredit;
      if (m.kind === "cash") return true;
      const matching = getAccountsForMethod(m, accounts);
      return matching.length > 0;
    });
  }, [methods, accounts, canCredit]);

  // One way of paying here; several at once are entered in the Multi-pay window
  const [lane, setLane] = useState<PaymentLineItem>(() => (initial
    ? { key: "1", paymentMethodId: initial.paymentMethodId, accountId: initial.accountId, amount: initial.amount, tendered: "", referenceNo: initial.referenceNo ?? "" }
    : { key: "1", paymentMethodId: cashId, accountId: getAccId(cashId), amount: totalStr, tendered: "", referenceNo: "" }));
  const [multi, setMulti] = useState<SplitLine[] | null>(null);
  const set = (p: Partial<PaymentLineItem>) => setLane((x) => ({ ...x, ...p }));
  const laneMethod = methods.find((x) => x.id === lane.paymentMethodId);
  const laneCredit = isCreditMethod(lane.paymentMethodId);

  const paidMoney = laneCredit ? new Decimal(0) : D(lane.amount);
  // what is not paid now: on a bill it goes on the customer's account
  const totalCredit = laneCredit ? D(lane.amount) : Decimal.max(D(totalStr).minus(paidMoney), 0);
  const advance = allowAdvance ? Decimal.max(paidMoney.minus(D(totalStr)), 0) : new Decimal(0);
  // A bill must be covered (money or credit); a dues collection only needs some money.
  const blocked = busy || ptsBad || (allowPartial ? paidMoney.plus(walletUse).plus(ptsUse).lte(0.005) : totalCredit.gt(0.005) && !(customer && !customer.isDefault && canCredit));

  const isCash = lane.paymentMethodId === cashId;
  const change = isCash && D(lane.tendered).gt(D(lane.amount)) ? D(lane.tendered).minus(D(lane.amount)) : new Decimal(0);

  const ref = useRef<HTMLInputElement>(null);

  // Load the wallet once per customer; use it by default (min of wallet and bill), the payment takes the rest.
  const custId = walletOn ? Number(customer!.id) : null;
  useEffect(() => {
    if (!custId) return;
    let live = true;
    (walletSide === "supplier" ? supplierWallet(custId) : customerWallet(custId)).then((v) => {
      if (!live) return;
      const avail = walletCap != null ? Decimal.min(D(v), D(walletCap)) : D(v); setWalletAvail(avail);
      if (avail.gt(0.005)) {
        const use = Decimal.min(avail, D(billStr));
        setWalletAmt(use.toFixed(2)); setUseWallet(true);
        const rest = D(billStr).minus(use).toFixed(2);
        setLane((x) => ({ ...x, amount: rest }));
      }
    }).catch(() => {});
    return () => { live = false; };
  }, [custId, billStr, walletSide, walletCap]);
  /** Wallet ticked / amount changed: the payment follows what is left to pay. */
  const setWallet = (on: boolean, amt: string) => {
    setUseWallet(on); setWalletAmt(amt);
    const use = on && walletAvail ? Decimal.max(Decimal.min(D(amt), walletAvail, D(billStr)), 0) : new Decimal(0);
    setLane((x) => (isCreditMethod(x.paymentMethodId) ? x : { ...x, amount: Decimal.max(D(billStr).minus(use).minus(ptsUse), 0).toFixed(2) }));
  };
  const setPoints = (on: boolean, p: string) => {
    setUsePts(on); setPts(p);
    const use = points && on && !pointsProblem(points, p, ptsDue) ? pointsWorth(points, p) : new Decimal(0);
    setLane((x) => ({ ...x, amount: Decimal.max(D(ptsDue).minus(use), 0).toFixed(2) }));
  };

  // ---- several ways at once ----
  const moneyMethods = visibleMethods.filter((m) => !isCreditMethod(m.id));
  const canMulti = !single && moneyMethods.length > 1 && (!!openAmount || allowAdvance || D(totalStr).gt(0.005));
  // cash typed for less than the amount counts as what was really handed over
  const typed = isCash && D(lane.tendered).gt(0) && D(lane.tendered).lt(D(lane.amount)) ? D(lane.tendered) : paidMoney;
  const left = canMulti && !openAmount && typed.gt(0) ? Decimal.max(D(totalStr).minus(typed), 0) : new Decimal(0);
  /** Open Multi-pay with what is already typed here; `restWith` = this method takes what is left. */
  const openMulti = (restWith?: number) => {
    const line = (id: number, accountId: number | null, amount: Decimal, referenceNo = ""): SplitLine => ({ paymentMethodId: id, accountId, amount: amount.toFixed(2), tendered: "", referenceNo });
    const kept = !laneCredit && typed.gt(0) && (openAmount || typed.lt(D(totalStr))) ? [line(lane.paymentMethodId, lane.accountId, typed, lane.referenceNo)] : [];
    setMulti(restWith != null ? [...kept, line(restWith, getAccId(restWith), left)] : kept);
  };

  const one = (methodId: number) => {
    const credit = isCreditMethod(methodId);
    if (credit && (!customer || customer.isDefault) && onRequestCustomer) { onRequestCustomer(); return; }
    // "Cash 100", then UPI: the second way takes the balance of the bill
    if (!credit && !allowPartial && left.gt(0.005) && methodId !== lane.paymentMethodId) { openMulti(methodId); return; }
    // no fixed amount: keep what was typed
    setLane({ key: "1", paymentMethodId: methodId, accountId: credit ? null : getAccId(methodId), amount: !credit && openAmount ? lane.amount : totalStr, tendered: "", referenceNo: "" });
  };

  const submit = (payments: PaymentLineItem[], complete: boolean, noPrint = false) => {
    const meta = { paidAt: dated && paidAtLocal ? new Date(paidAtLocal).toISOString() : new Date().toISOString(), note: withNote && note.trim() ? note.trim() : null, wallet: walletUse.toNumber(), points: ptsUse.gt(0) ? D(pts).toNumber() : 0, noPrint };
    if (complete && onConfirmComplete) onConfirmComplete(payments, meta);
    else onConfirm(payments, meta);
  };
  const submitMulti = (complete: boolean, noPrint = false) => (lines: SplitLine[]) => submit(lines.map((l, i) => ({ ...l, key: String(i + 1) })), complete, noPrint);
  const skipPrint = payOnly && printsReceipt && !onConfirmComplete; // that slot is taken by "hand over now" on a kitchen cart

  const handleConfirm = (complete = false, noPrint = false) => {
    if (busy || ptsBad) return;
    // on a sheet that takes part of the amount (dues, wallet withdraw) what is left is not credit — only the credit method is
    if ((allowPartial ? laneCredit && totalCredit.gt(0.005) : totalCredit.gt(0.005)) && (!customer || customer.isDefault)) {
      if (onRequestCustomer) onRequestCustomer({ complete });
      return;
    }
    // Only actual monetary payments are submitted
    let pay = laneCredit || D(lane.amount).lte(0) ? null : lane;
    // The server caps what it records at the bill total, so an over-entry would silently disappear from the books.
    const over = paidMoney.minus(D(totalStr));
    if (over.gt(0.005) && !allowAdvance && !openAmount) {
      // Cash typed as "amount" instead of "tendered": keep the bill amount, show the rest as change.
      if (pay && isCash && !paying && D(pay.amount).gt(over)) {
        const kept = D(pay.amount).minus(over);
        const tendered = Decimal.max(D(pay.tendered), D(pay.amount));
        pay = { ...pay, amount: kept.toFixed(2), tendered: tendered.toFixed(2) };
        setLane(pay);
        toast(`Change to give back: ${tendered.minus(kept).toFixed(2)}`, "info");
      } else {
        toast(`The amount is ${over.toFixed(2)} more than ${paying ? "what is due" : "the bill"}. Fix it first.`, "error");
        return;
      }
    }
    if (pay && isCash && D(pay.tendered).gt(0) && D(pay.tendered).lt(D(pay.amount))) { toast(`Cash received (${D(pay.tendered).toFixed(2)}) is less than the cash amount (${D(pay.amount).toFixed(2)})`, "error"); return; }
    submit(pay ? [pay] : [], complete, noPrint);
  };

  const handleConfirmRef = useRef(handleConfirm);
  useEffect(() => {
    handleConfirmRef.current = handleConfirm;
  });

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (document.querySelector("[data-modal-top]")) return; // Multi-pay is open over it
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        onClose();
        return;
      }
      // Enter confirms only from this sheet's own fields — not from a customer search / another sheet stacked above it.
      if (e.key === "Enter" && !(e.target as HTMLElement).closest("button") && (!(e.target as HTMLElement).closest("input,textarea,select") || (e.target as HTMLElement).closest("[data-pay-sheet]"))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        handleConfirmRef.current();
      }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);

  const quick = [100, 200, 500, 1000, 2000].filter((v) => v >= Number(totalStr) || v === 2000);
  const named = !!customer && !customer.isDefault;
  const due = D(customer?.due ?? 0);
  const [editDate, setEditDate] = useState(false);
  const [todayStr] = useState(() => new Date().toDateString());
  const accountsFor = (m: PaymentMethodOption | undefined) => (m ? getAccountsForMethod(m, accounts) : []);
  const accountName = (id: number | null, m: PaymentMethodOption | undefined) =>
    accounts.find((a) => a.id === id)?.name ?? (m ? accounts.find((a) => a.id === getAccId(m.id))?.name : null) ?? "Default account";
  const refLabel = (m: PaymentMethodOption | undefined) => (m?.kind === "upi" ? "UTR / Txn ID" : m?.kind === "card" ? "Card last 4 / ref" : m?.kind === "cheque" ? "Cheque no." : "Reference");
  const whenLabel = (() => {
    const d = new Date(paidAtLocal);
    const today = todayStr === d.toDateString();
    return `${today ? "Today" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: displayTimeZone() })}, ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", timeZone: displayTimeZone() })}`;
  })();
  const ctl = "h-[38px] w-full rounded-lg border border-line bg-white px-2.5 text-[15px] !outline-none focus:border-accent focus:ring-2 focus:ring-accent/20";

  // what the summary line says on the right
  const right = change.gt(0)
    ? { label: "Change to give", v: change, tone: "text-accent" }
    : advance.gt(0.005)
      ? { label: "Kept as advance", v: advance, tone: "text-accent" }
      : totalCredit.gt(0.005)
        ? { label: openAmount ?? (allowPartial ? "Still due" : named && canCredit ? "On credit" : "Still to pay"), v: totalCredit, tone: allowPartial || (named && canCredit) ? "text-accent-2" : "text-stop" }
        : { label: openAmount ?? "Balance", v: new Decimal(0), tone: "" };

  return (
    <div
      className={`fixed inset-0 ${zIndex} flex items-center justify-center bg-title/40 p-4 max-sm:items-end max-sm:p-0`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div data-pay-sheet role="dialog" aria-modal="true" className="w-[560px] max-w-[95vw] max-h-[92vh] overflow-auto rounded-[10px] bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)] max-sm:flex max-sm:max-h-[94dvh] max-sm:w-full max-sm:max-w-none max-sm:animate-[sheet-up_.18s_ease-out] max-sm:flex-col max-sm:rounded-t-2xl max-sm:rounded-b-none">
        <div className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-line sm:hidden" aria-hidden />
        <header className="flex h-12 items-center justify-between border-b border-line-soft px-4 text-[15px] font-semibold max-sm:sticky max-sm:top-0 max-sm:z-10 max-sm:shrink-0 max-sm:bg-white max-sm:text-[17px]">
          <span className="min-w-0 truncate">{title}</span>
          <button onClick={onClose} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-md text-ink-soft hover:bg-zebra max-sm:h-11 max-sm:w-11 max-sm:text-[18px]">✕</button>
        </header>

        <div className="p-4 max-sm:flex-1">
          {/* who is paying / being paid, and where their account stands */}
          {named && (
            <div className="mb-2.5 flex items-center gap-2.5 rounded-lg border border-line px-2.5 py-2">
              <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-full bg-brand-soft text-[13px] font-bold text-brand">{customer!.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}</span>
              <span className="min-w-0 flex-1">
                <b className="block truncate text-[15px]">{customer!.name}</b>
                {customer!.mobile && <span className="text-[13px] text-ink-soft">{customer!.mobile}</span>}
              </span>
              {due.abs().gt(0.005) && (
                <span className="shrink-0 text-right text-[12px] text-ink-soft">
                  {paying ? (due.gt(0) ? "You owe" : "Paid ahead") : due.gt(0) ? "Owes" : "Has advance"}
                  <b className={`block text-[15px] tabular-nums ${due.gt(0) && !paying ? "text-stop" : "text-ink"}`}>{fmt(due.abs().toFixed(2), sym)}</b>
                </span>
              )}
            </div>
          )}
          {subtitle && <div className="mb-2.5 rounded-lg bg-zebra px-3 py-2 text-[13px] font-medium text-ink-soft">{subtitle}</div>}
          {extra}

          {/* what is due */}
          <div className="mb-3 flex items-baseline justify-between rounded-lg bg-zebra px-3.5 py-2.5">
            <span className="text-[14px] font-medium text-ink-soft">{openAmount ?? (paying ? "To pay" : "To collect")}</span>
            <span className="text-right">
              <span className="block text-[32px] font-bold leading-none tracking-tight tabular-nums">{fmt(openAmount ? paidMoney.toFixed(2) : totalStr, sym)}</span>
              {walletUse.gt(0.005) && <span className="text-[12px] text-ink-soft">bill {fmt(billStr, sym)} − wallet {fmt(walletUse.toFixed(2), sym)}</span>}
              {ptsUse.gt(0.005) && <span className="block text-[12px] text-ink-soft">{fmt(ptsDue, sym)} − points {fmt(ptsUse.toFixed(2), sym)}</span>}
            </span>
          </div>

          {walletOn && walletAvail && walletAvail.gt(0.005) && (
            <div className={`mb-3 flex items-center gap-3 rounded-lg border px-3 py-2 ${useWallet ? "border-accent bg-brand-soft/70" : "border-line"}`}>
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                <input type="checkbox" checked={useWallet} onChange={(e) => setWallet(e.target.checked, walletAmt || Decimal.min(walletAvail, D(billStr)).toFixed(2))} className="h-4 w-4 accent-[var(--color-accent)]" />
                <span className="min-w-0">
                  <span className="block text-[14px] font-semibold">💳 Pay from wallet</span>
                  <span className="block text-[12px] text-ink-soft">{fmt(walletAvail.toFixed(2), sym)} available · {walletSide === "supplier" ? "advance already paid to them, no new money leaves" : "advance already received, no new money"}</span>
                </span>
              </label>
              {useWallet && (
                <span className="flex items-center gap-1">
                  <span className="text-ink-soft">{sym}</span>
                  <input type="number" inputMode="decimal" step="any" min={0} max={Decimal.min(walletAvail, D(billStr)).toNumber()} value={walletAmt}
                    onChange={(e) => setWallet(true, e.target.value)} aria-label="Amount from wallet"
                    className="h-8 w-28 rounded-md border border-line bg-white px-2 text-right font-semibold tabular-nums !outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" />
                </span>
              )}
            </div>
          )}

          {points && named && !paying && <PointsRow offer={points} due={ptsDue} on={usePts} points={pts} sym={sym} onChange={setPoints} />}

              <div className="mb-1.5 text-[13px] font-medium text-ink-soft">{paying ? "How was it paid?" : "How is it paid?"}</div>
              <div className={`mb-3 grid gap-1.5 ${visibleMethods.length + (canMulti ? 1 : 0) <= 3 ? "grid-cols-3" : "grid-cols-4"} max-sm:grid-cols-3 max-sm:gap-2`}>
                {visibleMethods.map((m) => {
                  const on = lane.paymentMethodId === m.id;
                  return (
                    <button key={m.id} type="button" onClick={() => one(m.id)} aria-pressed={on}
                      className={`flex h-[54px] flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-[14px] font-semibold leading-tight transition max-sm:h-16 ${on ? "border-2 border-accent bg-brand-soft text-accent-2" : "border border-line bg-white text-ink hover:border-accent/60"}`}>
                      <span aria-hidden className="text-[18px] leading-none">{methodIcon(m)}</span>
                      <span className="max-w-full truncate">{m.name}</span>
                    </button>
                  );
                })}
                {canMulti && (
                  <button type="button" onClick={() => openMulti()} className="flex h-[54px] flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-accent bg-white px-1 text-[14px] font-semibold leading-tight text-accent transition hover:bg-brand-soft max-sm:h-16">
                    <span aria-hidden className="text-[18px] leading-none">➗</span>
                    <span className="max-w-full truncate">Multi-pay</span>
                  </button>
                )}
              </div>

              {!laneCredit && (
                <>
                  <div className="mb-2 grid grid-cols-2 gap-2.5">
                    <label className="block text-[13px] font-medium text-ink-soft">
                      {openAmount ?? (paying ? "Amount paid" : "Amount")}
                      <span className="mt-1 flex h-[46px] items-center gap-1.5 rounded-lg border-2 border-accent bg-white px-2.5 shadow-[0_0_0_3px_rgba(26,95,224,.12)]">
                        <span className="text-[16px] font-medium text-ink-soft">{sym}</span>
                        <input value={lane.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" aria-label="Amount"
                          autoFocus={!!openAmount || laneMethod?.kind !== "cash" || paying} onFocus={(e) => e.target.select()}
                          className="min-w-0 flex-1 bg-transparent text-[22px] font-bold tabular-nums text-ink !outline-none" />
                      </span>
                    </label>
                    {laneMethod?.kind === "cash" && !paying ? (
                      <label className="block text-[13px] font-medium text-ink-soft">
                        Cash given <span className="font-normal">(optional)</span>
                        <span className="mt-1 flex h-[46px] items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
                          <span className="text-[16px] font-medium text-ink-soft">{sym}</span>
                          <input ref={ref} value={lane.tendered} onChange={(e) => set({ tendered: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" placeholder="exact" aria-label="Cash given"
                            autoFocus={!openAmount} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 bg-transparent text-[22px] font-bold tabular-nums text-ink !outline-none placeholder:text-[16px] placeholder:font-normal placeholder:text-ink-soft/70" />
                        </span>
                      </label>
                    ) : (
                      <label className="block text-[13px] font-medium text-ink-soft">
                        {refLabel(laneMethod)} <span className="font-normal">(optional)</span>
                        <input value={lane.referenceNo} onChange={(e) => set({ referenceNo: e.target.value })} placeholder={laneMethod?.kind === "upi" ? "e.g. 4302 1188 7710" : "Ref"}
                          className={`${ctl} mt-1 !h-[46px]`} />
                      </label>
                    )}
                  </div>
                  {laneMethod?.kind === "cash" && !paying && !openAmount && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {quick.map((v) => (
                        <button key={v} type="button" onClick={() => set({ tendered: String(v) })} className="h-[30px] rounded-full border border-line bg-white px-3 text-[13px] font-semibold tabular-nums hover:border-accent/60">{sym}{v}</button>
                      ))}
                      <button type="button" onClick={() => set({ tendered: lane.amount })} className="h-[30px] rounded-full border border-line bg-white px-3 text-[13px] font-semibold hover:border-accent/60">Exact</button>
                    </div>
                  )}
                  {left.gt(0.005) && <PayTheRest left={left} sym={sym} methods={moneyMethods.filter((m) => m.id !== lane.paymentMethodId)} onPick={openMulti} />}
                </>
              )}

          {/* where the money goes, and when */}
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[13px] text-ink-soft">
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
              {!laneCredit && (() => {
                const list = accountsFor(laneMethod);
                return list.length > 1 ? (
                  <label className="flex items-center gap-1.5">Into
                    <select value={lane.accountId ?? ""} aria-label="Account" onChange={(e) => set({ accountId: e.target.value ? Number(e.target.value) : null })}
                      className="h-7 rounded-md border border-line bg-white px-1.5 text-[13px] font-semibold text-ink !outline-none focus:border-accent">
                      {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </label>
                ) : <span>Into <b className="font-semibold text-ink">{accountName(lane.accountId, laneMethod)}</b></span>;
              })()}
              {dated && (editDate ? (
                <label className="flex items-center gap-1.5">{!laneCredit ? "·" : ""} {paying ? "Paid on" : "Received on"}
                  <input type="datetime-local" value={paidAtLocal} onChange={(e) => setPaidAtLocal(e.target.value)} className="h-7 rounded-md border border-line px-1.5 text-[13px] text-ink !outline-none focus:border-accent" />
                </label>
              ) : (
                <span>{!laneCredit ? "· " : ""}{whenLabel} <button type="button" onClick={() => setEditDate(true)} className="font-semibold text-accent hover:underline">Change</button></span>
              ))}
            </span>
          </div>

          {!allowPartial && totalCredit.gt(0.005) && named && (
            <div className="mb-2.5 rounded-lg bg-brand-soft px-3 py-2 text-[13.5px] text-accent-2">
              {canCredit ? (
                <>{paidMoney.gt(0) && <>Collecting <b>{fmt(paidMoney, sym)}</b> now. </>}<b>{fmt(totalCredit, sym)}</b> goes on <b>{customer!.name}</b>&apos;s account.</>
              ) : <>You can&apos;t bill on credit — collect the full amount.</>}
            </div>
          )}
          {!allowPartial && totalCredit.gt(0.005) && !named && (
            <div className="mb-2.5 flex items-center justify-between gap-2 rounded-lg bg-stop-soft px-3 py-2 text-[13px] text-stop">
              <span>Walk-in customers pay in full — pick a customer to keep {fmt(totalCredit, sym)} on credit.</span>
              {onRequestCustomer && <button type="button" onClick={() => onRequestCustomer()} className="shrink-0 rounded-md border border-stop/40 bg-white px-2.5 py-1 text-[12.5px] font-semibold hover:bg-stop-soft">Pick customer</button>}
            </div>
          )}

          {withNote && (
            <label className="mb-2.5 block text-[13px] font-medium text-ink-soft">
              Description <span className="font-normal">(optional — shows on the statement)</span>
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="e.g. advance for Sunday order, settled at the shop…" className="mt-1" />
            </label>
          )}

          {/* one summary line */}
          <div className="mb-3 flex items-center justify-between border-t border-line-soft pt-2.5 text-[14px] text-ink-soft">
            <span>{paying ? "Paying" : "Collecting"} <b className="text-[18px] tabular-nums text-ink">{fmt(paidMoney, sym)}</b></span>
            <span>{right.label} <b className={`text-[18px] tabular-nums ${right.tone || "text-ink"}`}>{fmt(right.v, sym)}</b></span>
          </div>

          {error && !busy && <p role="alert" className="mb-2 rounded-lg border border-[#f3c6c6] bg-stop-soft px-3 py-2 text-[14px] font-medium text-stop">{error}</p>}

          {onConfirmComplete && (
            <Button type="button" variant="secondary" className="mb-2 !h-11 w-full !border-[#c9d9f8] !bg-brand-soft !text-[14px] font-bold !text-accent hover:!bg-brand-soft"
              disabled={blocked} onClick={() => handleConfirm(true)} title="Bill it and mark it delivered now — nothing is sent to the kitchen">
              {busy ? "Saving…" : completeLabel}
            </Button>
          )}
          {skipPrint && (
            <Button type="button" variant="secondary" className="mb-2 !h-11 w-full !text-[14px] font-bold" disabled={blocked} onClick={() => handleConfirm(false, true)}>
              {busy ? "Saving…" : "Bill, no print"}
            </Button>
          )}

          <div className="grid grid-cols-3 gap-2 max-sm:sticky max-sm:bottom-0 max-sm:-mx-4 max-sm:-mb-4 max-sm:flex max-sm:border-t max-sm:border-line-soft max-sm:bg-white max-sm:px-3 max-sm:pt-2.5 max-sm:pb-[max(.75rem,env(safe-area-inset-bottom))]">
            <Button type="button" variant="secondary" className="!h-[46px] max-sm:hidden" onClick={onClose} hotkey="Esc">Back</Button>
            <Button type="button" variant="money" className="col-span-2 !h-[46px] !text-[15px] max-sm:!h-14 max-sm:flex-1 max-sm:rounded-xl max-sm:!text-[17px]"
              disabled={blocked} onClick={() => handleConfirm()} hotkey="Enter">
              {busy
                ? "Saving…"
                : confirmLabel
                  ? `✓ ${confirmLabel}${paidMoney.gt(0.005) ? ` · ${fmt(paidMoney, sym)}` : ""}`
                  : totalCredit.gt(0.005)
                    ? paidMoney.gt(0.005) ? `Collect ${fmt(paidMoney, sym)} & credit ${fmt(totalCredit, sym)}` : "Bill on credit"
                    : `${printsReceipt ? "Bill and print" : "Bill"} · ${fmt(paidMoney, sym)}`}
            </Button>
          </div>
        </div>
      </div>
      {multi && (
        <MultiPay total={totalStr} sym={sym} methods={moneyMethods} accounts={accounts} paying={paying} start={multi} open={!!openAmount} allowAdvance={allowAdvance}
          rest={allowPartial ? "due" : named && canCredit ? "credit" : "none"} restName={customer?.name} busy={busy} error={error}
          onClose={() => setMulti(null)} onConfirm={submitMulti(false)} onComplete={onConfirmComplete ? submitMulti(true) : skipPrint ? submitMulti(false, true) : undefined} completeLabel={skipPrint ? "Bill, no print" : completeLabel} />
      )}
    </div>
  );
}
