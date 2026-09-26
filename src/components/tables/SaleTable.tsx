"use client";
import { useState } from "react";
import { openSalePrint } from "@/lib/print-sale";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RowActions, type RowAction } from "@/components/ui/RowActions";
import { CancelSaleDialog, SalePaySheet } from "@/components/sales/SaleActions";
import { ShareInvoiceModal } from "@/components/sales/ShareInvoice";
import { deleteDraftAction } from "@/lib/services/sales";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { salesPage } from "@/lib/services/list-actions";
import { fmtDateTime } from "@/lib/format";

type Row = Awaited<ReturnType<typeof salesPage>>["rows"][number];
const PAY: Record<string, "green" | "amber" | "red"> = { paid: "green", partial: "amber", due: "red" };
type Can = { pay: boolean; edit: boolean; editFinal: boolean; ret: boolean; deleteDraft: boolean; cancel: boolean };

/**
 * Row actions follow Quikpair's sales list: View · Print · Collect payment (only while something is due) · Share · Edit
 * (draft, or a billed invoice inside the edit window) · Return · Delete (draft) · Cancel (the "delete" for a billed
 * invoice: stock back to its batches, the money refunded / set against other dues / kept as advance, number kept).
 */
export function SaleTable({ initial, loadMore, sort, sortLink, sym, businessName, empty, can, payment }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; businessName: string; empty: React.ReactNode; can: Can; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] } }) {
  const [payRow, setPayRow] = useState<Row | null>(null); const [shareRow, setShareRow] = useState<Row | null>(null); const [cancelRow, setCancelRow] = useState<Row | null>(null); const router = useRouter();
  const due = (r: Row) => Number(r.grandTotal) - Number(r.paidTotal);
  const actions = (r: Row): RowAction[] => {
    const final = r.status === "final", draft = r.status === "draft";
    return [
      { kind: "link", icon: "eye", title: "View", href: `/sales/${r.id}` },
      ...(final ? [{ kind: "button", icon: "print", title: r.subType === "pos" ? "Print receipt" : "Print invoice (A4)", onClick: () => openSalePrint(r.id, r.subType === "pos" ? "receipt" : "a4") } as const] : []),
      ...(final && due(r) > 0.005 && can.pay && payment ? [{ kind: "button", icon: "cash", title: "Collect payment", tone: "green", onClick: () => setPayRow(r) } as const] : []),
      ...(final ? [{ kind: "button", icon: "share", title: "Share invoice", onClick: () => setShareRow(r) } as const] : []),
      ...(draft && can.edit ? [{ kind: "link", icon: "pencil", title: "Edit draft", href: `/sales/${r.id}/edit` } as const] : []),
      ...(final && r.editable && can.editFinal ? [{ kind: "link", icon: "pencil", title: "Edit invoice", href: `/sales/${r.id}/edit` } as const] : []),
      ...(final && r.returnable && can.ret ? [{ kind: "link", icon: "returns", title: "Return items", href: `/sales/${r.id}/return`, tone: "amber" } as const] : []),
      ...(final && can.cancel ? [{ kind: "button", icon: "ban", title: "Cancel invoice", tone: "red", onClick: () => setCancelRow(r) } as const] : []),
      ...(draft && can.deleteDraft ? [{ kind: "action", icon: "trash", title: "Delete draft", tone: "red", confirm: { title: "Delete draft", message: `Delete draft #${r.id}${r.customer ? ` for ${r.customer}` : ""}? Nothing was posted, so no stock or money changes.`, label: "Delete draft" }, run: async () => { await deleteDraftAction(r.id); return { ok: true }; }, done: "Draft deleted" } as const] : []),
    ];
  };
  const cols: Col<Row>[] = [
    { key: "date", label: "Date", sort: "date", render: (r) => <span className="tabular-nums">{fmtDateTime(r.docDate)}</span> },
    { key: "no", label: "Invoice", sort: "id", render: (r) => <Link prefetch={false} href={`/sales/${r.id}`} className="font-mono font-semibold text-brand hover:underline">{r.docNo ?? `draft #${r.id}`}</Link> },
    { key: "cust", label: "Customer", sort: "customer", render: (r) => <><span className="font-medium">{r.customer}</span>{r.mobile && r.mobile !== "0000000000" && <div className="text-[11px] tabular-nums text-ink-soft">{r.mobile}</div>}</> },
    { key: "loc", label: "Location", render: (r) => r.location },
    { key: "type", label: "Channel", render: (r) => <Badge tone={r.subType === "pos" ? "blue" : "neutral"}>{r.subType === "pos" ? "🖥️ POS" : "📄 Table"}</Badge> },
    { key: "lines", label: "Items", align: "right", render: (r) => Number(r.lineCount) },
    { key: "total", label: "Total", sort: "total", align: "right", render: (r) => <span className="font-semibold">{fmt(r.grandTotal, sym)}</span> },
    { key: "paid", label: "Paid", align: "right", render: (r) => fmt(r.paidTotal, sym) },
    { key: "due", label: "Due", align: "right", render: (r) => { const d = Number(r.grandTotal) - Number(r.paidTotal); return d > 0.005 && r.status === "final" ? <span className="text-amber-700">{fmt(d, sym)}</span> : "—"; } },
    { key: "methods", label: "Paid via", render: (r) => <span className="text-ink-soft">{r.methods ?? "—"}</span> },
    { key: "status", label: "Status", render: (r) => r.status === "cancelled" ? <Badge tone="red">cancelled</Badge> : r.status === "draft" ? <Badge>draft</Badge> : <Badge tone={PAY[r.paymentStatus] ?? "neutral"}>{r.paymentStatus}</Badge> },
    { key: "by", label: "By", render: (r) => <span className="text-ink-soft">{r.by}</span> },
    { key: "act", label: "Actions", className: "act w-44 !py-0.5 text-right", render: (r) => <RowActions items={actions(r)} /> },
  ];
  return (<>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/sales/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />
    {/* outside the table: a click inside a row opens the invoice */}
    {payRow && payment && (
      <SalePaySheet id={payRow.id} docNo={payRow.docNo} due={due(payRow)} methods={payment.methods} accounts={payment.accounts} sym={sym}
        customer={payRow.customer ? { name: payRow.customer, mobile: payRow.mobile } : null}
        onClose={() => setPayRow(null)} onDone={() => { setPayRow(null); router.refresh(); }} />
    )}
    {shareRow && (
      <ShareInvoiceModal inv={{ publicId: shareRow.publicId, docNo: shareRow.docNo, customer: shareRow.customer, mobile: shareRow.mobile, total: shareRow.grandTotal, due: due(shareRow) }}
        sym={sym} businessName={businessName} onClose={() => setShareRow(null)} />
    )}
    {cancelRow && <CancelSaleDialog id={cancelRow.id} sym={sym} onClose={() => setCancelRow(null)} onDone={() => { setCancelRow(null); router.refresh(); }} />}
  </>);
}
