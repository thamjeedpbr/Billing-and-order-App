"use client";
import { useState } from "react";
import { openSalePrint } from "@/lib/print-sale";
import { useRouter } from "next/navigation";
import { RowActions, type RowAction } from "@/components/ui/RowActions";
import { CancelSaleDialog, SalePaySheet } from "@/components/sales/SaleActions";
import { ShareInvoiceModal } from "@/components/sales/ShareInvoice";
import { deleteDraftAction } from "@/lib/services/sales";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { DocCell, PartyCell, PaymentCell } from "@/components/documents/ListCells";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { salesPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof salesPage>>["rows"][number];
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
    { key: "no", label: "Invoice", sort: "date", render: (r) => <DocCell no={r.docNo ?? `Draft #${r.id}`} href={`/sales/${r.id}`} date={r.docDate} channel={r.laneId ? "lanes" : r.subType === "pos" ? "pos" : "invoice"} extra={r.by} /> },
    { key: "cust", label: "Customer", sort: "customer", render: (r) => <PartyCell name={r.customer} mobile={r.mobile} /> },
    { key: "loc", label: "Location", render: (r) => <span className="text-ink-soft">{r.location}</span> },
    { key: "total", label: "Total", sort: "total", align: "right", render: (r) => <span className="font-semibold tabular-nums">{fmt(r.grandTotal, sym)}</span> },
    { key: "pay", label: "Payment", align: "right", render: (r) => <PaymentCell total={r.grandTotal} paid={r.paidTotal} sym={sym} status={r.status} cancelledLabel={r.mergedInto ? `Merged → ${r.mergedInto}` : undefined} /> },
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
