"use client";
import { useState, type ReactNode } from "react";
import { addBrandAction, addModelAction } from "@/app/(app)/products/brands/actions";
import { SuggestInput } from "./SuggestFields";
import { toast } from "@/components/ui/toast";
import type { BrandCatalog } from "@/lib/services/repair";

const low = (x: string) => x.trim().toLowerCase();
export type Catalog = BrandCatalog & { add: (kind: "brand" | "model", brand: string, name: string) => Promise<string | null> };

/** The shared brand list held by a form, so a brand added on one item is there for the next. */
export function useCatalog(initial: BrandCatalog): Catalog {
  const [brands, setBrands] = useState(initial.brands);
  const add: Catalog["add"] = async (kind, brand, name) => {
    const at = brands.find((b) => low(b.name) === low(brand));
    if (kind === "model" && !at) { toast("Pick the brand first", "error"); return null; }
    const r = kind === "brand" ? await addBrandAction({ name }) : await addModelAction({ brandId: at!.id, name });
    if (!r.ok) { toast(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message, "error"); return null; }
    const d = r.data;
    setBrands((bs) => kind === "brand" ? (bs.some((b) => b.id === d.id) ? bs : [...bs, { id: d.id, name: d.name, models: [] }])
      : bs.map((b) => (b.id !== at!.id || b.models.some((m) => m.id === d.id) ? b : { ...b, models: [...b.models, { id: d.id, name: d.name }] })));
    return d.name;
  };
  return { ...initial, brands, add };
}

type Props = {
  brand: string; model: string; set: (p: { brand?: string; model?: string }) => void; catalog: Catalog; brandHint?: string; modelHint?: string; autoFocus?: boolean;
  /** brands and models typed on earlier jobs: more suggestions when typing freely */ typed?: { brands: string[]; models: Array<{ brand: string; model: string }> };
};
/** Brand and model of an item: one field each that suggests as you type; any name, or only the list's (Settings › Repair). */
export function BrandModelFields({ brand, model, set, catalog, typed, brandHint, modelHint, autoFocus }: Props): ReactNode {
  const { only, canAdd } = catalog;
  const uniq = (xs: string[]) => xs.filter((x, i) => xs.findIndex((y) => low(y) === low(x)) === i);
  const mine = (b: string) => !brand.trim() || !b || low(b) === low(brand);
  const at = catalog.brands.find((b) => low(b.name) === low(brand));
  const brands = uniq([...catalog.brands.map((b) => b.name), ...(only ? [] : typed?.brands ?? [])]);
  const models = only ? at?.models.map((m) => m.name) ?? [] : uniq([
    ...catalog.brands.filter((b) => mine(b.name)).flatMap((b) => b.models.map((m) => m.name)),
    ...(typed?.models ?? []).filter((m) => mine(m.brand)).map((m) => m.model),
  ]);
  // from the list only: another brand means another model
  const setBrand = (v: string) => set(only && low(v) !== low(brand) ? { brand: v, model: "" } : { brand: v });
  return (
    <>
      <SuggestInput label="Brand" value={brand} onChange={setBrand} options={brands} only={only} onAdd={canAdd ? (n) => catalog.add("brand", "", n) : undefined} placeholder={only ? undefined : brandHint} max={80} autoFocus={autoFocus} />
      <SuggestInput label="Model" value={model} onChange={(v) => set({ model: v })} options={models} only={only} onAdd={canAdd && at ? (n) => catalog.add("model", brand, n) : undefined} placeholder={only ? (at || model ? undefined : "Pick the brand first") : modelHint} max={120} disabled={only && !at && !model} />
    </>
  );
}
