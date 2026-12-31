"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button, Input, LinkButton, Select, Toolbar } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { toast } from "@/components/ui/toast";
import { groupLabel, priceKey, readPrice, shownPrice, usedForItem } from "@/lib/repair-price-shape";
import type { RepairPriceRow } from "@/lib/services/repair-prices";
import { DEFAULTS, useRepairPrices } from "./RepairPriceEdits";
import { BrandModal, DeviceListModal } from "./RepairPriceModals";
import { ModelPanel, PriceCell } from "./RepairPricePanels";
import { RepairFileModal } from "./RepairPriceFile";

export function PriceHeaderButtons() {
  const { rights: r, addRow } = useRepairPrices();
  const [open, setOpen] = useState<"" | "file" | "devices">("");
  return (<>
    {(r.see || r.charges) && <LinkButton href="/repairs/prices?view=issues">Issues &amp; default charges</LinkButton>}
    {(r.download || r.upload) && <Button type="button" variant="secondary" onClick={() => setOpen("file")}>Excel</Button>}
    {r.readyList && <Button type="button" variant="secondary" onClick={() => setOpen("devices")}>Add devices from online</Button>}
    {r.add && <Button type="button" hotkey="F2" data-hotkey="new" className="max-sm:!hidden" onClick={addRow}>+ Add model</Button>}
    {open === "file" && <RepairFileModal onClose={() => setOpen("")} />}
    {open === "devices" && <DeviceListModal onClose={() => setOpen("")} />}
  </>);
}

/** Item, brand, search and "No price yet": kept in the URL, applied as they change. */
function useFilters() {
  const { options: o, query } = useRepairPrices();
  const router = useRouter(), path = usePathname();
  return (p: { cat?: string; brand?: number | null; q?: string; bare?: boolean }) => {
    const cat = p.cat ?? query.category, brand = p.brand !== undefined ? p.brand : query.brandId, s = (p.q ?? query.search ?? "").trim(), bare = p.bare ?? query.bare;
    const u = new URLSearchParams();
    if (cat !== o.categories[0]?.key) u.set("cat", cat);
    if (brand) u.set("brand", String(brand)); if (s) u.set("q", s); if (bare) u.set("bare", "1");
    router.replace(u.size ? `${path}?${u}` : path, { scroll: false });
  };
}
const brandsUnder = (o: ReturnType<typeof useRepairPrices>["options"], cat: string, keep?: number | null) => o.brands.filter((b) => b.models[cat] || b.id === keep);

/** On a computer the item buttons, with the brands beside the grid (`BrandList`); the two lists below 1024 px. */
export function PriceFilters() {
  const { options: o, rights, query } = useRepairPrices(), filter = useFilters();
  const [q, setQ] = useState(query.search ?? "");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = (p: Parameters<typeof filter>[0]) => { clearTimeout(timer.current); filter({ q, ...p }); };
  /** in the phone's filter sheet nothing changes until "Apply filters" */
  const live = (el: { closest: (s: string) => unknown }) => !el.closest("[role=dialog]");
  return (<>
    <div role="group" aria-label="Item" className="mb-2 flex gap-2 overflow-x-auto max-lg:hidden">
      {o.categories.map((c) => <button key={c.key} type="button" aria-pressed={c.key === query.category} onClick={() => go({ cat: c.key, brand: null })}
        className={`h-10 shrink-0 rounded-lg border px-4 text-[14px] font-semibold whitespace-nowrap ${c.key === query.category ? "border-brand bg-brand text-white" : "border-line bg-white hover:bg-sel"}`}>{c.name} <span className="ml-0.5 text-[12.5px] font-normal opacity-80">{c.models}</span></button>)}
    </div>
    <Toolbar>
      <form className="flex flex-wrap items-center gap-1.5 max-sm:grid max-sm:w-full max-sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); go({}); }}>
        <Select key={`c${query.category}`} name="cat" aria-label="Item" defaultValue={query.category} onChange={(e) => live(e.currentTarget) && go({ cat: e.target.value, brand: null })} className="sm:!w-40 lg:!hidden">{o.categories.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}</Select>
        <Select key={`b${query.category}${query.brandId ?? ""}`} name="brand" aria-label="Brand" defaultValue={query.brandId ?? ""} onChange={(e) => live(e.currentTarget) && go({ brand: Number(e.target.value) || null })} className="sm:!w-44 lg:!hidden"><option value="">All brands</option>{brandsUnder(o, query.category, query.brandId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        <Input type="search" name="q" enterKeyHint="search" data-hotkey="search" aria-label="Search" placeholder="Model or brand" value={q} className="max-sm:col-span-2 sm:!w-60"
          onChange={(e) => { const v = e.target.value; setQ(v); clearTimeout(timer.current); timer.current = setTimeout(() => go({ q: v }), 350); }} />
        {rights.see && <label className="flex cursor-pointer items-center gap-2 text-[13.5px]">No price of its own<input key={`p${query.bare}`} type="checkbox" name="bare" value="1" defaultChecked={!!query.bare} onChange={(e) => live(e.currentTarget) && go({ bare: e.target.checked })} className="h-4 w-4 accent-[var(--accent)] sm:order-first" /></label>}
      </form>
    </Toolbar>
  </>);
}

function BrandList() {
  const { options: o, query } = useRepairPrices(), go = useFilters();
  const total = o.categories.find((c) => c.key === query.category)?.models ?? 0;
  const row = (id: number | null, name: string, n: number) => <button key={id ?? 0} type="button" aria-current={(query.brandId ?? null) === id} onClick={() => go({ brand: id })}
    className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13.5px] ${(query.brandId ?? null) === id ? "bg-brand-soft font-semibold text-accent-2" : "hover:bg-zebra"}`}><span className="min-w-0 flex-1 truncate">{name}</span><span className="text-[12.5px] font-normal text-ink-soft">{n}</span></button>;
  return <nav aria-label="Brands" className="max-h-[calc(100vh-295px)] min-h-40 w-[176px] shrink-0 overflow-y-auto rounded-[10px] border border-line bg-white p-1.5 max-lg:hidden">{row(null, "All brands", total)}{brandsUnder(o, query.category, query.brandId).map((b) => row(b.id, b.name, b.models[query.category] ?? 0))}</nav>;
}

/** "Prices for" and "Fill all listed", on top of the grid. */
function PriceTools() {
  const p = useRepairPrices(), { options: o, rights } = p;
  const [charge, setCharge] = useState(""), [value, setValue] = useState(""), [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const router = useRouter(), path = usePathname();
  const brand = o.brands.find((b) => b.id === p.query.brandId), editBrand = !!brand && (rights.rename || rights.remove);
  const charges = o.charges.filter((c) => usedForItem(c, p.query.category));
  if (!rights.see && !editBrand) return null;
  const id = charges.find((c) => c.id === Number(charge))?.id ?? charges[0]?.id;
  const fill = async () => {
    const v = readPrice(value);
    if (!v.ok || !v.value) { toast("Type a price first", "error"); return; }
    if (!id) return;
    setBusy(true); await p.fill(id, shownPrice(v.value)); setBusy(false); setValue("");
  };
  return (
    <div className={`mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] ${editBrand ? "" : "max-sm:hidden"}`}>
      {rights.see && o.groups.length > 1 && <div className="flex min-w-0 items-center gap-2 max-sm:hidden"><b className="shrink-0 font-semibold">Prices for</b>
        <div role="radiogroup" aria-label="Prices for" className="flex min-w-0 overflow-x-auto rounded-lg border border-line bg-white [scrollbar-width:none]">
          {o.groups.map((g) => <button key={g.id} type="button" role="radio" aria-checked={p.group === g.id} onClick={() => p.setGroup(g.id)}
            className={`h-8 shrink-0 border-r border-line-soft px-3 whitespace-nowrap last:border-0 ${p.group === g.id ? "bg-brand font-semibold text-white" : "hover:bg-sel"}`}>{groupLabel(g)}</button>)}
        </div></div>}
      {rights.change && charges.length > 0 && <div className="flex flex-wrap items-center gap-1.5 max-sm:hidden sm:ml-auto">{/* no <form>: Ctrl+S here saves the page */}
        <span className="text-ink-soft">Fill all listed:</span>
        <Select aria-label="Issue to fill" value={String(id)} onChange={(e) => setCharge(e.target.value)} className="!w-40">{charges.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <Input aria-label="Price to fill" inputMode="decimal" placeholder="Price" value={value} onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !busy) { e.preventDefault(); void fill(); } }} className="!w-24 text-right" />
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void fill()}>{busy ? "Filling…" : "Fill"}</Button>
      </div>}
      {editBrand && <Button type="button" variant="secondary" className={rights.change ? "" : "sm:ml-auto"} onClick={() => setEditing(true)}>Edit brand</Button>}
      {editing && brand && <BrandModal brand={brand} onClose={() => setEditing(false)} onRemoved={() => router.replace(p.query.category === o.categories[0]?.key ? path : `${path}?cat=${p.query.category}`)} />}
    </div>
  );
}

export function RepairPriceGrid({ initial, loadMore, empty }: { initial: Page<RepairPriceRow>; loadMore: (page: number) => Promise<{ rows: RepairPriceRow[]; total: number }>; empty: ReactNode }) {
  const p = useRepairPrices(), { options: o, rights } = p;
  const charges = rights.see ? o.charges.filter((c) => usedForItem(c, p.query.category)) : [];
  const own = (r: RepairPriceRow) => charges.filter((c) => o.groups.some((g) => p.price(r, priceKey(c.id, g.id)) !== "")).length;
  const about = (r: RepairPriceRow) => (r.id === DEFAULTS ? "Models with no own price" : r.id < 0 ? `${r.brand || "New"} · not saved yet`
    : [r.brand, ...(charges.length ? [own(r) ? `${own(r)} own price${own(r) === 1 ? "" : "s"}` : "all default"] : [])].join(" · "));
  const title = (r: RepairPriceRow) => (r.id === DEFAULTS ? "Default charge" : p.name(r) || "New model");
  const undo = (r: RepairPriceRow) => <button type="button" onClick={() => p.toggleRemove(r)} className="ml-2 text-[12.5px] font-semibold text-accent hover:underline">Undo remove</button>;
  const cols: Col<RepairPriceRow>[] = [
    { key: "name", label: "Model", className: "!py-1 min-w-[190px] sticky left-0 z-[1] bg-inherit border-r border-line-soft", render: (r) => (
      <span className="block leading-tight"><button type="button" onClick={() => p.setOpen(r)} className={`text-left font-semibold hover:underline ${p.removed(r) ? "text-ink-soft line-through" : "text-accent"}`}>{title(r)}</button>{p.removed(r) && undo(r)}
        <span className="block text-[12px] text-ink-soft">{about(r)}</span></span>) },
    ...charges.map((c, ci): Col<RepairPriceRow> => ({ key: `c${c.id}`, align: "right", className: "!px-2 !py-1", label: c.name, render: (r, i) => <PriceCell r={r} k={priceKey(c.id, p.group)} row={i} col={ci} label={`${c.name} of ${r.id === DEFAULTS ? "every model" : `${r.brand} ${p.name(r)}`}`} /> })),
  ];
  const card = (r: RepairPriceRow) => (
    <button type="button" onClick={() => p.setOpen(r)} className={`flex w-full items-center gap-3 rounded-xl border px-3.5 py-3 text-left shadow-[var(--shadow)] ${r.id < 0 ? "border-accent bg-white" : r.id === DEFAULTS ? "border-line bg-brand-soft" : "border-line bg-white"}`}>
      <span className="min-w-0 flex-1"><b className={`block truncate text-[15px] font-semibold ${p.removed(r) ? "text-ink-soft line-through" : ""}`}>{title(r)}</b><span className="block truncate text-[13px] text-ink-soft">{about(r)}</span></span>
      {charges.length > 0 && <span className="shrink-0 text-[13px] text-ink-soft">{charges.length} issue{charges.length === 1 ? "" : "s"} ›</span>}
    </button>
  );
  const top = [...(charges.length ? [p.defaults] : []), ...p.newRows.filter((r) => r.category === p.query.category)];
  return (<>
    <PriceTools />
    <div className="flex items-start gap-3">
      <BrandList />
      {/* its own scroll box: the issues go sideways, the model names and the headings stay */}
      <div className="price-grid min-w-0 flex-1 sm:max-h-[calc(100vh-295px)] sm:min-h-60 sm:overflow-auto sm:rounded-[10px]">
        <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} topRows={top} mobileCard={card} empty={empty} rowClassName={(r) => (r.id === DEFAULTS ? "bg-brand-soft" : "bg-white")} />
        {initial.total === 0 && top.length > 0 && <div className="mt-2">{empty}</div>}
      </div>
    </div>
    {charges.length > 0 && <p className="mt-2 text-[12.5px] text-ink-soft max-sm:hidden">Grey number = used until you type a price for that model: its Normal price, else the default charge. Click a model to see all its price groups together.</p>}
    <ModelPanel />
  </>);
}
