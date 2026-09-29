"use client";
import { useState } from "react";
import { openSalePrint } from "@/lib/print-sale";
import { useRouter } from "next/navigation";
import { RowActions, type RowAction } from "@/components/ui/RowActions";
import { CancelSaleDialog, SalePaySheet } from "@/components/sales/SaleActions";
import { ShareInvoiceModal } from "@/components/sales/ShareInvoice";
import { MergeSelectedDialog } from "@/components/sales/MergeInvoices";
import { deleteDraftAction } from "@/lib/services/sales";
import type { PaymentAccountOption, PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import { DocCell, PartyCell, PaymentCell } from "@/components/documents/ListCells";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { salesPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof salesPage>>["rows"][number];
type Can = { pay: boolean; edit: boolean; editFinal: boolean; ret: boolean; deleteDraft: boolean; cancel: boolean; merge?: boolean };

/**
 * Row actions follow Quikpair's sales list: View · Print · Collect payment (only while something is due) · Share · Edit
 * (draft, or a billed invoice inside the edit window) · Return · Delete (draft) · Cancel (the "delete" for a billed
 * invoice: stock back to its batches, the money refunded / set against other dues / kept as advance, number kept).
 */
export function SaleTable({ initial, loadMore, sort, sortLink, sym, businessName, empty, can, payment }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; businessName: string; empty: React.ReactNode; can: Can; payment?: { methods: PaymentMethodOption[]; accounts: PaymentAccountOption[] } }) {
  const [payRow, setPayRow] = useState<Row | null>(null); const [shareRow, setShareRow] = useState<Row | null>(null); const [cancelRow, setCancelRow] = useState<Row | null>(null); const router = useRouter();
  const due = (r: Row) => Number(r.grandTotal) - Number(r.paidTotal);
  // Merge tick boxes: one customer's billed invoices at one location / trip (the server re-checks returns, delivery, dates).
  const [picked, setPicked] = useState<Map<number, Row>>(new Map());
  const [merging, setMerging] = useState(false);
  const first = picked.values().next().value as Row | undefined;
  const whyNot = (r: Row): string | null => {
    if (r.status !== "final") return "Only billed invoices can be merged";
    if (r.walkIn || !r.contactId) return "Walk-in bill — set the customer on it first";
    if (first && !picked.has(r.id)) {
      if (r.contactId !== first.contactId) return `Different customer — you picked ${first.customer ?? "another customer"}'s invoices`;
      if (r.locationId !== first.locationId) return "Billed at another location";
      if ((r.tripId ?? null) !== (first.tripId ?? null)) return "Billed on a different trip";
    }
    return null;
  };
  const togglePick = (r: Row) => setPicked((m) => { const n = new Map(m); if (n.has(r.id)) n.delete(r.id); else n.set(r.id, r); return n; });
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
  const pickCol: Col<Row>[] = can.merge ? [{ key: "pick", label: <span className="sr-only">Select to merge</span>, className: "w-8 !pr-0", render: (r) => {
    const why = whyNot(r);
    return <input type="checkbox" checked={picked.has(r.id)} disabled={!!why && !picked.has(r.id)} onChange={() => togglePick(r)} title={why ?? "Select to merge"}
      aria-label={`Select ${r.docNo ?? r.id} to merge`} className="h-4 w-4 cursor-pointer accent-[var(--brand)] disabled:cursor-not-allowed disabled:opacity-30" />;
  } }] : [];
  const cols: Col<Row>[] = [
    ...pickCol,
    { key: "no", label: "Invoice", sort: "date", render: (r) => <DocCell no={r.docNo ?? `Draft #${r.id}`} href={`/sales/${r.id}`} date={r.docDate} channel={r.laneId ? "lanes" : r.subType === "pos" ? "pos" : "invoice"} extra={r.by} /> },
    { key: "cust", label: "Customer", sort: "customer", render: (r) => <PartyCell name={r.customer} mobile={r.mobile} /> },
    { key: "loc", label: "Location", render: (r) => <span className="text-ink-soft">{r.location}</span> },
    { key: "total", label: "Total", sort: "total", align: "right", render: (r) => <span className="font-semibold tabular-nums">{fmt(r.grandTotal, sym)}</span> },
    { key: "pay", label: "Payment", align: "right", render: (r) => <PaymentCell total={r.grandTotal} paid={r.paidTotal} sym={sym} status={r.status} cancelledLabel={r.mergedInto ? `Merged → ${r.mergedInto}` : undefined} /> },
    { key: "act", label: "Actions", className: "act w-44 !py-0.5 text-right", render: (r) => <RowActions items={actions(r)} /> },
  ];
  return (<>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/sales/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} selected={(r) => picked.has(r.id)} />
    {picked.size > 0 && (
      <div className="fixed bottom-9 left-1/2 z-40 flex -translate-x-1/2 animate-[pop_.12s_ease-out] items-center gap-3 rounded-xl border border-line bg-white py-2 pr-2 pl-4 shadow-[0_12px_32px_rgba(16,24,40,.22)]">
        <span className="text-[13px]"><b>{picked.size}</b> invoice{picked.size > 1 ? "s" : ""} · <span className="font-medium">{first?.customer}</span> · <span className="tabular-nums">{fmt([...picked.values()].reduce((a, r) => a + Number(r.grandTotal), 0), sym)}</span></span>
        <button type="button" onClick={() => setPicked(new Map())} className="rounded-md px-2 py-1 text-[12.5px] text-ink-soft hover:bg-zebra hover:text-ink">Clear</button>
        <button type="button" disabled={picked.size < 2} onClick={() => setMerging(true)} title={picked.size < 2 ? "Tick at least 2 invoices of the same customer" : undefined}
          className="rounded-md bg-brand px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-brand-2 disabled:cursor-not-allowed disabled:opacity-50">Merge…</button>
      </div>
    )}
    {merging && <MergeSelectedDialog sym={sym} picks={[...picked.values()]} onClose={() => setMerging(false)} onDone={() => { setMerging(false); setPicked(new Map()); router.refresh(); }} />}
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
