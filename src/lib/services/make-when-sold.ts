import Decimal from "decimal.js";
import { and, desc, eq, sql } from "drizzle-orm";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import type { Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { makesWhenSold } from "@/lib/make-when-sold";
import { allocateBatchCost } from "./manufacturing-cost";
import { holdNumbers, nextNumber } from "./numbering";
import { issueStock, lockPair, receiveStock, reverseDocumentStock, stockTargetsFor, type Tx } from "./stock";

/**
 * modules/manufacturing.md § Made when sold. A bill that sells more of a made product than is in stock makes the missing
 * quantity first, in the bill's own transaction: a production that takes the recipe's ingredients out at their batch
 * cost and puts exactly that quantity in, filed under the bill (parent_id, meta.madeForSale). The sale then takes it at
 * that cost, so profit is right at once. Cancelling or editing the bill undoes it (unmakeForSale).
 *
 * Only a recipe's main product is made this way: selling a by-product must not put its main product into stock.
 */
const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();
/** An ingredient with a "made when sold" recipe of its own (a gravy) is made too, this many recipes deep. */
const MAX_DEPTH = 6;

type Recipe = { id: number; variation_id: number; name: string; product: string; cost_allocation: string; pct: string; pc: string; out_qty: string };
type Ctx = {
  tx: Tx; bid: number; userId: number; fyStartMonth: number; sale: { id: number; locationId: number; at: Date }; allowNegative: boolean;
  /** what the bill's own lines take, per stock item: an ingredient can't use those units */
  reserved: Map<number, Decimal>;
  /** the ingredients taken: the bill warns about the ones now below zero */
  used: Map<number, string>;
};

/** The recipe each item is made by when it is sold: its default one; none when that is switched off for this, or makes it as a by-product. */
async function recipesFor(c: Ctx, variationIds: number[]): Promise<Map<number, Recipe>> {
  if (!variationIds.length) return new Map();
  const rows = await c.tx.execute<Recipe & { use: boolean }>(sql`
    select distinct on (ro.variation_id) ro.variation_id, r.id, r.name, p.name as product, r.cost_allocation, r.production_cost_type as pct, r.production_cost::text as pc, ro.quantity::text as out_qty,
      (r.make_when_sold and ro.is_primary and ro.quantity > 0 and p.manage_stock and not p.enable_serial_numbers) as use
    from recipe_outputs ro
      join recipes r on r.id = ro.recipe_id and r.business_id = ${c.bid} and r.is_active and r.deleted_at is null
      join products p on p.id = ro.product_id
    where ro.variation_id in ${variationIds}
    order by ro.variation_id, ro.is_default_for_variation desc, ro.is_primary desc, r.id`);
  return new Map(rows.filter((r) => r.use).map((r) => [Number(r.variation_id), { ...r, id: Number(r.id), variation_id: Number(r.variation_id) }]));
}

/** Makes what is missing of each item. `direct` = the bill's own lines, whose units are already kept aside in `reserved`. */
async function cover(c: Ctx, needs: Map<number, Decimal>, depth: number, path: number[], direct: boolean) {
  if (depth > MAX_DEPTH) return;
  const recipes = await recipesFor(c, [...needs.keys()].filter((v) => !path.includes(v)));
  for (const v of [...recipes.keys()].sort((a, b) => a - b)) {
    const r = recipes.get(v)!, need = needs.get(v)!;
    const [p] = await c.tx.execute<{ product_id: number }>(sql`select product_id from variations where id = ${v}`);
    await lockPair(c.tx, { variationId: v, locationId: c.sale.locationId, productId: Number(p!.product_id) });
    // the units issueStock would sell: resalable and in date
    const [st] = await c.tx.execute<{ q: string }>(sql`select coalesce(sum(qty_remaining), 0)::text as q from stock_layers
      where business_id = ${c.bid} and variation_id = ${v} and location_id = ${c.sale.locationId} and qty_remaining > 0 and not not_resalable and (expiry_date is null or expiry_date >= current_date)`);
    const free = Decimal.max(D(st?.q).minus(direct ? 0 : c.reserved.get(v) ?? 0), 0);
    const short = need.minus(free).toDecimalPlaces(4);
    if (short.gt(0)) await make(c, r, short, depth, [...path, v]);
  }
}

async function make(c: Ctx, r: Recipe, qty: Decimal, depth: number, path: number[]) {
  const { tx, bid, sale } = c, times = qty.div(r.out_qty);
  const outs = (await tx.execute<{ variation_id: number; product_id: number; quantity: string; share: string; is_primary: boolean }>(sql`
    select variation_id, product_id, quantity::text, cost_share_percent::text as share, is_primary from recipe_outputs where recipe_id = ${r.id} order by is_primary desc, sort_order, id`))
    .map((o) => ({ variationId: Number(o.variation_id), productId: Number(o.product_id), costSharePercent: o.share, isPrimary: o.is_primary, quantity: Number(o.variation_id) === r.variation_id ? s4(qty) : s4(times.mul(o.quantity)) }))
    .filter((o) => D(o.quantity).gt(0));
  // one line per ingredient: two groups of a recipe may both use onions
  const ings = (await tx.execute<{ variation_id: number; product_id: number; name: string; gross: string }>(sql`
    select ri.variation_id, v.product_id, p.name, sum(ri.quantity * (1 + ri.waste_percent / 100))::text as gross
      from recipe_ingredients ri join variations v on v.id = ri.variation_id join products p on p.id = v.product_id
     where ri.recipe_id = ${r.id} group by ri.variation_id, v.product_id, p.name order by min(ri.sort_order), ri.variation_id`))
    .map((i) => ({ variationId: Number(i.variation_id), productId: Number(i.product_id), name: i.name, quantity: times.mul(i.gross).toDecimalPlaces(4) })).filter((i) => i.quantity.gt(0));
  const targets = await stockTargetsFor(tx, bid, ings.map((i) => i.variationId));
  const draws = new Map<number, Decimal>();
  for (const i of ings) { const t = targets.get(i.variationId); if (t) draws.set(t.variationId, D(draws.get(t.variationId)).plus(i.quantity.mul(t.factor))); }
  await cover(c, draws, depth + 1, path, false);

  const docNo = await nextNumber(tx as never, { businessId: bid, locationId: sale.locationId, docType: "production", fyStartMonth: c.fyStartMonth });
  const [doc] = await tx.insert(s.documents).values({
    publicId: ulid(), businessId: bid, locationId: sale.locationId, type: "production", status: "final", docNo, docDate: sale.at, finalisedAt: sale.at, parentId: sale.id, createdBy: c.userId,
    meta: { madeForSale: true, recipeId: r.id, recipeName: r.name, batchMultiplier: times.toDecimalPlaces(6).toNumber(), productionCostType: r.pct, productionCost: Number(r.pc), costAllocation: r.cost_allocation, primaryVariationId: r.variation_id, recordCostExpense: false },
  }).returning({ id: s.documents.id });
  const rows = await tx.insert(s.documentLines).values([
    ...outs.map((o, n) => ({ documentId: doc!.id, lineNo: n + 1, productId: o.productId, variationId: o.variationId, quantity: o.quantity, expectedQty: o.quantity, costSharePercent: o.costSharePercent, isOutput: true })),
    ...ings.map((i, n) => ({ documentId: doc!.id, lineNo: outs.length + n + 1, productId: i.productId, variationId: i.variationId, quantity: s4(i.quantity), isOutput: false })),
  ]).returning({ id: s.documentLines.id, lineNo: s.documentLines.lineNo });
  const lineId = (n: number) => rows.find((x) => x.lineNo === n)!.id;

  // what an ingredient never bought is worth: the purchase price on the product (issueStock has no batch to go by)
  const prices = draws.size ? new Map((await tx.execute<{ id: number; price: string }>(sql`select id, purchase_price_exc::text as price from variations where id in ${[...draws.keys()]}`)).map((x) => [Number(x.id), x.price])) : new Map<number, string>();
  let materials = D(0);
  for (const [n, i] of ings.entries()) {
    const t = targets.get(i.variationId); if (!t) continue; // stock tracking was switched off since: nothing to take
    const draw = i.quantity.mul(t.factor).toDecimalPlaces(4); if (draw.lte(0)) continue;
    const move = await issueStock(tx, { businessId: bid, locationId: sale.locationId, variationId: t.variationId, productId: t.productId, documentId: doc!.id, documentLineId: lineId(outs.length + n + 1),
      type: "production_out", qty: s4(draw), movedAt: sale.at, createdBy: c.userId, allowNegative: c.allowNegative, costIfNone: prices.get(t.variationId) }).catch((e: unknown) => {
      if (e instanceof AppError && e.code === "STOCK") throw new AppError(`${r.product} can't be made: ${t.own ? i.name : `${i.name} (from ${t.name})`}. ${e.message}`, undefined, "STOCK");
      throw e;
    });
    c.used.set(t.variationId, t.name);
    materials = materials.plus(move.totalCost);
    const rate = s4(D(move.totalCost).div(i.quantity));
    await tx.update(s.documentLines).set({ unitPriceExc: rate, unitPriceInc: rate, lineTotal: move.totalCost }).where(eq(s.documentLines.id, lineId(outs.length + n + 1)));
  }
  // labour / power in the recipe is for a whole batch: this part of it
  const extra = r.pct === "percentage" ? materials.mul(r.pc).div(100) : r.pct === "per_unit" ? D(r.pc).mul(qty) : D(r.pc).mul(times);
  const cost = materials.plus(extra).toDecimalPlaces(4), parts = allocateBatchCost(outs, cost);
  for (const [n, o] of outs.entries()) {
    const unit = s4(parts[n]!.div(o.quantity));
    await receiveStock(tx, { businessId: bid, locationId: sale.locationId, variationId: o.variationId, productId: o.productId, documentId: doc!.id, documentLineId: lineId(n + 1), type: "production_in", qty: o.quantity, unitCost: unit, movedAt: sale.at, createdBy: c.userId });
    await tx.update(s.documentLines).set({ unitPriceExc: unit, unitPriceInc: unit, lineTotal: s4(parts[n]!) }).where(eq(s.documentLines.id, lineId(n + 1)));
  }
  await tx.update(s.documents).set({ subtotal: s4(cost), grandTotal: s4(cost) }).where(eq(s.documents.id, doc!.id));
}

/** Batch numbers before any stock, the order saveProduction takes them in: a batch entered while a dish is billed must not deadlock. */
export async function holdBatchNumbers(tx: Tx, session: Session, locationId: number) {
  if (makesWhenSold(session.business!)) await holdNumbers(tx as never, { businessId: session.business!.id, locationId, docType: "production" });
}

/**
 * Before a bill's lines take their stock: `needs` = what they will take, per stock item. Returns the ingredients used
 * (variation → name). Nothing happens unless the business switched it on.
 */
export async function makeForSale(tx: Tx, session: Session, sale: Ctx["sale"], needs: Map<number, Decimal>, allowNegative: boolean): Promise<Map<number, string>> {
  const used = new Map<number, string>(), b = session.business!;
  if (!needs.size || !makesWhenSold(b)) return used;
  const c: Ctx = { tx, bid: b.id, userId: session.user.id, fyStartMonth: b.fyStartMonth ?? 4, sale, allowNegative, reserved: needs, used };
  if (!(await recipesFor(c, [...needs.keys()])).size) return used;
  await holdBatchNumbers(tx, session, sale.locationId);
  await cover(c, needs, 0, [], true);
  return used;
}

/**
 * After a bill's stock was put back (cancelled, or about to be billed again by an edit): what was made for it is undone,
 * the ingredients go back. Latest first: a dish before the gravy made for it. A batch something else has used since (its
 * by-product was sold, it covered older sales) stays as it is, and what the bill gave back stays in stock.
 */
export async function unmakeForSale(tx: Tx, session: Session, saleId: number, reason: string) {
  const bid = session.business!.id;
  const made = await tx.select({ id: s.documents.id }).from(s.documents)
    .where(and(eq(s.documents.businessId, bid), eq(s.documents.type, "production"), eq(s.documents.parentId, saleId), eq(s.documents.status, "final"), sql`${s.documents.meta} ->> 'madeForSale' = 'true'`)).orderBy(desc(s.documents.id)).for("update");
  for (const m of made) {
    const layers = await tx.execute<{ whole: boolean }>(sql`select qty_remaining >= qty_in as whole from stock_layers where source_document_id = ${m.id} for update`);
    if (layers.some((l) => !l.whole)) continue;
    await reverseDocumentStock(tx, m.id, { businessId: bid, createdBy: session.user.id });
    await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: reason, updatedAt: new Date() }).where(eq(s.documents.id, m.id));
  }
}
