"use client";
import type { RefObject } from "react";
import Link from "next/link";
import { Badge, Kbd } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { itemName } from "@/lib/format";
import type { Catalog, Item } from "./types";

/** Left pane of the Classic POS: search / scan box, category chips and the product tiles. */
export function PosCatalog({
  mobilePane,
  searchRef,
  q,
  setQ,
  onSearchEnter,
  items,
  draftId,
  catalog,
  cat,
  setCat,
  variantsOf,
  groupVariants,
  setGroupVariants,
  add,
  priceOf,
  sym,
  onMoreVariants,
}: {
  mobilePane: "products" | "cart";
  searchRef: RefObject<HTMLInputElement | null>;
  q: string;
  setQ: (q: string) => void;
  onSearchEnter: () => void;
  /** Tiles to show (already filtered by tab / search / grouping). */
  items: Item[];
  draftId: number | null;
  catalog: Catalog;
  cat: number | null | "featured";
  setCat: (c: number | null | "featured") => void;
  /** core item variation id → its variants */
  variantsOf: Map<number, Item[]>;
  groupVariants: boolean;
  setGroupVariants: (v: boolean) => void;
  add: (i: Item, qty?: number) => void;
  priceOf: (i: Item) => number;
  sym: string;
  /** "+n more" on a tile: open the variant picker sheet for that item. */
  onMoreVariants: (i: Item) => void;
}) {
  const topCats = catalog.categories.filter((c) => !c.parentId);
  return (
    <section className={`${mobilePane === "products" ? "flex" : "hidden"} min-w-0 flex-1 flex-col border-line bg-app md:flex md:border-r`}>
      <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-2">
        <div className="relative flex-1">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft">
            <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
          </svg>
          <input
            ref={searchRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onSearchEnter();
              }
            }}
            autoFocus
            placeholder="Search or scan barcode…"
            title="Search or scan barcode — Enter adds the first match"
            className="h-10 w-full rounded-md border border-line bg-white pl-8 pr-12 text-[14px] focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
          />
          <span className="absolute right-2 top-1/2 -translate-y-1/2">
            <Kbd>F3</Kbd>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden text-[12px] text-ink-soft sm:inline">{items.length} items</span>
          <Link
            href={draftId ? `/sales/${draftId}/edit` : "/sales/new"}
            className="flex items-center gap-1.5 rounded-md border border-line bg-zinc-50 px-2.5 py-1 text-xs font-medium text-ink transition hover:border-brand hover:bg-brand-soft hover:text-brand"
            title={draftId ? "Open this parked bill in the detailed bill screen" : "Switch to the detailed bill screen"}
          >
            <span className="text-[13px]">📄</span>
            <span className="hidden sm:inline">{draftId ? "Edit in detail" : "Detailed bill"}</span>
          </Link>
        </div>
      </div>
      <div className="flex gap-1 overflow-x-auto border-b border-line bg-white px-3 py-1.5">
        {catalog.items.some((i) => i.isFeatured) && (
          <button onClick={() => setCat("featured")} title="Featured items" className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium ${cat === "featured" ? "bg-amber-500 text-white" : "bg-amber-50 text-amber-700 hover:bg-amber-100"}`}>
            ★ Featured
          </button>
        )}
        <button onClick={() => setCat(null)} className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium ${cat == null ? "bg-brand text-white" : "bg-zebra hover:bg-line-soft"}`}>
          All
        </button>
        {topCats.map((c) => (
          <button key={c.id} onClick={() => setCat(c.id)} className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium ${cat === c.id ? "bg-brand text-white" : "bg-zebra hover:bg-line-soft"}`}>
            {c.name}
          </button>
        ))}
        {variantsOf.size > 0 && (
          <div className="ml-auto flex shrink-0 items-center rounded-full bg-zebra p-0.5 text-[12px] font-medium" title="How variants (e.g. Broiler - Alpha) show">
            <span className="px-2 text-ink-soft">Variants</span>
            {([[true, "Grouped"], [false, "Separate"]] as const).map(([v, label]) => (
              <button key={label} onClick={() => setGroupVariants(v)} className={`rounded-full px-2.5 py-0.5 ${groupVariants === v ? "bg-brand text-white" : "text-ink-soft hover:text-ink"}`}>{label}</button>
            ))}
          </div>
        )}
      </div>
      <div className="grid flex-1 auto-rows-min grid-cols-2 gap-2 overflow-auto p-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {items.map((i) => {
          const out = i.manageStock && i.stock <= 0;
          const vs = groupVariants && !i.baseVariationId ? variantsOf.get(i.variationId) ?? [] : [];
          const MAX_CHIPS = 4;
          return (
            <div
              key={i.variationId}
              className={`flex flex-col rounded-lg border border-line bg-white shadow-[var(--shadow)] hover:border-brand ${out && !vs.length ? "opacity-60" : ""}`}
            >
              <button
                onClick={() => add(i, 1)}
                title={vs.length ? `Add ${i.name} (no variant) — or tap a variant below` : undefined}
                className={`group flex h-24 flex-col justify-between rounded-lg p-2.5 text-left hover:bg-brand-soft active:scale-[.98] ${vs.length ? "rounded-b-none" : ""} ${out && vs.length ? "opacity-60" : ""}`}
              >
                <div className="line-clamp-2 text-[13px] font-semibold leading-tight">
                  {i.name}
                  {i.variation !== "DEFAULT" && <span className="font-normal text-ink-soft"> - {i.variation}</span>}
                </div>
                <div className="flex items-end justify-between">
                  <span className="text-[15px] font-bold tabular-nums text-brand-2">
                    {fmt(priceOf(i), sym)}
                    <span className="text-[10.5px] font-medium text-ink-soft">/{i.unit}</span>
                  </span>
                  <span className="text-[10.5px] text-ink-soft">
                    {i.manageStock ? out ? <Badge tone="red">out</Badge> : `${i.stock} ${i.unit}` : ""}
                    {i.requiresProcessing ? " ✂" : ""}
                  </span>
                </div>
              </button>
              {vs.length > 0 && (
                <div className="flex flex-wrap gap-1 border-t border-dashed border-line px-1.5 py-1.5">
                  {vs.slice(0, vs.length > MAX_CHIPS ? MAX_CHIPS - 1 : MAX_CHIPS).map((v) => {
                    const vOut = v.manageStock && v.stock <= 0;
                    const own = Math.abs(priceOf(v) - priceOf(i)) > 0.00005;
                    return (
                      <button
                        key={v.variationId}
                        onClick={() => add(v, 1)}
                        title={`Add ${itemName(v.name, v.variation)} · ${fmt(priceOf(v), sym)}`}
                        className={`max-w-full truncate rounded-full border border-brand/30 bg-brand-soft px-2 py-0.5 text-[11.5px] font-medium text-brand-2 hover:bg-brand hover:text-white active:scale-95 ${vOut ? "opacity-50" : ""}`}
                      >
                        {v.variation}
                        {own && <span className="ml-1 tabular-nums opacity-75">{fmt(priceOf(v), sym)}</span>}
                      </button>
                    );
                  })}
                  {vs.length > MAX_CHIPS && (
                    <button onClick={() => onMoreVariants(i)} className="rounded-full border border-line bg-zebra px-2 py-0.5 text-[11.5px] font-medium text-ink-soft hover:border-brand hover:text-brand">
                      +{vs.length - (MAX_CHIPS - 1)} more
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {items.length === 0 && <div className="col-span-full py-10 text-center text-ink-soft">No products match.</div>}
      </div>
    </section>
  );
}
