import { NextResponse } from "next/server";
import { getSession, can } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { toCsv, sumRows } from "@/lib/reports/format";
import { usedReportTable } from "@/lib/services/used-devices-report-table";
import { usedReportArgs } from "@/lib/services/used-devices-report-args";

/** CSV of the used-phone report on screen (same view and filters). Needs `used_devices.report` and `report.export`. */
export async function GET(req: Request) {
  const session = await getSession();
  if (!session?.business || !can(session, "used_devices.report") || !can(session, "report.export")) return new NextResponse("Forbidden", { status: 403 });
  const sp = Object.fromEntries(new URL(req.url).searchParams.entries());
  const { view, f } = usedReportArgs(sp, session.business.timeZone);
  const res = await usedReportTable(await getDb(), session, view, f);
  const totals = res.totals === null ? null : res.totals ?? sumRows(res.columns, res.rows);
  const name = `used-devices-${view}${f.from ? `-${f.from}` : ""}${f.to && f.to !== f.from ? `-to-${f.to}` : ""}.csv`;
  return new NextResponse(toCsv(res.columns, res.rows, totals, session.business.timeZone), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" },
  });
}
