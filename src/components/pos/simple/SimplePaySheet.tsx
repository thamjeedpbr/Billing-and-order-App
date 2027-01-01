"use client";
import { useEffect, useMemo, useState } from "react";
import Decimal from "decimal.js";
import { customerWallet } from "@/lib/services/sales";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { getAccountsForMethod, type CollectPaymentModalProps, type PaymentLineItem, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { MultiPay, PayTheRest } from "@/components/payments/MultiPay";
import type { SplitLine } from "@/lib/payments/multi-pay";
import { Sheet } from "../Sheet";
import { useReceiptPrint } from "../receipt-print";
import { D, type BillDiscount } from "../types";
import { usePointsOffer, pointsProblem, pointsWorth } from "@/components/loyalty/UsePoints";
import { SimplePointsRow } from "./SimplePoints";
import { SimpleDiscountRow, SimpleDiscountSheet } from "./SimpleDiscount";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "⌫"] as const;
const NOTES = [100, 200, 500, 1000, 2000];
const ICON: Record<string, string> = { cash: "💵", upi: "📱", card: "💳", bank: "🏦", bank_transfer: "🏦", cheque: "📝" };

/**
 * Simple POS pay sheet (docs/22 §4.3): three big method tiles (the rest under Other), "Cash given" with note chips and
 * a keypad, the change in large type, DONE (and, while the bill prints by itself, DONE without printing). Same props and the same payments array as CollectPaymentModal,
 * so PosScreen posts exactly what it posts for the Classic screen. Several ways at once: the Multi-pay window, opened by its
 * button, or by tapping another way after less cash than the bill is typed (that way then takes the balance).
 */
export function SimplePaySheet({
  title,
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
  onClose,
  onConfirm,
  onRequestCustomer,
  onConfirmComplete,
  payOnly = false,
  allowPartial = false,
  dated = false, // a bill made earlier (SALES): collecting what is left of it
  wallet = false,
  points = null,
  discount,
}: CollectPaymentModalProps & { /** A new bill from the cart: its discount can be given here. */ discount?: BillDiscount }) {
  const t = useT();
  const printsReceipt = useReceiptPrint();
  const skipPrint = payOnly && printsReceipt && !onConfirmComplete; // that slot is taken by "hand over now" on a kitchen cart
  // method names come from the business's own list; the common ones ("Cash") have a translation, the rest stay as typed
  const label = (m: PaymentMethodOption) => `${ICON[m.kind] ?? "💰"} ${t(m.name)}`;
  const billStr = typeof total === "number" ? total.toFixed(2) : String(total);
  const named = !!customer?.id && !customer.isDefault;

  // customer's advance (wallet) comes off the bill first, as on the Classic sheet
  const walletOn = !!wallet && wallet !== "supplier" && named;
  const [walletAvail, setWalletAvail] = useState<Decimal | null>(null);
  const [useWallet, setUseWallet] = useState(true);
  useEffect(() => {
    if (!walletOn) return;
    let live = true;
    customerWallet(Number(customer!.id)).then((v) => { if (live) setWalletAvail(D(v)); }).catch(() => {});
    return () => { live = false; };
  }, [walletOn, customer]);
  const walletUse = walletOn && useWallet && walletAvail ? Decimal.max(Decimal.min(walletAvail, D(billStr)), 0) : new Decimal(0);
  // loyalty points, after the advance: only when the customer asks for it
  const offer = usePointsOffer(points, named ? customer : null);
  const [usePts, setUsePts] = useState(false);
  const [pts, setPts] = useState("");
  const ptsDue = Decimal.max(D(billStr).minus(walletUse), 0).toFixed(2);
  const ptsBad = !!offer && usePts && pointsProblem(offer, pts, ptsDue) !== null;
  const ptsUse = offer && usePts && !ptsBad ? Decimal.min(pointsWorth(offer, pts), D(ptsDue)) : new Decimal(0);
  const toCollect = Decimal.max(D(ptsDue).minus(ptsUse), 0);

  const visible = useMemo(() => methods.filter((m) => m.kind !== "credit" && (m.kind === "cash" || getAccountsForMethod(m, accounts).length > 0)), [methods, accounts]);
  // cash → upi → card first, the rest under Other
  const rank = (m: PaymentMethodOption) => ({ cash: 0, upi: 1, card: 2 } as Record<string, number>)[m.kind] ?? 9;
  const ordered = [...visible].sort((a, b) => rank(a) - rank(b));
  const main = ordered.slice(0, 3);
  const other = ordered.slice(3);
  const [discOpen, setDiscOpen] = useState(false);
  const [showOther, setShowOther] = useState(false);
  const [methodId, setMethodId] = useState<number | null>(ordered[0]?.id ?? null);
  const method = visible.find((m) => m.id === methodId) ?? null;
  const isCash = method?.kind === "cash";
  const accountFor = (m: PaymentMethodOption) => m.defaultAccountId ?? getAccountsForMethod(m, accounts)[0]?.id ?? accounts[0]?.id ?? null;

  // "Cash given" (cash) or "Pay now" (a partial advance): typed on the keypad; empty = exact
  const [text, setText] = useState("");
  const typed = text === "" ? null : D(text);
  const given = isCash ? typed : null;
  const amount = allowPartial && typed != null ? Decimal.min(typed, toCollect) : toCollect;
  const change = given && given.gt(amount) ? given.minus(amount) : new Decimal(0);
  const short = given != null && given.lt(amount) && !allowPartial;
  const key = (k: string) => setText((t) => (k === "⌫" ? t.slice(0, -1) : t === "0" ? k : (t + k).replace(/^0+(?=\d)/, "")));

  const pays = (): PaymentLineItem[] =>
    method && amount.gt(0.005)
      ? [{ key: "1", paymentMethodId: method.id, accountId: accountFor(method), amount: amount.toFixed(2), tendered: given ? Decimal.max(given, amount).toFixed(2) : "", referenceNo: "" }]
      : [];
  const meta = (noPrint = false) => ({ noPrint, paidAt: new Date().toISOString(), note: null, wallet: walletUse.toNumber(), points: ptsUse.gt(0) ? D(pts).toNumber() : 0 });

  const confirm = (complete = false, noPrint = false) => {
    if (busy || ptsBad) return;
    if (short) return toast(t("Cash given is less than {amount}", { amount: fmt(amount.toFixed(2), sym) }), "error");
    if (allowPartial && amount.plus(walletUse).lte(0.005)) return toast(t("Enter the amount paid now"), "error");
    const p = pays();
    if (complete && onConfirmComplete) onConfirmComplete(p, { wallet: walletUse.toNumber() });
    else onConfirm(p, meta(noPrint));
  };
  // ---- several ways at once ----
  const [multi, setMulti] = useState<SplitLine[] | null>(null);
  const canMulti = visible.length > 1 && !ptsBad && toCollect.gt(0.005);
  const left = canMulti && short && given?.gt(0) ? toCollect.minus(given) : null;
  /** Open Multi-pay; after a short cash amount, `restWith` takes the balance. */
  const openMulti = (restWith?: PaymentMethodOption) => {
    const line = (m: PaymentMethodOption, v: Decimal): SplitLine => ({ paymentMethodId: m.id, accountId: accountFor(m), amount: v.toFixed(2), tendered: "", referenceNo: "" });
    setMulti([...(left && method ? [line(method, given!)] : []), ...(left && restWith ? [line(restWith, left)] : [])]);
  };
  const submitMulti = (complete: boolean, noPrint = false) => (lines: SplitLine[]) => {
    const p = lines.map((l, i) => ({ ...l, key: String(i + 1) }));
    if (complete && onConfirmComplete) onConfirmComplete(p, { wallet: walletUse.toNumber() });
    else onConfirm(p, meta(noPrint));
  };
  const credit = () => {
    if (busy || ptsBad) return;
    if (!named) return onRequestCustomer?.();
    onConfirm([], meta());
  };

  const tile = (m: PaymentMethodOption) => (
    <button key={m.id} type="button" onClick={() => { if (left && m.id !== methodId) return openMulti(m); setMethodId(m.id); setText(""); }} className={`h-16 rounded-2xl text-[18px] font-bold transition active:scale-95 max-sm:h-14 max-sm:text-[16px] ${methodId === m.id ? "bg-brand text-white shadow" : "bg-white text-ink ring-1 ring-line"}`}>
      {label(m)}
    </button>
  );

  // in place of the pay sheet, not over it: one keypad at a time, and Esc / Back return here
  if (discOpen && discount) return <SimpleDiscountSheet discount={discount} sym={sym} onClose={() => setDiscOpen(false)} />;

  return (
    <Sheet title={t(title ?? "Collect payment")} onClose={onClose} width="w-[600px]" zIndex="z-[160]">
      {subtitle && <p className="-mt-2 mb-3 text-[14px] text-ink-soft">{subtitle}</p>}
      <div className="mb-3 flex items-center justify-between rounded-2xl bg-zebra px-5 py-4 max-sm:px-4 max-sm:py-3">
        <span className="text-[15px] font-semibold uppercase tracking-wide text-ink-soft">{allowPartial && !dated ? t("Order total") : t("To collect")}</span>
        <span className="text-[36px] font-black tabular-nums leading-none max-sm:text-[30px]">{fmt(toCollect.toFixed(2), sym)}</span>
      </div>
      {discount && <SimpleDiscountRow discount={discount} sym={sym} onOpen={() => { if (!busy) setDiscOpen(true); }} />}
      {walletOn && walletAvail && walletAvail.gt(0.005) && (
        <button type="button" onClick={() => setUseWallet((v) => !v)} className={`mb-3 flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left ring-1 ${useWallet ? "bg-brand-soft ring-accent" : "bg-white ring-line"}`}>
          <span className={`flex h-7 w-7 items-center justify-center rounded-md text-[18px] ${useWallet ? "bg-accent text-white" : "bg-white ring-1 ring-line"}`}>{useWallet ? "✓" : ""}</span>
          <span className="flex-1 text-[16px] font-semibold">{t("Use {amount} already paid by {name}", { amount: fmt(Decimal.min(walletAvail, D(billStr)).toFixed(2), sym), name: customer!.name })}</span>
        </button>
      )}
      {offer && <SimplePointsRow offer={offer} due={ptsDue} on={usePts} points={pts} sym={sym} onChange={(on, p) => { setUsePts(on); setPts(p); setText(""); }} />}
      <div className="mb-2 grid grid-cols-3 gap-2">{main.map(tile)}</div>
      {showOther && other.length > 0 && <div className="mb-2 grid grid-cols-3 gap-2">{other.map(tile)}</div>}
      {(canMulti || (other.length > 0 && !showOther)) && (
        <div className="mb-2 flex gap-2">
          {other.length > 0 && !showOther && <button type="button" onClick={() => setShowOther(true)} className="h-12 min-w-0 flex-1 truncate rounded-xl px-2 text-[15px] font-semibold text-ink-soft ring-1 ring-line active:bg-zebra">{t("Other ways to pay ▾")}</button>}
          {canMulti && <button type="button" onClick={() => openMulti()} className="h-12 min-w-0 flex-1 truncate rounded-xl border border-dashed border-accent bg-white px-2 text-[16px] font-bold text-accent active:bg-brand-soft"><span aria-hidden>➗</span> {t("Multi-pay")}</button>}
        </div>
      )}

      {toCollect.gt(0.005) && (isCash || allowPartial) && (
        <div className="mt-3 rounded-2xl border border-line bg-white p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[16px] font-semibold">{isCash ? t("Cash given") : t("Pay now")}</span>
            <span className="text-[28px] font-bold tabular-nums">{text ? fmt(D(text).toFixed(2), sym) : <span className="text-ink-soft">{isCash ? t("exact") : fmt(toCollect.toFixed(2), sym)}</span>}</span>
          </div>
          <div className="mb-2 flex flex-wrap gap-2">
            {NOTES.filter((n) => (isCash && !allowPartial ? n >= toCollect.toNumber() : n <= toCollect.toNumber())).map((n) => (
              <button key={n} type="button" onClick={() => setText(String(n))} className={`h-11 rounded-full px-4 text-[16px] font-bold max-sm:h-10 max-sm:px-3 max-sm:text-[15px] tabular-nums active:scale-95 ${text === String(n) ? "bg-brand text-white" : "bg-zebra text-ink"}`}>
                {sym}{n}
              </button>
            ))}
            <button type="button" onClick={() => setText("")} className={`h-11 rounded-full px-4 text-[16px] font-bold active:scale-95 ${text === "" ? "bg-brand text-white" : "bg-zebra text-ink"}`}>{t("Exact")}</button>
          </div>
          <div className="grid grid-cols-6 gap-1.5 max-sm:grid-cols-4">
            {KEYS.map((k) => (
              <button key={k} type="button" onClick={() => key(k)} aria-label={k === "⌫" ? t("Delete") : k} className="h-12 rounded-xl border border-line bg-white text-[20px] font-semibold tabular-nums active:bg-brand-soft">{k}</button>
            ))}
          </div>
        </div>
      )}

      {isCash && change.gt(0.005) && (
        <div className="mt-3 flex items-center justify-between rounded-2xl bg-brand-soft px-5 py-4 text-brand max-sm:px-4 max-sm:py-3">
          <span className="text-[17px] font-bold">{t("Change to give back")}</span>
          <span className="text-[36px] font-black tabular-nums leading-none">{fmt(change.toFixed(2), sym)}</span>
        </div>
      )}
      {left && <div className="mt-3"><PayTheRest simple left={left} sym={sym} methods={ordered.filter((m) => m.id !== methodId)} onPick={(id) => openMulti(visible.find((m) => m.id === id))} /></div>}
      {short && !left && <p className="mt-2 text-center text-[15px] font-semibold text-stop">{t("Cash given is less than the bill")}</p>}
      {error && !busy && <p role="alert" className="mt-3 rounded-2xl border-2 border-stop bg-stop-soft px-4 py-3 text-center text-[17px] font-bold text-stop">{error}</p>}

      {/* phones: the main button stays in view at the bottom of the sheet while the rest scrolls */}
      <div className="max-sm:sticky max-sm:-bottom-4 max-sm:z-[1] max-sm:-mx-4 max-sm:bg-white max-sm:px-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))] max-sm:pt-1">
      <button type="button" disabled={busy || ptsBad || short || !method} onClick={() => confirm(false)} className="mt-4 h-[72px] w-full rounded-2xl bg-accent text-[24px] font-black text-white shadow-lg active:scale-[.98] disabled:opacity-40 max-sm:mt-2 max-sm:h-14 max-sm:text-[20px]">
        {busy ? t("Saving…") : confirmLabel ? `✅ ${t(confirmLabel)}` : printsReceipt ? t("✅ DONE & PRINT") : t("✅ DONE")}
      </button>
      {skipPrint && (
        <button type="button" disabled={busy || ptsBad || short || !method} onClick={() => confirm(false, true)} className="mt-2 h-16 w-full rounded-2xl bg-white text-[20px] font-black text-accent ring-2 ring-accent active:scale-[.98] disabled:opacity-40 max-sm:h-12 max-sm:text-[17px]">{t("✅ DONE, NO PRINT")}</button>
      )}
      </div>
      {onConfirmComplete && (
        <button type="button" disabled={busy || ptsBad || short || !method} onClick={() => confirm(true)} className="mt-2 h-14 w-full rounded-xl bg-white text-[17px] font-bold text-ink ring-1 ring-line active:scale-[.98] disabled:opacity-40">{t("✓ Pay & hand over now")}</button>
      )}
      {canCredit && !allowPartial && (
        <button type="button" disabled={busy || ptsBad} onClick={credit} className="mt-2 h-14 w-full rounded-xl bg-white text-[17px] font-bold text-accent-2 ring-1 ring-line active:scale-[.98] disabled:opacity-40">
          {named ? t("📒 Write in {name}'s book (pay later)", { name: customer!.name }) : t("📒 Pay later — pick the customer")}
        </button>
      )}
      <button type="button" onClick={onClose} className="mt-2 h-12 w-full rounded-xl text-[16px] font-semibold text-ink-soft active:bg-zebra">{t("← Back")}</button>
      {multi && (
        <MultiPay simple total={toCollect.toFixed(2)} sym={sym} methods={ordered} accounts={accounts} start={multi} rest={allowPartial ? "due" : named && canCredit ? "credit" : "none"} restName={customer?.name}
          busy={busy} error={error} onClose={() => setMulti(null)} onConfirm={submitMulti(false)} onComplete={onConfirmComplete ? submitMulti(true) : skipPrint ? submitMulti(false, true) : undefined} completeLabel={skipPrint ? t("✅ DONE, NO PRINT") : t("✓ Pay & hand over now")} />
      )}
    </Sheet>
  );
}
