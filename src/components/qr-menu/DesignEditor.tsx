"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, Field, Input, PageHeader, Textarea } from "@/components/ui";
import { Note, Thumb, useRun } from "@/components/store/StoreUI";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { useTimeZone } from "@/components/phone/CountryContext";
import { shrinkImage } from "@/components/used-devices/shrink";
import { fmtDate } from "@/lib/format";
import { COLOR_KEYS, COLOR_LABELS, DEFAULT_COLORS, guestMenu, hardToRead, HEX, menuColors, menuSections, PALETTES, type MenuColors } from "@/lib/qr-menu/rules";
import type { CleanDesign } from "@/lib/qr-menu/design";
import { addPictureAction, previewDesignAction, removePictureAction, saveDesignAction } from "@/app/(app)/qr-menu/actions";
import type { ArrangedMenu } from "@/lib/services/qr-menu";
import { PickFile } from "./ArrangeModals";
import { GuestMenu } from "./GuestMenu";
import { PhoneFrame } from "./PhoneFrame";
import { PhoneSaveBar } from "./PhoneSaveBar";

type Saved = { id: number; name: string; isLive: boolean; createdAt: string; source: string; clean: CleanDesign };
/** The design in the preview: what is live, the standard one, an earlier one, or the one just pasted. */
type Trying = { use: "keep" } | { use: "standard" } | { use: "saved"; id: number; name: string; clean: CleanDesign } | { use: "source"; source: string; name: string; clean: CleanDesign; removed: string[] };

/** Second check, on the real page at a small phone's width: what guests must see is there and readable (docs/42 §6). */
function unseen(root: HTMLElement): string | null {
  const must: Array<[string, string]> = [[".qm-shop", "the shop's name"], [".qm-table", "the table"], [".qm-cat", "the category bar"], ["[data-in=list] .qm-name", "product names"], ["[data-in=list] .qm-price", "prices"], ["[data-in=list] .qm-add", "the Select button"]];
  const frame = root.getBoundingClientRect();
  for (const [sel, what] of must) for (const el of [...root.querySelectorAll<HTMLElement>(sel)].slice(0, 3)) {
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6 || parseFloat(getComputedStyle(el).fontSize) < 10 || (!el.closest(".qm-cats") && (r.right <= frame.left + 4 || r.left >= frame.right - 4))) return what;
    for (let p: HTMLElement | null = el; p && p !== root; p = p.parentElement) { const c = getComputedStyle(p); if ((c.visibility !== "visible" && getComputedStyle(root).visibility === "visible") || Number(c.opacity) < 0.35) return what; }
  }
  return null;
}

export function DesignEditor({ data, designs, guide, pictures, canEdit }: { data: ArrangedMenu; designs: Saved[]; guide: string; pictures: Array<{ name: string; url: string }>; canEdit: boolean }) {
  const [colors, setColors] = useState<MenuColors>(data.settings.colors);
  const [trying, setTrying] = useState<Trying>({ use: "keep" });
  const [source, setSource] = useState("");
  const [bad, setBad] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string | null>(null);
  const [picName, setPicName] = useState("");
  const { run, busy } = useRun();
  const { ask, confirmDialog } = useConfirm();
  const [preview, setPreview] = useState(false);
  const tz = useTimeZone();
  const frame = useRef<HTMLDivElement>(null);
  const clean = trying.use === "keep" ? data.design?.clean ?? null : trying.use === "standard" ? null : trying.clean;
  const shown = useMemo(() => guestMenu({ ...data, settings: { ...data.settings, colors, sections: menuSections(data.settings.sections, clean?.blocks.map((b) => b.id)) }, design: clean }), [data, colors, clean]);
  const changed = trying.use !== "keep" || JSON.stringify(colors) !== JSON.stringify(data.settings.colors);
  const poor = hardToRead(colors);
  useEffect(() => { const t = setTimeout(() => setHidden(clean && frame.current ? unseen(frame.current) : null), 400); return () => clearTimeout(t); }, [clean, colors]);

  const copy = async () => { try { await navigator.clipboard.writeText(guide); toast("Copied. Paste it to your AI."); } catch { toast("Your browser didn't allow copying. Use Download instead.", "error"); } };
  const download = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([guide], { type: "text/markdown" })); a.download = "menu-design-guide.md"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  const look = async () => {
    setBad(null);
    const r = await run(() => previewDesignAction({ source }));
    if (!r.ok) return setBad(r.error.fieldErrors?.source?.[0] ?? r.error.message);
    if (!r.data.ok) return setBad(r.data.error);
    setTrying({ use: "source", source, name: r.data.name, clean: r.data.clean, removed: r.data.removed });
    setPreview(true);
    if (Object.keys(r.data.colors).length) setColors(menuColors(r.data.colors, colors));
  };
  const save = async () => {
    const r = await run(() => saveDesignAction({ colors, choice: trying.use === "source" ? { use: "source", source: trying.source } : trying.use === "saved" ? { use: "saved", id: trying.id } : { use: trying.use } }), "Saved. Guests see it now.");
    if (r.ok) { setTrying({ use: "keep" }); setSource(""); }
  };
  const addPicture = async (f: File) => { const r = await run(async () => addPictureAction({ name: picName, file: await shrinkImage(f) }), "Picture added"); if (r.ok) setPicName(""); };
  const removePicture = async (name: string) => { if (await ask({ title: `Delete the picture ${name}?`, message: "Designs you kept that use it will show without it.", confirmLabel: "Delete" })) await run(() => removePictureAction({ name }), "Deleted"); };

  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Menu design" subtitle={trying.use !== "keep" || changed ? "Not saved yet" : data.design ? `Design in use: ${data.design.name}` : "The standard design is in use"}
        actions={canEdit ? <>{changed && <Button type="button" variant="secondary" onClick={() => { setTrying({ use: "keep" }); setColors(data.settings.colors); setBad(null); }}>Undo</Button>}<Button type="button" data-hotkey="save" hotkey="Ctrl+S" disabled={busy || !changed || !!hidden} onClick={save}>{busy ? "Saving…" : "Save"}</Button></> : undefined} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(0,1fr)_376px]">
        <fieldset disabled={!canEdit} className={`flex min-w-0 flex-col gap-3 ${preview ? "max-lg:hidden" : ""}`}>
          {hidden && <Alert>With this design guests can&apos;t see {hidden}, so it can&apos;t be saved. Ask the AI to fix it.</Alert>}
          <section className="gbox p-4">
            <h2 className="text-[15px] font-semibold">Colours</h2>
            <div className="mt-2 flex flex-wrap gap-2">{PALETTES.map((p) => (
              <button key={p.name} type="button" onClick={() => setColors(p.colors)} aria-pressed={JSON.stringify(p.colors) === JSON.stringify(colors)} className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-[13.5px] hover:border-accent aria-pressed:border-accent aria-pressed:bg-brand-soft"><span className="flex overflow-hidden rounded border border-line">{[p.colors.header, p.colors.button, p.colors.tint].map((c) => <i key={c} className="h-5 w-4" style={{ background: c }} />)}</span>{p.name}</button>))}</div>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">{COLOR_KEYS.map((k) => <ColorField key={k} label={COLOR_LABELS[k]} value={colors[k]} onChange={(v) => setColors({ ...colors, [k]: v })} />)}</div>
            {poor.length > 0 && <div className="mt-3"><Alert>The text is hard to read on the {poor.map((k) => COLOR_LABELS[k].toLowerCase()).join(" and ")} colour. Choose a darker or lighter one.</Alert></div>}
            {!poor.length && colors !== DEFAULT_COLORS && <p className="mt-2 text-[12.5px] text-ink-soft">Words on the header and buttons turn black or white by themselves.</p>}
          </section>

          <section className="gbox p-4">
            <h2 className="text-[15px] font-semibold">Your own design</h2>
            <p className="text-[12.5px] text-ink-soft">Copy the guide, give it to ChatGPT, Claude or any AI, and say what you want. Then paste its answer here.</p>
            <div className="mt-2 flex flex-wrap gap-2"><Button type="button" variant="secondary" onClick={copy}>Copy the guide</Button><Button type="button" variant="secondary" onClick={download}>Download it</Button></div>
            <div className="mt-3"><Field label="The AI's answer" error={bad ? [bad] : undefined}><Textarea rows={7} spellCheck={false} className="font-mono !text-[12.5px]" value={source} placeholder={'<qr-design version="1" …>'} onChange={(e) => { setSource(e.target.value); setBad(null); }} /></Field></div>
            <div className="mt-2 flex items-center gap-3"><Button type="button" variant="secondary" disabled={busy || !source.trim()} onClick={look}>See it on the phone</Button>{trying.use === "source" && <span className="text-[13px]">Showing <b>{trying.name}</b>. Save to use it.</span>}</div>
            {trying.use === "source" && trying.removed.length > 0 && <div className="mt-3"><Note>Left out, because it isn&apos;t allowed on the menu: {trying.removed.join(", ")}.</Note></div>}
          </section>

          <section className="gbox p-4">
            <h2 className="text-[15px] font-semibold">Pictures for the design</h2>
            <p className="text-[12.5px] text-ink-soft">Upload pictures first, then copy the guide: it tells the AI their names.</p>
            {pictures.length > 0 && <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">{pictures.map((p) => <li key={p.name} className="flex min-w-0 items-center gap-2 rounded-lg border border-line p-1.5"><Thumb url={p.url} size={40} /><span className="min-w-0 flex-1 truncate text-[13px]" title={p.name}>{p.name}</span><button type="button" onClick={() => removePicture(p.name)} aria-label={`Delete ${p.name}`} className="grid h-8 w-7 shrink-0 place-items-center rounded text-ink-soft hover:bg-zebra">✕</button></li>)}</ul>}
            <div className="mt-2 flex flex-wrap items-end gap-2"><div className="w-52"><Field label="Name"><Input value={picName} maxLength={30} placeholder="front-door" onChange={(e) => setPicName(e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-"))} /></Field></div><PickFile label="Upload picture" disabled={busy || !picName} onFile={addPicture} /></div>
          </section>

          <section className="gbox p-4">
            <h2 className="text-[15px] font-semibold">Go back to</h2>
            <ul className="mt-1">
              <li className="flex min-h-11 items-center gap-2 border-b border-line-soft text-[14px]"><span className="flex-1">Standard design</span>{!data.design ? <Badge tone="blue">In use</Badge> : <Button type="button" variant="secondary" onClick={() => setTrying({ use: "standard" })}>See it</Button>}</li>
              {designs.map((d) => <li key={d.id} className="flex min-h-11 items-center gap-2 border-b border-line-soft text-[14px] last:border-0"><span className="min-w-0 flex-1 truncate">{d.name}<span className="ml-2 text-[12.5px] text-ink-soft">{fmtDate(d.createdAt, tz)}</span></span><Button type="button" variant="ghost" onClick={() => setSource(d.source)}>Show its code</Button>{d.isLive ? <Badge tone="blue">In use</Badge> : <Button type="button" variant="secondary" onClick={() => setTrying({ use: "saved", id: d.id, name: d.name, clean: d.clean })}>See it</Button>}</li>)}
            </ul>
            <p className="mt-2 text-[12.5px] text-ink-soft">The last 10 designs are kept.</p>
          </section>
        </fieldset>
        <div className={preview ? "" : "max-lg:invisible max-lg:absolute max-lg:-left-[9999px]"}><PhoneFrame ref={frame} note={data.items.length ? "This is what guests see. Save to put it live." : "Add products on Arrange menu to see them here."}><GuestMenu menu={shown} table="Table 4" /></PhoneFrame></div>
      </div>
      <PhoneSaveBar preview={preview} onPreview={setPreview} dirty={changed && !hidden} busy={busy} canEdit={canEdit} onSave={save} />
      {confirmDialog}
    </div>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null); // while a code is being typed and isn't a colour yet
  return (
    <div><div className="mb-1 text-[13.5px] font-medium text-ink-soft">{label}</div>
      <div className="flex gap-1.5"><input type="color" aria-label={`${label} colour`} value={value} onChange={(e) => { setTyped(null); onChange(e.target.value); }} className="h-[38px] w-11 shrink-0 cursor-pointer rounded-lg border border-line bg-white p-1" />
        <Input aria-label={`${label} colour code`} maxLength={7} value={typed ?? value} aria-invalid={typed != null} onChange={(e) => { const v = e.target.value.trim(); if (HEX.test(v)) { setTyped(null); onChange(v); } else setTyped(v); }} onBlur={() => setTyped(null)} /></div></div>
  );
}
