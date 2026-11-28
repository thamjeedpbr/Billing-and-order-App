"use client";
import Link from "next/link";
import { Badge } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import type { PriceRow } from "@/lib/services/price-update";
import { usePriceEdits, type PriceField } from "./PriceUpdate";

/**
 * The price grid of Inventory › Price update: one row per priced item, every price a field. Edits go to the
 * provider (PriceUpdate.tsx) and are marked until saved. Enter / ↓ moves down a row, ↑ up, in the same column.
 */
export function PriceGrid({ initial, loadMore, groups, canPurchase, sort, sortLink, empty }: {
  initial: Page<PriceRow>; loadMore: (page: number) => Promise<{ rows: PriceRow[]; total: number }>; groups: Array<{ id: number; name: string }>;
  canPurchase: boolean; sort: string; sortLink: string; empty: React.ReactNode;
}) {
  const fields: Array<{ f: PriceField; label: string; sort: string; hint?: string }> = [
    ...(canPurchase ? [{ f: "purchase" as const, label: "Purchase", sort: "purchase", hint: "exc tax" }] : []),
    { f: "sell", label: "Selling", sort: "sell", hint: "inc tax" },
    ...groups.map((g) => ({ f: String(g.id) as PriceField, label: g.name, sort: `g${g.id}`, hint: "price group" })),
  ];
  const cols: Col<PriceRow>[] = [
    { key: "name", label: "Product", sort: "name", mobile: "title", render: (r) => (
      <div className="min-w-0 max-w-[320px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <Link prefetch={false} href={`/products/${r.productId}`} className="font-medium text-brand hover:underline" tabIndex={-1}>{r.name}</Link>
          {r.variation && <span className="text-[12.5px] text-ink">— {r.variation}</span>}
          {!r.isActive && <Badge tone="red">inactive</Badge>}
        </div>
        {(r.category || r.brand) && <div className="truncate text-[11.5px] text-ink-soft">{[r.category, r.brand].filter(Boolean).join(" · ")}</div>}
      </div>) },
    { key: "sku", label: "SKU", sort: "sku", mobile: "sub", render: (r) => <span className="font-mono text-[12px]">{r.sku}</span> },
    ...fields.map((x, ci): Col<PriceRow> => ({
      key: `f${x.f}`, align: "right", sort: x.sort, mobile: "sub", className: "!py-1 w-[118px]",
      label: <span className="inline-flex flex-col items-end leading-tight">{x.label}{x.hint && <span className="text-[10px] font-normal normal-case tracking-normal opacity-70">{x.hint}</span>}</span>,
      render: (r, i) => <PriceInput r={r} f={x.f} row={i} col={ci} label={`${x.label} price of ${r.name}${r.variation ? ` ${r.variation}` : ""}`} />,
      card: (r, i) => <label className="flex items-center justify-between gap-2"><span>{x.label}</span><PriceInput r={r} f={x.f} row={i} col={ci} label={`${x.label} price of ${r.name}`} /></label>,
    })),
  ];
  return <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.variationId} sort={sort} sortLink={sortLink} empty={empty} />;
}

function PriceInput({ r, f, row, col, label }: { r: PriceRow; f: PriceField; row: number; col: number; label: string }) {
  const p = usePriceEdits();
  const edited = p.edited(r, f), invalid = p.invalid(r, f);
  const move = (el: HTMLInputElement, dr: number) => {
    // both the table and the phone cards render a field: stay in the one being used
    const scope = el.closest("table, ul") ?? document;
    const next = scope.querySelector<HTMLInputElement>(`input[data-pcell="${row + dr}:${col}"]`);
    if (next) { next.focus(); next.select(); }
  };
  return (
    <input value={p.value(r, f)} inputMode="decimal" aria-label={label} data-pcell={`${row}:${col}`} placeholder={f === "purchase" || f === "sell" ? "0" : "—"}
      title={invalid ? "Not a price" : edited ? "Changed — not saved yet (Esc puts it back)" : f !== "purchase" && f !== "sell" ? "Empty = the selling price applies" : undefined}
      onChange={(e) => p.set(r, f, e.target.value)} onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); move(e.currentTarget, 1); }
        else if (e.key === "ArrowUp") { e.preventDefault(); move(e.currentTarget, -1); }
        else if (e.key === "Escape" && edited) { e.preventDefault(); e.stopPropagation(); p.revert(r, f); }
      }}
      className={["h-7 w-[104px] rounded-md border px-2 text-right text-[13px] tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/20",
        invalid ? "border-red-400 bg-red-50 text-red-800" : edited ? "border-amber-400 bg-amber-100 font-semibold" : "border-line bg-white"].join(" ")} />
  );
}
