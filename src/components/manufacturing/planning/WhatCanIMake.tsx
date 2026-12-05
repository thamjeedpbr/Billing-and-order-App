"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { whatCanIMakeAction } from "@/lib/services/planning";
import { Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { qty } from "@/lib/format";

type Mat = { variationId: number; name: string; unit: string };
type Row = Awaited<ReturnType<typeof whatCanIMakeAction>>["rows"][number];
export type MakeChoice = { recipeId: number; variationId: number; quantity: string };

/**
 * What can I make? (modules/production-planning.md §Where targets come from): start from a raw material and a qty;
 * each recipe that uses it says how much it makes and which other material runs out first.
 * In the plan editor `onPick` adds the chosen output as a target; elsewhere it opens a new plan with it.
 */
export function WhatCanIMake({ materials, locationId, onPick, onClose }: { materials: Mat[]; locationId: number; onPick: (c: MakeChoice) => void; onClose: () => void }) {
  const [mat, setMat] = useState<string>(materials[0] ? String(materials[0].variationId) : "");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [inStock, setInStock] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const [pending, start] = useTransition();
  const m = materials.find((x) => String(x.variationId) === mat);
  const check = () => start(async () => { const r = await whatCanIMakeAction(Number(mat), Number(q), locationId); setRows(r.rows); setInStock(r.inStock); setPick(0); });
  const chosen = rows?.[pick];
  const primary = chosen?.outputs.find((o) => o.isPrimary) ?? chosen?.outputs[0];
  return (
    <Modal title="What can I make?" onClose={onClose} width="w-[640px]">
      <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (mat && Number(q) > 0) check(); }}>
        <div className="flex-1"><Field label="I have"><Select value={mat} onChange={(e) => { setMat(e.target.value); setRows(null); }}>{materials.map((x) => <option key={x.variationId} value={x.variationId}>{x.name}</option>)}</Select></Field></div>
        <div className="w-28"><Field label={`Qty${m?.unit ? ` (${m.unit})` : ""}`}><Input value={q} onChange={(e) => setQ(e.target.value)} inputMode="decimal" className="text-right" autoFocus /></Field></div>
        <Button type="submit" variant="secondary" disabled={pending || !mat || !(Number(q) > 0)}>Check</Button>
      </form>
      {inStock != null && <p className="mt-1 text-[12px] text-ink-soft">{qty(Number(inStock))} {m?.unit} in stock at this location.</p>}
      {rows && !rows.length && <p className="mt-3 text-[13px] text-ink-soft">No active recipe uses {m?.name}.</p>}
      <div className="mt-2 flex flex-col gap-2">
        {rows?.map((r, i) => { const o = r.outputs.find((x) => x.isPrimary) ?? r.outputs[0]!; const others = r.outputs.filter((x) => x !== o); return (
          <button key={r.recipeId} type="button" onClick={() => setPick(i)} className={`flex items-center gap-3 rounded-md border px-3 py-2 text-left ${i === pick ? "border-accent bg-brand-soft/60" : "border-line bg-white hover:bg-zebra"}`}>
            <div className="min-w-0 flex-1"><div className="font-semibold">{r.recipeName}</div>
              <div className={`text-[12px] ${r.limitedBy ? "text-red-700" : "text-ink-soft"}`}>{r.limitedBy ? `${r.limitedBy} runs out first — enough for ${qty(Number(r.limitedQty))} ${m?.unit ?? ""} of ${m?.name}` : "Everything else is in stock"} · {qty(Number(r.multiplier))} batch{Number(r.multiplier) === 1 ? "" : "es"}</div></div>
            <div className="text-right"><div className="text-[17px] font-bold text-brand tabular-nums">{qty(Number(o.quantity))} {o.unit} {o.name}</div>{others.length > 0 && <div className="text-[12px] text-ink-soft">+ {others.map((x) => `${qty(Number(x.quantity))} ${x.unit} ${x.name}`).join(", ")}</div>}</div>
          </button>); })}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
        {chosen && primary && Number(primary.quantity) > 0 && <Button type="button" variant="primary" onClick={() => onPick({ recipeId: chosen.recipeId, variationId: primary.variationId, quantity: primary.quantity })}>Plan {qty(Number(primary.quantity))} {primary.unit} {primary.name}</Button>}
      </div>
    </Modal>
  );
}

/** The list page's button: picking a result opens a new plan with it. */
export function WhatCanIMakeButton({ materials, defaultLocationId }: { materials: Mat[]; defaultLocationId: number | null }) {
  const [open, setOpen] = useState(false); const router = useRouter();
  if (!materials.length || !defaultLocationId) return null;
  return (<>
    <Button type="button" variant="secondary" onClick={() => setOpen(true)}>What can I make?</Button>
    {open && <WhatCanIMake materials={materials} locationId={defaultLocationId} onClose={() => setOpen(false)}
      onPick={(c) => router.push(`/manufacturing/plans/new?variation=${c.variationId}&recipe=${c.recipeId}&qty=${encodeURIComponent(c.quantity)}`)} />}
  </>);
}
