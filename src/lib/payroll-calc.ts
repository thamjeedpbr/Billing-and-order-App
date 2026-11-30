import Decimal from "decimal.js";
import type { PayBasis, PayCycle, DayRule, PayPart } from "@/lib/db/schema/hrm";
import { applyRules, type DeductionLine, type DeductionSkip, type PersonIn, type RuleIn } from "@/lib/deduction-calc";

/**
 * docs/32 §7.2 — what one person is owed for one pay period. Pure (no database), so every rule is unit-tested
 * (tests/payroll.test.ts) and the server, not the browser, works out every number.
 *
 *   monthly  rate × the share of each calendar month they were employed (a full month = exactly the rate)
 *   yearly   rate ÷ 12, then as monthly
 *   weekly   rate × days employed ÷ 7
 *   daily    rate × days worked (default: days employed in the period; the run row can change it)
 *   hourly   rate × hours worked (default: days employed × hours a day)
 *
 * + allowances (a month's amount, shared out the same way; or a percent of basic) + overtime + extra earnings
 * − unpaid leave (day rate × days) − fixed deductions − deduction rules (lib/deduction-calc.ts: PF, ESI, GOSI …)
 * − advance set off (up to what they owe, and the cap on them).
 * A pay change inside the period splits it: each day is paid at the row in force that day.
 */

export type PayRow = {
  effectiveFrom: string; basis: PayBasis; rate: string; payCycle: PayCycle; hoursPerDay: string; dayRule: DayRule;
  overtimeRate: string | null; advanceRecovery: string | null;
};
export type AllowanceIn = { name: string; calc: "fixed" | "percent_of_basic"; amount: string; startsOn: string | null; endsOn: string | null; typeId?: number };
export type ItemIn = { kind: "earning" | "deduction"; name: string; amount: string; startsOn: string | null; endsOn: string | null };
export type CalcInput = {
  periodFrom: string; periodTo: string; joinedOn: string | null; leftOn: string | null;
  pay: PayRow[];
  /** daily / hourly: days or hours worked; null = the default */
  units?: string | number | null;
  unpaidDays?: string | number | null;
  overtimeHours?: string | number | null;
  allowances?: AllowanceIn[];
  items?: ItemIn[];
  /** what they still owe from advances (staff ledger) */
  advanceOpen?: string | number | null;
  /** the run row's own figure for the advance to set off; null = up to their cap */
  advance?: string | number | null;
  /** deduction rules in force, and who the person is (for "applies only if") */
  rules?: RuleIn[];
  person?: PersonIn;
  /** rule ids turned off for this person */
  optOuts?: number[];
  /** the salary typed is their gross (default) or their cost to the business */
  salaryIs?: "gross" | "ctc";
};
export type CalcResult = {
  basis: PayBasis; rate: string; units: string; employedDays: number; paidDays: number;
  gross: string; deductions: string; advance: string; net: string; parts: PayPart[];
  /** the part of `deductions` deduction rules took; what the business pays on top; each rule; rules that didn't apply and why */
  statutory: string; employer: string; deductionLines: DeductionLine[]; skipped: DeductionSkip[];
};

export const OVERTIME_MULTIPLIER = 1.5;
const D = (v: Decimal.Value | null | undefined) => new Decimal(v == null || v === "" ? 0 : v);
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

// ───────── dates (ISO yyyy-mm-dd, worked in UTC so no time zone can shift a day) ─────────
const ms = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const isoOf = (t: number) => new Date(t).toISOString().slice(0, 10);
export const daysInMonth = (iso: string) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7), 0)).getUTCDate();
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = ms(from); t <= ms(to); t += 86_400_000) out.push(isoOf(t));
  return out;
}
export const dayCount = (from: string, to: string) => Math.max(0, Math.round((ms(to) - ms(from)) / 86_400_000) + 1);
const maxIso = (a: string, b: string | null) => (b && b > a ? b : a);
const minIso = (a: string, b: string | null) => (b && b < a ? b : a);

/** The calendar month / week / fortnight / year a run covers, from any day in it. */
export function periodFor(cycle: PayCycle, anyDay: string): { from: string; to: string } {
  if (cycle === "monthly") { const from = `${anyDay.slice(0, 7)}-01`; return { from, to: `${anyDay.slice(0, 7)}-${String(daysInMonth(anyDay)).padStart(2, "0")}` }; }
  if (cycle === "yearly") return { from: `${anyDay.slice(0, 4)}-01-01`, to: `${anyDay.slice(0, 4)}-12-31` };
  // weeks start on Monday
  const t = ms(anyDay), dow = (new Date(t).getUTCDay() + 6) % 7, from = isoOf(t - dow * 86_400_000);
  return { from, to: isoOf(ms(from) + ((cycle === "weekly" ? 7 : 14) - 1) * 86_400_000) };
}

/** The row in force on a day: the latest effective_from on or before it. */
function rowOn(rows: PayRow[], day: string) {
  let best: PayRow | null = null;
  for (const r of rows) if (r.effectiveFrom <= day && (!best || r.effectiveFrom > best.effectiveFrom)) best = r;
  return best;
}

/** How much of a month a set of days is: each day counts 1 / (days in its month), or 1/30; a whole month is exactly 1. */
function monthShare(days: string[], rule: DayRule) {
  const byMonth = new Map<string, number>();
  for (const d of days) byMonth.set(d.slice(0, 7), (byMonth.get(d.slice(0, 7)) ?? 0) + 1);
  let share = new Decimal(0);
  for (const [m, n] of byMonth) {
    const dim = daysInMonth(`${m}-01`);
    share = share.plus(n >= dim ? 1 : rule === "fixed_30" ? Decimal.min(new Decimal(n).div(30), 1) : new Decimal(n).div(dim));
  }
  return share;
}

/** A day's pay at this row (unpaid leave, overtime). Monthly: the month's rate ÷ its days (or 30). */
export function dayRate(row: PayRow, onDay: string) {
  const rate = D(row.rate), dim = row.dayRule === "fixed_30" ? 30 : daysInMonth(onDay);
  switch (row.basis) {
    case "hourly": return rate.times(D(row.hoursPerDay));
    case "daily": return rate;
    case "weekly": return rate.div(7);
    case "monthly": return rate.div(dim);
    case "yearly": return rate.div(12).div(dim);
  }
}
export function hourRate(row: PayRow, onDay: string) {
  if (row.basis === "hourly") return D(row.rate);
  const h = D(row.hoursPerDay);
  return h.gt(0) ? dayRate(row, onDay).div(h) : new Decimal(0);
}

const fmtShort = (iso: string) => `${+iso.slice(8, 10)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+iso.slice(5, 7) - 1]}`;

export function calcPay(input: CalcInput): CalcResult | null {
  const from = maxIso(input.periodFrom, input.joinedOn), to = minIso(input.periodTo, input.leftOn);
  if (to < from) return null;
  const employed = eachDay(from, to);
  // paid days: each at the row in force that day; days before their first pay row aren't paid
  const segs: Array<{ row: PayRow; days: string[] }> = [];
  for (const d of employed) {
    const row = rowOn(input.pay, d);
    if (!row) continue;
    const last = segs.at(-1);
    if (last && last.row === row) last.days.push(d); else segs.push({ row, days: [d] });
  }
  if (!segs.length) return null;
  const latest = segs.at(-1)!.row, paidDays = segs.reduce((n, sg) => n + sg.days.length, 0);
  const perUnit = latest.basis === "daily" || latest.basis === "hourly";
  const defaultUnits = segs.filter((sg) => sg.row.basis === latest.basis).reduce((n, sg) => n.plus(latest.basis === "hourly" ? D(sg.row.hoursPerDay).times(sg.days.length) : sg.days.length), new Decimal(0));
  const unitsOverride = perUnit && input.units != null && input.units !== "" ? D(input.units) : null;
  if (unitsOverride && unitsOverride.lt(0)) throw new RangeError("Days or hours can't be below 0");

  const parts: PayPart[] = [];
  const add = (p: Omit<PayPart, "amount"> & { amount: Decimal }) => { const a = r2(p.amount); if (!a.isZero()) parts.push({ ...p, amount: a.toFixed(2) }); return a; };
  const span = (days: string[]) => (days.length === 1 ? fmtShort(days[0]!) : `${fmtShort(days[0]!)} – ${fmtShort(days.at(-1)!)}`);

  // basic
  let basic = new Decimal(0);
  for (const [i, sg] of segs.entries()) {
    const rate = D(sg.row.rate), note = segs.length > 1 ? span(sg.days) : undefined;
    let amt: Decimal, words: string;
    switch (sg.row.basis) {
      case "monthly": case "yearly": {
        const sh = monthShare(sg.days, sg.row.dayRule), mrate = sg.row.basis === "yearly" ? rate.div(12) : rate;
        amt = mrate.times(sh); words = sh.eq(1) ? "Basic pay" : `Basic pay · ${sg.days.length} days`; break;
      }
      case "weekly": amt = rate.times(sg.days.length).div(7); words = `Basic pay · ${sg.days.length} days`; break;
      default: {
        // daily / hourly: a typed figure replaces the default for the latest rate; earlier rates keep their own days
        const isLast = i === segs.length - 1;
        const n = sg.row.basis === "hourly" ? D(sg.row.hoursPerDay).times(sg.days.length) : new Decimal(sg.days.length);
        const u = isLast && unitsOverride ? unitsOverride.minus(defaultUnits.minus(n)).clampedTo(0, Infinity) : n;
        amt = rate.times(u); words = `${u.toDecimalPlaces(2).toString()} ${sg.row.basis === "hourly" ? "hours" : "days"} × ${r2(rate).toFixed(2)}`;
      }
    }
    basic = basic.plus(add({ type: "basic", name: words, amount: amt, note }));
  }

  // unpaid leave: only for pay that isn't already by the day / hour
  const unpaid = D(input.unpaidDays);
  if (unpaid.lt(0)) throw new RangeError("Unpaid days can't be below 0");
  let leave = new Decimal(0);
  if (unpaid.gt(0) && !perUnit) leave = add({ type: "unpaid_leave", name: `Unpaid leave · ${unpaid.toString()} days`, amount: dayRate(latest, to).times(unpaid).neg() });

  // allowances (a month's amount shared out like basic, or a percent of basic)
  let allow = new Decimal(0);
  for (const a of input.allowances ?? []) {
    const days = employed.filter((d) => (!a.startsOn || d >= a.startsOn) && (!a.endsOn || d <= a.endsOn) && rowOn(input.pay, d));
    if (!days.length) continue;
    const amt = a.calc === "percent_of_basic" ? basic.times(D(a.amount)).div(100) : D(a.amount).times(monthShare(days, latest.dayRule));
    allow = allow.plus(add({ type: "allowance", name: a.calc === "percent_of_basic" ? `${a.name} · ${D(a.amount).toString()}%` : a.name, amount: amt, ...(a.typeId != null ? { ref: `allowance:${a.typeId}` } : {}) }));
  }

  // overtime
  const ot = D(input.overtimeHours);
  if (ot.lt(0)) throw new RangeError("Overtime can't be below 0");
  let overtime = new Decimal(0);
  if (ot.gt(0)) {
    const per = latest.overtimeRate != null ? D(latest.overtimeRate) : hourRate(latest, to).times(OVERTIME_MULTIPLIER);
    overtime = add({ type: "overtime", name: `Overtime · ${ot.toString()} h × ${r2(per).toFixed(2)}`, amount: per.times(ot) });
  }

  // fixed extras / deductions that are on during the period (amount per run)
  let extra = new Decimal(0), ded = new Decimal(0);
  for (const it of input.items ?? []) {
    if ((it.startsOn && it.startsOn > to) || (it.endsOn && it.endsOn < from)) continue;
    if (it.kind === "earning") extra = extra.plus(add({ type: "earning", name: it.name, amount: D(it.amount) }));
    else ded = ded.plus(add({ type: "deduction", name: it.name, amount: D(it.amount).neg() }).neg());
  }

  let gross = basic.plus(leave).plus(allow).plus(overtime).plus(extra);
  if (gross.lt(0)) throw new RangeError("Unpaid leave is more than the pay for the period");

  // deduction rules: worked out on this period's parts; in CTC the business share comes out of the salary first
  let statutory = new Decimal(0), employer = new Decimal(0), deductionLines: DeductionLine[] = [], skipped: DeductionSkip[] = [];
  if (input.rules?.length) {
    const dr = applyRules({ parts: [...parts], gross, rules: input.rules, person: input.person ?? { nationality: null, locationId: null, employmentType: null }, optOuts: input.optOuts, periodFrom: input.periodFrom, periodTo: input.periodTo, salaryIs: input.salaryIs });
    deductionLines = dr.lines; skipped = dr.skipped;
    if (input.salaryIs === "ctc") {
      for (const l of dr.lines) if (new Decimal(l.employer).gt(0)) gross = gross.minus(add({ type: "ctc", name: `${l.name} — business share (in cost to company)`, amount: new Decimal(l.employer).neg(), ref: `rule:${l.ruleId}` }).neg());
      if (gross.lt(0)) throw new RangeError("The business share of deductions is more than the pay for the period");
    }
    for (const l of dr.lines) {
      if (new Decimal(l.employee).gt(0)) statutory = statutory.plus(add({ type: "statutory", name: l.name, amount: new Decimal(l.employee).neg(), note: `on ${new Decimal(l.base).toFixed(2)}`, ref: `rule:${l.ruleId}` }).neg());
      if (new Decimal(l.employer).gt(0)) employer = employer.plus(add({ type: "employer", name: l.name, amount: new Decimal(l.employer), note: `on ${new Decimal(l.base).toFixed(2)}`, ref: `rule:${l.ruleId}` }));
    }
    ded = ded.plus(statutory);
  }
  const payable = Decimal.max(gross.minus(ded), 0);
  // advance: what they owe, at most their cap per run, never more than this period's pay
  const open = Decimal.max(D(input.advanceOpen), 0);
  const cap = latest.advanceRecovery != null ? D(latest.advanceRecovery) : open;
  const wanted = input.advance != null && input.advance !== "" ? D(input.advance) : Decimal.min(open, cap);
  if (wanted.lt(0)) throw new RangeError("Advance can't be below 0");
  const adv = r2(Decimal.min(wanted, open, payable));
  if (adv.gt(0)) parts.push({ type: "advance", name: "Advance set off", amount: adv.neg().toFixed(2) });

  return {
    basis: latest.basis, rate: r2(D(latest.rate)).toFixed(2),
    units: (perUnit ? (unitsOverride ?? defaultUnits) : new Decimal(paidDays)).toDecimalPlaces(2).toString(),
    employedDays: employed.length, paidDays,
    gross: r2(gross).toFixed(2), deductions: r2(ded).toFixed(2), advance: adv.toFixed(2), net: r2(payable.minus(adv)).toFixed(2), parts,
    statutory: r2(statutory).toFixed(2), employer: r2(employer).toFixed(2), deductionLines, skipped,
  };
}
