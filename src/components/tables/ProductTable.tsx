"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import type { productsPage } from "@/lib/services/list-actions";
import { qty } from "@/lib/format";

type Row = Awaited<ReturnType<typeof productsPage>>["rows"][number];
export function ProductTable({ initial, loadMore, sort, sortLink, sym, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; empty: React.ReactNode }) {
  const cols: Col<Row>[] = [
    { key: "n", label: "#", align: "right", className: "w-10", render: (_r, i) => <span className="text-ink-soft">{i + 1}</span> },
    { key: "sku", label: "SKU", sort: "sku", render: (r) => <span className="font-mono text-[12px]">{r.sku}</span> },
    { key: "name", label: "Name", sort: "name", render: (r) => <><Link prefetch={false} href={`/products/${r.id}`} className="font-medium text-brand hover:underline">{r.name}</Link>{r.type === "variable" && <span className="ml-2 text-[11px] text-ink-soft">{Number(r.variationCount)} variations</span>}</> },
    { key: "cat", label: "Category", sort: "category", render: (r) => r.category ?? "—" },
    { key: "unit", label: "Unit", render: (r) => r.unit },
    { key: "tax", label: "Tax", render: (r) => r.taxCategory ?? "—" },
    { key: "price", label: "Sell price", align: "right", render: (r) => r.sellPrice ? `${sym}${qty(r.sellPrice)}` : "—" },
    { key: "flags", label: "Flags", className: "space-x-1", render: (r) => <>{r.requiresProcessing && <Badge tone="amber">✂ kitchen</Badge>}{r.soldByWeight && <Badge tone="blue">weight</Badge>}{!r.isActive && <Badge tone="red">inactive</Badge>}</> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/products/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />;
}
