import { requirePermission, can } from "@/lib/auth/session";
import { listExpenses, expenseOptions } from "@/lib/services/expenses";
import { expensesPage } from "@/lib/services/list-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Select, Stat, Toolbar, Input } from "@/components/ui";
import { ExpenseTable } from "@/components/tables/ExpenseTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, str, num } from "@/lib/list-params";

export default async function ExpensesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("expense.view_own");
  const sp = await searchParams; const o = await expenseOptions(session);
  const q = str(sp, "q"), status = str(sp, "status", "all"), cat = num(sp, "cat"), from = str(sp, "from"), to = str(sp, "to");
  const params = { search: q, status, categoryId: cat, from, to };
  const list = await listExpenses(session, { ...params, page: 1 });
  const link = linker("/expenses", { q, status, cat, from, to }, { status: "all" });
  return (
    <div>
      <PageHeader title="Expenses" subtitle={`${list.total} records`} actions={<><LinkButton href="/settings/expense-categories">Categories</LinkButton>{can(session, "expense.create") && <LinkButton href="/expenses/new" variant="primary" hotkey="F2" data-hotkey="new">New expense</LinkButton>}</>} />
      <div className="mb-3 grid grid-cols-3 gap-3"><Stat label="This month" value={fmt(list.kpi.month, o.sym)} tone="red" /><Stat label="Filtered total" value={fmt(list.kpi.total, o.sym)} /><Stat label="Unpaid" value={fmt(list.kpi.due, o.sym)} tone="amber" href={link({ status: "due" })} /></div>
      <Toolbar>
        <form className="flex flex-wrap gap-1.5"><SearchBox defaultValue={q} placeholder="Search no., reference, notes…" className="w-64" hidden={{ status: status !== "all" ? status : undefined }} /><Select name="cat" defaultValue={cat ?? ""} className="!w-44"><option value="">All categories</option>{o.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select><Input type="date" name="from" defaultValue={from} className="!w-36" /><Input type="date" name="to" defaultValue={to} className="!w-36" /><Button type="submit" variant="secondary">Find</Button>{(q || cat || from || to) && <LinkButton href="/expenses" variant="ghost">Clear</LinkButton>}</form>
        <span className="ml-auto" />
        <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "all", label: "All" }, { value: "due", label: "Unpaid", tone: "amber" }, { value: "paid", label: "Paid", tone: "green" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
      </Toolbar>
      <ExpenseTable initial={list} loadMore={expensesPage.bind(null, params)} sym={o.sym} empty={<EmptyState title="No expenses" action={can(session, "expense.create") ? <LinkButton href="/expenses/new" variant="primary">Record an expense</LinkButton> : undefined} />} />
    </div>
  );
}
