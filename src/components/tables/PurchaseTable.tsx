"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RowActions, type RowAction } from "@/components/ui/RowActions";
import { PurchasePaySheet } from "@/components/purchases/PaymentForm";
import { changePurchaseStatus } from "@/lib/services/purchases";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { purchasesPage } from "@/lib/services/list-actions";
import { fmtDate } from "@/lib/format";

type Row = Awaited<ReturnType<typeof purchasesPage>>["rows"][number];
const STATUS_TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { ordered: "blue", partially_received: "amber", received: "green", cancelled: "red", pending: "neutral" };
const PAY_TONE: Record<string, "green" | "amber" | "red"> = { paid: "green", partial: "amber", due: "red" };

type Can = { edit: boolean; pay: boolean; receive: boolean; ret: boolean; cancel: boolean };

/**
 * Row actions follow Quikpair's purchase list: View · Edit (still ordered) · Pay (only while something is due) · Receive
 * goods (open orders) · Return (received goods left to send back) · Cancel (still ordered — purchases are cancelled, not
 * deleted). Pay opens the payment sheet right here; Receive goes to the receive screen (batches, expiry, landed cost).
 */
export function PurchaseTable({ initial, loadMore, sort, sortLink, sym, can, payment, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; can: Can; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] }; empty: React.ReactNode }) {
  const [payRow, setPayRow] = useState<Row | null>(null); const router = useRouter();
  const due = (r: Row) => Number(r.grandTotal) - Number(r.paidTotal);
  const actions = (r: Row): RowAction[] => {
    const ordered = r.status === "ordered", open = ordered || r.status === "partially_received", received = r.status === "received" || r.status === "partially_received";
    return [
      { kind: "link", icon: "eye", title: "View", href: `/purchases/${r.id}` },
      ...(ordered && can.edit ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/purchases/${r.id}/edit` } as const] : []),
      ...(r.status !== "cancelled" && due(r) > 0.005 && can.pay && payment ? [{ kind: "button", icon: "cash", title: "Pay supplier", tone: "green", onClick: () => setPayRow(r) } as const] : []),
      ...(open && can.receive ? [{ kind: "link", icon: "check", title: "Receive goods", href: `/purchases/${r.id}/receive`, tone: "green" } as const] : []),
      ...(received && r.returnable && can.ret ? [{ kind: "link", icon: "returns", title: "Return to supplier", href: `/purchases/${r.id}/return`, tone: "amber" } as const] : []),
      ...(ordered && can.cancel ? [{ kind: "action", icon: "ban", title: "Cancel purchase", tone: "red", confirm: { title: "Cancel purchase", message: `Cancel ${r.docNo ?? `purchase #${r.id}`}${r.supplier ? ` from ${r.supplier}` : ""}? Nothing has been received yet. Payments must be removed first.`, label: "Cancel purchase" }, run: () => changePurchaseStatus({ id: r.id, to: "cancelled", reason: null }), done: "Purchase cancelled" } as const] : []),
    ];
  };
  const cols: Col<Row>[] = [
    { key: "date", label: "Date", sort: "date", render: (r) => <span className="tabular-nums">{fmtDate(r.docDate)}</span> },
    { key: "no", label: "No.", sort: "id", render: (r) => <Link prefetch={false} href={`/purchases/${r.id}`} className="font-mono font-semibold text-brand hover:underline">{r.docNo}</Link> },
    { key: "supplier", label: "Supplier", sort: "supplier", render: (r) => <span className="font-medium">{r.supplier}</span> },
    { key: "loc", label: "Location", render: (r) => r.location },
    { key: "ref", label: "Reference", render: (r) => <span className="text-ink-soft">{r.referenceNo ?? "—"}</span> },
    { key: "lines", label: "Lines", align: "right", render: (r) => Number(r.lineCount) },
    { key: "status", label: "Status", render: (r) => <Badge tone={STATUS_TONE[r.status] ?? "neutral"}>{r.status.replace("_", " ")}</Badge> },
    { key: "exp", label: "Expected", render: (r) => <span className="tabular-nums text-ink-soft">{r.expectedAt ? fmtDate(r.expectedAt) : "—"}</span> },
    { key: "total", label: "Total", sort: "total", align: "right", render: (r) => <span className="font-semibold">{fmt(r.grandTotal, sym)}</span> },
    { key: "paid", label: "Paid", align: "right", render: (r) => fmt(r.paidTotal, sym) },
    { key: "due", label: "Due", align: "right", render: (r) => { const due = Number(r.grandTotal) - Number(r.paidTotal); return due > 0 ? <span className="text-amber-700">{fmt(due, sym)}</span> : "—"; } },
    { key: "pay", label: "Payment", render: (r) => <Badge tone={PAY_TONE[r.paymentStatus] ?? "neutral"}>{r.paymentStatus}</Badge> },
    { key: "act", label: "Actions", className: "act w-44 !py-0.5 text-right", render: (r) => <RowActions items={actions(r)} /> },
  ];
  return (<>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/purchases/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />
    {/* outside the table: a click inside a row opens the purchase */}
    {payRow && payment && (
      <PurchasePaySheet id={payRow.id} docNo={payRow.docNo} supplier={payRow.supplier} due={due(payRow)} methods={payment.methods} accounts={payment.accounts} sym={sym}
        onClose={() => setPayRow(null)} onDone={() => { setPayRow(null); router.refresh(); }} />
    )}
  </>);
}
