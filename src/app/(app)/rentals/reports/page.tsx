import { redirect } from "next/navigation";
import type { SPRec } from "@/lib/list-params";
import { movedReportUrl } from "@/lib/reports/moved";

/** The rental report now runs on the shared report screen. */
export default async function RentalReportsMoved({ searchParams }: { searchParams: Promise<SPRec> }) {
  redirect(movedReportUrl("/reports/rentals", await searchParams));
}
