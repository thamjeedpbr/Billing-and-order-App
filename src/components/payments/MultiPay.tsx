"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Decimal from "decimal.js";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { translate } from "@/lib/i18n/core";
import { getAccountsForMethod, type PaymentAccountOption, type PaymentMethodOption } from "@/lib/payments/account-fit";
import { cleanAmount, multiPayLines, multiPayState, splitTotal, toMoney, type MultiPayRow, type MultiPayRule, type SplitLine } from "@/lib/payments/multi-pay";

export type { SplitLine } from "@/lib/payments/multi-pay";

/** Module screens carry a shorter method (no kind on some): what the window needs at least. */
export type MultiPayMethod = Pick<PaymentMethodOption, "id" | "name"> & Partial<Omit<PaymentMethodOption, "id" | "name" | "kind" | "allowedInPurchase">> & { kind?: string | null; allowedInPurchase?: boolean | null };

const PAD = ["1", "2", "3", "4", "5", "⌫", "6", "7", "8", "9", "0", "."] as const;

/** A picture for each way of paying. */
export function methodIcon(m: { name: string; kind?: string | null }) {
  const k = `${m.kind ?? ""} ${m.name}`.toLowerCase();
  return k.includes("cash") ? "💵" : k.includes("upi") || k.includes("gpay") || k.includes("phonepe") ? "📱" : k.includes("card") ? "💳" : k.includes("credit") ? "📒" : k.includes("cheque") ? "🧾" : "🏦";
}

type Common = {
  total: string | number; sym: string;
  methods: MultiPayMethod[]; accounts: PaymentAccountOption[];
  /** Money going out (supplier, expense, staff): no change is given. */
  paying?: boolean;
  /** Simple POS: a keypad, and no accounts or references to think about. */
  simple?: boolean;
};

/**
 * The Multi-pay window (docs/modules/payments.md §3c): every way of paying in one list, an amount box on each, one
 * button. It only collects the amounts — the screen that opened it posts them.
 */
export function MultiPay({ total, sym, methods, accounts, paying = false, simple = false, start, rest = "none", restName, allowAdvance = false, open = false, label, busy = false, error, onClose, onConfirm, onComplete, completeLabel }: Common & {
  /** Amounts already keyed in: a split being edited, or the cash typed before Multi-pay was tapped. */
  start?: SplitLine[];
  /** What happens to an amount not covered: it must be covered, it stays due, or it goes on the customer's account. */
  rest?: "none" | "due" | "credit"; restName?: string;
  /** More than the total is kept as an advance (a contact's dues). */
  allowAdvance?: boolean;
  /** No amount set yet: what is entered here is the amount. */
  open?: boolean;
  /** The confirm button, before the amount: "Collect", "Pay", "Use these amounts". */
  label?: string;
  busy?: boolean; error?: string | null;
  onClose: () => void; onConfirm: (lines: SplitLine[]) => void;
  /** A second button (the POS: pay and hand over now). */
  onComplete?: (lines: SplitLine[]) => void; completeLabel?: string;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const list = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  const fitOf = (m: MultiPayMethod) => getAccountsForMethod({ ...m, kind: m.kind ?? "", allowedInPurchase: m.allowedInPurchase ?? undefined }, accounts);
  const [rows, setRows] = useState<MultiPayRow[]>(() => list.map((m) => {
    const was = start?.find((l) => l.paymentMethodId === m.id);
    const account = m.defaultAccountId ?? fitOf(m)[0]?.id ?? null; // none fits: nothing picked, the server uses the usual account or asks for one
    // cash handed over (with its change) comes back as it was typed
    const amount = was ? toMoney(was.tendered).gt(toMoney(was.amount)) ? was.tendered : was.amount : "";
    return { paymentMethodId: m.id, kind: m.kind ?? "", accountId: was?.accountId ?? account, amount: amount.replace(/\.0+$/, ""), referenceNo: was?.referenceNo ?? "" };
  }));
  const [active, setActive] = useState<number | null>(() => (rows.find((r) => !toMoney(r.amount).gt(0)) ?? rows[0])?.paymentMethodId ?? null);
  const fresh = useRef(true); // the next keypad digit replaces what is in the box, as typing over a selected amount does
  const rule: MultiPayRule = { paying, allowAdvance, open };
  const s = multiPayState(rows, total, rule);
  const set = (id: number, p: Partial<MultiPayRow>) => setRows((rs) => rs.map((r) => (r.paymentMethodId === id ? { ...r, ...p } : r)));
  const focus = (id: number) => { setActive(id); box.current?.querySelector<HTMLInputElement>(`[data-amount="${id}"]`)?.focus(); };

  const blocked = busy || s.paid.lte(0) || s.over.gt(0) || (rest === "none" && s.left.gt(0));
  const finish = (fn: (lines: SplitLine[]) => void) => { if (!blocked) fn(multiPayLines(rows, total, rule)); };
  const key = (k: string) => {
    if (active == null) return;
    const cur = fresh.current && k !== "⌫" ? "" : rows.find((r) => r.paymentMethodId === active)?.amount ?? "";
    fresh.current = false;
    set(active, { amount: k === "⌫" ? cur.slice(0, -1) : cleanAmount(cur + k) });
  };

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keys.current = (e) => {
      if (document.querySelectorAll("[data-modal-top]").length > 1) return; // a message opened over this window has the keys
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); if (!busy) onClose(); return; }
      // the screens underneath have their own Enter / F keys: none of them act while this window is open
      if (e.key === "Enter" && !(e.target as HTMLElement).closest?.("button")) { e.preventDefault(); e.stopImmediatePropagation(); finish(onConfirm); return; }
      if (/^F\d+$/.test(e.key) && e.key !== "F5" && e.key !== "F12") { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (e.key === "Tab" && box.current) {
        const all = [...box.current.querySelectorAll<HTMLElement>("input,select,button:not([disabled])")];
        const at = all.indexOf(document.activeElement as HTMLElement), next = e.shiftKey ? at - 1 : at + 1;
        if (at < 0 || next < 0 || next >= all.length) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0]?.focus(); }
      }
    };
  });
  useEffect(() => {
    const k = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, []);

  const sum = s.over.gt(0) ? { text: t("Too much entered"), v: s.over, bad: true }
    : s.change.gt(0) ? { text: t("Change to give back"), v: s.change }
    : s.advance.gt(0) ? { text: t("Kept as advance"), v: s.advance }
    : open ? { text: t("Total"), v: s.paid }
    : s.left.lte(0) ? { text: t("Fully paid"), v: s.left }
    : { text: rest === "credit" ? t("Goes on {name}'s account", { name: restName ?? "" }) : rest === "due" ? t("Still due") : t("Balance left"), v: s.left };
  const verb = label ?? (paying ? t("Pay") : t("Collect"));

  return createPortal(
    // React events of a portal reach the window it was opened from: its Tab / click handling must not see them
    <div data-modal-top className="fixed inset-0 z-[165] flex items-center justify-center bg-title/40 p-4 text-[14px] text-ink max-sm:items-end max-sm:p-0"
      onKeyDown={(e) => e.stopPropagation()} onMouseDown={(e) => { e.stopPropagation(); if (e.target === e.currentTarget && !busy) onClose(); }} onClick={(e) => e.stopPropagation()}>
      <div ref={box} role="dialog" aria-modal="true" aria-label={t("Multi-pay")} className="flex max-h-[94dvh] w-[560px] max-w-full flex-col rounded-[10px] bg-white shadow-[0_16px_48px_rgba(16,24,40,.3)] max-sm:w-full max-sm:rounded-b-none max-sm:rounded-t-2xl">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-line-soft px-4 text-[15px] font-semibold max-sm:text-[17px]">
          {t("Multi-pay")}
          <button type="button" onClick={onClose} disabled={busy} aria-label={t("Close")} className="-mr-2 grid h-10 w-10 place-items-center rounded-md text-ink-soft hover:bg-zebra">✕</button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3">
          {!open && (
            <div className="mb-1.5 flex items-baseline justify-between rounded-lg bg-zebra px-3.5 py-2">
              <span className="font-medium text-ink-soft">{paying ? t("To pay") : t("To collect")}</span>
              <span className="text-[26px] font-bold leading-none tabular-nums">{fmt(new Decimal(total).toFixed(2), sym)}</span>
            </div>
          )}
          {rows.map((r) => {
            const m = list.find((x) => x.id === r.paymentMethodId)!;
            const fit = fitOf(m), options = fit.length ? fit : accounts;
            const has = toMoney(r.amount).gt(0);
            return (
              <div key={m.id} className="border-b border-line-soft py-1.5 last:border-b-0">
                <div className="grid grid-cols-[minmax(0,1fr)_160px_92px] items-center gap-2.5 max-sm:grid-cols-[minmax(0,1fr)_116px_76px] max-sm:gap-2">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span aria-hidden className="text-[20px] leading-none">{methodIcon(m)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold">{t(m.name)}</span>
                      {!simple && (options.length > 1 ? (
                        <select value={r.accountId ?? ""} onChange={(e) => set(m.id, { accountId: Number(e.target.value) || null })} aria-label={`${m.name} account`}
                          className="-ml-0.5 h-6 max-w-full truncate rounded border-0 bg-transparent text-[12.5px] text-ink-soft !outline-none focus:ring-2 focus:ring-accent/30">
                          {r.accountId == null && <option value="">Usual account</option>}
                          {options.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                      ) : fit[0] && <span className="block truncate text-[12.5px] text-ink-soft">{fit[0].name}</span>)}
                    </span>
                  </span>
                  <span className={`flex h-11 items-center gap-1 rounded-lg border bg-white px-2.5 ${active === m.id ? "border-accent ring-2 ring-accent/20" : "border-line"}`}>
                    <span className="text-ink-soft">{sym}</span>
                    <input data-amount={m.id} value={r.amount} onChange={(e) => { fresh.current = false; set(m.id, { amount: cleanAmount(e.target.value) }); }} placeholder="0"
                      inputMode={simple ? "none" : "decimal"} autoComplete="off" aria-label={`${m.name} amount`} autoFocus={active === m.id}
                      onFocus={(e) => { setActive(m.id); fresh.current = true; e.target.select(); }}
                      className="w-full min-w-0 bg-transparent text-right text-[19px] font-bold tabular-nums !outline-none placeholder:font-normal placeholder:text-ink-soft/60" />
                  </span>
                  {!open && s.left.gt(0) ? (
                    <button type="button" onClick={() => { set(m.id, { amount: toMoney(r.amount).plus(s.left).toFixed(2).replace(/\.00$/, "") }); focus(m.id); }} aria-label={`${t("+ Balance")}: ${m.name}`}
                      className="h-10 rounded-lg border border-line bg-white px-1 text-[13px] font-semibold text-accent hover:border-accent">{t("+ Balance")}</button>
                  ) : has ? (
                    <button type="button" onClick={() => { set(m.id, { amount: "", referenceNo: "" }); focus(m.id); }} aria-label={`${t("Clear")}: ${m.name}`}
                      className="h-10 rounded-lg border border-line bg-white px-1 text-[13px] font-semibold text-ink-soft hover:border-accent">{t("Clear")}</button>
                  ) : <span />}
                </div>
                {!simple && has && m.kind !== "cash" && (
                  <input value={r.referenceNo} onChange={(e) => set(m.id, { referenceNo: e.target.value })} maxLength={60} autoComplete="off" aria-label={`${m.name} reference`}
                    placeholder={m.kind === "upi" ? "UTR / Txn ID (optional)" : m.kind === "card" ? "Card last 4 / ref (optional)" : m.kind === "cheque" ? "Cheque no." : "Reference (optional)"}
                    className="mt-1.5 h-9 w-full rounded-lg border border-line px-2.5 text-[14px] !outline-none focus:border-accent focus:ring-2 focus:ring-accent/20" />
                )}
              </div>
            );
          })}
          {simple && (
            <div className="grid grid-cols-6 gap-1.5 pb-1 pt-2">
              {PAD.map((k) => (
                // the box keeps the focus, so the amount being typed stays marked
                <button key={k} type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => key(k)} aria-label={k === "⌫" ? t("Delete") : k}
                  className="h-11 rounded-lg border border-line bg-white text-[19px] font-semibold tabular-nums active:bg-brand-soft">{k}</button>
              ))}
            </div>
          )}
        </div>
        <div className="shrink-0 px-4 pb-4 pt-2 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div aria-live="polite" className={`mb-2 flex items-center justify-between gap-3 rounded-lg px-3.5 py-2 font-semibold ${sum.bad ? "bg-stop-soft text-stop" : "bg-brand-soft text-accent-2"}`}>
            <span className="min-w-0 truncate text-[14px]">{sum.text}</span><span className="text-[22px] font-bold leading-tight tabular-nums">{fmt(sum.v.toFixed(2), sym)}</span>
          </div>
          {error && !busy && <p role="alert" className="mb-2 rounded-lg bg-stop-soft px-3 py-2 font-medium text-stop">{error}</p>}
          <button type="button" disabled={blocked} onClick={() => finish(onConfirm)} className="h-[52px] w-full rounded-lg bg-accent text-[17px] font-bold text-white hover:bg-accent-2 disabled:opacity-40">
            {busy ? t("Saving…") : `${verb} ${fmt(s.take.toFixed(2), sym)}`}
          </button>
          {onComplete && <button type="button" disabled={blocked} onClick={() => finish(onComplete)} className="mt-2 h-11 w-full rounded-lg border border-line bg-white text-[14px] font-bold text-accent disabled:opacity-40">{completeLabel}</button>}
        </div>
      </div>
    </div>, document.body);
}

/** Cash typed for less than the amount: say what is left and offer the other ways of paying for it. */
export function PayTheRest({ left, sym, methods, onPick, simple = false }: { left: Decimal; sym: string; methods: MultiPayMethod[]; onPick: (id: number) => void; simple?: boolean }) {
  const t = useT();
  if (!methods.length) return null;
  return (
    <div className="mb-2.5 rounded-lg bg-brand-soft px-3 py-2.5 text-[14px] text-accent-2">
      <b>{t("{amount} left.", { amount: fmt(left.toFixed(2), sym) })}</b> {t("Pay the rest with")}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {methods.map((m) => (
          <button key={m.id} type="button" onClick={() => onPick(m.id)} className={`rounded-lg border border-accent bg-white px-3 font-semibold ${simple ? "h-12 text-[16px]" : "h-9 text-[13.5px]"}`}>
            <span aria-hidden>{methodIcon(m)}</span> {t(m.name)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Why a split can't be saved against the amount as it is now (the bill changed after it was entered); null = fine. */
export function splitProblem(split: SplitLine[] | null, total: Decimal.Value, sym: string, opts: { part?: boolean; t?: (key: string, vars?: Record<string, string | number>) => string } = {}): string | null {
  if (!split?.length) return null;
  const t = opts.t ?? ((k, v) => translate("en", k, v));
  const diff = splitTotal(split).minus(new Decimal(total).toDecimalPlaces(2));
  if (diff.gt(0.005)) return t("The amounts are {amount} more than the total. Tap Edit.", { amount: fmt(diff.toFixed(2), sym) });
  if (!opts.part && diff.lt(-0.005)) return t("{amount} is not covered. Tap Edit.", { amount: fmt(diff.neg().toFixed(2), sym) });
  return null;
}

/**
 * Multi-pay on a form that pays with one method: the button, and once the amounts are entered, the list of them.
 * `total` 0 = no amount typed yet: the amounts entered become it (`onSplit`'s second value).
 */
export function MultiPayField({ split, onSplit, total, sym, methods, accounts, paying, simple, part = false, partLabel = "due", partName, typed, askRest = false }: Common & {
  split: SplitLine[] | null; onSplit: (lines: SplitLine[] | null, sum: string) => void;
  /** Less than the total is fine: the rest stays due, or goes on the named account. */
  part?: boolean; partLabel?: "due" | "credit"; partName?: string;
  /** What the form has so far with one method: the window opens with it when it is less than the total. */
  typed?: { methodId: number; accountId: number | null; amount: string } | null;
  /** `typed` is cash in hand that does not cover the total: offer the other ways for the rest. */
  askRest?: boolean;
}) {
  const t = useT();
  const [start, setStart] = useState<SplitLine[] | null>(null); // open, with these amounts in
  const usable = methods.filter((m) => m.kind !== "credit" && m.code !== "credit");
  if (usable.length < 2 && !split) return null;
  const back = split?.reduce((a, l) => a.plus(Decimal.max(toMoney(l.tendered).minus(toMoney(l.amount)), 0)), new Decimal(0));
  const problem = splitProblem(split, total, sym, { part, t });
  const none = !toMoney(total).gt(0);
  const first: SplitLine[] = typed && toMoney(typed.amount).gt(0) && (none || toMoney(typed.amount).lt(toMoney(total)))
    ? [{ paymentMethodId: typed.methodId, accountId: typed.accountId, amount: toMoney(typed.amount).toFixed(2), tendered: "", referenceNo: "" }] : [];
  const left = toMoney(total).minus(toMoney(first[0]?.amount));
  return (
    <>
      {split ? (
        <div className={`flex flex-col gap-1 rounded-lg border px-3 py-2 text-[14px] ${problem ? "border-stop" : "border-accent bg-brand-soft"}`}>
          <div className="flex items-center justify-between font-semibold text-accent-2">
            <span>{t("Multi-pay")}</span>
            <span className="flex gap-3 text-[13px]">
              <button type="button" onClick={() => setStart(split)} className="text-accent hover:underline">{t("Edit")}</button>
              <button type="button" onClick={() => onSplit(null, "")} className="text-ink-soft hover:underline">{t("Remove")}</button>
            </span>
          </div>
          {split.map((l) => (
            <div key={l.paymentMethodId} className="flex items-center justify-between">
              <span>{t(methods.find((m) => m.id === l.paymentMethodId)?.name ?? "Payment")}</span><span className="font-semibold tabular-nums">{fmt(l.amount, sym)}</span>
            </div>
          ))}
          {back?.gt(0) && <div className="flex items-center justify-between text-accent"><span>{t("Change to give back")}</span><b className="tabular-nums">{fmt(back.toFixed(2), sym)}</b></div>}
          {problem && <p role="alert" className="text-[13px] font-medium text-stop">{problem}</p>}
        </div>
      ) : (<>
        {askRest && first.length > 0 && !none && (
          <PayTheRest simple={simple} left={left} sym={sym} methods={usable.filter((m) => m.id !== typed!.methodId)}
            onPick={(id) => setStart([...first, { paymentMethodId: id, accountId: usable.find((m) => m.id === id)?.defaultAccountId ?? null, amount: left.toFixed(2), tendered: "", referenceNo: "" }])} />
        )}
        <button type="button" onClick={() => setStart(first)}
          className={`w-full rounded-lg border border-dashed border-accent bg-white font-semibold text-accent hover:bg-brand-soft ${simple ? "h-12 rounded-[10px] text-[16px]" : "h-10 text-[14px]"}`}>
          <span aria-hidden>➗</span> {t("Multi-pay")}
        </button>
      </>)}
      {start && (
        <MultiPay total={none ? 0 : total} open={none} sym={sym} methods={usable} accounts={accounts} paying={paying} simple={simple} start={start}
          rest={part ? partLabel : "none"} restName={partName} label={t("Use these amounts:")}
          onClose={() => setStart(null)} onConfirm={(lines) => { setStart(null); onSplit(lines, splitTotal(lines).toFixed(2)); }} />
      )}
    </>
  );
}
