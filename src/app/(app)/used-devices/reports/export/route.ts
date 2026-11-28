import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { movedReportUrl } from "@/lib/reports/moved";

/** Moved: the used-device CSV is the shared report export. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const session = await getSession();
  return NextResponse.redirect(new URL(movedReportUrl("/reports/used-devices/export", url.searchParams, session?.business?.timeZone), url));
}
