"use client";
import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { calcPlanAction, savePlan, type getPlan, type planningOptions } from "@/lib/services/planning";
import type { CalcResult } from "@/lib/services/planning-calc";
import { Alert, Button, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { qty } from "@/lib/format";
import { WhatCanIMake } from "./WhatCanIMake";
import { DemandPicker, type DemandPick } from "./DemandPicker";
import { MaterialsTable, StepsList } from "./PlanParts";

type Opts = Awaited<ReturnType<typeof planningOptions>>;
type Plan = NonNullable<Awaited<ReturnType<typeof getPlan>>>;
type Source = "manual" | "sales_order" | "low_stock" | "forecast" | "what_can_i_make";
type Target = { key: string; variationId: number; recipeId: number | null; quantity: string; dueDate: string; source: Source; links: Array<{ documentLineId: number; quantity: string; docNo: string | null; contact: string | null }> };

const k = () => Math.random().toString(36).slice(2);
const SOURCE: Record<Source, string> = { manual: "By hand", sales_order: "Sales order", low_stock: "Low stock", forecast: "From sales", what_can_i_make: "What can I make" };

/**
 * New / edit production plan (modules/production-planning.md §Screens, mock-up docs/mockups/production-planning.html C).
 * What to make on top; Materials needed and Steps under it, worked out on the server as you type (nothing is held or
 * bought until Approve).
 */
export function PlanEditor({ opts, initial, preset }: { opts: Opts; initial?: Plan | null; preset?: { variationId: number; recipeId: number; quantity: string } | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const [locationId, setLoc] = useState<number | null>(initial?.location_id ?? opts.defaultLocationId);
  const [planDate, setPlanDate] = useState(initial?.plan_date ?? opts.today);
  const [dueDate, setDue] = useState(initial?.due_date ?? "");
  const [whole, setWhole] = useState(initial?.whole_batches ?? opts.settings.wholeBatches);
  const [semi, setSemi] = useState(initial?.make_semi_finished ?? opts.settings.makeSemiFinished);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [targets, setTargets] = useState<Target[]>(() => initial
    ? initial.targets.map((t) => ({ key: k(), variationId: t.variationId, recipeId: t.recipeId, quantity: String(Number(t.quantity)), dueDate: t.dueDate ?? "", source: t.source as Source, links: t.links.map((l) => ({ documentLineId: l.documentLineId, quantity: l.quantity, docNo: l.docNo, contact: l.contact })) }))
    : preset ? [{ key: k(), variationId: preset.variationId, recipeId: preset.recipeId, quantity: String(Number(preset.quantity)), dueDate: "", source: "what_can_i_make", links: [] }] : []);
  const [result, setResult] = useState<CalcResult | null>(null);
  const [calcErr, setCalcErr] = useState<string | null>(null);
  const [calcing, setCalcing] = useState(false);
  const [modal, setModal] = useState<null | "make" | "sales_order" | "low_stock" | "forecast">(null);
  const [adding, setAdding] = useState("");

  const byVar = useMemo(() => new Map(opts.makeable.map((m) => [m.variationId, m])), [opts.makeable]);
  const setT = (key: string, p: Partial<Target>) => setTargets((l) => l.map((t) => (t.key === key ? { ...t, ...p } : t)));

  // live numbers, a moment after the last change
  const sig = JSON.stringify({ locationId, dueDate, whole, semi, t: targets.map((t) => [t.key, t.variationId, t.recipeId, t.quantity]) });
  const seq = useRef(0);
  useEffect(() => {
    const valid = targets.filter((t) => t.recipeId && Number(t.quantity) > 0);
    const n = ++seq.current;
    const h = setTimeout(() => {
      if (!locationId || !valid.length) { setResult(null); setCalcErr(null); setCalcing(false); return; }
      setCalcing(true);
      calcPlanAction({ planId: initial?.id ?? null, locationId, dueDate: dueDate || null, wholeBatches: whole, makeSemiFinished: semi,
        targets: valid.map((t) => ({ key: t.key, variationId: t.variationId, recipeId: t.recipeId, quantity: Number(t.quantity), dueDate: t.dueDate || null })) })
        .then((r) => { if (n !== seq.current) return; setCalcing(false); if (r.ok) { setResult(r.result); setCalcErr(null); } else { setResult(null); setCalcErr(r.message); } });
    }, 350);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);

  /** add or merge (same product + recipe, no own date) */
  const addTarget = (p: { variationId: number; recipeId: number | null; quantity: string; source: Source; links?: Target["links"] }) => setTargets((l) => {
    const hit = l.find((t) => t.variationId === p.variationId && t.recipeId === p.recipeId && !t.dueDate);
    if (hit) return l.map((t) => t === hit ? { ...t, quantity: String(+(Number(t.quantity || 0) + Number(p.quantity)).toFixed(4)), links: [...t.links, ...(p.links ?? []).filter((x) => !t.links.some((y) => y.documentLineId === x.documentLineId))] } : t);
    return [...l, { key: k(), variationId: p.variationId, recipeId: p.recipeId ?? byVar.get(p.variationId)?.recipes[0]?.id ?? null, quantity: p.quantity, dueDate: "", source: p.source, links: p.links ?? [] }];
  });
  const addDemand = (src: Source, picks: DemandPick[]) => {
    for (const d of picks) {
      if (!byVar.has(d.variationId)) { toast(`${d.name} has no recipe that makes it into stock`, "error"); continue; }
      addTarget({ variationId: d.variationId, recipeId: d.recipeId, quantity: d.quantity, source: src, links: d.lineId ? [{ documentLineId: d.lineId, quantity: d.quantity, docNo: d.docNo ?? null, contact: d.contact ?? null }] : [] });
    }
    setModal(null);
  };

  const submit = (approve: boolean) => start(async () => {
    setErr(null);
    const r = await savePlan({ id: initial?.id ?? null, locationId, planDate, dueDate: dueDate || null, wholeBatches: whole, makeSemiFinished: semi, notes: notes || null, approve,
      targets: targets.map((t) => ({ variationId: t.variationId, recipeId: t.recipeId, quantity: t.quantity, dueDate: t.dueDate || null, source: t.source, links: t.links.map((l) => ({ documentLineId: l.documentLineId, quantity: l.quantity })) })) });
    if (r.ok) { toast(approve ? `Plan ${r.data.planNo} approved — its materials are held` : `Plan ${r.data.planNo} saved`); router.push(`/manufacturing/plans/${r.data.id}`); router.refresh(); }
    else { setErr(r.error); toast(r.error.message, "error"); }
  });

  const shortCount = result?.materials.filter((m) => Number(m.short) > 0).length ?? 0;
  const ready = !!locationId && targets.length > 0 && targets.every((t) => t.recipeId && Number(t.quantity) > 0) && !calcErr;
  const sym = opts.sym;
  const stepOf = (t: Target) => result?.steps.find((s) => s.key === `t:${t.key}`);

  return (
    <form data-hotkey-form className="contents" onSubmit={(e) => { e.preventDefault(); submit(false); }}>
      <EditorLayout backHref={initial ? `/manufacturing/plans/${initial.id}` : "/manufacturing/plans"} title={initial ? `Edit plan ${initial.plan_no}` : "New plan"} subtitle="Numbers work out as you type. Nothing is held or bought until you approve." hints={[["Ctrl+S", "Save draft"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Plan">
            <Field label="Location" required error={err?.fieldErrors?.locationId}><Select value={locationId ?? ""} onChange={(e) => setLoc(Number(e.target.value) || null)} required>{opts.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Plan date" required><Input type="date" value={planDate} onChange={(e) => setPlanDate(e.target.value)} required /></Field>
              <Field label="Due by" error={err?.fieldErrors?.dueDate}><Input type="date" value={dueDate} onChange={(e) => setDue(e.target.value)} /></Field>
            </div>
            <Toggle on={semi} set={setSemi} label="Make semi-finished items" hint="A short ingredient that has its own recipe gets a step to make it first" />
            <Toggle on={whole} set={setWhole} label="Whole batches only" hint={whole ? "1.6 batches becomes 2" : "Off: 1.6 batches stays 1.6"} />
          </SideSection>
          <SideSection title="Notes"><Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></SideSection>
          {opts.canSeeCost && <SideSection title="Estimated cost">
            {result?.estTotal ? <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-[12.5px]">
              <dt className="font-semibold">Plan total</dt><dd className="text-right font-semibold tabular-nums">{fmt(result.estTotal, sym)}</dd>
              {result.steps.filter((s) => s.kind === "target" && s.estUnitCost).map((s) => <Fragment key={s.key}><dt className="text-ink-soft">{s.name} per {s.unit || "unit"}</dt><dd className="text-right tabular-nums text-ink-soft">{fmt(s.estUnitCost ?? 0, sym)}</dd></Fragment>)}
            </dl> : <p className="text-[12px] text-ink-soft">Add what to make.</p>}
            <p className="mt-1 text-[11.5px] text-ink-soft">Today&apos;s stock cost of the raw materials + the recipes&apos; production cost. The real cost comes from each batch when it is made.</p>
          </SideSection>}
        </>}
        footer={<div className="grid grid-cols-6 gap-2">
          <LinkButton href={initial ? `/manufacturing/plans/${initial.id}` : "/manufacturing/plans"} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton>
          <Button type="submit" variant="secondary" disabled={pending || !ready} className={opts.canApprove ? "col-span-2" : "col-span-4"}>Save draft</Button>
          {opts.canApprove && <Button type="button" variant="money" disabled={pending || !ready || calcing} onClick={() => submit(true)} className="col-span-2">Approve</Button>}
        </div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}

        <h2 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-ink-soft">What to make</h2>
        <div className="mb-4 overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th>Product</th><th>Recipe</th><th className="w-28 num">Qty</th><th className="w-36">Due</th><th>From</th><th className="num">Batches</th><th className="w-8" /></tr></thead>
            <tbody>
              {targets.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-ink-soft">{opts.makeable.length ? "Pick a product below, or bring in sales orders, low stock or what is selling." : "No recipe makes anything into stock yet — add a recipe first."}</td></tr>}
              {targets.map((t) => { const m = byVar.get(t.variationId); const st = stepOf(t); return (
                <tr key={t.key}>
                  <td><div className="font-medium">{m?.name ?? "Product without a recipe"}</div><div className="text-[11px] text-ink-soft">{m?.unit}</div></td>
                  <td><Select value={t.recipeId ?? ""} onChange={(e) => setT(t.key, { recipeId: Number(e.target.value) || null })} className="!h-[28px] min-w-52">{!t.recipeId && <option value="">— pick a recipe —</option>}{(m?.recipes ?? []).map((r, i) => <option key={r.id} value={r.id}>{r.name}{i === 0 ? " (default)" : ""}</option>)}</Select></td>
                  <td><Input value={t.quantity} onChange={(e) => setT(t.key, { quantity: e.target.value })} inputMode="decimal" className="h-[28px] !px-1.5 text-right font-semibold tabular-nums" onFocus={(e) => e.target.select()} /></td>
                  <td><Input type="date" value={t.dueDate} onChange={(e) => setT(t.key, { dueDate: e.target.value })} className="!h-[28px]" /></td>
                  <td><span className="rounded border border-line-soft bg-zebra px-1.5 py-0.5 text-[11.5px] text-ink-soft">{SOURCE[t.source]}</span>{t.links.length > 0 && <div className="mt-0.5 max-w-56 truncate text-[11px] text-ink-soft" title={t.links.map((l) => `${l.docNo ?? ""} ${l.contact ?? ""}`).join(", ")}>{t.links.map((l) => l.docNo ?? "order").join(", ")}</div>}</td>
                  <td className="num whitespace-nowrap">{st ? <><b>{qty(Number(st.multiplier))}</b> ×{Number(st.outputs.find((o) => o.variationId === t.variationId)?.quantity) > Number(t.quantity) + 1e-9 && <div className="text-[11px] text-ink-soft">makes {qty(Number(st.outputs.find((o) => o.variationId === t.variationId)?.quantity))}</div>}</> : "—"}</td>
                  <td className="!px-1 text-center"><button type="button" onClick={() => setTargets((l) => l.filter((x) => x.key !== t.key))} className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700">✕</button></td>
                </tr>); })}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft px-2 py-2">
            <Select value={adding} onChange={(e) => { const v = Number(e.target.value); setAdding(""); if (v) addTarget({ variationId: v, recipeId: byVar.get(v)?.recipes[0]?.id ?? null, quantity: byVar.get(v)?.recipes[0]?.batch ?? "1", source: "manual" }); }} className="!h-[30px] w-64">
              <option value="">+ Add product to make…</option>{opts.makeable.map((m) => <option key={m.variationId} value={m.variationId}>{m.name}</option>)}
            </Select>
            <Button type="button" variant="secondary" className="!h-[30px]" disabled={!locationId} onClick={() => setModal("sales_order")}>From sales orders</Button>
            <Button type="button" variant="secondary" className="!h-[30px]" disabled={!locationId} onClick={() => setModal("low_stock")}>Low stock</Button>
            <Button type="button" variant="secondary" className="!h-[30px]" disabled={!locationId} onClick={() => setModal("forecast")}>From sales</Button>
            {opts.materials.length > 0 && <Button type="button" variant="secondary" className="!h-[30px]" disabled={!locationId} onClick={() => setModal("make")}>What can I make?</Button>}
          </div>
        </div>

        {calcErr && <div className="mb-3"><Alert>{calcErr}</Alert></div>}
        {result && <>
          <div className="mb-1 flex items-center gap-2"><h2 className="text-[12px] font-semibold uppercase tracking-wider text-ink-soft">Materials needed</h2><span className="text-[12px] text-ink-soft">at {opts.locations.find((l) => l.id === locationId)?.name} · for every step below</span>{calcing && <span className="text-[11.5px] text-ink-soft">updating…</span>}<span className="ml-auto" />{shortCount > 0 ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-[12px] font-semibold text-red-700">{shortCount} short</span> : <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[12px] font-semibold text-brand">Nothing short</span>}</div>
          <div className="mb-4"><MaterialsTable rows={result.materials} sym={sym} showCost={opts.canSeeCost} mode="draft" /></div>
          <h2 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-ink-soft">Steps — in the order they must be made</h2>
          <StepsList steps={result.steps} sym={sym} showCost={opts.canSeeCost} />
          {result.warnings.length > 0 && <ul className="mt-2 list-disc pl-5 text-[12px] text-ink-soft">{result.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        </>}
      </EditorLayout>
      {modal === "make" && locationId && <WhatCanIMake materials={opts.materials} locationId={locationId} onClose={() => setModal(null)} onPick={(c) => { addTarget({ variationId: c.variationId, recipeId: c.recipeId, quantity: String(Number(c.quantity)), source: "what_can_i_make" }); setModal(null); }} />}
      {(modal === "sales_order" || modal === "low_stock" || modal === "forecast") && locationId && <DemandPicker kind={modal} locationId={locationId} days={opts.settings.forecastDays} cover={opts.settings.coverDays} onClose={() => setModal(null)} onAdd={(picks) => addDemand(modal, picks)} taken={new Set(targets.flatMap((t) => t.links.map((l) => l.documentLineId)))} />}
    </form>
  );
}

function Toggle({ on, set, label, hint }: { on: boolean; set: (v: boolean) => void; label: string; hint: string }) {
  return (
    <button type="button" onClick={() => set(!on)} className="flex w-full items-start gap-2 text-left">
      <span className={`relative mt-0.5 h-[18px] w-8 shrink-0 rounded-full transition-colors ${on ? "bg-accent" : "bg-[#C9D3E1]"}`}><span className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-all ${on ? "left-[16px]" : "left-[2px]"}`} /></span>
      <span className="text-[13px] leading-tight"><span className="font-medium">{label}</span><span className="block text-[11.5px] text-ink-soft">{hint}</span></span>
    </button>
  );
}
