"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { stockDocsPage } from "@/lib/services/list-actions";
import { fmtDate } from "@/lib/format";

type Row = Awaited<ReturnType<typeof stockDocsPage>>["rows"][number];
const TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { final: "green", received: "green", in_transit: "blue", partially_received: "amber", draft: "neutral", cancelled: "red" };
export function StockDocTable({ initial, loadMore, isAdj, base, sym, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; isAdj: boolean; base: string; sym: string; empty: React.ReactNode }) {
  const cols: Col<Row>[] = [
    { key: "date", label: "Date", render: (r) => <span className="tabular-nums">{fmtDate(r.d.docDate)}</span> },
    { key: "no", label: "No.", render: (r) => <Link prefetch={false} href={`${base}/${r.d.id}`} className="font-mono font-semibold text-brand hover:underline">{r.d.docNo}</Link> },
    ...(isAdj ? [{ key: "loc", label: "Location", render: (r: Row) => r.location }, { key: "reason", label: "Reason", render: (r: Row) => r.reason ?? "—" }] : [{ key: "from", label: "From", render: (r: Row) => r.location }, { key: "to", label: "To", render: (r: Row) => r.toLocation ?? "—" }]),
    { key: "ref", label: "Reference", render: (r) => <span className="text-ink-soft">{r.d.referenceNo ?? "—"}</span> },
    { key: "lines", label: "Lines", align: "right", render: (r) => Number(r.lines) },
    { key: "val", label: "Value", align: "right", render: (r) => fmt(r.d.grandTotal, sym) },
    { key: "status", label: "Status", render: (r) => <Badge tone={TONE[r.d.status] ?? "neutral"}>{r.d.status.replace("_", " ")}</Badge> },
    { key: "by", label: "By", render: (r) => <span className="text-ink-soft">{r.by}</span> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.d.id} rowHref={(r) => `${base}/${r.d.id}`} empty={empty} />;
}
