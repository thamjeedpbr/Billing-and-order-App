import Decimal from "decimal.js";

/**
 * Multi-pay: one amount paid with several methods (cash 100 + UPI 900). The sums behind the Multi-pay window
 * (components/payments/MultiPay.tsx). The server side — the `split` field of services that take one method — is split.ts.
 */
export type SplitLine = { paymentMethodId: number; accountId: number | null; amount: string; tendered: string; referenceNo: string };

/** What is keyed in so far, per method. `kind` decides who may go over: only cash gives change. */
export type MultiPayRow = { paymentMethodId: number; kind: string; accountId: number | null; amount: string; referenceNo: string };

export const toMoney = (v: string | number | null | undefined): Decimal => {
  const n = new Decimal(Number(v) || 0);
  return n.isFinite() ? n.toDecimalPlaces(2) : new Decimal(0);
};

/** One number, two decimals, digits only — what an amount box keeps of what was typed. */
export const cleanAmount = (v: string) => {
  const [a = "", ...b] = v.replace(/[^0-9.]/g, "").split(".");
  const whole = a.replace(/^0+(?=\d)/, "");
  return b.length ? `${whole}.${b.join("").slice(0, 2)}` : whole;
};

export type MultiPayRule = {
  /** money going out: nobody gives change, so going over is always a mistake */
  paying?: boolean;
  /** more than the total is fine and kept as an advance (a contact's dues) */
  allowAdvance?: boolean;
  /** no fixed total (a wallet top-up, an amount not typed yet): whatever is entered is the amount */
  open?: boolean;
};

/** Where the entered amounts stand against the total. `over` = too much, and not cash that can be handed back. */
export function multiPayState(rows: MultiPayRow[], total: Decimal.Value, rule: MultiPayRule = {}) {
  const paid = rows.reduce((a, r) => a.plus(toMoney(r.amount)), new Decimal(0));
  const zero = new Decimal(0);
  if (rule.open) return { paid, take: paid, left: zero, change: zero, over: zero, advance: zero };
  const extra = paid.minus(total);
  const left = Decimal.max(extra.neg(), 0);
  if (extra.lte(0)) return { paid, take: paid, left, change: zero, over: zero, advance: zero };
  if (rule.allowAdvance) return { paid, take: paid, left, change: zero, over: zero, advance: extra };
  const cash = rows.filter((r) => r.kind === "cash").reduce((a, r) => a.plus(toMoney(r.amount)), zero);
  const change = !rule.paying && cash.gte(extra);
  return { paid, take: new Decimal(total), left, change: change ? extra : zero, over: change ? zero : extra, advance: zero };
}

/** The payments to record: empty rows dropped, change taken off the cash (what was handed over stays in `tendered`). */
export function multiPayLines(rows: MultiPayRow[], total: Decimal.Value, rule: MultiPayRule = {}): SplitLine[] {
  let change = multiPayState(rows, total, rule).change;
  return rows.flatMap((r) => {
    const given = toMoney(r.amount);
    const back = r.kind === "cash" ? Decimal.min(change, given) : new Decimal(0);
    change = change.minus(back);
    const amount = given.minus(back);
    return amount.gt(0) ? [{ paymentMethodId: r.paymentMethodId, accountId: r.accountId, amount: amount.toFixed(2), tendered: back.gt(0) ? given.toFixed(2) : "", referenceNo: r.referenceNo.trim() }] : [];
  });
}

export const splitTotal = (lines: Array<{ amount: string | number }>) => lines.reduce((a, l) => a.plus(toMoney(l.amount)), new Decimal(0));

/** The lines as a service's `payments` list takes them. */
export const asPayments = (lines: SplitLine[]) =>
  lines.map((l) => ({ paymentMethodId: l.paymentMethodId, accountId: l.accountId, amount: Number(l.amount), referenceNo: l.referenceNo || null, tendered: null }));
