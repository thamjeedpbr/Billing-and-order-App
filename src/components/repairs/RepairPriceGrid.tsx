"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button, Input, Select, Toolbar } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { toast } from "@/components/ui/toast";
import { groupLabel, priceKey, readPrice, shownPrice, type PriceKey } from "@/lib/repair-price-shape";
import type { RepairPriceRow } from "@/lib/services/repair-prices";
import { badPrice, useRepairPrices } from "./RepairPriceEdits";
import { BrandModal, ChargesModal, PhoneListModal } from "./RepairPriceModals";
import { RepairFileModal } from "./RepairPriceFile";

export function PriceHeaderButtons() {
  const { rights: r, addRow } = useRepairPrices();
  const [open, setOpen] = useState<"" | "file" | "phones">("");
  return (<>
    {(r.download || r.upload) && <Button type="button" variant="secondary" onClick={() => setOpen("file")}>Excel</Button>}
    {r.readyList && <Button type="button" variant="secondary" onClick={() => setOpen("phones")}>Add phone list</Button>}
    {r.add && <Button type="button" hotkey="F2" data-hotkey="new" className="max-sm:!hidden" onClick={addRow}>+ Add model</Button>}
    {open === "file" && <RepairFileModal onClose={() => setOpen("")} />}
    {open === "phones" && <PhoneListModal onClose={() => setOpen("")} />}
  </>);
}

/** Category, brand, search and "No price yet": kept in the URL, applied as they change. */
export function PriceFilters() {
  const { options: o, rights, query } = useRepairPrices();
  const router = useRouter(), path = usePathname();
  const [q, setQ] = useState(query.search ?? "");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = (p: { cat?: string; brand?: number | null; q?: string; bare?: boolean }) => {
    clearTimeout(timer.current);
    const cat = p.cat ?? query.category, brand = p.brand !== undefined ? p.brand : query.brandId, s = (p.q ?? q).trim(), bare = p.bare ?? query.bare;
    const u = new URLSearchParams();
    if (cat !== o.categories[0]?.key) u.set("cat", cat);
    if (brand) u.set("brand", String(brand)); if (s) u.set("q", s); if (bare) u.set("bare", "1");
    router.replace(u.size ? `${path}?${u}` : path, { scroll: false });
  };
  const brands = o.brands.filter((b) => !b.categories.length || b.categories.includes(query.category) || b.id === query.brandId);
  /** in the phone's filter sheet nothing changes until "Apply filters" */
  const live = (el: { closest: (s: string) => unknown }) => !el.closest("[role=dialog]");
  return (
    <Toolbar>
      <form className="flex flex-wrap items-center gap-1.5 max-sm:grid max-sm:w-full max-sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); go({}); }}>
        <Select key={`c${query.category}`} name="cat" aria-label="Category" defaultValue={query.category} onChange={(e) => live(e.currentTarget) && go({ cat: e.target.value, brand: null })} className="sm:!w-40">{o.categories.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}</Select>
        <Select key={`b${query.category}${query.brandId ?? ""}`} name="brand" aria-label="Brand" defaultValue={query.brandId ?? ""} onChange={(e) => live(e.currentTarget) && go({ brand: Number(e.target.value) || null })} className="sm:!w-44"><option value="">All brands</option>{brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        <Input type="search" name="q" enterKeyHint="search" data-hotkey="search" aria-label="Search" placeholder="Model or brand" value={q} className="max-sm:col-span-2 sm:!w-60"
          onChange={(e) => { const v = e.target.value; setQ(v); clearTimeout(timer.current); timer.current = setTimeout(() => go({ q: v }), 350); }} />
        {rights.see && <label className="flex cursor-pointer items-center gap-2 text-[13.5px]">No price yet<input key={`p${query.bare}`} type="checkbox" name="bare" value="1" defaultChecked={!!query.bare} onChange={(e) => live(e.currentTarget) && go({ bare: e.target.checked })} className="h-4 w-4 accent-[var(--accent)] sm:order-first" /></label>}
      </form>
    </Toolbar>
  );
}

/** "Prices for" and "Fill all listed", on top of the grid. */
function PriceTools() {
  const p = useRepairPrices(), { options: o, rights } = p;
  const [charge, setCharge] = useState(""), [value, setValue] = useState(""), [busy, setBusy] = useState(false), [charges, setCharges] = useState(false);
  const [editing, setEditing] = useState(false);
  const router = useRouter(), path = usePathname();
  const brand = o.brands.find((b) => b.id === p.query.brandId), editBrand = !!brand && (rights.rename || rights.remove);
  if (!rights.see && !editBrand && !rights.charges) return null;
  const id = Number(charge) || o.charges[0]?.id;
  const fill = async () => {
    const v = readPrice(value);
    if (!v.ok || !v.value) { toast("Type a price first", "error"); return; }
    if (!id) return;
    setBusy(true); await p.fill(id, shownPrice(v.value)); setBusy(false); setValue("");
  };
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
      {rights.see && o.groups.length > 1 && <div className="flex min-w-0 items-center gap-2"><b className="shrink-0 font-semibold">Prices for</b>
        <div role="radiogroup" aria-label="Prices for" className="flex min-w-0 overflow-x-auto rounded-lg border border-line bg-white [scrollbar-width:none]">
          {o.groups.map((g) => <button key={g.id} type="button" role="radio" aria-checked={p.group === g.id} onClick={() => p.setGroup(g.id)}
            className={`h-8 shrink-0 border-r border-line-soft px-3 whitespace-nowrap last:border-0 max-sm:h-11 ${p.group === g.id ? "bg-brand font-semibold text-white" : "hover:bg-sel"}`}>{groupLabel(g)}</button>)}
        </div></div>}
      {rights.change && o.charges.length > 0 && <div className="flex flex-wrap items-center gap-1.5 sm:ml-auto">{/* no <form>: Ctrl+S here saves the page */}
        <span className="text-ink-soft">Fill all listed:</span>
        <Select aria-label="Charge to fill" value={String(id)} onChange={(e) => setCharge(e.target.value)} className="!w-36">{o.charges.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <Input aria-label="Price to fill" inputMode="decimal" placeholder="Price" value={value} onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !busy) { e.preventDefault(); void fill(); } }} className="!w-24 text-right" />
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void fill()}>{busy ? "Filling…" : "Fill"}</Button>
      </div>}
      {editBrand && <Button type="button" variant="secondary" className={rights.change ? "" : "sm:ml-auto"} onClick={() => setEditing(true)}>Edit brand</Button>}
      {editing && brand && <BrandModal brand={brand} onClose={() => setEditing(false)} onRemoved={() => router.replace(p.query.category === o.categories[0]?.key ? path : `${path}?cat=${p.query.category}`)} />}
      {rights.charges && <Button type="button" variant="secondary" className={rights.change || editBrand ? "" : "sm:ml-auto"} onClick={() => setCharges(true)}>+ Charge</Button>}
      {charges && <ChargesModal onClose={() => setCharges(false)} />}
    </div>
  );
}

export function RepairPriceGrid({ initial, loadMore, empty }: { initial: Page<RepairPriceRow>; loadMore: (page: number) => Promise<{ rows: RepairPriceRow[]; total: number }>; empty: ReactNode }) {
  const p = useRepairPrices(), { options: o, rights } = p;
  const charges = rights.see ? o.charges : [];
  const group = o.groups.find((g) => g.id === p.group);
  const drop = (r: RepairPriceRow, big = false) => (r.id < 0 || rights.remove) && (
    <button type="button" tabIndex={big ? undefined : -1} onClick={() => p.toggleRemove(r)} aria-label={`${p.removed(r) ? "Undo remove" : "Remove"} ${r.brand} ${r.name}`} title={p.removed(r) ? "Keep this model" : "Remove"}
      className={`rounded-md text-ink-soft hover:bg-sel hover:text-stop ${big ? "-mt-2 -mr-2 h-11 min-w-11 px-2" : "h-7 min-w-7 px-1.5"} ${p.removed(r) ? "text-[12.5px] font-semibold !text-accent" : "text-[17px] leading-none"}`}>{p.removed(r) ? "Undo" : "×"}</button>);
  const fresh = (r: RepairPriceRow, what: "brand" | "name") => <Input value={r[what]} list={what === "brand" ? "repair-brands" : undefined} data-new-row="" maxLength={what === "brand" ? 80 : 120} aria-label={what === "brand" ? "Brand" : "Model"} placeholder={what === "brand" ? "Brand" : "Model"} autoComplete="off"
    onChange={(e) => (what === "brand" ? p.setBrand(r, e.target.value) : p.setName(r, e.target.value))} className="sm:!h-7" />;
  const cols: Col<RepairPriceRow>[] = [
    { key: "brand", label: "Brand", className: "w-[170px]", render: (r) => (r.id < 0 ? fresh(r, "brand") : r.brand) },
    { key: "name", label: "Model", render: (r) => {
      if (r.id < 0) return fresh(r, "name");
      if (!rights.rename || p.removed(r)) return <span className={p.removed(r) ? "text-ink-soft line-through" : "font-medium"}>{p.name(r)}</span>;
      const v = p.name(r), edited = p.nameEdited(r);
      return <input value={v} maxLength={120} aria-label={`Name of ${r.brand} ${r.name}`} onChange={(e) => p.setName(r, e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); if (e.key === "Escape" && edited) { e.preventDefault(); e.stopPropagation(); p.setName(r, r.name); } }}
        className={`h-7 w-full max-w-[320px] rounded-md border px-2 text-[13px] font-medium outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 ${!v.trim() ? "border-red-400 bg-red-50" : edited ? "border-amber-400 bg-amber-100" : "border-transparent bg-transparent hover:border-line"}`} />;
    } },
    ...charges.map((c, ci): Col<RepairPriceRow> => ({ key: `c${c.id}`, align: "right", className: "!py-1 w-[128px]", label: c.name, render: (r, i) => <PriceCell r={r} k={priceKey(c.id, p.group)} normal={priceKey(c.id, 0)} row={i} col={ci} label={`${c.name} of ${r.brand} ${r.name}`} /> })),
    { key: "act", label: "", align: "right", className: "w-[64px]", render: (r) => drop(r) },
  ];
  const card = (r: RepairPriceRow, i: number) => (
    <div className={`rounded-xl border bg-white px-3.5 py-3 shadow-[var(--shadow)] ${r.id < 0 ? "border-accent" : "border-line"}`}>
      <div className="flex items-start gap-2">
        {r.id < 0 ? <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">{fresh(r, "brand")}{fresh(r, "name")}</div>
          : <div className={`min-w-0 flex-1 text-[15px] font-semibold ${p.removed(r) ? "text-ink-soft line-through" : ""}`}>{p.name(r)} <span className="text-[13px] font-normal text-ink-soft">{r.brand}</span></div>}
        {drop(r, true)}
      </div>
      {charges.length > 0 && !p.removed(r) && <div className="mt-2 grid grid-cols-2 gap-2">{charges.map((c, ci) => <label key={c.id} className="flex min-w-0 flex-col gap-0.5 text-[12.5px] text-ink-soft"><span className="truncate">{c.name}</span><PriceCell r={r} k={priceKey(c.id, p.group)} normal={priceKey(c.id, 0)} row={i} col={ci} label={`${c.name} of ${r.brand} ${r.name}`} big /></label>)}</div>}
    </div>
  );
  return (<>
    <datalist id="repair-brands">{o.brands.map((b) => <option key={b.id} value={b.name} />)}</datalist>
    <PriceTools />
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} topRows={p.newRows} mobileCard={card} empty={empty} />
    {p.group > 0 && charges.length > 0 && group && <p className="mt-2 text-[12.5px] text-ink-soft">Grey numbers are the Normal price. It is used when {groupLabel(group)} is left empty.</p>}
  </>);
}

function PriceCell({ r, k, normal, row, col, label, big = false }: { r: RepairPriceRow; k: PriceKey; normal: PriceKey; row: number; col: number; label: string; big?: boolean }) {
  const p = useRepairPrices();
  const v = r.id < 0 ? r.prices[k] ?? "" : p.price(r, k), edited = r.id >= 0 && p.priceEdited(r, k), invalid = badPrice(v);
  const usual = k === normal ? "" : r.id < 0 ? r.prices[normal] ?? "" : p.price(r, normal);
  const move = (el: HTMLInputElement, dr: number) => {
    const next = (el.closest("table, ul") ?? document).querySelector<HTMLInputElement>(`input[data-pcell="${row + dr}:${col}"]`);
    if (next) { next.focus(); next.select(); }
  };
  return (
    <input value={v} inputMode="decimal" aria-label={label} data-pcell={`${row}:${col}`} placeholder={usual || "—"} disabled={!p.rights.change || p.removed(r)}
      title={invalid ? "Not a price" : edited ? "Changed, not saved yet (Esc puts it back)" : undefined}
      onChange={(e) => p.setPrice(r, k, e.target.value)} onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); move(e.currentTarget, 1); }
        else if (e.key === "ArrowUp") { e.preventDefault(); move(e.currentTarget, -1); }
        else if (e.key === "Escape" && edited) { e.preventDefault(); e.stopPropagation(); p.revert(r, k); }
      }}
      className={["rounded-md border px-2 text-right text-ink tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:border-transparent disabled:bg-transparent", big ? "h-11 w-full text-[16px]" : "h-7 w-[108px] text-[13px]",
        invalid ? "border-red-400 bg-red-50 text-red-800" : edited ? "border-amber-400 bg-amber-100 font-semibold" : "border-line bg-white"].join(" ")} />
  );
}
