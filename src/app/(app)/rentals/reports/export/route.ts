import { NextResponse } from "next/server";
import { can, getSession } from "@/lib/auth/session";
import { rentalReport } from "@/lib/services/rental-reports";
import { toCsv } from "@/lib/csv";
import { STATUS_LABEL } from "@/components/rentals/util";

/** CSV of the rental report for a date range (same ?from=&to= as the page): summary, status counts, cash flow, items, overdue, deposits. */
export async function GET(req: Request) {
  const session = await getSession();
  if (!session?.business || !can(session, "report.export") || (!can(session, "rental.report.own") && !can(session, "rental.report.all"))) return new NextResponse("Forbidden", { status: 403 });
  const sp = new URL(req.url).searchParams;
  const tz = session.business.timeZone;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const from = iso.test(sp.get("from") ?? "") ? sp.get("from")! : `${today.slice(0, 8)}01`;
  const to = iso.test(sp.get("to") ?? "") ? sp.get("to")! : today;
  const r = await rentalReport(session, { from, to });
  const s = r.summary, c = r.cashFlow;
  const rows: unknown[][] = [
    ["Rental report", from, to], [],
    ["Summary"], ["Rental income billed", s.billed], ["Paid on those bills", s.paid], ["Bills", s.bills], ["Rentals billed", s.rentals], ["Rent", s.rent], ["Insurance", s.insurance],
    ["Late fees", s.lateFees], ["Damage", s.damage], ["Add-ons", s.addons], ["Discounts", s.discount], ["Tax", s.tax], ["New rentals", s.created], ["Closed", s.closed], ["Cancelled", s.cancelled], [],
    ["Status", "Rentals", "Amount"], ...r.statusCounts.rows.map((x) => [STATUS_LABEL[x.status] ?? x.status, x.n, x.total]), ["Overdue now", r.statusCounts.overdue], [],
    ["Cash flow"], ["Booked (confirmed in the period)", c.booked, `${c.bookedCount} rentals`], ["Money in", c.moneyIn], ["Refunded", c.refunded], ["Deposits taken", c.depositsTaken], ["Deposits refunded", c.depositsRefunded], ["Net", c.net], [],
    ["Item", "Kind", "In fleet", "Booked hours", "Available hours", "Utilisation %", "Rentals", "Revenue"],
    ...r.utilisation.map((u) => [u.name, u.tracking === "unit" ? "units" : "bulk", u.units, u.bookedHours, u.availableHours, u.pct.toFixed(1), u.rentals, u.revenue]), [],
    ["Overdue", "Customer", "Mobile", "Item", "Unit / qty", "Due back", "Hours late", "Late fee now"],
    ...r.overdue.map((o) => [o.rentNo, o.customer, o.mobile ?? "", o.name, o.serial ?? Number(o.qty), new Date(o.endAt).toISOString(), o.hoursLate, o.lateFee]), [],
    ["Deposits held", "Customer", "Mobile", "Since", "Status", "Held"],
    ...r.deposits.map((x) => [x.rentNo, x.customer, x.mobile ?? "", new Date(x.since).toISOString(), x.status, x.held]),
  ];
  return new NextResponse(toCsv(rows), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="rental-report-${from}-to-${to}.csv"`, "cache-control": "no-store" },
  });
}
