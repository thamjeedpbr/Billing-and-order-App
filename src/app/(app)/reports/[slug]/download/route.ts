import { NextResponse } from "next/server";
import { getSession, can } from "@/lib/auth/session";
import { getReport } from "@/lib/reports/registry";
import { canSee, readFilters } from "@/lib/reports/run";
import type { SPRec } from "@/lib/list-params";

/** A report's own file (e.g. the GSTR-1 JSON), same filters as the page. Gated like the CSV by `report.export`. */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const report = getReport(slug);
  if (!report?.download) return new NextResponse("Not found", { status: 404 });
  const session = await getSession();
  if (!session || !canSee(session, report) || !can(session, "report.export")) return new NextResponse("Forbidden", { status: 403 });
  const sp: SPRec = Object.fromEntries(new URL(req.url).searchParams.entries());
  const paramDefs = await (report.params?.(session) ?? Promise.resolve([]));
  const res = await report.download.run(session, readFilters(session, report, sp, paramDefs));
  if ("error" in res) return new NextResponse(res.error, { status: 422, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  return new NextResponse(res.body, {
    headers: { "content-type": res.type, "content-disposition": `attachment; filename="${res.filename}"`, "cache-control": "no-store" },
  });
}
