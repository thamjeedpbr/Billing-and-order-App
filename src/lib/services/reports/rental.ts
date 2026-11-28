import "server-only";
import Decimal from "decimal.js";
import type { Session } from "@/lib/auth/session";
import type { Column, Kpi, ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { localDate } from "@/lib/reports/range";
import { rentalReport } from "@/lib/services/rental-reports";
import { STATUS_LABEL } from "@/components/rentals/util";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { fmt } from "@/components/documents/money";

/**
 * The rental report (modules/rental.md §Reports) on the shared report screen: one tab per section of
 * `rentalReport()`. `rental.report.own` without `.all` sees only the rentals the user created (the service narrows it).
 * Overdue and deposits held are as of now; the other tabs use the dates chosen.
 */

const c = (key: string, label: string, kind?: Column["kind"], extra: Partial<Column> = {}): Column => ({ key, label, kind, ...extra });
const late = (h: number) => (h >= 48 ? `${Math.floor(h / 24)} d` : `${h} h`);

async function run(session: Session, f: ReportFilters): Promise<ReportResult> {
  const tz = session.business!.timeZone ?? "Asia/Kolkata";
  // overdue / deposits are "now": the window only feeds the KPIs there, so give them this month
  const today = localDate(tz);
  const from = f.from || `${today.slice(0, 8)}01`, to = f.to || today;
  const r = await rentalReport(session, { from, to });
  const s = r.summary;
  const country = businessCountry(session.business);
  const sym = session.business!.currencySymbol;
  const lateNow = r.overdue.reduce((a, o) => a.plus(o.lateFee), new Decimal(0));
  const kpis: Kpi[] = [
    { label: "Rental income billed", value: s.billed, tone: "green", hint: `${s.bills} bills · ${fmt(s.paid, sym)} paid` },
    { label: "Late fees + damage", value: new Decimal(s.lateFees).plus(s.damage).plus(s.addonCharges).toFixed(2), tone: "amber", hint: `late ${fmt(s.lateFees, sym)} · damage ${fmt(new Decimal(s.damage).plus(s.addonCharges).toFixed(2), sym)}` },
    { label: "Deposits held now", value: r.depositsHeld, tone: "blue", hint: `${r.deposits.length} rentals · kept in period ${fmt(s.depositsKept, sym)}` },
    { label: "Overdue now", value: String(r.overdue.length), kind: "int", tone: r.overdue.length ? "red" : "neutral", hint: lateNow.gt(0) ? `late fees so far ${fmt(lateNow.toFixed(2), sym)}` : "items past their end" },
  ];

  switch (f.view) {
    case "items":
      return {
        kpis,
        columns: [c("name", "Item"), c("kind", "Kind"), c("units", "In fleet", "int"), c("booked", "Booked hours", "int"), c("available", "Available hours", "int"), c("pct", "Utilisation", "pct", { noTotal: true }), c("rentals", "Rentals", "int"), c("revenue", "Revenue", "money")],
        rows: r.utilisation.map((u): Row => ({ name: u.name, kind: u.tracking === "unit" ? "Units" : "Bulk", units: u.units, booked: u.bookedHours, available: u.availableHours, pct: u.pct.toFixed(1), rentals: u.rentals, revenue: u.revenue })),
        note: "Utilisation = hours booked in the dates chosen ÷ hours the fleet was available.",
      };
    case "units":
      return {
        kpis,
        columns: [c("serial", "Unit", "mono", { href: "_href" }), c("name", "Item"), c("status", "Status"), c("booked", "Booked hours", "int"), c("available", "Available hours", "int", { noTotal: true }), c("pct", "Utilisation", "pct", { noTotal: true }), c("rentals", "Rentals", "int")],
        rows: r.unitUtilisation.map((u): Row => ({ serial: u.serial, _href: `/rentals/availability/${u.serialId}`, name: u.name, status: u.status === "in_stock" || u.status === "rented" ? (u.rentals ? "" : "Idle") : u.status.replace(/_/g, " "), booked: u.bookedHours, available: u.availableHours, pct: u.pct.toFixed(1), rentals: u.rentals })),
      };
    case "status":
      return {
        kpis,
        columns: [c("status", "Status"), c("n", "Rentals", "int"), c("total", "Amount", "money")],
        rows: r.statusCounts.rows.map((x): Row => ({ status: STATUS_LABEL[x.status] ?? x.status, n: x.n, total: x.total })),
        note: "Rentals whose period touches the dates chosen.",
      };
    case "overdue":
      return {
        kpis,
        columns: [c("rentNo", "Rental", "text", { href: "_href" }), c("customer", "Customer"), c("mobile", "Mobile"), c("item", "Item"), c("unit", "Unit / qty"), c("due", "Due back", "datetime"), c("late", "Late"), c("fee", "Late fee now", "money")],
        rows: r.overdue.map((o): Row => ({ rentNo: o.rentNo, _href: `/rentals/${o.rentalId}`, customer: o.customer, mobile: showPhone(o.mobile, country), item: o.name, unit: o.serial ?? String(Number(o.qty)), due: o.endAt, late: late(o.hoursLate), fee: o.lateFee })),
      };
    case "deposits":
      return {
        kpis,
        columns: [c("rentNo", "Rental", "text", { href: "_href" }), c("customer", "Customer"), c("mobile", "Mobile"), c("since", "Since", "datetime"), c("status", "Status"), c("held", "Held", "money")],
        rows: r.deposits.map((x): Row => ({ rentNo: x.rentNo, _href: `/rentals/${x.id}`, customer: x.customer, mobile: showPhone(x.mobile, country), since: x.since, status: STATUS_LABEL[x.status] ?? x.status, held: x.held })),
      };
    default: {
      // summary: income, the charges in it, deposits and the cash that actually moved
      const cf = r.cashFlow;
      const line = (section: string, item: string, amount: string | null, count?: number): Row => ({ section, item, amount, count: count ?? null });
      return {
        kpis,
        columns: [c("section", "Section", "text", { group: true }), c("item", "Item"), c("count", "Count", "int", { noTotal: true }), c("amount", "Amount", "money", { noTotal: true })],
        rows: [
          line("Income", "Rental income billed", s.billed, s.bills), line("Income", "Paid on those bills", s.paid),
          line("Income", "Rent", s.rent, s.rentals), line("Income", "Insurance", s.insurance), line("Income", "Late fees", s.lateFees),
          line("Income", "Damage", new Decimal(s.damage).plus(s.addonCharges).toFixed(2)), line("Income", "Add-ons", s.addons),
          line("Income", "Discounts", s.discount), line("Income", "Tax in bills", s.tax),
          line("Rentals", "New rentals", null, s.created), line("Rentals", "Closed", null, s.closed), line("Rentals", "Cancelled", null, s.cancelled),
          line("Cash flow", "Booked (confirmed)", cf.booked, cf.bookedCount), line("Cash flow", "Money in (advances + bill payments)", cf.moneyIn),
          line("Cash flow", "Deposits taken", cf.depositsTaken), line("Cash flow", "Refunded", new Decimal(cf.refunded).neg().toFixed(2)),
          line("Cash flow", "Deposits refunded", new Decimal(cf.depositsRefunded).neg().toFixed(2)), line("Cash flow", "Net cash", cf.net),
          line("Deposits", "Kept in the period", s.depositsKept),
        ],
        totals: null,
        note: "Income is counted on the bill date (interim bills on their own date). Rent / late / damage come from rentals whose last bill falls in the dates chosen.",
      };
    }
  }
}

export const RENTAL_REPORTS: ReportDef[] = [{
  slug: "rentals", title: "Rental report", group: "rental", module: "rental", perm: "rental.report.own|rental.report.all", noLocation: true, defaultRange: "this_month",
  ranges: ["today", "week", "this_month", "month", "quarter", "fy"],
  description: "Rental income, late fees and damage, how busy each item and unit is, overdue items and deposits held.",
  links: [{ label: "Rentals", href: "/rentals" }],
  views: [
    { value: "summary", label: "Summary", hint: "Income, charges and cash" },
    { value: "items", label: "By item", hint: "Utilisation and revenue" },
    { value: "units", label: "By unit", hint: "Each serial's hours" },
    { value: "status", label: "By status", hint: "Rentals per status" },
    { value: "overdue", label: "Overdue", hint: "Past their end now", undated: true },
    { value: "deposits", label: "Deposits held", hint: "Money held now", undated: true },
  ],
  run,
}];
