"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Choice, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { useConfirm } from "@/components/ui/useConfirm";
import { useTimeZone } from "@/components/phone/CountryContext";
import { shrinkImage } from "@/components/used-devices/shrink";
import { fmtDate } from "@/lib/format";
import type { ActionResult } from "@/lib/validation/common";
import type { ProductListingRow } from "@/lib/services/store";
import {
  addProductListingsAction, changeProductImagesAction, removeProductListingAction, saveProductListingAction, searchProductsToAddAction, setProductListingsVisibleAction,
} from "@/app/(app)/store/actions";
import { Note, Thumb, Toggle, fieldError, showMoney, useRun } from "./StoreUI";

/** docs/27 — Online products (mock-up screens 2 and 3): the list with tick boxes, the side panel's form, and the Add products picker. */

export function ProductListingsTable({ initial, loadMore, sym, canManage, openHref, openId, empty }: {
  initial: Page<ProductListingRow>; loadMore: (page: number) => Promise<{ rows: ProductListingRow[]; total: number }>; sym: string; canManage: boolean;
  /** `?open=<id>` with the current filters kept */
  openHref: string; openId: number | null; empty: React.ReactNode;
}) {
  const tz = useTimeZone();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  // a new server render (filters changed) starts with nothing ticked
  const [prev, setPrev] = useState(initial);
  if (prev !== initial) { setPrev(initial); setPicked(new Set()); }
  const tick = (id: number, on: boolean) => setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const allOn = initial.rows.length > 0 && initial.rows.every((r) => picked.has(r.id));

  const show = (ids: number[], isVisible: boolean) => run(() => setProductListingsVisibleAction({ ids, isVisible }), (d) => (ids.length > 1 ? `${d.changed} ${isVisible ? "shown" : "hidden"}` : undefined));
  const removeMany = async () => {
    const ids = [...picked];
    if (!(await ask({ title: `Remove ${ids.length} from the online store?`, message: "They stop showing on your website and app, and their online pictures and offers go. The products themselves stay in Products.", confirmLabel: "Remove from online" }))) return;
    for (const id of ids) { const r = await run(() => removeProductListingAction({ id })); if (!r.ok) return; }
    setPicked(new Set());
  };

  const online = (r: ProductListingRow) => {
    if (!r.offerKind) return <span className="tabular-nums">{showMoney(sym, r.price)}</span>;
    const until = r.offerTo ? `until ${fmtDate(r.offerTo, tz)}` : r.offerFrom ? `from ${fmtDate(r.offerFrom, tz)}` : "no end date";
    if (!r.offerPrice) return <span className="tabular-nums">{showMoney(sym, r.price)}<span className="block text-[12px] text-ink-soft">{r.offerFrom ? "offer starts later" : "offer isn't lower"}</span></span>;
    return (
      <span className="tabular-nums">
        {r.offerKind === "percent" ? <b className="text-accent">{Number(r.offerValue)}% off</b> : <><span className="mr-1 text-[12.5px] text-ink-soft line-through">{showMoney(sym, r.price)}</span><b className="text-accent">{showMoney(sym, r.offerPrice)}</b></>}
        <span className="block text-[12px] text-ink-soft">{r.offerKind === "percent" ? `${r.variations > 1 ? "from " : ""}${showMoney(sym, r.offerPrice)} · ` : ""}{until}</span>
      </span>
    );
  };
  const stock = (r: ProductListingRow) => (r.alwaysAvailable ? <Badge>Always available</Badge> : !r.managesStock ? <Badge>No stock kept</Badge> : r.inStock ? <Badge tone="blue">In stock</Badge> : <Badge tone="red">Out of stock</Badge>);

  const cols: Col<ProductListingRow>[] = [
    ...(canManage ? [{ key: "pick", label: <input type="checkbox" aria-label="Tick all" checked={allOn} onChange={(e) => setPicked(e.target.checked ? new Set(initial.rows.map((r) => r.id)) : new Set())} className="h-4 w-4 accent-accent" />, className: "w-8",
      render: (r: ProductListingRow) => <input type="checkbox" aria-label={`Tick ${r.name}`} checked={picked.has(r.id)} onChange={(e) => tick(r.id, e.target.checked)} className="h-4 w-4 accent-accent" /> }] : []),
    { key: "name", label: "Product", render: (r) => (
      <div className={`flex items-center gap-2.5 ${r.isVisible ? "" : "opacity-55"}`}>
        <Thumb url={r.imageUrl} />
        <div className="min-w-0"><span className="font-semibold text-brand">{r.title || r.name}</span>
          <span className="block text-[12px] text-ink-soft">{[r.title ? r.name : null, r.variations > 1 ? `${r.variations} sizes` : null, !r.productActive ? "product switched off: not shown" : null].filter(Boolean).join(" · ") || r.sku}</span></div>
      </div>
    ) },
    { key: "cat", label: "Category", render: (r) => <span className="text-ink-soft">{r.categoryName ?? "—"}</span> },
    { key: "price", label: "Price", align: "right", render: (r) => <span className="tabular-nums">{showMoney(sym, r.price)}{r.priceTo && r.priceTo !== r.price ? `–${showMoney(sym, r.priceTo)}` : ""}</span> },
    { key: "online", label: "Online", align: "right", mobile: "value", render: online },
    { key: "status", label: "Stock", render: stock },
    { key: "star", label: "★", className: "w-8", mobile: "hide", render: (r) => <span title={r.isFeatured ? "Featured on the home page" : "Not featured"} className={r.isFeatured ? "text-accent" : "text-[#C9D3E2]"}>★</span> },
    { key: "shown", label: "Shown", className: "w-16", mobile: "hide", render: (r) => <Toggle on={r.isVisible} disabled={!canManage || busy} onChange={(v) => show([r.id], v)} label={r.isVisible ? "Shown online: click to hide" : "Hidden: click to show"} /> },
  ];

  return (<>
    {canManage && picked.size > 0 && (
      <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-[#c9daf8] bg-brand-soft px-3 py-1.5 text-[13.5px] font-medium text-brand">
        {picked.size} ticked
        <Button type="button" variant="secondary" className="!h-8 !px-2.5 !text-[13px]" disabled={busy} onClick={() => show([...picked], true)}>Show</Button>
        <Button type="button" variant="secondary" className="!h-8 !px-2.5 !text-[13px]" disabled={busy} onClick={() => show([...picked], false)}>Hide</Button>
        <Button type="button" variant="secondary" className="!h-8 !px-2.5 !text-[13px] !text-stop" disabled={busy} onClick={removeMany}>Remove from online</Button>
        <button type="button" className="ml-auto text-[13px] text-ink-soft hover:text-ink" onClick={() => setPicked(new Set())}>Clear</button>
      </div>
    )}
    <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.id} rowHref={(r) => openHref.replace("__ID__", String(r.id))}
      selected={(r) => r.id === openId} empty={empty} />
    {confirmDialog}
  </>);
}

// ── The side panel's form ──────────────────────────────────────────────────────────────────────────────────────────

type Detail = {
  listing: { id: number; isVisible: boolean; title: string | null; description: string | null; isFeatured: boolean; alwaysAvailable: boolean; maxQty: string | null; sortOrder: number;
    offerKind: string | null; offerValue: string | null; offerFrom: string | null; offerTo: string | null };
  product: { name: string; description: string | null } | null;
  images: Array<{ key: string; url: string }>;
  variations: Array<{ id: number; name: string; price: string; offerPrice: string | null }>;
};

const trimNum = (v: string | null) => (v == null ? "" : String(Number(v)));

export function ProductListingForm({ d, sym, canManage, closeHref }: { d: Detail; sym: string; canManage: boolean; closeHref: string }) {
  const router = useRouter();
  const l = d.listing;
  const [f, setF] = useState({
    isVisible: l.isVisible, title: l.title ?? "", description: l.description ?? "", isFeatured: l.isFeatured, alwaysAvailable: l.alwaysAvailable, maxQty: trimNum(l.maxQty),
    offerKind: (l.offerKind ?? "") as "" | "price" | "percent", offerValue: trimNum(l.offerValue), offerFrom: l.offerFrom ?? "", offerTo: l.offerTo ?? "",
  });
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const [images, setImages] = useState(d.images);
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const file = useRef<HTMLInputElement>(null);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const many = d.variations.length > 1;
  const price = d.variations[0]?.price ?? null;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run(() => saveProductListingAction({ id: l.id, sortOrder: l.sortOrder, ...f, offerKind: f.offerKind || null }), "Saved");
    setRes(r);
    if (r.ok) router.push(closeHref, { scroll: false });
  };
  const remove = async () => {
    if (!(await ask({ title: "Remove from the online store?", message: "It stops showing on your website and app, and its online pictures and offer go. The product stays in Products.", confirmLabel: "Remove from online" }))) return;
    const r = await run(() => removeProductListingAction({ id: l.id }), "Removed from the online store");
    if (r.ok) router.push(closeHref, { scroll: false });
  };
  const pictures = async (p: { add?: File; remove?: string; makeMain?: string }) => {
    const r = await run(async () => changeProductImagesAction({ id: l.id, add: p.add ? await shrinkImage(p.add) : null, remove: p.remove ?? null, makeMain: p.makeMain ?? null }));
    if (r.ok) setImages(r.data.images);
  };

  // what the shop front will show for the offer, worked out on the server for the saved values; a hint for typed ones
  const preview = (() => {
    if (!f.offerKind || !f.offerValue || !price) return null;
    const v = Number(f.offerValue), p = Number(price);
    if (!(v > 0)) return null;
    const out = f.offerKind === "percent" ? p * (1 - v / 100) : v;
    if (!(out < p)) return <>That isn&apos;t lower than the price ({showMoney(sym, price)}), so no offer will show.</>;
    const when = f.offerFrom && f.offerTo ? ` from ${f.offerFrom} to ${f.offerTo} (both days)` : f.offerFrom ? ` from ${f.offerFrom}` : f.offerTo ? ` until ${f.offerTo}` : "";
    return <>Shows <span className="text-ink-soft line-through">{showMoney(sym, price)}</span> <b className="text-accent">{showMoney(sym, out.toFixed(2))}</b>{many ? " (and the same % on every size)" : ""}{when}.</>;
  })();

  return (
    <form onSubmit={save} className="flex flex-col gap-3" data-hotkey-form>
      <fieldset disabled={!canManage || busy} className="contents">
        <div className="flex items-center gap-2"><Toggle on={f.isVisible} onChange={(v) => set({ isVisible: v })} label="Shown online" /><span className="text-[14px]">{f.isVisible ? "Shown on the shop front" : "Hidden from the shop front"}</span></div>

        <div className="flex flex-col gap-1">
          <span className="text-[13.5px] font-medium text-ink-soft">Pictures <span className="text-[12px] font-normal">· up to 8 · JPG, PNG or WebP, 3 MB each</span></span>
          <div className="flex flex-wrap gap-2">
            {images.map((im, i) => (
              <div key={im.key} className={`group relative h-[78px] w-[78px] overflow-hidden rounded-lg border ${i === 0 ? "border-brand ring-2 ring-brand/30" : "border-line-soft"}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={im.url} alt="" className="h-full w-full object-cover" />
                {i === 0 ? <span className="absolute bottom-1 left-1 rounded-full bg-brand px-1.5 text-[10.5px] font-semibold text-white">Main</span>
                  : canManage && <button type="button" onClick={() => pictures({ makeMain: im.key })} className="absolute bottom-1 left-1 hidden rounded-full bg-white/90 px-1.5 text-[10.5px] font-semibold text-brand group-hover:block">Make main</button>}
                {canManage && <button type="button" aria-label="Remove picture" onClick={() => pictures({ remove: im.key })} className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-white/90 text-[12px] text-ink-soft hover:text-stop">✕</button>}
              </div>
            ))}
            {canManage && images.length < 8 && (
              <button type="button" onClick={() => file.current?.click()} className="grid h-[78px] w-[78px] place-items-center rounded-lg border-[1.5px] border-dashed border-line bg-white text-center text-[12.5px] font-medium text-accent hover:border-accent">+ Add<br />picture</button>
            )}
            <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ""; if (x) void pictures({ add: x }); }} />
          </div>
          {images.length === 0 && <span className="text-[12.5px] text-ink-soft">No pictures: the shop front shows the product&apos;s own picture, if it has one.</span>}
        </div>

        <Field label="Online title" error={fieldError(res, "title")}><Input value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder={`${d.product?.name ?? ""} (the product's name)`} maxLength={120} /></Field>
        <Field label="Description" error={fieldError(res, "description")}><Textarea rows={3} value={f.description} onChange={(e) => set({ description: e.target.value })} placeholder={d.product?.description || "What a customer should know"} maxLength={4000} /></Field>

        <h3 className="mt-1 border-t border-line-soft pt-3 text-[13.5px] font-semibold">Offer</h3>
        <div className="flex gap-1.5">
          <Choice on={!f.offerKind} onClick={() => set({ offerKind: "" })}>No offer</Choice>
          <Choice on={f.offerKind === "percent"} onClick={() => set({ offerKind: "percent" })}>% off</Choice>
          <Choice on={f.offerKind === "price"} onClick={() => set({ offerKind: "price" })} disabled={many} title={many ? "A product with sizes takes % off only" : undefined}>Fixed price</Choice>
        </div>
        {fieldError(res, "offerKind") && <span className="text-[12.5px] text-stop">{fieldError(res, "offerKind")}</span>}
        {f.offerKind && (
          <div className="grid grid-cols-3 gap-2">
            <Field label={f.offerKind === "percent" ? "% off" : `Offer price (${sym})`} error={fieldError(res, "offerValue")}><Input type="number" step="any" min="0" value={f.offerValue} onChange={(e) => set({ offerValue: e.target.value })} /></Field>
            <Field label="From" error={fieldError(res, "offerFrom")}><Input type="date" value={f.offerFrom} onChange={(e) => set({ offerFrom: e.target.value })} /></Field>
            <Field label="Until" error={fieldError(res, "offerTo")}><Input type="date" value={f.offerTo} onChange={(e) => set({ offerTo: e.target.value })} /></Field>
          </div>
        )}
        {f.offerKind && <Note>{preview ?? "Type the offer. It shows only when it's lower than the price, between its dates (both days included; empty = no limit)."}</Note>}

        <h3 className="mt-1 border-t border-line-soft pt-3 text-[13.5px] font-semibold">On the shop front</h3>
        <div className="grid grid-cols-2 items-end gap-2">
          <Field label="Max per order" error={fieldError(res, "maxQty")}><Input type="number" step="any" min="0" value={f.maxQty} onChange={(e) => set({ maxQty: e.target.value })} placeholder="No limit" /></Field>
          <label className="flex h-[38px] items-center gap-2 text-[14px]"><Toggle on={f.isFeatured} onChange={(v) => set({ isFeatured: v })} label="Featured" />Featured on the home page</label>
        </div>
        <label className="flex items-center gap-2 text-[14px]"><Toggle on={f.alwaysAvailable} onChange={(v) => set({ alwaysAvailable: v })} label="Always available" /><span>Always available<span className="block text-[12px] text-ink-soft">Made to order: shown in stock without counting stock</span></span></label>

        {many && (
          <div className="text-[13px]"><span className="font-medium text-ink-soft">Sizes and prices (from the product)</span>
            <ul className="mt-1 divide-y divide-line-soft rounded-md border border-line-soft">{d.variations.map((v) => (
              <li key={v.id} className="flex justify-between px-2.5 py-1.5"><span>{v.name}</span><span className="tabular-nums">{v.offerPrice ? <><span className="mr-1 text-ink-soft line-through">{showMoney(sym, v.price)}</span><b className="text-accent">{showMoney(sym, v.offerPrice)}</b></> : showMoney(sym, v.price)}</span></li>
            ))}</ul>
          </div>
        )}
      </fieldset>
      {canManage && (
        <div className="sticky bottom-0 -mx-5 -mb-4 mt-1 flex gap-2 border-t border-line-soft bg-white px-5 py-3">
          <Button type="button" variant="secondary" className="mr-auto !text-stop" disabled={busy} onClick={remove}>Remove from online</Button>
          <Button type="submit" disabled={busy} hotkey="Ctrl+S" data-hotkey="save">{busy ? "Saving…" : "Save"}</Button>
        </div>
      )}
      {confirmDialog}
    </form>
  );
}

// ── Add products ───────────────────────────────────────────────────────────────────────────────────────────────────

type Pick = { id: number; name: string; sku: string; category: string | null };

export function AddProductsButton({ categories }: { categories: Array<{ id: number; name: string; parentId: number | null }> }) {
  const [open, setOpen] = useState(false);
  return (<>
    <Button type="button" hotkey="F2" data-hotkey="new" onClick={() => setOpen(true)}>+ Add products</Button>
    {open && <AddProductsModal categories={categories} onClose={() => setOpen(false)} />}
  </>);
}

function AddProductsModal({ categories, onClose }: { categories: Array<{ id: number; name: string; parentId: number | null }>; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<number | null>(null);
  const [rows, setRows] = useState<Pick[] | null>(null);
  const [more, setMore] = useState(false);
  const [picked, setPicked] = useState<Map<number, Pick>>(new Map());
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const seq = useRef(0);

  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(async () => {
      const r = await searchProductsToAddAction({ search: q, categoryId: cat });
      if (n === seq.current) { setRows(r.rows); setMore(r.more); }
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, cat]);

  // the toast says which categories came online with the products, and which stay hidden (switched off on purpose)
  const addedText = (d: { added: number; categoriesOn: string[]; categoriesHidden: string[] }) => [
    `${d.added} added to the online store`,
    d.categoriesOn.length ? `${d.categoriesOn.length === 1 ? "category" : "categories"} now online: ${d.categoriesOn.join(", ")}` : "",
    d.categoriesHidden.length ? `still hidden: ${d.categoriesHidden.join(", ")} (Online categories)` : "",
  ].filter(Boolean).join(" · ");
  const toggle = (p: Pick) => setPicked((m) => { const n = new Map(m); if (n.has(p.id)) n.delete(p.id); else n.set(p.id, p); return n; });
  const add = async () => {
    const r = await run(() => addProductListingsAction({ productIds: [...picked.keys()], categoryId: null }), addedText);
    if (r.ok) onClose();
  };
  const addCategory = async () => {
    const c = categories.find((x) => x.id === cat);
    if (!c || !(await ask({ title: `Add everything in ${c.name}?`, message: "Every product in this category that isn't online yet is added, shown, with no offer.", confirmLabel: "Add the category", danger: false }))) return;
    const r = await run(() => addProductListingsAction({ productIds: [], categoryId: c.id }), addedText);
    if (r.ok) onClose();
  };
  const parentName = (id: number | null) => categories.find((c) => c.id === id)?.name;

  return (
    <Modal title="Add products to the online store" onClose={onClose} width="w-[720px]">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or SKU…" className="!w-auto min-w-0 flex-1" />
          <Select value={cat ?? ""} onChange={(e) => setCat(Number(e.target.value) || null)} className="!w-48">
            <option value="">All categories</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.parentId ? `${parentName(c.parentId)} › ` : ""}{c.name}</option>)}
          </Select>
          {cat && <Button type="button" variant="secondary" disabled={busy} onClick={addCategory}>Whole category</Button>}
        </div>
        <div className="max-h-[52vh] min-h-[200px] overflow-auto rounded-lg border border-line">
          {rows === null ? <div className="py-10 text-center text-ink-soft">Loading…</div>
            : rows.length === 0 ? <div className="py-10 text-center text-ink-soft">{q || cat ? "Nothing found that isn't online already." : "Every product is online already."}</div> : (
            <ul className="divide-y divide-line-soft">
              {rows.map((p) => (
                <li key={p.id}><label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-zebra">
                  <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p)} className="h-4 w-4 accent-accent" />
                  <span className="min-w-0 flex-1"><span className="font-medium">{p.name}</span><span className="block text-[12px] text-ink-soft">{p.sku}</span></span>
                  <span className="text-[13px] text-ink-soft">{p.category ?? "—"}</span>
                </label></li>
              ))}
              {more && <li className="px-3 py-2 text-[12.5px] text-ink-soft">Showing the first 50. Search or pick a category to find the rest.</li>}
            </ul>
          )}
        </div>
        <p className="text-[12.5px] text-ink-soft">Products already online aren&apos;t listed. New ones are added shown, with no offer; price, stock and name stay as they are in Products.</p>
        <div className="flex items-center gap-2">
          <span className="text-[13.5px] text-ink-soft">{picked.size} ticked</span>
          <Button type="button" variant="secondary" className="ml-auto" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={busy || picked.size === 0} onClick={add}>{picked.size ? `Add ${picked.size} product${picked.size > 1 ? "s" : ""}` : "Add products"}</Button>
        </div>
      </div>
      {confirmDialog}
    </Modal>
  );
}
