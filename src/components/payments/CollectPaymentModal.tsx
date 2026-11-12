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

export type PaymentMethodOption = {
  id: number;
  name: string;
  kind: string;
  code?: string | null;
  defaultAccountId?: number | null;
  accountTypeId?: number | null;
  /** Settings › Payment methods › "Available for supplier payments" (false = not offered when paying a supplier). */
  allowedInPurchase?: boolean;
};

export type PaymentAccountOption = {
  id: number;
  name: string;
  accountTypeId?: number | null;
  accountTypeName?: string | null;
};

export function getAccountsForMethod(
  method: PaymentMethodOption,
  accounts: PaymentAccountOption[]
): PaymentAccountOption[] {
  return accounts.filter((acc) => {
    if (method.defaultAccountId && acc.id === method.defaultAccountId) return true;
    if (method.accountTypeId && acc.accountTypeId && acc.accountTypeId === method.accountTypeId) return true;

    const accType = (acc.accountTypeName || "").toLowerCase();
    const accName = (acc.name || "").toLowerCase();
    const mKind = (method.kind || "").toLowerCase();
    const mName = (method.name || "").toLowerCase();

    if (mKind === "cash" || mName === "cash") {
      return accType === "cash" || accName.includes("cash") || accName.includes("drawer");
    }
    if (mKind === "upi" || mName === "upi") {
      return (
        accType === "upi" ||
        accType === "gpay" ||
        accType === "wallet" ||
        accType === "phonepe" ||
        accType === "paytm" ||
        accName.includes("upi") ||
        accName.includes("gpay") ||
        accName.includes("qr")
      );
    }
    if (mKind === "card") {
      return (
        accType === "bank" ||
        accType === "card" ||
        accType === "current" ||
        accName.includes("card") ||
        accName.includes("pos") ||
        accName.includes("bank")
      );
    }
    if (mKind === "bank" || mKind === "bank_transfer") {
      return (
        accType === "bank" ||
        accType === "current" ||
        accType === "savings" ||
        accName.includes("bank") ||
        accName.includes("a/c") ||
        accName.includes("account")
      );
    }
    if (mKind === "cheque") {
      return accType === "bank" || accName.includes("bank");
    }
    return accType === mKind || accType === mName;
  });
}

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
  onConfirm: (payments: PaymentLineItem[], meta: { paidAt: string; note: string | null; wallet: number }) => void;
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
  /** No fixed amount (a wallet top-up): the banner shows what is typed in the lanes under this label. Pass total "0". */
  openAmount?: string;
  /** Editing a recorded payment: the sheet opens with its method, account, amount, reference, date and note. */
  initial?: { paymentMethodId: number; accountId: number | null; amount: string; referenceNo: string | null; paidAt: string; note: string | null };
  /** One payment only — no splitting across methods (an edit changes that one payment). */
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
  completeLabel = "✓ Pay & complete — hand over now",
  allowPartial = false,
  mode = "collect",
  dated = false,
  allowAdvance = false,
  withNote = false,
  extra,
  wallet = false,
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
  // Wallet (customer advances): what it covers comes off the bill; the lanes below are for the rest.
  const [walletAvail, setWalletAvail] = useState<Decimal | null>(null);
  const [useWallet, setUseWallet] = useState(false);
  const [walletAmt, setWalletAmt] = useState("");
  const walletSide = wallet === "supplier" ? "supplier" : wallet ? "customer" : null;
  const walletOn = !!walletSide && (walletSide === "supplier" ? paying : !paying) && !!customer?.id && !customer?.isDefault;
  const walletUse = useWallet && walletAvail ? Decimal.max(Decimal.min(D(walletAmt), walletAvail, D(billStr)), 0) : new Decimal(0);
  const totalStr = Decimal.max(D(billStr).minus(walletUse), 0).toFixed(2);

  const isCreditMethod = (mid: number) => {
    const m = methods.find((x) => x.id === mid);
    return m?.kind === "credit" || m?.code === "credit";
  };

  const creditMethod = methods.find((m) => m.kind === "credit" || m.code === "credit");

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

  const [pays, setPays] = useState<PaymentLineItem[]>([
    initial
      ? { key: "1", paymentMethodId: initial.paymentMethodId, accountId: initial.accountId, amount: initial.amount, tendered: "", referenceNo: initial.referenceNo ?? "" }
      : {
      key: "1",
      paymentMethodId: cashId,
      accountId: getAccId(cashId),
      amount: totalStr,
      tendered: "",
      referenceNo: "",
    },
  ]);

  const paidMoney = pays
    .filter((p) => !isCreditMethod(p.paymentMethodId))
    .reduce((a, p) => a.plus(D(p.amount)), new Decimal(0));

  const creditInLanes = pays
    .filter((p) => isCreditMethod(p.paymentMethodId))
    .reduce((a, p) => a.plus(D(p.amount)), new Decimal(0));

  // The remaining due amount to be allocated
  const remainingDue = Decimal.max(D(totalStr).minus(paidMoney).minus(creditInLanes), 0);

  // Total credit amount going to customer ledger
  const totalCredit = creditInLanes.plus(remainingDue);
  const advance = allowAdvance ? Decimal.max(paidMoney.minus(D(totalStr)), 0) : new Decimal(0);
  // A bill must be covered (money or credit); a dues collection only needs some money.
  const blocked = busy || (allowPartial ? paidMoney.plus(walletUse).lte(0.005) : totalCredit.gt(0.005) && !(customer && !customer.isDefault && canCredit));

  const cash = pays.find((p) => p.paymentMethodId === cashId);
  const change =
    cash && D(cash.tendered).gt(D(cash.amount))
      ? D(cash.tendered).minus(D(cash.amount))
      : new Decimal(0);

  const set = (k: string, p: Partial<PaymentLineItem>) =>
    setPays((ps) => ps.map((x) => (x.key === k ? { ...x, ...p } : x)));

  const ref = useRef<HTMLInputElement>(null);

  // Load the wallet once per customer; use it by default (min of wallet and bill), cash lane takes the rest.
  const custId = walletOn ? Number(customer!.id) : null;
  useEffect(() => {
    if (!custId) return;
    let live = true;
    (walletSide === "supplier" ? supplierWallet(custId) : customerWallet(custId)).then((v) => {
      if (!live) return;
      const avail = D(v); setWalletAvail(avail);
      if (avail.gt(0.005)) {
        const use = Decimal.min(avail, D(billStr));
        setWalletAmt(use.toFixed(2)); setUseWallet(true);
        const rest = D(billStr).minus(use).toFixed(2);
        setPays((ps) => (ps.length === 1 ? [{ ...ps[0]!, amount: rest }] : ps));
      }
    }).catch(() => {});
    return () => { live = false; };
  }, [custId, billStr, walletSide]);
  /** Wallet ticked / amount changed: a single lane follows what is left to pay. */
  const setWallet = (on: boolean, amt: string) => {
    setUseWallet(on); setWalletAmt(amt);
    const use = on && walletAvail ? Decimal.max(Decimal.min(D(amt), walletAvail, D(billStr)), 0) : new Decimal(0);
    setPays((ps) => (ps.length === 1 && !isCreditMethod(ps[0]!.paymentMethodId) ? [{ ...ps[0]!, amount: D(billStr).minus(use).toFixed(2) }] : ps));
  };

  const one = (methodId: number) => {
    if (isCreditMethod(methodId)) {
      if (!customer || customer.isDefault) {
        if (onRequestCustomer) {
          onRequestCustomer();
          return;
        }
      }
      setPays([
        {
          key: "1",
          paymentMethodId: methodId,
          accountId: null,
          amount: totalStr,
          tendered: "",
          referenceNo: "",
        },
      ]);
    } else {
      setPays([
        {
          key: "1",
          paymentMethodId: methodId,
          accountId: getAccId(methodId),
          amount: openAmount ? pays[0]?.amount ?? totalStr : totalStr, // no fixed amount: keep what was typed
          tendered: "",
          referenceNo: "",
        },
      ]);
    }
  };

  // Add a new payment lane with remaining amount prefilled and next method selected automatically
  const addLane = () => {
    const usedMethodIds = new Set(pays.map((p) => p.paymentMethodId));
    const nonCredit = visibleMethods.filter((m) => m.kind !== "credit");
    let nextMethod = nonCredit.find((m) => !usedMethodIds.has(m.id));
    if (!nextMethod) {
      const lastMid = pays[pays.length - 1]?.paymentMethodId;
      nextMethod = nonCredit.find((m) => m.id !== lastMid) ?? nonCredit[0] ?? methods[0];
    }
    const nextMid = nextMethod?.id ?? cashId;
    const rem = remainingDue.gt(0) ? remainingDue.toFixed(2) : "0.00";

    setPays((ps) => [
      ...ps,
      {
        key: String(Date.now()),
        paymentMethodId: nextMid,
        accountId: getAccId(nextMid),
        amount: rem,
        tendered: "",
        referenceNo: "",
      },
    ]);
  };

  const handleConfirm = (complete = false) => {
    if (busy) return;
    if (totalCredit.gt(0.005) && (!customer || customer.isDefault)) {
      if (onRequestCustomer) onRequestCustomer({ complete });
      return;
    }
    // Only actual monetary payments are submitted
    let monetaryPays = pays.filter(
      (p) => !isCreditMethod(p.paymentMethodId) && D(p.amount).gt(0)
    );
    // The server caps what it records at the bill total, so an over-entry would silently disappear from the books.
    const over = paidMoney.minus(D(totalStr));
    if (over.gt(0.005) && !allowAdvance) {
      const cashLane = monetaryPays.find((p) => p.paymentMethodId === cashId);
      // Cash typed as "amount" instead of "tendered": keep the bill amount, show the rest as change.
      if (cashLane && !paying && D(cashLane.amount).gt(over)) {
        const kept = D(cashLane.amount).minus(over);
        const tendered = Decimal.max(D(cashLane.tendered), D(cashLane.amount));
        monetaryPays = monetaryPays.map((p) => (p === cashLane ? { ...p, amount: kept.toFixed(2), tendered: tendered.toFixed(2) } : p));
        set(cashLane.key, { amount: kept.toFixed(2), tendered: tendered.toFixed(2) });
        toast(`Change to give back: ${tendered.minus(kept).toFixed(2)}`, "info");
      } else {
        toast(`The payments add up to ${over.toFixed(2)} more than ${paying ? "what is due" : "the bill"} — fix the amounts first`, "error");
        return;
      }
    }
    const shortCash = monetaryPays.find((p) => p.paymentMethodId === cashId && D(p.tendered).gt(0) && D(p.tendered).lt(D(p.amount)));
    if (shortCash) { toast(`Cash received (${D(shortCash.tendered).toFixed(2)}) is less than the cash amount (${D(shortCash.amount).toFixed(2)})`, "error"); return; }
    const meta = { paidAt: dated && paidAtLocal ? new Date(paidAtLocal).toISOString() : new Date().toISOString(), note: withNote && note.trim() ? note.trim() : null, wallet: walletUse.toNumber() };
    if (complete && onConfirmComplete) onConfirmComplete(monetaryPays, meta);
    else onConfirm(monetaryPays, meta);
  };

  const handleConfirmRef = useRef(handleConfirm);
  useEffect(() => {
    handleConfirmRef.current = handleConfirm;
  });

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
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
  // One way of paying (the usual case): method tiles + one amount + cash given / reference. Split: one row per method.
  const lane = pays.length === 1 ? pays[0]! : null;
  const laneMethod = lane ? methods.find((x) => x.id === lane.paymentMethodId) : undefined;
  const laneCredit = lane ? isCreditMethod(lane.paymentMethodId) : false;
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
  const markRestCredit = () => {
    if (!creditMethod) return;
    setPays((ps) => [...ps, { key: String(Date.now()), paymentMethodId: creditMethod.id, accountId: null, amount: remainingDue.toFixed(2), tendered: "", referenceNo: "" }]);
  };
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
      <div data-pay-sheet className="w-[560px] max-w-[95vw] max-h-[92vh] overflow-auto rounded-[10px] bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)] max-sm:flex max-sm:max-h-[94dvh] max-sm:w-full max-sm:max-w-none max-sm:animate-[sheet-up_.18s_ease-out] max-sm:flex-col max-sm:rounded-t-2xl max-sm:rounded-b-none">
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

          {lane ? (
            <>
              <div className="mb-1.5 text-[13px] font-medium text-ink-soft">{paying ? "How was it paid?" : "How is it paid?"}</div>
              <div className={`mb-3 grid gap-1.5 ${visibleMethods.length <= 3 ? "grid-cols-3" : "grid-cols-4"} max-sm:grid-cols-3 max-sm:gap-2`}>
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
              </div>

              {!laneCredit && (
                <>
                  <div className="mb-2 grid grid-cols-2 gap-2.5">
                    <label className="block text-[13px] font-medium text-ink-soft">
                      {openAmount ?? (paying ? "Amount paid" : "Amount")}
                      <span className="mt-1 flex h-[46px] items-center gap-1.5 rounded-lg border-2 border-accent bg-white px-2.5 shadow-[0_0_0_3px_rgba(26,95,224,.12)]">
                        <span className="text-[16px] font-medium text-ink-soft">{sym}</span>
                        <input value={lane.amount} onChange={(e) => set(lane.key, { amount: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" aria-label="Amount"
                          autoFocus={!!openAmount || laneMethod?.kind !== "cash" || paying} onFocus={(e) => e.target.select()}
                          className="min-w-0 flex-1 bg-transparent text-[22px] font-bold tabular-nums text-ink !outline-none" />
                      </span>
                    </label>
                    {laneMethod?.kind === "cash" && !paying ? (
                      <label className="block text-[13px] font-medium text-ink-soft">
                        Cash given <span className="font-normal">(optional)</span>
                        <span className="mt-1 flex h-[46px] items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
                          <span className="text-[16px] font-medium text-ink-soft">{sym}</span>
                          <input ref={ref} value={lane.tendered} onChange={(e) => set(lane.key, { tendered: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" placeholder="exact" aria-label="Cash given"
                            autoFocus={!openAmount} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 bg-transparent text-[22px] font-bold tabular-nums text-ink !outline-none placeholder:text-[16px] placeholder:font-normal placeholder:text-ink-soft/70" />
                        </span>
                      </label>
                    ) : (
                      <label className="block text-[13px] font-medium text-ink-soft">
                        {refLabel(laneMethod)} <span className="font-normal">(optional)</span>
                        <input value={lane.referenceNo} onChange={(e) => set(lane.key, { referenceNo: e.target.value })} placeholder={laneMethod?.kind === "upi" ? "e.g. 4302 1188 7710" : "Ref"}
                          className={`${ctl} mt-1 !h-[46px]`} />
                      </label>
                    )}
                  </div>
                  {laneMethod?.kind === "cash" && !paying && !openAmount && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {quick.map((v) => (
                        <button key={v} type="button" onClick={() => set(lane.key, { tendered: String(v) })} className="h-[30px] rounded-full border border-line bg-white px-3 text-[13px] font-semibold tabular-nums hover:border-accent/60">{sym}{v}</button>
                      ))}
                      <button type="button" onClick={() => set(lane.key, { tendered: lane.amount })} className="h-[30px] rounded-full border border-line bg-white px-3 text-[13px] font-semibold hover:border-accent/60">Exact</button>
                    </div>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <div className="mb-1.5 text-[13px] font-medium text-ink-soft">{paying ? "Paid with" : "Paid with"}</div>
              <div className="mb-2 rounded-lg border border-line">
                {pays.map((p, laneIdx) => {
                  const isLaneCredit = isCreditMethod(p.paymentMethodId);
                  const m = methods.find((x) => x.id === p.paymentMethodId);
                  const list = accountsFor(m);
                  return (
                    <div key={p.key} className={`grid grid-cols-[1.15fr_1fr_1fr_1fr_28px] items-center gap-2 border-b border-line-soft px-2.5 py-2 last:border-b-0 max-sm:grid-cols-2 ${isLaneCredit ? "bg-brand-soft/60" : ""}`}>
                      <select value={p.paymentMethodId} aria-label="Method"
                        onChange={(e) => { const mid = Number(e.target.value); set(p.key, { paymentMethodId: mid, accountId: isCreditMethod(mid) ? null : getAccId(mid) }); }}
                        className={`${ctl} !h-[34px] font-semibold`}>
                        {visibleMethods.map((x) => <option key={x.id} value={x.id}>{methodIcon(x)} {x.name}</option>)}
                      </select>
                      {isLaneCredit ? (
                        <span className="truncate text-[13px] font-medium text-accent-2">{named ? `${customer!.name}'s account` : "Customer account"}</span>
                      ) : list.length > 1 ? (
                        <select value={p.accountId ?? ""} aria-label="Account" onChange={(e) => set(p.key, { accountId: e.target.value ? Number(e.target.value) : null })} className={`${ctl} !h-[34px] text-[13px]`}>
                          {list.map((acc) => <option key={acc.id} value={acc.id}>{acc.name}</option>)}
                        </select>
                      ) : (
                        <span className="truncate text-[13px] text-ink-soft">{accountName(p.accountId, m)}</span>
                      )}
                      <span className="flex h-[34px] items-center gap-1 rounded-lg border border-line bg-white px-2 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
                        <span className="text-[13px] text-ink-soft">{sym}</span>
                        <input value={p.amount} onChange={(e) => set(p.key, { amount: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" aria-label="Amount"
                          autoFocus={!!openAmount && laneIdx === 0} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 bg-transparent text-right text-[15px] font-semibold tabular-nums !outline-none" />
                      </span>
                      {isLaneCredit ? (
                        <input value={p.referenceNo} onChange={(e) => set(p.key, { referenceNo: e.target.value })} placeholder="Note" aria-label="Credit note" className={`${ctl} !h-[34px] text-[13px]`} />
                      ) : m?.kind === "cash" && !paying ? (
                        <input value={p.tendered} onChange={(e) => set(p.key, { tendered: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" placeholder="Given" aria-label="Cash given" onFocus={(e) => e.target.select()} className={`${ctl} !h-[34px] text-right tabular-nums text-[13px]`} />
                      ) : (
                        <input value={p.referenceNo} onChange={(e) => set(p.key, { referenceNo: e.target.value })} placeholder={m?.kind === "upi" ? "UTR" : "Ref"} aria-label={refLabel(m)} className={`${ctl} !h-[34px] text-[13px]`} />
                      )}
                      <button type="button" title="Remove" aria-label="Remove this method" onClick={() => setPays((ps) => ps.filter((x) => x.key !== p.key))}
                        className="grid h-7 w-7 place-items-center rounded-md text-ink-soft hover:bg-stop-soft hover:text-stop">✕</button>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* where the money goes, when, and splitting */}
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[13px] text-ink-soft">
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
              {lane && !laneCredit && (() => {
                const list = accountsFor(laneMethod);
                return list.length > 1 ? (
                  <label className="flex items-center gap-1.5">Into
                    <select value={lane.accountId ?? ""} aria-label="Account" onChange={(e) => set(lane.key, { accountId: e.target.value ? Number(e.target.value) : null })}
                      className="h-7 rounded-md border border-line bg-white px-1.5 text-[13px] font-semibold text-ink !outline-none focus:border-accent">
                      {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </label>
                ) : <span>Into <b className="font-semibold text-ink">{accountName(lane.accountId, laneMethod)}</b></span>;
              })()}
              {dated && (editDate ? (
                <label className="flex items-center gap-1.5">{lane && !laneCredit ? "·" : ""} {paying ? "Paid on" : "Received on"}
                  <input type="datetime-local" value={paidAtLocal} onChange={(e) => setPaidAtLocal(e.target.value)} className="h-7 rounded-md border border-line px-1.5 text-[13px] text-ink !outline-none focus:border-accent" />
                </label>
              ) : (
                <span>{lane && !laneCredit ? "· " : ""}{whenLabel} <button type="button" onClick={() => setEditDate(true)} className="font-semibold text-accent hover:underline">Change</button></span>
              ))}
            </span>
            {!single && !laneCredit && (
              <button type="button" onClick={addLane} className="font-semibold text-accent hover:underline">{lane ? "+ Split between methods" : "+ Add another method"}</button>
            )}
          </div>

          {/* something left on a bill: keep it on the customer's account */}
          {remainingDue.gt(0.005) && canCredit && creditMethod && !allowPartial && !laneCredit && named && (
            <button type="button" onClick={markRestCredit} className="mb-2.5 text-[13px] font-semibold text-accent hover:underline">
              Keep the rest {fmt(remainingDue, sym)} on credit
            </button>
          )}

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
    </div>
  );
}

/** A picture for each method tile on phones. */
function methodIcon(m: PaymentMethodOption) {
  const k = `${m.kind} ${m.name}`.toLowerCase();
  return k.includes("cash") ? "💵" : k.includes("upi") || k.includes("gpay") || k.includes("phonepe") ? "📱" : k.includes("card") ? "💳" : k.includes("credit") ? "📒" : k.includes("cheque") ? "🧾" : "🏦";
}
