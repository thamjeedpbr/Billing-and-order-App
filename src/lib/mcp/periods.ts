/**
 * docs/26 — named periods for `run_report`, so "last month" means the same thing in every report. Dates are the
 * business's calendar dates (`YYYY-MM-DD`, inclusive), worked out from "today" in its time zone. Weeks start on Monday;
 * quarters and years are calendar ones; `this_fy` / `last_fy` follow the business's financial-year start month.
 * Pure: the caller passes today's local date.
 */
export const PERIODS = [
  "today", "yesterday", "this_week", "last_week", "last_7_days", "this_month", "last_month", "last_30_days",
  "this_quarter", "last_quarter", "this_year", "last_year", "last_365_days", "this_fy", "last_fy",
] as const;
export type Period = (typeof PERIODS)[number];

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (x: Date) => x.toISOString().slice(0, 10);
const ymd = (y: number, m0: number, day: number) => iso(new Date(Date.UTC(y, m0, day)));
const add = (s: string, n: number) => { const x = d(s); x.setUTCDate(x.getUTCDate() + n); return iso(x); };

export function isDay(s: unknown): s is string {
  return typeof s === "string" && DAY_RE.test(s) && iso(d(s)) === s;
}

/** The inclusive from / to of a named period, for `today` (the business's local date). */
export function resolvePeriod(period: Period, today: string, fyStartMonth = 4): { from: string; to: string } {
  const t = d(today), y = t.getUTCFullYear(), m0 = t.getUTCMonth();
  const q0 = Math.floor(m0 / 3) * 3;
  const dow = (t.getUTCDay() + 6) % 7; // Monday = 0
  const fy0 = fyStartMonth - 1, fyYear = m0 >= fy0 ? y : y - 1;
  switch (period) {
    case "today": return { from: today, to: today };
    case "yesterday": { const x = add(today, -1); return { from: x, to: x }; }
    case "this_week": return { from: add(today, -dow), to: today };
    case "last_week": { const mon = add(today, -dow - 7); return { from: mon, to: add(mon, 6) }; }
    case "last_7_days": return { from: add(today, -6), to: today };
    case "this_month": return { from: ymd(y, m0, 1), to: today };
    case "last_month": return { from: ymd(y, m0 - 1, 1), to: ymd(y, m0, 0) };
    case "last_30_days": return { from: add(today, -29), to: today };
    case "this_quarter": return { from: ymd(y, q0, 1), to: today };
    case "last_quarter": return { from: ymd(y, q0 - 3, 1), to: ymd(y, q0, 0) };
    case "this_year": return { from: ymd(y, 0, 1), to: today };
    case "last_year": return { from: ymd(y - 1, 0, 1), to: ymd(y - 1, 11, 31) };
    case "last_365_days": return { from: add(today, -364), to: today };
    case "this_fy": return { from: ymd(fyYear, fy0, 1), to: today };
    case "last_fy": return { from: ymd(fyYear - 1, fy0, 1), to: ymd(fyYear, fy0, 0) };
  }
}

/**
 * A report's dates from the tool's arguments: `start_date`/`end_date` win over `period`; nothing = `fallback`.
 * Returns an error text the model can act on instead of throwing.
 */
export function periodFromArgs(args: { period?: string; start_date?: string; end_date?: string }, today: string, fyStartMonth: number, fallback: Period = "last_30_days"):
  { from: string; to: string; label: string } | { error: string } {
  const { start_date: from, end_date: to } = args;
  if (from || to) {
    if (!isDay(from) || !isDay(to)) return { error: "start_date and end_date must both be dates in YYYY-MM-DD form." };
    if (from > to) return { error: "start_date is after end_date." };
    return { from, to, label: `${from} to ${to}` };
  }
  const p = (args.period ?? fallback) as Period;
  if (!(PERIODS as readonly string[]).includes(p)) return { error: `Unknown period "${args.period}". Use one of: ${PERIODS.join(", ")} — or start_date and end_date.` };
  const r = resolvePeriod(p, today, fyStartMonth);
  return { ...r, label: `${p} (${r.from} to ${r.to})` };
}
