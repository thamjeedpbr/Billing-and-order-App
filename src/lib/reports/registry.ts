import type { ReportDef, ReportGroup } from "./types";
import { SALES_REPORTS } from "@/lib/services/reports/sales";
import { PURCHASE_REPORTS } from "@/lib/services/reports/purchases";
import { STOCK_REPORTS } from "@/lib/services/reports/stock";
import { CONTACT_REPORTS } from "@/lib/services/reports/contacts";
import { PAYMENT_REPORTS } from "@/lib/services/reports/payments";
import { TAX_REPORTS } from "@/lib/services/reports/tax";
import { PROFIT_REPORTS } from "@/lib/services/reports/profit";
import { EXPENSE_REPORTS } from "@/lib/services/reports/expenses";
import { MANUFACTURING_REPORTS } from "@/lib/services/reports/manufacturing";
import { KITCHEN_REPORTS } from "@/lib/services/reports/kitchen";
import { ACTIVITY_REPORTS } from "@/lib/services/reports/activity";

/** Every report, in menu order. The lane report keeps its own page and is listed by `href`. */
export const REPORTS: ReportDef[] = [
  ...SALES_REPORTS, ...PURCHASE_REPORTS, ...STOCK_REPORTS, ...CONTACT_REPORTS, ...PAYMENT_REPORTS, ...TAX_REPORTS, ...PROFIT_REPORTS,
  ...EXPENSE_REPORTS, ...MANUFACTURING_REPORTS, ...KITCHEN_REPORTS,
  { slug: "lanes", title: "Lane / rep collection report", group: "lanes", description: "Sales, collections, accounts and stops per lane, rep and customer.", perm: "lanes.reports.own", module: "lanes", href: "/reports/lanes" },
  ...ACTIVITY_REPORTS,
];

export const GROUP_ORDER: ReportGroup[] = ["sales", "purchases", "stock", "contacts", "payments", "tax", "profit", "expenses", "manufacturing", "kitchen", "lanes", "activity"];

export function getReport(slug: string) { return REPORTS.find((r) => r.slug === slug) ?? null; }
