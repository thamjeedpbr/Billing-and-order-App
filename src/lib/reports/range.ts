import type { RangeKey, ReportFilters } from "./types";
import { str } from "@/lib/list-params";
import type { SPRec } from "@/lib/list-params";

export const RANGE_LABELS: Record<RangeKey, string> = {
  today: "Today", yesterday: "Yesterday", week: "Last 7 days", month: "Last 30 days", this_month: "This month", last_month: "Last month", quarter: "Last 90 days", fy: "This FY", all: "All time",
};

/** Local calendar date `YYYY-MM-DD` in the business time zone, `offset` days back. */
export function localDate(tz: string, offsetDays = 0, base = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(base - offsetDays * 86400000));
}

/** Resolve the range preset / custom from–to in the URL into inclusive local dates. */
export function resolveRange(sp: SPRec, tz: string, fyStartMonth: number, def: RangeKey, dayStart = 0): Pick<ReportFilters, "from" | "to" | "range"> {
  const from = str(sp, "from"), to = str(sp, "to");
  if (from || to) return { from, to, range: "custom" };
  const key = (Object.keys(RANGE_LABELS) as RangeKey[]).includes(str(sp, "range") as RangeKey) ? (str(sp, "range") as RangeKey) : def;
  const day = (back: number) => localDate(tz, back, Date.now() - dayStart * 3_600_000); // the shop's day
  const today = day(0);
  const [y, m] = today.split("-").map(Number) as [number, number];
  switch (key) {
    case "today": return { from: today, to: today, range: key };
    case "yesterday": { const d = day(1); return { from: d, to: d, range: key }; }
    case "week": return { from: day(6), to: today, range: key };
    case "month": return { from: day(29), to: today, range: key };
    case "quarter": return { from: day(89), to: today, range: key };
    case "this_month": return { from: `${y}-${String(m).padStart(2, "0")}-01`, to: today, range: key };
    case "last_month": { const d = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10); return { from: `${d.slice(0, 8)}01`, to: d, range: key }; }
    case "fy": { const fy = m >= fyStartMonth ? y : y - 1; return { from: `${fy}-${String(fyStartMonth).padStart(2, "0")}-01`, to: today, range: key }; }
    case "all": return { from: "", to: "", range: key };
  }
}
