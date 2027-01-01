"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveProduction, recipeForProductionAction, stockOnHandAction, type getProduction, type getRecipeForProduction, type manufacturingOptions } from "@/lib/services/manufacturing";
import { Alert, Button, Choice, Field, Input, Kbd, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { ProductPicker, type PickedVariation } from "@/components/documents/ProductPicker";
import { num2, qty } from "@/lib/format";

const k = () => Math.random().toString(36).slice(2);
const label = (name: string, variation: string) => name + (variation && variation !== "DEFAULT" ? ` - ${variation}` : "");
type Opts = Awaited<ReturnType<typeof manufacturingOptions>>;
type Prod = NonNullable<Awaited<ReturnType<typeof getProduction>>>;
type RecipeLines = NonNullable<Awaited<ReturnType<typeof getRecipeForProduction>>>;

const fromRecipe = (r: RecipeLines, m: number) => ({
  outs: r.outputs.map((o) => ({ key: k(), productId: o.productId, variationId: o.variationId, name: label(o.productName, o.variationName), unit: o.unit ?? "", recipeQty: Number(o.quantity), expected: String(+(Number(o.quantity) * m).toFixed(4)), actual: String(+(Number(o.quantity) * m).toFixed(4)), wasted: "0", share: String(Number(o.costSharePercent)), isPrimary: o.isPrimary, lot: "", expiry: "" })),
  ings: r.ingredients.map((i) => { const gross = Number(i.quantity) * (1 + Number(i.wastePercent) / 100); return { key: k(), productId: i.productId, variationId: i.variationId, name: label(i.productName, i.variationName), unit: i.unit ?? "", recipeQty: gross, quantity: String(+(gross * m).toFixed(4)), groupId: i.groupId, note: "" }; }),
  stock: Object.fromEntries(r.ingredients.map((i) => [i.variationId, i.stockOnHand])) as Record<number, number>,
});
type Out = { key: string; productId: number; variationId: number; name: string; unit: string; recipeQty: number; expected: string; actual: string; wasted: string; share: string; isPrimary: boolean; lot: string; expiry: string };
type Ing = { key: string; productId: number; variationId: number; name: string; unit: string; recipeQty: number; quantity: string; groupId: number | null; note: string };

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Production order editor. Pick a recipe (lines pre-filled and scaled by the batch multiplier) or leave it empty and
 * add inputs/outputs directly (ad-hoc production — repacking, cutting, one-off batches).
 */
/** A draft made from a production plan: the step's planned figures, shown beside what is typed (modules/production-planning.md §Plan vs real life). */
export type FromPlan = { planId: number; planNo: string; name: string; unit: string; qty: string; productionCost: string | null; materials: Record<number, string> };

export function ProductionForm({ opts, initial, preset, fromPlan }: { opts: Opts; initial?: Prod | null; preset?: RecipeLines | null; fromPlan?: FromPlan | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const meta = (initial?.meta ?? {}) as { recipeId?: number | null; batchMultiplier?: number; productionCostType?: string; productionCost?: number; primaryVariationId?: number | null; recordCostExpense?: boolean; costAllocation?: string };

  const [locationId, setLoc] = useState<number | null>(initial?.locationId ?? opts.defaultLocationId);
  const [docDate, setDate] = useState(initial ? new Date(initial.docDate).toISOString().slice(0, 10) : today());
  const [recipeId, setRecipeId] = useState<string>(meta.recipeId ? String(meta.recipeId) : preset ? String(preset.id) : "");
  const [mult, setMult] = useState(String(meta.batchMultiplier ?? 1));
  const [pcType, setPcType] = useState<"fixed" | "percentage" | "per_unit">((meta.productionCostType as "fixed") ?? (preset?.productionCostType as "fixed") ?? "fixed");
  const [pc, setPc] = useState(String(meta.productionCost ?? Number(preset?.productionCost ?? 0)));
  const [notes, setNotes] = useState(initial?.notes ?? "");
  // The production cost only raises the value of what is made. Most shops already enter labour and power as expenses,
  // so it starts on "entered elsewhere"; "add it now" saves an unpaid expense with the batch.
  const [costExpense, setCostExpense] = useState(!!meta.recordCostExpense);
  // With no recipe there are no shares: a new batch splits its cost by selling value (quantity × selling price).
  const [split, setSplit] = useState<"sale_value" | "shares">(meta.costAllocation === "by_sale_value" || (!initial && !preset) ? "sale_value" : "shares");
  const [outs, setOuts] = useState<Out[]>(() => preset && !initial ? fromRecipe(preset, 1).outs : (initial?.outputs ?? []).map((o, i) => ({ key: k(), productId: o.productId, variationId: o.variationId, name: label(o.productName, o.variationName), unit: o.unit ?? "", recipeQty: Number(o.expectedQty ?? o.quantity) / (meta.batchMultiplier || 1), expected: String(Number(o.expectedQty ?? o.quantity)), actual: String(Number(o.quantity)), wasted: String(Number(o.wastedQty)), share: String(Number(o.costSharePercent ?? 100)), isPrimary: meta.primaryVariationId ? o.variationId === meta.primaryVariationId : i === 0, lot: o.lotNumber ?? "", expiry: o.expiryDate ?? "" })));
  const [ings, setIngs] = useState<Ing[]>(() => preset && !initial ? fromRecipe(preset, 1).ings : (initial?.ingredients ?? []).map((l) => ({ key: k(), productId: l.productId, variationId: l.variationId, name: label(l.productName, l.variationName), unit: l.unit ?? "", recipeQty: Number(l.quantity) / (meta.batchMultiplier || 1), quantity: String(Number(l.quantity)), groupId: null, note: l.note ?? "" })));
  const [stock, setStock] = useState<Record<number, number>>(() => (preset && !initial ? fromRecipe(preset, 1).stock : {}));
  const [loadingRecipe, setLoadingRecipe] = useState(false);

  const setO = (key: string, p: Partial<Out>) => setOuts((l) => l.map((o) => (o.key === key ? { ...o, ...p } : o)));
  const setI = (key: string, p: Partial<Ing>) => setIngs((l) => l.map((o) => (o.key === key ? { ...o, ...p } : o)));

  // Load recipe lines when a recipe is chosen (scaled by the multiplier)
  const loadRecipe = (id: string, m: number) => {
    if (!id || !locationId) return;
    setLoadingRecipe(true);
    recipeForProductionAction(Number(id), locationId).then((r) => {
      setLoadingRecipe(false);
      if (!r) return toast("Recipe not found", "error");
      setPcType(r.productionCostType as "fixed"); setPc(String(Number(r.productionCost)));
      const x = fromRecipe(r, m); setOuts(x.outs); setIngs(x.ings); setStock(x.stock);
    });
  };
  const rescale = (m: number) => {
    if (!recipeId) return;
    setOuts((l) => l.map((o) => ({ ...o, expected: String(+(o.recipeQty * m).toFixed(4)), actual: String(+(o.recipeQty * m).toFixed(4)) })));
    setIngs((l) => l.map((i) => ({ ...i, quantity: String(+(i.recipeQty * m).toFixed(4)) })));
  };

  // Stock on hand for ad-hoc / edited ingredient lists
  const ingIds = ings.map((i) => i.variationId).join(",");
  useEffect(() => {
    if (!locationId || !ingIds) return;
    const ids = ingIds.split(",").map(Number).filter((id) => !(id in stock));
    if (!ids.length) return;
    stockOnHandAction(ids, locationId).then((r) => setStock((s) => ({ ...s, ...Object.fromEntries(ids.map((id) => [id, r[id] ?? 0])) })));
  }, [ingIds, locationId, stock]);

  const addOut = (v: PickedVariation) => {
    if (!v.manageStock) { toast(`"${v.name}" has no stock of its own (not tracked, or cut to order from a raw product) — it cannot be produced into stock`, "error"); return; }
    setOuts((l) => [...l, { key: k(), productId: v.productId, variationId: v.variationId, name: label(v.name, v.variation), unit: v.unit ?? "", recipeQty: 1, expected: "1", actual: "1", wasted: "0", share: l.length ? "0" : "100", isPrimary: l.length === 0, lot: "", expiry: "" }]); };
  // A cut-to-order input has no stock of its own but still consumes its raw product — the service resolves the move.
  const addIng = (v: PickedVariation) => {
    if (!v.manageStock && !v.stockFromVariationId) { toast(`"${v.name}" does not track stock — it cannot be consumed as an input`, "error"); return; }
    setIngs((l) => [...l, { key: k(), productId: v.productId, variationId: v.variationId, name: label(v.name, v.variation), unit: v.unit ?? "", recipeQty: 1, quantity: "1", groupId: null, note: "" }]); };

  const shareSum = outs.reduce((a, o) => a + Number(o.share || 0), 0);
  const bySale = !recipeId && split === "sale_value";
  const shareBad = !bySale && outs.length > 1 && Math.abs(shareSum - 100) > 0.05;
  const shortages = useMemo(() => ings.filter((i) => i.variationId in stock && Number(i.quantity || 0) > stock[i.variationId]!), [ings, stock]);

  const submit = (status: "draft" | "final") => start(async () => {
    setErr(null);
    const r = await saveProduction({
      id: initial?.id ?? null, status, locationId, docDate, recipeId: recipeId ? Number(recipeId) : null, batchMultiplier: mult, productionCostType: pcType, productionCost: pc, recordCostExpense: costExpense && Number(pc) > 0, costSplit: bySale ? "sale_value" : "shares", notes: notes || null,
      outputs: outs.map((o) => ({ productId: o.productId, variationId: o.variationId, expectedQty: o.expected, quantity: o.actual, wastedQty: o.wasted, costSharePercent: outs.length === 1 ? 100 : o.share, isPrimary: o.isPrimary, lotNumber: o.lot || null, expiryDate: o.expiry || null })),
      ingredients: ings.map((i) => ({ productId: i.productId, variationId: i.variationId, quantity: i.quantity, recipeGroupId: i.groupId, note: i.note || null })),
    });
    if (r.ok) {
      toast(status === "final" ? `Production ${r.data.docNo} finalised — stock updated` : "Draft saved");
      if (r.data.noOutput?.length) toast(`Nothing came out as ${r.data.noOutput.join(", ")}, so its share of the cost went to the other outputs`, "info");
      if (r.data.costExpenseNo) toast(`Expense ${r.data.costExpenseNo} added for the production cost. Pay it from Expenses.`, "info");
      if (r.data.wentNegative?.length) toast(`Now negative: ${r.data.wentNegative.map((w) => `${w.name} (${w.level})`).join(", ")} — receive stock to fill the gap`, "info"); router.push(`/manufacturing/productions/${r.data.id}`); router.refresh(); }
    else { setErr(r.error); if (r.error.code !== "VALIDATION") toast(r.error.message, "error"); }
  });

  const num = "h-[28px] !px-1.5 text-right tabular-nums";
  const ready = outs.length > 0 && ings.length > 0 && !!locationId && !shareBad;
  return (
    <form data-hotkey-form className="contents" onSubmit={(e) => { e.preventDefault(); submit(opts.canFinalise ? "final" : "draft"); }}
      // Enter in a quantity box moves to the next box, as in the bill grid. It never finalises: only the button and Ctrl+S do.
      onKeyDown={(e) => {
        const t = e.target as HTMLElement;
        if (e.key !== "Enter" || t.tagName !== "INPUT" || e.defaultPrevented) return;
        e.preventDefault();
        const boxes = [...e.currentTarget.querySelectorAll<HTMLInputElement>("table input:not([disabled])")];
        boxes[boxes.indexOf(t as HTMLInputElement) + 1]?.focus();
      }}>
      <EditorLayout backHref="/manufacturing/productions" title={initial ? `Edit draft ${initial.docNo ?? `#${initial.id}`}` : "New production"} subtitle="Consumes raw materials (FIFO cost) and adds finished goods to stock" hints={[["F3", "Find product"], ["Ctrl+S", "Finalise"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Batch">
            <Field label="Location" required error={err?.fieldErrors?.locationId}><Select value={locationId ?? ""} onChange={(e) => { setLoc(Number(e.target.value) || null); setStock({}); }} required>{opts.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
            <Field label="Date" required><Input type="date" value={docDate} onChange={(e) => setDate(e.target.value)} required /></Field>
            <Field label="Recipe" hint={recipeId ? undefined : "Leave empty to pick inputs and outputs yourself"}>
              <Select value={recipeId} onChange={(e) => { setRecipeId(e.target.value); setSplit(e.target.value ? "shares" : "sale_value"); if (e.target.value) loadRecipe(e.target.value, Number(mult) || 1); }}><option value="">— No recipe (ad-hoc) —</option>{opts.recipes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>
            </Field>
            {recipeId && <Field label="Batch multiplier" hint="2 = twice the recipe quantities"><Input value={mult} onChange={(e) => { setMult(e.target.value); const m = Number(e.target.value); if (m > 0) rescale(m); }} inputMode="decimal" className="text-right font-semibold" /></Field>}
            <div className="grid grid-cols-[1fr_110px] gap-2">
              <Field label="Production cost" hint={fromPlan?.productionCost != null ? `Plan: ${num2(fromPlan.productionCost)} in all — type what it really cost` : undefined}><Input value={pc} onChange={(e) => setPc(e.target.value)} inputMode="decimal" className="text-right" /></Field>
              <Field label="Type"><Select value={pcType} onChange={(e) => setPcType(e.target.value as typeof pcType)}><option value="fixed">Fixed</option><option value="percentage">% of inputs</option><option value="per_unit">Per unit</option></Select></Field>
            </div>
            {Number(pc) > 0 && (
              <div>
                <span className="mb-1 block text-[13.5px] font-medium text-ink-soft">Is this cost entered as an expense somewhere else?</span>
                <div className="grid grid-cols-2 gap-2">
                  <Choice on={!costExpense} onClick={() => setCostExpense(false)}>Yes, it is</Choice>
                  <Choice on={costExpense} onClick={() => setCostExpense(true)}>No, add it now</Choice>
                </div>
                <p className="mt-1 text-[12.5px] text-ink-soft">{costExpense
                  ? "An unpaid expense, Production cost, is saved with this batch. Pay it from Expenses."
                  : "Salary or power you already enter as expenses. Here it only raises the cost of what you make. If it is entered nowhere, profit will show too high by this amount."}</p>
              </div>
            )}
            {!recipeId && outs.length > 1 && (
              <div>
                <span className="mb-1 block text-[13.5px] font-medium text-ink-soft">Share the cost between the outputs</span>
                <div className="grid grid-cols-2 gap-2">
                  <Choice on={split === "sale_value"} onClick={() => setSplit("sale_value")}>By selling price</Choice>
                  <Choice on={split === "shares"} onClick={() => setSplit("shares")}>I will type it</Choice>
                </div>
                <p className="mt-1 text-[12.5px] text-ink-soft">{split === "sale_value"
                  ? "Each output carries cost by what it sells for: quantity × selling price. Liver that sells for little costs little."
                  : "Type a share % for each output. They must total 100%."}</p>
              </div>
            )}
          </SideSection>
          <SideSection title="Check">
            {loadingRecipe ? <p className="text-[12px] text-ink-soft">Loading recipe…</p> : shortages.length ? (
              <div className={`rounded-md border p-2 text-[12px] ${opts.allowNegative ? "border-[#c9d9f8] bg-brand-soft text-accent-2" : "border-red-200 bg-red-50 text-red-800"}`}><b>{opts.allowNegative ? "Short of stock — these inputs will go negative:" : "Short of stock at this location — finalise will be blocked:"}</b><ul className="mt-1 list-disc pl-4">{shortages.map((s) => <li key={s.key}>{s.name}: need {qty(Number(s.quantity))}, have {qty(stock[s.variationId] ?? 0)} {s.unit}</li>)}</ul><p className="mt-1">{opts.allowNegative ? "Allowed by Settings → Business → Manufacturing: the shortfall is costed at the last known cost and the next purchase of the input fills the gap." : "Finalising will be rejected — purchase or produce these first, save as draft, or allow negative inputs in Settings → Business → Manufacturing."}</p></div>
            ) : <p className="text-[12px] text-accent">{ings.length ? "All inputs available." : "Add inputs to check stock."}</p>}
            {shareBad && <p className="text-[12px] text-red-700">Output cost shares total {num2(shareSum)}% — must be 100%.</p>}
          </SideSection>
          <SideSection title="Notes"><Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></SideSection>
        </>}
        footer={<div className="grid grid-cols-6 gap-2"><LinkButton href="/manufacturing/productions" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="button" variant="secondary" disabled={pending || !ready} onClick={() => submit("draft")} className="col-span-2">Save draft</Button>{opts.canFinalise && <Button type="submit" variant="money" disabled={pending || !ready || (!opts.allowNegative && shortages.length > 0)} title={!opts.allowNegative && shortages.length > 0 ? "Inputs are short — receive them first, save as draft, or allow negative inputs in Settings → Business → Manufacturing" : undefined} hotkey="Ctrl+S" className="col-span-2">{pending ? "Saving…" : "Finalise"}</Button>}</div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}
        {fromPlan && <div className="mb-3 rounded-md border border-[#c9d9f8] bg-brand-soft px-3 py-2 text-[12.5px]">
          From plan <a href={`/manufacturing/plans/${fromPlan.planId}`} className="font-semibold text-brand hover:underline">{fromPlan.planNo}</a>: make <b>{qty(Number(fromPlan.qty))} {fromPlan.unit} {fromPlan.name}</b>.
          <span className="text-ink-soft"> Type what really happened — material used, extra material, wasted output, production cost. The plan keeps its figures; the plan page and the Plan variance report show the difference.</span>
        </div>}

        <h2 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-ink-soft">Outputs — finished goods going into stock</h2>
        <div className="mb-2"><ProductPicker onPick={addOut} priceKind="sale" placeholder="Add output product…" autoFocus={!recipeId} /></div>
        <div className="mb-4 overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Product</th><th className="w-24 num">Expected</th><th className="w-24 num">Actual</th><th className="w-20 num">Wasted</th><th className="w-20 num">Yield</th><th className="w-20 num">Share %</th><th className="w-32">Lot no.</th><th className="w-36">Expiry</th><th className="w-8" /></tr></thead>
            <tbody>
              {outs.length === 0 && <tr><td colSpan={10} className="py-6 text-center text-ink-soft">Pick a recipe, or add an output product<span className="max-sm:hidden"> and press <Kbd>Enter</Kbd></span>.</td></tr>}
              {outs.map((o, i) => { const exp = Number(o.expected || 0), act = Number(o.actual || 0); const y = exp > 0 ? (act / exp) * 100 : null; return (
                <tr key={o.key}>
                  <td className="num text-ink-soft">{i + 1}</td>
                  <td><div className="font-medium">{o.name}{o.isPrimary && <span className="ml-1 rounded bg-brand/10 px-1 text-[10px] font-semibold text-brand">PRIMARY</span>}</div><div className="text-[11px] text-ink-soft">{o.unit}</div></td>
                  <td><Input value={o.expected} onChange={(e) => setO(o.key, { expected: e.target.value })} className={num} inputMode="decimal" /></td>
                  <td><Input value={o.actual} onChange={(e) => setO(o.key, { actual: e.target.value })} className={`${num} font-semibold`} inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                  <td><Input value={o.wasted} onChange={(e) => setO(o.key, { wasted: e.target.value })} className={num} inputMode="decimal" /></td>
                  <td className={`num ${y != null && y < 90 ? "text-accent-2" : "text-ink-soft"}`}>{y == null ? "—" : `${num2(y)}%`}</td>
                  <td><Input value={outs.length === 1 ? "100" : bySale ? "auto" : o.share} onChange={(e) => setO(o.key, { share: e.target.value })} className={num} inputMode="decimal" disabled={outs.length === 1 || bySale} title={bySale ? "Worked out from quantity × selling price when saved" : undefined} /></td>
                  <td><Input value={o.lot} onChange={(e) => setO(o.key, { lot: e.target.value })} className="!h-[28px] font-mono" placeholder="auto" /></td>
                  <td><Input type="date" value={o.expiry} onChange={(e) => setO(o.key, { expiry: e.target.value })} className="!h-[28px]" /></td>
                  <td className="!px-1 text-center"><button type="button" onClick={() => setOuts((l) => { const n = l.filter((x) => x.key !== o.key); if (n.length && !n.some((x) => x.isPrimary)) n[0]!.isPrimary = true; return n; })} className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700">✕</button></td>
                </tr>); })}
            </tbody>
          </table>
        </div>

        <h2 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-ink-soft">Inputs — raw materials consumed</h2>
        <div className="mb-2"><ProductPicker onPick={addIng} placeholder="Add raw material…" /></div>
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Material</th>{fromPlan && <th className="w-24 num">Planned</th>}<th className="w-28 num">Qty to consume</th><th className="w-28 num">In stock</th><th>Note</th><th className="w-8" /></tr></thead>
            <tbody>
              {ings.length === 0 && <tr><td colSpan={fromPlan ? 7 : 6} className="py-6 text-center text-ink-soft">Add the materials this batch uses.</td></tr>}
              {ings.map((g, i) => { const have = stock[g.variationId]; const short = have != null && Number(g.quantity || 0) > have; return (
                <tr key={g.key} className={short ? "bg-red-50/60" : ""}>
                  <td className="num text-ink-soft">{i + 1}</td>
                  <td><div className="font-medium">{g.name}</div><div className="text-[11px] text-ink-soft">{g.unit}</div></td>
                  {fromPlan && (() => { const p = fromPlan.materials[g.variationId]; const d = p == null ? null : Number(g.quantity || 0) - Number(p); return <td className="num text-ink-soft">{p == null ? <span className="text-[11px] text-accent-2">not in plan</span> : <>{qty(Number(p))}{d != null && Math.abs(d) > 0.00005 && <div className={`text-[10.5px] ${d > 0 ? "text-red-700" : "text-accent"}`}>{d > 0 ? "+" : "−"}{qty(Math.abs(d))}</div>}</>}</td>; })()}
                  <td><Input value={g.quantity} onChange={(e) => setI(g.key, { quantity: e.target.value })} className={`${num} font-semibold`} inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                  <td className={`num ${short ? "font-semibold text-red-700" : "text-ink-soft"}`}>{have == null ? "…" : `${qty(have)} ${g.unit}`}</td>
                  <td><Input value={g.note} onChange={(e) => setI(g.key, { note: e.target.value })} className="!h-[28px]" /></td>
                  <td className="!px-1 text-center"><button type="button" onClick={() => setIngs((l) => l.filter((x) => x.key !== g.key))} className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700">✕</button></td>
                </tr>); })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[11.5px] text-ink-soft">Cost: FIFO cost of consumed batches + production cost = batch cost, split across outputs by share % (or by selling value when there is no recipe). Unit cost = share ÷ actual good qty.</p>
      </EditorLayout>
    </form>
  );
}
