"use client";
import Link from "next/link";
import { memo, useMemo } from "react";
import { PotIcon } from "@/components/display/icons";
import { fmt } from "@/components/documents/money";
import { itemName } from "@/lib/format";
import type { Catalog, Item } from "./types";
import { useGrowingList } from "./useGrowingList";
import { useHoldRepeat } from "./useHoldRepeat";

/** Tile top-border colours, one per category in catalog order (docs/mockups/ui-refresh §4). */
export const TILE_COLOURS = ["#0B3D91", "#1A5FE0", "#5B8DEF", "#9DBCF5", "#CFE0FA"];
/** "₹170.00" reads as "₹170" on a tile; a price with paise keeps them. */
export const tilePrice = (v: number, sym: string) => fmt(v, sym).replace(/\.00$/, "");

/** Left pane of the Classic POS: category chips and the product tiles (the search / scan box lives in the top band). */
// memo: the grid redraws only when what it shows changes — not on every key press in the search box or cart field
export const PosCatalog = memo(function PosCatalog({
  mobilePane,
  items,
  draftId,
  catalog,
  empty,
  cat,
  setCat,
  variantsOf,
  groupVariants,
  setGroupVariants,
  add,
  takeOne,
  priceOf,
  sym,
  onMoreVariants,
  inCart,
}: {
  mobilePane: "products" | "cart";
  /** Tiles to show (already filtered by tab / search / grouping). */
  items: Item[];
  draftId: number | null;
  catalog: Catalog;
  /** What to say when no tile matches: still looking on the server, a hint to type more, or nothing matches. */
  empty: "looking" | "hint" | "none";
  cat: number | null | "featured";
  setCat: (c: number | null | "featured") => void;
  /** core item variation id → its variants */
  variantsOf: Map<number, Item[]>;
  groupVariants: boolean;
  setGroupVariants: (v: boolean) => void;
  add: (i: Item, qty?: number) => void;
  /** Press and hold a tile in the cart: one fewer (repeats while held; the line goes at 0). */
  takeOne: (variationIds: readonly number[]) => boolean;
  priceOf: (i: Item) => number;
  sym: string;
  /** "+n more" on a tile: open the variant picker sheet for that item. */
  onMoreVariants: (i: Item) => void;
  /** variation id → quantity already in the cart (the tile gets a blue ring and a qty pill). */
  inCart: Map<number, { qty: number; unit: string }>;
}) {
  const { shown, hasMore, sentinelRef } = useGrowingList(items);
  const hold = useHoldRepeat();
  const topCats = catalog.categories.filter((c) => !c.parentId);
  const catIndex = useMemo(() => new Map(catalog.categories.map((c, k) => [c.id, k])), [catalog.categories]);
  const colourOf = (categoryId: number | null) => {
    const idx = categoryId == null ? -1 : catIndex.get(categoryId) ?? -1;
    return TILE_COLOURS[(idx < 0 ? TILE_COLOURS.length - 1 : idx) % TILE_COLOURS.length];
  };
  const chip = (on: boolean) =>
    `flex h-9 shrink-0 items-center rounded-lg border px-3.5 text-[14px] font-medium whitespace-nowrap active:translate-y-px ${on ? "border-brand bg-brand text-white" : "border-line bg-white text-ink hover:border-[#b9c6d8] hover:bg-zebra"}`;
  const small = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 text-[13px] font-medium text-ink-soft hover:border-[#b9c6d8] hover:text-ink";
  return (
    <section className={`${mobilePane === "products" ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col bg-app md:flex`}>
      <div className="flex items-center gap-2 overflow-x-auto px-3 pt-3 sm:px-4">
        {catalog.items.some((i) => i.isFeatured) && (
          <button type="button" onClick={() => setCat("featured")} title="Favourites" className={chip(cat === "featured")}>
            Favourites
          </button>
        )}
        <button type="button" onClick={() => setCat(null)} className={chip(cat == null)}>
          All items
        </button>
        {topCats.map((c) => (
          <button key={c.id} type="button" onClick={() => setCat(c.id)} className={chip(cat === c.id)}>
            {c.name}
          </button>
        ))}
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
          <span className="hidden text-[13px] text-ink-soft lg:inline">{items.length} items</span>
          {variantsOf.size > 0 && (
            <span className="inline-flex h-9 items-center rounded-lg border border-line bg-white p-[3px] text-[13px] font-medium" title="How variants (e.g. Broiler - Alpha) show">
              {([[true, "Grouped"], [false, "Separate"]] as const).map(([v, label]) => (
                <button key={label} type="button" onClick={() => setGroupVariants(v)} className={`rounded-md px-2.5 py-1 ${groupVariants === v ? "bg-brand text-white" : "text-ink-soft hover:text-ink"}`}>{label}</button>
              ))}
            </span>
          )}
          <Link
            href={draftId ? `/sales/${draftId}/edit` : "/sales/new"}
            className={small}
            title={draftId ? "Open this bill in the detailed bill screen" : "Switch to the detailed bill screen"}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4"><path strokeLinecap="round" strokeLinejoin="round" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path strokeLinecap="round" strokeLinejoin="round" d="M14 2v6h6M8 13h8M8 17h8" /></svg>
            <span className="hidden sm:inline">{draftId ? "Edit in detail" : "Detailed bill"}</span>
          </Link>
        </span>
      </div>
      <div className="grid flex-1 auto-rows-min grid-cols-2 gap-2 overflow-auto px-3 pb-3 pt-2.5 sm:grid-cols-4 sm:px-4 lg:grid-cols-5 xl:grid-cols-6">
        {shown.map((i) => {
          const out = i.manageStock && i.stock <= 0;
          const vs = groupVariants && !i.baseVariationId ? variantsOf.get(i.variationId) ?? [] : [];
          const MAX_CHIPS = 4;
          const held = inCart.get(i.variationId);
          return (
            <div
              key={i.variationId}
              style={{ borderTopColor: colourOf(i.categoryId) }}
              className={`relative flex flex-col rounded-lg border border-t-[5px] bg-white ${held ? "border-accent shadow-[0_0_0_2px_var(--accent)]" : "border-line hover:border-accent"} ${out && !vs.length ? "opacity-60" : ""}`}
            >
              {held && (
                <span className="pointer-events-none absolute right-1.5 top-1.5 z-[1] rounded-full bg-accent px-2 py-px text-[12px] font-semibold text-white tabular-nums">
                  {held.qty} {held.unit}
                </span>
              )}
              <button
                type="button"
                onClick={() => add(i, 1)}
                {...hold(held ? () => takeOne([i.variationId]) : null)}
                title={vs.length ? `Add ${i.name} (no variant) — or tap a variant below${held ? " · hold to take one off" : ""}` : held ? "Tap to add one · hold to take one off" : undefined}
                className={`flex min-h-[87px] select-none [-webkit-touch-callout:none] flex-1 flex-col rounded-[0_0_7px_7px] px-2.5 pb-2 pt-1.5 text-left hover:bg-brand-soft active:scale-[.98] ${vs.length ? "rounded-b-none" : ""} ${out && vs.length ? "opacity-60" : ""}`}
              >
                <div className={`line-clamp-2 text-[15px] font-semibold leading-[1.2] ${held ? "pr-14" : ""}`}>
                  {i.name}
                  {i.variation !== "DEFAULT" && <span className="font-normal text-ink-soft"> · {i.variation}</span>}
                </div>
                <div className="mt-auto flex items-baseline justify-between gap-2 pt-1">
                  <b className="whitespace-nowrap text-[17px] font-bold tabular-nums leading-none text-ink">
                    {tilePrice(priceOf(i), sym)}
                    <small className="text-[12.5px] font-normal text-ink-soft"> per {i.unit}</small>
                  </b>
                  <small className={`whitespace-nowrap text-[12.5px] ${out ? "font-semibold text-stop" : "text-ink-soft"}`}>
                    {i.manageStock ? (out ? "Out" : `${i.stock} ${i.unit}`) : ""}
                    {i.requiresProcessing && <span title="Goes to the kitchen" aria-label="kitchen"><PotIcon className="ml-1 inline-block h-4 w-4 align-[-3px]" /></span>}
                  </small>
                </div>
              </button>
              {vs.length > 0 && (
                <div className="flex flex-wrap gap-1 border-t border-dashed border-line px-1.5 py-1.5">
                  {vs.slice(0, vs.length > MAX_CHIPS ? MAX_CHIPS - 1 : MAX_CHIPS).map((v) => {
                    const vOut = v.manageStock && v.stock <= 0;
                    const own = Math.abs(priceOf(v) - priceOf(i)) > 0.00005;
                    const vHeld = inCart.get(v.variationId);
                    return (
                      <button
                        key={v.variationId}
                        type="button"
                        onClick={() => add(v, 1)}
                        {...hold(vHeld ? () => takeOne([v.variationId]) : null)}
                        title={`Add ${itemName(v.name, v.variation)} · ${fmt(priceOf(v), sym)}${vHeld ? " · hold to take one off" : ""}`}
                        className={`max-w-full select-none [-webkit-touch-callout:none] truncate rounded-full border px-2 py-0.5 text-[12px] font-medium active:scale-95 ${vHeld ? "border-accent bg-accent text-white" : "border-[#c9d9f8] bg-brand-soft text-accent-2 hover:border-accent hover:bg-accent hover:text-white"} ${vOut ? "opacity-50" : ""}`}
                      >
                        {v.variation}
                        {own && <span className="ml-1 tabular-nums opacity-80">{tilePrice(priceOf(v), sym)}</span>}
                        {vHeld && <span className="ml-1 tabular-nums">× {vHeld.qty}</span>}
                      </button>
                    );
                  })}
                  {vs.length > MAX_CHIPS && (
                    <button type="button" onClick={() => onMoreVariants(i)} className="rounded-full border border-line bg-white px-2 py-0.5 text-[12px] font-medium text-ink-soft hover:border-accent hover:text-accent">
                      +{vs.length - (MAX_CHIPS - 1)} more
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {hasMore && <div ref={sentinelRef} className="col-span-full h-10" aria-hidden />}
        {items.length === 0 && <div className="col-span-full py-10 text-center text-[14px] text-ink-soft">{empty === "looking" ? "No products match yet — looking through all items…" : empty === "hint" ? "Not every item is listed here — search or scan to find the rest." : "No products match."}</div>}
        {catalog.more && !hasMore && items.length > 0 && cat == null && <div className="col-span-full py-3 text-center text-[13px] text-ink-soft">Not every item is listed here — search or scan to find the rest.</div>}
      </div>
    </section>
  );
});
