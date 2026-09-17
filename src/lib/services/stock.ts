import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Db } from "@/lib/db/client";

/** Either the pool or a transaction handle — every engine call runs inside the document's transaction. */
export type Tx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];
import { AppError } from "@/lib/errors";

/**
 * docs/03 §6 + modules/inventory.md §Stock engine.
 * Append-only movements, cached levels (row-locked), FIFO/FEFO cost layers, allocations frozen for COGS.
 * Every function takes the caller's transaction (`tx`) so a document and its stock effect commit together.
 */
export type MoveType = "purchase" | "purchase_return" | "sale" | "sale_return" | "adjustment_in" | "adjustment_out" | "transfer_in" | "transfer_out" | "opening" | "production_in" | "production_out";
export type Batch = { lotNumber?: string | null; mfgDate?: string | null; expiryDate?: string | null };
type Common = { businessId: number; locationId: number; variationId: number; productId: number; documentId: number; documentLineId: number; movedAt: Date; createdBy: number };

const D = (v: string | number | Decimal | null | undefined) => new Decimal(v ?? 0);
const s4 = (v: Decimal) => v.toDecimalPlaces(4).toString();
const ts = (d: Date) => d.toISOString();

async function bumpLevel(tx: Tx, m: Common, delta: Decimal) {
  await tx.execute(sql`insert into stock_levels (variation_id, location_id, product_id, qty_on_hand, updated_at)
    values (${m.variationId}, ${m.locationId}, ${m.productId}, ${s4(delta)}, now())
    on conflict (variation_id, location_id) do update set qty_on_hand = stock_levels.qty_on_hand + ${s4(delta)}, updated_at = now()`);
}

/** Stock IN: creates the movement and a new cost layer (= the batch). Returns the layer id. */
export async function receiveStock(tx: Tx, m: Common & { type: Extract<MoveType, "purchase" | "sale_return" | "adjustment_in" | "transfer_in" | "opening" | "production_in">; qty: string | number; unitCost: string | number; batch?: Batch; receivedAt?: Date }) {
  const qty = D(m.qty); if (qty.lte(0)) throw new AppError("Quantity must be positive");
  const cost = D(m.unitCost); if (cost.lt(0)) throw new AppError("Cost cannot be negative");
  await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
    values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.type}, ${s4(qty)}, ${s4(cost)}, ${m.documentId}, ${m.documentLineId}, ${ts(m.movedAt)}, ${m.createdBy})`);
  const rows = await tx.execute<{ id: number }>(sql`insert into stock_layers (business_id, location_id, variation_id, product_id, source_line_id, source_document_id, received_at, unit_cost, qty_in, qty_remaining, lot_number, mfg_date, expiry_date)
    values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.documentLineId}, ${m.documentId}, ${ts(m.receivedAt ?? m.movedAt)}, ${s4(cost)}, ${s4(qty)}, ${s4(qty)}, ${m.batch?.lotNumber ?? null}, ${m.batch?.mfgDate ?? null}, ${m.batch?.expiryDate ?? null}) returning id`);
  // Negative-stock billing (settings.pos.allow_overselling): units sold before this receipt were never allocated to a
  // layer, so the backlog is taken out of this batch straight away — Σ layer qty_remaining stays equal to the level
  // and the next sale allocates from what is really left. The allocation is pinned to the receiving line itself.
  const lvl = await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${m.variationId} and location_id = ${m.locationId} for update`);
  const backlog = Decimal.min(D(lvl[0]?.q).neg(), qty);
  if (backlog.gt(0)) {
    await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - ${s4(backlog)} where id = ${rows[0]!.id}`);
    await tx.execute(sql`insert into stock_layer_allocations (layer_id, document_line_id, quantity, unit_cost) values (${rows[0]!.id}, ${m.documentLineId}, ${s4(backlog)}, ${s4(cost)})`);
  }
  await bumpLevel(tx, m, qty);
  return Number(rows[0]!.id);
}

/**
 * Stock OUT: allocates from layers FIFO (or FEFO when any candidate has an expiry), freezing cost per allocation.
 * `layerId` forces a manual batch pick. Throws STOCK error when insufficient unless `allowNegative`.
 * Returns the weighted unit cost of what was consumed.
 */
export async function issueStock(tx: Tx, m: Common & { type: Extract<MoveType, "sale" | "purchase_return" | "adjustment_out" | "transfer_out" | "production_out">; qty: string | number; layerId?: number | null; allowNegative?: boolean; skipExpired?: boolean }) {
  let need = D(m.qty); if (need.lte(0)) throw new AppError("Quantity must be positive");
  const layers = await tx.execute<{ id: number; qty_remaining: string; unit_cost: string; expiry_date: string | null }>(sql`
    select id, qty_remaining, unit_cost, expiry_date from stock_layers
    where variation_id = ${m.variationId} and location_id = ${m.locationId} and qty_remaining > 0 and not not_resalable
      ${m.layerId ? sql`and id = ${m.layerId}` : sql``}
      ${m.skipExpired ? sql`and (expiry_date is null or expiry_date >= current_date)` : sql``}
    order by (expiry_date is null), expiry_date, received_at, id
    for update`);
  let costSum = new Decimal(0), taken = new Decimal(0);
  for (const l of layers) {
    if (need.lte(0)) break;
    const take = Decimal.min(need, D(l.qty_remaining));
    await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - ${s4(take)} where id = ${l.id}`);
    await tx.execute(sql`insert into stock_layer_allocations (layer_id, document_line_id, quantity, unit_cost) values (${l.id}, ${m.documentLineId}, ${s4(take)}, ${l.unit_cost})`);
    costSum = costSum.plus(take.mul(l.unit_cost)); taken = taken.plus(take); need = need.minus(take);
  }
  if (need.gt(0)) {
    if (!m.allowNegative) throw new AppError(`Insufficient stock: short by ${s4(need)}`, undefined, "STOCK");
    // Negative stock: cost the shortfall at the last known cost so COGS stays sane; no allocation row.
    const last = await tx.execute<{ unit_cost: string }>(sql`select unit_cost from stock_layers where variation_id = ${m.variationId} order by received_at desc limit 1`);
    costSum = costSum.plus(need.mul(last[0]?.unit_cost ?? 0)); taken = taken.plus(need);
  }
  const unitCost = taken.gt(0) ? costSum.div(taken) : new Decimal(0);
  await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
    values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.type}, ${s4(D(m.qty).neg())}, ${s4(unitCost)}, ${m.documentId}, ${m.documentLineId}, ${ts(m.movedAt)}, ${m.createdBy})`);
  await bumpLevel(tx, m, D(m.qty).neg());
  return { unitCost: s4(unitCost), totalCost: s4(costSum) };
}

/**
 * Undo every stock effect of a document (cancel / revert to ordered).
 * Inbound layers must be unconsumed; outbound allocations are handed back to their layers.
 */
export async function reverseDocumentStock(tx: Tx, documentId: number, opts: { businessId: number; createdBy: number; at?: Date }) {
  const layers = await tx.execute<{ id: number; qty_in: string; qty_remaining: string; variation_id: number; location_id: number; product_id: number; lot_number: string | null }>(sql`select id, qty_in, qty_remaining, variation_id, location_id, product_id, lot_number from stock_layers where source_document_id = ${documentId} for update`);
  for (const l of layers) {
    if (D(l.qty_remaining).lt(D(l.qty_in))) throw new AppError(`Batch ${l.lot_number ?? "#" + l.id} is already partly used — cannot reverse`, undefined, "STOCK");
  }
  const allocs = await tx.execute<{ id: number; layer_id: number; quantity: string; document_line_id: number }>(sql`
    select a.id, a.layer_id, a.quantity, a.document_line_id from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id where dl.document_id = ${documentId} for update`);
  for (const a of allocs) {
    await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining + ${a.quantity} where id = ${a.layer_id}`);
    await tx.execute(sql`delete from stock_layer_allocations where id = ${a.id}`);
  }
  // Opposite movements + level fix-ups, then drop the inbound layers.
  const moves = await tx.execute<{ variation_id: number; location_id: number; product_id: number; type: string; quantity: string; unit_cost: string | null; document_line_id: number }>(sql`select variation_id, location_id, product_id, type, quantity, unit_cost, document_line_id from stock_movements where document_id = ${documentId}`);
  for (const mv of moves) {
    const q = D(mv.quantity).neg();
    await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
      values (${opts.businessId}, ${mv.location_id}, ${mv.variation_id}, ${mv.product_id}, ${mv.type}, ${s4(q)}, ${mv.unit_cost}, ${documentId}, ${mv.document_line_id}, ${ts(opts.at ?? new Date())}, ${opts.createdBy})`);
    await bumpLevel(tx, { businessId: opts.businessId, locationId: mv.location_id, variationId: mv.variation_id, productId: mv.product_id, documentId, documentLineId: mv.document_line_id, movedAt: new Date(), createdBy: opts.createdBy }, q);
  }
  await tx.execute(sql`delete from stock_layers where source_document_id = ${documentId}`);
}

/** Available batches (layers with stock) for a variation at a location, FEFO/FIFO order. */
export async function availableLayers(db: Tx, variationId: number, locationId: number) {
  return db.execute<{ id: number; lot_number: string | null; expiry_date: string | null; mfg_date: string | null; qty_remaining: string; unit_cost: string; received_at: string }>(sql`
    select id, lot_number, expiry_date, mfg_date, qty_remaining, unit_cost, received_at from stock_layers
    where variation_id = ${variationId} and location_id = ${locationId} and qty_remaining > 0
    order by (expiry_date is null), expiry_date, received_at, id`);
}

/** Nightly drift check: recompute levels from movements (docs/03 §6). Returns rows that differed. */
export async function recomputeLevels(db: Tx, businessId: number) {
  return db.execute<{ variation_id: number; location_id: number; cached: string; actual: string }>(sql`
    with actual as (select variation_id, location_id, product_id, sum(quantity) q from stock_movements where business_id = ${businessId} group by 1,2,3)
    , upd as (update stock_levels l set qty_on_hand = a.q, updated_at = now() from actual a where a.variation_id = l.variation_id and a.location_id = l.location_id and l.qty_on_hand <> a.q returning l.variation_id, l.location_id, a.q actual, l.qty_on_hand cached)
    select * from upd`);
}

/** Batch numbers consumed by an out-line (comma-joined) — for showing on adjustment/transfer/sale lines. */
export async function lotsForLine(tx: Tx, documentLineId: number) {
  const rows = await tx.execute<{ lot: string | null; expiry: string | null }>(sql`select distinct sl.lot_number lot, sl.expiry_date expiry from stock_layer_allocations a join stock_layers sl on sl.id = a.layer_id where a.document_line_id = ${documentLineId} order by 1`);
  return { lotNumber: rows.map((r) => r.lot).filter(Boolean).join(", ") || null, expiryDate: rows.length === 1 ? rows[0]!.expiry : null };
}
