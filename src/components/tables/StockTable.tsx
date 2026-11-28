"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { RowActions } from "@/components/ui/RowActions";
import { fmt } from "@/components/documents/money";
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
          ? <img src={r.imageUrl} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded-md border border-line-soft object-cover" />
          : <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-brand-soft text-[13px] font-semibold text-brand-2" aria-hidden>{r.name.slice(0, 1).toUpperCase()}</span>}
        <div className="min-w-0">
          <div><Link prefetch={false} href={`/products/${r.productId}`} className="font-medium text-brand hover:underline">{r.name}</Link>{r.variation !== "DEFAULT" && <span className="text-ink-soft"> - {r.variation}</span>}</div>
          <div className="text-[11.5px] text-ink-soft"><span className="font-mono">{r.sku}</span>{r.category && <> · {r.category}</>}</div>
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
          <div className="text-right text-[12.5px] leading-tight">
            <div className={`whitespace-nowrap font-semibold tabular-nums ${q <= 0 ? "text-red-700" : low ? "text-accent-2" : ""}`}>{qtyF(q)}{r.unit && <span className="font-normal text-ink-soft"> {r.unit}</span>}</div>
            {sub && <div className="whitespace-nowrap text-[10.5px] text-ink-soft">{sub}</div>}
          </div>
          <div className="w-[88px] shrink-0 text-left">{badge}</div>
        </div>);
    } },
    { key: "val", label: "Value", align: "right", render: (r) => {
      const sale = Number(r.qty) * Number(r.sellPriceInc);
      if (!showValue) return <span className="tabular-nums">{fmt(sale, sym)}</span>;
      const avg = Number(r.layerQty) > 0 ? Number(r.costValue) / Number(r.layerQty) : 0;
      return (<div className="leading-tight">
        <div className="whitespace-nowrap font-semibold tabular-nums">{fmt(r.costValue, sym)}</div>
        <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">{avg ? <>avg {fmt(avg, sym)} · </> : null}sale {fmt(sale, sym)}</div>
      </div>);
    } },
    { key: "exp", label: "Nearest expiry", render: (r) => {
      if (!r.nearestExpiry) return <span className="text-ink-soft">—</span>;
      const d = daysUntil(r.nearestExpiry);
      return (<>
        <div className="whitespace-nowrap text-[12.5px] tabular-nums">{fmtDateShort(r.nearestExpiry, tz)}</div>
        {d < 0 ? <Badge tone="red">expired</Badge> : d <= 3 ? <Badge tone="red">{d === 0 ? "today" : `${d}d left`}</Badge> : d <= 15 ? <Badge tone="amber">{d}d left</Badge> : <div className="text-[10.5px] text-ink-soft">{d} days</div>}
      </>);
    } },
    { key: "act", label: "Actions", className: "act w-24 !py-0.5 text-right", render: (r) => <RowActions items={[
      ...(canHistory ? [{ kind: "link", icon: "doc", title: "Stock history", href: history(r) } as const] : []),
      ...(canAdjust ? [{ kind: "link", icon: "adjust", title: "Adjust stock", href: `/inventory/adjustments/new?variation=${r.variationId}&loc=${r.locationId}` } as const] : []),
    ]} /> },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => `${r.variationId}-${r.locationId}`} rowHref={canHistory ? history : undefined} empty={empty} />;
}
