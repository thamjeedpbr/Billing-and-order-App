"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { purchasesPage } from "@/lib/services/list-actions";
import { fmtDate } from "@/lib/format";

type Row = Awaited<ReturnType<typeof purchasesPage>>["rows"][number];
const STATUS_TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { ordered: "blue", partially_received: "amber", received: "green", cancelled: "red", pending: "neutral" };
const PAY_TONE: Record<string, "green" | "amber" | "red"> = { paid: "green", partial: "amber", due: "red" };

export function PurchaseTable({ initial, loadMore, sort, sortLink, sym, canReceive, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; canReceive: boolean; empty: React.ReactNode }) {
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
    { key: "act", label: "", className: "w-24 !py-0.5 text-right", render: (r) => (r.status === "ordered" || r.status === "partially_received") && canReceive ? <Link prefetch={false} href={`/purchases/${r.id}/receive`} className="rounded px-2 py-1 text-[12px] font-semibold text-accent hover:bg-green-50">Receive</Link> : null },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/purchases/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
