"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import type { batchesPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof batchesPage>>["rows"][number];

/** `today` is the server's date (YYYY-MM-DD) so days-left is the same on every render. */
export function BatchesTable({ initial, loadMore, sym, showCost, today, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; showCost: boolean; today: string; empty: React.ReactNode }) {
  const daysLeft = (d: string) => Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
  const cols: Col<Row>[] = [
    { key: "product", label: "Product", render: (r) => (<>
      <Link prefetch={false} href={`/inventory/history?variation=${r.l.variationId}&loc=${r.l.locationId}`} className="font-medium text-brand hover:underline">{r.name}</Link>{r.variation !== "DEFAULT" && ` · ${r.variation}`}
      <div className="font-mono text-[11px] text-ink-soft">{r.sku}</div>
    </>) },
    { key: "lot", label: "Batch", className: "font-mono font-semibold", render: (r) => r.l.lotNumber ?? <span className="text-ink-soft">—</span> },
    { key: "loc", label: "Location", render: (r) => r.location },
    { key: "recv", label: "Received", className: "tabular-nums", render: (r) => fmtDate(r.l.receivedAt) },
    { key: "src", label: "Source", className: "font-mono text-[12px]", render: (r) => r.docNo ?? r.docType ?? "—" },
    { key: "mfg", label: "Mfg", className: "tabular-nums", render: (r) => (r.l.mfgDate ? fmtDate(r.l.mfgDate) : "—") },
    { key: "exp", label: "Expiry", className: "tabular-nums", render: (r) => (r.l.expiryDate ? fmtDate(r.l.expiryDate) : "—") },
    { key: "days", label: "Days left", align: "right", render: (r) => { if (!r.l.expiryDate) return "—"; const d = daysLeft(r.l.expiryDate); return d < 0 ? <Badge tone="red">expired</Badge> : d <= 7 ? <Badge tone="amber">{d}d</Badge> : `${d}d`; } },
    { key: "in", label: "In", align: "right", render: (r) => <span className="text-ink-soft">{Number(r.l.qtyIn)}</span> },
    { key: "rem", label: "Remaining", align: "right", render: (r) => <span className="font-semibold">{Number(r.l.qtyRemaining)} {r.unit}</span> },
    ...(showCost ? [
      { key: "cost", label: "Unit cost", align: "right", render: (r) => fmt(r.l.unitCost, sym) } as Col<Row>,
      { key: "value", label: "Value", align: "right", render: (r) => fmt(Number(r.l.qtyRemaining) * Number(r.l.unitCost), sym) } as Col<Row>,
    ] : []),
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.l.id} empty={empty} />;
}
