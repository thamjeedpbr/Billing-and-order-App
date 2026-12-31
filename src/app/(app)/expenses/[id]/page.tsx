import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getExpense, expenseOptions } from "@/lib/services/expenses";
import { Badge, Card, LinkButton, RecordHeader } from "@/components/ui";
import { ExpensePayForm, CancelExpenseButton } from "@/components/expenses/ExpenseActions";
import { fmt } from "@/components/documents/money";
import { fmtDateTime, fmtDate } from "@/lib/format";

export default async function ExpenseView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("expense.view_own");
  const e = await getExpense(session, Number(id));
  if (!e) notFound();
  const o = await expenseOptions(session, e.locationId); const due = Number(e.grandTotal) - Number(e.paidTotal);
  const meta = (e.meta ?? {}) as { onCredit?: "customer" | "supplier" | "staff"; creditJournalNo?: string }; const onCredit = e.status === "cancelled" ? null : meta.onCredit ?? null; const creditJv = meta.creditJournalNo ?? null;
  return (
    <div>
      <RecordHeader backHref="/expenses" title={`${e.asset?.name ?? e.category?.name ?? "Expense"} · ${fmt(e.grandTotal, o.sym)}`} code={e.docNo ?? undefined} meta={<>{e.location?.name} · {fmtDate(e.docDate)}{e.referenceNo && ` · ref ${e.referenceNo}`}</>}
        pills={<>{e.asset && <Badge tone="blue">asset</Badge>}{e.status === "cancelled" ? <Badge tone="red">cancelled</Badge> : onCredit && onCredit !== "staff" ? <Badge tone="amber">on credit</Badge> : <Badge tone={e.paymentStatus === "paid" ? "green" : e.paymentStatus === "partial" ? "amber" : "red"}>{e.paymentStatus}</Badge>}</>}
        actions={e.status !== "cancelled" ? <>{can(session, "expense.update") && <LinkButton href={`/expenses/${e.id}/edit`} hotkey="F2">Edit</LinkButton>}{can(session, "expense.pay") && <ExpensePayForm id={e.id} docNo={e.docNo} due={due} methods={o.methods} accounts={o.accounts} sym={o.sym} />}{can(session, "expense.cancel") && <CancelExpenseButton id={e.id} />}</> : undefined} />
      <div className="grid gap-3 lg:grid-cols-2">
        <Card><h2>Details</h2><dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]"><dt className="text-ink-soft">Amount</dt><dd className="tabular-nums">{fmt(Number(e.grandTotal) - Number(e.taxAmount), o.sym)}</dd><dt className="text-ink-soft">Tax</dt><dd className="tabular-nums">{fmt(e.taxAmount, o.sym)}</dd><dt className="text-ink-soft">Total</dt><dd className="font-semibold tabular-nums">{fmt(e.grandTotal, o.sym)}</dd><dt className="text-ink-soft">Paid</dt><dd className="tabular-nums">{fmt(e.paidTotal, o.sym)}</dd><dt className="text-ink-soft">Paid to</dt><dd>{e.contact ? <a href={`/contacts/${e.contact.id}`} className="text-brand hover:underline">{e.contact.displayName}</a> : "—"}{e.contact && e.contact.kind !== "supplier" && <span className="ml-1.5"><Badge tone={e.contact.kind === "customer" ? "green" : "amber"}>{e.contact.kind === "customer" ? "customer" : "customer & supplier"}</Badge></span>}</dd><dt className="text-ink-soft">For (staff)</dt><dd>{e.forUserName ?? "—"}</dd><dt className="text-ink-soft">Notes</dt><dd className="whitespace-pre-wrap">{e.notes ?? "—"}</dd><dt className="text-ink-soft">Created by</dt><dd>{e.createdByName} · {fmtDateTime(e.createdAt)}</dd></dl></Card>
        <Card><h2>Payments</h2>{onCredit && <p className="mb-1.5 text-[12.5px]">On credit — {onCredit === "staff" ? <>owed to {e.forUserName ?? "the staff member"} (staff ledger); clears when they are paid.</> : <>put on {e.contact?.displayName ?? "the contact"}&apos;s account{creditJv ? ` (journal ${creditJv})` : ""}{onCredit === "customer" ? ", off what they owe" : ""}.</>}</p>}{e.payments.length === 0 ? (onCredit && onCredit !== "staff" ? null : <p className="text-[12.5px] text-ink-soft">Unpaid.</p>) : <ul className="divide-y divide-line-soft text-[12.5px]">{e.payments.map((x) => <li key={x.p.id} className="flex gap-2 py-1.5"><span className="tabular-nums text-ink-soft">{fmtDate(x.p.paidAt)}</span><span className="flex-1">{x.method}{x.account ? ` · ${x.account}` : ""}{x.p.referenceNo ? ` · ${x.p.referenceNo}` : ""}</span><span className="font-semibold tabular-nums">{fmt(x.amount, o.sym)}</span></li>)}</ul>}</Card>
      </div>
    </div>
  );
}
