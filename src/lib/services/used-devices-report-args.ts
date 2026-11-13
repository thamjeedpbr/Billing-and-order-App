import "server-only";
import { reportRange } from "@/components/used-devices/range";
import { str, type SPRec } from "@/lib/list-params";
import { REPORT_STATUSES, type ReportStatus } from "./used-devices-reports";
import { USED_REPORT_VIEWS, type UsedReportFilter, type UsedReportView } from "./used-devices-report-table";

/** The used-phone report's view and filters from a URL — the same reading for the page, the CSV and the print view. */
export function usedReportArgs(sp: SPRec, tz: string | null | undefined): { view: UsedReportView; period: string; f: UsedReportFilter } {
  const { period, from, to } = reportRange(sp, tz);
  const raw = str(sp, "view", "phones");
  const view: UsedReportView = raw in USED_REPORT_VIEWS ? (raw as UsedReportView) : "phones";
  const st = str(sp, "status");
  return { view, period, f: { from, to, q: str(sp, "q").trim().slice(0, 80), status: st in REPORT_STATUSES ? (st as ReportStatus) : null } };
}
