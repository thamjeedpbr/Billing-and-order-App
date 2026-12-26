import { notFound, redirect } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { assetOptions, getExpense, expenseOptions } from "@/lib/services/expenses";
import { lookupOne } from "@/lib/services/lookups";
import { ExpenseForm } from "@/components/expenses/ExpenseForm";

export default async function EditExpense({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("expense.update");
  const e = await getExpense(session, Number(id));
  if (!e) notFound();
  if (e.status === "cancelled") redirect(`/expenses/${e.id}`);
  const [o, contact, forUser] = await Promise.all([expenseOptions(session), lookupOne("contacts", e.contactId), lookupOne("users", e.expenseForUserId)]);
  // a category that has since been deactivated still shows as the saved value
  const categories = e.assetLedgerId != null ? await assetOptions(session) : e.category && !o.categories.some((c) => c.id === e.category!.id) ? [...o.categories, { id: e.category.id, name: e.category.name }] : o.categories;
  return (
    <ExpenseForm asset={e.assetLedgerId != null}
      initial={{
        id: e.id, docNo: e.docNo, expenseCategoryId: e.assetLedgerId ?? e.expenseCategoryId, locationId: e.locationId, docDate: e.docDate.toISOString().slice(0, 10),
        amount: String(Number(e.grandTotal) - Number(e.taxAmount)), taxAmount: e.taxAmount, paidTotal: e.paidTotal, contact, forUser, referenceNo: e.referenceNo, notes: e.notes,
      }}
      categories={categories} locations={o.locations} methods={o.methods} accounts={o.accounts} defaultLocationId={o.defaultLocationId} sym={o.sym} canPay={can(session, "expense.pay")}
    />
  );
}
