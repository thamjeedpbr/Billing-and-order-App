"use client";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveRecipe, type getRecipe } from "@/lib/services/manufacturing";
import { Alert, Button, Checkbox, Field, Input, Kbd, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { ProductPicker, type PickedVariation } from "@/components/documents/ProductPicker";
import { fmt } from "@/components/documents/money";
import { num2, qty } from "@/lib/format";

type Recipe = NonNullable<Awaited<ReturnType<typeof getRecipe>>>;
type Out = { key: string; productId: number; variationId: number; name: string; unit: string; quantity: string; share: string; isPrimary: boolean; isDefault: boolean; sellPriceInc: number; /** without tax: what a margin is worked from */ sellPriceExc: number };
type Ing = { key: string; productId: number; variationId: number; name: string; unit: string; quantity: string; waste: string; groupKey: string; cost: number };
type Grp = { key: string; name: string; description: string };

const k = () => Math.random().toString(36).slice(2);
const label = (name: string, variation: string) => name + (variation && variation !== "DEFAULT" ? ` - ${variation}` : "");

/** Recipe / BOM editor (docs/modules/manufacturing.md § Screens). `initial` = edit; `duplicate` = "Save as copy". */
export type SeedOutput = { productId: number; variationId: number; name: string; unit: string; sellPriceInc: string; sellPriceExc: string };

export function RecipeForm({ initial, duplicate, sym, canSeeCost, canSave = true, seed, backHref = "/manufacturing/recipes", kitchenPrint = false, makesWhenSold = false }: { /** is "Take the ingredients out when a recipe item is sold" on in Settings › Business */ makesWhenSold?: boolean; initial?: Recipe | null; duplicate?: boolean; /** a new recipe opened from a product: what it makes, already filled in */ seed?: SeedOutput | null; /** where Cancel and Save go */ backHref?: string; /** is "Print the preparation instructions" on in Settings › POS settings? */ kitchenPrint?: boolean; sym: string; canSeeCost: boolean; /** recipe.update (edit) / recipe.create (new): without it the recipe is shown, not saved */ canSave?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const editingId = initial && !duplicate ? initial.id : null;

  const [name, setName] = useState(initial ? (duplicate ? `${initial.name} (copy)` : initial.name) : seed?.name ?? "");
  const [alloc, setAlloc] = useState<"manual_percent" | "by_sale_value" | "primary_only">((initial?.costAllocation as "manual_percent") ?? "manual_percent");
  const [pcType, setPcType] = useState<"fixed" | "percentage" | "per_unit">((initial?.productionCostType as "fixed") ?? "fixed");
  const [pc, setPc] = useState(initial ? String(Number(initial.productionCost)) : "0");
  const [instructions, setInstructions] = useState(initial?.instructions ?? "");
  const [print, setPrint] = useState(initial?.printInstructions ?? true);
  const [onSale, setOnSale] = useState(initial?.makeWhenSold ?? true);
  const [active, setActive] = useState(initial?.isActive ?? true);

  const [groups, setGroups] = useState<Grp[]>(() => (initial?.groups ?? []).map((g) => ({ key: String(g.id), name: g.name, description: g.description ?? "" })));
  const [outs, setOuts] = useState<Out[]>(() => seed && !initial ? [{ key: "seed", productId: seed.productId, variationId: seed.variationId, name: seed.name, unit: seed.unit, quantity: "1", share: "100", isPrimary: true, isDefault: true, sellPriceInc: Number(seed.sellPriceInc), sellPriceExc: Number(seed.sellPriceExc) }] : (initial?.outputs ?? []).map((o) => ({ key: k(), productId: o.productId, variationId: o.variationId, name: label(o.productName, o.variationName), unit: o.unit ?? "", quantity: String(Number(o.quantity)), share: String(Number(o.costSharePercent)), isPrimary: o.isPrimary, isDefault: duplicate ? false : o.isDefaultForVariation, sellPriceInc: Number(o.sellPriceInc ?? 0), sellPriceExc: Number(o.sellPriceExc ?? 0) })));
  const [ings, setIngs] = useState<Ing[]>(() => (initial?.ingredients ?? []).map((i) => ({ key: k(), productId: i.productId, variationId: i.variationId, name: label(i.productName, i.variationName), unit: i.unit ?? "", quantity: String(Number(i.quantity)), waste: String(Number(i.wastePercent)), groupKey: i.groupId ? String(i.groupId) : "", cost: Number(i.stockFromRate ?? i.purchasePriceExc ?? 0) })));

  const addOut = (v: PickedVariation) => { if (!v.manageStock) return toast(`"${v.name}" has no stock of its own (not tracked, or cut to order from a raw product) — it cannot be produced into stock`, "error"); return setOuts((l) => [...l, { key: k(), productId: v.productId, variationId: v.variationId, name: label(v.name, v.variation), unit: v.unit ?? "", quantity: "1", share: l.length ? "0" : "100", isPrimary: l.length === 0, isDefault: false, sellPriceInc: Number(v.sellPriceInc ?? 0), sellPriceExc: Number(v.sellPriceExc ?? 0) }]); };
  // A cut-to-order ingredient has no stock of its own but still consumes its raw product — the service resolves the move.
  const addIng = (v: PickedVariation) => { if (!v.manageStock && !v.stockFromVariationId) return toast(`${v.name} does not track stock`, "error"); setIngs((l) => [...l, { key: k(), productId: v.productId, variationId: v.variationId, name: label(v.name, v.variation), unit: v.unit ?? "", quantity: "1", waste: "0", groupKey: "", cost: Number(v.stockFromRate ?? v.purchasePriceExc ?? 0) }]); };
  const setO = (key: string, p: Partial<Out>) => setOuts((l) => l.map((o) => (o.key === key ? { ...o, ...p } : o)));
  const setI = (key: string, p: Partial<Ing>) => setIngs((l) => l.map((o) => (o.key === key ? { ...o, ...p } : o)));

  // Live cost preview (purchase price × gross qty; the real production uses FIFO cost)
  const calc = useMemo(() => {
    const ingCost = ings.reduce((a, i) => a + Number(i.quantity || 0) * (1 + Number(i.waste || 0) / 100) * i.cost, 0);
    const primary = outs.find((o) => o.isPrimary) ?? outs[0];
    const prod = pcType === "fixed" ? Number(pc || 0) : pcType === "percentage" ? (ingCost * Number(pc || 0)) / 100 : Number(pc || 0) * Number(primary?.quantity || 0);
    const batch = ingCost + prod;
    const saleTotal = outs.reduce((a, o) => a + o.sellPriceInc * Number(o.quantity || 0), 0);
    const shares = outs.map((o) => alloc === "manual_percent" ? Number(o.share || 0) : alloc === "primary_only" ? (o.isPrimary ? 100 : 0) : saleTotal > 0 ? (o.sellPriceInc * Number(o.quantity || 0) * 100) / saleTotal : o.isPrimary ? 100 : 0);
    const perOut = outs.map((o, i) => { const cost = (batch * shares[i]!) / 100; const q = Number(o.quantity || 0); const unit = q > 0 ? cost / q : 0; return { share: shares[i]!, cost, unit, margin: o.sellPriceExc > 0 ? ((o.sellPriceExc - unit) / o.sellPriceExc) * 100 : null }; });
    return { ingCost, prod, batch, perOut, shareSum: shares.reduce((a, b) => a + b, 0) };
  }, [ings, outs, pc, pcType, alloc]);

  const submit = () => start(async () => {
    setErr(null);
    const r = await saveRecipe({
      id: editingId, name, costAllocation: alloc, productionCostType: pcType, productionCost: pc, instructions: instructions || null, printInstructions: print, makeWhenSold: onSale, isActive: active,
      outputs: outs.map((o) => ({ productId: o.productId, variationId: o.variationId, quantity: o.quantity, costSharePercent: o.share, isPrimary: o.isPrimary, isDefaultForVariation: o.isDefault })),
      ingredientGroups: groups.map((g, i) => ({ id: i + 1, name: g.name, description: g.description || null })),
      ingredients: ings.map((i) => ({ groupId: i.groupKey ? groups.findIndex((g) => g.key === i.groupKey) + 1 || null : null, productId: i.productId, variationId: i.variationId, quantity: i.quantity, wastePercent: i.waste })),
    });
    if (r.ok) { toast(editingId ? "Recipe updated" : "Recipe saved"); router.push(backHref); router.refresh(); }
    else { setErr(r.error); if (r.error.code !== "VALIDATION") toast(r.error.message, "error"); }
  });

  const num = "h-[28px] !px-1.5 text-right tabular-nums";
  const shareBad = alloc === "manual_percent" && outs.length > 0 && Math.abs(calc.shareSum - 100) > 0.05;
  return (
    <form data-hotkey-form className="contents" onSubmit={(e) => { e.preventDefault(); if (canSave) submit(); }}>
      <EditorLayout backHref={backHref} title={editingId ? `Edit recipe — ${initial!.name}` : duplicate ? "Duplicate recipe" : "New recipe (BOM)"} subtitle="What goes into one batch, and what comes out" hints={[["F3", "Find product"], ["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Recipe">
            <Field label="Name" required error={err?.fieldErrors?.name}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Copra → coconut oil (100 kg batch)" required autoFocus={!initial} /></Field>
            <Field label="Cost split between outputs"><Select value={alloc} onChange={(e) => setAlloc(e.target.value as typeof alloc)}><option value="manual_percent">Manual % per output</option><option value="by_sale_value">By sale value</option><option value="primary_only">Primary output only (by-products at zero cost)</option></Select></Field>
            <div className="grid grid-cols-[1fr_110px] gap-2">
              <Field label="Production cost (labour / power / packing)"><Input value={pc} onChange={(e) => setPc(e.target.value)} inputMode="decimal" className="text-right" /></Field>
              <Field label="Type"><Select value={pcType} onChange={(e) => setPcType(e.target.value as typeof pcType)}><option value="fixed">Fixed / batch</option><option value="percentage">% of ingredients</option><option value="per_unit">Per primary unit</option></Select></Field>
            </div>
            <Checkbox label="Active (available for production)" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <Checkbox label="Take the ingredients out when it is sold" checked={onSale} onChange={(e) => setOnSale(e.target.checked)} />
            <p className="text-[11px] text-ink-soft">{makesWhenSold ? "For the primary output, when none is in stock. Off: only batches you enter take them out." : "Off for the whole shop for now. Turn it on in Settings › Business › Manufacturing."}</p>
          </SideSection>
          {canSeeCost && <SideSection title="Batch cost (preview)" hint="purchase price">
            <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[12.5px] tabular-nums">
              <dt className="text-ink-soft">Ingredients</dt><dd className="text-right">{fmt(calc.ingCost, sym)}</dd>
              <dt className="text-ink-soft">Production cost</dt><dd className="text-right">{fmt(calc.prod, sym)}</dd>
              <dt className="font-semibold">Batch cost</dt><dd className="text-right font-semibold">{fmt(calc.batch, sym)}</dd>
            </dl>
            {outs.length > 0 && <table className="dt mt-1"><thead><tr><th>Output</th><th className="num">Share</th><th className="num">Unit cost</th><th className="num">Margin</th></tr></thead><tbody>
              {outs.map((o, i) => <tr key={o.key}><td className="truncate">{o.name}</td><td className="num">{num2(calc.perOut[i]!.share)}%</td><td className="num font-semibold">{fmt(calc.perOut[i]!.unit, sym)}</td><td className={`num ${calc.perOut[i]!.margin != null && calc.perOut[i]!.margin < 0 ? "text-red-700" : "text-accent"}`}>{calc.perOut[i]!.margin == null ? "—" : `${num2(calc.perOut[i]!.margin)}%`}</td></tr>)}
            </tbody></table>}
            <p className="text-[11px] text-ink-soft">Margin is on the selling price without tax. Actual productions use FIFO cost of the batches consumed.</p>
          </SideSection>}
          <SideSection title="How to prepare (optional)">
            <Textarea rows={5} maxLength={5000} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Short steps: marinate 20 min, fry on medium, serve hot" />
            <Checkbox label="Print on the kitchen slip" checked={print} onChange={(e) => setPrint(e.target.checked)} />
            <p className="text-[11px] text-ink-soft">{kitchenPrint ? "Prints under the item on the kitchen slip (KOT), and on the batch sheet." : "Kitchen slips leave instructions out for now. Turn them on in Settings › POS settings."}</p>
          </SideSection>
        </>}
        footer={<div className="grid grid-cols-5 gap-2"><LinkButton href={backHref} variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton>{canSave && <Button type="submit" disabled={pending || !outs.length || !ings.length || shareBad} hotkey="Ctrl+S" className="col-span-3">{pending ? "Saving…" : editingId ? "Save changes" : "Save recipe"}</Button>}</div>}>
        {err && <div className="mb-3"><Alert>{err.message}</Alert></div>}

        <h2 className="mb-1 text-[12px] font-semibold uppercase tracking-wider text-ink-soft">Outputs — what one batch produces</h2>
        <div className="mb-2"><ProductPicker onPick={addOut} priceKind="sale" placeholder="Add finished product / by-product…" /></div>
        <div className="mb-4 overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Product</th><th className="w-28 num">Batch qty</th><th className="w-24 num">Cost share %</th><th className="w-20 text-center">Primary</th><th className="w-40 text-center">Default recipe for product</th><th className="w-8" /></tr></thead>
            <tbody>
              {outs.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-ink-soft">Search a product above<span className="max-sm:hidden"> and press <Kbd>Enter</Kbd></span>. First one becomes the primary output.</td></tr>}
              {outs.map((o, i) => (
                <tr key={o.key}>
                  <td className="num text-ink-soft">{i + 1}</td>
                  <td><div className="font-medium">{o.name}</div><div className="text-[11px] text-ink-soft">{o.unit}{o.sellPriceInc > 0 && ` · sells at ${fmt(o.sellPriceInc, sym)}`}</div></td>
                  <td><Input value={o.quantity} onChange={(e) => setO(o.key, { quantity: e.target.value })} className={`${num} font-semibold`} inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                  <td><Input value={o.share} onChange={(e) => setO(o.key, { share: e.target.value })} className={num} inputMode="decimal" disabled={alloc !== "manual_percent"} /></td>
                  <td className="text-center"><input type="radio" name="primary" checked={o.isPrimary} onChange={() => setOuts((l) => l.map((x) => ({ ...x, isPrimary: x.key === o.key })))} /></td>
                  <td className="text-center"><input type="checkbox" checked={o.isDefault} onChange={(e) => setO(o.key, { isDefault: e.target.checked })} /></td>
                  <td className="!px-1 text-center"><button type="button" onClick={() => setOuts((l) => { const n = l.filter((x) => x.key !== o.key); if (n.length && !n.some((x) => x.isPrimary)) n[0]!.isPrimary = true; return n; })} className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700">✕</button></td>
                </tr>
              ))}
            </tbody>
            {outs.length > 1 && alloc === "manual_percent" && <tfoot><tr><td colSpan={3} className="text-right text-ink-soft">Shares total</td><td className={`num font-semibold ${shareBad ? "text-red-700" : "text-accent"}`}>{num2(calc.shareSum)}%</td><td colSpan={3}>{shareBad && <span className="text-[11.5px] text-red-700">must be 100%</span>}</td></tr></tfoot>}
          </table>
        </div>

        <div className="mb-1 flex items-center gap-2"><h2 className="text-[12px] font-semibold uppercase tracking-wider text-ink-soft">Ingredients — raw materials per batch</h2><span className="flex-1" /><Button type="button" variant="ghost" onClick={() => setGroups((g) => [...g, { key: k(), name: `Group ${g.length + 1}`, description: "" }])}>+ Group</Button></div>
        {groups.length > 0 && <div className="mb-2 flex flex-wrap gap-2">{groups.map((g) => <span key={g.key} className="flex items-center gap-1 rounded-md border border-line bg-white px-1.5 py-1"><Input value={g.name} onChange={(e) => setGroups((l) => l.map((x) => (x.key === g.key ? { ...x, name: e.target.value } : x)))} className="!h-[24px] w-32" /><Input value={g.description} placeholder="description" onChange={(e) => setGroups((l) => l.map((x) => (x.key === g.key ? { ...x, description: e.target.value } : x)))} className="!h-[24px] w-44" /><button type="button" className="px-1 text-ink-soft hover:text-red-700" onClick={() => { setGroups((l) => l.filter((x) => x.key !== g.key)); setIngs((l) => l.map((i) => (i.groupKey === g.key ? { ...i, groupKey: "" } : i))); }}>✕</button></span>)}</div>}
        <div className="mb-2"><ProductPicker onPick={addIng} autoFocus={!!initial} placeholder="Add raw material (stock-tracked products only)…" /></div>
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Material</th>{groups.length > 0 && <th className="w-36">Group</th>}<th className="w-28 num">Qty</th><th className="w-20 num">Waste %</th><th className="w-28 num">Gross qty</th>{canSeeCost && <><th className="w-28 num">Unit cost</th><th className="w-28 num">Line cost</th></>}<th className="w-8" /></tr></thead>
            <tbody>
              {ings.length === 0 && <tr><td colSpan={9} className="py-6 text-center text-ink-soft">Add at least one raw material.</td></tr>}
              {ings.map((g, i) => { const gross = Number(g.quantity || 0) * (1 + Number(g.waste || 0) / 100); return (
                <tr key={g.key}>
                  <td className="num text-ink-soft">{i + 1}</td>
                  <td><div className="font-medium">{g.name}</div><div className="text-[11px] text-ink-soft">{g.unit}</div></td>
                  {groups.length > 0 && <td><Select value={g.groupKey} onChange={(e) => setI(g.key, { groupKey: e.target.value })} className="!h-[28px] !px-1"><option value="">—</option>{groups.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</Select></td>}
                  <td><Input value={g.quantity} onChange={(e) => setI(g.key, { quantity: e.target.value })} className={`${num} font-semibold`} inputMode="decimal" onFocus={(e) => e.target.select()} /></td>
                  <td><Input value={g.waste} onChange={(e) => setI(g.key, { waste: e.target.value })} className={num} inputMode="decimal" /></td>
                  <td className="num text-ink-soft">{qty(gross)} {g.unit}</td>
                  {canSeeCost && <><td className="num">{fmt(g.cost, sym)}</td><td className="num">{fmt(gross * g.cost, sym)}</td></>}
                  <td className="!px-1 text-center"><button type="button" onClick={() => setIngs((l) => l.filter((x) => x.key !== g.key))} className="rounded px-1.5 text-ink-soft hover:bg-red-50 hover:text-red-700">✕</button></td>
                </tr>); })}
            </tbody>
          </table>
        </div>
      </EditorLayout>
    </form>
  );
}
