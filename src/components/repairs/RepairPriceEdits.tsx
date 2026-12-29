"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { priceKey, readPrice, samePrice, shownPrice, tidyName, type PriceKey } from "@/lib/repair-price-shape";
import type { RepairPriceOptions, RepairPriceQuery, RepairPriceRights, RepairPriceRow } from "@/lib/services/repair-prices";
import { listedPricesAction, saveRepairPricesAction } from "@/app/(app)/repairs/prices/actions";

/**
 * Repairs › Repair prices, client side (modules/repair.md §Repair prices). The provider sits above the filters and the
 * grid, so edits survive a new search, filter or price group: new, renamed, removed and priced models are kept here,
 * marked in the grid, and saved together from the floating button (or Ctrl+S). Same idea as products/PriceUpdate.tsx.
 */
type Edit = { name?: string; remove?: boolean; prices: Partial<Record<PriceKey, string>> };
type NewRow = { id: number; category: string; brand: string; name: string; prices: Partial<Record<PriceKey, string>> };
type Ctx = {
  options: RepairPriceOptions; rights: RepairPriceRights; query: RepairPriceQuery;
  /** the price group shown: 0 = Normal */ group: number; setGroup: (g: number) => void;
  newRows: RepairPriceRow[]; addRow: () => void;
  name: (r: RepairPriceRow) => string; setName: (r: RepairPriceRow, v: string) => void; nameEdited: (r: RepairPriceRow) => boolean;
  setBrand: (r: RepairPriceRow, v: string) => void;
  price: (r: RepairPriceRow, k: PriceKey) => string; setPrice: (r: RepairPriceRow, k: PriceKey, v: string) => void; priceEdited: (r: RepairPriceRow, k: PriceKey) => boolean; revert: (r: RepairPriceRow, k: PriceKey) => void;
  removed: (r: RepairPriceRow) => boolean; toggleRemove: (r: RepairPriceRow) => void;
  fill: (chargeId: number, value: string) => Promise<void>;
  hasEdits: boolean; /** the list on the server changed by other means (Excel, phone list, brand): read it again */ reload: () => void;
};
const PriceCtx = createContext<Ctx | null>(null);
export const useRepairPrices = () => { const c = useContext(PriceCtx); if (!c) throw new Error("RepairPriceProvider missing"); return c; };
export const badPrice = (v: string) => !readPrice(v).ok;
let seq = 0;

export function RepairPriceProvider({ options, rights, query, children }: { options: RepairPriceOptions; rights: RepairPriceRights; query: RepairPriceQuery; children: ReactNode }) {
  const router = useRouter();
  const [picked, setGroup] = useState(0);
  const group = options.groups.some((g) => g.id === picked) ? picked : 0;
  const [edits, setEdits] = useState<Record<number, Edit>>({});
  const [fresh, setFresh] = useState<NewRow[]>([]);
  /** saved here, not yet in the loaded rows */
  const [saved, setSaved] = useState<Record<number, Edit>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = useCallback((id: number, fn: (e: Edit) => Edit) => {
    setError(null);
    setEdits((all) => {
      const e = fn(all[id] ?? { prices: {} }), n = { ...all };
      if (e.name === undefined && !e.remove && !Object.keys(e.prices).length) delete n[id]; else n[id] = e;
      return n;
    });
  }, []);
  const patchNew = useCallback((id: number, fn: (r: NewRow) => NewRow) => { setError(null); setFresh((xs) => xs.map((x) => (x.id === id ? fn(x) : x))); }, []);
  const baseName = useCallback((r: RepairPriceRow) => saved[r.id]?.name ?? r.name, [saved]);
  const basePrice = useCallback((r: RepairPriceRow, k: PriceKey) => saved[r.id]?.prices[k] ?? shownPrice(r.prices[k]), [saved]);
  const setPrice = useCallback((r: RepairPriceRow, k: PriceKey, v: string) => {
    if (r.id < 0) { patchNew(r.id, (x) => ({ ...x, prices: { ...x.prices, [k]: v } })); return; }
    patch(r.id, (e) => { const prices = { ...e.prices }; if (samePrice(v, basePrice(r, k))) delete prices[k]; else prices[k] = v; return { ...e, prices }; });
  }, [patch, patchNew, basePrice]);

  const fill = useCallback(async (chargeId: number, value: string) => {
    const key = priceKey(chargeId, group);
    const r = await listedPricesAction({ query, key });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    setError(null);
    setFresh((xs) => xs.map((x) => ({ ...x, prices: { ...x.prices, [key]: value } })));
    setEdits((all) => {
      const n = { ...all };
      for (const m of r.data) {
        const e = n[m.id] ?? { prices: {} }, prices = { ...e.prices };
        if (samePrice(value, m.value)) delete prices[key]; else prices[key] = value;
        if (e.name === undefined && !e.remove && !Object.keys(prices).length) delete n[m.id]; else n[m.id] = { ...e, prices };
      }
      return n;
    });
    toast(`Filled ${r.data.length} model${r.data.length === 1 ? "" : "s"}. Press Save changes to keep it.`);
  }, [group, query]);

  const addRow = useCallback(() => {
    setFresh((xs) => [{ id: -(++seq), category: query.category, brand: options.brands.find((b) => b.id === query.brandId)?.name ?? "", name: "", prices: {} }, ...xs]);
    setTimeout(() => [...document.querySelectorAll<HTMLInputElement>("[data-new-row]")].find((x) => x.offsetParent && !x.value)?.focus(), 80);
  }, [query, options.brands]);
  // the phone's round + is a link: "?add=1" puts a new row on top
  const sp = useSearchParams(), path = usePathname(), wantsRow = sp.get("add") === "1" && rights.add;
  useEffect(() => {
    if (!wantsRow) return;
    const t = setTimeout(() => { const u = new URLSearchParams(sp.toString()); u.delete("add"); addRow(); router.replace(u.size ? `${path}?${u}` : path, { scroll: false }); }, 0);
    return () => clearTimeout(t);
  }, [wantsRow, sp, path, router, addRow]);
  const newRows = useMemo<RepairPriceRow[]>(() => fresh.map((x) => ({ id: x.id, ref: "", brandId: 0, brand: x.brand, category: x.category, name: x.name, prices: x.prices })), [fresh]);
  const entries = Object.entries(edits), count = entries.length + fresh.length;
  const badPrices = [...entries.filter(([, e]) => !e.remove).map(([, e]) => e.prices), ...fresh.map((x) => x.prices)].reduce((n, p) => n + Object.values(p).filter((v) => badPrice(v!)).length, 0);
  const problem = badPrices ? `${badPrices} price${badPrices === 1 ? " is" : "s are"} not a number`
    : fresh.some((x) => !tidyName(x.brand) || !tidyName(x.name)) ? "Type the brand and model of the new row"
    : entries.some(([, e]) => !e.remove && e.name !== undefined && !tidyName(e.name)) ? "A model name is empty" : null;

  const ctx = useMemo<Ctx>(() => ({
    options, rights, query, group, setGroup, newRows,
    addRow,
    name: (r) => edits[r.id]?.name ?? baseName(r), nameEdited: (r) => edits[r.id]?.name !== undefined,
    setName: (r, v) => (r.id < 0 ? patchNew(r.id, (x) => ({ ...x, name: v })) : patch(r.id, (e) => ({ ...e, name: v === baseName(r) ? undefined : v }))),
    setBrand: (r, v) => patchNew(r.id, (x) => ({ ...x, brand: v })),
    price: (r, k) => edits[r.id]?.prices[k] ?? basePrice(r, k), priceEdited: (r, k) => edits[r.id]?.prices[k] !== undefined, setPrice, revert: (r, k) => setPrice(r, k, basePrice(r, k)),
    removed: (r) => !!edits[r.id]?.remove,
    toggleRemove: (r) => { if (r.id < 0) { setError(null); setFresh((xs) => xs.filter((x) => x.id !== r.id)); } else patch(r.id, (e) => ({ ...e, remove: !e.remove })); },
    fill, hasEdits: count > 0, reload: () => { setSaved({}); router.refresh(); },
  }), [options, rights, query, group, newRows, addRow, edits, baseName, basePrice, patch, patchNew, setPrice, fill, count, router]);

  // closing the tab / reloading with unsaved changes asks first
  useEffect(() => {
    if (!count) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h); return () => window.removeEventListener("beforeunload", h);
  }, [count]);

  const save = async () => {
    if (saving || !count || problem) return;
    setSaving(true); setError(null);
    const typed = (p: NewRow["prices"]) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, (readPrice(v) as { value: string }).value || null]));
    const r = await saveRepairPricesAction({
      add: [...fresh].reverse().map((x) => ({ category: x.category, brand: x.brand, name: x.name, prices: Object.fromEntries(Object.entries(typed(x.prices)).filter(([, v]) => v != null)) })),
      change: entries.map(([id, e]) => (e.remove ? { id: Number(id), remove: true } : { id: Number(id), ...(e.name !== undefined ? { name: e.name } : {}), ...(Object.keys(e.prices).length ? { prices: typed(e.prices) } : {}) })),
    });
    setSaving(false);
    if (!r.ok) { setError(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message); return; }
    // the grid keeps showing what was just saved: only new or removed models need the list again
    setSaved((s) => { const n = { ...s }; for (const [id, e] of entries) { const was = n[Number(id)]; n[Number(id)] = { name: e.name !== undefined ? tidyName(e.name) : was?.name, prices: { ...was?.prices, ...Object.fromEntries(Object.entries(e.prices).map(([k, v]) => [k, shownPrice((readPrice(v!) as { value?: string }).value)])) } }; } return n; });
    const again = fresh.length > 0 || entries.some(([, e]) => e.remove);
    setEdits({}); setFresh([]);
    if (again) router.refresh();
    toast(`Saved ${r.data.models} model${r.data.models === 1 ? "" : "s"}`);
  };

  return (
    <PriceCtx.Provider value={ctx}>
      {children}
      {count > 0 && (
        <form data-hotkey-form onSubmit={(e) => { e.preventDefault(); void save(); }}
          className="fixed bottom-9 left-1/2 z-40 flex w-max max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-line bg-white py-2 pr-2 pl-4 shadow-[0_12px_32px_rgba(16,24,40,.22)] max-sm:bottom-20 max-sm:justify-end">
          <span className="text-[13px] text-ink-soft max-sm:w-full" role="status">{error || problem ? <span className="text-red-700">{error ?? problem}</span> : `${count} model${count === 1 ? "" : "s"} changed`}</span>
          {!saving && <button type="button" onClick={() => { setEdits({}); setFresh([]); setError(null); }} className="rounded-md px-2 py-1 text-[12.5px] text-ink-soft hover:bg-zebra hover:text-ink max-sm:min-h-11 max-sm:px-3">Discard</button>}
          <Button type="submit" disabled={saving || !!problem} className="min-w-36">
            {saving ? <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />Saving…</span> : "Save changes"}
          </Button>
        </form>
      )}
    </PriceCtx.Provider>
  );
}
