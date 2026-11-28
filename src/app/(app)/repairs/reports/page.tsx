import { redirect } from "next/navigation";

/** Repair reports are listed in the Reports hub under Repairs. */
export default function RepairReportsMoved() {
  redirect("/reports?find=Repairs");
}
