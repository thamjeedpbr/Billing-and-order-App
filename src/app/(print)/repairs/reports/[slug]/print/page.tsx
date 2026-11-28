import { redirect } from "next/navigation";
import type { SPRec } from "@/lib/list-params";
import { movedReportUrl } from "@/lib/reports/moved";

/** Moved: a repair report's print is the shared report print view. */
export default async function RepairReportPrintMoved({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SPRec> }) {
  const { slug } = await params;
  redirect(movedReportUrl(`/print/reports/${encodeURIComponent(slug)}`, await searchParams));
}
