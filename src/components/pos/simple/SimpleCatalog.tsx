"use client";
import type { RefObject } from "react";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import { CameraScan } from "@/components/shared/CameraScan";
import { TILE_COLOURS, tilePrice } from "../PosCatalog";
import type { Catalog, Item } from "../types";
import { useGrowingList } from "../useGrowingList";
import { useHoldRepeat } from "../useHoldRepeat";

const WEIGH = /^(kg|kgs|g|gm|gms|l|ltr|litre|liter)$/i;

/** SELL screen, left side of the Simple POS: big search, category chips, picture tiles. One tap = one unit added. */
export function SimpleCatalog({
  catalog,
  empty,
  items,
  cat,
  setCat,
  q,
  setQ,
  searchRef,
  onSearchEnter,
  variantsOf,
  priceOf,
  sym,
  onTap,
  onTakeOne,
  inCart,
}: {
  catalog: Catalog;
  /** What to say when no tile matches: still looking on the server, a hint to type more, or nothing matches. */
  empty: "looking" | "hint" | "none";
  items: Item[];
  cat: number | null | "featured";
  setCat: (c: number | null | "featured") => void;
  q: string;
  setQ: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  /** Enter in the search box, or a camera scan (`scanned` = the code read) */
  onSearchEnter: (scanned?: string) => void;
  variantsOf: Map<number, Item[]>;
  priceOf: (i: Item) => number;
  sym: string;
  /** Tile tapped: the item itself, or — when it has variants — the picker opens. */
  onTap: (i: Item, variants: Item[]) => void;
  /** Press and hold a tile in the cart: one fewer (repeats while held; the line goes at 0). */
  onTakeOne?: (variationIds: readonly number[]) => boolean;
  /** Quantity of each tile already in the cart (badge on the tile). */
  inCart?: Map<number, number>;
}) {
  const t = useT();
  const { shown, hasMore, sentinelRef } = useGrowingList(items);
  const hold = useHoldRepeat();
  const topCats = catalog.categories.filter((c) => !c.parentId);
  const hasFeatured = catalog.items.some((i) => i.isFeatured);
  // the same blue top border per category as the classic tiles (docs/mockups/ui-refresh §4)
  const colourOf = (categoryId: number | null) => {
    const idx = categoryId == null ? -1 : catalog.categories.findIndex((c) => c.id === categoryId);
    return TILE_COLOURS[(idx < 0 ? TILE_COLOURS.length - 1 : idx) % TILE_COLOURS.length];
  };
  const chip = (active: boolean, extra = "") =>
    `h-12 shrink-0 rounded-full px-5 text-[16px] font-semibold transition active:scale-95 max-sm:h-9 max-sm:px-4 max-sm:text-[14px] ${active ? "bg-brand text-white shadow" : "bg-white text-ink ring-1 ring-line"} ${extra}`;
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-app">
      {/* phones: the search sits in the blue band above it (docs/mockups/phone.html) */}
      <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-2 max-sm:border-0 max-sm:bg-brand max-sm:pt-0 max-sm:pb-3">
        <div className="relative flex-1">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="pointer-events-none absolute left-4 top-1/2 h-6 w-6 -translate-y-1/2 text-ink-soft max-sm:left-3 max-sm:h-5 max-sm:w-5 max-sm:text-white/75">
            <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
          </svg>
          <input
            ref={searchRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onSearchEnter(); } }}
            placeholder={t("Search or scan")}
            aria-label={t("Search or scan a barcode")}
            className="h-14 w-full rounded-xl border-2 border-line bg-white pl-12 pr-12 text-[18px] focus:border-brand focus:outline-none max-sm:h-11 max-sm:border max-sm:border-white/25 max-sm:bg-white/10 max-sm:pl-10 max-sm:text-[16px] max-sm:text-white max-sm:placeholder:text-white/70 max-sm:focus:border-white/60"
          />
          {q && (
            <button type="button" onClick={() => setQ("")} aria-label={t("Clear search")} className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-[20px] text-ink-soft hover:bg-zebra max-sm:right-0.5 max-sm:text-white">
              ✕
            </button>
          )}
        </div>
        <CameraScan label="" title={t("Scan a barcode with the camera")} onScan={(code) => onSearchEnter(code)}
          className="!h-14 !w-14 shrink-0 justify-center !rounded-xl max-sm:!h-11 max-sm:!w-11 max-sm:!border-white/25 max-sm:!bg-white/10 max-sm:!text-white" />
      </div>
      <div className="flex gap-2 overflow-x-auto border-b border-line bg-white px-3 py-2 max-sm:py-2.5">
        {hasFeatured && <button type="button" onClick={() => setCat("featured")} className={chip(cat === "featured")}>{t("Favourites")}</button>}
        <button type="button" onClick={() => setCat(null)} className={chip(cat == null)}>{t("All")}</button>
        {topCats.map((c) => (
          <button key={c.id} type="button" onClick={() => setCat(c.id)} className={chip(cat === c.id)}>{c.name}</button>
        ))}
      </div>
      <div className="grid flex-1 auto-rows-min grid-cols-3 gap-3 overflow-auto p-3 lg:grid-cols-4 2xl:grid-cols-5 max-sm:gap-2 max-sm:p-2.5">
        {shown.map((i) => {
          const out = i.manageStock && i.stock <= 0;
          const vs = !i.baseVariationId ? variantsOf.get(i.variationId) ?? [] : [];
          const qty = inCart?.get(i.variationId) ?? 0;
          return (
            <button
              key={i.variationId}
              type="button"
              onClick={() => onTap(i, vs)}
              {...hold(qty > 0 && onTakeOne ? () => onTakeOne([i.variationId, ...vs.map((v) => v.variationId)]) : null)}
              aria-label={t("Add {name}, {price} per {unit}", { name: `${i.name}${i.variation !== "DEFAULT" ? ` ${i.variation}` : ""}`, price: fmt(priceOf(i), sym), unit: i.unit ?? "" })}
              style={{ borderTopColor: colourOf(i.categoryId) }}
              className={`relative flex min-h-[120px] select-none flex-col [-webkit-touch-callout:none] overflow-hidden rounded-xl border border-t-[6px] border-line bg-white text-left shadow-[var(--shadow)] transition active:scale-[.97] active:border-accent max-sm:min-h-[100px] max-sm:border-t-4 ${qty > 0 ? "ring-2 ring-accent" : ""} ${out ? "opacity-55" : ""}`}
            >
              {qty > 0 && (
                <span className="absolute top-1 right-1 z-[1] rounded-full bg-accent max-sm:top-auto max-sm:right-1.5 max-sm:bottom-1.5 px-2 py-0.5 text-[12px] font-bold text-white tabular-nums shadow">
                  {Math.round(qty * 1000) / 1000}{i.unit && WEIGH.test(i.unit.trim()) ? ` ${i.unit}` : ""}
                </span>
              )}
              {i.image && (
                // eslint-disable-next-line @next/next/no-img-element -- product photos are user uploads of any size/host
                <img src={i.image} alt="" loading="lazy" decoding="async" className="h-[72px] w-full object-cover max-sm:h-[54px]" />
              )}
              <div className="flex flex-1 flex-col justify-between p-3 max-sm:p-2">
                <div className="line-clamp-2 text-[17px] font-semibold leading-tight max-sm:pr-1 max-sm:text-[14px]">
                  {i.name}
                  {i.variation !== "DEFAULT" && <span className="font-normal text-ink-soft"> · {i.variation}</span>}
                </div>
                <div className="mt-1 flex flex-col items-start gap-0.5">
                  <span className="whitespace-nowrap text-[20px] font-bold tabular-nums leading-none text-ink max-sm:text-[15px]">
                    {tilePrice(priceOf(i), sym)}
                    <span className="text-[13px] font-normal text-ink-soft max-sm:text-[12px]">/{i.unit}</span>
                  </span>
                  <span className="min-h-[18px] text-[12px] font-semibold text-ink-soft max-sm:text-[11.5px]">
                    {out ? <span className="rounded-full bg-stop-soft px-2 py-0.5 text-stop">{t("Out")}</span> : vs.length ? t("{n} kinds", { n: vs.length + 1 }) : i.requiresProcessing ? t("kitchen") : ""}
                  </span>
                </div>
              </div>
            </button>
          );
        })}
        {hasMore && <div ref={sentinelRef} className="col-span-full h-10" aria-hidden />}
        {items.length === 0 && <div className="col-span-full py-16 text-center text-[18px] text-ink-soft">{empty === "looking" ? t("Looking through all items…") : empty === "hint" ? t("Not every item is listed here — search or scan to find the rest.") : t("Nothing found")}</div>}
        {catalog.more && !hasMore && items.length > 0 && cat == null && <div className="col-span-full py-3 text-center text-[15px] text-ink-soft">{t("Not every item is listed here — search or scan to find the rest.")}</div>}
      </div>
    </section>
  );
}
