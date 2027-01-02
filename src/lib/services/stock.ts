import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Db } from "@/lib/db/client";

/** Either the pool or a transaction handle — every engine call runs inside the document's transaction. */
export type Tx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];
import { AppError } from "@/lib/errors";
import { duplicateSerials, normaliseSerial, SERIAL_GONE, SERIAL_OUT_EVENT, SERIAL_OUT_STATUS, type SerialInput } from "@/lib/serials";

/**
 * docs/03 §6 + modules/inventory.md §Stock engine.
 * Append-only movements, cached levels (row-locked), FIFO/FEFO cost layers, allocations frozen for COGS.
 * Every function takes the caller's transaction (`tx`) so a document and its stock effect commit together.
 */
export type MoveType = "purchase" | "purchase_return" | "sale" | "sale_return" | "adjustment_in" | "adjustment_out" | "transfer_in" | "transfer_out" | "opening" | "production_in" | "production_out" | "refurbish_out"
  /** value-only pair (−n at the old cost, +n at the new, net qty 0) when a batch's cost changes — addCostToLayer / adjustLayerCost */
  | "revaluation";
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

/**
 * Serialise every move on one variation × location (review M7): the level row is created if missing and locked before any
 * batch is read, so a receipt and a sale past zero on the same pair run one after the other — the second sees the
 * level and batches the first left, and its backlog / allocation maths can't drift the level from the batches.
 */
export async function lockPair(tx: Tx, m: Pick<Common, "variationId" | "locationId" | "productId">) {
  await tx.execute(sql`insert into stock_levels (variation_id, location_id, product_id, qty_on_hand, updated_at)
    values (${m.variationId}, ${m.locationId}, ${m.productId}, 0, now()) on conflict (variation_id, location_id) do nothing`);
  await tx.execute(sql`select 1 from stock_levels where variation_id = ${m.variationId} and location_id = ${m.locationId} for update`);
}

/** Issue movement types: units leaving stock (issueStock). */
const OUT_TYPES = sql`('sale', 'purchase_return', 'adjustment_out', 'transfer_out', 'production_out', 'refurbish_out')`;

/**
 * `qty` units of batch `layerId` cover the backlog — units issued while no batch held them (overselling, issueStock),
 * which left at a guessed cost: the last batch's, 0 for an item never bought. They are allocated to those issue lines,
 * newest first (the lines that took the level below zero), and each line is re-costed to this batch's cost by a
 * value-only pair on the line itself (+n at the guessed cost, −n at the batch cost, dated `at`, same type / document),
 * so Σ movement quantity × cost — what the books take stock and COGS from (gl.ts stockValues, reports/profit.ts) —
 * keeps matching the FIFO batches. Units no oversold line is found for (history from before this rule) stay pinned to
 * `fallbackLineId` (the receipt / return line), as before.
 */
async function absorbBacklog(tx: Tx, p: { businessId: number; variationId: number; locationId: number; layerId: number; unitCost: string | Decimal; qty: Decimal; fallbackLineId: number; at: Date; createdBy: number | null }) {
  if (p.qty.lte(0)) return;
  const cost = D(p.unitCost);
  await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - ${s4(p.qty)} where id = ${p.layerId}`);
  const lines = await tx.execute<{ line_id: number; document_id: number | null; product_id: number; type: string; uq: string; uv: string }>(sql`
    with iss as (
      select m.document_line_id as line_id, m.type, (array_agg(m.document_id order by m.id desc))[1] as document_id, max(m.product_id) as product_id,
             -sum(m.quantity) as q, -sum(m.quantity * coalesce(m.unit_cost, 0)) as v, max(m.moved_at) as at, max(m.id) as mid
        from stock_movements m
       where m.business_id = ${p.businessId} and m.variation_id = ${p.variationId} and m.location_id = ${p.locationId}
         and m.document_line_id is not null and m.type in ${OUT_TYPES}
       group by m.document_line_id, m.type),
    al as (
      select a.document_line_id as line_id, sum(a.quantity) as q, sum(a.quantity * a.unit_cost) as v
        from stock_layer_allocations a join stock_layers l on l.id = a.layer_id
       where l.business_id = ${p.businessId} and l.variation_id = ${p.variationId} and l.location_id = ${p.locationId}
       group by a.document_line_id)
    select iss.line_id, iss.document_id, iss.product_id, iss.type, (iss.q - coalesce(al.q, 0))::text as uq, (iss.v - coalesce(al.v, 0))::text as uv
      from iss left join al on al.line_id = iss.line_id
     where iss.q - coalesce(al.q, 0) > 0.00005
     order by iss.at desc, iss.mid desc`);
  let left = p.qty;
  for (const r of lines) {
    if (left.lte(0)) break;
    const take = Decimal.min(D(r.uq), left);
    await tx.execute(sql`insert into stock_layer_allocations (layer_id, document_line_id, quantity, unit_cost) values (${p.layerId}, ${r.line_id}, ${s4(take)}, ${s4(cost)})`);
    const was = D(r.uv).div(D(r.uq)).toDecimalPlaces(4);
    if (!was.eq(cost.toDecimalPlaces(4))) {
      for (const [q, c] of [[take, was], [take.neg(), cost]] as const) {
        await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
          values (${p.businessId}, ${p.locationId}, ${p.variationId}, ${r.product_id}, ${r.type}, ${s4(q)}, ${s4(c)}, ${r.document_id}, ${r.line_id}, ${ts(p.at)}, ${p.createdBy})`);
      }
    }
    left = left.minus(take);
  }
  if (left.gt(0)) await tx.execute(sql`insert into stock_layer_allocations (layer_id, document_line_id, quantity, unit_cost) values (${p.layerId}, ${p.fallbackLineId}, ${s4(left)}, ${s4(cost)})`);
}

/**
 * Units handed back to batches (a return, a cancel) while the level is below zero: the backlog — units sold that no
 * batch gave — is covered first, exactly as receiveStock does for a new receipt, so Σ batch qty_remaining comes back to
 * max(level, 0). The allocation is pinned to `lineId` (the return line / the cancelled line). Call after the level moved.
 */
async function settleBacklog(tx: Tx, businessId: number, variationId: number, locationId: number, lineId: number, at: Date = new Date(), createdBy: number | null = null) {
  const [st] = await tx.execute<{ lvl: string; layers: string }>(sql`select
    coalesce((select qty_on_hand from stock_levels where variation_id = ${variationId} and location_id = ${locationId}), 0) as lvl,
    coalesce((select sum(qty_remaining) from stock_layers where business_id = ${businessId} and variation_id = ${variationId} and location_id = ${locationId}), 0) as layers`);
  let excess = D(st?.layers).minus(Decimal.max(D(st?.lvl), 0));
  if (excess.lte(0)) return;
  const layers = await tx.execute<{ id: number; qty_remaining: string; unit_cost: string }>(sql`
    select id, qty_remaining, unit_cost from stock_layers
    where business_id = ${businessId} and variation_id = ${variationId} and location_id = ${locationId} and qty_remaining > 0
    order by not_resalable, (expiry_date is null), expiry_date, received_at, id for update`);
  for (const l of layers) {
    if (excess.lte(0)) break;
    const take = Decimal.min(excess, D(l.qty_remaining));
    await absorbBacklog(tx, { businessId, variationId, locationId, layerId: Number(l.id), unitCost: l.unit_cost, qty: take, fallbackLineId: lineId, at, createdBy });
    excess = excess.minus(take);
  }
}

/** A variant that sells from its main item's stock holds none of its own: stock moves on the main item. */
async function refuseSharedVariant(tx: Tx, variationId: number) {
  const [shared] = await tx.execute<{ product: string; variant: string }>(sql`select p.name as product, v.name as variant from variations v join products p on p.id = v.product_id
    where v.id = ${variationId} and v.base_variation_id is not null and not v.own_stock`);
  if (shared) throw new AppError(`${shared.product} - ${shared.variant} uses the stock of ${shared.product} — receive / adjust stock on ${shared.product} instead`, undefined, "STOCK");
}

/** Stock IN: creates the movement and a new cost layer (= the batch). Returns the layer id. */
export async function receiveStock(tx: Tx, m: Common & { type: Extract<MoveType, "purchase" | "sale_return" | "adjustment_in" | "transfer_in" | "opening" | "production_in">; qty: string | number; unitCost: string | number; batch?: Batch; receivedAt?: Date; /** serialised units: one per unit, qty must match (modules/products.md §Serial numbers) */ serials?: SerialInput[] }): Promise<number> {
  await lockPair(tx, m);
  if (m.serials?.length) return receiveSerials(tx, { ...m, serials: m.serials });
  const qty = D(m.qty); if (qty.lte(0)) throw new AppError("Quantity must be positive");
  const cost = D(m.unitCost); if (cost.lt(0)) throw new AppError("Cost cannot be negative");
  await refuseSharedVariant(tx, m.variationId);
  await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
    values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.type}, ${s4(qty)}, ${s4(cost)}, ${m.documentId}, ${m.documentLineId}, ${ts(m.movedAt)}, ${m.createdBy})`);
  const rows = await tx.execute<{ id: number }>(sql`insert into stock_layers (business_id, location_id, variation_id, product_id, source_line_id, source_document_id, received_at, unit_cost, qty_in, qty_remaining, lot_number, mfg_date, expiry_date)
    values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.documentLineId}, ${m.documentId}, ${ts(m.receivedAt ?? m.movedAt)}, ${s4(cost)}, ${s4(qty)}, ${s4(qty)}, ${m.batch?.lotNumber ?? null}, ${m.batch?.mfgDate ?? null}, ${m.batch?.expiryDate ?? null}) returning id`);
  // Negative-stock billing (settings.pos.allow_overselling): units sold before this receipt were never allocated to a
  // layer, so the backlog is taken out of this batch straight away — Σ layer qty_remaining stays equal to the level
  // and the next sale allocates from what is really left. The oversold lines are re-costed to this batch (absorbBacklog).
  const lvl = await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${m.variationId} and location_id = ${m.locationId} for update`);
  const backlog = Decimal.min(D(lvl[0]?.q).neg(), qty);
  if (backlog.gt(0)) await absorbBacklog(tx, { businessId: m.businessId, variationId: m.variationId, locationId: m.locationId, layerId: Number(rows[0]!.id), unitCost: s4(cost), qty: backlog, fallbackLineId: m.documentLineId, at: m.movedAt, createdBy: m.createdBy });
  await bumpLevel(tx, m, qty);
  await selfCheck(tx, m.businessId, [m]);
  return Number(rows[0]!.id);
}

/**
 * Stock IN for many lines at once (product import's opening stock): the same movement, batch and level as
 * receiveStock, a few statements per call instead of ~6 per line. Only for items with no stock yet at the location
 * (no level row, nothing sold ahead of the batch) and their own stock; anything else goes through receiveStock one by one.
 */
export async function receiveNewStock(tx: Tx, moves: Array<Common & { type: "opening" | "purchase" | "adjustment_in"; qty: string | number; unitCost: string | number }>) {
  if (!moves.length) return;
  for (const m of moves) {
    if (D(m.qty).lte(0)) throw new AppError("Quantity must be positive");
    if (D(m.unitCost).lt(0)) throw new AppError("Cost cannot be negative");
  }
  const vids = [...new Set(moves.map((m) => m.variationId))];
  const pairs = new Set(moves.map((m) => `${m.variationId}:${m.locationId}`));
  const busy = await tx.execute<{ v: number }>(sql`select v.id::int as v from variations v where v.id in ${vids} and v.base_variation_id is not null and not v.own_stock
    union select l.variation_id::int from stock_levels l where l.variation_id in ${vids}`);
  if (busy.length || pairs.size !== moves.length) {
    for (const m of moves) await receiveStock(tx, m);
    return;
  }
  const vals = (f: (m: (typeof moves)[number]) => SQL) => sql.join(moves.map(f), sql`, `);
  await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
    values ${vals((m) => sql`(${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.type}, ${s4(D(m.qty))}, ${s4(D(m.unitCost))}, ${m.documentId}, ${m.documentLineId}, ${ts(m.movedAt)}, ${m.createdBy})`)}`);
  await tx.execute(sql`insert into stock_layers (business_id, location_id, variation_id, product_id, source_line_id, source_document_id, received_at, unit_cost, qty_in, qty_remaining)
    values ${vals((m) => sql`(${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.documentLineId}, ${m.documentId}, ${ts(m.movedAt)}, ${s4(D(m.unitCost))}, ${s4(D(m.qty))}, ${s4(D(m.qty))})`)}`);
  await tx.execute(sql`insert into stock_levels (variation_id, location_id, product_id, qty_on_hand, updated_at)
    values ${vals((m) => sql`(${m.variationId}, ${m.locationId}, ${m.productId}, ${s4(D(m.qty))}, now())`)}
    on conflict (variation_id, location_id) do update set qty_on_hand = stock_levels.qty_on_hand + excluded.qty_on_hand, updated_at = now()`);
  await selfCheck(tx, moves[0]!.businessId, moves);
}

/**
 * Stock OUT: allocates from layers FIFO (or FEFO when any candidate has an expiry), freezing cost per allocation.
 * `layerId` forces a manual batch pick. Throws STOCK error when insufficient unless `allowNegative`.
 * Returns the weighted unit cost of what was consumed.
 */
export async function issueStock(tx: Tx, m: Common & { type: Extract<MoveType, "sale" | "purchase_return" | "adjustment_out" | "transfer_out" | "production_out" | "refurbish_out">; qty: string | number; layerId?: number | null; /** restrict to these batches (e.g. every receipt layer of a purchase line) */ layerIds?: number[]; allowNegative?: boolean; /** what a unit sold past zero costs when no batch ever said */ costIfNone?: string; skipExpired?: boolean; /** serialised units leaving: exactly these serial numbers / IMEIs (qty must match) */ serials?: string[];
  /** exact quantities from chosen batches (a sale line split across batches); they must add up to qty, each batch must hold its part */
  picks?: Array<{ layerId: number; qty: string | number }> }) {
  let need = D(m.qty); if (need.lte(0)) throw new AppError("Quantity must be positive");
  await lockPair(tx, m);
  if (m.picks?.length) return issuePicked(tx, { ...m, picks: m.picks });
  // sales / production resolve a variant to its main item first (stockTargetsFor); counting it out directly is refused
  if (m.type !== "sale" && m.type !== "production_out") await refuseSharedVariant(tx, m.variationId);
  // named serials pick their own layers (a write-off may take a damaged / lost unit, so the in-stock filter is skipped)
  const bySerial = !!m.serials?.length;
  if (m.serials?.length) {
    const picked = await layersForSerials(tx, m, m.serials);
    if (!need.eq(picked.length)) throw new AppError(`Quantity ${s4(need)} but ${picked.length} serial number${picked.length === 1 ? "" : "s"} — they must match`, undefined, "STOCK");
    m = { ...m, layerId: null, layerIds: picked, allowNegative: false };
  }
  const layers = await tx.execute<{ id: number; qty_remaining: string; unit_cost: string; expiry_date: string | null }>(sql`
    select id, qty_remaining, unit_cost, expiry_date from stock_layers
    where business_id = ${m.businessId} and variation_id = ${m.variationId} and location_id = ${m.locationId} and qty_remaining > 0 and not not_resalable
      ${m.layerId ? sql`and id = ${m.layerId}` : sql``}
      ${m.layerIds?.length ? sql`and id in ${m.layerIds}` : sql``}
      ${m.skipExpired ? sql`and (expiry_date is null or expiry_date >= current_date)` : sql``}
      ${m.layerId || bySerial ? sql`` : sql`and not exists (select 1 from product_serials ps where ps.layer_id = stock_layers.id and ps.status <> 'in_stock')`}
    order by (expiry_date is null), expiry_date, received_at, id
    for update`);
  let costSum = new Decimal(0), taken = new Decimal(0);
  const touched: number[] = [];
  for (const l of layers) {
    if (need.lte(0)) break;
    const take = Decimal.min(need, D(l.qty_remaining));
    await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - ${s4(take)} where id = ${l.id}`);
    await tx.execute(sql`insert into stock_layer_allocations (layer_id, document_line_id, quantity, unit_cost) values (${l.id}, ${m.documentLineId}, ${s4(take)}, ${l.unit_cost})`);
    costSum = costSum.plus(take.mul(l.unit_cost)); taken = taken.plus(take); need = need.minus(take);
    touched.push(Number(l.id));
  }
  // a batch picked by hand never spills into other batches or below zero: say how much it has
  if (need.gt(0) && m.layerId && !bySerial) throw new AppError(`That batch has only ${s4(taken)} left — lower the quantity, or sell the rest on another line from another batch`, undefined, "STOCK");
  if (need.gt(0)) {
    // Selling past expired batches is blocked even when overselling is allowed: those units would go below "fresh zero"
    // while the expired batches keep their quantity, and batches would stop matching the level. Write them off first.
    if (m.skipExpired) {
      const [exp] = await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_remaining), 0) q from stock_layers
        where business_id = ${m.businessId} and variation_id = ${m.variationId} and location_id = ${m.locationId} and qty_remaining > 0 and not not_resalable and expiry_date < current_date`);
      if (D(exp?.q).gt(0)) throw new AppError(`Only expired stock left (${s4(D(exp?.q))} expired, short by ${s4(need)}) — write the expired batch off before selling`, undefined, "STOCK");
    }
    if (!m.allowNegative) throw new AppError(`Insufficient stock: short by ${s4(need)}`, undefined, "STOCK");
    // Negative stock: cost the shortfall at the last known cost so COGS stays sane; no allocation row. This location's
    // last receipt first (review L8) — another branch may buy the same item at a different price — then any branch's.
    const last = await tx.execute<{ unit_cost: string }>(sql`select unit_cost from stock_layers where business_id = ${m.businessId} and variation_id = ${m.variationId}
      order by (location_id = ${m.locationId}) desc, received_at desc, id desc limit 1`);
    costSum = costSum.plus(need.mul(last[0]?.unit_cost ?? m.costIfNone ?? 0)); taken = taken.plus(need);
  }
  const unitCost = taken.gt(0) ? costSum.div(taken) : new Decimal(0);
  await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
    values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.type}, ${s4(D(m.qty).neg())}, ${s4(unitCost)}, ${m.documentId}, ${m.documentLineId}, ${ts(m.movedAt)}, ${m.createdBy})`);
  await bumpLevel(tx, m, D(m.qty).neg());
  await syncSerials(tx, { businessId: m.businessId, layerIds: touched, outStatus: SERIAL_OUT_STATUS[m.type], event: SERIAL_OUT_EVENT[m.type], documentId: m.documentId, lineId: m.documentLineId, userId: m.createdBy, at: m.movedAt });
  await selfCheck(tx, m.businessId, [m]);
  return { unitCost: s4(unitCost), totalCost: s4(costSum) };
}

/**
 * issueStock with the batches named: each pick takes exactly its quantity from its batch (oldest-first is skipped). A
 * batch that is not this item's, at this location, resalable and in date — or holds less than its part — is refused;
 * nothing goes below zero here. Serials sold this way follow their layer (syncSerials).
 */
async function issuePicked(tx: Tx, m: Common & { type: Extract<MoveType, "sale" | "purchase_return" | "adjustment_out" | "transfer_out" | "production_out" | "refurbish_out">; qty: string | number; skipExpired?: boolean; picks: Array<{ layerId: number; qty: string | number }> }) {
  const want = new Map<number, Decimal>();
  for (const p of m.picks) { const q = D(p.qty); if (q.lte(0)) continue; want.set(Number(p.layerId), (want.get(Number(p.layerId)) ?? new Decimal(0)).plus(q)); }
  const total = [...want.values()].reduce((a, q) => a.plus(q), new Decimal(0));
  if (!total.eq(D(m.qty))) throw new AppError(`The batches add up to ${s4(total)} but the line is ${s4(D(m.qty))}`, undefined, "STOCK");
  const ids = [...want.keys()];
  const layers = await tx.execute<{ id: number; qty_remaining: string; unit_cost: string; lot_number: string | null; expired: boolean }>(sql`
    select id, qty_remaining, unit_cost, lot_number, (expiry_date is not null and expiry_date < current_date) as expired from stock_layers
    where business_id = ${m.businessId} and variation_id = ${m.variationId} and location_id = ${m.locationId} and not not_resalable and id in ${ids}
    order by received_at, id for update`);
  let costSum = new Decimal(0);
  const touched: number[] = [];
  for (const id of ids) {
    const l = layers.find((x) => Number(x.id) === id);
    const take = want.get(id)!;
    if (!l) throw new AppError("A picked batch is not in stock here any more — pick the batch again", undefined, "STOCK");
    const name = l.lot_number ?? `#${l.id}`;
    if (m.skipExpired && l.expired) throw new AppError(`Batch ${name} is past its expiry date — pick another batch`, undefined, "STOCK");
    if (take.gt(D(l.qty_remaining))) throw new AppError(`Batch ${name} has only ${s4(D(l.qty_remaining))} left`, undefined, "STOCK");
    await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - ${s4(take)} where id = ${l.id}`);
    await tx.execute(sql`insert into stock_layer_allocations (layer_id, document_line_id, quantity, unit_cost) values (${l.id}, ${m.documentLineId}, ${s4(take)}, ${l.unit_cost})`);
    costSum = costSum.plus(take.mul(l.unit_cost));
    touched.push(id);
  }
  const unitCost = costSum.div(total);
  await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
    values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${m.type}, ${s4(total.neg())}, ${s4(unitCost)}, ${m.documentId}, ${m.documentLineId}, ${ts(m.movedAt)}, ${m.createdBy})`);
  await bumpLevel(tx, m, total.neg());
  await syncSerials(tx, { businessId: m.businessId, layerIds: touched, outStatus: SERIAL_OUT_STATUS[m.type], event: SERIAL_OUT_EVENT[m.type], documentId: m.documentId, lineId: m.documentLineId, userId: m.createdBy, at: m.movedAt });
  await selfCheck(tx, m.businessId, [m]);
  return { unitCost: s4(unitCost), totalCost: s4(costSum) };
}

/**
 * Where a sold line's stock really lives (docs/15): a cut / prepared product draws `factor` × qty from its raw product's
 * variation; a variant that shares stock (variations.own_stock = false) from its core item; any other stock-tracked
 * product from itself. null = the line moves no stock.
 */
export type StockTarget = { variationId: number; productId: number; factor: Decimal; name: string; /** false = the stock lives on another product (cut to order); a variant on its main item's stock counts as own */ own: boolean };
export async function stockTargetsFor(tx: Tx, businessId: number, variationIds: number[]) {
  const out = new Map<number, StockTarget | null>();
  if (!variationIds.length) return out;
  const rows = await tx.execute<{ id: number; product_id: number; manage_stock: boolean; src_var: number | null; src_product: number | null; src_managed: boolean | null; src_name: string | null; own_name: string; factor: string; core_var: number | null }>(sql`
    select v.id, v.product_id, p.manage_stock, sv.id as src_var, sv.product_id as src_product, sp.manage_stock as src_managed, sp.name as src_name, p.name as own_name, p.stock_from_factor as factor,
      (select cv.id from variations cv where cv.id = v.base_variation_id and not v.own_stock and cv.product_id = v.product_id) as core_var
    from variations v join products p on p.id = v.product_id
    left join variations sv on sv.id = p.stock_from_variation_id and sv.business_id = v.business_id and sv.deleted_at is null
    left join products sp on sp.id = sv.product_id
    where v.business_id = ${businessId} and v.id in ${[...new Set(variationIds)]}`);
  for (const r of rows) {
    if (r.src_var && r.src_managed) out.set(Number(r.id), { variationId: Number(r.src_var), productId: Number(r.src_product), factor: D(r.factor).gt(0) ? D(r.factor) : new Decimal(1), name: r.src_name ?? "", own: false });
    else if (r.manage_stock && r.core_var) out.set(Number(r.id), { variationId: Number(r.core_var), productId: Number(r.product_id), factor: new Decimal(1), name: r.own_name, own: true }); // same product: its batches can be picked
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
export async function returnStock(tx: Tx, m: Common & { soldLineId: number; qty: string | number; fallbackCost: string | number; /** serialised units coming back: exactly these (qty must match) */ serials?: string[] }) {
  let need = D(m.qty); if (need.lte(0)) throw new AppError("Quantity must be positive");
  await lockPair(tx, m);
  let only: number[] | null = null;
  if (m.serials?.length) {
    const list = m.serials.map(normaliseSerial);
    const rows = await tx.execute<{ n: string; layer_id: number | null; sale_line_id: number | null }>(sql`
      select serial_number n, layer_id, sale_line_id from product_serials where business_id = ${m.businessId} and serial_number in ${list} for update`);
    for (const n of list) {
      const r = rows.find((x) => x.n === n);
      if (!r || r.layer_id == null || Number(r.sale_line_id) !== m.soldLineId) throw new AppError(`${n} was not sold on this bill`, undefined, "STOCK");
    }
    if (!need.eq(list.length)) throw new AppError(`Quantity ${s4(need)} but ${list.length} serial numbers — they must match`, undefined, "STOCK");
    only = rows.map((r) => Number(r.layer_id));
  }
  const allocs = await tx.execute<{ id: number; layer_id: number; open: string; unit_cost: string }>(sql`
    select a.id, a.layer_id, a.quantity - a.qty_returned as open, a.unit_cost from stock_layer_allocations a
    where a.document_line_id = ${m.soldLineId} and a.quantity - a.qty_returned > 0 ${only ? sql`and a.layer_id in ${only}` : sql``} order by a.id desc for update`);
  let costSum = new Decimal(0), restored = new Decimal(0);
  const touched: number[] = [];
  for (const a of allocs) {
    if (need.lte(0)) break;
    const take = Decimal.min(need, D(a.open));
    await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining + ${s4(take)} where id = ${a.layer_id}`);
    await tx.execute(sql`update stock_layer_allocations set qty_returned = qty_returned + ${s4(take)} where id = ${a.id}`);
    costSum = costSum.plus(take.mul(a.unit_cost)); restored = restored.plus(take); need = need.minus(take);
    touched.push(Number(a.layer_id));
  }
  if (only && need.gt(0)) throw new AppError("Those serial numbers have already been returned", undefined, "STOCK");
  if (restored.gt(0)) {
    await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
      values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, 'sale_return', ${s4(restored)}, ${s4(costSum.div(restored))}, ${m.documentId}, ${m.documentLineId}, ${ts(m.movedAt)}, ${m.createdBy})`);
    await bumpLevel(tx, m, restored);
    await settleBacklog(tx, m.businessId, m.variationId, m.locationId, m.documentLineId, m.movedAt, m.createdBy);
    await syncSerials(tx, { businessId: m.businessId, layerIds: touched, outStatus: "sold", event: "sold", documentId: m.documentId, lineId: m.documentLineId, userId: m.createdBy, at: m.movedAt });
  }
  if (need.gt(0)) { // no batch to go back to: receiveStock makes one (and settles any negative backlog first)
    await receiveStock(tx, { ...m, type: "sale_return", qty: s4(need), unitCost: m.fallbackCost, serials: undefined });
    costSum = costSum.plus(need.mul(m.fallbackCost));
  }
  await selfCheck(tx, m.businessId, [m]);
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
    select a.id, a.layer_id, a.quantity - a.qty_returned as quantity, a.document_line_id from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id where dl.document_id = ${documentId} order by a.id for update of a`);
  const at = opts.at ?? new Date();
  // A credit note that brought serialised units back (returnStock) is undone unit by unit: each one leaves its own batch
  // again and is sold on the bill's line as before. Left to the level fix-up below, the oldest batch of the item would
  // be drained instead — another phone's — and the unit would stay "in stock" with an empty batch.
  const back = await tx.execute<{ source_line_id: number; serials: string[] }>(sql`
    select dl.source_line_id::int as source_line_id, dl.serial_numbers as serials from document_lines dl join documents d on d.id = dl.document_id
     where dl.document_id = ${documentId} and d.type = 'sale_return' and dl.source_line_id is not null and coalesce(array_length(dl.serial_numbers, 1), 0) > 0`);
  for (const b of back) {
    const units = await tx.execute<{ alloc_id: number; layer_id: number; serial_number: string; qty_remaining: string }>(sql`
      select a.id::int as alloc_id, l.id::int as layer_id, ps.serial_number, l.qty_remaining from product_serials ps
        join stock_layers l on l.id = ps.layer_id join stock_layer_allocations a on a.layer_id = l.id and a.document_line_id = ${b.source_line_id} and a.qty_returned > 0
       where ps.business_id = ${opts.businessId} and ps.serial_number in ${b.serials} for update of l, a`);
    for (const u of units) {
      if (D(u.qty_remaining).lt(1)) throw new AppError(`${u.serial_number} has left stock again — cannot reverse`, undefined, "STOCK");
      await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - 1 where id = ${u.layer_id}`);
      await tx.execute(sql`update stock_layer_allocations set qty_returned = qty_returned - 1 where id = ${u.alloc_id}`);
    }
    if (units.length) await syncSerials(tx, { businessId: opts.businessId, layerIds: units.map((u) => u.layer_id), outStatus: "sold", event: "sold", documentId, lineId: b.source_line_id, userId: opts.createdBy, at });
  }
  // A credit note without serials (review M9): its units went back into the batches the bill had taken them from
  // (returnStock: qty_returned on the bill line's allocations). Undoing it takes them out of those same batches again —
  // left to the level fix-up below, the oldest batch of the item would be drained instead and the value would drift.
  const plain = await tx.execute<{ line_id: number; source_line_id: number; restored: string }>(sql`
    select dl.id::int as line_id, dl.source_line_id::int as source_line_id,
           (coalesce((select sum(m.quantity) from stock_movements m where m.document_line_id = dl.id and m.type = 'sale_return'), 0)
            - coalesce((select sum(l.qty_in) from stock_layers l where l.source_line_id = dl.id and l.source_document_id = ${documentId}), 0))::text as restored
      from document_lines dl join documents d on d.id = dl.document_id
     where dl.document_id = ${documentId} and d.type = 'sale_return' and dl.source_line_id is not null and coalesce(array_length(dl.serial_numbers, 1), 0) = 0`);
  for (const r of plain) {
    let rest = D(r.restored); if (rest.lte(0)) continue;
    const back2 = await tx.execute<{ alloc_id: number; layer_id: number; returned: string; remaining: string }>(sql`
      select a.id::int as alloc_id, l.id::int as layer_id, a.qty_returned::text as returned, l.qty_remaining::text as remaining
        from stock_layer_allocations a join stock_layers l on l.id = a.layer_id
       where a.document_line_id = ${r.source_line_id} and a.qty_returned > 0 order by a.id desc for update of l, a`);
    for (const a of back2) {
      if (rest.lte(0)) break;
      const take = Decimal.min(rest, D(a.returned), D(a.remaining)); if (take.lte(0)) continue;
      await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - ${s4(take)} where id = ${a.layer_id}`);
      await tx.execute(sql`update stock_layer_allocations set qty_returned = qty_returned - ${s4(take)} where id = ${a.alloc_id}`);
      rest = rest.minus(take);
    }
  }
  // serials received on this document never were: they go `void` (history kept, the number can be received again)
  if (layers.length) await tx.execute(sql`
    with v as (select id, status, location_id from product_serials where layer_id in ${layers.map((l) => Number(l.id))} for update),
    u as (update product_serials ps set status = 'void', layer_id = null, updated_at = now() from v where ps.id = v.id returning ps.id, v.status, v.location_id)
    insert into product_serial_events (business_id, serial_id, event, document_id, from_status, to_status, location_id, user_id, at)
    select ${opts.businessId}, u.id, 'void', ${documentId}, u.status, 'void', u.location_id, ${opts.createdBy}, ${ts(at)} from u`);
  // what each out-line hands back to which batch cost: the opposite movement carries those costs, so the books' value
  // (Σ movement qty × cost) moves exactly as the batches do — not at the line's blended cost (review H10)
  const allocCost = new Map<number, string>();
  if (allocs.length) for (const r of await tx.execute<{ id: number; unit_cost: string }>(sql`select id, unit_cost from stock_layers where id in ${allocs.map((a) => Number(a.layer_id))}`)) allocCost.set(Number(r.id), r.unit_cost);
  const backPool = new Map<number, Array<{ qty: Decimal; cost: string }>>();
  for (const a of allocs) {
    const q = D(a.quantity); if (q.lte(0)) continue;
    const pool = backPool.get(Number(a.document_line_id)) ?? []; const cost = allocCost.get(Number(a.layer_id)) ?? "0";
    const same = pool.find((p) => D(p.cost).eq(cost)); if (same) same.qty = same.qty.plus(q); else pool.push({ qty: q, cost });
    backPool.set(Number(a.document_line_id), pool);
  }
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
  // A line reversed before (an edit) still carries that reversal's rows next to the issues; those rows were written at
  // batch cost, so every row's plain opposite already gives the batches' value. Taking the pool to one of them and the
  // plain opposite for the rest would count part of the batch cost twice — the pool is only for a line whose rows still
  // in effect all come back (nothing on it goes out again).
  const mixed = new Set(moves.filter((m) => D(m.quantity).gt(0) && m.document_line_id != null).map((m) => Number(m.document_line_id)));
  // Rows that take units out again (an earlier reversal's units coming back, now undone) go first, then the issues
  // coming back. The phantom-layer check below compares the level with the batches after each row: in the other order
  // an edited line's +6 lands before its −3, the level runs ahead of the batches for a moment and a phantom batch is
  // made for the gap — which order Postgres happened to return the rows decided it.
  const ordered = [...moves].sort((a, b) => D(b.quantity).cmp(D(a.quantity)) || Number(a.document_line_id ?? 0) - Number(b.document_line_id ?? 0) || String(a.unit_cost ?? "").localeCompare(String(b.unit_cost ?? "")));
  for (const mv of ordered) {
    const q = D(mv.quantity).neg();
    // units coming back: first those the line's batches take back, at their batch costs; the rest at the cost they left with
    const parts: Array<{ qty: Decimal; cost: string | null }> = [];
    let rest = q;
    if (q.gt(0) && mv.document_line_id != null && !mixed.has(Number(mv.document_line_id))) {
      for (const p of backPool.get(Number(mv.document_line_id)) ?? []) {
        if (rest.lte(0)) break;
        const take = Decimal.min(p.qty, rest); if (take.lte(0)) continue;
        parts.push({ qty: take, cost: p.cost }); p.qty = p.qty.minus(take); rest = rest.minus(take);
      }
    }
    if (!rest.eq(0)) parts.push({ qty: rest, cost: mv.unit_cost });
    for (const part of parts) await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
      values (${opts.businessId}, ${mv.location_id}, ${mv.variation_id}, ${mv.product_id}, ${mv.type}, ${s4(part.qty)}, ${part.cost}, ${mv.document_id}, ${mv.document_line_id}, ${ts(opts.at ?? new Date())}, ${opts.createdBy})`);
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
  // units handed back to their batches are in stock again; units a reversed return had brought back are gone again
  await syncSerials(tx, { businessId: opts.businessId, layerIds: allocs.map((a) => Number(a.layer_id)), pairs: moves.map((mv) => ({ variationId: Number(mv.variation_id), locationId: Number(mv.location_id) })), outStatus: "sold", event: "sold", documentId, lineId: null, userId: opts.createdBy, at });
  // Batches handed back above while another document holds the level below zero cover that backlog first.
  const settled = new Set<string>();
  for (const mv of moves) {
    const key = `${mv.variation_id}:${mv.location_id}`;
    if (settled.has(key)) continue;
    settled.add(key);
    await settleBacklog(tx, opts.businessId, Number(mv.variation_id), Number(mv.location_id), Number(mv.document_line_id), at, opts.createdBy);
  }
  await selfCheck(tx, opts.businessId, [...layers, ...moves].map((r) => ({ variationId: Number(r.variation_id), locationId: Number(r.location_id) })));
}

/**
 * Serialised receipt (docs/25 M0): one layer of qty 1 per serial, so each unit keeps its own cost and the engine can
 * tell exactly which unit left. A number seen before comes back (bought again, a transfer arriving, a sale returned
 * without its batch) — but one already in stock, held, rented or in repair is refused. Returns the first layer id.
 */
async function receiveSerials(tx: Tx, m: Parameters<typeof receiveStock>[1] & { serials: SerialInput[] }): Promise<number> {
  const list = m.serials.map((x) => ({ n: normaliseSerial(x.number), n2: x.number2 ? normaliseSerial(x.number2) : null }));
  if (list.some((x) => !x.n)) throw new AppError("A serial number is blank", undefined, "STOCK");
  const dup = duplicateSerials(list.map((x) => x.n));
  if (dup.length) throw new AppError(`${dup[0]} is entered twice`, undefined, "STOCK");
  if (!D(m.qty).eq(list.length)) throw new AppError(`Quantity ${s4(D(m.qty))} but ${list.length} serial number${list.length === 1 ? "" : "s"} — they must match`, undefined, "STOCK");
  const [p] = await tx.execute<{ on: boolean; name: string }>(sql`select enable_serial_numbers "on", name from products where id = ${m.productId} and business_id = ${m.businessId}`);
  if (!p?.on) throw new AppError(`${p?.name ?? "This item"} does not track serial numbers — switch it on in the product first`, undefined, "STOCK");
  const fresh = m.type === "purchase" || m.type === "opening" || m.type === "adjustment_in" || m.type === "production_in";
  let first = 0;
  for (const x of list) {
    const [cur] = await tx.execute<{ id: number; status: string; location_id: number | null; variation_id: number }>(sql`
      select id, status, location_id, variation_id from product_serials where business_id = ${m.businessId} and serial_number = ${x.n} for update`);
    if (cur && !(SERIAL_GONE as readonly string[]).includes(cur.status)) throw new AppError(`${x.n} is already in stock (${cur.status.replace(/_/g, " ")})`, undefined, "STOCK");
    if (cur && m.type === "transfer_in" && Number(cur.variation_id) !== m.variationId) throw new AppError(`${x.n} belongs to another item`, undefined, "STOCK");
    const layerId = await receiveStock(tx, { ...m, qty: 1, serials: undefined });
    first ||= layerId;
    const cost = s4(D(m.unitCost));
    const [row] = await tx.execute<{ id: number }>(sql`
      insert into product_serials (business_id, product_id, variation_id, serial_number, serial_2, location_id, status, unit_cost, layer_id, purchase_line_id, received_at)
      values (${m.businessId}, ${m.productId}, ${m.variationId}, ${x.n}, ${x.n2}, ${m.locationId}, 'in_stock', ${cost}, ${layerId}, ${fresh ? m.documentLineId : null}, ${ts(m.movedAt)})
      on conflict (business_id, serial_number) do update set product_id = excluded.product_id, variation_id = excluded.variation_id,
        serial_2 = coalesce(excluded.serial_2, product_serials.serial_2), location_id = excluded.location_id, status = 'in_stock',
        unit_cost = excluded.unit_cost, layer_id = excluded.layer_id,
        purchase_line_id = coalesce(excluded.purchase_line_id, product_serials.purchase_line_id),
        received_at = case when ${fresh} then excluded.received_at else product_serials.received_at end,
        sale_line_id = case when ${m.type === "transfer_in"} then product_serials.sale_line_id else null end,
        sold_at = case when ${m.type === "transfer_in"} then product_serials.sold_at else null end,
        warranty_until = case when ${m.type === "transfer_in"} then product_serials.warranty_until else null end,
        updated_at = now()
      returning id`);
    const event = m.type === "transfer_in" ? "transferred" : m.type === "sale_return" ? "restored" : "received";
    await tx.execute(sql`insert into product_serial_events (business_id, serial_id, event, document_id, document_line_id, from_status, to_status, location_id, user_id, at)
      values (${m.businessId}, ${row!.id}, ${event}, ${m.documentId}, ${m.documentLineId}, ${cur?.status ?? null}, 'in_stock', ${m.locationId}, ${m.createdBy}, ${ts(m.movedAt)})`);
    // a receipt into negative stock is taken by the backlog at once (receiveStock): that unit is already sold
    await syncSerials(tx, { businessId: m.businessId, layerIds: [layerId], outStatus: "sold", event: "sold", documentId: m.documentId, lineId: m.documentLineId, userId: m.createdBy, at: m.movedAt });
  }
  return first;
}

/** The layers holding these serials, checked: this item, this shop, and a status that may leave on this movement. */
async function layersForSerials(tx: Tx, m: Common & { type: MoveType }, serials: string[]) {
  const list = serials.map(normaliseSerial).filter(Boolean);
  const dup = duplicateSerials(list);
  if (dup.length) throw new AppError(`${dup[0]} is entered twice`, undefined, "STOCK");
  // a write-off may also take a damaged / lost / held unit; anything else only takes a unit in stock
  const leavable = m.type === "adjustment_out" ? ["in_stock", "held", "damaged", "lost", "under_maintenance"] : ["in_stock"];
  const rows = await tx.execute<{ n: string; n2: string | null; layer_id: number | null; status: string; location_id: number | null; variation_id: number }>(sql`
    select serial_number n, serial_2 n2, layer_id, status, location_id, variation_id from product_serials
    where business_id = ${m.businessId} and (serial_number in ${list} or serial_2 in ${list}) for update`);
  const out: number[] = [];
  for (const n of list) {
    const r = rows.find((x) => x.n === n || x.n2 === n);
    if (!r) throw new AppError(`${n} is not in stock`, undefined, "STOCK");
    if (Number(r.variation_id) !== m.variationId) throw new AppError(`${n} belongs to another item`, undefined, "STOCK");
    if (!leavable.includes(r.status)) throw new AppError(`${n} is ${r.status.replace(/_/g, " ")}`, undefined, "STOCK");
    if (Number(r.location_id) !== m.locationId || r.layer_id == null) throw new AppError(`${n} is not at this shop`, undefined, "STOCK");
    out.push(Number(r.layer_id));
  }
  return out;
}

/**
 * Keep serial status in step with the layer it sits on: a layer with stock → `in_stock` (from sold / returned / in
 * transit …); an empty layer → `outStatus` (from in stock / held / damaged …). Units out on rent or in repair are left
 * alone. Each change writes a history row. `pairs` widens the check to every serial layer of those (variation,
 * location) pairs — used after a reversal, where the touched layers are not all known.
 */
export async function syncSerials(tx: Tx, o: { businessId: number; layerIds?: number[]; pairs?: Pair[]; outStatus: string; event: string; documentId: number | null; lineId: number | null; userId: number; at: Date }) {
  const ids = [...new Set(o.layerIds ?? [])];
  const pairs = o.pairs ?? [];
  if (!ids.length && !pairs.length) return;
  const scope = sql.join([
    ...(ids.length ? [sql`ps.layer_id in ${ids}`] : []),
    ...(pairs.length ? [sql`(l.variation_id, l.location_id) in (${sql.join(pairs.map((p) => sql`(${p.variationId}::bigint, ${p.locationId}::bigint)`), sql`, `)})`] : []),
  ], sql` or `);
  await tx.execute(sql`
    with cur as (
      select ps.id, ps.status, l.location_id, l.qty_remaining > 0 as has from product_serials ps join stock_layers l on l.id = ps.layer_id
      where ps.business_id = ${o.businessId} and (${scope}) for update of ps
    ), ch as (
      select id, status as from_status, location_id, case when has then 'in_stock' else ${o.outStatus} end as to_status from cur
      where (has and status in ('sold','returned','in_transit','scrapped','lost','void')) or (not has and status in ('in_stock','held','damaged','under_maintenance'))
    ), upd as (
      update product_serials ps set status = ch.to_status, location_id = ch.location_id, updated_at = now(),
        sold_at = case when ch.to_status = 'sold' then ${ts(o.at)}::timestamptz when ch.to_status = 'in_stock' then null else ps.sold_at end,
        sale_line_id = case when ch.to_status = 'sold' then coalesce(${o.lineId}::bigint, ps.sale_line_id) when ch.to_status = 'in_stock' then null else ps.sale_line_id end,
        warranty_until = case when ch.to_status = 'sold' then (select (${ts(o.at)}::timestamptz at time zone 'UTC')::date
            + case w.duration_unit when 'days' then make_interval(days => w.duration) when 'years' then make_interval(years => w.duration) else make_interval(months => w.duration) end
            from products p join warranties w on w.id = p.warranty_id where p.id = ps.product_id)
          when ch.to_status = 'in_stock' then null else ps.warranty_until end
      from ch where ps.id = ch.id
      returning ps.id, ch.from_status, ch.to_status, ch.location_id
    )
    insert into product_serial_events (business_id, serial_id, event, document_id, document_line_id, from_status, to_status, location_id, user_id, at)
    select ${o.businessId}, id, case when to_status = 'in_stock' then 'restored' else ${o.event} end, ${o.documentId}, ${o.lineId}, from_status, to_status, location_id, ${o.userId}, ${ts(o.at)} from upd`);
}

/**
 * A batch's unit cost changed (refurbish cost added, the price paid corrected): its units still in stock are worth more
 * or less, so a value-only pair records it — −qty_remaining at the old cost, +qty_remaining at the new, type
 * `revaluation`, on the batch's source document / line, net quantity 0. Without it Σ movement value (the books' stock
 * value) would keep the old cost while the batch and its later sale carry the new one.
 */
async function revalueLayer(tx: Tx, o: { businessId: number; layerId: number; left: Decimal; from: string | Decimal; to: string | Decimal; userId: number }) {
  if (D(o.from).eq(D(o.to))) return;
  const [l] = await tx.execute<{ location_id: number; variation_id: number; product_id: number; source_document_id: number | null; source_line_id: number | null }>(sql`
    select location_id, variation_id, product_id, source_document_id, source_line_id from stock_layers where id = ${o.layerId}`);
  if (!l) return;
  const at = ts(new Date());
  for (const [q, c] of [[o.left.neg(), D(o.from)], [o.left, D(o.to)]] as const) {
    await tx.execute(sql`insert into stock_movements (business_id, location_id, variation_id, product_id, type, quantity, unit_cost, document_id, document_line_id, moved_at, created_by)
      values (${o.businessId}, ${l.location_id}, ${l.variation_id}, ${l.product_id}, 'revaluation', ${s4(q)}, ${s4(c)}, ${l.source_document_id}, ${l.source_line_id}, ${at}, ${o.userId})`);
  }
}

/**
 * docs/06 §16, modules/used-devices.md §Refurbish: raise the cost of the units still in one layer by `amount` in total
 * (refurbish parts / labour on a used phone). Spread over what is left in the layer; refused when the layer is used up.
 * The serial on that layer (if any) carries the new cost too, with a history row. Qty never changes.
 */
export async function addCostToLayer(tx: Tx, o: { businessId: number; layerId: number; amount: Decimal.Value; documentId: number | null; userId: number; note?: string | null }) {
  const amount = new Decimal(o.amount);
  if (amount.lte(0)) return;
  const [l] = await tx.execute<{ qty_remaining: string; unit_cost: string }>(sql`select qty_remaining, unit_cost from stock_layers where id = ${o.layerId} and business_id = ${o.businessId} for update`);
  if (!l) throw new AppError("Stock batch not found");
  const left = new Decimal(l.qty_remaining);
  if (left.lte(0)) throw new AppError("This unit is no longer in stock — its cost can't be changed");
  const unitCost = new Decimal(l.unit_cost).plus(amount.div(left)).toDecimalPlaces(4);
  await tx.execute(sql`update stock_layers set unit_cost = ${unitCost.toFixed(4)} where id = ${o.layerId}`);
  await revalueLayer(tx, { businessId: o.businessId, layerId: o.layerId, left, from: l.unit_cost, to: unitCost, userId: o.userId });
  await tx.execute(sql`
    with u as (update product_serials set unit_cost = ${unitCost.toFixed(4)}, updated_at = now() where layer_id = ${o.layerId} and business_id = ${o.businessId} returning id, status, location_id)
    insert into product_serial_events (business_id, serial_id, event, document_id, from_status, to_status, location_id, note, user_id, at)
    select ${o.businessId}, u.id, 'cost_added', ${o.documentId}, u.status, u.status, u.location_id, ${o.note ?? `Cost +${amount.toFixed(2)}`}, ${o.userId}, now() from u`);
  return unitCost;
}

/** Available batches (layers with stock) for a variation at a location, FEFO/FIFO order. */
export async function availableLayers(db: Tx, variationId: number, locationId: number) {
  return db.execute<{ id: number; lot_number: string | null; expiry_date: string | null; mfg_date: string | null; qty_remaining: string; unit_cost: string; received_at: string }>(sql`
    select id, lot_number, expiry_date, mfg_date, qty_remaining, unit_cost, received_at from stock_layers
    where variation_id = ${variationId} and location_id = ${locationId} and qty_remaining > 0
    order by (expiry_date is null), expiry_date, received_at, id`);
}

/**
 * The ledger invariant (docs/03 §6) for every (variation, location): level = Σ movements, and Σ batch qty_remaining =
 * the level when it is positive, 0 when it is not. Rows that break it; `pairs` limits the check to what an operation
 * touched, omitted = the whole business. Read-only.
 */
/**
 * Rows where the cached level, the movement ledger and the open batches disagree — on quantity, or (review H10) on
 * value: Σ movement quantity × unit cost (the books' stock) against Σ batch qty_remaining × unit cost (the stock report
 * and dashboard). The value check skips oversold pairs (level below zero: no batch holds them until a receipt).
 */
export type StockDrift = { variation_id: number; location_id: number; level: string; ledger: string; layers: string; ledger_value: string; layer_value: string };
type Pair = { variationId: number; locationId: number };
export async function stockDrift(db: Tx, businessId: number, pairs?: Pair[]) {
  if (pairs && !pairs.length) return [];
  const only = pairs ? sql`and (variation_id, location_id) in (${sql.join(pairs.map((p) => sql`(${p.variationId}::bigint, ${p.locationId}::bigint)`), sql`, `)})` : sql``;
  return db.execute<StockDrift>(sql`
    with k as (
      select variation_id, location_id from stock_levels where variation_id in (select id from variations where business_id = ${businessId}) ${only}
      union select variation_id, location_id from stock_movements where business_id = ${businessId} ${only}
      union select variation_id, location_id from stock_layers where business_id = ${businessId} and qty_remaining > 0 ${only}
    ), x as (
      select k.variation_id, k.location_id,
        coalesce((select qty_on_hand from stock_levels l where l.variation_id = k.variation_id and l.location_id = k.location_id), 0) as level,
        coalesce((select sum(quantity) from stock_movements m where m.business_id = ${businessId} and m.variation_id = k.variation_id and m.location_id = k.location_id), 0) as ledger,
        coalesce((select sum(qty_remaining) from stock_layers b where b.business_id = ${businessId} and b.variation_id = k.variation_id and b.location_id = k.location_id), 0) as layers,
        coalesce((select sum(quantity * coalesce(unit_cost, 0)) from stock_movements m where m.business_id = ${businessId} and m.variation_id = k.variation_id and m.location_id = k.location_id), 0)::numeric(18,2) as ledger_value,
        coalesce((select sum(qty_remaining * unit_cost) from stock_layers b where b.business_id = ${businessId} and b.variation_id = k.variation_id and b.location_id = k.location_id and b.qty_remaining > 0), 0)::numeric(18,2) as layer_value
      from k)
    select * from x where level <> ledger or layers <> greatest(level, 0) or (level >= 0 and abs(ledger_value - layer_value) > 0.05) order by variation_id, location_id`);
}

/** Throws (an internal error, not an AppError) when any of `pairs` breaks the ledger invariant. */
export async function assertStockBalanced(tx: Tx, businessId: number, pairs: Pair[]) {
  const bad = await stockDrift(tx, businessId, pairs);
  if (bad.length) throw new Error(`Stock ledger out of balance: ${bad.map((r) => `variation ${r.variation_id} @ location ${r.location_id}: level ${r.level}, ledger ${r.ledger}, batches ${r.layers}, value ${r.ledger_value} vs batches ${r.layer_value}`).join("; ")}`);
}

/**
 * STOCK_SELF_CHECK=1 (the test suite sets it): every engine call re-checks the pairs it moved before returning, so a
 * code path that breaks the invariant fails where it happens — and an already drifted row stops further moves instead
 * of being spread into batches (reverseDocumentStock's fix-up trusts the level). Off in production: one drifted row
 * would block billing that product; the nightly `stock_drift_check` job reports drift there instead.
 */
async function selfCheck(tx: Tx, businessId: number, pairs: Pair[]) {
  if (process.env.STOCK_SELF_CHECK === "1") await assertStockBalanced(tx, businessId, pairs);
}

/** Repair tool (not scheduled): reset cached levels to Σ movements (docs/03 §6). Batches are not touched. Returns rows that differed. */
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

/**
 * A signed cost change on one batch's remaining units (modules/used-devices.md §Money rules — correcting the price paid
 * for a used phone; addCostToLayer only raises). Same ledger trail as addCostToLayer: the layer's unit cost, the cost
 * of its serials and a `cost_added` serial event with the note. Refused when nothing is left in the batch or the unit
 * cost would go below zero. Returns the new unit cost (undefined for a zero amount).
 */
export async function adjustLayerCost(tx: Tx, o: { businessId: number; layerId: number; amount: Decimal.Value; documentId: number | null; userId: number; note?: string | null }) {
  const amount = new Decimal(o.amount);
  if (amount.isZero()) return;
  const [l] = await tx.execute<{ qty_remaining: string; unit_cost: string }>(sql`select qty_remaining, unit_cost from stock_layers where id = ${o.layerId} and business_id = ${o.businessId} for update`);
  if (!l) throw new AppError("Stock batch not found");
  const left = new Decimal(l.qty_remaining);
  if (left.lte(0)) throw new AppError("This unit is no longer in stock — its cost can't be changed");
  const unitCost = new Decimal(l.unit_cost).plus(amount.div(left)).toDecimalPlaces(4);
  if (unitCost.lt(0)) throw new AppError("The cost would go below zero");
  await tx.execute(sql`update stock_layers set unit_cost = ${unitCost.toFixed(4)} where id = ${o.layerId}`);
  await revalueLayer(tx, { businessId: o.businessId, layerId: o.layerId, left, from: l.unit_cost, to: unitCost, userId: o.userId });
  await tx.execute(sql`
    with u as (update product_serials set unit_cost = ${unitCost.toFixed(4)}, updated_at = now() where layer_id = ${o.layerId} and business_id = ${o.businessId} and status not in ('sold', 'returned', 'void') returning id, status, location_id)
    insert into product_serial_events (business_id, serial_id, event, document_id, from_status, to_status, location_id, note, user_id, at)
    select ${o.businessId}, u.id, 'cost_added', ${o.documentId}, u.status, u.status, u.location_id, ${o.note ?? `Cost ${amount.gte(0) ? "+" : "−"}${amount.abs().toFixed(2)}`}, ${o.userId}, now() from u`);
  return unitCost;
}

/**
 * Serial numbers for stock already on hand (docs/25 M0 polish, "Add serials"): units received before the item tracked
 * serials, or received without them, get their IMEIs now. Quantity never changes — each serial takes one unit out of
 * the oldest untracked batch into a batch of its own (qty 1, same cost / date / batch no. / source line), the rule every
 * serialised unit follows (receiveSerials). Capped at the untracked units on hand. Returns the serial ids.
 */
export async function attachSerialsToStock(tx: Tx, m: { businessId: number; locationId: number; variationId: number; productId: number; serials: SerialInput[]; userId: number; at: Date; note?: string | null }): Promise<number[]> {
  const list = m.serials.map((x) => ({ n: normaliseSerial(x.number), n2: x.number2 ? normaliseSerial(x.number2) : null })).filter((x) => x.n);
  if (!list.length) throw new AppError("Enter at least one serial number", "serials", "STOCK");
  const dup = duplicateSerials(list.flatMap((x) => (x.n2 ? [x.n, x.n2] : [x.n])));
  if (dup.length) throw new AppError(`${dup[0]} is entered twice`, "serials", "STOCK");
  const [p] = await tx.execute<{ on: boolean; name: string }>(sql`select enable_serial_numbers "on", name from products where id = ${m.productId} and business_id = ${m.businessId}`);
  if (!p?.on) throw new AppError(`${p?.name ?? "This item"} does not track serial numbers — switch it on in the product first`, undefined, "STOCK");
  await refuseSharedVariant(tx, m.variationId);
  // untracked = batches no serial sits on; never more than the level (a negative backlog has no units to tag)
  const layers = await tx.execute<{ id: number; qty_remaining: string; qty_in: string; unit_cost: string; received_at: string; source_line_id: number | null; source_document_id: number | null; lot_number: string | null; mfg_date: string | null; expiry_date: string | null; not_resalable: boolean }>(sql`
    select l.id, l.qty_remaining, l.qty_in, l.unit_cost, l.received_at, l.source_line_id, l.source_document_id, l.lot_number, l.mfg_date::text, l.expiry_date::text, l.not_resalable from stock_layers l
     where l.business_id = ${m.businessId} and l.variation_id = ${m.variationId} and l.location_id = ${m.locationId} and l.qty_remaining >= 1 and not l.not_resalable
       and not exists (select 1 from product_serials ps where ps.layer_id = l.id)
     order by l.received_at, l.id for update`);
  const [lvl] = await tx.execute<{ q: string }>(sql`select coalesce((select qty_on_hand from stock_levels where variation_id = ${m.variationId} and location_id = ${m.locationId}), 0) as q`);
  const free = Decimal.min(layers.reduce((a, l) => a.plus(D(l.qty_remaining).floor()), new Decimal(0)), Decimal.max(D(lvl?.q), 0)).floor();
  if (free.lt(list.length)) throw new AppError(`Only ${free.toString()} unit${free.eq(1) ? "" : "s"} on hand without a serial — ${list.length} entered`, "serials", "STOCK");
  const ids: number[] = [];
  let li = 0; let left = layers[0] ? D(layers[0].qty_remaining).floor() : new Decimal(0);
  for (const x of list) {
    while (left.lt(1)) { li++; left = D(layers[li]!.qty_remaining).floor(); }
    const src = layers[li]!;
    const [ex] = await tx.execute<{ id: number; status: string }>(sql`select id, status from product_serials where business_id = ${m.businessId} and (serial_number = ${x.n} or serial_2 = ${x.n}${x.n2 ? sql` or serial_number = ${x.n2} or serial_2 = ${x.n2}` : sql``}) for update`);
    if (ex && !(SERIAL_GONE as readonly string[]).includes(ex.status)) throw new AppError(`${x.n} is already ${ex.status.replace(/_/g, " ")}`, "serials", "STOCK");
    await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - 1, qty_in = greatest(qty_in - 1, 0) where id = ${src.id}`);
    const [nl] = await tx.execute<{ id: number }>(sql`insert into stock_layers (business_id, location_id, variation_id, product_id, source_line_id, source_document_id, received_at, unit_cost, qty_in, qty_remaining, lot_number, mfg_date, expiry_date, not_resalable)
      values (${m.businessId}, ${m.locationId}, ${m.variationId}, ${m.productId}, ${src.source_line_id}, ${src.source_document_id}, ${src.received_at}::timestamptz, ${src.unit_cost}, 1, 1, ${src.lot_number}, ${src.mfg_date}::date, ${src.expiry_date}::date, false) returning id`);
    left = left.minus(1);
    const [row] = await tx.execute<{ id: number }>(sql`
      insert into product_serials (business_id, product_id, variation_id, serial_number, serial_2, location_id, status, unit_cost, layer_id, purchase_line_id, received_at)
      values (${m.businessId}, ${m.productId}, ${m.variationId}, ${x.n}, ${x.n2}, ${m.locationId}, 'in_stock', ${src.unit_cost}, ${nl!.id}, ${src.source_line_id}, ${src.received_at}::timestamptz)
      on conflict (business_id, serial_number) do update set product_id = excluded.product_id, variation_id = excluded.variation_id, serial_2 = coalesce(excluded.serial_2, product_serials.serial_2),
        location_id = excluded.location_id, status = 'in_stock', unit_cost = excluded.unit_cost, layer_id = excluded.layer_id, purchase_line_id = excluded.purchase_line_id, received_at = excluded.received_at,
        sale_line_id = null, sold_at = null, warranty_until = null, updated_at = now()
      returning id`);
    await tx.execute(sql`insert into product_serial_events (business_id, serial_id, event, document_id, from_status, to_status, location_id, note, user_id, at)
      values (${m.businessId}, ${row!.id}, 'tagged', ${src.source_document_id}, ${ex?.status ?? null}, 'in_stock', ${m.locationId}, ${m.note ?? "Serial added to stock on hand"}, ${m.userId}, ${ts(m.at)})`);
    ids.push(Number(row!.id));
  }
  await selfCheck(tx, m.businessId, [{ variationId: m.variationId, locationId: m.locationId }]);
  return ids;
}

/**
 * The batches each line of a document took (still out, returns taken off), for lines whose batches cover the whole
 * line — editing a billed sale split across batches starts from them, so a price fix does not move the sale to other
 * batches. Lines sold partly below zero are left out (they go back to oldest first).
 */
export async function lineBatchPicks(db: Tx, businessId: number, documentId: number) {
  const rows = await db.execute<{ line_id: number; layer_id: number; qty: string; line_qty: string }>(sql`
    select a.document_line_id as line_id, a.layer_id, sum(a.quantity - a.qty_returned) as qty, dl.quantity as line_qty
    from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id join documents d on d.id = dl.document_id
    join stock_layers l on l.id = a.layer_id
    where dl.document_id = ${documentId} and d.business_id = ${businessId}
    group by a.document_line_id, a.layer_id, dl.quantity, l.received_at order by a.document_line_id, l.received_at, a.layer_id`);
  const out = new Map<number, Array<{ layerId: number; qty: string }>>();
  for (const r of rows) {
    if (D(r.qty).lte(0)) continue;
    const k = Number(r.line_id); const list = out.get(k) ?? []; list.push({ layerId: Number(r.layer_id), qty: D(r.qty).toString() }); out.set(k, list);
  }
  for (const r of rows) {
    const list = out.get(Number(r.line_id));
    if (list && !list.reduce((a, p) => a.plus(p.qty), new Decimal(0)).eq(D(r.line_qty))) out.delete(Number(r.line_id));
  }
  return out;
}

/** Which batches each line of a document took (received date, lot, the bill it came in on, the investors' deal, qty) — the sale view lists them. */
export async function lineBatchesUsed(db: Tx, businessId: number, documentId: number) {
  const rows = await db.execute<{ line_id: number; received_at: string; lot: string | null; source: string | null; deal_no: string | null; qty: string }>(sql`
    select a.document_line_id as line_id, l.received_at, l.lot_number as lot, src.doc_no as source, dl2.deal_no, sum(a.quantity) as qty
    from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id join documents d on d.id = dl.document_id
    join stock_layers l on l.id = a.layer_id left join documents src on src.id = l.source_document_id
    left join investment_deals dl2 on dl2.purchase_id = src.id and dl2.business_id = d.business_id and dl2.status <> 'cancelled'
      -- a deal counts a sale made while it was open; after settlement the stock is the shop's
      and (dl2.settled_at is null or d.doc_date <= dl2.settled_at)
    where dl.document_id = ${documentId} and d.business_id = ${businessId}
    group by a.document_line_id, l.id, l.received_at, l.lot_number, src.doc_no, dl2.deal_no order by a.document_line_id, l.received_at, l.id`);
  const out = new Map<number, Array<{ receivedAt: string; lot: string | null; source: string | null; dealNo: string | null; qty: string }>>();
  for (const r of rows) {
    const k = Number(r.line_id); const list = out.get(k) ?? [];
    list.push({ receivedAt: new Date(r.received_at).toISOString(), lot: r.lot, source: r.source, dealNo: r.deal_no, qty: D(r.qty).toString() }); out.set(k, list);
  }
  return out;
}
