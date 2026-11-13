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
