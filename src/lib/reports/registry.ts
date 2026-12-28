import type { ReportDef, ReportGroup } from "./types";
import { BRANCH_REPORTS } from "@/lib/services/reports/branches";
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
import { PRODUCTION_COSTING_REPORTS } from "@/lib/services/reports/production-costing";
import { KITCHEN_REPORTS } from "@/lib/services/reports/kitchen";
import { ACTIVITY_REPORTS } from "@/lib/services/reports/activity";
import { COMMISSION_REPORTS } from "@/lib/services/reports/commissions";
import { PERFORMANCE_REPORTS as PERF } from "@/lib/services/reports/performance";
import { LANE_REPORTS } from "@/lib/services/reports/lanes";
import { REPAIR_REPORTS } from "@/lib/services/reports/repair";
import { USED_DEVICE_REPORTS } from "@/lib/services/reports/used-devices";
import { RENTAL_REPORTS } from "@/lib/services/reports/rental";
import { STAFF_REPORTS } from "@/lib/services/reports/staff";
import { INVESTMENT_REPORTS } from "@/lib/services/reports/investments";
import { Z_REPORTS } from "@/lib/services/reports/z-report";

/** Every report, in menu order. All of them render on `/reports/<slug>`; `href` would point a hub entry at another page. */
export const REPORTS: ReportDef[] = [
  ...BRANCH_REPORTS, ...SALES_REPORTS, ...PERF.sales, ...PURCHASE_REPORTS, ...PERF.purchases, ...STOCK_REPORTS, ...CONTACT_REPORTS, ...PERF.contacts, ...PAYMENT_REPORTS, ...TAX_REPORTS, ...GSTR_REPORTS, ...VAT_REPORTS, ...PROFIT_REPORTS, ...Z_REPORTS,
  ...EXPENSE_REPORTS, ...PERF.expenses, ...COMMISSION_REPORTS, ...MANUFACTURING_REPORTS, ...PRODUCTION_COSTING_REPORTS, ...KITCHEN_REPORTS,
  ...LANE_REPORTS, ...REPAIR_REPORTS, ...USED_DEVICE_REPORTS, ...RENTAL_REPORTS, ...INVESTMENT_REPORTS, ...STAFF_REPORTS,
  ...ACTIVITY_REPORTS,
];

export const GROUP_ORDER: ReportGroup[] = ["branches", "sales", "purchases", "stock", "contacts", "payments", "tax", "profit", "expenses", "manufacturing", "kitchen", "lanes", "repair", "used", "rental", "investments", "staff", "activity"];

export function getReport(slug: string) { return REPORTS.find((r) => r.slug === slug) ?? null; }
