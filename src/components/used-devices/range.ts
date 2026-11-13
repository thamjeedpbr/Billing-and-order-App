import { localDay } from "@/lib/dates";
import { str, type SPRec } from "@/lib/list-params";

/** The buy register's date range from the URL (`from` / `to`, YYYY-MM-DD); default = this month so far, on the shop's clock. */
export function registerRange(sp: SPRec, tz: string | null | undefined) {
  const today = localDay(new Date(), tz);
  const ok = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  return { from: ok(str(sp, "from")) || `${today.slice(0, 8)}01`, to: ok(str(sp, "to")) || today };
}

/** Report period presets (like Quikpair's used-device report): this month · last month · this year · all · custom. */
export const REPORT_PERIODS = { this_month: "This month", last_month: "Last month", this_year: "This year", all: "All", custom: "Custom" } as const;
export type ReportPeriod = keyof typeof REPORT_PERIODS;
/**
 * The report window from the URL (`period` + `from` / `to` for custom), on the shop's clock. `all` has no bounds
 * (`from` / `to` null). Dates typed without a period mean custom (older links: `?from=…&to=…`).
 */
export function reportRange(sp: SPRec, tz: string | null | undefined): { period: ReportPeriod; from: string | null; to: string | null } {
  const today = localDay(new Date(), tz);
  const ok = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  const from = ok(str(sp, "from")), to = ok(str(sp, "to"));
  const raw = str(sp, "period");
  const period: ReportPeriod = raw in REPORT_PERIODS ? (raw as ReportPeriod) : from || to ? "custom" : "this_month";
  const [y, m] = today.split("-").map(Number) as [number, number];
  if (period === "all") return { period, from: null, to: null };
  if (period === "this_year") return { period, from: `${y}-01-01`, to: today };
  if (period === "last_month") {
    const ly = m === 1 ? y - 1 : y, lm = m === 1 ? 12 : m - 1;
    const last = new Date(Date.UTC(ly, lm, 0)).getUTCDate();
    const mm = String(lm).padStart(2, "0");
    return { period, from: `${ly}-${mm}-01`, to: `${ly}-${mm}-${String(last).padStart(2, "0")}` };
  }
  if (period === "custom") return { period, from: from || `${today.slice(0, 8)}01`, to: to || today };
  return { period: "this_month", from: `${today.slice(0, 8)}01`, to: today };
}
