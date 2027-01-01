import { redirect } from "next/navigation";
import { pageSession } from "@/lib/auth/page-session";
import type { SPRec } from "@/lib/list-params";
import { movedReportUrl } from "@/lib/reports/moved";

/** Moved: the used-device print is the shared report print view. */
export default async function UsedReportPrintMoved({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await pageSession();
  redirect(movedReportUrl("/print/reports/used-devices", await searchParams, session.business?.timeZone));
}
