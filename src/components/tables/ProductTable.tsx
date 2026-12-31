"use client";
import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/components/shell/icons";
import { ProductPricesModal } from "@/components/products/ProductPricesModal";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { CardRow, RowActions } from "@/components/ui/RowActions";
import type { productsPage } from "@/lib/services/list-actions";
import { fmt } from "@/components/documents/money";
import { qty } from "@/lib/format";
import { useRun } from "@/components/store/StoreUI";
import { setOnMenuAction } from "@/app/(app)/qr-menu/actions";

type Row = Awaited<ReturnType<typeof productsPage>>["rows"][number];

/**
 * Same shape as the document lists: who (image, name, flags; SKU · brand underneath), where it sits (category; tax
 * underneath), price per unit, and stock with its state in one cell.
 */
export function ProductTable({ initial, loadMore, sort, sortLink, sym, empty, canEdit = false, canLabels = false, canMenu = false }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sort: string; sortLink: string; sym: string; empty: React.ReactNode; canEdit?: boolean; canLabels?: boolean; /** docs/41: put ticked products on the QR menu */ canMenu?: boolean }) {
  const [priced, setPriced] = useState<Row | null>(null); // row whose prices are open in the modal
  // ticked products → Print labels (modules/products.md §Labels)
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const { run, busy } = useRun();
  const onMenu = async (on: boolean) => { const r = await run(() => setOnMenuAction({ productIds: [...picked], on }), (d) => (d.changed ? `${d.changed} ${on ? "now on the public menu" : "taken off the public menu"}` : on ? "Already on the public menu" : "Not on the public menu")); if (r.ok) setPicked(new Set()); };
  const toggle = (id: number) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pickCol: Col<Row>[] = canLabels || canMenu ? [{ key: "pick", label: <span className="sr-only">Select</span>, className: "w-8 !pr-0", render: (r) => (
    <input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${r.name}`} className="h-4 w-4 cursor-pointer accent-[var(--brand)]" />) }] : [];
  const cols: Col<Row>[] = [
    ...pickCol,
    { key: "name", label: "Product", sort: "name", render: (r) => (
      <div className="flex min-w-0 items-center gap-2.5">
        {r.imageUrl
          // eslint-disable-next-line @next/next/no-img-element -- product image on an arbitrary host (as PublicShop)
          ? <img src={r.imageUrl} alt="" loading="lazy" className="h-7 w-7 shrink-0 rounded-md border border-line-soft object-cover" />
          : <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-brand-soft text-[12px] font-semibold text-brand-2" aria-hidden>{r.name.slice(0, 1).toUpperCase()}</span>}
        {/* one line: name, tags, SKU; the brand on hover */}
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap" title={r.brandName ?? undefined}>
          <Link prefetch={false} href={`/products/${r.id}`} className="truncate font-semibold text-ink hover:text-brand">{r.name}</Link>
          {r.requiresProcessing && <Badge tone="amber">kitchen</Badge>}
          {r.soldByWeight && <Badge tone="blue">by weight</Badge>}
          {!r.isActive && <Badge tone="red">inactive</Badge>}
          <span className="ml-1 font-mono text-[12px] text-ink-soft">{r.sku}</span>
          {r.type === "variable" && <span className="text-[12.5px] text-ink-soft">· {Number(r.variationCount)} variations</span>}
        </div>
      </div>) },
    { key: "cat", label: "Category", sort: "category", render: (r) => (<span className="flex items-center gap-2 whitespace-nowrap">
      <span className="text-[13px]">{r.category ?? <span className="text-ink-soft">—</span>}</span>
      {r.taxCategory && <span className="text-[12px] text-ink-soft">{r.taxCategory}</span>}
    </span>) },
    { key: "price", label: "Price", align: "right", render: (r) => (
      <div className="flex items-center justify-end gap-1">
        {r.sellPrice
          ? <div className="whitespace-nowrap tabular-nums">{r.type === "variable" && Number(r.variationCount) > 1 && <span className="mr-1 text-[12px] text-ink-soft">from</span>}<span className="font-semibold">{fmt(r.sellPrice, sym)}</span>{r.unit && <span className="text-[11.5px] text-ink-soft"> / {r.unit}</span>}</div>
          : <span className="text-ink-soft">—</span>}
        {canEdit && <button type="button" data-row-key="p" onClick={() => setPriced(r)} title="Edit prices (default and price groups) (P)" aria-label={`Edit prices of ${r.name}`}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-soft hover:bg-sel hover:text-brand"><Icon name="pencil" className="h-3.5 w-3.5" /></button>}
      </div>) },
    { key: "stock", label: "Stock", align: "right", render: (r) => <StockCell r={r} /> },
    { key: "act", label: "Actions", className: "act w-24 !py-0.5 text-right", render: (r) => <RowActions items={[
      { kind: "link", icon: "eye", title: "View", href: `/products/${r.id}` },
      ...(canEdit ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/products/${r.id}/edit`, rowKey: "e" } as const] : []),
    ]} /> },
  ];
  const card = (r: Row) => (
    <div className="flex cursor-pointer flex-col gap-2.5 rounded-2xl border border-line bg-white px-3.5 py-3 shadow-[var(--shadow)]">
      <div className="flex items-start gap-3">
        {r.imageUrl
          // eslint-disable-next-line @next/next/no-img-element -- product image on an arbitrary host (as PublicShop)
          ? <img src={r.imageUrl} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded-xl border border-line-soft object-cover" />
          : <span className="grid h-14 w-14 shrink-0 place-items-center rounded-xl bg-brand-soft text-[20px] font-semibold text-accent" aria-hidden>{r.name.slice(0, 1).toUpperCase()}</span>}
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 text-[15.5px] font-semibold leading-snug text-ink">{r.name}</div>
          <div className="mt-0.5 truncate text-[13px] text-ink-soft">{[r.sku, r.category].filter(Boolean).join(" · ")}</div>
          {r.type === "variable" && <div className="text-[13px] text-ink-soft">{Number(r.variationCount)} variations</div>}
        </div>
        <div className="shrink-0 text-right tabular-nums">
          <div className="text-[17px] font-bold tracking-tight text-ink">{r.sellPrice ? fmt(r.sellPrice, sym) : "—"}</div>
          {r.sellPrice && r.unit && <div className="text-[12.5px] text-ink-soft">per {r.unit}</div>}
        </div>
      </div>
      <div className="-mt-0.5 flex flex-wrap items-center gap-1.5"><StockCell r={r} />{r.requiresProcessing && <Badge tone="amber">kitchen</Badge>}{r.soldByWeight && <Badge tone="blue">by weight</Badge>}{!r.isActive && <Badge tone="red">inactive</Badge>}</div>
      <CardRow items={[
        { kind: "link", icon: "eye", title: "View", href: `/products/${r.id}` },
        ...(canEdit ? [{ kind: "link", icon: "pencil", title: "Edit", href: `/products/${r.id}/edit` } as const, { kind: "button", icon: "tag", title: "Edit prices", short: "Price", onClick: () => setPriced(r) } as const] : []),
        { kind: "link", icon: "stock", title: "Stock", href: `/inventory/stock?q=${encodeURIComponent(r.sku ?? r.name)}` },
        ...(canLabels ? [{ kind: "link", icon: "print", title: "Print labels", short: "Label", href: `/products/labels?p=${r.id}` } as const] : []),
      ]} />
    </div>
  );
  return (<>
    <InfiniteTable mobileCard={card} columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => `/products/${r.id}`} sort={sort} sortLink={sortLink} empty={empty} selected={(r) => picked.has(r.id)}
      keys={{ hints: [...(canEdit ? [["P", "prices"], ["E", "edit"]] as Array<[string, string]> : []), ...(canLabels || canMenu ? [["Space", "tick"] as [string, string]] : [])] }} />
    {picked.size > 0 && (
      <div className="fixed bottom-9 left-1/2 z-40 flex max-w-[94vw] -translate-x-1/2 flex-wrap items-center gap-3 rounded-xl border border-line bg-white py-2 pr-2 pl-4 shadow-[0_12px_32px_rgba(16,24,40,.22)]">
        <span className="text-[13px]"><b>{picked.size}</b> product{picked.size > 1 ? "s" : ""} ticked</span>
        <button type="button" onClick={() => setPicked(new Set())} className="rounded-md px-2 py-1 text-[12.5px] text-ink-soft hover:bg-zebra hover:text-ink">Clear</button>
        {canMenu && <><button type="button" disabled={busy} onClick={() => onMenu(true)} className="rounded-md border border-line px-3 py-1.5 text-[12.5px] font-semibold hover:border-accent disabled:opacity-50">Show on public menu</button><button type="button" disabled={busy} onClick={() => onMenu(false)} className="rounded-md px-2 py-1 text-[12.5px] text-ink-soft hover:bg-zebra hover:text-ink">Take off</button></>}
        {canLabels && <Link prefetch={false} href={`/products/labels?p=${[...picked].join(",")}`} className="rounded-md bg-brand px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-brand-2">Print labels</Link>}
      </div>
    )}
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
      <div className={`whitespace-nowrap text-right text-[13px] font-semibold tabular-nums ${q <= 0 ? "text-red-700" : alert != null && q <= alert ? "text-accent-2" : ""}`} title={r.stockFrom ? `From ${r.stockFrom}` : undefined}>
        {qty(q)}{r.unit && <span className="font-normal text-ink-soft"> {r.unit}</span>}
      </div>
      <div className="w-[88px] shrink-0 text-left">{badge}</div>
    </div>
  );
}
