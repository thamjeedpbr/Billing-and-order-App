/** Pure date helpers for comparison and ageing reports (services/reports/performance.ts). Dates are `YYYY-MM-DD`. */
const toD = (s: string) => new Date(`${s}T00:00:00Z`);
const toS = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => { const d = toD(s); d.setUTCDate(d.getUTCDate() + n); return toS(d); };
const daysIn = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/**
 * The period to compare with: the same number of days right before `from`. "This month" (1st → today) compares with
 * the same days of last month (1st → same day, capped at its last day).
 */
export function previousPeriod(from: string, to: string, range?: string): { from: string; to: string; days: number } {
  const days = Math.round((toD(to).getTime() - toD(from).getTime()) / 86400000) + 1;
  if (range === "this_month" && from.endsWith("-01")) {
    const f = toD(from), y = f.getUTCMonth() === 0 ? f.getUTCFullYear() - 1 : f.getUTCFullYear(), m0 = (f.getUTCMonth() + 11) % 12;
    const end = Math.min(toD(to).getUTCDate(), daysIn(y, m0));
    const pf = toS(new Date(Date.UTC(y, m0, 1))), pt = toS(new Date(Date.UTC(y, m0, end)));
    return { from: pf, to: pt, days };
  }
  const pt = addDays(from, -1);
  return { from: addDays(pt, -(days - 1)), to: pt, days };
}

export const AGING_BUCKETS = [{ key: "b0", label: "0–30 days", max: 30 }, { key: "b1", label: "31–60 days", max: 60 }, { key: "b2", label: "61–90 days", max: 90 }, { key: "b3", label: "90+ days", max: Infinity }] as const;
/** Which credit-ageing bucket a bill `ageDays` old falls in (a future-dated bill counts as 0–30). */
export function agingBucket(ageDays: number) { return AGING_BUCKETS.find((b) => ageDays <= b.max) ?? AGING_BUCKETS[3]; }

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/**
 * The last `n` calendar months ending with the month of `today` (`YYYY-MM-DD`), oldest first: key `YYYY-MM`, label
 * "Mar 2026", first and last day. The product purchase-vs-sale report's columns.
 */
export function lastMonths(today: string, n: number): Array<{ key: string; label: string; from: string; to: string }> {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const out: Array<{ key: string; label: string; from: string; to: string }> = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const yy = d.getUTCFullYear(), m0 = d.getUTCMonth(), mm = String(m0 + 1).padStart(2, "0");
    out.push({ key: `${yy}-${mm}`, label: `${MONTH_NAMES[m0]} ${yy}`, from: `${yy}-${mm}-01`, to: `${yy}-${mm}-${String(daysIn(yy, m0)).padStart(2, "0")}` });
  }
  return out;
}
