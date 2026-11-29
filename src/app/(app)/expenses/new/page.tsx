import { requirePermission, can } from "@/lib/auth/session";
import { expenseOptions } from "@/lib/services/expenses";
import { ExpenseForm } from "@/components/expenses/ExpenseForm";

export default async function NewExpense() {
  const session = await requirePermission("expense.create");
  const o = await expenseOptions(session);
  return <ExpenseForm categories={o.categories} locations={o.locations} methods={o.methods} accounts={o.accounts} defaultLocationId={o.defaultLocationId} sym={o.sym} canPay={can(session, "expense.pay")} canAddKind={can(session, "expense.categories.manage")} salaryDue={can(session, "hrm.payroll.pay") && can(session, "expense.pay")} />;
}
