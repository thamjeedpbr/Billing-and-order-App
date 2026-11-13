import "server-only";
import type { Session } from "@/lib/auth/session";
import { readFilters, sortRows } from "@/lib/reports/run";
import type { SPRec } from "@/lib/list-params";
import type { ReportDef } from "@/lib/reports/types";
import { canSeeRepairReports, getRepairReport } from "./repair";

/**
 * Runs a repair report for `/repairs/reports/[slug]` (page, CSV, print). The generic runner checks one permission key;
 * repair reports take either `repair.report.all` or `repair.report.own` (the report narrows "own" to the user's jobs).
 */
export async function runRepairReport(session: Session, slug: string, sp: SPRec) {
  const report = getRepairReport(slug);
  if (!report?.run || !canSeeRepairReports(session)) return null;
  const f = readFilters(session, report, sp, []);
  const res = await report.run(session, f);
  return { report, f, result: { ...res, rows: sortRows(res.columns, res.rows, f.sort) } };
}

/** The current filters as a query string (defaults dropped), for export / print links. */
export function repairReportQs(report: ReportDef, f: ReturnType<typeof readFilters>) {
  const u = new URLSearchParams();
  if (report.dated !== false) {
    if (f.range === "custom") { if (f.from) u.set("from", f.from); if (f.to) u.set("to", f.to); }
    else if (f.range !== (report.defaultRange ?? "month")) u.set("range", f.range);
  }
  if (f.locationId) u.set("locationId", String(f.locationId));
  if (f.sort) u.set("sort", f.sort);
  if (f.view && f.view !== report.views?.[0]?.value) u.set("view", f.view);
  return u.toString();
}
