import { requirePermission, can } from "@/lib/auth/session";
import { assetOptions, expenseOptions } from "@/lib/services/expenses";
import { ExpenseForm } from "@/components/expenses/ExpenseForm";

/** Buy a shop asset (modules/expenses.md §Buying an asset). Its own path: a link to /expenses/new opens the quick expense window. */
export default async function BuyAsset() {
  const session = await requirePermission("expense.create");
  const [o, assets] = await Promise.all([expenseOptions(session), assetOptions(session)]);
  return <ExpenseForm asset categories={assets} locations={o.locations} methods={o.methods} accounts={o.accounts} defaultLocationId={o.defaultLocationId} sym={o.sym} canPay={can(session, "expense.pay")} canAddKind={can(session, "account.chart.manage")} />;
}
