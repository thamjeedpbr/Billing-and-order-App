"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { expensesPage } from "@/lib/services/list-actions";
import { fmtDate } from "@/lib/format";

type Row = Awaited<ReturnType<typeof expensesPage>>["rows"][number];
export function ExpenseTable({ initial, loadMore, sym, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; empty: React.ReactNode }) {
  const cols: Col<Row>[] = [
    { key: "date", label: "Date", render: (r) => <span className="tabular-nums">{fmtDate(r.d.docDate)}</span> },
    { key: "no", label: "No.", render: (r) => <Link prefetch={false} href={`/expenses/${r.d.id}`} className="font-mono font-semibold text-brand hover:underline">{r.d.docNo}</Link> },
    { key: "cat", label: "Category", render: (r) => <span className="font-medium">{r.category ?? "—"}</span> },
    { key: "who", label: "Paid to / for", render: (r) => r.contact ?? r.forUser ?? "—" },
    { key: "loc", label: "Location", render: (r) => r.location },
    { key: "ref", label: "Reference", render: (r) => <span className="text-ink-soft">{r.d.referenceNo ?? "—"}</span> },
    { key: "notes", label: "Notes", className: "max-w-64 truncate", render: (r) => <span className="text-ink-soft">{r.d.notes ?? ""}</span> },
    { key: "amt", label: "Amount", align: "right", render: (r) => <span className="font-semibold">{fmt(r.d.grandTotal, sym)}</span> },
    { key: "paid", label: "Paid", align: "right", render: (r) => fmt(r.d.paidTotal, sym) },
    { key: "status", label: "Status", render: (r) => r.d.status === "cancelled" ? <Badge tone="red">cancelled</Badge> : <Badge tone={r.d.paymentStatus === "paid" ? "green" : r.d.paymentStatus === "partial" ? "amber" : "red"}>{r.d.paymentStatus}</Badge> },
    { key: "by", label: "By", render: (r) => <span className="text-ink-soft">{r.by}</span> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.d.id} rowHref={(r) => `/expenses/${r.d.id}`} empty={empty} />;
}
