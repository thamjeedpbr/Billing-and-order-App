"use client";
import { memo, useEffect, useMemo, useRef, useState, useTransition, type FormEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Checkbox, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideMore, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { PlacedEls } from "@/components/products/LabelSheet";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { elName, LAYOUT_EXTRAS, LAYOUT_FIELDS, LAYOUT_GROUPS, layoutElSchema, layoutWarnings, PAPER_SIZES, placeEl, sampleValues, type LayoutDesign, type LayoutEl, type LayoutExtra, type LayoutField, type LayoutKind, type LayoutValues } from "@/lib/repair-layout";
import { layoutVersionAction, saveRepairLayoutAction } from "@/app/(app)/settings/repair/layouts/actions";
import { LAYOUT_FONT, LayoutPrint } from "./LayoutPages";
import { scanToDataUrl } from "./scan";

type State = { d: LayoutDesign; scan: string | null };
type Mode = "edit" | "form" | "print";
const PX = 96 / 25.4, SNAP = 0.5;
const SIGN = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 34"><path d="M5 24C15 4 22 6 20 22S35 10 40 16s6 10 14-2 8 12 18 4 12-6 22-4" fill="none" stroke="#123" stroke-width="1.4"/></svg>')}`;
const MONEY: LayoutField[] = ["estimate", "advance", "total", "balance"];
const r2 = (n: number) => Math.round(n * 100) / 100;
const snap = (n: number) => r2(Math.round(n / SNAP) * SNAP);
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), n));
const extrasOf = (kind: LayoutKind) => (Object.keys(LAYOUT_EXTRAS) as LayoutExtra[]).filter((k) => k !== "sign" || kind === "card");

const Drawn = memo(function Drawn({ e, values }: { e: LayoutEl; values: LayoutValues }) { return <PlacedEls els={placeEl(e, values)} />; });

/** A number that is taken as soon as it is a good one, and keeps what is typed until you leave it. */
function Num({ label, value, min, max, step = 0.5, onChange }: { label: string; value: number; min: number; max: number; step?: number; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Field label={label}><Input type="number" step="any" value={draft ?? String(value)} onBlur={() => setDraft(null)}
      onKeyDown={(e) => { const by = e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0; if (by) { e.preventDefault(); setDraft(null); onChange(r2(clamp(value + by, min, max))); } }}
      onChange={(e) => { setDraft(e.target.value); const n = Number(e.target.value); if (e.target.value !== "" && Number.isFinite(n) && n >= min && n <= max) onChange(r2(n)); }} /></Field>
  );
}

/**
 * The layout editor (modules/repair.md §Print layouts): the paper in the middle, drawn by the same engine that prints it, with
 * made-up details. Drag to move, drag the corner to resize, arrow keys to nudge; the selected thing and the paper on
 * the right. On touch a first tap selects and a drag then moves it, so the page still scrolls under the finger.
 */
export function LayoutEditor({ layout, shop }: { layout: { id: number; kind: LayoutKind; name: string; design: LayoutDesign; scan: string | null; version: number; versions: Array<{ id: number; version: number; savedAt: string; by: string }> }; shop: string }) {
  const { kind } = layout, card = kind === "card";
  const router = useRouter(), tz = useTimeZone();
  const [busy, start] = useTransition();
  const [name, setName] = useState(layout.name);
  const [st, setSt] = useState<State>({ d: layout.design, scan: layout.scan });
  const [saved, setSaved] = useState({ name: layout.name, d: layout.design, scan: layout.scan, version: layout.version });
  const [undo, setUndo] = useState<State[]>([]);
  const lastTag = useRef<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("edit");
  const [zoom, setZoom] = useState(1);
  const [err, setErr] = useState<string | null>(null);
  const [room, setRoom] = useState(600);
  const stage = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null);
  const { d, scan } = st;
  const cur = d.els.find((e) => e.id === sel) ?? null;
  const values = useMemo(() => sampleValues({ shop, sign: SIGN }), [shop]);
  const warnings = useMemo(() => layoutWarnings(d, values), [d, values]);
  const dirty = name !== saved.name || d !== saved.d || scan !== saved.scan;

  // the paper fits the room it has at 100%
  useEffect(() => {
    const el = stage.current; if (!el) return;
    const ro = new ResizeObserver(() => setRoom(el.clientWidth)); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stop);
    return () => window.removeEventListener("beforeunload", stop);
  }, [dirty]);
  const z = Math.min((room - 34) / (d.w * PX), card ? 1.15 : 2.6) * zoom; // times the real size

  /** `tag`: changes with the same tag in a row (typing in one box) are one step of Undo */
  const change = (next: Partial<State>, tag: string | null = null) => {
    if (!tag || tag !== lastTag.current) setUndo((u) => [...u.slice(-49), st]);
    lastTag.current = tag;
    setSt({ ...st, ...next });
  };
  const paper = (p: Partial<LayoutDesign>, tag?: string) => change({ d: { ...d, ...p } }, tag ?? null);
  const patch = (id: string, p: Partial<LayoutEl>, tag?: string) => change({ d: { ...d, els: d.els.map((e) => (e.id === id ? { ...e, ...p } : e)) } }, tag ? `${id}:${tag}` : null);
  const back = () => { const last = undo.at(-1); if (!last) return; lastTag.current = null; setUndo(undo.slice(0, -1)); setSt(last); };
  const remove = (id: string) => { change({ d: { ...d, els: d.els.filter((e) => e.id !== id) } }); setSel(null); };
  const add = (k: LayoutEl["k"], f: LayoutField | null) => {
    const w = d.w, s: Record<LayoutEl["k"], [number, number]> = { field: card ? [50, 6] : [Math.min(30, w - 4), 4], text: [30, 5], bar: [Math.min(46, w - 4), 9], qr: [14, 14], track: [18, 18], sign: [40, 14], line: [w - 4, 0.4], box: [Math.min(40, w - 4), 12] };
    let n = 1; while (d.els.some((e) => e.id === `e${n}`)) n++;
    // a new thing goes a little lower than the last one added there, so they never hide each other
    let y = 2; while (y + s[k][1] < d.h - 2 && d.els.some((e) => e.x === 2 && Math.abs(e.y - y) < 1)) y += 2;
    const e = layoutElSchema.parse({ id: `e${n}`, k, f, t: k === "text" ? "Your words" : "", x: 2, y, w: Math.max(s[k][0], 3), h: Math.min(s[k][1], d.h - 2), pt: card ? 10 : 8 });
    change({ d: { ...d, els: [...d.els, e] } }); setSel(e.id); setMode("edit");
  };

  // ---------- dragging ----------
  const drag = useRef<{ id: string; x: number; y: number; from: LayoutEl; resize: boolean; before: State; moved: boolean } | null>(null);
  const down = (ev: PointerEvent<HTMLElement>, e: LayoutEl, resize: boolean) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    if (ev.pointerType === "touch" && sel !== e.id) return; // the tap selects (onClick)
    setSel(e.id);
    ev.currentTarget.setPointerCapture(ev.pointerId);
    drag.current = { id: e.id, x: ev.clientX, y: ev.clientY, from: e, resize, before: st, moved: false };
  };
  const move = (ev: PointerEvent<HTMLElement>) => {
    const g = drag.current; if (!g) return;
    ev.stopPropagation();
    if (!g.moved && Math.hypot(ev.clientX - g.x, ev.clientY - g.y) < 3) return;
    if (!g.moved) { g.moved = true; lastTag.current = null; setUndo((u) => [...u.slice(-49), g.before]); }
    const dx = (ev.clientX - g.x) / (PX * z), dy = (ev.clientY - g.y) / (PX * z), o = g.from;
    const p = g.resize ? { w: clamp(snap(o.w + dx), o.k === "line" ? 0.2 : 1, d.w - o.x), h: clamp(o.k === "line" && Math.abs(dy) < 0.5 ? o.h : snap(o.h + dy), o.k === "line" ? 0.2 : 1, d.h - o.y) }
      : { x: clamp(snap(o.x + dx), 0, d.w - o.w), y: clamp(snap(o.y + dy), 0, d.h - o.h) };
    setSt((s) => ({ ...s, d: { ...s.d, els: s.d.els.map((e) => (e.id === g.id ? { ...e, ...p } : e)) } }));
  };
  const up = () => { drag.current = null; };
  const keys = (ev: KeyboardEvent<HTMLElement>, e: LayoutEl) => {
    const step = ev.shiftKey ? 5 : SNAP;
    const by = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[ev.key];
    if (by) { ev.preventDefault(); setSel(e.id); patch(e.id, { x: clamp(r2(e.x + by[0]), 0, d.w - e.w), y: clamp(r2(e.y + by[1]), 0, d.h - e.h) }, "keys"); }
    else if (ev.key === "Delete" || ev.key === "Backspace") { ev.preventDefault(); remove(e.id); }
    else if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); setSel(e.id); }
  };

  // ---------- saving ----------
  const save = async () => {
    setErr(null);
    const r = await saveRepairLayoutAction({ id: layout.id, name, version: saved.version, design: d, ...(scan !== saved.scan ? { scan } : {}) });
    if (!r.ok) { setErr(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message); return false; }
    setSaved({ name, d, scan, version: r.data.version });
    router.refresh();
    return true;
  };
  const submit = (e: FormEvent) => { e.preventDefault(); start(async () => { if (await save()) toast("Layout saved"); }); };
  const test = () => start(async () => { if (!dirty || (await save())) window.open(`/repair-layouts/${layout.id}/test`, "_blank", "noopener"); });
  const pick = async (f: File | undefined) => {
    if (!f) return;
    try { change({ scan: await scanToDataUrl(f) }); toast("Your form is behind the fields. Set the paper size to match it."); }
    catch { toast("That picture could not be opened. Use a JPG or PNG.", "error"); }
  };
  const restore = (id: number) => start(async () => {
    const r = await layoutVersionAction({ id: layout.id, versionId: id });
    if (r.ok) { change({ d: r.data }); setSel(null); toast("Old version is back. Save to keep it."); } else toast(r.error.message, "error");
  });

  const used = new Set(d.els.flatMap((e) => (e.k === "field" ? [e.f] : [])));
  const words = cur && (cur.k === "field" || cur.k === "text");
  const sizes = PAPER_SIZES[kind], sizeAt = sizes.findIndex((s) => s.w === d.w && s.h === d.h);
  const modes: Array<[Mode, string]> = card && scan ? [["edit", "Edit"], ["form", "On the form"], ["print", "Only what prints"]] : [["edit", "Edit"], ["print", "What prints"]];
  const view: Mode = mode === "form" && !scan ? "edit" : mode;
  const two = (children: ReactNode) => <div className="grid grid-cols-2 gap-2">{children}</div>;
  const pal = "block w-full rounded-md px-2 py-1 text-left text-[13px] hover:bg-sel";

  return (
    <form noValidate onSubmit={submit} data-hotkey-form className="contents">
      <EditorLayout backHref="/settings/repair/layouts" title={name || "Layout"} subtitle={`${card ? "Job card" : "Item sticker"} layout · ${d.w} × ${d.h} mm`} hints={[["Ctrl+S", "Save"], ["Esc", "Back"]]}
        side={<>
          {cur ? (
            <SideSection title={elName(cur)}>
              {cur.k === "text" && <Field label="Words"><Textarea rows={2} maxLength={600} value={cur.t} onChange={(e) => patch(cur.id, { t: e.target.value }, "t")} /></Field>}
              {two(<>
                <Num key={`${cur.id}x`} label="From left (mm)" value={cur.x} min={0} max={600} onChange={(x) => patch(cur.id, { x }, "x")} /><Num key={`${cur.id}y`} label="From top (mm)" value={cur.y} min={0} max={600} onChange={(y) => patch(cur.id, { y }, "y")} />
                <Num key={`${cur.id}w`} label="Width (mm)" value={cur.w} min={0.2} max={600} onChange={(w) => patch(cur.id, { w }, "w")} /><Num key={`${cur.id}h`} label="Height (mm)" value={cur.h} min={0.2} max={600} onChange={(h) => patch(cur.id, { h }, "h")} />
              </>)}
              {words && <>
                {two(<><Num key={`${cur.id}pt`} label="Letter size (pt)" value={cur.pt} min={4} max={96} step={1} onChange={(pt) => patch(cur.id, { pt }, "pt")} />
                  <Field label="Side"><Select value={cur.al} onChange={(e) => patch(cur.id, { al: e.target.value as LayoutEl["al"] })}><option value="left">Left</option><option value="center">Middle</option><option value="right">Right</option></Select></Field></>)}
                {cur.k === "field" && <Field label="Words before it" hint={MONEY.includes(cur.f!) ? "Amounts print without the currency sign. Add it here if your paper has none." : undefined}><Input maxLength={60} value={cur.pre} placeholder="Example: Job no: " onChange={(e) => patch(cur.id, { pre: e.target.value }, "pre")} /></Field>}
                <Field label="When it is too long"><Select value={cur.fit} onChange={(e) => patch(cur.id, { fit: e.target.value as LayoutEl["fit"] })}><option value="shrink">Make the letters smaller</option><option value="wrap">Go to the next line, then smaller</option><option value="cut">Cut it off</option></Select></Field>
                <Checkbox label="Bold" checked={cur.b} onChange={(e) => patch(cur.id, { b: e.target.checked })} />
              </>}
              <Button type="button" variant="secondary" onClick={() => remove(cur.id)}>Remove from the paper</Button>
            </SideSection>
          ) : <SideSection title="Selected field"><p className="text-[13px] text-ink-soft">Click something on the paper to change it, or add a field from the list.</p></SideSection>}
          <SideSection title="Paper">
            <Field label="Size"><Select value={sizeAt} onChange={(e) => { const s = sizes[Number(e.target.value)]; if (s) paper({ w: s.w, h: s.h }); }}>
              {sizes.map((s, i) => <option key={i} value={i}>{s.name ? `${s.name} · ` : ""}{s.w} × {s.h} mm</option>)}{sizeAt < 0 && <option value={-1}>My own size</option>}</Select></Field>
            {two(<><Num label="Width (mm)" value={d.w} min={15} max={card ? 420 : 210} onChange={(w) => paper({ w }, "w")} /><Num label="Height (mm)" value={d.h} min={8} max={card ? 600 : 297} onChange={(h) => paper({ h }, "h")} /></>)}
            {!card && <>
              {two(<><Num label="Stickers across" value={d.across} min={1} max={6} step={1} onChange={(n) => paper({ across: Math.round(n) }, "across")} /><Num label="Gap between them (mm)" value={d.gap} min={0} max={30} onChange={(gap) => paper({ gap }, "gap")} />
                <Num label="Gap to the next row (mm)" value={d.rollGap} min={0} max={20} onChange={(rollGap) => paper({ rollGap }, "rollGap")} /><Num label="Edge of the roll (mm)" value={d.side} min={0} max={30} onChange={(side) => paper({ side }, "side")} /></>)}
              <Field label="How the printer finds the next sticker"><Select value={d.mark} onChange={(e) => paper({ mark: e.target.value as LayoutDesign["mark"] })}><option value="gap">Gap between stickers</option><option value="blackmark">Black mark on the back</option><option value="continuous">One long roll, no gaps</option></Select></Field>
            </>}
          </SideSection>
          {card && <>
            <SideSection title="Printed form">
              <p className="text-[12.5px] text-ink-soft">Add a scan or a straight photo of your printed form, cut to the edges of the paper, and place the fields on its blanks. It is only a guide and never prints.</p>
              <input ref={file} type="file" accept="image/*" className="hidden" aria-label="Picture of your printed form" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
              <div className="flex gap-2"><Button type="button" variant="secondary" className="flex-1" onClick={() => file.current?.click()}>{scan ? "Change the picture" : "Choose a picture"}</Button>{scan && <Button type="button" variant="secondary" onClick={() => change({ scan: null })}>Remove</Button>}</div>
            </SideSection>
            <SideSection title="Move the whole print">
              <p className="text-[12.5px] text-ink-soft">When the test print is a little off on your paper. Less than 0 moves it left or up.</p>
              {two(<><Num label="Right (mm)" value={d.nx} min={-50} max={50} onChange={(nx) => paper({ nx }, "nx")} /><Num label="Down (mm)" value={d.ny} min={-50} max={50} onChange={(ny) => paper({ ny }, "ny")} /></>)}
            </SideSection>
          </>}
          <SideSection title="Name"><Input aria-label="Name" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></SideSection>
          {layout.versions.length > 1 && (
            <SideMore title="Old versions" summary={`${layout.versions.length} kept`}>
              <ul className="flex flex-col divide-y divide-line-soft">{layout.versions.map((v) => (
                <li key={v.id} className="flex items-center gap-2 py-1.5 text-[13px]"><span className="min-w-0 flex-1 truncate">{fmtDateTime(v.savedAt, tz)}{v.by ? ` · ${v.by}` : ""}</span>
                  {v.version === saved.version ? <span className="text-ink-soft">Now</span> : <Button type="button" variant="ghost" className="!h-8" disabled={busy} onClick={() => restore(v.id)}>Put back</Button>}</li>
              ))}</ul>
            </SideMore>
          )}
        </>}
        footer={<div className="flex flex-col gap-2">
          {err && <Alert>{err}</Alert>}
          <div className="grid grid-cols-5 gap-2"><LinkButton href="/settings/repair/layouts" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Back</LinkButton><Button type="submit" disabled={busy || !dirty} hotkey="Ctrl+S" className="col-span-3">{busy ? "Saving…" : dirty ? "Save" : "Saved"}</Button></div>
          <Button type="button" variant="secondary" disabled={busy} onClick={test}>{dirty ? "Save and test print" : "Test print"}</Button>
        </div>}>
        <div className="grid items-start gap-3 md:grid-cols-[176px_minmax(0,1fr)]">
          <nav aria-label="Add to the paper" className="gbox max-h-[calc(100vh-150px)] overflow-auto !p-2 max-md:hidden">
            {LAYOUT_GROUPS.map((g) => <div key={g.title} className="mb-1.5"><h3 className="px-2 py-1 text-[12px] font-semibold text-ink-soft">{g.title}</h3>
              {g.fields.map((f) => <button key={f} type="button" className={pal} onClick={() => add("field", f)}>{LAYOUT_FIELDS[f][0]}{used.has(f) && <span className="text-accent" title="On the paper"> ✓</span>}</button>)}</div>)}
            <h3 className="px-2 py-1 text-[12px] font-semibold text-ink-soft">Other</h3>
            {extrasOf(kind).map((k) => <button key={k} type="button" className={pal} onClick={() => add(k, null)}>{LAYOUT_EXTRAS[k]}</button>)}
          </nav>
          <div className="flex min-w-0 flex-col gap-2">
            <div className="md:hidden"><Select aria-label="Add to the paper" value="" onChange={(e) => { const [k, f] = e.target.value.split(":"); if (k) add(k as LayoutEl["k"], (f || null) as LayoutField | null); }}>
              <option value="">Add to the paper…</option>
              {LAYOUT_GROUPS.map((g) => <optgroup key={g.title} label={g.title}>{g.fields.map((f) => <option key={f} value={`field:${f}`}>{LAYOUT_FIELDS[f][0]}{used.has(f) ? " ✓" : ""}</option>)}</optgroup>)}
              <optgroup label="Other">{extrasOf(kind).map((k) => <option key={k} value={`${k}:`}>{LAYOUT_EXTRAS[k]}</option>)}</optgroup></Select></div>
            <div className="flex flex-wrap items-center gap-1.5">
              {modes.map(([m, l]) => <Choice key={m} on={view === m} onClick={() => setMode(m)}>{l}</Choice>)}
              <span className="flex-1" />
              <Button type="button" variant="secondary" disabled={!undo.length} onClick={back}>Undo</Button>
              <Button type="button" variant="secondary" aria-label="Smaller view" onClick={() => setZoom(Math.max(0.5, zoom - 0.25))}>−</Button>
              <button type="button" title="Back to 100%" className="w-11 text-center text-[13px] tabular-nums" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
              <Button type="button" variant="secondary" aria-label="Bigger view" onClick={() => setZoom(Math.min(3, zoom + 0.25))}>+</Button>
            </div>
            <div ref={stage} data-stage="" className="overflow-auto rounded-lg border border-line bg-zebra p-4" onPointerDown={() => setSel(null)}>
              <div className="relative mx-auto" style={{ width: d.w * PX * z, height: d.h * PX * z }}>
                <div className="absolute left-0 top-0 origin-top-left overflow-hidden bg-white text-black shadow-[0_0_0_1px_#b9c6d8,0_4px_14px_rgba(16,24,40,.12)]" style={{ width: `${d.w}mm`, height: `${d.h}mm`, transform: `scale(${z})`, fontFamily: LAYOUT_FONT,
                  ...(view === "edit" && !scan ? { backgroundImage: "linear-gradient(#e6edf7 1px, transparent 1px), linear-gradient(90deg, #e6edf7 1px, transparent 1px)", backgroundSize: "5mm 5mm" } : {}) }}>
                  {card && scan && view !== "print" && <img src={scan} alt="Your printed form" draggable={false} className="absolute inset-0 h-full w-full select-none" style={{ opacity: view === "edit" ? 0.7 : 1 }} />}
                  {view === "edit" ? d.els.map((e) => <Drawn key={e.id} e={e} values={values} />) : <LayoutPrint design={d} values={values} />}
                </div>
                {view === "edit" && d.els.map((e) => { const on = e.id === sel; return (
                  <div key={e.id} role="button" tabIndex={0} aria-label={elName(e)} aria-pressed={on} title={elName(e)} data-el={e.id}
                    onPointerDown={(ev) => down(ev, e, false)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onClick={() => setSel(e.id)} onKeyDown={(ev) => keys(ev, e)}
                    className={`absolute cursor-move select-none rounded-[1px] outline-1 focus-visible:outline-2 ${on ? "touch-none bg-accent/10 outline-2 outline-accent" : "outline-dashed outline-[#8fb0e6] hover:bg-accent/5 hover:outline-accent"}`}
                    style={{ left: e.x * PX * z, top: e.y * PX * z, width: Math.max(e.w * PX * z, 4), height: Math.max(e.h * PX * z, 4), zIndex: on ? 3 : e.k === "box" || e.k === "line" ? 1 : 2 }}>
                    {on && <span onPointerDown={(ev) => down(ev, e, true)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} data-resize="" title="Drag to resize"
                      className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize touch-none rounded-[2px] border border-white bg-accent after:absolute after:-inset-2.5 after:content-['']" />}
                  </div>
                ); })}
              </div>
            </div>
            {/* under the paper: above it, a warning coming up mid-drag would push the paper away from the mouse */}
            {warnings.length > 0 && <ul className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-[13px] text-amber-900">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
            <p className="text-[12.5px] text-ink-soft">Drag to move, drag the blue corner to resize. Arrow keys move the selected field by half a mm, with Shift by 5 mm. The details shown are made up.</p>
          </div>
        </div>
      </EditorLayout>
    </form>
  );
}
