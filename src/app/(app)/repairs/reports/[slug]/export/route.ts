import { NextResponse } from "next/server";
import { movedReportUrl } from "@/lib/reports/moved";

/** Moved: a repair report's CSV is the shared report export. */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const url = new URL(req.url);
  return NextResponse.redirect(new URL(movedReportUrl(`/reports/${encodeURIComponent(slug)}/export`, url.searchParams), url));
}
