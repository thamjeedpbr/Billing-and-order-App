import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import type { SPRec } from "@/lib/list-params";
import { movedReportUrl } from "@/lib/reports/moved";

/** Moved: the used-device print is the shared report print view. */
export default async function UsedReportPrintMoved({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requireSession();
  redirect(movedReportUrl("/print/reports/used-devices", await searchParams, session.business?.timeZone));
}
