import "server-only";
import { getDb } from "@/lib/db/client";
import type { ReportDef } from "@/lib/reports/types";
import { REPORT_STATUSES, type ReportStatus } from "@/lib/services/used-devices-reports";
import { usedReportTable, type UsedReportView } from "@/lib/services/used-devices-report-table";

/**
 * Used-device reports (modules/used-devices.md §Reports) on the shared report screen, one tab per table of
 * `usedReportTable()`. Buy prices, cost and profit stay blank without `used_devices.view_buy_price` and the seller
 * without `used_devices.view_seller` — the services blank them, as on every used-device screen.
 */
export const USED_DEVICE_REPORTS: ReportDef[] = [{
  slug: "used-devices", title: "Used device reports", group: "used", module: "used_devices", perm: "used_devices.report", noLocation: true, defaultRange: "this_month",
  ranges: ["today", "week", "this_month", "month", "quarter", "fy", "all"],
  description: "Every device bought and sold, seller and buyer dues, used stock and its age, profit per device, brands and margin-scheme sales.",
  links: [{ label: "Buy register (KYC)", href: "/used-devices/register", perm: "used_devices.kyc_register" }, { label: "Used devices", href: "/used-devices" }],
  views: [
    { value: "phones", label: "All devices", hint: "Paid to sellers, collected", search: "IMEI, model, UD / bill no., seller, buyer" },
    { value: "dues", label: "Dues", hint: "Seller and buyer, now", search: "Name, mobile, number, IMEI", undated: true },
    { value: "stock", label: "Used stock", hint: "In stock now, by age", undated: true },
    { value: "profit", label: "Profit per device", hint: "Sold in the dates chosen" },
    { value: "period", label: "Bought / sold", hint: "Per day or month" },
    { value: "brand", label: "By brand / model", hint: "Bought, sold, in stock" },
    { value: "margin", label: "Margin scheme", hint: "Tax on the margin" },
  ],
  params: async () => [{ key: "status", label: "Status", any: "All statuses", views: ["phones"], options: (Object.keys(REPORT_STATUSES) as ReportStatus[]).map((k) => ({ value: k, label: REPORT_STATUSES[k] })) }],
  run: async (session, f) => usedReportTable(await getDb(), session, (f.view || "phones") as UsedReportView, {
    from: f.from || null, to: f.to || null, q: f.q, status: (f.params.status as ReportStatus | undefined) ?? null, cap: f.rowCap,
  }),
}];
