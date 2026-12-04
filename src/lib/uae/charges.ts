/**
 * docs/37 §12.6 — what a company on Quikpair's provider may send and owes us for e-invoices. Pure: the counts come in,
 * the answer goes out (services/uae-einv-charges.ts reads them). An own provider is never charged by us.
 *
 * - billing "included": `billsIncluded` per month or year (+ bills added in packs); each bill past that is an extra at
 *   `pricePerBill`. "per_bill": nothing included — every bill not covered by a pack is an extra. "none": no limit, no charge.
 * - overLimit "charge": bills keep going and extras are charged. "hold": a bill past the limit waits until bills are added.
 * - Bills the provider refused are not counted; only bills it took (sent / delivered).
 */
import Decimal from "decimal.js";

export type BillsPer = "month" | "year";
export type EinvBilling = "included" | "per_bill" | "none";
export type OverLimit = "charge" | "hold";

export type ChargeTerms = {
  billing: EinvBilling | string;
  billsIncluded: number | null;
  billsPer: BillsPer | string;
  pricePerBill: string | null;
  overLimit: OverLimit | string;
  warnPct: number;
};
export type ChargeCounts = { sent: number; added: number; paidForExtras: string };

export type ChargeState = "free" | "ok" | "warn" | "full" | "over";
export type ChargeSummary = {
  period: string;
  included: number;
  added: number;
  /** bills that may go before extras start; null = no limit */
  allowed: number | null;
  sent: number;
  extra: number;
  price: string;
  extraCharge: string;
  paidForExtras: string;
  due: string;
  usedPct: number | null;
  state: ChargeState;
  /** a new bill may go now (false only on "hold" with everything used) */
  canSend: boolean;
  hold: boolean;
};

/** "2026-12" for a month, "2026" for a year — in the business's time zone. */
export function periodOf(at: Date, timeZone: string, per: BillsPer | string): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(at);
  const y = p.find((x) => x.type === "year")!.value, m = p.find((x) => x.type === "month")!.value;
  return per === "year" ? y : `${y}-${m}`;
}

/** The months ("2026-01"…) a period covers — usage is kept per month. */
export function monthsOf(period: string): string[] {
  if (/^\d{4}-\d{2}$/.test(period)) return [period];
  return Array.from({ length: 12 }, (_, i) => `${period}-${String(i + 1).padStart(2, "0")}`);
}

/** When the period starts again, for "resets 1 Jan". */
export function nextPeriodStart(period: string): string {
  if (/^\d{4}$/.test(period)) return `${Number(period) + 1}-01-01`;
  const [y, m] = period.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

const money = (d: Decimal.Value) => new Decimal(d).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

export function chargeSummary(period: string, t: ChargeTerms, c: ChargeCounts): ChargeSummary {
  const exact = new Decimal(t.pricePerBill || 0); // rounded only in the total, never per bill
  const price = money(exact);
  const paid = money(c.paidForExtras || 0);
  const hold = t.overLimit === "hold";
  if (t.billing === "none") {
    return { period, included: 0, added: c.added, allowed: null, sent: c.sent, extra: 0, price: "0.00", extraCharge: "0.00", paidForExtras: paid, due: "0.00",
      usedPct: null, state: "free", canSend: true, hold: false };
  }
  const included = t.billing === "per_bill" ? 0 : Math.max(0, t.billsIncluded ?? 0);
  const allowed = included + Math.max(0, c.added);
  const extra = Math.max(0, c.sent - allowed);
  const extraCharge = money(exact.times(extra));
  const due = Decimal.max(0, new Decimal(extraCharge).minus(paid));
  const usedPct = allowed > 0 ? Math.round((c.sent / allowed) * 100) : null;
  // nothing included and no pack: every bill is an extra — normal on "per bill", stopped on "hold"
  const state: ChargeState = allowed === 0 ? (hold ? "full" : "ok")
    : c.sent > allowed ? "over" : c.sent === allowed ? "full" : usedPct !== null && usedPct >= t.warnPct ? "warn" : "ok";
  return { period, included, added: c.added, allowed, sent: c.sent, extra, price, extraCharge, paidForExtras: paid, due: money(due),
    usedPct, state, canSend: !hold || c.sent < allowed, hold };
}
