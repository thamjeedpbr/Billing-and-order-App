"use client";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { Badge } from "@/components/ui";
import { DocCell, PartyCell } from "@/components/documents/ListCells";
import { fmt } from "@/components/documents/money";
import { qty as fmtQty } from "@/lib/format";

/** One invoice / purchase line, plus its document's header fields (lib/services listSaleLines / listPurchaseLines). */
export type DocLine = {
  lineId: number; id: number; docNo: string | null; docDate: Date | string; status: string; paymentStatus: string | null; grandTotal: string; paidTotal: string;
  party: string | null; mobile?: string | null; subType?: string | null; referenceNo?: string | null;
  product: string; variation: string | null; sku: string | null; unit: string | null; quantity: string; quantityReturned?: string; quantityOrdered?: string | null; lotNumber?: string | null;
  unitPriceInc: string; taxRate: string; lineTotal: string; first: boolean; lineCount: number;
};

/**
 * Item-wise view of the sales / purchase list: every line of every bill, bill header printed on its first line only.
 * Same URL filters and sort as the bill-wise list; a click on any line opens the bill.
 */
export function DocLinesTable({ kind, initial, loadMore, sort, sortLink, sym, empty }: {
  kind: "sale" | "purchase"; initial: Page<DocLine>; loadMore: (page: number) => Promise<{ rows: DocLine[]; total: number }>;
  sort: string; sortLink: string; sym: string; empty: React.ReactNode;
}) {
  const base = kind === "sale" ? "/sales" : "/purchases";
  const variant = (r: DocLine) => (r.variation && !/^(dummy|default)$/i.test(r.variation) ? r.variation : null);
  const cols: Col<DocLine>[] = [
    { key: "no", label: kind === "sale" ? "Bill" : "Purchase", sort: "date", render: (r) => r.first
      ? <DocCell no={r.docNo ?? `#${r.id}`} href={`${base}/${r.id}`} date={r.docDate} channel={kind === "purchase" ? "purchase" : r.subType === "pos" ? "pos" : "invoice"} extra={r.referenceNo ?? undefined} />
      : <span className="pl-2 text-[11px] text-ink-soft/60" aria-hidden>↳</span> },
    { key: "party", label: kind === "sale" ? "Customer" : "Supplier", sort: kind === "sale" ? "customer" : "supplier", render: (r) => r.first
      ? <div><PartyCell name={r.party} mobile={r.mobile} fallback={kind === "sale" ? "Walk-in" : "—"} /><div className="text-[11px] text-ink-soft">{r.lineCount} item{r.lineCount === 1 ? "" : "s"}</div></div>
      : null },
    { key: "item", label: "Item", render: (r) => (
      <div className="min-w-0">
        <div className="truncate font-medium">{r.product}{variant(r) && <span className="font-normal text-ink-soft"> · {variant(r)}</span>}</div>
        {(r.sku || r.lotNumber) && <div className="font-mono text-[11px] text-ink-soft">{[r.sku, r.lotNumber && `Lot ${r.lotNumber}`].filter(Boolean).join(" · ")}</div>}
      </div>) },
    { key: "qty", label: "Qty", align: "right", render: (r) => (
      <div className="whitespace-nowrap">
        <span className="font-semibold">{fmtQty(r.quantity)}</span> <span className="text-ink-soft">{r.unit}</span>
        {Number(r.quantityReturned ?? 0) > 0 && <div className="text-[11px] text-amber-700">{fmtQty(r.quantityReturned)} returned</div>}
        {r.quantityOrdered != null && Number(r.quantityOrdered) !== Number(r.quantity) && <div className="text-[11px] text-ink-soft">of {fmtQty(r.quantityOrdered)} ordered</div>}
      </div>) },
    { key: "rate", label: "Rate", align: "right", render: (r) => <span className="tabular-nums">{fmt(r.unitPriceInc, sym)}</span> },
    { key: "tax", label: "Tax", align: "right", render: (r) => Number(r.taxRate) > 0 ? <span className="text-ink-soft">{Number(r.taxRate)}%</span> : <span className="text-ink-soft/50">—</span> },
    { key: "amt", label: "Amount", align: "right", render: (r) => <span className="font-semibold tabular-nums">{fmt(r.lineTotal, sym)}</span> },
    { key: "bill", label: "Bill total", sort: "total", align: "right", render: (r) => r.first
      ? <div className="flex flex-col items-end gap-0.5"><span className="font-semibold tabular-nums">{fmt(r.grandTotal, sym)}</span><BillStatus r={r} sym={sym} /></div>
      : null },
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.lineId} rowHref={(r) => `${base}/${r.id}`}
    rowClassName={(r) => `doc-row ${r.first ? "doc-first" : "doc-cont"}`} sort={sort} sortLink={sortLink} empty={empty} />;
}

/** Status under the bill total: draft / cancelled / paid / how much is still due. */
function BillStatus({ r, sym }: { r: DocLine; sym: string }) {
  if (r.status === "cancelled") return <Badge tone="red">Cancelled</Badge>;
  if (r.status === "draft") return <Badge>Kept for later</Badge>;
  const due = Number(r.grandTotal) - Number(r.paidTotal);
  if (Number(r.grandTotal) <= 0.005) return null;
  if (due <= 0.005) return <Badge tone="green">Paid</Badge>;
  return <Badge tone={Number(r.paidTotal) > 0.005 ? "amber" : "red"}>{fmt(due, sym)} due</Badge>;
}
