"use client";
import { customerWallet } from "@/lib/services/sales";
import { supplierWallet } from "@/lib/services/purchases";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "@/components/ui/toast";
import Decimal from "decimal.js";
import { Button, Input, Select } from "@/components/ui";
import { fmt, nowLocal } from "@/components/documents/money";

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
  // Phones (mock-up "Receive money"): one lane shows as a big amount + method tiles + one reference field;
  // split payments fall back to the lane rows. Desktop is unchanged.
  const lane = pays.length === 1 ? pays[0]! : null;
  const laneMethod = lane ? methods.find((x) => x.id === lane.paymentMethodId) : undefined;
  const laneCredit = lane ? isCreditMethod(lane.paymentMethodId) : false;
  const named = !!customer && !customer.isDefault;
  const due = D(customer?.due ?? 0);
  const phoneQuick = [
    !openAmount && D(totalStr).gt(0.005) && { label: allowPartial ? "All" : "Full", v: totalStr },
    allowPartial && named && due.gt(0.005) && !due.eq(D(totalStr)) && { label: "All owed", v: due.toFixed(2) },
  ].filter(Boolean) as { label: string; v: string }[];

  return (
    <div
      className={`fixed inset-0 ${zIndex} flex items-center justify-center bg-title/40 p-4 max-sm:items-end max-sm:p-0`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div data-pay-sheet className="w-[660px] max-w-[95vw] max-h-[92vh] overflow-auto rounded-lg border border-line bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)] max-sm:flex max-sm:max-h-[94dvh] max-sm:w-full max-sm:max-w-none max-sm:animate-[sheet-up_.18s_ease-out] max-sm:flex-col max-sm:rounded-t-2xl max-sm:rounded-b-none max-sm:border-0">
        <div className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-line sm:hidden" aria-hidden />
        <header className="flex h-11 items-center justify-between border-b border-line-soft px-4 text-[14px] font-semibold max-sm:sticky max-sm:top-0 max-sm:z-10 max-sm:h-12 max-sm:shrink-0 max-sm:bg-white max-sm:text-[17px]">
          <span className="min-w-0 truncate">{title}</span>
          <button onClick={onClose} aria-label="Close" className="rounded px-2 py-1 text-ink-soft hover:bg-zebra max-sm:h-11 max-sm:w-11 max-sm:text-[18px]">
            ✕
          </button>
        </header>

        <div className="p-4 max-sm:flex-1">
          {/* phones: who is paying and what they owe */}
          {named && (
            <div className="mb-3 flex items-center gap-2.5 rounded-xl border border-line px-3 py-2.5 sm:hidden">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-soft text-[13px] font-bold text-brand">{customer!.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}</span>
              <span className="min-w-0 flex-1">
                <b className="block truncate text-[15px]">{customer!.name}</b>
                {due.abs().gt(0.005) && <span className="text-[13px] text-ink-soft">{paying ? "You owe" : due.gt(0) ? "Owes" : "Has advance"} <b className={due.gt(0) && !paying ? "text-stop" : "text-ink"}>{fmt(due.abs().toFixed(2), sym)}</b></span>}
              </span>
            </div>
          )}
          {subtitle && (
            <div className="-mt-1 mb-3 rounded-md bg-zebra px-3 py-2 text-[12.5px] font-medium text-ink-soft max-sm:mt-0">
              {subtitle}
            </div>
          )}
          {extra}

          {/* Amount to collect banner */}
          <div className={`mb-3 flex items-end justify-between rounded-md bg-zebra px-4 py-3 max-sm:py-2 ${lane ? "max-sm:hidden" : ""}`}>
            <span className="text-[12px] font-semibold uppercase tracking-wider text-ink-soft">{openAmount ?? (paying ? "To pay" : "To collect")}</span>
            <span className="text-right">
              <span className="block text-[34px] font-bold leading-none tabular-nums">{fmt(openAmount ? paidMoney.toFixed(2) : totalStr, sym)}</span>
              {walletUse.gt(0.005) && <span className="text-[11.5px] text-ink-soft">bill {fmt(billStr, sym)} − wallet {fmt(walletUse.toFixed(2), sym)}</span>}
            </span>
          </div>

          {walletOn && walletAvail && walletAvail.gt(0.005) && (
            <div className={`mb-3 flex items-center gap-3 rounded-md border px-3 py-2 ${useWallet ? "border-accent bg-brand-soft/70" : "border-line"}`}>
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                <input type="checkbox" checked={useWallet} onChange={(e) => setWallet(e.target.checked, walletAmt || Decimal.min(walletAvail, D(billStr)).toFixed(2))} className="h-4 w-4 accent-emerald-600" />
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold">💳 Pay from wallet</span>
                  <span className="block text-[11.5px] text-ink-soft">{fmt(walletAvail.toFixed(2), sym)} available · {walletSide === "supplier" ? "advance already paid to them, no new money leaves" : "advance already received, no new money"}</span>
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

          {lane && (
            <div className="mb-3 sm:hidden">
              <label className="block text-[13.5px] font-medium text-ink-soft">
                {openAmount ?? (paying ? "Amount paid" : "Amount")}
                <span className="mt-1 flex h-14 items-center gap-2 rounded-xl border-2 border-accent bg-white px-3 shadow-[0_0_0_3px_rgba(26,95,224,.12)]">
                  <span className="text-[22px] font-semibold text-ink-soft">{sym}</span>
                  <input value={lane.amount} onChange={(e) => set(lane.key, { amount: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" aria-label="Amount"
                    onFocus={(e) => e.target.select()} className="min-w-0 flex-1 bg-transparent text-[26px] font-bold tabular-nums text-ink !outline-none" />
                </span>
              </label>
              {phoneQuick.length > 0 && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {phoneQuick.map((q) => {
                    const on = D(lane.amount).eq(D(q.v));
                    return <button key={q.label} type="button" onClick={() => set(lane.key, { amount: q.v })}
                      className={`h-11 rounded-lg border text-[15px] font-semibold tabular-nums ${on ? "border-2 border-accent bg-brand-soft text-accent" : "border-line bg-white text-ink"}`}>{q.label} · {fmt(q.v, sym)}</button>;
                  })}
                </div>
              )}
            </div>
          )}

          {/* Quick Payment Method Buttons (Single Click Presets) */}
          <div className="mb-3 grid grid-cols-3 gap-1.5 sm:grid-cols-4 max-sm:gap-2">
            {visibleMethods.map((m) => {
              const isSelected =
                pays.length === 1 && pays[0]!.paymentMethodId === m.id;
              return (
                <Button
                  key={m.id}
                  type="button"
                  variant={isSelected ? "primary" : "secondary"}
                  className={`!h-10 font-medium max-sm:!h-16 max-sm:flex-col max-sm:!gap-0.5 max-sm:rounded-xl max-sm:text-[14px] ${isSelected ? "max-sm:!border-2 max-sm:!border-accent max-sm:!bg-brand-soft max-sm:!text-accent" : ""}`}
                  onClick={() => one(m.id)}
                >
                  <span aria-hidden className="text-[20px] leading-none sm:hidden">{methodIcon(m)}</span>
                  {m.name}
                </Button>
              );
            })}
          </div>

          {lane && !laneCredit && (
            <div className="mb-1 flex flex-col gap-2 sm:hidden">
              {laneMethod?.kind === "cash" && !paying ? (
                <label className="block text-[13.5px] font-medium text-ink-soft">Cash given <span className="font-normal">(optional — shows the change)</span>
                  <Input value={lane.tendered} onChange={(e) => set(lane.key, { tendered: e.target.value })} inputMode="decimal" placeholder="exact" className="mt-1 text-right tabular-nums" />
                </label>
              ) : (
                <label className="block text-[13.5px] font-medium text-ink-soft">{laneMethod?.kind === "upi" ? "UPI reference" : laneMethod?.kind === "card" ? "Card last 4 / ref" : "Reference"} <span className="font-normal">(optional)</span>
                  <Input value={lane.referenceNo} onChange={(e) => set(lane.key, { referenceNo: e.target.value })} placeholder={laneMethod?.kind === "upi" ? "e.g. 4302 1188 7710" : "Ref"} className="mt-1" />
                </label>
              )}
              {!single && <p className="text-[13px] text-ink-soft">Split between methods? <button type="button" onClick={addLane} className="font-semibold text-accent">Add another</button></p>}
            </div>
          )}

          {/* Payment Lines */}
          <div className={`flex flex-col gap-2 ${lane ? "max-sm:hidden" : ""}`}>
            {pays.map((p, laneIdx) => {
              const isLaneCredit = isCreditMethod(p.paymentMethodId);
              const m = methods.find((x) => x.id === p.paymentMethodId);
              const relevantAccs = m ? getAccountsForMethod(m, accounts) : accounts;
              const list = relevantAccs.length > 0 ? relevantAccs : accounts;

              return (
                <div
                  key={p.key}
                  className={`grid items-end gap-2 rounded-md border p-2 transition-colors ${
                    isLaneCredit
                      ? "border-[#c9d9f8] bg-brand-soft/60"
                      : "border-line bg-surface"
                  } grid-cols-[1.1fr_1.1fr_95px_1fr_auto] max-sm:grid-cols-2`}
                >
                  {/* Method */}
                  <label className="text-[11px] text-ink-soft">
                    Method
                    <Select
                      value={p.paymentMethodId}
                      onChange={(e) => {
                        const mid = Number(e.target.value);
                        set(p.key, {
                          paymentMethodId: mid,
                          accountId: isCreditMethod(mid) ? null : getAccId(mid),
                        });
                      }}
                      className="!h-8"
                    >
                      {visibleMethods.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </Select>
                  </label>

                  {/* Account / Credit indicator */}
                  <label className="text-[11px] text-ink-soft">
                    {isLaneCredit ? "Credit Account" : "Account"}
                    {isLaneCredit ? (
                      <div className="flex h-8 items-center rounded border border-[#c9d9f8] bg-brand-soft px-2 text-[11px] font-medium text-accent-2">
                        Customer credit account
                      </div>
                    ) : (
                      <Select
                        value={p.accountId ?? ""}
                        onChange={(e) => {
                          set(p.key, { accountId: e.target.value ? Number(e.target.value) : null });
                        }}
                        className="!h-8 text-[12px]"
                      >
                        <option value="">Default account</option>
                        {list.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name} {acc.accountTypeName ? `(${acc.accountTypeName})` : ""}
                          </option>
                        ))}
                      </Select>
                    )}
                  </label>

                  {/* Amount */}
                  <label className="text-[11px] text-ink-soft">
                    Amount
                    <Input
                      value={p.amount}
                      onChange={(e) => set(p.key, { amount: e.target.value })}
                      inputMode="decimal"
                      autoFocus={!!openAmount && laneIdx === 0}
                      className="!h-8 text-right font-semibold tabular-nums"
                      onFocus={(e) => e.target.select()}
                    />
                  </label>

                  {/* Tendered or Reference */}
                  {isLaneCredit ? (
                    <label className="text-[11px] text-ink-soft">
                      Note / Memo
                      <Input
                        value={p.referenceNo}
                        onChange={(e) => set(p.key, { referenceNo: e.target.value })}
                        className="!h-8 text-[12px]"
                        placeholder="Credit memo"
                      />
                    </label>
                  ) : m?.kind === "cash" && !paying ? (
                    <label className="text-[11px] text-ink-soft">
                      Tendered
                      <Input
                        ref={ref}
                        autoFocus={!openAmount}
                        value={p.tendered}
                        onChange={(e) => set(p.key, { tendered: e.target.value })}
                        inputMode="decimal"
                        placeholder="exact"
                        className="!h-8 text-right tabular-nums"
                        onFocus={(e) => e.target.select()}
                      />
                    </label>
                  ) : (
                    <label className="text-[11px] text-ink-soft">
                      {m?.kind === "card" ? "Last 4 / ref" : "Reference #"}
                      <Input
                        value={p.referenceNo}
                        onChange={(e) => set(p.key, { referenceNo: e.target.value })}
                        className="!h-8 text-[12px]"
                        placeholder={m?.kind === "upi" ? "UTR / Txn ID" : "Ref"}
                      />
                    </label>
                  )}

                  {/* Lane action buttons: [+] to split / add lane, [✕] to remove lane */}
                  <div className="flex items-center gap-1 pb-[1px]">
                    {!single && <button
                      type="button"
                      title="Add another payment lane"
                      onClick={addLane}
                      className="flex h-8 w-8 items-center justify-center rounded border border-line bg-zebra text-[15px] font-bold text-ink hover:border-brand hover:bg-brand/10 hover:text-brand transition-colors"
                    >
                      +
                    </button>}
                    {pays.length > 1 && (
                      <button
                        type="button"
                        title="Remove payment lane"
                        onClick={() => setPays((ps) => ps.filter((x) => x.key !== p.key))}
                        className="flex h-8 w-8 items-center justify-center rounded text-ink-soft hover:bg-red-50 hover:text-red-700 transition-colors"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Quick Mark Remaining as Credit Button */}
          {remainingDue.gt(0.005) && canCredit && (
            <div className="mt-1 flex items-center justify-between gap-2 px-1 text-[12px]">
              <span className="text-accent-2 font-medium">
                Remaining balance: <b>{fmt(remainingDue, sym)}</b>
              </span>
              <button
                type="button"
                onClick={() => {
                  if (!creditMethod) return;
                  setPays((ps) => [
                    ...ps,
                    {
                      key: String(Date.now()),
                      paymentMethodId: creditMethod.id,
                      accountId: null,
                      amount: remainingDue.toFixed(2),
                      tendered: "",
                      referenceNo: "",
                    },
                  ]);
                }}
                className="rounded border border-dashed border-[#c9d9f8] bg-brand-soft px-2.5 py-1 text-[11.5px] font-semibold text-accent-2 hover:bg-brand-soft transition-colors"
              >
                + Mark remaining {fmt(remainingDue, sym)} as Credit
              </button>
            </div>
          )}

          {/* Credit Information / Warning */}
          {!allowPartial && totalCredit.gt(0.005) && (
            <div className="mt-2.5 rounded-md border border-[#c9d9f8] bg-brand-soft p-3 text-[13px] text-accent-2">
              {customer && !customer.isDefault ? (
                <>
                  {paidMoney.gt(0) && (
                    <span>Collecting <b>{fmt(paidMoney, sym)}</b> now. </span>
                  )}
                  <b>{fmt(totalCredit, sym)}</b> goes on credit account of <b>{customer.name}</b>.
                  {Number(customer.due) > 0 && (
                    <> Current outstanding due: {fmt(customer.due ?? 0, sym)}.</>
                  )}
                </>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span>
                    Walk-in customers cannot buy on credit. Select or add a customer to bill <b>{fmt(totalCredit, sym)}</b> on credit:
                  </span>
                  {onRequestCustomer && (
                    <Button
                      type="button"
                      variant="primary"
                      className="!h-8 !text-xs font-semibold whitespace-nowrap"
                      onClick={() => onRequestCustomer()}
                    >
                      Select / Add Customer
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Quick Cash Presets (only shown if Cash is one of the lanes) */}
          {cash && !paying && !openAmount && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {quick.map((v) => (
                <Button
                  key={v}
                  type="button"
                  variant="secondary"
                  className="!h-8"
                  onClick={() => set(cash.key, { tendered: String(v) })}
                >
                  {sym}{v}
                </Button>
              ))}
              <Button
                type="button"
                variant="secondary"
                className="!h-8"
                onClick={() => set(cash.key, { tendered: cash.amount })}
              >
                Exact
              </Button>
            </div>
          )}

          {dated && (
            <label className="mt-3 flex items-center gap-2 text-[12px] text-ink-soft">
              {paying ? "Paid on" : "Received on"}
              <Input type="datetime-local" value={paidAtLocal} onChange={(e) => setPaidAtLocal(e.target.value)} className="!h-8 !w-56" />
            </label>
          )}
          {withNote && (
            <label className="mt-3 block text-[12px] text-ink-soft">
              Description <span className="text-[11px]">(optional — shows on the statement)</span>
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="e.g. advance for Sunday order, settled at the shop…" className="mt-1 !h-8" />
            </label>
          )}

          {/* Change & Due Summary */}
          <div className="mt-3 grid grid-cols-2 gap-3 text-[13px]">
            <div className="rounded-md bg-zebra px-3 py-2">
              <div className="text-[11px] uppercase tracking-wider text-ink-soft">
                {change.gt(0) ? "Change" : paying ? "Paid now" : "Collected Now"}
              </div>
              <div className="text-[20px] font-bold tabular-nums text-accent">
                {change.gt(0) ? fmt(change, sym) : fmt(paidMoney, sym)}
              </div>
            </div>
            <div
              className={`rounded-md px-3 py-2 ${
                totalCredit.gt(0.005) ? "border border-[#c9d9f8] bg-brand-soft" : "bg-zebra"
              }`}
            >
              <div className="text-[11px] uppercase tracking-wider text-ink-soft">
                {openAmount ?? (advance.gt(0.005) ? "Kept as advance" : allowPartial ? (totalCredit.gt(0.005) ? "Still due" : "Balance") : totalCredit.gt(0.005) ? "Balance on Credit" : "Balance")}
              </div>
              <div
                className={`text-[20px] font-bold tabular-nums ${
                  totalCredit.gt(0.005) ? "text-accent-2" : ""
                }`}
              >
                {fmt(advance.gt(0.005) ? advance : totalCredit, sym)}
              </div>
              {!allowPartial && totalCredit.gt(0.005) && (
                <div className="text-[11px] text-accent-2">
                  {customer && !customer.isDefault
                    ? canCredit
                      ? `Credit sale to ${customer.name}`
                      : "You cannot make credit sales"
                    : "Pick a customer for a credit sale"}
                </div>
              )}
            </div>
          </div>

          {/* Walk-in Credit prompt if partial payment left */}
          {totalCredit.gt(0.005) && (!customer || customer.isDefault) && (
            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-md border border-[#c9d9f8] bg-brand-soft p-2.5 text-[12px] text-accent-2">
              <div>
                <span className="block font-semibold">Walk-in customers must pay in full</span>
                <span className="text-[11px] text-accent-2">Select or add a customer to bill on credit.</span>
              </div>
              {onRequestCustomer && (
                <Button
                  type="button"
                  variant="secondary"
                  className="!h-8 !text-xs font-semibold whitespace-nowrap border-[#c9d9f8] text-accent-2 hover:bg-brand-soft"
                  onClick={() => onRequestCustomer()}
                >
                  + Select / Add Customer
                </Button>
              )}
            </div>
          )}

          {onConfirmComplete && (
            <Button
              type="button"
              variant="secondary"
              className="mt-4 !h-11 w-full !border-[#c9d9f8] !bg-brand-soft !text-[14px] font-bold !text-accent hover:!bg-brand-soft"
              disabled={blocked}
              onClick={() => handleConfirm(true)}
              title="Bill it and mark it delivered now — nothing is sent to the kitchen"
            >
              {busy ? "Saving…" : completeLabel}
            </Button>
          )}

          {/* Action Buttons */}
          <div className={`${onConfirmComplete ? "mt-2" : "mt-4"} grid grid-cols-5 gap-2 max-sm:sticky max-sm:bottom-0 max-sm:-mx-4 max-sm:-mb-4 max-sm:flex max-sm:border-t max-sm:border-line-soft max-sm:bg-white max-sm:px-3 max-sm:pt-2.5 max-sm:pb-[max(.75rem,env(safe-area-inset-bottom))]`}>
            <Button type="button" variant="secondary" className="col-span-2 !h-11 max-sm:hidden" onClick={onClose} hotkey="Esc">
              Back
            </Button>
            <Button
              type="button"
              variant="money"
              className="col-span-3 !h-11 !text-[15px] max-sm:!h-14 max-sm:flex-1 max-sm:rounded-xl max-sm:!text-[17px]"
              disabled={blocked}
              onClick={() => handleConfirm()}
              hotkey="Enter"
            >
              {/* phones: the button repeats the amount so it is checked before saving */}
              {!busy && confirmLabel && paidMoney.gt(0.005) && <span className="sm:hidden">✓ {confirmLabel} · {fmt(paidMoney, sym)}</span>}
              <span className={!busy && confirmLabel && paidMoney.gt(0.005) ? "max-sm:hidden" : ""}>{busy
                ? "Saving…"
                : confirmLabel ??
                  (totalCredit.gt(0.005)
                    ? paidMoney.gt(0.005)
                      ? `Collect ${fmt(paidMoney, sym)} & Credit ${fmt(totalCredit, sym)}`
                      : "Bill on credit"
                    : "Bill & print")}</span>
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
