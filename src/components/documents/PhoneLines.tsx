"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Decimal from "decimal.js";
import { browseCategoriesAction, browseVariationsAction } from "@/lib/services/purchases";
import { CameraScan } from "@/components/shared/CameraScan";
import { Icon } from "@/components/shell/icons";
import { fmt, lineMath, type EditLine } from "@/components/documents/money";
import type { PickedVariation } from "@/components/documents/ProductPicker";
import type { LineGridCols } from "@/components/documents/LineGrid";
import { qty as fmtQty } from "@/lib/format";

/**
 * Phones (< 640 px): the items of a bill or purchase (docs/24 §4), the way Quikpair does it — a full-screen "Add items"
 * list (search, scan, category chips, a card per product with "+"), and what was chosen as cards with − qty + and the
 * price. `LineGrid` keeps its table (hidden here) for the posted fields and desktop.
 */
type Row = Awaited<ReturnType<typeof browseVariationsAction>>["rows"][number];
const D = (v: string) => { try { return new Decimal(v || 0); } catch { return new Decimal(0); } };
const step = (v: string, by: 1 | -1) => Decimal.max(D(v).plus(by), 0).toString();
const FIELD = "h-11 w-full min-w-0 rounded-[10px] border border-line bg-white px-2.5 text-[16px] tabular-nums text-ink focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent/15";

function Stepper({ value, onMinus, onPlus, onType, label }: { value: string; onMinus: () => void; onPlus: () => void; onType?: (v: string) => void; label: string }) {
  const key = "grid h-11 w-11 shrink-0 place-items-center text-[22px] font-medium text-accent-2 active:bg-brand-soft";
  return (
    <div className="flex h-11 shrink-0 items-center overflow-hidden rounded-[10px] border border-line bg-white">
      <button type="button" className={key} onClick={onMinus} aria-label={`Less ${label}`}>−</button>
      {onType
        ? <input value={value} onChange={(e) => onType(e.target.value)} onFocus={(e) => e.currentTarget.select()} inputMode="decimal" aria-label={`Quantity of ${label}`} className="h-full w-14 border-x border-line-soft text-center text-[16px] font-semibold tabular-nums focus:outline-none" />
        : <span className="min-w-9 px-1 text-center text-[16px] font-semibold tabular-nums">{fmtQty(value)}</span>}
      <button type="button" className={key} onClick={onPlus} aria-label={`More ${label}`}>+</button>
    </div>
  );
}

export function PhoneLines({ kind, lines, set, remove, cols, taxCats, sym, lockPrice, startOpen, locationId, makeLine, makeCustom, add, onNew, onCode, onPickUnit, priceOf, prices, onDetails, extra }: {
  kind: "sale" | "purchase"; lines: EditLine[]; cols: LineGridCols; taxCats: Array<{ id: number; name: string; rate: number }>; sym: string; lockPrice: boolean;
  /** a new bill: open the product list straight away */ startOpen: boolean; locationId: number | null;
  set: (key: string, patch: Partial<EditLine>) => void; remove: (key: string) => void;
  makeLine: (v: PickedVariation) => EditLine; makeCustom: (name: string) => EditLine; add: (line: EditLine) => void;
  /** purchase, product.create: make a product from the typed name */ onNew?: (name: string) => void;
  /** a scanned code (barcode, SKU, scale label, IMEI) */ onCode: (code: string) => void | Promise<void>;
  onPickUnit: (key: string) => void;
  /** the price a product would be added at (the bill's price group) */ priceOf: (v: PickedVariation) => string;
  /** price list / earlier rates of a line, loaded when its details open */ prices: (l: EditLine) => Array<{ label: string; rate: string }>; onDetails: (l: EditLine) => void;
  /** batch, serial and "Add details" buttons of a line */ extra: (l: EditLine) => ReactNode;
}) {
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // opens by itself once, on a phone only
  useEffect(() => {
    if (!startOpen || !window.matchMedia("(max-width: 639px)").matches) return;
    const t = setTimeout(() => setPicking(true), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="flex flex-col gap-2.5 sm:hidden">
      <div className="flex items-center gap-2 rounded-2xl border border-line bg-white p-2 shadow-[var(--shadow)]">
        <button type="button" onClick={() => setPicking(true)} className="flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl bg-app px-3.5 text-left text-[16px] text-ink-soft"><Icon name="search" className="h-5 w-5 shrink-0" /><span className="truncate">Search or pick items</span></button>
        <CameraScan label="" title="Scan a barcode with the camera" onScan={(code) => void onCode(code)} className="!h-12 !w-12 shrink-0 !rounded-xl !border-accent !bg-accent !text-white" />
      </div>
      {lines.length === 0 && <button type="button" onClick={() => setPicking(true)} className="rounded-2xl border border-dashed border-line bg-white px-4 py-7 text-center text-[14.5px] text-ink-soft"><span className="block text-[15.5px] font-semibold text-accent-2">+ Add items</span>Tap to pick from your products, or scan a barcode.</button>}
      {lines.map((l, i) => {
        const m = lineMath(l), custom = l.isCustom || l.variationId === 0 || l.sku.startsWith("CUSTOM"), more = open === l.key;
        const byUnit = kind === "sale" && l.serialised;
        const noPrice = !(Number(l.unitPrice) > 0);
        return (
          <div key={l.key} className="rounded-2xl border border-line bg-white p-3 shadow-[var(--shadow)]">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                {custom ? <input value={l.name} onChange={(e) => set(l.key, { name: e.target.value })} aria-label={`Item ${i + 1} name`} className="h-9 w-full rounded-lg border border-line px-2 text-[16px] font-semibold" />
                  : <div className="text-[15.5px] font-semibold leading-snug">{l.name}</div>}
                <div className="mt-0.5 truncate text-[12.5px] text-ink-soft">{custom ? "Custom item · no stock" : [l.sku, l.unit].filter(Boolean).join(" · ")}{l.note && !more ? ` · ${l.note}` : ""}</div>
                {kind === "purchase" && l.noStock && !custom && <div className="mt-0.5 text-[12.5px] font-medium text-accent-2">Track stock is off: not added to stock</div>}
              </div>
              <button type="button" onClick={() => remove(l.key)} aria-label={`Remove ${l.name}`} className="-mr-1.5 -mt-1.5 grid h-10 w-10 shrink-0 place-items-center rounded-lg text-ink-soft active:bg-stop-soft active:text-stop"><Icon name="x" className="h-5 w-5" /></button>
            </div>
            <div className="mt-2 flex items-center gap-2">
              {byUnit ? <button type="button" onClick={() => onPickUnit(l.key)} className="h-11 shrink-0 rounded-[10px] border border-line px-3 text-[14.5px] font-semibold text-accent-2">{fmtQty(l.quantity)} {l.unit || "pcs"}</button>
                : <Stepper value={l.quantity} label={l.name} onMinus={() => (D(l.quantity).lte(1) ? remove(l.key) : set(l.key, { quantity: step(l.quantity, -1), batches: [] }))} onPlus={() => set(l.key, { quantity: step(l.quantity, 1), batches: [] })} onType={(v) => set(l.key, { quantity: v.replace(/[^0-9.]/g, ""), batches: [] })} />}
              {cols.unitPrice && (<>
                <span className="text-[14px] text-ink-soft" aria-hidden>×</span>
                <input value={l.unitPrice} readOnly={lockPrice} title={lockPrice ? "You can't change the price" : undefined} onChange={(e) => set(l.key, { unitPrice: e.target.value.replace(/[^0-9.]/g, "") })} onFocus={(e) => e.currentTarget.select()} inputMode="decimal" aria-label={`${kind === "sale" ? "Price" : "Cost"} of ${l.name}`} className={`${FIELD} flex-1 text-right font-semibold ${noPrice ? "!border-accent !bg-brand-soft" : ""} ${lockPrice ? "!bg-zebra" : ""}`} />
              </>)}
            </div>
            <div className="mt-2 flex items-center justify-between gap-2">
              <button type="button" onClick={() => { setOpen(more ? null : l.key); if (!more) onDetails(l); }} aria-expanded={more} className="flex h-9 items-center gap-1 text-[14px] font-semibold text-accent-2">{more ? "Less" : "Discount, tax, note"}<Icon name="chevron" className={`h-4 w-4 transition-transform ${more ? "rotate-180" : ""}`} /></button>
              <span className="text-right"><b className="text-[16.5px] tabular-nums">{fmt(m.total, sym)}</b>{m.tax.gt(0) && <span className="ml-1.5 text-[12px] tabular-nums text-ink-soft">tax {fmt(m.tax, sym)}</span>}</span>
            </div>
            {extra(l)}
            {more && <LineMore l={l} set={set} cols={cols} taxCats={taxCats} sym={sym} lockPrice={lockPrice} prices={prices} />}
          </div>
        );
      })}
      {picking && <AddItems kind={kind} lines={lines} sym={sym} locationId={locationId} priceOf={priceOf} onClose={() => setPicking(false)} onCode={onCode}
        onAdd={(v) => add(makeLine(v))} onCustom={(name) => { add(makeCustom(name)); setPicking(false); }} onNew={onNew && ((name) => { setPicking(false); onNew(name); })}
        onSet={(l, quantity) => (D(quantity).lte(0) ? remove(l.key) : set(l.key, { quantity, batches: [] }))} />}
    </div>
  );
}

function LineMore({ l, set, cols, taxCats, sym, lockPrice, prices }: { l: EditLine; set: (key: string, p: Partial<EditLine>) => void; cols: LineGridCols; taxCats: Array<{ id: number; name: string; rate: number }>; sym: string; lockPrice: boolean; prices: (l: EditLine) => Array<{ label: string; rate: string }> }) {
  const list = lockPrice ? [] : prices(l);
  const label = "mb-1 block text-[12.5px] font-medium text-ink-soft";
  return (
    <div className="mt-1 grid grid-cols-2 gap-2.5 border-t border-line-soft pt-2.5">
      {list.length > 0 && (
        <div className="col-span-2"><span className={label}>Prices to pick from</span>
          <div className="flex gap-1.5 overflow-x-auto pb-1">{list.map((p, i) => <button key={i} type="button" onClick={() => set(l.key, { unitPrice: p.rate })} className={`shrink-0 rounded-[10px] border px-2.5 py-1.5 text-left text-[12px] ${Number(p.rate) === Number(l.unitPrice) ? "border-accent bg-brand-soft text-accent-2" : "border-line text-ink-soft"}`}>{p.label}<b className="block text-[14px] tabular-nums text-ink">{fmt(p.rate, sym)}</b></button>)}</div>
        </div>
      )}
      {cols.discount && (
        <label className="col-span-2 block"><span className={label}>Discount each</span>
          <span className="flex gap-2">
            <select value={l.discountType} onChange={(e) => set(l.key, { discountType: e.target.value as EditLine["discountType"] })} className={`${FIELD} !w-28 shrink-0`} aria-label="Discount type"><option value="">None</option><option value="percentage">%</option><option value="fixed">Amount</option></select>
            <input value={l.discountValue} disabled={!l.discountType} onChange={(e) => set(l.key, { discountValue: e.target.value.replace(/[^0-9.]/g, "") })} onFocus={(e) => e.currentTarget.select()} inputMode="decimal" aria-label="Discount" className={`${FIELD} text-right disabled:bg-zebra disabled:text-ink-soft`} />
          </span>
        </label>
      )}
      {cols.tax && <label className={cols.taxMode ? "block min-w-0" : "col-span-2 block"}><span className={label}>Tax</span><select value={l.taxCategoryId} onChange={(e) => { const t = taxCats.find((x) => String(x.id) === e.target.value); set(l.key, { taxCategoryId: e.target.value, taxRate: t?.rate ?? 0 }); }} className={FIELD}><option value="">No tax</option>{taxCats.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
      {cols.taxMode && <label className="block min-w-0"><span className={label}>Tax in price</span><select value={l.priceMode} onChange={(e) => set(l.key, { priceMode: e.target.value as EditLine["priceMode"] })} className={FIELD}><option value="inclusive">Yes</option><option value="exclusive">No</option></select></label>}
      {cols.sellInc && <label className="col-span-2 block"><span className={label}>New selling price</span><input value={l.sellPriceInc} onChange={(e) => set(l.key, { sellPriceInc: e.target.value.replace(/[^0-9.]/g, "") })} inputMode="decimal" placeholder="Keep as it is" className={`${FIELD} text-right`} /></label>}
      <label className="col-span-2 block"><span className={label}>Note under the item</span><textarea value={l.note} onChange={(e) => set(l.key, { note: e.target.value })} rows={2} maxLength={500} placeholder="Size, colour, serial, work done" className={`${FIELD} !h-auto py-2`} /></label>
    </div>
  );
}

/** The full-screen product list. Stays open while items are added; the bar at the bottom goes back to the bill. */
function AddItems({ kind, lines, sym, locationId, priceOf, onAdd, onSet, onCustom, onNew, onCode, onClose }: {
  kind: "sale" | "purchase"; lines: EditLine[]; sym: string; locationId: number | null; priceOf: (v: PickedVariation) => string;
  onAdd: (v: PickedVariation) => void; onSet: (l: EditLine, quantity: string) => void; onCustom: (name: string) => void; onNew?: (name: string) => void; onCode: (code: string) => void | Promise<void>; onClose: () => void;
}) {
  const [q, setQ] = useState(""); const [cat, setCat] = useState<number | null>(null);
  const [cats, setCats] = useState<Array<{ id: number; name: string }>>([]);
  const [data, setData] = useState<{ key: string; rows: Row[]; more: boolean; page: number } | null>(null);
  const [busy, setBusy] = useState(false); const [failed, setFailed] = useState(false); const [again, setAgain] = useState(0);
  const asked = useRef(0);
  const key = `${q.trim()}|${cat ?? ""}`;
  useEffect(() => { let on = true; browseCategoriesAction().then((c) => on && setCats(c), () => undefined); return () => { on = false; }; }, []);
  useEffect(() => {
    const n = ++asked.current;
    const t = setTimeout(() => {
      setFailed(false);
      browseVariationsAction({ q: q.trim(), categoryId: cat, locationId }).then((r) => { if (n === asked.current) setData({ key, rows: r.rows, more: r.more, page: 1 }); }, () => { if (n === asked.current) setFailed(true); });
    }, q.trim() ? 220 : 0);
    return () => clearTimeout(t);
  }, [q, cat, key, locationId, again]);
  // the phone's back key / Esc closes the list, not the bill
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("[role=dialog][aria-modal=true]:not([data-add-items])")) { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);
  const loadMore = async () => {
    if (!data || busy) return; setBusy(true); const n = asked.current;
    try { const r = await browseVariationsAction({ q: q.trim(), categoryId: cat, locationId, page: data.page + 1 }); if (n === asked.current) setData((d) => (d ? { ...d, rows: [...d.rows, ...r.rows.filter((x) => !d.rows.some((y) => y.variationId === x.variationId))], more: r.more, page: d.page + 1 } : d)); }
    catch { setFailed(true); } finally { setBusy(false); }
  };
  // a purchase buys the core item, not a variant that sells from its stock
  const rows = (data?.rows ?? []).filter((r) => kind === "sale" || !r.baseVariationId || r.ownStock);
  const loading = data?.key !== key && !failed;
  const total = lines.reduce((a, l) => a.plus(lineMath(l).total), new Decimal(0));
  const count = lines.reduce((a, l) => a.plus(D(l.quantity)), new Decimal(0));
  const chip = (on: boolean) => `h-9 shrink-0 rounded-full border px-3.5 text-[14px] font-medium ${on ? "border-accent bg-accent text-white" : "border-line bg-white text-ink"}`;
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Add items" data-add-items="" className="fixed inset-0 z-[130] flex flex-col bg-app text-ink sm:hidden">
      <header className="flex h-14 shrink-0 items-center gap-2 bg-brand px-2 text-white">
        <button type="button" onClick={onClose} aria-label="Back to the bill" className="grid h-10 w-9 place-items-center"><Icon name="back" className="h-6 w-6" /></button>
        <span className="flex-1 text-[18px] font-semibold">Add items</span>
      </header>
      <div className="shrink-0 px-3 pt-2.5">
        <div className="flex items-center gap-2 rounded-2xl border border-line bg-white p-2 shadow-[var(--shadow)]">
          <label className="relative min-w-0 flex-1"><Icon name="search" className="pointer-events-none absolute left-3.5 top-3.5 h-5 w-5 text-ink-soft" />
            <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const code = q.trim(); if (/^\d{6,}$/.test(code)) { void onCode(code); setQ(""); } else (e.target as HTMLInputElement).blur(); } }} enterKeyHint="search" autoComplete="off" placeholder="Name, SKU or barcode" aria-label="Search products" className="h-12 w-full rounded-xl bg-app pl-11 pr-3 text-[16px] focus:outline-none focus:ring-2 focus:ring-accent/30" /></label>
          <CameraScan label="" title="Scan a barcode with the camera" onScan={(code) => void onCode(code)} className="!h-12 !w-12 shrink-0 !rounded-xl !border-accent !bg-accent !text-white" />
        </div>
        {cats.length > 1 && <div className="-mx-3 flex gap-2 overflow-x-auto px-3 py-2.5 [scrollbar-width:none]"><button type="button" onClick={() => setCat(null)} className={chip(cat === null)}>All</button>{cats.map((c) => <button key={c.id} type="button" onClick={() => setCat(c.id)} className={chip(cat === c.id)}>{c.name}</button>)}</div>}
      </div>
      <div className={`min-h-0 flex-1 overflow-y-auto px-3 pb-3 ${cats.length > 1 ? "" : "pt-2.5"}`} aria-busy={loading}>
        {failed && <button type="button" onClick={() => setAgain((n) => n + 1)} className="w-full rounded-xl border border-line bg-white py-4 text-[14.5px] font-semibold text-accent-2">Could not load the products. Try again</button>}
        {!failed && data === null && <div className="py-10 text-center text-[14px] text-ink-soft">Loading products…</div>}
        <ul className={`flex flex-col gap-2 ${loading ? "opacity-60" : ""}`}>
          {rows.map((r) => {
            const mine = lines.filter((l) => l.variationId === r.variationId), line = mine.at(-1);
            const name = r.variation && r.variation !== "DEFAULT" ? `${r.name} · ${r.variation}` : r.name;
            const out = r.onHand !== null && Number(r.onHand) <= 0, n = mine.reduce((a, l) => a.plus(D(l.quantity)), new Decimal(0)).toString();
            return (
              <li key={r.variationId} className={`flex items-center gap-2.5 rounded-xl border bg-white px-3 py-2.5 ${line ? "border-accent" : "border-line"}`}>
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-2 text-[15px] font-semibold leading-snug">{name}</div>
                  <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-[12.5px] text-ink-soft"><b className="text-[14.5px] tabular-nums text-ink">{fmt(priceOf(r), sym)}</b>
                    {r.onHand !== null && <span className={kind === "sale" && out ? "font-semibold text-stop" : ""}>{out ? "Out of stock" : `${fmtQty(r.onHand)} ${r.unit ?? ""} in stock`}</span>}</div>
                </div>
                {line && !(kind === "sale" && r.serialised)
                  ? <Stepper value={n} label={name} onMinus={() => onSet(line, step(line.quantity, -1))} onPlus={() => onSet(line, step(line.quantity, 1))} />
                  : <button type="button" onClick={() => onAdd(r)} aria-label={`Add ${name}`} className="flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-[10px] bg-accent px-2 text-[15px] font-semibold text-white active:bg-accent-2"><Icon name="plus" className="h-5 w-5" />{line ? n : null}</button>}
              </li>
            );
          })}
        </ul>
        {data && !loading && rows.length === 0 && <p className="py-8 text-center text-[14.5px] text-ink-soft">No product found.</p>}
        {data?.more && !loading && <button type="button" onClick={() => void loadMore()} disabled={busy} className="mt-2.5 h-11 w-full rounded-xl border border-line bg-white text-[14.5px] font-semibold text-accent-2">{busy ? "Loading…" : "Show more"}</button>}
        {q.trim() && !loading && <button type="button" onClick={() => onCustom(q.trim())} className="mt-2.5 w-full rounded-xl border border-dashed border-line bg-white px-3 py-3 text-left text-[14.5px]"><b className="text-accent-2">+ Add “{q.trim()}”</b> <span className="text-ink-soft">as a custom item, no stock</span></button>}
        {q.trim() && !loading && onNew && <button type="button" onClick={() => onNew(q.trim())} className="mt-2 w-full rounded-xl border border-accent bg-brand-soft px-3 py-3 text-left text-[14.5px]"><b className="text-accent-2">+ Create “{q.trim()}”</b> <span className="text-ink-soft">as a new product, stock counted</span></button>}
      </div>
      <footer className="shrink-0 border-t border-line bg-white p-3 pb-[max(.75rem,env(safe-area-inset-bottom))]">
        <button type="button" onClick={onClose} className="flex h-[50px] w-full items-center justify-between rounded-xl bg-accent px-4 text-[16px] font-semibold text-white active:bg-accent-2">
          <span>{lines.length ? `${fmtQty(count.toString())} item${count.eq(1) ? "" : "s"} · ${fmt(total, sym)}` : "Nothing added yet"}</span><span>{lines.length ? "Continue" : "Close"}</span>
        </button>
      </footer>
    </div>, document.body);
}
