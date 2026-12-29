"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Field, Input, LinkButton, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { createRepairLayoutAction, deleteRepairLayoutAction, saveLayoutChoiceAction } from "@/app/(app)/settings/repair/layouts/actions";
import { LAYOUT_STARTERS, sampleValues, type LayoutDesign, type LayoutKind } from "@/lib/repair-layout";
import type { LayoutChoice, RepairLayoutRow } from "@/lib/services/repair-layouts";
import { LayoutPrint } from "./LayoutPages";

const KIND: Record<LayoutKind, { title: string; one: string; hint: string }> = {
  card: { title: "Job card", one: "job card", hint: "Printed for the customer or the workshop, one page per item." },
  sticker: { title: "Item sticker", one: "sticker", hint: "Stuck on the item or its bag. Goes straight to a label printer, or prints from the browser." },
};
type New = { kind: LayoutKind; name: string; from: string };

/** The paper drawn small, with made-up details. */
function Thumb({ design: d, shop }: { design: LayoutDesign; shop: string }) {
  const z = Math.min(84 / d.w, 64 / d.h) / (96 / 25.4);
  return (
    <div className="flex h-[70px] w-[90px] shrink-0 items-center justify-center" aria-hidden>
      <div className="overflow-hidden border border-line bg-white text-black" style={{ width: `calc(${d.w}mm * ${z})`, height: `calc(${d.h}mm * ${z})` }}>
        <div className="relative origin-top-left" style={{ width: `${d.w}mm`, height: `${d.h}mm`, transform: `scale(${z})` }}><LayoutPrint design={{ ...d, nx: 0, ny: 0 }} values={sampleValues({ shop })} /></div>
      </div>
    </div>
  );
}

/** Settings › Repair › Print layouts: which layout each branch prints, and the shop's own layouts. */
export function RepairLayoutList({ layouts, choices, locations, shop }: { layouts: RepairLayoutRow[]; choices: LayoutChoice[]; locations: Array<{ id: number; name: string }>; shop: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const { ask, confirmDialog } = useConfirm();
  const [add, setAdd] = useState<New | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const openNew = (kind: LayoutKind, copy?: RepairLayoutRow) => { setErr(null); setAdd({ kind, name: copy ? `${copy.name} (copy)`.slice(0, 60) : "", from: copy ? `id:${copy.id}` : Object.keys(LAYOUT_STARTERS).find((k) => LAYOUT_STARTERS[k]!.kind === kind)! }); };
  const create = () => start(async () => {
    if (!add) return;
    const r = await createRepairLayoutAction({ kind: add.kind, name: add.name, ...(add.from.startsWith("id:") ? { fromId: Number(add.from.slice(3)) } : { starter: add.from }) });
    if (r.ok) router.push(`/settings/repair/layouts/${r.data.id}`); else setErr(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message);
  });
  const choose = (kind: LayoutKind, locationId: number | null, v: string) => start(async () => {
    const r = await saveLayoutChoiceAction({ kind, locationId, choice: v === "" || v === "standard" ? v : Number(v) });
    if (r.ok) { toast("Saved"); router.refresh(); } else toast(r.error.message, "error");
  });
  const remove = async (l: RepairLayoutRow) => {
    if (!(await ask({ title: `Delete "${l.name}"?`, message: "Branches that print it go back to the standard one.", confirmLabel: "Delete" }))) return;
    start(async () => { const r = await deleteRepairLayoutAction({ id: l.id }); if (r.ok) { toast("Layout deleted"); router.refresh(); } else toast(r.error.message, "error"); });
  };
  /** the branches that print a layout, in words */
  const usedBy = (kind: LayoutKind, id: number) => {
    const of = (loc: number | null) => choices.find((c) => c.kind === kind && c.locationId === loc);
    const all = of(null)?.layoutId === id;
    const names = locations.filter((x) => (of(x.id) ?? of(null))?.layoutId === id).map((x) => x.name);
    return !names.length ? (all && !locations.length ? "Every branch" : null) : names.length === locations.length ? (locations.length > 1 ? "Every branch" : "In use") : names.join(", ");
  };

  return (
    <div className="flex flex-col gap-3">
      {confirmDialog}
      {(["card", "sticker"] as const).map((kind) => {
        const list = layouts.filter((l) => l.kind === kind), K = KIND[kind];
        const value = (loc: number | null) => { const c = choices.find((x) => x.kind === kind && x.locationId === loc); return !c ? (loc ? "" : "standard") : c.layoutId ? String(c.layoutId) : "standard"; };
        const options = <><option value="standard">Standard {K.one}</option>{list.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</>;
        return (
          <Card key={kind}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1"><h2 className="font-bold">{K.title}</h2><p className="text-[12.5px] text-ink-soft">{K.hint}</p></div>
              <Button type="button" variant={kind === "card" ? "primary" : "secondary"} onClick={() => openNew(kind)} {...(kind === "card" ? { hotkey: "F2", "data-hotkey": "new" } : {})}>New {K.one} layout</Button>
            </div>
            {!list.length ? <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-[13px] text-ink-soft">The standard {K.one} prints now. Make a layout to arrange it your way.</p> : <>
              <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <Field label={locations.length > 1 ? "Every branch prints" : "Print with"}><Select value={value(null)} disabled={busy} onChange={(e) => choose(kind, null, e.target.value)}>{options}</Select></Field>
                {locations.length > 1 && locations.map((x) => <Field key={x.id} label={x.name}><Select value={value(x.id)} disabled={busy} onChange={(e) => choose(kind, x.id, e.target.value)}><option value="">Same as every branch</option>{options}</Select></Field>)}
              </div>
              <ul className="divide-y divide-line-soft border-t border-line-soft">
                {list.map((l) => { const used = usedBy(kind, l.id); return (
                  <li key={l.id} className="flex flex-wrap items-center gap-3 py-2">
                    <Thumb design={l.design} shop={shop} />
                    <div className="min-w-0 flex-1 basis-40"><div className="truncate text-[14px] font-semibold">{l.name}</div>
                      <div className="text-[12.5px] text-ink-soft">{l.design.w} × {l.design.h} mm{l.hasScan ? " · on your printed form" : ""}</div>
                      <Badge tone={used ? "blue" : "neutral"}>{used ?? "Not in use"}</Badge></div>
                    <div className="flex flex-wrap gap-1.5">
                      {!used && <Button type="button" variant="secondary" disabled={busy} onClick={() => choose(kind, null, String(l.id))}>Use it</Button>}
                      <LinkButton href={`/settings/repair/layouts/${l.id}`}>Change</LinkButton>
                      <Button type="button" variant="secondary" onClick={() => openNew(kind, l)}>Copy</Button>
                      <Button type="button" variant="ghost" className="!text-stop" disabled={busy} onClick={() => remove(l)}>Delete</Button>
                    </div>
                  </li>
                ); })}
              </ul>
            </>}
          </Card>
        );
      })}
      {add && (
        <Modal title={`New ${KIND[add.kind].one} layout`} onClose={() => setAdd(null)}>
          <form onSubmit={(e) => { e.preventDefault(); create(); }} className="flex flex-col gap-3">
            {err && <Alert>{err}</Alert>}
            <Field label="Name" required><Input autoFocus required maxLength={60} value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} placeholder={add.kind === "card" ? "Example: Printed form, main shop" : "Example: Bag sticker"} /></Field>
            <fieldset className="flex flex-col gap-1.5"><legend className="mb-1 text-[13px] font-semibold">Start from</legend>
              {[...Object.entries(LAYOUT_STARTERS).filter(([, x]) => x.kind === add.kind).map(([k, x]) => ({ k, name: x.name, hint: x.hint })), ...layouts.filter((l) => l.kind === add.kind).map((l) => ({ k: `id:${l.id}`, name: l.name, hint: "A copy of your layout" }))].map((o) => (
                <label key={o.k} className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 ${add.from === o.k ? "border-accent bg-sel" : "border-line hover:border-accent"}`}>
                  <input type="radio" name="from" className="mt-1 accent-accent" checked={add.from === o.k} onChange={() => setAdd({ ...add, from: o.k })} />
                  <span><b className="block text-[14px] font-semibold">{o.name}</b><span className="text-[12.5px] text-ink-soft">{o.hint}</span></span>
                </label>
              ))}
            </fieldset>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setAdd(null)}>Cancel</Button><Button type="submit" disabled={busy || !add.name.trim()}>{busy ? "Making…" : "Make layout"}</Button></div>
          </form>
        </Modal>
      )}
    </div>
  );
}
