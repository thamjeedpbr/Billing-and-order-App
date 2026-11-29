"use server";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import { can, requirePermission } from "@/lib/auth/session";
import { salaryDue } from "./payroll";

/**
 * Add expense › a salary / wage head › pick the staff member: what to put in the amount. With Staff & HR and pay access,
 * the salary due for their next period (as Salary due works it out, before any advance set off); otherwise the amount
 * of their last salary expense. `month` (YYYY-MM) is set only when the period is one whole calendar month — saving the
 * expense with it marks that month as paid, the same as Post salaries.
 */
export type SalaryHint = { amount: string | null; label: string; month: string | null };

const monthWords = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const dayWords = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const lastDay = (ym: string) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).toISOString().slice(0, 10);

export async function salaryHintFor(userId: number): Promise<SalaryHint> {
  const session = await requirePermission("expense.create");
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return { amount: null, label: "", month: null };
  const bid = session.business!.id;
  if (session.business?.enabledModules?.hrm && (can(session, "hrm.pay_details") || can(session, "hrm.payroll.pay"))) {
    const row = (await salaryDue(session)).find((r) => r.userId === uid);
    if (row?.due) {
      const amount = new Decimal(row.due.gross).minus(row.due.deductions).toFixed(2);
      const whole = row.due.from.endsWith("-01") && row.due.to === lastDay(row.due.from.slice(0, 7));
      const month = whole ? row.due.from.slice(0, 7) : null;
      const units = row.basis === "daily" ? ` · ${Number(row.due.units)} days` : row.basis === "hourly" ? ` · ${Number(row.due.units)} hours` : "";
      return { amount, month, label: `Salary for ${month ? monthWords(month) : `${dayWords(row.due.from)} – ${dayWords(row.due.to)}`}${units}${row.due.early ? " (paid early)" : ""}` };
    }
    if (row) return { amount: null, month: null, label: row.paidUpTo ? `Paid up to ${dayWords(row.paidUpTo)} — nothing due` : "Nothing due" };
  }
  const db = await getDb();
  const [last] = await db.execute<{ amount: string; day: string }>(sql`
    select d.grand_total as amount, d.doc_date::text as day from documents d join expense_categories c on c.id = d.expense_category_id
     where d.business_id = ${bid} and d.type = 'expense' and d.status = 'final' and d.expense_for_user_id = ${uid} and c.name ~* '(salar|wage)'
     order by d.doc_date desc, d.id desc limit 1`);
  if (last) return { amount: new Decimal(last.amount).toFixed(2), month: null, label: `Same as last time (${dayWords(String(last.day).slice(0, 10))})` };
  return { amount: null, month: null, label: "No salary on record yet — type the amount" };
}
