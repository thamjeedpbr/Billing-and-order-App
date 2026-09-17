"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { fmt } from "@/components/documents/money";
import type { productionsPage } from "@/lib/services/list-actions";
import { fmtDate, qty } from "@/lib/format";

type Row = Awaited<ReturnType<typeof productionsPage>>["rows"][number];
const TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { final: "green", draft: "neutral", cancelled: "red" };
export function ProductionTable({ initial, loadMore, sym, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; empty: React.ReactNode }) {
  const cols: Col<Row>[] = [
    { key: "date", label: "Date", className: "whitespace-nowrap", render: (r) => <span className="tabular-nums">{fmtDate(r.docDate)}</span> },
    { key: "no", label: "No.", className: "whitespace-nowrap", render: (r) => <Link prefetch={false} href={`/manufacturing/productions/${r.id}`} className="font-mono font-semibold text-brand hover:underline">{r.docNo ?? `draft #${r.id}`}</Link> },
    { key: "out", label: "Output", className: "whitespace-nowrap", render: (r) => r.primaryOutput ? <><span className="font-medium">{r.primaryOutput.name}</span>{r.byProductsCount > 0 && <span className="ml-1 text-[11px] text-ink-soft">+{r.byProductsCount} by-product{r.byProductsCount > 1 ? "s" : ""}</span>}</> : "—" },
    { key: "recipe", label: "Recipe", render: (r) => <span className="block max-w-[220px] truncate text-ink-soft" title={(r.meta as { recipeName?: string | null })?.recipeName ?? ""}>{(r.meta as { recipeName?: string | null })?.recipeName ?? "ad-hoc"}</span> },
    { key: "loc", label: "Location", className: "whitespace-nowrap", render: (r) => r.locationName },
    { key: "exp", label: "Expected", align: "right", render: (r) => r.primaryOutput ? qty(Number(r.primaryOutput.expectedQty ?? 0)) : "" },
    { key: "act", label: "Produced", align: "right", render: (r) => r.primaryOutput ? <span className="font-semibold">{qty(Number(r.primaryOutput.quantity))} {r.primaryOutput.unit}</span> : "" },
    { key: "unit", label: "Unit cost", align: "right", render: (r) => r.status === "final" && r.primaryOutput ? fmt(r.primaryOutput.unitCost, sym) : "—" },
    { key: "total", label: "Batch cost", align: "right", render: (r) => r.status === "final" ? fmt(r.grandTotal, sym) : "—" },
    { key: "status", label: "Status", render: (r) => <Badge tone={TONE[r.status] ?? "neutral"}>{r.status}</Badge> },
    { key: "by", label: "By", render: (r) => <span className="text-ink-soft">{r.createdBy}</span> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/manufacturing/productions/${r.id}`} empty={empty} />;
}
