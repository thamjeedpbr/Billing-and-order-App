"use client";
import type { RefObject } from "react";
import { fmt } from "@/components/documents/money";
import { useT } from "@/lib/i18n";
import type { Catalog, Item } from "../types";

/** Soft tile colours by category when a product has no photo (docs/22 §4.2). */
const COLOURS = ["#2f6fed", "#d97706", "#059669", "#dc2626", "#7c3aed", "#0891b2", "#be185d", "#4d7c0f"];
export const tileColour = (categoryId: number | null) => COLOURS[Math.abs(categoryId ?? 0) % COLOURS.length];
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");

/** SELL screen, left side of the Simple POS: big search, category chips, picture tiles. One tap = one unit added. */
export function SimpleCatalog({
  catalog,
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
}: {
  catalog: Catalog;
  items: Item[];
  cat: number | null | "featured";
  setCat: (c: number | null | "featured") => void;
  q: string;
  setQ: (q: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  onSearchEnter: () => void;
  variantsOf: Map<number, Item[]>;
  priceOf: (i: Item) => number;
  sym: string;
  /** Tile tapped: the item itself, or — when it has variants — the picker opens. */
  onTap: (i: Item, variants: Item[]) => void;
}) {
  const t = useT();
  const topCats = catalog.categories.filter((c) => !c.parentId);
  const hasFeatured = catalog.items.some((i) => i.isFeatured);
  const chip = (active: boolean, extra = "") =>
    `h-12 shrink-0 rounded-full px-5 text-[16px] font-semibold transition active:scale-95 ${active ? "bg-brand text-white shadow" : "bg-white text-ink ring-1 ring-line"} ${extra}`;
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-app">
      <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-2">
        <div className="relative flex-1">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="pointer-events-none absolute left-4 top-1/2 h-6 w-6 -translate-y-1/2 text-ink-soft">
            <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
          </svg>
          <input
            ref={searchRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onSearchEnter(); } }}
            placeholder={t("Search or scan")}
            aria-label={t("Search or scan a barcode")}
            className="h-14 w-full rounded-xl border-2 border-line bg-white pl-12 pr-12 text-[18px] focus:border-brand focus:outline-none"
          />
          {q && (
            <button type="button" onClick={() => setQ("")} aria-label={t("Clear search")} className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-[20px] text-ink-soft hover:bg-zebra">
              ✕
            </button>
          )}
        </div>
      </div>
      <div className="flex gap-2 overflow-x-auto border-b border-line bg-white px-3 py-2">
        {hasFeatured && <button type="button" onClick={() => setCat("featured")} className={chip(cat === "featured", cat === "featured" ? "!bg-amber-500" : "!text-amber-700")}>{t("★ Favourites")}</button>}
        <button type="button" onClick={() => setCat(null)} className={chip(cat == null)}>{t("All")}</button>
        {topCats.map((c) => (
          <button key={c.id} type="button" onClick={() => setCat(c.id)} className={chip(cat === c.id)}>{c.name}</button>
        ))}
      </div>
      <div className="grid flex-1 auto-rows-min grid-cols-2 gap-3 overflow-auto p-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
        {items.map((i) => {
          const out = i.manageStock && i.stock <= 0;
          const vs = !i.baseVariationId ? variantsOf.get(i.variationId) ?? [] : [];
          return (
            <button
              key={i.variationId}
              type="button"
              onClick={() => onTap(i, vs)}
              aria-label={t("Add {name}, {price} per {unit}", { name: `${i.name}${i.variation !== "DEFAULT" ? ` ${i.variation}` : ""}`, price: fmt(priceOf(i), sym), unit: i.unit ?? "" })}
              className={`flex min-h-[150px] flex-col overflow-hidden rounded-2xl border-2 border-line bg-white text-left shadow-[var(--shadow)] transition active:scale-[.97] active:border-brand ${out ? "opacity-55" : ""}`}
            >
              {i.image ? (
                // eslint-disable-next-line @next/next/no-img-element -- product photos are user uploads of any size/host
                <img src={i.image} alt="" className="h-[72px] w-full object-cover" />
              ) : (
                <div className="flex h-[72px] w-full items-center justify-center text-[30px] font-black text-white" style={{ background: tileColour(i.categoryId) }}>
                  {initials(i.name)}
                </div>
              )}
              <div className="flex flex-1 flex-col justify-between p-2.5">
                <div className="line-clamp-2 text-[17px] font-semibold leading-tight">
                  {i.name}
                  {i.variation !== "DEFAULT" && <span className="font-normal text-ink-soft"> · {i.variation}</span>}
                </div>
                <div className="mt-1 flex items-end justify-between gap-1">
                  <span className="text-[20px] font-bold tabular-nums leading-none text-brand-2">
                    {fmt(priceOf(i), sym)}
                    <span className="text-[12px] font-medium text-ink-soft">/{i.unit}</span>
                  </span>
                  <span className="text-[12px] font-semibold text-ink-soft">
                    {out ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-red-700">{t("Out")}</span> : vs.length ? t("{n} kinds", { n: vs.length + 1 }) : i.requiresProcessing ? t("✂ cut") : ""}
                  </span>
                </div>
              </div>
            </button>
          );
        })}
        {items.length === 0 && <div className="col-span-full py-16 text-center text-[18px] text-ink-soft">{t("Nothing found")}</div>}
      </div>
    </section>
  );
}
