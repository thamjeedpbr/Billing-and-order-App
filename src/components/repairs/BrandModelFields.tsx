"use client";
import { useState, type ReactNode } from "react";
import { quickAddBrandAction, quickAddModelAction } from "@/app/(app)/repairs/prices/actions";
import { SuggestInput } from "./SuggestFields";
import { toast } from "@/components/ui/toast";
import type { BrandCatalog } from "@/lib/services/repair";

const low = (x: string) => x.trim().toLowerCase();
export type Catalog = BrandCatalog & { add: (kind: "brand" | "model", brand: string, name: string, deviceType?: string) => Promise<string | null> };

/** Repairs › Repair prices' brands held by a form, so a brand added on one item is there for the next. */
export function useCatalog(initial: BrandCatalog): Catalog {
  const [brands, setBrands] = useState(initial.brands);
  const add: Catalog["add"] = async (kind, brand, name, deviceType = "phone") => {
    const at = brands.find((b) => low(b.name) === low(brand));
    if (kind === "model" && !at) { toast("Pick the brand first", "error"); return null; }
    const r = kind === "brand" ? await quickAddBrandAction({ name }) : await quickAddModelAction({ brandId: at!.id, name, category: deviceType });
    if (!r.ok) { toast(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message, "error"); return null; }
    const d = r.data;
    setBrands((bs) => kind === "brand" ? (bs.some((b) => b.id === d.id) ? bs : [...bs, { id: d.id, name: d.name, models: [] }])
      : bs.map((b) => (b.id !== at!.id || b.models.some((m) => m.kind === deviceType && low(m.name) === low(d.name)) ? b : { ...b, models: [...b.models, { name: d.name, kind: deviceType }] })));
    return d.name;
  };
  return { ...initial, brands, add };
}

type Props = {
  brand: string; model: string; set: (p: { brand?: string; model?: string }) => void; catalog: Catalog; brandHint?: string; modelHint?: string; autoFocus?: boolean; /** the kind of item: its own models come first */ deviceType?: string;
  /** brands and models typed on earlier jobs: more suggestions when typing freely */ typed?: { brands: string[]; models: Array<{ brand: string; model: string }> };
};
/** Brand and model of an item: one field each that suggests as you type; any name, or only the list's (Settings › Repair). */
export function BrandModelFields({ brand, model, set, catalog, typed, brandHint, modelHint, autoFocus, deviceType }: Props): ReactNode {
  const { only, canAdd } = catalog;
  const uniq = (xs: string[]) => { const seen = new Set<string>(); return xs.filter((x) => { const k = low(x); return seen.has(k) ? false : (seen.add(k), true); }); };
  const mine = (b: string) => !brand.trim() || !b || low(b) === low(brand);
  const at = catalog.brands.find((b) => low(b.name) === low(brand));
  // the brands that make this kind of item come first
  const makes = (b: { models: Array<{ kind: string }> }) => b.models.some((m) => m.kind === deviceType);
  const brands = uniq([...[...catalog.brands.filter(makes), ...catalog.brands.filter((b) => !makes(b))].map((b) => b.name), ...(only ? [] : typed?.brands ?? [])]);
  const sameKind = (ms: Array<{ name: string; kind: string }>) => [...ms.filter((m) => m.kind === deviceType), ...ms.filter((m) => m.kind !== deviceType)].map((m) => m.name);
  const models = only ? uniq(sameKind(at?.models ?? [])) : uniq([
    ...catalog.brands.filter((b) => mine(b.name)).flatMap((b) => sameKind(b.models)),
    ...(typed?.models ?? []).filter((m) => mine(m.brand)).map((m) => m.model),
  ]);
  // from the list only: another brand means another model
  const setBrand = (v: string) => set(only && low(v) !== low(brand) ? { brand: v, model: "" } : { brand: v });
  return (
    <>
      <SuggestInput label="Brand" value={brand} onChange={setBrand} options={brands} only={only} onAdd={canAdd ? (n) => catalog.add("brand", "", n) : undefined} placeholder={only ? undefined : brandHint} max={80} autoFocus={autoFocus} />
      <SuggestInput label="Model" value={model} onChange={(v) => set({ model: v })} options={models} only={only} onAdd={canAdd && at ? (n) => catalog.add("model", brand, n, deviceType) : undefined} placeholder={only ? (at || model ? undefined : "Pick the brand first") : modelHint} max={120} disabled={only && !at && !model} />
    </>
  );
}
