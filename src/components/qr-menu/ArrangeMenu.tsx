"use client";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Badge, Button, Choice, EmptyState, Input, PageHeader } from "@/components/ui";
import { Note, Thumb, Toggle, useRun } from "@/components/store/StoreUI";
import { GripIcon } from "@/lib/use-drag-order";
import { useConfirm } from "@/components/ui/useConfirm";
import { guestMenu, MAX_NOTE, SECTION_LABELS, slideLive, type ArrangedCategory, type ArrangedItem, type ArrangedSlide, type MenuSection, type SectionKey } from "@/lib/qr-menu/rules";
import type { ArrangedMenu } from "@/lib/services/qr-menu";
import { saveArrangementAction } from "@/app/(app)/qr-menu/actions";
import { AddProducts, ItemModal, SlideModal } from "./ArrangeModals";
import { GuestMenu } from "./GuestMenu";
import { PhoneFrame } from "./PhoneFrame";
import { PhoneSaveBar } from "./PhoneSaveBar";
import { useOrder } from "./use-order";

type State = { bar: "top" | "bottom"; look: "grid" | "list"; note: string; sections: MenuSection[]; categories: ArrangedCategory[]; items: ArrangedItem[]; slides: ArrangedSlide[]; removed: number[] };
const stateOf = (d: ArrangedMenu): State => ({ bar: d.settings.bar, look: d.settings.look, note: d.settings.note, sections: d.settings.sections, categories: d.categories, items: d.items, slides: d.slides, removed: [] });
/** What Save sends. */
const payload = (s: State) => ({
  bar: s.bar, look: s.look, note: s.note.trim(), sections: s.sections, removed: s.removed, slides: s.slides.map((x) => x.id),
  categories: s.categories.map((c) => ({ id: c.id, title: c.title, on: c.on })),
  items: s.items.map((i) => ({ productId: i.productId, title: i.title, description: i.description, on: i.on, popular: i.popular, soldOut: i.soldOut, hidden: i.choices.filter((c) => !c.on).map((c) => c.id), sold: i.choices.filter((c) => c.soldOut).map((c) => c.id) })),
});
/** Fresh rows from the server under what is being arranged: order and edits stay, new ones join last, gone ones leave. */
function merge<T>(mine: T[], fresh: T[], key: (t: T) => number, keep: (m: T, f: T) => T): T[] {
  const by = new Map(fresh.map((f) => [key(f), f])), have = new Set(mine.map(key));
  return [...mine.flatMap((m) => { const f = by.get(key(m)); return f ? [keep(m, f)] : []; }), ...fresh.filter((f) => !have.has(key(f)))];
}

export function ArrangeMenu({ data, allCategories, canEdit }: { data: ArrangedMenu; allCategories: Array<{ id: number; name: string }>; canEdit: boolean }) {
  const [st, setSt] = useState<State>(() => stateOf(data));
  const [seen, setSeen] = useState(data);
  const dirtyFrom = (d: ArrangedMenu) => JSON.stringify(payload(st)) !== JSON.stringify(payload(stateOf(d)));
  if (seen !== data) {
    // a save, an added product or a new slide brought fresh data: unsaved arranging is kept
    setSeen(data);
    const f = stateOf(data);
    setSt(!dirtyFrom(seen) ? f : {
      ...st, items: merge(st.items, f.items.filter((i) => !st.removed.includes(i.productId)), (i) => i.productId, (m, n) => ({ ...n, title: m.title, description: m.description, on: m.on, popular: m.popular, soldOut: m.soldOut, choices: n.choices.map((c) => ({ ...c, ...pick(m.choices.find((x) => x.id === c.id)) })) })),
      categories: merge(st.categories, f.categories, (c) => c.id, (m, n) => ({ ...n, title: m.title, on: m.on })), slides: merge(st.slides, f.slides, (s) => s.id, (_, n) => n),
    });
  }
  const dirty = dirtyFrom(data);
  const [openCat, setOpenCat] = useState<number | null>(data.categories[0]?.id ?? null);
  const [modal, setModal] = useState<{ add?: true; item?: number; slide?: ArrangedSlide | "slide" | "banner" } | null>(null);
  const [preview, setPreview] = useState(false);
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const up = (p: Partial<State>) => setSt((s) => ({ ...s, ...p }));
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [dirty]);

  const shown = useMemo(() => guestMenu({ ...data, settings: { ...data.settings, bar: st.bar, look: st.look, note: st.note.trim(), sections: st.sections }, categories: st.categories, items: st.items, slides: st.slides, design: data.design?.clean ?? null }), [data, st]);
  const secs = useOrder(st.sections, (sections) => up({ sections }), (s) => s.key);
  const cats = useOrder(st.categories, (categories) => up({ categories }), (c) => c.id);
  const setItem = (id: number, p: Partial<ArrangedItem>) => setSt((s) => ({ ...s, items: s.items.map((i) => (i.productId === id ? { ...i, ...p } : i)) }));
  const orderIn = (cat: number, next: ArrangedItem[]) => setSt((s) => { let n = 0; return { ...s, items: s.items.map((i) => (i.categoryId === cat ? next[n++]! : i)) }; });
  const save = () => run(() => saveArrangementAction(payload(st)), "Saved. Guests see it now.");
  const takeOff = async (i: ArrangedItem) => {
    if (!(await ask({ title: `Take ${i.title || i.productName} off the menu?`, message: "Its name, words and picture for the menu are removed when you save. To hide it for a while, use the switch.", confirmLabel: "Take off" }))) return;
    setModal(null); setSt((s) => ({ ...s, items: s.items.filter((x) => x.productId !== i.productId), removed: [...s.removed, i.productId] }));
  };
  const secName = (key: string) => (key.startsWith("block:") ? { name: data.design?.clean.blocks.find((b) => `block:${b.id}` === key)?.title ?? "Block", hint: "From your design" } : SECTION_LABELS[key as SectionKey]);
  const live = (kind: "slide" | "banner") => st.slides.filter((s) => s.kind === kind && slideLive(s, data.today)).length;
  const emptyHint = (key: string) => (key === "slider" && !live("slide") ? "Nothing to show yet" : key === "banner" && !live("banner") ? "Nothing to show yet" : key === "note" && !st.note.trim() ? "Type the note below" : key === "popular" && !st.items.some((i) => i.popular) ? "No item is marked popular" : null);
  const item = modal?.item != null ? st.items.find((i) => i.productId === modal.item) : null;

  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Arrange menu" subtitle={dirty ? "Not saved yet" : `${shown.items.length} products shown to guests`}
        actions={canEdit ? <><Button type="button" variant="secondary" data-hotkey="new" hotkey="F2" onClick={() => setModal({ add: true })}>Add products</Button><Button type="button" data-hotkey="save" hotkey="Ctrl+S" disabled={busy || !dirty} onClick={save}>{busy ? "Saving…" : "Save"}</Button></> : undefined} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_376px]">
        <fieldset disabled={!canEdit} className={`flex min-w-0 flex-col gap-3 ${preview ? "max-lg:hidden" : ""}`}>
          <Box title="Page order" hint="Drag a part to move it. Switch off what you don't want.">
            <ul>
              {st.sections.map((s, i) => { const n = secName(s.key), e = s.on ? emptyHint(s.key) : null; return (
                <Row key={s.key} drag={secs} i={i} id={s.key} name={n.name}>
                  <span className={`min-w-0 flex-1 ${s.on ? "" : "text-ink-soft"}`}><b className="font-medium">{n.name}</b>{(e ?? n.hint) && <span className="ml-2 text-[12.5px] text-ink-soft">{e ?? n.hint}</span>}</span>
                  {s.key === "items" ? <span className="text-[12.5px] text-ink-soft">Always shown</span> : <Toggle on={s.on} label={`Show ${n.name}`} onChange={(on) => up({ sections: st.sections.map((x) => (x.key === s.key ? { ...x, on } : x)) })} />}
                </Row>); })}
            </ul>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Pair label="Category bar" value={st.bar} onChange={(bar) => up({ bar })} options={[["top", "Top"], ["bottom", "Bottom"]]} />
              <Pair label="Products" value={st.look} onChange={(look) => up({ look })} options={[["grid", "Two in a line"], ["list", "List"]]} />
            </div>
            <label className="mt-3 flex flex-col gap-1 text-[13.5px] font-medium text-ink-soft">Shop note<Input value={st.note} maxLength={MAX_NOTE} placeholder="Example: We close at 11 pm" onChange={(e) => up({ note: e.target.value })} /></label>
          </Box>

          <Box title="Offers slider and banner" hint="The slider shows all of its pictures. The page shows one banner: the first that is running."
            action={canEdit && <span className="flex gap-2"><Button type="button" variant="secondary" onClick={() => setModal({ slide: "slide" })}>Add offer</Button><Button type="button" variant="secondary" onClick={() => setModal({ slide: "banner" })}>Add banner</Button></span>}>
            {st.slides.length ? <Slides slides={st.slides} today={data.today} onOrder={(slides) => up({ slides })} onOpen={(s) => setModal({ slide: s })} /> : <p className="text-[13.5px] text-ink-soft">None yet.</p>}
          </Box>

          <Box title="Categories and products" hint="Drag a category or a product to move it. The name can be changed for guests only.">
            {!st.items.length ? <EmptyState title="No products on the menu yet" hint="Guests only ever see the products you add here." action={canEdit ? <Button type="button" onClick={() => setModal({ add: true })}>Add products</Button> : undefined} />
              : <ul>{st.categories.map((c, i) => { const list = st.items.filter((x) => x.categoryId === c.id), open = openCat === c.id && cats.dragging == null; return (
                <Row key={c.id} drag={cats} i={i} id={c.id} name={c.title || c.name} fixed={c.id === 0}
                  below={open && <CategoryItems c={c} items={list} canEdit={canEdit} sym={data.sym} onOrder={(l) => orderIn(c.id, l)} onItem={setItem} onOpen={(id) => setModal({ item: id })} onTitle={(title) => up({ categories: st.categories.map((x) => (x.id === c.id ? { ...x, title } : x)) })} />}>
                  <button type="button" aria-expanded={open} onClick={() => setOpenCat(open ? null : c.id)} className={`flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left ${c.on ? "" : "text-ink-soft"}`}>
                    <svg viewBox="0 0 20 20" className={`h-4 w-4 shrink-0 fill-none stroke-current stroke-2 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden><path d="M8 5l5 5-5 5" /></svg>
                    <b className="truncate font-medium">{c.title || c.name}</b><span className="shrink-0 text-[12.5px] text-ink-soft">{list.length} {list.length === 1 ? "product" : "products"}</span>
                  </button>
                  {c.id !== 0 && <Toggle on={c.on} label={`Show ${c.title || c.name}`} onChange={(on) => up({ categories: st.categories.map((x) => (x.id === c.id ? { ...x, on } : x)) })} />}
                </Row>); })}</ul>}
          </Box>
          {!canEdit && <Note>Your role can look but not change the menu.</Note>}
        </fieldset>
        <div className={preview ? "" : "max-lg:hidden"}><PhoneFrame note="This is what guests see. Save to put it live."><GuestMenu menu={shown} table="Table 4" /></PhoneFrame></div>
      </div>
      <PhoneSaveBar preview={preview} onPreview={setPreview} dirty={dirty} busy={busy} canEdit={canEdit} onSave={save} />
      {modal?.add && <AddProducts categories={allCategories} onClose={() => setModal(null)} />}
      {item && <ItemModal key={item.productId} item={item} sym={data.sym} canEdit={canEdit} onChange={(p) => setItem(item.productId, p)} onRemove={() => takeOff(item)} onClose={() => setModal(null)} />}
      {modal?.slide && <SlideModal slide={typeof modal.slide === "string" ? null : modal.slide} kind={typeof modal.slide === "string" ? modal.slide : modal.slide.kind} categories={st.categories.filter((c) => c.id > 0)} items={st.items} canEdit={canEdit} onClose={() => setModal(null)} />}
      {confirmDialog}
    </div>
  );
}
const pick = (c: { on: boolean; soldOut: boolean } | undefined) => (c ? { on: c.on, soldOut: c.soldOut } : {});

function Box({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="gbox p-4"><div className="mb-2 flex flex-wrap items-start justify-between gap-2"><div><h2 className="text-[15px] font-semibold">{title}</h2>{hint && <p className="text-[12.5px] text-ink-soft">{hint}</p>}</div>{action}</div>{children}</section>;
}
function Pair<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: Array<[T, string]> }) {
  return <div role="group" aria-label={label}><div className="mb-1 text-[13.5px] font-medium text-ink-soft">{label}</div><div className="grid grid-cols-2 gap-2">{options.map(([v, t]) => <Choice key={v} on={value === v} onClick={() => onChange(v)}>{t}</Choice>)}</div></div>;
}

/** A row moved by its grip: dragged with a mouse or a finger, or with the arrow keys. */
function Row({ drag, i, id, name, fixed, children, below }: { drag: Pick<ReturnType<typeof useOrder<never>>, "dragging" | "grip">; i: number; id: string | number; name: string; /** can't be moved */ fixed?: boolean; children: ReactNode; below?: ReactNode }) {
  return (
    <li className={`border-b border-line-soft last:border-0 ${drag.dragging === id ? "bg-brand-soft" : ""}`}>
      <div className="flex min-h-11 items-center gap-2 text-[14px]">
        {fixed ? <span className="w-6 max-sm:w-10" /> : <button type="button" {...drag.grip(i)} aria-label={`Move ${name}. Use the up and down arrow keys.`} title="Drag to move" className="grid h-8 w-6 shrink-0 place-items-center rounded text-ink-soft hover:bg-zebra max-sm:h-11 max-sm:w-10"><GripIcon /></button>}
        {children}
      </div>
      {below}
    </li>
  );
}

function Slides({ slides, today, onOrder, onOpen }: { slides: ArrangedSlide[]; today: string; onOrder: (s: ArrangedSlide[]) => void; onOpen: (s: ArrangedSlide) => void }) {
  const drag = useOrder(slides, onOrder, (s) => s.id);
  return <ul>{slides.map((s, i) => { const name = s.title || (s.kind === "slide" ? "Offer" : "Banner"); return (
    <Row key={s.id} drag={drag} i={i} id={s.id} name={name}>
      <button type="button" onClick={() => onOpen(s)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-left hover:text-accent">
        <Thumb url={s.image} size={36} /><span className="min-w-0"><b className="block truncate font-medium">{name}</b><span className="block truncate text-[12.5px] text-ink-soft">{s.kind === "slide" ? "In the slider" : "Banner"}</span></span>
      </button>
      <Badge tone={slideLive(s, today) ? "blue" : "neutral"}>{!s.isActive ? "Off" : s.startsOn && s.startsOn > today ? "Not started" : s.endsOn && s.endsOn < today ? "Ended" : "Running"}</Badge>
    </Row>); })}</ul>;
}

function CategoryItems({ c, items, sym, canEdit, onOrder, onItem, onOpen, onTitle }: { c: ArrangedCategory; items: ArrangedItem[]; sym: string; canEdit: boolean; onOrder: (l: ArrangedItem[]) => void; onItem: (id: number, p: Partial<ArrangedItem>) => void; onOpen: (id: number) => void; onTitle: (t: string) => void }) {
  const drag = useOrder(items, onOrder, (i) => i.productId);
  return (
    <div className="mb-2 rounded-lg bg-zebra px-2 py-1 sm:ml-8">
      {canEdit && c.id !== 0 && <label className="flex items-center gap-2 py-1.5 text-[13px] text-ink-soft"><span className="shrink-0">Name for guests</span><Input className="!h-9" value={c.title} maxLength={60} placeholder={c.name} onChange={(e) => onTitle(e.target.value)} /></label>}
      <ul>{items.map((x, i) => { const name = x.title || x.productName; const off = x.choices.filter((k) => !k.on).length; return (
        <Row key={x.productId} drag={drag} i={i} id={x.productId} name={name}>
          <button type="button" onClick={() => onOpen(x.productId)} className={`flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-left hover:text-accent ${x.on ? "" : "text-ink-soft"}`}>
            <Thumb url={x.image ?? x.productImage} size={34} />
            <span className="min-w-0"><b className="block truncate font-medium">{name}</b><span className="block truncate text-[12.5px] text-ink-soft">{x.choices.length > 1 ? `${x.choices.length} choices${off ? `, ${off} hidden` : ""}` : `${sym}${Number(x.choices[0]!.price)}`}</span></span>
          </button>
          {x.popular && <Badge tone="blue">Popular</Badge>}{x.soldOut && <Badge>Sold out today</Badge>}
          <Toggle on={x.on} label={`Show ${name}`} onChange={(on) => onItem(x.productId, { on })} />
        </Row>); })}</ul>
      {!items.length && <p className="py-2 text-[13px] text-ink-soft">No products in this category.</p>}
    </div>
  );
}
