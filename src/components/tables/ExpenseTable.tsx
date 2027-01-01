"use client";
import { payChoices } from "@/lib/payments/branch-accounts";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { RowActions } from "@/components/ui/RowActions";
import { ExpensePaySheet } from "@/components/expenses/ExpenseActions";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { expensesPage } from "@/lib/services/list-actions";
import { DocCell, PaymentCell } from "@/components/documents/ListCells";

type Row = Awaited<ReturnType<typeof expensesPage>>["rows"][number];
/** Row actions follow Quikpair's expense list: View · Pay (only while something is due) — pay opens the sheet here. */
export function ExpenseTable({ initial, loadMore, sym, empty, payment, canEdit }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; empty: React.ReactNode; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] }; canEdit?: boolean }) {
  const [payRow, setPayRow] = useState<Row | null>(null); const router = useRouter();
  const due = (r: Row) => Number(r.d.grandTotal) - Number(r.d.paidTotal);
  const cols: Col<Row>[] = [
    { key: "no", label: "Expense", render: (r) => <DocCell inline no={r.d.docNo ?? `#${r.d.id}`} href={`/expenses/${r.d.id}`} date={r.d.docDate} withTime={false} extra={[r.d.referenceNo ? `Ref ${r.d.referenceNo}` : null, r.by && `by ${r.by}`].filter(Boolean).join(" · ") || null} /> },
    { key: "cat", label: "Category", render: (r) => (<div className="flex min-w-0 max-w-80 items-center gap-2 whitespace-nowrap" title={r.d.notes ?? undefined}>
      <span className="font-medium">{r.category ?? <span className="text-ink-soft">—</span>}</span>{r.d.assetLedgerId != null && <Badge tone="blue">asset</Badge>}
      {r.d.notes && <span className="truncate text-[12.5px] text-ink-soft">{r.d.notes}</span>}
    </div>) },
    { key: "who", label: "Paid to", render: (r) => {
      const phone = r.contactMobile && r.contactMobile !== "0000000000" ? r.contactMobile : null;
      return (<div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
        <span className={r.contact ? "font-medium" : "text-ink-soft"}>{r.contact ?? "—"}</span>{r.contactKind === "customer" && <Badge tone="green">customer</Badge>}
        {(phone || r.forUser) && <span className="ml-1 text-[12.5px] text-ink-soft">{phone && <a href={`tel:${phone}`} className="tabular-nums hover:text-brand">{phone}</a>}{phone && r.forUser && " · "}{r.forUser && <>for {r.forUser}</>}</span>}
      </div>);
    } },
    { key: "loc", label: "Location", render: (r) => <span className="text-ink-soft">{r.location}</span> },
    { key: "amt", label: "Amount", align: "right", render: (r) => <span className={r.d.status === "cancelled" ? "tabular-nums text-ink-soft line-through" : "font-semibold tabular-nums"}>{fmt(r.d.grandTotal, sym)}</span> },
    { key: "pay", label: "Payment", align: "right", render: (r) => <PaymentCell total={r.d.grandTotal} paid={r.d.paidTotal} sym={sym} kind="purchase" status={r.d.status === "cancelled" ? "cancelled" : undefined} /> },
    { key: "act", label: "Actions", className: "act w-24 !py-0.5 text-right", render: (r) => <RowActions items={[
      { kind: "link", icon: "eye", title: "View", href: `/expenses/${r.d.id}` },
      ...(canEdit && r.d.status !== "cancelled" ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/expenses/${r.d.id}/edit`, rowKey: "e" } as const] : []),
      ...(r.d.status !== "cancelled" && due(r) > 0.005 && payment ? [{ kind: "button", icon: "cash", title: "Pay", tone: "green", onClick: () => setPayRow(r), rowKey: "p" } as const] : []),
    ]} /> },
  ];
  return (<>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.d.id} rowHref={(r) => `/expenses/${r.d.id}`} empty={empty}
      keys={{ hints: [...(payment ? [["P", "pay"] as [string, string]] : []), ...(canEdit ? [["E", "edit"] as [string, string]] : [])] }} />
    {payRow && payment && (
      <ExpensePaySheet id={payRow.d.id} docNo={payRow.d.docNo} due={due(payRow)} {...payChoices(payment.methods, payment.accounts, payRow.d.locationId)} sym={sym}
        onClose={() => setPayRow(null)} onDone={() => { setPayRow(null); router.refresh(); }} />
    )}
  </>);
}
