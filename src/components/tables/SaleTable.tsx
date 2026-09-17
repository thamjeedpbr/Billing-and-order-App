"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { salesPage } from "@/lib/services/list-actions";
import { fmtDateTime } from "@/lib/format";

type Row = Awaited<ReturnType<typeof salesPage>>["rows"][number];
const PAY: Record<string, "green" | "amber" | "red"> = { paid: "green", partial: "amber", due: "red" };
export function SaleTable({ initial, loadMore, sort, sortLink, sym, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; empty: React.ReactNode }) {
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
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/sales/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
