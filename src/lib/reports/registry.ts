import type { ReportDef, ReportGroup } from "./types";
import { SALES_REPORTS } from "@/lib/services/reports/sales";
import { PURCHASE_REPORTS } from "@/lib/services/reports/purchases";
import { STOCK_REPORTS } from "@/lib/services/reports/stock";
import { CONTACT_REPORTS } from "@/lib/services/reports/contacts";
import { PAYMENT_REPORTS } from "@/lib/services/reports/payments";
import { TAX_REPORTS } from "@/lib/services/reports/tax";
import { GSTR_REPORTS } from "@/lib/services/reports/gstr";
import { VAT_REPORTS } from "@/lib/services/reports/vat";
import { PROFIT_REPORTS } from "@/lib/services/reports/profit";
import { EXPENSE_REPORTS } from "@/lib/services/reports/expenses";
import { MANUFACTURING_REPORTS } from "@/lib/services/reports/manufacturing";
import { KITCHEN_REPORTS } from "@/lib/services/reports/kitchen";
import { ACTIVITY_REPORTS } from "@/lib/services/reports/activity";
import { COMMISSION_REPORTS } from "@/lib/services/reports/commissions";
import { PERFORMANCE_REPORTS as PERF } from "@/lib/services/reports/performance";

/** Every report, in menu order. The lane report keeps its own page and is listed by `href`. */
export const REPORTS: ReportDef[] = [
  ...SALES_REPORTS, ...PERF.sales, ...PURCHASE_REPORTS, ...PERF.purchases, ...STOCK_REPORTS, ...CONTACT_REPORTS, ...PERF.contacts, ...PAYMENT_REPORTS, ...TAX_REPORTS, ...GSTR_REPORTS, ...VAT_REPORTS, ...PROFIT_REPORTS,
  ...EXPENSE_REPORTS, ...PERF.expenses, ...COMMISSION_REPORTS, ...MANUFACTURING_REPORTS, ...KITCHEN_REPORTS,
  { slug: "lanes", title: "Lane / rep collection report", group: "lanes", description: "Sales, collections, accounts and stops per lane, rep and customer.", perm: "lanes.reports.own", module: "lane_reports", href: "/reports/lanes" },
  // shop-type modules (docs/25): each keeps its own reports page
  { slug: "repairs", title: "Repair reports", group: "shop", description: "Jobs, repair profit, parts used, open jobs, advances held, technicians, re-entries.", perm: "repair.report.own", module: "repair", href: "/repairs/reports" },
  { slug: "used-devices", title: "Used device reports", group: "shop", description: "Used stock and its age, profit per device, bought and sold, by brand, margin-scheme sales.", perm: "used_devices.report", module: "used_devices", href: "/used-devices/reports" },
  { slug: "rentals", title: "Rental reports", group: "shop", description: "Utilisation per item, rental revenue, deposits held, overdue, late fees and damage.", perm: "rental.report.own", module: "rental", href: "/rentals/reports" },
  ...ACTIVITY_REPORTS,
];

export const GROUP_ORDER: ReportGroup[] = ["sales", "purchases", "stock", "contacts", "payments", "tax", "profit", "expenses", "manufacturing", "kitchen", "lanes", "shop", "activity"];

export function getReport(slug: string) { return REPORTS.find((r) => r.slug === slug) ?? null; }
