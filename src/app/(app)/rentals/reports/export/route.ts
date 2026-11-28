import { NextResponse } from "next/server";
import { movedReportUrl } from "@/lib/reports/moved";

/** Moved: the rental report's CSV is the shared report export (one file per tab). */
export function GET(req: Request) {
  const url = new URL(req.url);
  return NextResponse.redirect(new URL(movedReportUrl("/reports/rentals/export", url.searchParams), url));
}
