import { redirect } from "next/navigation";
import type { SPRec } from "@/lib/list-params";
import { movedReportUrl } from "@/lib/reports/moved";

/** A repair report now runs on the shared report screen. */
export default async function RepairReportMoved({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SPRec> }) {
  const { slug } = await params;
  redirect(movedReportUrl(`/reports/${encodeURIComponent(slug)}`, await searchParams));
}
