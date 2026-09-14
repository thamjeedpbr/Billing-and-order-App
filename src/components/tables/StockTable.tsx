"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { stockPage } from "@/lib/services/list-actions";
import { fmtDate, qty as qtyF } from "@/lib/format";

type Row = Awaited<ReturnType<typeof stockPage>>["rows"][number];
const daysUntil = (d: string) => Math.ceil((new Date(d).getTime() - new Date().getTime()) / 86400000);
export function StockTable({ initial, loadMore, sym, showValue, canAdjust, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; showValue: boolean; canAdjust: boolean; empty: React.ReactNode }) {
  const cols: Col<Row>[] = [
    { key: "p", label: "Product", render: (r) => <><Link prefetch={false} href={`/products/${r.productId}`} className="font-medium text-brand hover:underline">{r.name}</Link>{r.variation !== "DEFAULT" && <span className="text-ink-soft"> · {r.variation}</span>}{r.category && <div className="text-[11px] text-ink-soft">{r.category}</div>}</> },
    { key: "sku", label: "SKU", render: (r) => <span className="font-mono text-[12px]">{r.sku}</span> },
    { key: "loc", label: "Location", render: (r) => r.location },
    { key: "qty", label: "On hand", align: "right", render: (r) => { const qty = Number(r.qty); const low = r.alertQty != null && qty > 0 && qty <= Number(r.alertQty); return <span className={`font-semibold ${qty <= 0 ? "text-red-700" : low ? "text-amber-700" : ""}`}>{qtyF(qty)} {r.unit}{qty <= 0 && <> <Badge tone="red">out</Badge></>}{low && <> <Badge tone="amber">low</Badge></>}</span>; } },
    { key: "res", label: "Reserved", align: "right", render: (r) => <span className="text-ink-soft">{Number(r.reserved) || "—"}</span> },
    { key: "alert", label: "Alert", align: "right", render: (r) => <span className="text-ink-soft">{r.alertQty ? Number(r.alertQty) : "—"}</span> },
    ...(showValue ? [
      { key: "avg", label: "Avg cost", align: "right", render: (r) => { const avg = Number(r.layerQty) > 0 ? Number(r.costValue) / Number(r.layerQty) : 0; return avg ? fmt(avg, sym) : "—"; } },
      { key: "cv", label: "Value (cost)", align: "right", render: (r) => fmt(r.costValue, sym) },
    ] as Col<Row>[] : []),
    { key: "sv", label: "Value (sale)", align: "right", render: (r) => fmt(Number(r.qty) * Number(r.sellPriceInc), sym) },
    { key: "exp", label: "Nearest expiry", render: (r) => { if (!r.nearestExpiry) return "—"; const d = daysUntil(r.nearestExpiry); return <span className={`tabular-nums ${d <= 3 ? "text-red-700" : d <= 15 ? "text-amber-700" : "text-ink-soft"}`}>{fmtDate(r.nearestExpiry)} ({d}d)</span>; } },
    { key: "act", label: "", className: "w-36 !py-0.5 text-right whitespace-nowrap", render: (r) => <><Link prefetch={false} href={`/inventory/history?variation=${r.variationId}&loc=${r.locationId}`} className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel">History</Link>{canAdjust && <Link prefetch={false} href={`/inventory/adjustments/new?variation=${r.variationId}&loc=${r.locationId}`} className="rounded px-2 py-1 text-[12px] font-semibold text-ink-soft hover:bg-sel">Adjust</Link>}</> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => `${r.variationId}-${r.locationId}`} rowHref={(r) => `/inventory/history?variation=${r.variationId}&loc=${r.locationId}`} empty={empty} />;
}
