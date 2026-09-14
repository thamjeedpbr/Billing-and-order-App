import { requirePermission, can } from "@/lib/auth/session";
import { expenseOptions } from "@/lib/services/expenses";
import { ExpenseForm } from "@/components/expenses/ExpenseForm";

export default async function NewExpense() {
  const session = await requirePermission("expense.create");
  const o = await expenseOptions(session);
  return <ExpenseForm {...o} canPay={can(session, "expense.pay")} />;
}
