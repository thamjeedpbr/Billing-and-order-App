import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/session";
import type { SPRec } from "@/lib/list-params";
import { movedReportUrl } from "@/lib/reports/moved";

/** The used-device reports now run on the shared report screen. */
export default async function UsedDeviceReportsMoved({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await requireSession();
  redirect(movedReportUrl("/reports/used-devices", await searchParams, session.business?.timeZone));
}
