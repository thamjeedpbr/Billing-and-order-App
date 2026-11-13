"use client";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { registerHistoryPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof registerHistoryPage>>["rows"][number];

export function RegisterHistoryTable({ initial, loadMore, sym }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string }) {
  const tz = useTimeZone();
  const variance = ({ r }: Row) => (r.closingAmount != null && r.expectedAmount != null ? Number(r.closingAmount) - Number(r.expectedAmount) : null);
  const cols: Col<Row>[] = [
    { key: "id", label: "#", className: "tabular-nums", render: ({ r }) => r.id },
    { key: "user", label: "Cashier", render: (x) => x.user },
    { key: "loc", label: "Location", render: (x) => x.location },
    { key: "opened", label: "Opened", className: "tabular-nums", render: ({ r }) => fmtDateTime(r.openedAt, tz) },
    { key: "closed", label: "Closed", className: "tabular-nums", render: ({ r }) => (r.closedAt ? fmtDateTime(r.closedAt, tz) : "—") },
    { key: "opening", label: "Opening", align: "right", render: ({ r }) => fmt(r.openingAmount, sym) },
    { key: "sales", label: "Sales", align: "right", render: ({ r }) => { const sm = r.summary as { salesTotal?: string } | null; return sm?.salesTotal ? fmt(sm.salesTotal, sym) : "—"; } },
    { key: "expected", label: "Expected", align: "right", render: ({ r }) => (r.expectedAmount ? fmt(r.expectedAmount, sym) : "—") },
    { key: "counted", label: "Counted", align: "right", render: ({ r }) => (r.closingAmount ? fmt(r.closingAmount, sym) : "—") },
    { key: "var", label: "Variance", align: "right", render: (x) => { const v = variance(x); return v == null ? "—" : <span className={Math.abs(v) < 0.5 ? "text-accent" : "text-red-700"}>{`${v >= 0 ? "+" : "−"}${fmt(Math.abs(v), sym)}`}</span>; } },
    { key: "report", label: "Report", render: ({ r }) => <a href={`/print/register/${r.id}`} target="_blank" rel="noopener" className="text-brand hover:underline">Print</a> },
    { key: "status", label: "Status", render: ({ r }) => <>{r.status === "open" ? <Badge tone="green">open</Badge> : <Badge>closed</Badge>}{r.closingNote && <div className="text-[11px] text-ink-soft">{r.closingNote}</div>}</> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(x) => x.r.id} empty={<div className="py-6 text-center text-ink-soft">No registers yet.</div>} />;
}
