"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import { fmtDateTime, qty } from "@/lib/format";
import type { stockHistoryPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof stockHistoryPage>>["rows"][number];

const DOC_HREF: Record<string, (id: number) => string> = { purchase: (id) => `/purchases/${id}`, stock_adjustment: (id) => `/inventory/adjustments/${id}`, opening_stock: (id) => `/inventory/adjustments/${id}`, stock_transfer: (id) => `/inventory/transfers/${id}` };
const TYPE_TONE: Record<string, "green" | "red" | "blue" | "amber" | "neutral"> = { purchase: "green", opening: "green", adjustment_in: "green", transfer_in: "green", sale_return: "green", sale: "red", adjustment_out: "red", transfer_out: "amber", purchase_return: "red" };

/** One variation's stock ledger, newest first; Balance is the running total after each movement. */
export function StockHistoryTable({ initial, loadMore, unit, sym }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; unit: string; sym: string }) {
  const cols: Col<Row>[] = [
    { key: "when", label: "When", className: "tabular-nums", render: (r) => fmtDateTime(r.m.movedAt) },
    { key: "type", label: "Type", render: (r) => <Badge tone={TYPE_TONE[r.m.type] ?? "neutral"}>{r.m.type.replace("_", " ")}</Badge> },
    { key: "doc", label: "Document", render: (r) => { const href = r.docType && r.m.documentId ? DOC_HREF[r.docType]?.(r.m.documentId) : null; return href ? <Link prefetch={false} href={href} className="font-mono text-brand hover:underline">{r.docNo}</Link> : <span className="font-mono">{r.docNo ?? "—"}</span>; } },
    { key: "loc", label: "Location", render: (r) => r.location },
    { key: "lot", label: "Batch", className: "font-mono text-[12px]", render: (r) => r.lot ?? "—" },
    { key: "in", label: "In", align: "right", render: (r) => { const q = Number(r.m.quantity); return q > 0 ? <span className="text-green-700">{qty(q)}</span> : ""; } },
    { key: "out", label: "Out", align: "right", render: (r) => { const q = Number(r.m.quantity); return q < 0 ? <span className="text-red-700">{qty(-q)}</span> : ""; } },
    { key: "cost", label: "Unit cost", align: "right", render: (r) => <span className="text-ink-soft">{r.m.unitCost ? fmt(r.m.unitCost, sym) : "—"}</span> },
    { key: "bal", label: "Balance", align: "right", render: (r) => <span className="font-semibold">{qty(r.balance)} {unit}</span> },
    { key: "by", label: "By", className: "text-ink-soft", render: (r) => r.by },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.m.id} empty={<div className="py-8 text-center text-ink-soft">No movements yet.</div>} />;
}
