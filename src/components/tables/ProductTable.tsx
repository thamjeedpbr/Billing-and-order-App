"use client";
import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/components/shell/icons";
import { ProductPricesModal } from "@/components/products/ProductPricesModal";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { RowActions } from "@/components/ui/RowActions";
import type { productsPage } from "@/lib/services/list-actions";
import { fmt } from "@/components/documents/money";
import { qty } from "@/lib/format";

type Row = Awaited<ReturnType<typeof productsPage>>["rows"][number];

/**
 * Same shape as the document lists: who (image, name, flags; SKU · brand underneath), where it sits (category; tax
 * underneath), price per unit, and stock with its state in one cell.
 */
export function ProductTable({ initial, loadMore, sort, sortLink, sym, empty, canEdit = false }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; empty: React.ReactNode; canEdit?: boolean }) {
  const [priced, setPriced] = useState<Row | null>(null); // row whose prices are open in the modal
  const cols: Col<Row>[] = [
    { key: "name", label: "Product", sort: "name", render: (r) => (
      <div className="flex min-w-0 items-center gap-2.5">
        {r.imageUrl
          // eslint-disable-next-line @next/next/no-img-element -- product image on an arbitrary host (as PublicShop)
          ? <img src={r.imageUrl} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded-md border border-line-soft object-cover" />
          : <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-brand-soft text-[13px] font-semibold text-brand-2" aria-hidden>{r.name.slice(0, 1).toUpperCase()}</span>}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <Link prefetch={false} href={`/products/${r.id}`} className="font-medium text-brand hover:underline">{r.name}</Link>
            {r.requiresProcessing && <Badge tone="amber">✂ kitchen</Badge>}
            {r.soldByWeight && <Badge tone="blue">⚖ weight</Badge>}
            {!r.isActive && <Badge tone="red">inactive</Badge>}
          </div>
          <div className="text-[11.5px] text-ink-soft"><span className="font-mono">{r.sku}</span>{r.brandName && <> · {r.brandName}</>}{r.type === "variable" && <> · {Number(r.variationCount)} variations</>}</div>
        </div>
      </div>) },
    { key: "cat", label: "Category", sort: "category", render: (r) => (<>
      <div className="text-[12.5px]">{r.category ?? <span className="text-ink-soft">—</span>}</div>
      {r.taxCategory && <div className="text-[11.5px] text-ink-soft">{r.taxCategory}</div>}
    </>) },
    { key: "price", label: "Price", align: "right", render: (r) => (
      <div className="flex items-center justify-end gap-1">
        {r.sellPrice
          ? <div className="whitespace-nowrap tabular-nums">{r.type === "variable" && Number(r.variationCount) > 1 && <span className="mr-1 text-[10.5px] uppercase tracking-wide text-ink-soft">from</span>}<span className="font-semibold">{fmt(r.sellPrice, sym)}</span>{r.unit && <span className="text-[11.5px] text-ink-soft"> / {r.unit}</span>}</div>
          : <span className="text-ink-soft">—</span>}
        {canEdit && <button type="button" onClick={() => setPriced(r)} title="Edit prices (default and price groups)" aria-label={`Edit prices of ${r.name}`}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-soft hover:bg-sel hover:text-brand"><Icon name="pencil" className="h-3.5 w-3.5" /></button>}
      </div>) },
    { key: "stock", label: "Stock", align: "right", render: (r) => <StockCell r={r} /> },
    { key: "act", label: "Actions", className: "act w-24 !py-0.5 text-right", render: (r) => <RowActions items={[
      { kind: "link", icon: "eye", title: "View", href: `/products/${r.id}` },
      ...(canEdit ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/products/${r.id}/edit` } as const] : []),
    ]} /> },
  ];
  return (<>
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/products/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} />
    {priced && <ProductPricesModal productId={priced.id} name={priced.name} sym={sym} onClose={() => setPriced(null)} />}
  </>);
}

/** On hand + unit, and the state beside it: Out of stock / Low (at or under the alert qty) / In stock / Not tracked. */
function StockCell({ r }: { r: Row }) {
  if (r.stock == null) return <div className="flex justify-end"><Badge>Not tracked</Badge></div>;
  const q = Number(r.stock), alert = r.alertQuantity != null ? Number(r.alertQuantity) : null;
  const badge = q <= 0 ? <Badge tone="red">Out of stock</Badge> : alert != null && q <= alert ? <Badge tone="amber">Low</Badge> : <Badge tone="green">In stock</Badge>;
  return (
    <div className="flex items-center justify-end gap-2.5">
      <div className="text-right text-[12.5px] leading-tight">
        <div className={`whitespace-nowrap font-semibold tabular-nums ${q <= 0 ? "text-red-700" : alert != null && q <= alert ? "text-amber-700" : ""}`}>{qty(q)}{r.unit && <span className="font-normal text-ink-soft"> {r.unit}</span>}</div>
        {r.stockFrom && <div className="whitespace-nowrap text-[10.5px] text-ink-soft">from {r.stockFrom}</div>}
      </div>
      <div className="w-[88px] shrink-0 text-left">{badge}</div>
    </div>
  );
}
