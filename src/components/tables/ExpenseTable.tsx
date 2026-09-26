"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RowActions } from "@/components/ui/RowActions";
import { ExpensePaySheet } from "@/components/expenses/ExpenseActions";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { expensesPage } from "@/lib/services/list-actions";
import { fmtDate } from "@/lib/format";

type Row = Awaited<ReturnType<typeof expensesPage>>["rows"][number];
/** Row actions follow Quikpair's expense list: View · Pay (only while something is due) — pay opens the sheet here. */
export function ExpenseTable({ initial, loadMore, sym, empty, payment, canEdit }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; empty: React.ReactNode; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] }; canEdit?: boolean }) {
  const [payRow, setPayRow] = useState<Row | null>(null); const router = useRouter();
  const due = (r: Row) => Number(r.d.grandTotal) - Number(r.d.paidTotal);
  const cols: Col<Row>[] = [
    { key: "date", label: "Date", render: (r) => <span className="tabular-nums">{fmtDate(r.d.docDate)}</span> },
    { key: "no", label: "No.", render: (r) => <Link prefetch={false} href={`/expenses/${r.d.id}`} className="font-mono font-semibold text-brand hover:underline">{r.d.docNo}</Link> },
    { key: "cat", label: "Category", render: (r) => <span className="font-medium">{r.category ?? "—"}</span> },
    { key: "who", label: "Paid to", render: (r) => r.contact ? <span className="inline-flex items-center gap-1.5">{r.contact}{r.contactKind === "customer" && <Badge tone="green">customer</Badge>}</span> : <span className="text-ink-soft">—</span> },
    { key: "for", label: "For (staff)", render: (r) => r.forUser ?? <span className="text-ink-soft">—</span> },
    { key: "loc", label: "Location", render: (r) => r.location },
    { key: "ref", label: "Reference", render: (r) => <span className="text-ink-soft">{r.d.referenceNo ?? "—"}</span> },
    { key: "notes", label: "Notes", className: "max-w-64 truncate", render: (r) => <span className="text-ink-soft">{r.d.notes ?? ""}</span> },
    { key: "amt", label: "Amount", align: "right", render: (r) => <span className="font-semibold">{fmt(r.d.grandTotal, sym)}</span> },
    { key: "paid", label: "Paid", align: "right", render: (r) => fmt(r.d.paidTotal, sym) },
    { key: "status", label: "Status", render: (r) => r.d.status === "cancelled" ? <Badge tone="red">cancelled</Badge> : <Badge tone={r.d.paymentStatus === "paid" ? "green" : r.d.paymentStatus === "partial" ? "amber" : "red"}>{r.d.paymentStatus}</Badge> },
    { key: "by", label: "By", render: (r) => <span className="text-ink-soft">{r.by}</span> },
    { key: "act", label: "Actions", className: "act w-24 !py-0.5 text-right", render: (r) => <RowActions items={[
      { kind: "link", icon: "eye", title: "View", href: `/expenses/${r.d.id}` },
      ...(canEdit && r.d.status !== "cancelled" ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/expenses/${r.d.id}/edit` } as const] : []),
      ...(r.d.status !== "cancelled" && due(r) > 0.005 && payment ? [{ kind: "button", icon: "cash", title: "Pay", tone: "green", onClick: () => setPayRow(r) } as const] : []),
    ]} /> },
  ];
  return (<>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.d.id} rowHref={(r) => `/expenses/${r.d.id}`} empty={empty} />
    {payRow && payment && (
      <ExpensePaySheet id={payRow.d.id} docNo={payRow.d.docNo} due={due(payRow)} methods={payment.methods} accounts={payment.accounts} sym={sym}
        onClose={() => setPayRow(null)} onDone={() => { setPayRow(null); router.refresh(); }} />
    )}
  </>);
}
