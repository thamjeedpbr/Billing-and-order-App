import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import { myLocationsSql } from "@/lib/auth/locations";
import { allocateBatchCost } from "./manufacturing-cost";
import { getRecipe, listRecipes } from "./manufacturing";

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();
const nameOf = (p: string, v: string | null) => p + (v && v !== "DEFAULT" ? ` - ${v}` : "");

/** Where a cost comes from: what is in stock now, the last batch that was, the recipe worked out today, or the price on the product. */
export type CostFrom = "stock" | "last" | "recipe" | "price";
type Cost = { cost: Decimal; from: CostFrom } | null;

/**
 * What one unit of each variation costs, in its own stock: the average of the batches in stock (at the shops this user
 * works in), else the last batch there was, else the product's purchase price. Null = nothing says what it costs.
 */
async function ownCosts(session: Session, ids: number[]): Promise<Map<number, Cost>> {
  if (!ids.length) return new Map();
  const rows = await (await getDb()).execute<{ id: number; now: string | null; last: string | null; price: string | null }>(sql`
    select v.id,
      (select sum(l.qty_remaining * l.unit_cost) / nullif(sum(l.qty_remaining), 0) from stock_layers l where l.variation_id = v.id and l.qty_remaining > 0 and ${myLocationsSql(session, "l.location_id")})::text as now,
      (select l.unit_cost from stock_layers l where l.variation_id = v.id and ${myLocationsSql(session, "l.location_id")} order by l.received_at desc, l.id desc limit 1)::text as last,
      v.purchase_price_exc::text as price
    from variations v where v.business_id = ${session.business!.id} and v.id in ${ids}`);
  return new Map(rows.map((r) => {
    const hit = ([["stock", r.now], ["last", r.last], ["price", r.price]] as const).find(([, x]) => D(x).gt(0));
    return [Number(r.id), hit ? { cost: D(hit[1]), from: hit[0] } : null];
  }));
}

type Item = { id: number; product_id: number; pname: string; vname: string; unit: string | null; sell: string; stock_of: number; factor: string; linked: boolean; source_name: string | null; source_product: number | null; source_unit: string | null; for_sale: boolean };
/** Variations with the stock a sale of them really takes: another product's (× factor), the main item's, or their own. */
const items = async (session: Session, where: ReturnType<typeof sql>) => (await (await getDb()).execute<Item>(sql`
  select v.id, v.product_id, p.name as pname, v.name as vname, u.short_name as unit, v.sell_price_exc::text as sell, not p.not_for_selling as for_sale,
    coalesce(sv.id, case when v.base_variation_id is not null and not v.own_stock then v.base_variation_id end, v.id) as stock_of,
    case when sv.id is null then '1' else coalesce(nullif(p.stock_from_factor, 0), 1)::text end as factor, sv.id is not null as linked,
    case when sv.id is not null then sp.name || case when sv.name = 'DEFAULT' then '' else ' - ' || sv.name end end as source_name, sp.id as source_product, su.short_name as source_unit
  from variations v join products p on p.id = v.product_id left join units u on u.id = p.unit_id
    left join variations sv on sv.id = p.stock_from_variation_id and sv.business_id = v.business_id and sv.deleted_at is null
    left join products sp on sp.id = sv.product_id left join units su on su.id = sp.unit_id
  where v.business_id = ${session.business!.id} and v.deleted_at is null and p.deleted_at is null and ${where}
  order by p.name, v.base_variation_id is not null, v.id`)).map((r) => ({ ...r, id: Number(r.id), product_id: Number(r.product_id), stock_of: Number(r.stock_of), source_product: r.source_product == null ? null : Number(r.source_product) }));

const earn = (sell: Decimal, cost: Decimal) => ({ profit: s4(sell.minus(cost)), margin: sell.gt(0) ? sell.minus(cost).div(sell).mul(100).toDecimalPlaces(2).toNumber() : null });

export type RecipeOutputProfit = { productId: number; variationId: number; name: string; unit: string; quantity: string; share: string; isPrimary: boolean;
  /** one unit, before tax */ sell: string; cost: string | null; unitCost: string | null; profit: string | null; margin: number | null; batchSales: string; batchProfit: string | null };
export type RecipeView = {
  id: number; name: string; isActive: boolean; isDefault: boolean; instructions: string | null; printInstructions: boolean; /** the recipe's own switch (lib/make-when-sold.ts) */ makeWhenSold: boolean;
  ingredients: Array<{ productId: number; variationId: number; name: string; unit: string; quantity: string; waste: string; gross: string; unitCost: string | null; cost: string | null }>;
  outputs: RecipeOutputProfit[];
  batch: { materials: string; production: string; cost: string; sales: string | null; profit: string | null; margin: number | null } | null;
  /** materials nothing says the cost of: the recipe's cost is too low until they have one */ noCost: string[];
};

/**
 * What a recipe earns at today's costs and prices (modules/manufacturing.md § Profit of a recipe): materials with their
 * waste + production cost = the batch; the batch split over what it makes by cost share, as a production splits it; and
 * each output's selling price without tax against its part. An estimate: a finished batch keeps its real FIFO cost
 * (product-costing.ts). Costs need manufacturing.recipe.view_cost, profit report.profit_loss too.
 */
export async function recipeView(session: Session, recipeId: number): Promise<RecipeView | null> {
  if (!can(session, "manufacturing.recipe.view")) return null;
  const r = await getRecipe(recipeId, session);
  if (!r) return null;
  const showCost = can(session, "manufacturing.recipe.view_cost"), showProfit = showCost && can(session, "report.profit_loss");
  const ids = r.ingredients.map((i) => i.variationId);
  const info = new Map(showCost && ids.length ? (await items(session, sql`v.id in ${ids}`)).map((x) => [x.id, x]) : []);
  const own = showCost ? await ownCosts(session, [...new Set(ids.map((x) => info.get(x)?.stock_of ?? x))]) : new Map<number, Cost>();
  const noCost: string[] = [];
  let materials = D(0);
  const ingredients = r.ingredients.map((i) => {
    const name = nameOf(i.productName, i.variationName), gross = D(i.quantity).mul(D(i.wastePercent).div(100).plus(1)), x = info.get(i.variationId), c = own.get(x?.stock_of ?? i.variationId);
    if (showCost && !c) noCost.push(name);
    const unit = D(c?.cost).mul(x?.factor ?? 1), cost = unit.mul(gross);
    materials = materials.plus(cost);
    return { productId: i.productId, variationId: i.variationId, name, unit: i.unit ?? "", quantity: s4(D(i.quantity)), waste: s4(D(i.wastePercent)), gross: s4(gross), unitCost: showCost && c ? s4(unit) : null, cost: showCost && c ? s4(cost) : null };
  });
  const primary = r.outputs.find((o) => o.isPrimary) ?? r.outputs[0];
  const pc = D(r.productionCost), production = r.productionCostType === "percentage" ? materials.mul(pc).div(100) : r.productionCostType === "per_unit" ? pc.mul(primary?.quantity ?? 1) : pc;
  const cost = materials.plus(production), parts = allocateBatchCost(r.outputs.map((o) => ({ costSharePercent: o.costSharePercent, isPrimary: o.isPrimary, quantity: o.quantity })), cost);
  const outputs = r.outputs.map((o, i): RecipeOutputProfit => {
    const q = D(o.quantity), unit = q.gt(0) ? parts[i]!.div(q) : D(0), sell = D(o.sellPriceExc), e = earn(sell, unit), priced = showProfit && sell.gt(0);
    return { productId: o.productId, variationId: o.variationId, name: nameOf(o.productName, o.variationName), unit: o.unit ?? "", quantity: s4(q), share: s4(D(o.costSharePercent)), isPrimary: o.isPrimary,
      sell: s4(sell), cost: showCost ? s4(parts[i]!) : null, unitCost: showCost ? s4(unit) : null, profit: priced ? e.profit : null, margin: priced ? e.margin : null,
      batchSales: s4(sell.mul(q)), batchProfit: showProfit ? s4(sell.mul(q).minus(parts[i]!)) : null };
  });
  const sales = outputs.reduce((a, o) => a.plus(o.batchSales), D(0)), all = earn(sales, cost);
  return {
    id: r.id, name: r.name, isActive: r.isActive, isDefault: r.outputs.some((o) => o.isDefaultForVariation), instructions: r.instructions, printInstructions: r.printInstructions, makeWhenSold: r.makeWhenSold, ingredients, outputs, noCost,
    batch: showCost ? { materials: s4(materials), production: s4(production), cost: s4(cost), sales: showProfit ? s4(sales) : null, profit: showProfit ? all.profit : null, margin: showProfit ? all.margin : null } : null,
  };
}

/** Every recipe that makes this product, the one it uses first. */
export async function productRecipes(session: Session, productId: number): Promise<RecipeView[]> {
  if (!can(session, "manufacturing.recipe.view")) return [];
  const list = await Promise.all((await listRecipes(session, { productId })).map((r) => recipeView(session, r.id)));
  const rank = (r: RecipeView) => { const mine = r.outputs.filter((o) => o.productId === productId); return (r.isActive ? 0 : 4) + (r.isDefault ? 0 : 2) + (mine.some((o) => o.isPrimary) ? 0 : 1); };
  return list.filter((r): r is RecipeView => !!r).sort((a, b) => rank(a) - rank(b) || a.id - b.id);
}

export type SaleProfit = { variationId: number; productId: number; name: string; unit: string; sell: string; cost: string | null; from: CostFrom | null; profit: string | null; margin: number | null;
  /** a cut / prepared item: what one of it takes from which product */ takes: { name: string; productId: number; quantity: string; unit: string; unitCost: string | null } | null };

/**
 * What selling one of it earns now: the price without tax − the cost of the stock it takes. A product that takes its
 * stock from another ("stock comes from") costs factor × that product; with no batch yet, a made product costs what its
 * recipe says. `own` = this product's sizes and variants, `others` = the products that take their stock from it.
 */
export async function saleProfit(session: Session, productId: number, recipes?: RecipeView[]): Promise<{ own: SaleProfit[]; others: SaleProfit[] } | null> {
  if (!can(session, "product.view_purchase_price") || !can(session, "report.profit_loss")) return null;
  const rows = await items(session, sql`(p.id = ${productId} or p.stock_from_variation_id in (select x.id from variations x where x.product_id = ${productId} and x.business_id = ${session.business!.id}))`);
  const stock = [...new Set(rows.map((r) => r.stock_of))], costs = await ownCosts(session, stock);
  // made in house and nothing of it in stock: today's recipe says more than an old batch or a typed price
  const need = stock.filter((v) => costs.get(v)?.from !== "stock");
  const makers = need.length ? recipes ?? await productRecipes(session, rows.find((r) => r.product_id === productId)?.source_product ?? productId) : [];
  for (const v of need) {
    const o = makers.filter((r) => r.isActive && !r.noCost.length).flatMap((r) => r.outputs).find((x) => x.variationId === v);
    if (o?.unitCost && D(o.unitCost).gt(0)) costs.set(v, { cost: D(o.unitCost), from: "recipe" });
  }
  const line = (r: Item & { id: number }): SaleProfit => {
    const c = costs.get(r.stock_of) ?? null, sell = D(r.sell), cost = c ? c.cost.mul(r.factor) : null, e = cost && sell.gt(0) ? earn(sell, cost) : null;
    return { variationId: r.id, productId: r.product_id, name: nameOf(r.pname, r.vname), unit: r.unit ?? "", sell: s4(sell), cost: cost ? s4(cost) : null, from: c?.from ?? null, profit: e?.profit ?? null, margin: e?.margin ?? null,
      takes: r.linked && r.source_product ? { name: r.source_name ?? "", productId: r.source_product, quantity: s4(D(r.factor)), unit: r.source_unit ?? "", unitCost: c ? s4(c.cost) : null } : null };
  };
  return { own: rows.filter((r) => r.product_id === productId).map(line), others: rows.filter((r) => r.product_id !== productId).map(line) };
}
