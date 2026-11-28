"use client";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { DocCell } from "@/components/documents/ListCells";
import { fmt } from "@/components/documents/money";
import type { stockDocsPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof stockDocsPage>>["rows"][number];
const TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { final: "green", received: "green", in_transit: "blue", partially_received: "amber", draft: "neutral", cancelled: "red" };
const LABEL: Record<string, string> = { final: "posted", in_transit: "in transit", partially_received: "part received" };

/**
 * Adjustments and transfers, same shape as the other lists: number over the date (reference · who), why / where
 * with what moved underneath, value, status.
 */
export function StockDocTable({ initial, loadMore, isAdj, base, sym, empty, showValue = true }: { showValue?: boolean; initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; isAdj: boolean; base: string; sym: string; empty: React.ReactNode }) {
  const items = (r: Row) => <div className="line-clamp-1 max-w-80 text-[11.5px] text-ink-soft" title={r.items ?? ""}>{r.items ?? `${Number(r.lines)} item${Number(r.lines) === 1 ? "" : "s"}`}</div>;
  const cols: Col<Row>[] = [
    { key: "no", label: isAdj ? "Adjustment" : "Transfer", render: (r) => <DocCell no={r.d.docNo ?? `#${r.d.id}`} href={`${base}/${r.d.id}`} date={r.d.docDate} withTime={false} extra={[r.d.referenceNo ? `Ref ${r.d.referenceNo}` : null, r.by].filter(Boolean).join(" · ") || null} /> },
    ...(isAdj ? [
      { key: "reason", label: "Reason & items", render: (r: Row) => (<div className="min-w-0">
        <div className="flex items-center gap-1.5"><span className="font-medium">{r.reason ?? "—"}</span>{r.reasonCategory === "abnormal" && <Badge tone="blue">count correction</Badge>}</div>
        {items(r)}
      </div>) },
      { key: "loc", label: "Location", render: (r: Row) => <span className="text-ink-soft">{r.location}</span> },
    ] as Col<Row>[] : [
      { key: "route", label: "From → To & items", render: (r: Row) => (<div className="min-w-0">
        <div className="whitespace-nowrap font-medium">{r.location ?? "—"} <span className="text-ink-soft">→</span> {r.toLocation ?? "—"}</div>
        {items(r)}
      </div>) },
    ] as Col<Row>[]),
    ...(showValue ? [{ key: "val", label: "Value", align: "right", render: (r: Row) => <span className="font-semibold tabular-nums">{fmt(r.d.grandTotal, sym)}</span> }] as Col<Row>[] : []),
    { key: "status", label: "Status", render: (r) => <Badge tone={TONE[r.d.status] ?? "neutral"}>{LABEL[r.d.status] ?? r.d.status.replace("_", " ")}</Badge> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.d.id} rowHref={(r) => `${base}/${r.d.id}`} empty={empty} />;
}
