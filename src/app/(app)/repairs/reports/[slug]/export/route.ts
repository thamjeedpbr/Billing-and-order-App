import { NextResponse } from "next/server";
import { getSession, can } from "@/lib/auth/session";
import { runRepairReport } from "@/lib/services/reports/repair-run";
import { toCsv, sumRows } from "@/lib/reports/format";
import type { SPRec } from "@/lib/list-params";

/** CSV of a repair report (same filters as the page); `report.export` gates it like every other report export. */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const session = await getSession();
  if (!session || !can(session, "report.export")) return new NextResponse("Forbidden", { status: 403 });
  const sp: SPRec = Object.fromEntries(new URL(req.url).searchParams.entries());
  const out = await runRepairReport(session, slug, sp);
  if (!out) return new NextResponse("Not found", { status: 404 });
  const { f, result } = out;
  const totals = result.totals === null ? null : result.totals ?? sumRows(result.columns, result.rows);
  const name = `${slug}${f.view ? `-${f.view}` : ""}${f.from ? `-${f.from}` : ""}${f.to && f.to !== f.from ? `-to-${f.to}` : ""}.csv`;
  return new NextResponse(toCsv(result.columns, result.rows, totals, session.business?.timeZone), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" },
  });
}
