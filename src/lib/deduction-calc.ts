import Decimal from "decimal.js";
import type { DeductionCondition, DeductionMethod, DeductionRounding, DeductionSlab, PayPart } from "@/lib/db/schema/hrm";

/**
 * docs/32 §7.6 — deduction rules (PF, ESI, professional tax, GOSI …): what each takes from a person's salary and what
 * the business pays on top, for one pay period. Pure (no database), so every rule is unit-tested
 * (tests/deduction-calc.test.ts); payroll-calc.ts calls it once gross is known.
 *
 *   base       the pay parts the rule is worked out on (basic, an allowance type, all allowances, overtime, extras),
 *              kept between "at least" and "at most" (a month's figure, shared out for a shorter period)
 *   percent    taken from salary = base × employee %, business pays = base × employer %
 *   fixed      a month's amount each, shared out for a shorter period
 *   slab       the slab the base falls in gives the amount taken from salary (professional tax)
 *   applies    only if every condition holds (nationality, gross up to / from, location, employment type, months),
 *              the period overlaps the rule's dates and it isn't turned off for the person
 *
 * CTC: when the salary typed for people is their cost to the business, the business share comes out of it first —
 * gross = salary − business share; conditions on gross are checked once more on that.
 */

export type RuleIn = {
  id: number; name: string; shortName?: string | null;
  baseParts: string[]; method: DeductionMethod;
  employeePct: string; employerPct: string; employeeFixed: string; employerFixed: string;
  slabs: DeductionSlab[]; baseMin: string | null; baseMax: string | null; rounding: DeductionRounding;
  conditions: DeductionCondition[]; startsOn: string | null; endsOn: string | null;
};
export type PersonIn = { nationality: string | null; locationId: number | null; employmentType: string | null };
export type DeductionLine = { ruleId: number; name: string; shortName: string | null; base: string; employee: string; employer: string };
export type DeductionSkip = { ruleId: number; name: string; why: string };
export type DeductionResult = { lines: DeductionLine[]; skipped: DeductionSkip[]; statutory: string; employer: string; ctcCut: string };

const D = (v: Decimal.Value | null | undefined) => new Decimal(v == null || v === "" ? 0 : v);
const ms = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const dim = (iso: string) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7), 0)).getUTCDate();
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const n2 = (d: Decimal.Value) => new Decimal(d).toDecimalPlaces(2).toNumber().toLocaleString("en-US", { maximumFractionDigits: 2 });

/** How many months a period is: a whole calendar month (or months) exactly, otherwise days ÷ (365.25 / 12). */
export function periodMonths(from: string, to: string): Decimal {
  const days = Math.round((ms(to) - ms(from)) / 86_400_000) + 1;
  if (from.endsWith("-01") && +to.slice(8, 10) === dim(to)) {
    const m = (+to.slice(0, 4) - +from.slice(0, 4)) * 12 + (+to.slice(5, 7) - +from.slice(5, 7)) + 1;
    if (m >= 1) return new Decimal(m);
  }
  return new Decimal(days).div(new Decimal(365.25).div(12));
}

/** The sum of the pay parts a rule is worked out on. Basic is after unpaid leave. */
export function baseOf(parts: PayPart[], baseParts: string[]): Decimal {
  let b = new Decimal(0);
  const want = new Set(baseParts);
  for (const p of parts) {
    const hit =
      ((p.type === "basic" || p.type === "unpaid_leave") && want.has("basic")) ||
      (p.type === "allowance" && (want.has("all_allowances") || (p.ref != null && want.has(p.ref)))) ||
      (p.type === "overtime" && want.has("overtime")) ||
      (p.type === "earning" && want.has("extras"));
    if (hit) b = b.plus(p.amount);
  }
  return Decimal.max(b, 0);
}

const round = (d: Decimal, r: DeductionRounding) =>
  r === "nearest" ? d.toDecimalPlaces(0, Decimal.ROUND_HALF_UP) : r === "up" ? d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toDecimalPlaces(0, Decimal.ROUND_CEIL) : d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

const list = (v: Array<string | number>) => v.map(String).join(", ");

/** Why a rule doesn't apply to this person for this period (null = it applies). `monthlyGross` is gross for one month. */
export function whyNot(rule: RuleIn, o: { person: PersonIn; monthlyGross: Decimal; periodFrom: string; periodTo: string; optedOut: boolean }): string | null {
  if (rule.startsOn && rule.startsOn > o.periodTo) return `starts ${rule.startsOn}`;
  if (rule.endsOn && rule.endsOn < o.periodFrom) return `ended ${rule.endsOn}`;
  if (o.optedOut) return "turned off for them";
  for (const c of rule.conditions ?? []) {
    switch (c.field) {
      case "nationality": {
        const nat = o.person.nationality?.toUpperCase() ?? null;
        const set = c.value.map((v) => String(v).toUpperCase());
        if (!nat) return c.op === "is" ? `only for nationality ${list(set)} — no nationality on their HR profile` : "no nationality on their HR profile";
        if (c.op === "is" && !set.includes(nat)) return `only for nationality ${list(set)} (they are ${nat})`;
        if (c.op === "is_not" && set.includes(nat)) return `not for nationality ${nat}`;
        break;
      }
      case "location": {
        const hit = o.person.locationId != null && c.value.map(Number).includes(o.person.locationId);
        if (c.op === "is" && !hit) return "not at a location it applies to";
        if (c.op === "is_not" && hit) return "not for their location";
        break;
      }
      case "employment_type": {
        const t = o.person.employmentType ?? "permanent";
        const hit = c.value.map(String).includes(t);
        if (c.op === "is" && !hit) return `only for ${list(c.value).replace(/_/g, " ")} staff`;
        if (c.op === "is_not" && hit) return `not for ${t.replace(/_/g, " ")} staff`;
        break;
      }
      case "gross": {
        if (c.op === "lte" && o.monthlyGross.gt(c.value)) return `gross ${n2(o.monthlyGross)} is over ${n2(c.value)}`;
        if (c.op === "gte" && o.monthlyGross.lt(c.value)) return `gross ${n2(o.monthlyGross)} is under ${n2(c.value)}`;
        break;
      }
      case "months": {
        const m = +o.periodTo.slice(5, 7);
        if (!c.value.includes(m)) return `only in ${c.value.map((x) => MONTHS[x - 1]).join(", ")}`;
        break;
      }
    }
  }
  return null;
}

/** One rule's base, taken from salary and paid on top, for a period `months` long. */
export function workRule(rule: RuleIn, parts: PayPart[], months: Decimal) {
  let base = baseOf(parts, rule.baseParts);
  if (base.gt(0) && rule.baseMin != null && rule.baseMin !== "") base = Decimal.max(base, D(rule.baseMin).times(months));
  if (rule.baseMax != null && rule.baseMax !== "") base = Decimal.min(base, D(rule.baseMax).times(months));
  let employee = new Decimal(0), employer = new Decimal(0);
  if (rule.method === "percent") {
    employee = base.times(D(rule.employeePct)).div(100);
    employer = base.times(D(rule.employerPct)).div(100);
  } else if (rule.method === "fixed") {
    employee = D(rule.employeeFixed).times(months);
    employer = D(rule.employerFixed).times(months);
  } else {
    const monthly = months.gt(0) ? base.div(months) : base;
    const s = (rule.slabs ?? []).find((x) => monthly.gte(x.from) && (x.to == null || monthly.lte(x.to)));
    employee = D(s?.amount).times(months);
    employer = D(rule.employerFixed).times(months);
  }
  return { base: base.toDecimalPlaces(2), employee: round(employee, rule.rounding), employer: round(employer, rule.rounding) };
}

export function applyRules(o: {
  parts: PayPart[]; gross: Decimal.Value; rules: RuleIn[]; person: PersonIn; optOuts?: Iterable<number>;
  periodFrom: string; periodTo: string; salaryIs?: "gross" | "ctc";
}): DeductionResult {
  const months = periodMonths(o.periodFrom, o.periodTo);
  const off = new Set(o.optOuts ?? []);
  const pass = (gross: Decimal) => {
    const monthlyGross = months.gt(0) ? gross.div(months) : gross;
    const lines: DeductionLine[] = [], skipped: DeductionSkip[] = [];
    for (const r of o.rules) {
      const why = whyNot(r, { person: o.person, monthlyGross, periodFrom: o.periodFrom, periodTo: o.periodTo, optedOut: off.has(r.id) });
      if (why) { skipped.push({ ruleId: r.id, name: r.name, why }); continue; }
      const w = workRule(r, o.parts, months);
      if (w.employee.isZero() && w.employer.isZero()) { skipped.push({ ruleId: r.id, name: r.name, why: w.base.isZero() ? "nothing to work it out on" : "nothing due at this pay" }); continue; }
      lines.push({ ruleId: r.id, name: r.name, shortName: r.shortName ?? null, base: w.base.toFixed(2), employee: w.employee.toFixed(2), employer: w.employer.toFixed(2) });
    }
    return { lines, skipped };
  };
  const g = D(o.gross);
  let res = pass(g), ctcCut = new Decimal(0);
  if (o.salaryIs === "ctc") {
    ctcCut = res.lines.reduce((a, l) => a.plus(l.employer), new Decimal(0));
    if (ctcCut.gt(0)) {
      res = pass(g.minus(ctcCut));
      ctcCut = res.lines.reduce((a, l) => a.plus(l.employer), new Decimal(0));
    }
  }
  const sum = (k: "employee" | "employer") => res.lines.reduce((a, l) => a.plus(l[k]), new Decimal(0)).toFixed(2);
  return { ...res, statutory: sum("employee"), employer: sum("employer"), ctcCut: ctcCut.toFixed(2) };
}
