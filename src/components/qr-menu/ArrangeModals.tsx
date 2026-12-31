"use client";
import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { useConfirm } from "@/components/ui/useConfirm";
import { fieldError, Note, showMoney, Thumb, Toggle, useRun } from "@/components/store/StoreUI";
import { shrinkImage } from "@/components/used-devices/shrink";
import { addMenuItemsAction, deleteSlideAction, saveSlideAction, searchForMenuAction, setItemImageAction } from "@/app/(app)/qr-menu/actions";
import type { ArrangedCategory, ArrangedItem, ArrangedSlide } from "@/lib/qr-menu/rules";
import type { ActionResult } from "@/lib/validation/common";

const PICTURES = "image/jpeg,image/png,image/webp";
/** A button that opens the file picker (and the camera on a phone). */
export function PickFile({ label, onFile, disabled, accept = PICTURES }: { label: string; onFile: (f: File) => void; disabled?: boolean; accept?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return <><input ref={ref} type="file" accept={accept} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} /><Button type="button" variant="secondary" disabled={disabled} onClick={() => ref.current?.click()}>{label}</Button></>;
}

/** Products not on the menu yet: tick some, or add a whole category. */
export function AddProducts({ categories, onClose }: { categories: Array<{ id: number; name: string }>; onClose: () => void }) {
  const [search, setSearch] = useState(""), [cat, setCat] = useState("");
  const [found, setFound] = useState<{ rows: Array<{ id: number; name: string; sku: string; category: string | null }>; more: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const { run, busy } = useRun();
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const r = await searchForMenuAction({ search, categoryId: cat ? Number(cat) : null });
      if (live) { if (r.ok) { setFound(r.data); setError(null); } else setError(r.error.message); }
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [search, cat]);
  const add = async (input: { productIds: number[]; categoryId: number | null }) => { const r = await run(() => addMenuItemsAction(input), (d) => `${d.added} added to the menu`); if (r.ok) onClose(); };
  const toggle = (id: number) => setTicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  return (
    <Modal title="Add products to the menu" onClose={onClose}>
      <div className="grid gap-2 sm:grid-cols-2">
        <Input autoFocus type="search" aria-label="Search products" placeholder="Search by name or SKU" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select aria-label="Category" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
      </div>
      <div className="mt-2 h-[min(340px,45vh)] overflow-y-auto rounded-lg border border-line">
        {error ? <p className="p-4 text-[13.5px] text-stop">{error}</p> : !found ? <p className="p-4 text-[13.5px] text-ink-soft">Looking…</p> : !found.rows.length ? <p className="p-4 text-[13.5px] text-ink-soft">Nothing to add here. Products marked &quot;Not for selling&quot; and rentals can&apos;t be on the menu.</p>
          : found.rows.map((p) => (
            <label key={p.id} className="flex min-h-10 cursor-pointer items-center gap-2.5 border-b border-line-soft px-3 text-[14px] hover:bg-zebra"><input type="checkbox" className="h-4 w-4 accent-accent" checked={ticked.has(p.id)} onChange={() => toggle(p.id)} /><span className="min-w-0 flex-1 truncate">{p.name}</span><span className="shrink-0 text-[12.5px] text-ink-soft">{p.category ?? "No category"}</span></label>))}
        {found?.more && <p className="p-3 text-[12.5px] text-ink-soft">The first 50 are shown. Search to find others.</p>}
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {cat && !search && !!found?.rows.length && <Button type="button" variant="secondary" disabled={busy} onClick={() => add({ productIds: [], categoryId: Number(cat) })}>Add the whole category</Button>}
        <Button type="button" disabled={busy || !ticked.size} onClick={() => add({ productIds: [...ticked], categoryId: null })}>{ticked.size ? `Add ${ticked.size}` : "Add"}</Button>
      </div>
    </Modal>
  );
}

/** One product on the menu: name, words and picture for guests, its choices. Kept with the page's Save; a picture is saved at once. */
export function ItemModal({ item, sym, canEdit, onChange, onRemove, onClose }: { item: ArrangedItem; sym: string; canEdit: boolean; onChange: (p: Partial<ArrangedItem>) => void; onRemove: () => void; onClose: () => void }) {
  const { run, busy } = useRun();
  const many = item.choices.length > 1;
  const choice = (id: number, p: { on?: boolean; soldOut?: boolean }) => onChange({ choices: item.choices.map((c) => (c.id === id ? { ...c, ...p } : c)) });
  const picture = async (f: File | null) => { await run(async () => setItemImageAction({ productId: item.productId, file: f ? await shrinkImage(f) : null }), f ? "Picture saved" : "Picture removed"); };
  return (
    <Modal title={item.productName} onClose={onClose}>
      <fieldset disabled={!canEdit} className="flex flex-col gap-3">
        <div className="flex items-center gap-3"><Thumb url={item.image ?? item.productImage} size={72} />
          <div className="flex flex-wrap gap-2"><PickFile label={item.image ? "Change picture" : "Add picture"} disabled={busy} onFile={picture} />{item.image && <Button type="button" variant="ghost" disabled={busy} onClick={() => picture(null)}>Remove</Button>}</div></div>
        <Field label="Name for guests" hint="Bills and stock keep the product's own name"><Input value={item.title} maxLength={80} placeholder={item.productName} onChange={(e) => onChange({ title: e.target.value })} /></Field>
        <Field label="A few words"><Textarea rows={2} value={item.description} maxLength={300} placeholder={item.productDescription || "Example: Slow cooked, served with raita"} onChange={(e) => onChange({ description: e.target.value })} /></Field>
        <div className="flex flex-wrap gap-x-6"><Checkbox label="Popular" checked={item.popular} onChange={(e) => onChange({ popular: e.target.checked })} /><Checkbox label="Sold out today" checked={item.soldOut} onChange={(e) => onChange({ soldOut: e.target.checked })} /></div>
        {many && <div>
          <div className="mb-1 text-[13.5px] font-medium text-ink-soft">Choices guests can select</div>
          <ul className="rounded-lg border border-line">{item.choices.map((c) => (
            <li key={c.id} className="flex min-h-11 items-center gap-3 border-b border-line-soft px-3 text-[14px] last:border-0"><span className={`min-w-0 flex-1 truncate ${c.on ? "" : "text-ink-soft"}`}>{c.name}</span><span className="tabular-nums">{showMoney(sym, c.price)}</span>
              <label className="flex items-center gap-1.5 text-[12.5px] text-ink-soft"><input type="checkbox" className="h-4 w-4 accent-accent" checked={c.soldOut} onChange={(e) => choice(c.id, { soldOut: e.target.checked })} />Sold out today</label><Toggle on={c.on} label={`Show ${c.name}`} onChange={(on) => choice(c.id, { on })} /></li>))}</ul>
        </div>}
        <Note>{many ? "Prices come from the product. Hide a choice with its switch." : "The price comes from the product. For Half and Full, open the product and add variants: guests then get a Select button."}</Note>
      </fieldset>
      <div className="mt-4 flex justify-between gap-2">{canEdit ? <Button type="button" variant="ghost" className="text-stop" onClick={onRemove}>Take off the menu</Button> : <span />}<Button type="button" onClick={onClose}>Done</Button></div>
    </Modal>
  );
}

export function SlideModal({ slide, kind, categories, items, canEdit, onClose }: { slide: ArrangedSlide | null; kind: "slide" | "banner"; categories: ArrangedCategory[]; items: ArrangedItem[]; canEdit: boolean; onClose: () => void }) {
  const [f, setF] = useState({ title: slide?.title ?? "", subtitle: slide?.subtitle ?? "", linkType: (slide?.link?.type ?? "none") as "none" | "category" | "product", linkId: String(slide?.link?.id ?? ""), startsOn: slide?.startsOn ?? "", endsOn: slide?.endsOn ?? "", isActive: slide?.isActive ?? true });
  const [file, setFile] = useState<{ file: File; url: string } | null>(null);
  const [noImage, setNoImage] = useState(false);
  const [res, setRes] = useState<ActionResult<unknown> | null>(null);
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const up = (p: Partial<typeof f>) => setF({ ...f, ...p });
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.url); }, [file]);
  const url = file?.url ?? (noImage ? null : slide?.image ?? null), word = kind === "slide" ? "offer" : "banner";
  const choose = async (x: File) => { const s = await shrinkImage(x); setFile({ file: s, url: URL.createObjectURL(s) }); setNoImage(false); };
  const save = async () => { const r = await run(() => saveSlideAction({ id: slide?.id ?? null, kind, ...f, linkId: f.linkType === "none" ? null : f.linkId, file: file?.file ?? null, noImage: noImage && !file }), "Saved"); setRes(r); if (r.ok) onClose(); };
  const del = async () => { if (await ask({ title: `Delete this ${word}?`, message: "It can't be brought back. To hide it for a while, switch it off.", confirmLabel: "Delete" })) { const r = await run(() => deleteSlideAction({ id: slide!.id }), "Deleted"); if (r.ok) onClose(); } };
  return (
    <Modal title={slide ? `Change ${word}` : `Add ${word}`} onClose={onClose}>
      <fieldset disabled={!canEdit} className="flex flex-col gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {url && <img src={url} alt="" className="max-h-44 w-full rounded-lg border border-line object-cover" />}
        <div className="flex flex-wrap items-center gap-2"><PickFile label={url ? "Change picture" : "Add picture"} onFile={choose} />{url && <Button type="button" variant="ghost" onClick={() => { setFile(null); setNoImage(true); }}>Remove</Button>}<span className="text-[12.5px] text-ink-soft">A wide picture is best, like 1500 by 600</span></div>
        <Field label="Title" error={fieldError(res, "title")}><Input value={f.title} maxLength={60} placeholder="Example: 20% off biryani today" onChange={(e) => up({ title: e.target.value })} /></Field>
        <Field label="Second line"><Input value={f.subtitle} maxLength={100} onChange={(e) => up({ subtitle: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="A tap opens"><Select value={f.linkType} onChange={(e) => up({ linkType: e.target.value as typeof f.linkType, linkId: "" })}><option value="none">Nothing</option><option value="category">A category</option><option value="product">A product</option></Select></Field>
          {f.linkType !== "none" && <Field label={f.linkType === "category" ? "Category" : "Product"} error={fieldError(res, "linkId")}><Select value={f.linkId} onChange={(e) => up({ linkId: e.target.value })}><option value="">Pick one</option>{f.linkType === "category" ? categories.map((c) => <option key={c.id} value={c.id}>{c.title || c.name}</option>) : items.map((i) => <option key={i.productId} value={i.productId}>{i.title || i.productName}</option>)}</Select></Field>}
          <Field label="First day" hint="Empty = now"><Input type="date" value={f.startsOn} onChange={(e) => up({ startsOn: e.target.value })} /></Field>
          <Field label="Last day" hint="Empty = until you stop it" error={fieldError(res, "endsOn")}><Input type="date" value={f.endsOn} onChange={(e) => up({ endsOn: e.target.value })} /></Field>
        </div>
        <Checkbox label="Show it to guests" checked={f.isActive} onChange={(e) => up({ isActive: e.target.checked })} />
      </fieldset>
      {canEdit && <div className="mt-4 flex justify-between gap-2">{slide ? <Button type="button" variant="ghost" className="text-stop" disabled={busy} onClick={del}>Delete</Button> : <span />}<Button type="button" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</Button></div>}
      {confirmDialog}
    </Modal>
  );
}
