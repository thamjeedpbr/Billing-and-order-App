"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { docHref } from "@/components/documents/ListCells";
import { fmt } from "@/components/documents/money";
import { fmtDateShort, qty } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { batchesPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof batchesPage>>["rows"][number];

/**
 * Batches (FIFO / FEFO layers) in the list style: the batch (received · source underneath), product (SKU underneath),
 * where, what is left with its state (of what came in underneath), expiry with days left, value (unit cost underneath).
 * `today` is the server's date (YYYY-MM-DD) so days-left is the same on every render.
 */
export function BatchesTable({ initial, loadMore, sym, showCost, today, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; showCost: boolean; today: string; empty: React.ReactNode }) {
  const tz = useTimeZone();
  const daysLeft = (d: string) => Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
  const history = (r: Row) => `/inventory/history?variation=${r.l.variationId}&loc=${r.l.locationId}`;
  const cols: Col<Row>[] = [
    { key: "lot", label: "Batch", mobile: "sub", render: (r) => {
      const src = docHref(r.docType, r.l.sourceDocumentId);
      return (<div className="min-w-0">
        <div className="font-mono font-semibold">{r.l.lotNumber ?? <span className="font-sans font-normal text-ink-soft">no batch no.</span>}</div>
        <div className="whitespace-nowrap text-[11.5px] tabular-nums text-ink-soft">received {fmtDateShort(r.l.receivedAt, tz)}{r.docNo && <> · {src ? <Link prefetch={false} href={src} className="font-mono text-brand hover:underline">{r.docNo}</Link> : <span className="font-mono">{r.docNo}</span>}</>}</div>
      </div>);
    } },
    { key: "product", label: "Product", mobile: "title", render: (r) => (<div className="min-w-0">
      <Link prefetch={false} href={history(r)} className="font-medium text-brand hover:underline">{r.name}</Link>{r.variation !== "DEFAULT" && <span className="text-ink-soft"> - {r.variation}</span>}
      <div className="font-mono text-[11.5px] text-ink-soft">{r.sku}</div>
    </div>) },
    { key: "loc", label: "Location", mobile: "sub", render: (r) => <span className="text-ink-soft">{r.location}</span> },
    { key: "rem", label: "Remaining", align: "right", mobile: "value", render: (r) => {
      const rem = Number(r.l.qtyRemaining), inQ = Number(r.l.qtyIn);
      const badge = rem <= 0 ? <Badge>used up</Badge> : rem < inQ ? <Badge tone="blue">in use</Badge> : <Badge tone="green">full</Badge>;
      return (
        <div className="flex items-center justify-end gap-2.5">
          <div className="text-right text-[12.5px] leading-tight">
            <div className="whitespace-nowrap font-semibold tabular-nums">{qty(rem)}{r.unit && <span className="font-normal text-ink-soft"> {r.unit}</span>}</div>
            <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">of {qty(inQ)} received</div>
          </div>
          <div className="w-[72px] shrink-0 text-left">{badge}</div>
        </div>);
    } },
    { key: "exp", label: "Expiry", mobile: "badge", card: (r) => (r.l.expiryDate ? <span className="text-[12.5px] text-ink-soft">exp {fmtDateShort(r.l.expiryDate, tz)}</span> : null), render: (r) => {
      if (!r.l.expiryDate) return <span className="text-ink-soft">—{r.l.mfgDate && <div className="text-[10.5px]">mfg {fmtDateShort(r.l.mfgDate, tz)}</div>}</span>;
      const d = daysLeft(r.l.expiryDate);
      return (<>
        <div className="flex items-center gap-1.5 whitespace-nowrap text-[12.5px] tabular-nums">{fmtDateShort(r.l.expiryDate, tz)}{d < 0 ? <Badge tone="red">expired</Badge> : d <= 7 ? <Badge tone="amber">{d}d left</Badge> : null}</div>
        <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">{d >= 0 && d > 7 ? `${d} days left` : null}{d > 7 && r.l.mfgDate ? " · " : null}{r.l.mfgDate ? `mfg ${fmtDateShort(r.l.mfgDate, tz)}` : null}</div>
      </>);
    } },
    ...(showCost ? [{ key: "value", label: "Value", align: "right", render: (r: Row) => (<div className="leading-tight">
      <div className="whitespace-nowrap font-semibold tabular-nums">{fmt(Number(r.l.qtyRemaining) * Number(r.l.unitCost), sym)}</div>
      <div className="whitespace-nowrap text-[10.5px] tabular-nums text-ink-soft">@ {fmt(r.l.unitCost, sym)}</div>
    </div>) } as Col<Row>] : []),
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.l.id} rowHref={history} empty={empty} />;
}
