"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { PhoneCard } from "@/components/ui/PhoneCard";
import { RowActions, type RowAction } from "@/components/ui/RowActions";
import { fmt, fmtPlain } from "@/components/documents/money";
import type { stockPage } from "@/lib/services/list-actions";
import { fmtDateShort, qty as qtyF } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

type Row = Awaited<ReturnType<typeof stockPage>>["rows"][number];
const daysUntil = (d: string) => Math.ceil((new Date(d).getTime() - new Date().getTime()) / 86400000);

/**
 * Same shape as the other lists: product (image, name; SKU · category underneath), where, on hand with its state in
 * one cell (reserved / alert level underneath), value (cost with average and sale value underneath), nearest expiry.
 */
export function StockTable({ initial, loadMore, sym, showValue, canAdjust, canHistory = true, empty }: { canHistory?: boolean; initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; showValue: boolean; canAdjust: boolean; empty: React.ReactNode }) {
  const tz = useTimeZone();
  const history = (r: Row) => `/inventory/history?variation=${r.variationId}&loc=${r.locationId}`;
  const cols: Col<Row>[] = [
    { key: "p", label: "Product", render: (r) => (
      <div className="flex min-w-0 items-center gap-2.5">
        {r.imageUrl
          // eslint-disable-next-line @next/next/no-img-element -- product image on an arbitrary host (as PublicShop)
          ? <img src={r.imageUrl} alt="" loading="lazy" className="h-7 w-7 shrink-0 rounded-md border border-line-soft object-cover" />
          : <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-brand-soft text-[12px] font-semibold text-brand-2" aria-hidden>{r.name.slice(0, 1).toUpperCase()}</span>}
        {/* one line: name, variation, SKU; the category on hover */}
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap" title={r.category ?? undefined}>
          <Link prefetch={false} href={`/products/${r.productId}`} className="truncate font-semibold text-ink hover:text-brand">{r.name}</Link>{r.variation !== "DEFAULT" && <span className="text-ink-soft">- {r.variation}</span>}
          <span className="ml-1 font-mono text-[12px] text-ink-soft">{r.sku}</span>
        </div>
      </div>) },
    { key: "loc", label: "Location", render: (r) => <span className="text-ink-soft">{r.location}</span> },
    { key: "qty", label: "On hand", align: "right", render: (r) => {
      const q = Number(r.qty), alert = r.alertQty != null ? Number(r.alertQty) : null, reserved = Number(r.reserved);
      const low = alert != null && q > 0 && q <= alert;
      const badge = q <= 0 ? <Badge tone="red">Out of stock</Badge> : low ? <Badge tone="amber">Low</Badge> : <Badge tone="green">In stock</Badge>;
      const sub = [reserved > 0 ? `${qtyF(reserved)} reserved` : null, alert != null ? `alert at ${qtyF(alert)}` : null].filter(Boolean).join(" · ");
      return (
        <div className="flex items-center justify-end gap-2.5">
          <div className={`whitespace-nowrap text-right text-[13px] font-semibold tabular-nums ${q <= 0 ? "text-red-700" : low ? "text-accent-2" : ""}`} title={sub || undefined}>
            {qtyF(q)}{r.unit && <span className="font-normal text-ink-soft"> {r.unit}</span>}{reserved > 0 && <span className="ml-1 text-[12px] font-normal text-ink-soft">({qtyF(reserved)} kept)</span>}
          </div>
          <div className="w-[88px] shrink-0 text-left">{badge}</div>
        </div>);
    } },
    { key: "val", label: "Value", align: "right", render: (r) => {
      const sale = Number(r.qty) * Number(r.sellPriceInc);
      if (!showValue) return <span className="tabular-nums">{fmt(sale, sym)}</span>;
      const avg = Number(r.layerQty) > 0 ? Number(r.costValue) / Number(r.layerQty) : 0;
      return <span className="whitespace-nowrap font-semibold tabular-nums" title={`${avg ? `Average cost ${fmtPlain(avg, sym)} · ` : ""}At sale price ${fmtPlain(sale, sym)}`}>{fmt(r.costValue, sym)}</span>;
    } },
    { key: "exp", label: "Nearest expiry", render: (r) => {
      if (!r.nearestExpiry) return <span className="text-ink-soft">—</span>;
      const d = daysUntil(r.nearestExpiry);
      return (<span className="flex items-center gap-1.5 whitespace-nowrap">
        <span className="text-[13px] tabular-nums">{fmtDateShort(r.nearestExpiry, tz)}</span>
        {d < 0 ? <Badge tone="red">expired</Badge> : d <= 3 ? <Badge tone="red">{d === 0 ? "today" : `${d}d left`}</Badge> : d <= 15 ? <Badge tone="amber">{d}d left</Badge> : <span className="text-[12px] text-ink-soft">{d} days</span>}
      </span>);
    } },
    { key: "act", label: "Actions", className: "act w-24 !py-0.5 text-right", render: (r) => <RowActions items={[
      ...(canHistory ? [{ kind: "link", icon: "doc", title: "Stock history", href: history(r), rowKey: "h" } as const] : []),
      ...(canAdjust ? [{ kind: "link", icon: "adjust", title: "Adjust stock", href: `/inventory/adjustments/new?variation=${r.variationId}&loc=${r.locationId}`, rowKey: "a" } as const] : []),
    ]} /> },
  ];
  const card = (r: Row) => {
    const q = Number(r.qty), alert = r.alertQty != null ? Number(r.alertQty) : null, reserved = Number(r.reserved), d = r.nearestExpiry ? daysUntil(r.nearestExpiry) : null;
    const acts: RowAction[] = [
      { kind: "link", icon: "eye", title: "View", href: `/products/${r.productId}` },
      ...(canHistory ? [{ kind: "link", icon: "doc", title: "History", href: history(r) } as const] : []),
      ...(canAdjust ? [{ kind: "link", icon: "adjust", title: "Adjust", href: `/inventory/adjustments/new?variation=${r.variationId}&loc=${r.locationId}` } as const] : []),
    ];
    return <PhoneCard name={<>{r.name}{r.variation !== "DEFAULT" && <span className="font-normal text-ink-soft"> - {r.variation}</span>}</>} no={[r.sku, r.location].filter(Boolean).join(" · ")}
      amount={<>{qtyF(q)}{r.unit && <span className="text-[13px] font-normal text-ink-soft"> {r.unit}</span>}</>}
      lines={[`Value ${fmt(showValue ? r.costValue : q * Number(r.sellPriceInc), sym)}`, reserved > 0 ? `${qtyF(reserved)} kept for orders` : null, r.nearestExpiry ? `Expires ${fmtDateShort(r.nearestExpiry, tz)}` : null]}
      pills={<>{q <= 0 ? <Badge tone="red">Out of stock</Badge> : alert != null && q <= alert ? <Badge tone="amber">Low</Badge> : <Badge tone="green">In stock</Badge>}{d != null && d <= 15 && <Badge tone={d <= 3 ? "red" : "amber"}>{d < 0 ? "Expired" : `${d}d left`}</Badge>}</>} acts={acts} />;
  };
  return <InfiniteTable mobileCard={card} columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => `${r.variationId}-${r.locationId}`} rowHref={canHistory ? history : undefined} empty={empty}
    keys={{ hints: [...(canHistory ? [["H", "history"] as [string, string]] : []), ...(canAdjust ? [["A", "adjust"] as [string, string]] : [])] }} />;
}
