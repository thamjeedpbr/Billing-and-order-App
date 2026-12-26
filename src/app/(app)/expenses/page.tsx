import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { listExpenses, expenseOptions } from "@/lib/services/expenses";
import { expensesPage } from "@/lib/services/list-actions";
import { Button, EmptyState, LinkButton, PageHeader, SearchBox, Segmented, Select, Stat, StatsSkeleton, TableSkeleton, Toolbar, Input } from "@/components/ui";
import { ExpenseTable } from "@/components/tables/ExpenseTable";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { linker, str, num } from "@/lib/list-params";
import { lookupOne } from "@/lib/services/lookups";
import { ExpenseFilterPickers } from "@/components/expenses/ExpenseFilters";
import { SalaryDueButton } from "@/components/hrm/SalaryDue";

export default async function ExpensesPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("expense.view_own");
  const sp = await searchParams;
  const q = str(sp, "q"), status = str(sp, "status", "all"), cat = num(sp, "cat"), from = str(sp, "from"), to = str(sp, "to"), contact = num(sp, "contact"), user = num(sp, "user");
  const params = { search: q, status, categoryId: cat, contactId: contact, userId: user, from, to };
  const link = linker("/expenses", { q, status, cat, contact, user, from, to }, { status: "all" });
  return (
    <div>
      <PageHeader title="Expenses" actions={<>{can(session, "expense.categories.manage") && <LinkButton href="/settings/expense-categories">Categories</LinkButton>}{can(session, "hrm.payroll.pay") && can(session, "expense.pay") && <SalaryDueSlot session={session} />}{can(session, "expense.create") && <LinkButton href="/expenses/buy-asset">Buy an asset</LinkButton>}{can(session, "expense.create") && <LinkButton href="/expenses/new" variant="primary" hotkey="F2" data-hotkey="new">New expense</LinkButton>}</>} />
      <Suspense key={"k" + JSON.stringify(params)} fallback={<><StatsSkeleton slim /><div className="mb-2 h-[38px] rounded-md bg-line-soft/60" /><TableSkeleton cols={7} /></>}>
        <Body session={session} params={params} q={q} status={status} cat={cat} contact={contact} user={user} from={from} to={to} link={link} />
      </Suspense>
    </div>
  );
}
async function Body({ session, params, q, status, cat, contact, user, from, to, link }: { session: Session; params: Parameters<typeof listExpenses>[1]; q: string; status: string; cat: number | null; contact: number | null; user: number | null; from: string; to: string; link: (p: Record<string, string | number | null | undefined>) => string }) {
  const [o, list, contactOpt, userOpt] = await Promise.all([expenseOptions(session), listExpenses(session, { ...params, page: 1 }), lookupOne("contacts", contact), lookupOne("users", user)]);
  return (<>
    <div className="stat-strip mb-2 grid grid-cols-3 gap-2"><Stat slim label="This month" value={fmt(list.kpi.month, o.sym)} /><Stat slim label="Shown here" value={fmt(list.kpi.total, o.sym)} hint="with these filters" /><Stat slim label="Not paid yet" value={fmt(list.kpi.due, o.sym)} tone="amber" href={link({ status: "due" })} /></div>
    <Toolbar>
      <form className="flex flex-wrap gap-1.5"><SearchBox defaultValue={q} placeholder="Search no., reference, notes, paid to…" className="w-64" hidden={{ status: status !== "all" ? status : undefined }} /><Select name="cat" defaultValue={cat ?? ""} className="!w-44"><option value="">All categories</option>{o.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select><ExpenseFilterPickers contact={contactOpt} user={userOpt} /><Input type="date" name="from" defaultValue={from} className="!w-36" /><Input type="date" name="to" defaultValue={to} className="!w-36" /><Button type="submit" variant="secondary">Find</Button>{(q || cat || contact || user || from || to) && <LinkButton href="/expenses" variant="ghost">Clear</LinkButton>}</form>
      <span className="ml-auto" />
      <Segmented value={status} href={(v) => link({ status: v })} options={[{ value: "all", label: "All" }, { value: "due", label: "Unpaid", tone: "amber" }, { value: "paid", label: "Paid", tone: "green" }, { value: "asset", label: "Assets" }, { value: "cancelled", label: "Cancelled", tone: "red" }]} />
    </Toolbar>
    <ExpenseTable initial={list} loadMore={expensesPage.bind(null, params)} sym={o.sym} payment={can(session, "expense.pay") ? { methods: o.methods, accounts: o.accounts } : undefined} canEdit={can(session, "expense.update")} empty={<EmptyState title="No expenses" action={can(session, "expense.create") ? <LinkButton href="/expenses/new" variant="primary">Record an expense</LinkButton> : undefined} />} />
  </>);
}

async function SalaryDueSlot({ session }: { session: Session }) {
  const o = await expenseOptions(session);
  return <SalaryDueButton opts={{ methods: o.methods, accounts: o.accounts, locations: o.locations, defaultLocationId: o.defaultLocationId, sym: o.sym }} />;
}
