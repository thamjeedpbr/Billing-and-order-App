import { NextResponse } from "next/server";
import { getSession, can } from "@/lib/auth/session";
import { getReport } from "@/lib/reports/registry";
import { canSee, readFilters, reportFor, runReport } from "@/lib/reports/run";
import { toCsv, sumRows } from "@/lib/reports/format";
import { EXPORT_MAX } from "@/lib/reports/sql";
import type { SPRec } from "@/lib/list-params";

/** CSV download of the current view (same filters as the page). `report.export` gates it separately from viewing. */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const report = getReport(slug);
  if (!report || !report.run) return new NextResponse("Not found", { status: 404 });
  const session = await getSession();
  if (!session || !canSee(session, report) || !can(session, "report.export")) return new NextResponse("Forbidden", { status: 403 });
  const sp: SPRec = Object.fromEntries(new URL(req.url).searchParams.entries());
  const paramDefs = await (report.params?.(session) ?? Promise.resolve([]));
  // every row, not the screen's cap (up to EXPORT_MAX; the totals line covers the whole window either way)
  const f = { ...readFilters(session, report, sp, paramDefs), rowCap: EXPORT_MAX };
  const res = await runReport(session, report, f);
  const totals = res.totals === null ? null : res.totals ?? sumRows(res.columns, res.rows);
  const view = report.views && f.view !== reportFor(session, report).views?.[0]?.value ? `-${f.view}` : "";
  const name = `${slug}${view}${f.from ? `-${f.from}` : ""}${f.to && f.to !== f.from ? `-to-${f.to}` : ""}.csv`;
  const tz = session.business?.timeZone;
  // further tables follow the main one, each under its heading
  const more = (res.sections ?? []).map((x) => `\n\n"${x.title.replace(/"/g, '""')}"\n${toCsv(x.columns, x.rows, x.totals, tz).slice(1)}`).join("");
  return new NextResponse(toCsv(res.columns, res.rows, totals, tz) + more, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" },
  });
}
