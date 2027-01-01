import Decimal from "decimal.js";
import type { ReportFilters } from "@/lib/reports/types";

/**
 * Branch targets (docs/modules/branches.md §Targets): what a branch should reach in a month, kept on the branch
 * (`locations.targets`) so it travels to the shop PCs with it. Pure: the form, the grid and the reports share it.
 */
export const TARGET_METRICS = ["sales", "repairs", "repair_income", "rental_income", "profit"] as const;
export type TargetMetric = (typeof TARGET_METRICS)[number];
/** `count` = a number of jobs, else money. `module` = the optional module that must be on. */
export const TARGET_INFO: Record<TargetMetric, { label: string; count?: boolean; module?: string }> = {
  sales: { label: "Sales" },
  repairs: { label: "Repairs completed", count: true, module: "repair" },
  repair_income: { label: "Repair income", module: "repair" },
  rental_income: { label: "Rental income", module: "rental" },
  profit: { label: "Net profit" },
};
export const targetMetricsOn = (enabled: Record<string, boolean> | null | undefined): TargetMetric[] =>
  TARGET_METRICS.filter((m) => { const g = TARGET_INFO[m].module; return !g || !!enabled?.[g]; });

type Values = Partial<Record<TargetMetric, string | null>>;
/**
 * `from`: the monthly target from that month ("2026-12") on, until the next entry; before the first entry the first one
 * counts, so past reports have a target too. `only`: that one month's own target (null = none that month).
 */
export type BranchTargets = { from?: Record<string, Values>; only?: Record<string, Values> };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthLabel = (key: string) => `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
export function addMonths(key: string, n: number): string {
  const d = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

const standingKey = (t: BranchTargets, month: string) => {
  const keys = Object.keys(t.from ?? {}).sort();
  return keys.filter((k) => k <= month).pop() ?? keys[0];
};
/** The usual monthly target in force in a month. */
export const standingTarget = (t: BranchTargets | null | undefined, metric: TargetMetric, month: string): string | null => {
  const k = t && standingKey(t, month);
  return (k && t.from![k]![metric]) || null;
};
/** The target of one month: its own when it has one, else the usual one. */
export function monthTarget(t: BranchTargets | null | undefined, metric: TargetMetric, month: string): string | null {
  const own = t?.only?.[month]?.[metric];
  return own !== undefined ? own || null : standingTarget(t, metric, month);
}

/** `t` with new values: for one month, or (month null) every month from `now` on. Metrics not in `values` stay as they are. */
export function withTargets(t: BranchTargets | null | undefined, month: string | null, values: Values, now: string): BranchTargets {
  const from = { ...t?.from }, only = { ...t?.only };
  if (month === null) {
    const k = standingKey({ from }, now), was = k ? from[k]! : {};
    const next = { ...was, ...values };
    if (TARGET_METRICS.some((m) => (next[m] || null) !== (was[m] || null))) from[now] = next;
  } else {
    const mine: Values = { ...only[month] };
    for (const m of TARGET_METRICS) {
      if (!(m in values)) continue;
      if ((values[m] || null) === standingTarget({ from }, m, month)) delete mine[m]; else mine[m] = values[m] || null;
    }
    if (Object.keys(mine).length) only[month] = mine; else delete only[month];
  }
  return { from, only };
}

// ── a report's dates ──
const DAY = 86400000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const days = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY) + 1;
const monthEnd = (d: string) => iso(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0));

/** The period a report's dates stand for: "This month" and "This FY" run to their last day, though the figures stop today. */
export function targetPeriod(f: Pick<ReportFilters, "from" | "to" | "range">, today: string) {
  if (!f.from || !f.to || f.to < f.from) return null;
  const end = f.range === "this_month" ? monthEnd(f.from) : f.range === "fy" ? iso(Date.UTC(Number(f.from.slice(0, 4)) + 1, Number(f.from.slice(5, 7)) - 1, 0)) : f.to;
  return { from: f.from, end, today, /** still running today */ open: end >= today && f.from <= today };
}
export type TargetPeriod = NonNullable<ReturnType<typeof targetPeriod>>;

/** The target of a period (part months by the day) and how much of it is due by today. Null when any month in it has none. */
export function periodTarget(t: BranchTargets | null | undefined, metric: TargetMetric, p: TargetPeriod | null): { target: Decimal; due: Decimal } | null {
  if (!p || !t) return null;
  let target = new Decimal(0), due = new Decimal(0);
  for (let a = p.from; a <= p.end; a = iso(ms(monthEnd(a)) + DAY)) {
    const v = monthTarget(t, metric, a.slice(0, 7));
    if (!v) return null;
    const last = monthEnd(a), b = last < p.end ? last : p.end, inMonth = Number(last.slice(8));
    target = target.plus(new Decimal(v).mul(days(a, b)).div(inMonth));
    const till = b < p.today ? b : p.today;
    if (till >= a) due = due.plus(new Decimal(v).mul(days(a, till)).div(inMonth));
  }
  const dp = TARGET_INFO[metric].count ? 0 : 2;
  return { target: Decimal.max(target.toDecimalPlaces(dp), dp ? 0.01 : 1), due: due.toDecimalPlaces(dp) };
}

/** The same dates one period back, and what to call it: this month so far is compared with the same days of last month. */
export function comparePeriod(f: Pick<ReportFilters, "from" | "to" | "range">): { from: string; to: string; label: string; vs: string } | null {
  if (!f.from || !f.to || f.to < f.from) return null;
  if (f.range === "this_month" || f.range === "last_month") {
    const m = addMonths(f.from.slice(0, 7), -1), last = monthEnd(`${m}-01`), same = `${m}-${f.to.slice(8)}`;
    return f.range === "last_month" ? { from: `${m}-01`, to: last, label: "Month before", vs: "the month before" }
      : { from: `${m}-01`, to: same < last ? same : last, label: "Last month, same days", vs: "last month" };
  }
  if (f.range === "fy") {
    const back = (d: string) => { const y = `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`; return y.endsWith("-02-29") ? `${y.slice(0, 8)}28` : y; };
    return { from: back(f.from), to: back(f.to), label: "Last FY, same days", vs: "last FY" };
  }
  const to = iso(ms(f.from) - DAY);
  return { from: iso(ms(to) - (days(f.from, f.to) - 1) * DAY), to, label: f.from === f.to ? "Day before" : "Period before", vs: f.from === f.to ? "the day before" : "the period before" };
}
