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
export async function issueStock(tx: Tx, m: Common & { type: Extract<MoveType, "sale" | "purchase_return" | "adjustment_out" | "transfer_out" | "production_out">; qty: string | number; layerId?: number | null; /** restrict to these batches (e.g. every receipt layer of a purchase line) */ layerIds?: number[]; allowNegative?: boolean; skipExpired?: boolean }) {
  let need = D(m.qty); if (need.lte(0)) throw new AppError("Quantity must be positive");
  const layers = await tx.execute<{ id: number; qty_remaining: string; unit_cost: string; expiry_date: string | null }>(sql`
    select id, qty_remaining, unit_cost, expiry_date from stock_layers
    where business_id = ${m.businessId} and variation_id = ${m.variationId} and location_id = ${m.locationId} and qty_remaining > 0 and not not_resalable
      ${m.layerId ? sql`and id = ${m.layerId}` : sql``}
      ${m.layerIds?.length ? sql`and id in ${m.layerIds}` : sql``}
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
    const last = await tx.execute<{ unit_cost: string }>(sql`select unit_cost from stock_layers where business_id = ${m.businessId} and variation_id = ${m.variationId} order by received_at desc limit 1`);
    costSum = costSum.plus(need.mul(last[0]?.unit_cost ?? 0)); taken = taken.plus(need);
  }
  const unitCost = taken.gt(0) ? costSum.div(taken) : new Decimal(0);
  await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
    values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.type}, ${s4(D(m.qty).neg())}, ${s4(unitCost)}, ${m.documentId}, ${m.documentLineId}, ${ts(m.movedAt)}, ${m.createdBy})`);
  await bumpLevel(tx, m, D(m.qty).neg());
  return { unitCost: s4(unitCost), totalCost: s4(costSum) };
}

/**
 * Where a sold line's stock really lives (docs/15): a cut / prepared product draws `factor` × qty from its raw product's
 * variation; any other stock-tracked product from itself. null = the line moves no stock.
 */
export type StockTarget = { variationId: number; productId: number; factor: Decimal; name: string; /** false = the stock lives on another product (cut to order) */ own: boolean };
export async function stockTargetsFor(tx: Tx, businessId: number, variationIds: number[]) {
  const out = new Map<number, StockTarget | null>();
  if (!variationIds.length) return out;
  const rows = await tx.execute<{ id: number; product_id: number; manage_stock: boolean; src_var: number | null; src_product: number | null; src_managed: boolean | null; src_name: string | null; own_name: string; factor: string }>(sql`
    select v.id, v.product_id, p.manage_stock, sv.id as src_var, sv.product_id as src_product, sp.manage_stock as src_managed, sp.name as src_name, p.name as own_name, p.stock_from_factor as factor
    from variations v join products p on p.id = v.product_id
    left join variations sv on sv.id = p.stock_from_variation_id and sv.business_id = v.business_id and sv.deleted_at is null
    left join products sp on sp.id = sv.product_id
    where v.business_id = ${businessId} and v.id in ${[...new Set(variationIds)]}`);
  for (const r of rows) {
    if (r.src_var && r.src_managed) out.set(Number(r.id), { variationId: Number(r.src_var), productId: Number(r.src_product), factor: D(r.factor).gt(0) ? D(r.factor) : new Decimal(1), name: r.src_name ?? "", own: false });
    else if (r.manage_stock) out.set(Number(r.id), { variationId: Number(r.id), productId: Number(r.product_id), factor: new Decimal(1), name: r.own_name, own: true });
    else out.set(Number(r.id), null);
  }
  return out;
}

/**
 * Sale return (returns.md §4, docs/06 §4): units go back into the batches they were sold from — last consumed first —
 * at the cost they left with, so FIFO/expiry order and stock value stay true. `qty_returned` on the allocation records
 * it. Units the sale never had a batch for (sold below zero) come back as a new batch at the sold line's cost.
 * Returns the weighted unit cost of what came back.
 */
export async function returnStock(tx: Tx, m: Common & { soldLineId: number; qty: string | number; fallbackCost: string | number }) {
  let need = D(m.qty); if (need.lte(0)) throw new AppError("Quantity must be positive");
  const allocs = await tx.execute<{ id: number; layer_id: number; open: string; unit_cost: string }>(sql`
    select a.id, a.layer_id, a.quantity - a.qty_returned as open, a.unit_cost from stock_layer_allocations a
    where a.document_line_id = ${m.soldLineId} and a.quantity - a.qty_returned > 0 order by a.id desc for update`);
  let costSum = new Decimal(0), restored = new Decimal(0);
  for (const a of allocs) {
    if (need.lte(0)) break;
    const take = Decimal.min(need, D(a.open));
    await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining + ${s4(take)} where id = ${a.layer_id}`);
    await tx.execute(sql`update stock_layer_allocations set qty_returned = qty_returned + ${s4(take)} where id = ${a.id}`);
    costSum = costSum.plus(take.mul(a.unit_cost)); restored = restored.plus(take); need = need.minus(take);
  }
  if (restored.gt(0)) {
    await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
      values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, 'sale_return', ${s4(restored)}, ${s4(costSum.div(restored))}, ${m.documentId}, ${m.documentLineId}, ${ts(m.movedAt)}, ${m.createdBy})`);
    await bumpLevel(tx, m, restored);
  }
  if (need.gt(0)) { // no batch to go back to: receiveStock makes one (and settles any negative backlog first)
    await receiveStock(tx, { ...m, type: "sale_return", qty: s4(need), unitCost: m.fallbackCost });
    costSum = costSum.plus(need.mul(m.fallbackCost));
  }
  return { unitCost: s4(costSum.div(D(m.qty))) };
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
    select a.id, a.layer_id, a.quantity - a.qty_returned as quantity, a.document_line_id from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id where dl.document_id = ${documentId} for update`);
  for (const a of allocs) {
    await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining + ${a.quantity} where id = ${a.layer_id}`);
    await tx.execute(sql`delete from stock_layer_allocations where id = ${a.id}`);
  }
  // Opposite movements + level fix-ups, then drop the inbound layers. Only what is still in effect is undone: a document
  // reversed before (an edited sale, a purchase whose receipt was reverted and received again) already carries opposite
  // pairs; netting per line / cost skips them — undoing them again would open a gap that the layer fix-up below would
  // fill with phantom stock.
  // Lines merged in from another invoice (sale-merge-post.ts) keep their movements under that invoice's id — the ledger
  // is append-only — so they are found through the line. The opposite row is filed under the same document id as the
  // row it undoes, so the pair still nets to zero if the line later moves on again (an edit parks it on a revision).
  const moves = await tx.execute<{ document_id: number; variation_id: number; location_id: number; product_id: number; type: string; quantity: string; unit_cost: string | null; document_line_id: number }>(sql`
    select document_id, variation_id, location_id, product_id, type, sum(quantity) as quantity, unit_cost, document_line_id from stock_movements
    where document_id = ${documentId} or document_line_id in (select id from document_lines where document_id = ${documentId})
    group by document_id, variation_id, location_id, product_id, type, unit_cost, document_line_id having sum(quantity) <> 0`);
  for (const mv of moves) {
    const q = D(mv.quantity).neg();
    await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
      values (${opts.businessId}, ${mv.location_id}, ${mv.variation_id}, ${mv.product_id}, ${mv.type}, ${s4(q)}, ${mv.unit_cost}, ${mv.document_id}, ${mv.document_line_id}, ${ts(opts.at ?? new Date())}, ${opts.createdBy})`);
    await bumpLevel(tx, { businessId: opts.businessId, locationId: mv.location_id, variationId: mv.variation_id, productId: mv.product_id, documentId: mv.document_id, documentLineId: mv.document_line_id, movedAt: new Date(), createdBy: opts.createdBy }, q);
    // An oversold issue had no allocation to hand back (a later receipt absorbed the backlog). Units coming back that no
    // layer holds get a layer of their own at the cost they left with, so Σ qty_remaining keeps matching the level.
    if (q.gt(0)) {
      const [st] = await tx.execute<{ lvl: string; layers: string }>(sql`select
        coalesce((select qty_on_hand from stock_levels where variation_id = ${mv.variation_id} and location_id = ${mv.location_id}), 0) as lvl,
        coalesce((select sum(qty_remaining) from stock_layers where business_id = ${opts.businessId} and variation_id = ${mv.variation_id} and location_id = ${mv.location_id}), 0) as layers`);
      const missing = Decimal.min(D(st?.lvl).minus(D(st?.layers)), q);
      if (missing.gt(0)) await tx.execute(sql`insert into stock_layers (business_id, location_id, variation_id, product_id, received_at, unit_cost, qty_in, qty_remaining)
        values (${opts.businessId}, ${mv.location_id}, ${mv.variation_id}, ${mv.product_id}, ${ts(opts.at ?? new Date())}, ${mv.unit_cost ?? "0"}, ${s4(missing)}, ${s4(missing)})`);
    }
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
