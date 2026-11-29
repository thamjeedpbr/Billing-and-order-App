import Decimal from "decimal.js";
import type { EosRuleKind, EosShare, EosTier, LeavingReason } from "@/lib/db/schema/hrm";

/**
 * docs/32 §9 — end-of-service money (gratuity). Pure (no database) so every rule is unit-tested
 * (tests/eos-calc.test.ts). The figures below are the starting point for each country; the business can change all
 * of them in HR settings › End of service, and should check them with its own adviser.
 *
 *   Saudi  ½ month's wage a year for the first 5 years, a month a year after. Resigning: nothing under 2 years,
 *          ⅓ for 2–5, ⅔ for 5–10, all from 10. Wage = basic + allowances ticked (housing by default). Month ÷ 30.
 *   UAE    21 days' basic a year for the first 5 years, 30 after; nothing under a year; at most 2 years' wage.
 *          A day = basic × 12 ÷ 365.
 *   India  15 days' wage a year (a day = month ÷ 26) for completed years (more than six months counts as one), from
 *          5 years, at most ₹20,00,000.
 *   Service is counted in days ÷ 365 (part years count pro rata, except India).
 */

export type EosRule = {
  rule: EosRuleKind; tiers: EosTier[]; resign: EosShare[]; minYears: number; dayDivisor: number;
  completedYears: boolean; capMonths: number | null; capAmount: number | null;
};

export const EOS_RULE_LABELS: Record<EosRuleKind, string> = {
  SA: "Saudi Arabia", AE: "United Arab Emirates", IN: "India (Payment of Gratuity Act)", custom: "Custom", none: "None — no end-of-service money",
};

export function eosDefaults(kind: EosRuleKind | string): EosRule {
  switch (kind) {
    case "SA": return { rule: "SA", tiers: [{ from: 0, to: 5, days: 15 }, { from: 5, to: null, days: 30 }],
      resign: [{ from: 0, to: 2, share: 0 }, { from: 2, to: 5, share: 1 / 3 }, { from: 5, to: 10, share: 2 / 3 }, { from: 10, to: null, share: 1 }],
      minYears: 0, dayDivisor: 30, completedYears: false, capMonths: null, capAmount: null };
    case "AE": return { rule: "AE", tiers: [{ from: 0, to: 5, days: 21 }, { from: 5, to: null, days: 30 }], resign: [],
      minYears: 1, dayDivisor: 365 / 12, completedYears: false, capMonths: 24, capAmount: null };
    case "IN": return { rule: "IN", tiers: [{ from: 0, to: null, days: 15 }], resign: [], minYears: 5, dayDivisor: 26, completedYears: true, capMonths: null, capAmount: 2_000_000 };
    case "custom": return { rule: "custom", tiers: [{ from: 0, to: null, days: 15 }], resign: [], minYears: 1, dayDivisor: 30, completedYears: false, capMonths: null, capAmount: null };
    default: return { rule: "none", tiers: [], resign: [], minYears: 0, dayDivisor: 30, completedYears: false, capMonths: null, capAmount: null };
  }
}
/** The rule a business starts with, from its country code. */
export const eosKindFor = (countryCode: string): EosRuleKind => (countryCode === "SA" || countryCode === "AE" || countryCode === "IN" ? countryCode : "none");

const ms = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
/** Days from joining to the last day, both counted. */
export const serviceDays = (joined: string, last: string) => Math.max(0, Math.round((ms(last) - ms(joined)) / 86_400_000) + 1);

/** "7 years 3 months 15 days" (calendar), from joining to the day after the last day. */
export function serviceWords(joined: string, last: string) {
  const a = new Date(ms(joined)), b = new Date(ms(last) + 86_400_000);
  let y = b.getUTCFullYear() - a.getUTCFullYear(), m = b.getUTCMonth() - a.getUTCMonth(), d = b.getUTCDate() - a.getUTCDate();
  if (d < 0) { m--; d += new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), 0)).getUTCDate(); }
  if (m < 0) { y--; m += 12; }
  const p = (n: number, w: string) => (n ? `${n} ${w}${n === 1 ? "" : "s"}` : null);
  return [p(y, "year"), p(m, "month"), p(d, "day")].filter(Boolean).join(" ") || "0 days";
}

export type EosResult = {
  years: number; countedYears: number; full: string; share: number; amount: string;
  /** "first 5 y × 15 days + 2.29 y × 30 days = 4.79 months × 3,750" */
  words: string; shareWords: string | null; capped: boolean;
};

const f2 = (n: number) => (Math.round(n * 100) / 100).toString();

export function eosCalc(rule: EosRule, wage: Decimal.Value, joined: string | null, last: string, reason: LeavingReason): EosResult {
  const w = new Decimal(wage || 0);
  const years = joined ? serviceDays(joined, last) / 365 : 0;
  let counted = years;
  if (rule.completedYears) { const whole = Math.floor(years); counted = (years - whole) * 12 > 6 ? whole + 1 : whole; }
  const none = (why: string): EosResult => ({ years, countedYears: counted, full: "0.00", share: 0, amount: "0.00", words: why, shareWords: null, capped: false });
  if (rule.rule === "none" || !rule.tiers.length) return none("No end-of-service money under this business's rule");
  if (!joined) return none("No joining date — set it on their HR profile");
  if (years < rule.minYears) return none(`Under ${rule.minYears} year${rule.minYears === 1 ? "" : "s"} of service — nothing due`);
  const day = w.div(rule.dayDivisor || 30);
  let full = new Decimal(0), daysOf = new Decimal(0);
  const parts: string[] = [];
  for (const t of rule.tiers) {
    const top = t.to == null ? counted : Math.min(counted, t.to);
    const span = Math.max(0, top - t.from);
    if (span <= 0) continue;
    daysOf = daysOf.plus(new Decimal(span).times(t.days));
    parts.push(`${f2(span)} y × ${t.days} days`);
  }
  full = day.times(daysOf);
  let capped = false;
  if (rule.capMonths != null && full.gt(w.times(rule.capMonths))) { full = w.times(rule.capMonths); capped = true; }
  if (rule.capAmount != null && full.gt(rule.capAmount)) { full = new Decimal(rule.capAmount); capped = true; }
  full = full.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  let share = 1, shareWords: string | null = null;
  if (reason === "resigned" && rule.resign.length) {
    const band = rule.resign.find((b) => years >= b.from && (b.to == null || years < b.to));
    share = band ? band.share : 1;
    if (share !== 1) shareWords = `Resigned after ${band!.from}${band!.to == null ? "+" : `–${band!.to}`} years → ${share === 0 ? "nothing" : fraction(share)}`;
  }
  const amount = full.times(share).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const divisor = Math.abs((rule.dayDivisor || 30) - 365 / 12) < 0.001 ? "365 ÷ 12" : f2(rule.dayDivisor || 30);
  const words = `${rule.completedYears ? `${counted} counted years · ` : ""}${parts.join(" + ")} = ${f2(daysOf.toNumber())} days × ${day.toDecimalPlaces(2).toFixed(2)} (month ÷ ${divisor})${capped ? " · capped" : ""}`;
  return { years, countedYears: counted, full: full.toFixed(2), share, amount: amount.toFixed(2), words, shareWords, capped };
}

function fraction(x: number) {
  for (const [v, s] of [[1 / 3, "⅓"], [2 / 3, "⅔"], [0.5, "½"], [0.25, "¼"], [0.75, "¾"]] as const) if (Math.abs(x - v) < 0.001) return s;
  return `${Math.round(x * 100)}%`;
}

/**
 * Leave not taken, on leaving: this year's days are earned by the day (days served this year ÷ days in the year),
 * plus what was carried over, less what was taken. "Earned leave: 21 a year × 349/365 = 20.08 − 9 taken = 11.08".
 */
export function leaveOnLeaving(b: { name: string; entitled: number; carried: number; taken: number }, joined: string | null, day: string) {
  const y = day.slice(0, 4), start = `${y}-01-01`;
  const from = joined && joined > start ? joined : start;
  const yearDays = serviceDays(start, `${y}-12-31`);
  const served = from > day ? 0 : serviceDays(from, day);
  const earned = new Decimal(b.entitled).times(served).div(yearDays);
  const left = Decimal.max(0, earned.plus(b.carried).minus(b.taken)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  const words = `${b.name}: ${f2(b.entitled)} a year × ${served}/${yearDays} = ${earned.toDecimalPlaces(2).toFixed(2)}${b.carried ? ` + ${f2(b.carried)} carried` : ""}${b.taken ? ` − ${f2(b.taken)} taken` : ""}${b.carried || b.taken ? ` = ${left}` : ""}`;
  return { left, words };
}
