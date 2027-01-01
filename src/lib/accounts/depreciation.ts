import Decimal from "decimal.js";

/**
 * Depreciation month by month (modules/accounting.md §Fixed assets). Client-safe: the form's preview and the posting
 * (services/fixed-assets.ts) work the figures out here, so they always agree.
 *
 * Each month is worked out from the value left, not from the cost. So a changed life or rate applies from the next
 * month on, rounding never adds up, and the last month takes exactly what is left.
 *   straight: (value left − end value) × this month ÷ months left
 *   reducing: value at the start of the financial year × rate ÷ 12, never below the end value
 */
export type DepreciationMethod = "none" | "straight" | "reducing";
export type DepreciationPlan = {
  cost: Decimal.Value; method: DepreciationMethod | null; inUseFrom: string; lifeYears: Decimal.Value | null; yearlyRate: Decimal.Value | null;
  scrapValue: Decimal.Value; openingDepreciation: Decimal.Value; openingUpto: string | null;
};
/** `month` = "YYYY-MM". */
export type MonthCharge = { month: string; amount: string };

const pad = (n: number) => String(n).padStart(2, "0");
const parts = (d: string) => d.split("-").map(Number) as [number, number, number];
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const monthOf = (d: string) => d.slice(0, 7);
export const monthEnd = (month: string) => { const [y, m] = parts(`${month}-01`); return `${month}-${pad(daysIn(y, m))}`; };
export const nextMonth = (month: string, by = 1) => { const [y, m] = parts(`${month}-01`); const n = y * 12 + m - 1 + by; return `${Math.floor(n / 12)}-${pad((n % 12) + 1)}`; };
export const nextDay = (d: string) => { const [y, m, day] = parts(d); return new Date(Date.UTC(y, m - 1, day + 1)).toISOString().slice(0, 10); };
/** A day as months since year 0: the 11th of a 30-day month is a third of the way into it. */
const position = (d: string) => { const [y, m, day] = parts(d); return new Decimal(y * 12 + m - 1).plus(new Decimal(day - 1).div(daysIn(y, m))); };
/** The first day the app charges for: the day it was first used, or the day after what was charged before. */
export const chargedFrom = (p: Pick<DepreciationPlan, "inUseFrom" | "openingUpto">) => { const after = p.openingUpto ? nextDay(p.openingUpto) : p.inUseFrom; return after > p.inUseFrom ? after : p.inUseFrom; };

/** What is still to be charged: value left above the end value. */
export function leftToCharge(p: DepreciationPlan, posted: MonthCharge[]) {
  return posted.reduce((a, e) => a.minus(e.amount), new Decimal(p.cost).minus(p.openingDepreciation)).minus(p.scrapValue);
}

/**
 * The months still to charge up to and including `upTo`, given the ones already posted. A month that ends in the locked
 * period is left out and named in `skipped`, as is one missing before the last posted month: it is never charged later on
 * its own (straight-line spreads it over the months left).
 */
export function monthsDue(p: DepreciationPlan, posted: MonthCharge[], opts: { upTo: string; fyStartMonth: number; lockedUntil?: string | null }): { due: MonthCharge[]; skipped: string[] } {
  const due: MonthCharge[] = [], skipped: string[] = [];
  if (p.method !== "straight" && p.method !== "reducing") return { due, skipped };
  const start = chargedFrom(p);
  const last = posted.reduce<string | null>((a, e) => (a && a > e.month ? a : e.month), null);
  const has = new Set(posted.map((e) => e.month));
  const all = [...posted];
  let left = leftToCharge(p, posted);
  for (let month = monthOf(start); month <= opts.upTo; month = nextMonth(month)) {
    if (last && month <= last) { if (!has.has(month)) skipped.push(month); continue; }
    if (left.lte(0)) break;
    if (opts.lockedUntil && monthEnd(month) <= opts.lockedUntil) { skipped.push(month); continue; }
    const from = month === monthOf(start) ? start : `${month}-01`;
    const part = position(`${nextMonth(month)}-01`).minus(position(from));
    let amount: Decimal;
    if (p.method === "straight") {
      const monthsLeft = new Decimal(p.lifeYears ?? 0).mul(12).minus(position(from).minus(position(p.inUseFrom)));
      amount = monthsLeft.minus(part).lte("0.000001") ? left : left.mul(part).div(monthsLeft);
    } else {
      const [y, m] = parts(`${month}-01`);
      const fy = `${m >= opts.fyStartMonth ? y : y - 1}-${pad(opts.fyStartMonth)}`;
      const base = all.filter((e) => e.month < fy).reduce((a, e) => a.minus(e.amount), new Decimal(p.cost).minus(p.openingDepreciation));
      amount = base.mul(p.yearlyRate ?? 0).div(1200).mul(part);
    }
    amount = Decimal.min(amount, left).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (amount.lte(0)) { if (p.method === "reducing") break; continue; }
    const e = { month, amount: amount.toFixed(2) };
    due.push(e); all.push(e); left = left.minus(amount);
  }
  return { due, skipped };
}

/** The last day an asset charged in equal months is charged for. */
export function lastDay(p: Pick<DepreciationPlan, "inUseFrom" | "lifeYears">) {
  const months = Math.round(Number(p.lifeYears ?? 0) * 12);
  const [y, m, d] = parts(p.inUseFrom);
  const end = nextMonth(`${y}-${pad(m)}`, months); const [ey, em] = parts(`${end}-01`);
  const same = new Date(Date.UTC(ey, em - 1, Math.min(d, daysIn(ey, em)) - 1));
  return same.toISOString().slice(0, 10);
}
