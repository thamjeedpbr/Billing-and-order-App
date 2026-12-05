import Decimal from "decimal.js";

/**
 * modules/production-planning.md §The calculation — pure, no database. Given what to make, the recipes, and the stock
 * picture at the plan's location, work out the productions (steps) and every material they need.
 *
 * Quantities follow the production form (ProductionForm.tsx): an ingredient line consumes recipe qty × (1 + waste %)
 * × batch multiplier, in the product's own unit; a batch multiplier is target qty ÷ the recipe's batch qty of that
 * output. So a plan and the draft production it makes agree to the gram.
 */

export type CalcRecipe = {
  id: number;
  name: string;
  productionCostType: string;               // fixed | percentage | per_unit
  productionCost: Decimal.Value;
  outputs: Array<{ productId: number; variationId: number; name: string; unit: string; quantity: Decimal.Value; isPrimary: boolean; costSharePercent?: Decimal.Value }>;
  ingredients: Array<{ productId: number; variationId: number; name: string; unit: string; quantity: Decimal.Value; wastePercent: Decimal.Value; groupId?: number | null }>;
};

export type CalcTarget = { key: string; productId: number; variationId: number; name: string; unit: string; quantity: Decimal.Value; recipeId: number | null; dueDate?: string | null };

export type CalcInput = {
  targets: CalcTarget[];
  recipes: Map<number, CalcRecipe>;
  /** variation → recipe used to make it when it is short (its default recipe) */
  defaultRecipe: Map<number, number>;
  /** on hand at the location, less what sales orders hold */
  stock: Map<number, Decimal.Value>;
  /** still held by OTHER open plans at the location */
  held: Map<number, Decimal.Value>;
  /** open purchase orders due by the plan date */
  onOrder: Map<number, Decimal.Value>;
  /** current unit cost per variation (FIFO average / last cost); omit for no cost preview */
  cost?: Map<number, Decimal.Value>;
  wholeBatches: boolean;
  makeSemiFinished: boolean;
};

export type CalcStep = {
  key: string;                                // stable: `t:<targetKey>` or `s:<variationId>`
  kind: "target" | "semi";
  targetKey: string | null;
  variationId: number; productId: number; name: string; unit: string;
  /** what this step is meant to make of `variationId` (the target qty, or the semi-finished shortfall) */
  quantity: string;
  recipeId: number; recipeName: string;
  multiplier: string;
  /** every output of the batch at that multiplier (by-products included) */
  outputs: Array<{ productId: number; variationId: number; name: string; unit: string; quantity: string; isPrimary: boolean; costSharePercent: string }>;
  ingredients: Array<{ productId: number; variationId: number; name: string; unit: string; quantity: string; wastePercent: string; groupId: number | null }>;
  /** 0 = what was asked for; 1 = made for a level-0 step, … — Make creates deepest first */
  level: number;
  /** step keys this one feeds */
  feeds: string[];
  productionCostType: string; productionCost: string;
  estCost: string | null; estUnitCost: string | null;
};

export type CalcMaterial = {
  variationId: number; productId: number; name: string; unit: string;
  needed: string; inStock: string; held: string; onOrder: string; free: string;
  short: string;
  /** semi-finished: made by a step of this plan (qty made) instead of being bought */
  make: string | null;
  estCost: string | null;
  /** step keys that use it */
  usedBy: string[];
};

export type CalcResult = { steps: CalcStep[]; materials: CalcMaterial[]; estTotal: string | null; warnings: string[] };

export class PlanCalcError extends Error {}

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();
const MAX_ROUNDS = 12;

function batchOutput(recipe: CalcRecipe, variationId: number) {
  const o = recipe.outputs.find((x) => x.variationId === variationId);
  if (!o) throw new PlanCalcError(`Recipe "${recipe.name}" does not make this product`);
  if (D(o.quantity).lte(0)) throw new PlanCalcError(`Recipe "${recipe.name}" has no batch quantity for its output`);
  return o;
}

function multiplierFor(recipe: CalcRecipe, variationId: number, qty: Decimal, whole: boolean) {
  const m = qty.div(D(batchOutput(recipe, variationId).quantity));
  return whole ? m.ceil() : m.toDecimalPlaces(6, Decimal.ROUND_UP);
}

/** gross need of one ingredient line for a batch multiplier */
export const ingredientNeed = (q: Decimal.Value, waste: Decimal.Value, m: Decimal.Value) => D(q).mul(D(1).plus(D(waste).div(100))).mul(D(m));

export function planRequirements(input: CalcInput): CalcResult {
  const warnings: string[] = [];
  const recipeOf = (id: number | null | undefined) => {
    const r = id ? input.recipes.get(id) : undefined;
    if (!r) throw new PlanCalcError("A product in the plan has no recipe — pick one");
    return r;
  };
  const free = (v: number) => Decimal.max(0, D(input.stock.get(v)).minus(D(input.held.get(v))));
  const targetVars = new Set(input.targets.map((t) => t.variationId));

  // semi-finished variation → qty this plan makes of it
  const makeQty = new Map<number, Decimal>();
  let steps: Array<Omit<CalcStep, "level" | "feeds" | "estCost" | "estUnitCost">> = [];
  let needs = new Map<number, { need: Decimal; by: Set<string>; meta: { productId: number; name: string; unit: string } }>();

  const buildStep = (key: string, kind: "target" | "semi", targetKey: string | null, v: { productId: number; variationId: number; name: string; unit: string }, qty: Decimal, recipe: CalcRecipe) => {
    const m = multiplierFor(recipe, v.variationId, qty, input.wholeBatches);
    return {
      key, kind, targetKey, variationId: v.variationId, productId: v.productId, name: v.name, unit: v.unit, quantity: s4(qty),
      recipeId: recipe.id, recipeName: recipe.name, multiplier: m.toString(),
      outputs: recipe.outputs.map((o) => ({ productId: o.productId, variationId: o.variationId, name: o.name, unit: o.unit, quantity: s4(D(o.quantity).mul(m)), isPrimary: o.isPrimary, costSharePercent: D(o.costSharePercent ?? (recipe.outputs.length === 1 ? 100 : 0)).toString() })),
      ingredients: recipe.ingredients.map((i) => ({ productId: i.productId, variationId: i.variationId, name: i.name, unit: i.unit, quantity: s4(ingredientNeed(i.quantity, i.wastePercent, m)), wastePercent: D(i.wastePercent).toString(), groupId: i.groupId ?? null })),
      productionCostType: recipe.productionCostType, productionCost: D(recipe.productionCost).toString(),
    };
  };

  let stable = false;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    steps = [];
    for (const t of input.targets) {
      const q = D(t.quantity);
      if (q.lte(0)) continue;
      steps.push(buildStep(`t:${t.key}`, "target", t.key, t, q, recipeOf(t.recipeId)));
    }
    for (const [v, q] of makeQty) {
      if (q.lte(0)) continue;
      const r = recipeOf(input.defaultRecipe.get(v));
      const o = batchOutput(r, v);
      steps.push(buildStep(`s:${v}`, "semi", null, { productId: o.productId, variationId: v, name: o.name, unit: o.unit }, q, r));
    }
    needs = new Map();
    for (const st of steps) for (const i of st.ingredients) {
      const n = needs.get(i.variationId) ?? { need: new Decimal(0), by: new Set<string>(), meta: { productId: i.productId, name: i.name, unit: i.unit } };
      n.need = n.need.plus(D(i.quantity)); n.by.add(st.key); needs.set(i.variationId, n);
    }
    let changed = false;
    if (input.makeSemiFinished) {
      for (const [v, n] of needs) {
        if (!input.defaultRecipe.has(v)) continue;
        const want = Decimal.max(0, n.need.minus(free(v)));
        if (!want.eq(makeQty.get(v) ?? 0)) { makeQty.set(v, want); changed = true; }
      }
      // a semi-finished item no longer needed
      for (const v of [...makeQty.keys()]) if (!needs.has(v) && makeQty.get(v)!.gt(0)) { makeQty.set(v, new Decimal(0)); changed = true; }
    }
    if (!changed) { stable = true; break; }
  }
  if (!stable) throw new PlanCalcError("The recipes go round in a circle (a product is made from itself) — check the recipes of the semi-finished items");

  // levels: targets 0; a semi step sits one below the deepest step that uses its product
  const byKey = new Map(steps.map((st) => [st.key, st]));
  const consumers = (v: number) => steps.filter((st) => st.ingredients.some((i) => i.variationId === v)).map((st) => st.key);
  const levelMemo = new Map<string, number>();
  const levelOf = (key: string, depth = 0): number => {
    if (levelMemo.has(key)) return levelMemo.get(key)!;
    if (depth > MAX_ROUNDS) throw new PlanCalcError("The recipes go round in a circle");
    const st = byKey.get(key)!;
    const lv = st.kind === "target" ? 0 : 1 + Math.max(0, ...consumers(st.variationId).map((k) => levelOf(k, depth + 1)));
    levelMemo.set(key, lv); return lv;
  };

  // costs, deepest first so a semi-finished input is valued at what its step makes it for
  const unitCost = new Map<number, Decimal>();
  for (const [v, c] of input.cost ?? []) unitCost.set(v, D(c));
  const withLevel = steps.map((st) => ({ ...st, level: levelOf(st.key), feeds: st.kind === "semi" ? consumers(st.variationId) : [] }));
  withLevel.sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
  const costed: CalcStep[] = [];
  for (const st of withLevel) {
    let estCost: Decimal | null = null, estUnit: Decimal | null = null;
    if (input.cost) {
      let mat = new Decimal(0);
      for (const i of st.ingredients) mat = mat.plus(D(i.quantity).mul(unitCost.get(i.variationId) ?? 0));
      const primary = st.outputs.find((o) => o.variationId === st.variationId) ?? st.outputs[0]!;
      const pc = st.productionCostType === "percentage" ? mat.mul(D(st.productionCost)).div(100)
        : st.productionCostType === "per_unit" ? D(st.productionCost).mul(D(primary.quantity)) : D(st.productionCost);
      estCost = mat.plus(pc);
      const share = st.outputs.length === 1 ? new Decimal(1) : D(primary.costSharePercent).div(100);
      estUnit = D(primary.quantity).gt(0) ? estCost.mul(share).div(D(primary.quantity)) : null;
      if (st.kind === "semi" && estUnit) unitCost.set(st.variationId, estUnit);
    }
    costed.push({ ...st, estCost: estCost ? estCost.toDecimalPlaces(2).toString() : null, estUnitCost: estUnit ? estUnit.toDecimalPlaces(4).toString() : null });
  }

  const materials: CalcMaterial[] = [];
  for (const [v, n] of needs) {
    const made = makeQty.get(v);
    const inStock = D(input.stock.get(v)), held = D(input.held.get(v)), onOrder = D(input.onOrder.get(v)), f = free(v);
    const isSemi = !!made && made.gt(0);
    const short = isSemi ? new Decimal(0) : Decimal.max(0, n.need.minus(f).minus(onOrder));
    materials.push({
      variationId: v, productId: n.meta.productId, name: n.meta.name, unit: n.meta.unit,
      needed: s4(n.need), inStock: s4(inStock), held: s4(held), onOrder: s4(onOrder), free: s4(f), short: s4(short),
      make: isSemi ? s4(made!) : null,
      estCost: input.cost && !isSemi ? n.need.mul(unitCost.get(v) ?? 0).toDecimalPlaces(2).toString() : null,
      usedBy: [...n.by],
    });
    if (input.cost && !isSemi && !(unitCost.get(v) ?? new Decimal(0)).gt(0)) warnings.push(`${n.meta.name} has no cost yet — the estimate leaves it out`);
    if (targetVars.has(v) && !isSemi && short.gt(0)) warnings.push(`${n.meta.name} is both made by this plan and used by it`);
  }
  materials.sort((a, b) => Number(D(b.short).gt(0)) - Number(D(a.short).gt(0)) || a.name.localeCompare(b.name));
  // the plan's money = raw materials + every step's production cost; semi steps' cost is inside the steps that use them,
  // so count raw materials once and production costs once
  let total: Decimal | null = null;
  if (input.cost) {
    total = materials.reduce((a, m) => a.plus(D(m.estCost)), new Decimal(0));
    for (const st of costed) {
      let mat = new Decimal(0);
      for (const i of st.ingredients) mat = mat.plus(D(i.quantity).mul(unitCost.get(i.variationId) ?? 0));
      const primary = st.outputs.find((o) => o.variationId === st.variationId) ?? st.outputs[0]!;
      total = total.plus(st.productionCostType === "percentage" ? mat.mul(D(st.productionCost)).div(100) : st.productionCostType === "per_unit" ? D(st.productionCost).mul(D(primary.quantity)) : D(st.productionCost));
    }
  }
  return { steps: costed, materials, estTotal: total ? total.toDecimalPlaces(2).toString() : null, warnings: [...new Set(warnings)] };
}

/**
 * What can I make? (the reverse): with `qty` of one material, how much of each recipe's outputs, limited by the other
 * ingredients' free stock. `limitedBy` names the ingredient that runs out first (null = the material itself).
 */
export function whatCanIMake(materialVariationId: number, qty: Decimal.Value, recipes: CalcRecipe[], free: Map<number, Decimal.Value>) {
  const out: Array<{ recipeId: number; recipeName: string; multiplier: string; limitedBy: string | null; limitedQty: string | null; outputs: Array<{ variationId: number; productId: number; name: string; unit: string; quantity: string; isPrimary: boolean }> }> = [];
  for (const r of recipes) {
    const own = r.ingredients.find((i) => i.variationId === materialVariationId);
    if (!own) continue;
    let m = D(qty).div(ingredientNeed(own.quantity, own.wastePercent, 1));
    let limitedBy: string | null = null;
    for (const i of r.ingredients) {
      if (i.variationId === materialVariationId) continue;
      const per = ingredientNeed(i.quantity, i.wastePercent, 1);
      if (per.lte(0)) continue;
      const mi = D(free.get(i.variationId)).div(per);
      if (mi.lt(m)) { m = mi; limitedBy = i.name; }
    }
    m = Decimal.max(0, m).toDecimalPlaces(4, Decimal.ROUND_DOWN);
    out.push({
      recipeId: r.id, recipeName: r.name, multiplier: m.toString(), limitedBy,
      limitedQty: limitedBy ? s4(ingredientNeed(own.quantity, own.wastePercent, m)) : null,
      outputs: r.outputs.map((o) => ({ variationId: o.variationId, productId: o.productId, name: o.name, unit: o.unit, quantity: s4(D(o.quantity).mul(m)), isPrimary: o.isPrimary })),
    });
  }
  return out.sort((a, b) => Number(b.multiplier) - Number(a.multiplier));
}
