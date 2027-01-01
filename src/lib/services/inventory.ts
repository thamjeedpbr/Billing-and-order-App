"use server";
import { revalidatePath } from "next/cache";
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, type Session, assertServerSession } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { nextNumber } from "./numbering";
import { parseLinesForm } from "./documents";
import { availableLayers, issueStock, lotsForLine, receiveStock, reverseDocumentStock, type Tx } from "./stock";
import { normaliseSerial, parseSerialList, serialsField } from "@/lib/serials";
import { atLocalDate } from "@/lib/dates";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { assertMyLocation, inMyLocations } from "@/lib/auth/locations";

/** modules/inventory.md — stock view, history, adjustments (reasons, batches), transfers (send/receive), opening stock. */
/** A date-only input becomes "that date at the current time" so same-day documents order correctly. */
/** A picked date on the business clock (lib/dates.ts — the server runs in UTC). */
const atDate = (d: string, tz?: string | null) => atLocalDate(d, tz);
const locFilter = (session: Session) => (can(session, "location.access_all") ? undefined : inArray(s.stockLevels.locationId, session.locationIds.length ? session.locationIds : [-1]));
const assertLoc = (session: Session, locationId: number) => { if (!can(session, "location.access_all") && !session.locationIds.includes(locationId)) throw new AppError("No access to this location", "locationId"); };
async function newDoc(tx: Tx, session: Session, type: string, status: string, docType: string, fields: Partial<typeof s.documents.$inferInsert>) {
  const bid = session.business!.id;
  // Both ends of a stock document must be this business's locations (location.access_all skips the per-user list, not this).
  const locIds = [fields.locationId, (fields.meta as { toLocationId?: number } | undefined)?.toLocationId].filter((v): v is number => v != null).map(Number);
  if (locIds.length) {
    const ok = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.businessId, bid), inArray(s.locations.id, locIds)));
    if (ok.length !== new Set(locIds).size) throw new AppError("Unknown location", "locationId");
  }
  const docNo = await nextNumber(tx as never, { businessId: bid, locationId: fields.locationId ?? null, docType, fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [d] = await tx.insert(s.documents).values({ publicId: ulid(), businessId: bid, type, status, docNo, docDate: new Date(), createdBy: session.user.id, ...fields }).returning({ id: s.documents.id });
  return { id: d!.id, docNo };
}
/** Serial numbers to keep on a document line (printed on the slip), or null. */
const serialList = (v?: string[]) => (v?.length ? v.map(normaliseSerial) : null);

async function addLine(tx: Tx, documentId: number, lineNo: number, variationId: number, qty: string, unitCost: string, extra: Partial<typeof s.documentLines.$inferInsert> = {}) {
  // scoped through the document's business: a variation id from another tenant is unknown
  const v = (await tx.select({ productId: s.variations.productId }).from(s.variations).innerJoin(s.documents, eq(s.documents.businessId, s.variations.businessId)).where(and(eq(s.variations.id, variationId), eq(s.documents.id, documentId))))[0];
  if (!v) throw new AppError(`Unknown product on line ${lineNo}`);
  const [l] = await tx.insert(s.documentLines).values({ documentId, lineNo, productId: v.productId, variationId, quantity: qty, unitPriceExc: unitCost, unitPriceInc: unitCost, lineTotal: new Decimal(qty).mul(unitCost).toDecimalPlaces(4).toString(), ...extra }).returning({ id: s.documentLines.id });
  return { id: l!.id, productId: v.productId };
}

// ---------- stock view ----------
/** Stock at cost (a purchase-price figure): the same rule the Stock screen uses to show the value. */
const stockValueVisible = (session: Session) => can(session, "product.view_purchase_price") || can(session, "stock.opening.view_value");
export async function stockReport(session: Session, q: { search?: string; locationId?: number | null; filter?: "all" | "low" | "out" | "instock"; page?: number; pageSize?: number; categoryId?: number; noCount?: boolean }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 50;
  const conds = [eq(s.products.businessId, bid), isNull(s.products.deletedAt), isNull(s.variations.deletedAt), eq(s.products.manageStock, true),
    sql`(${s.variations.baseVariationId} is null or ${s.variations.ownStock})`]; // a variant on the main item's stock holds none of its own
  if (q.locationId) conds.push(eq(s.stockLevels.locationId, q.locationId));
  const lf = locFilter(session); if (lf) conds.push(lf);
  if (q.categoryId) conds.push(eq(s.products.categoryId, q.categoryId));
  if (q.search) conds.push(or(ilike(s.products.name, `%${q.search}%`), ilike(s.variations.sku, `%${q.search}%`), ilike(s.variations.barcode, `%${q.search.trim()}%`))!);
  if (q.filter === "low") conds.push(sql`${s.stockLevels.qtyOnHand} > 0 and ${s.products.alertQuantity} is not null and ${s.stockLevels.qtyOnHand} <= ${s.products.alertQuantity}`);
  if (q.filter === "out") conds.push(sql`${s.stockLevels.qtyOnHand} <= 0`);
  if (q.filter === "instock") conds.push(sql`${s.stockLevels.qtyOnHand} > 0`);
  const where = and(...conds);
  const base = db.select({
    variationId: s.variations.id, productId: s.products.id, name: s.products.name, variation: s.variations.name, sku: s.variations.sku, unit: s.units.shortName, category: s.categories.name, imageUrl: s.products.imageUrl,
    locationId: s.stockLevels.locationId, location: s.locations.name, qty: s.stockLevels.qtyOnHand, reserved: s.stockLevels.qtyReserved, alertQty: s.products.alertQuantity, sellPriceInc: s.variations.sellPriceInc,
    costValue: sql<string>`coalesce((select sum(qty_remaining * unit_cost) from stock_layers sl where sl.variation_id = ${s.variations.id} and sl.location_id = ${s.stockLevels.locationId} and qty_remaining > 0), 0)`,
    layerQty: sql<string>`coalesce((select sum(qty_remaining) from stock_layers sl where sl.variation_id = ${s.variations.id} and sl.location_id = ${s.stockLevels.locationId} and qty_remaining > 0), 0)`,
    nearestExpiry: sql<string | null>`(select min(expiry_date) from stock_layers sl where sl.variation_id = ${s.variations.id} and sl.location_id = ${s.stockLevels.locationId} and qty_remaining > 0)`,
  }).from(s.stockLevels).innerJoin(s.variations, eq(s.variations.id, s.stockLevels.variationId)).innerJoin(s.products, eq(s.products.id, s.stockLevels.productId))
    .innerJoin(s.locations, eq(s.locations.id, s.stockLevels.locationId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.categories, eq(s.categories.id, s.products.categoryId)).where(where);
  const rows = await base.orderBy(s.products.name, s.variations.id, s.locations.id).limit(pageSize).offset((page - 1) * pageSize);
  // the totals and count (a stock_layers sum per row) only for page 1: a later scroll page keeps them
  const tot = q.noCount ? [{ n: -1, qty: "0", value: "0", sale: "0" }] : await db.select({ n: sql<number>`count(*)`, qty: sql<string>`coalesce(sum(${s.stockLevels.qtyOnHand}), 0)`, value: sql<string>`coalesce(sum((select sum(qty_remaining * unit_cost) from stock_layers sl where sl.variation_id = ${s.variations.id} and sl.location_id = ${s.stockLevels.locationId} and qty_remaining > 0)), 0)`, sale: sql<string>`coalesce(sum(${s.stockLevels.qtyOnHand} * ${s.variations.sellPriceInc}), 0)` })
    .from(s.stockLevels).innerJoin(s.variations, eq(s.variations.id, s.stockLevels.variationId)).innerJoin(s.products, eq(s.products.id, s.stockLevels.productId)).where(where);
  // stock at cost is the purchase price: it leaves the server only for users who may see it
  if (!stockValueVisible(session)) return { rows: rows.map((r) => ({ ...r, costValue: "0" })), total: Number(tot[0]?.n ?? 0), page, pageSize, totals: { qty: tot[0]!.qty, value: "0", sale: tot[0]!.sale } };
  return { rows, total: Number(tot[0]?.n ?? 0), page, pageSize, totals: { qty: tot[0]!.qty, value: tot[0]!.value, sale: tot[0]!.sale } };
}

export async function stockHistory(session: Session, q: { variationId: number; locationId?: number | null; page?: number; pageSize?: number }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const conds = [eq(s.stockMovements.businessId, bid), eq(s.stockMovements.variationId, q.variationId)];
  if (q.locationId) conds.push(eq(s.stockMovements.locationId, q.locationId));
  const lf = can(session, "location.access_all") ? undefined : inArray(s.stockMovements.locationId, session.locationIds.length ? session.locationIds : [-1]); if (lf) conds.push(lf);
  const rows = await db.select({ m: s.stockMovements, balance: sql<string>`sum(${s.stockMovements.quantity}) over (order by ${s.stockMovements.movedAt}, ${s.stockMovements.id})`, docNo: s.documents.docNo, docType: s.documents.type, docParentId: s.documents.parentId, location: s.locations.name, by: s.users.firstName, lot: s.documentLines.lotNumber,
    // the item billed when it isn't this one: a variant on the main item's stock ("Broiler - Alpha") or a cut item
    soldAs: sql<string | null>`(select p2.name || case when v2.name <> 'DEFAULT' then ' - ' || v2.name else '' end from variations v2 join products p2 on p2.id = v2.product_id
      where v2.id = ${s.documentLines.variationId} and v2.id <> ${s.stockMovements.variationId})` })
    .from(s.stockMovements).leftJoin(s.documents, eq(s.documents.id, s.stockMovements.documentId)).leftJoin(s.documentLines, eq(s.documentLines.id, s.stockMovements.documentLineId)).leftJoin(s.locations, eq(s.locations.id, s.stockMovements.locationId)).leftJoin(s.users, eq(s.users.id, s.stockMovements.createdBy))
    // the running balance is a window over every movement, evaluated before LIMIT/OFFSET — so it stays right on page 7
    .where(and(...conds)).orderBy(desc(s.stockMovements.movedAt), desc(s.stockMovements.id)).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = await db.select({ n: sql<number>`count(*)` }).from(s.stockMovements).where(and(...conds));
  const taken = await batchesTaken(db, bid, rows.filter((r) => Number(r.m.quantity) < 0 && r.m.documentLineId != null).map((r) => r.m.id));
  return { rows: rows.map((r) => ({ ...r, balance: new Decimal(r.balance ?? 0).toString(), batches: taken.get(r.m.id) ?? [] })), total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

/**
 * Which batches each stock-out took its units from (stock_layer_allocations), oldest pick first. A line's batches go on
 * its first out-row only: later rows on the same line are cost corrections (stock.ts absorbBacklog). A cancelled bill
 * handed its batches back, so it has none.
 */
type BatchTaken = { id: number; lot: string | null; docNo: string | null; docType: string | null; documentId: number | null; receivedAt: string; expiry: string | null; qty: string };
async function batchesTaken(db: Pick<Tx, "execute">, bid: number, movementIds: number[]) {
  const out = new Map<number, BatchTaken[]>();
  if (!movementIds.length) return out;
  const rows = await db.execute<{ mid: number; id: number; lot: string | null; doc_no: string | null; doc_type: string | null; doc_id: number | null; received_at: string; expiry: string | null; qty: string }>(sql`
    select m.id as mid, l.id, l.lot_number as lot, d.doc_no, d.type as doc_type, d.id as doc_id, l.received_at, l.expiry_date::text as expiry, sum(a.quantity)::text as qty
      from stock_movements m
      join stock_layer_allocations a on a.document_line_id = m.document_line_id
      join stock_layers l on l.id = a.layer_id and l.business_id = m.business_id and l.variation_id = m.variation_id and l.location_id = m.location_id
      left join documents d on d.id = l.source_document_id
     where m.business_id = ${bid} and m.id in ${movementIds} and m.type in ('sale', 'purchase_return', 'adjustment_out', 'transfer_out', 'production_out', 'refurbish_out')
       and not exists (select 1 from stock_movements e where e.document_line_id = m.document_line_id and e.variation_id = m.variation_id and e.location_id = m.location_id and e.type = m.type and e.quantity < 0 and e.id < m.id)
     group by m.id, l.id, d.id order by m.id, min(a.id)`);
  for (const r of rows) {
    const list = out.get(Number(r.mid)) ?? [];
    list.push({ id: Number(r.id), lot: r.lot, docNo: r.doc_no, docType: r.doc_type, documentId: r.doc_id == null ? null : Number(r.doc_id), receivedAt: new Date(r.received_at).toISOString(), expiry: r.expiry, qty: new Decimal(r.qty).toString() });
    out.set(Number(r.mid), list);
  }
  return out;
}

export async function batchReport(session: Session, q: { search?: string; locationId?: number | null; expiringDays?: number | null; onlyWithStock?: boolean; page?: number; pageSize?: number }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 30;
  const conds = [eq(s.stockLayers.businessId, bid)];
  if (q.onlyWithStock !== false) conds.push(sql`${s.stockLayers.qtyRemaining} > 0`);
  if (q.locationId) conds.push(eq(s.stockLayers.locationId, q.locationId));
  if (!can(session, "location.access_all")) conds.push(inArray(s.stockLayers.locationId, session.locationIds.length ? session.locationIds : [-1]));
  if (q.search) conds.push(or(ilike(s.products.name, `%${q.search}%`), ilike(s.variations.sku, `%${q.search}%`), ilike(s.stockLayers.lotNumber, `%${q.search}%`))!);
  if (q.expiringDays != null) conds.push(sql`${s.stockLayers.expiryDate} is not null and ${s.stockLayers.expiryDate} <= current_date + ${q.expiringDays}::int`);
  const [rows, cnt] = await Promise.all([
    db.select({ l: s.stockLayers, name: s.products.name, variation: s.variations.name, sku: s.variations.sku, unit: s.units.shortName, location: s.locations.name, docNo: s.documents.docNo, docType: s.documents.type })
      .from(s.stockLayers).innerJoin(s.variations, eq(s.variations.id, s.stockLayers.variationId)).innerJoin(s.products, eq(s.products.id, s.stockLayers.productId)).innerJoin(s.locations, eq(s.locations.id, s.stockLayers.locationId))
      .leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.documents, eq(s.documents.id, s.stockLayers.sourceDocumentId))
      .where(and(...conds)).orderBy(...(q.expiringDays != null ? [sql`${s.stockLayers.expiryDate} nulls last`, s.stockLayers.receivedAt, s.stockLayers.id] : [desc(s.stockLayers.receivedAt), desc(s.stockLayers.id)]) /* expiry views: soonest first; otherwise newest batch first; id = stable pages */).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ n: sql<number>`count(*)` }).from(s.stockLayers).innerJoin(s.variations, eq(s.variations.id, s.stockLayers.variationId)).innerJoin(s.products, eq(s.products.id, s.stockLayers.productId)).where(and(...conds)),
  ]);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export async function layersFor(variationId: number, locationId: number, opts: { sale?: boolean; docId?: number | null } = {}) {
  // stock screens (stock.view) and Select batch on a bill (sale.choose_batch)
  const { requireSession } = await import("@/lib/auth/session"); const session = await requireSession();
  if (!can(session, "stock.view") && !can(session, "sale.choose_batch")) throw new AppError("You can't see the batches"); assertLoc(session, locationId);
  const db = await getDb(); const bid = session.business!.id;
  // a variant on its main item's stock picks from the main item's batches
  const [v] = await db.execute<{ id: number }>(sql`select coalesce(case when not own_stock then base_variation_id end, id) as id from variations where id = ${variationId} and business_id = ${bid}`);
  const vid = Number(v?.id ?? variationId);
  let layers = [...await availableLayers(db, vid, locationId)];
  if (opts.sale) {
    // a bill can only sell resalable, in-date batches; editing a billed invoice counts what that bill holds as
    // available (saving puts it back first), batches it emptied included
    const held = opts.docId ? await db.execute<{ id: number; lot_number: string | null; expiry_date: string | null; mfg_date: string | null; qty_remaining: string; unit_cost: string; received_at: string; held: string }>(sql`
      select l.id, l.lot_number, l.expiry_date, l.mfg_date, l.qty_remaining, l.unit_cost, l.received_at, sum(a.quantity - a.qty_returned) as held
      from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id join documents d on d.id = dl.document_id join stock_layers l on l.id = a.layer_id
      where dl.document_id = ${opts.docId} and d.business_id = ${bid} and l.variation_id = ${vid} and l.location_id = ${locationId}
      group by l.id having sum(a.quantity - a.qty_returned) > 0`) : [];
    for (const h of held) {
      const at = layers.findIndex((l) => Number(l.id) === Number(h.id));
      const qty = new Decimal(h.qty_remaining).plus(h.held).toString();
      if (at >= 0) layers[at] = { ...layers[at]!, qty_remaining: qty }; else layers.push({ ...h, qty_remaining: qty });
    }
    const ids = layers.map((l) => Number(l.id));
    const off = ids.length ? new Set((await db.execute<{ id: number }>(sql`select id from stock_layers where id in ${ids} and (not_resalable or (expiry_date is not null and expiry_date < current_date))`)).map((r) => Number(r.id))) : new Set<number>();
    layers = layers.filter((l) => !off.has(Number(l.id)));
    layers.sort((a, b) => (a.expiry_date == null ? 1 : 0) - (b.expiry_date == null ? 1 : 0) || String(a.expiry_date ?? "").localeCompare(String(b.expiry_date ?? "")) || new Date(a.received_at).getTime() - new Date(b.received_at).getTime() || Number(a.id) - Number(b.id));
  }
  // where each batch came from (purchase no., supplier, date) and whether investors' money bought it (an open deal)
  const ids = layers.map((l) => Number(l.id));
  const src = ids.length ? await db.execute<{ id: number; doc_no: string | null; doc_type: string | null; supplier: string | null; deal_no: string | null }>(sql`
    select sl.id, d.doc_no, d.type doc_type, coalesce(c.business_name, c.display_name) supplier, dl.deal_no
    from stock_layers sl left join documents d on d.id = sl.source_document_id left join contacts c on c.id = d.contact_id
    left join investment_deals dl on dl.purchase_id = d.id and dl.status = 'open' and dl.business_id = sl.business_id
    where sl.id in ${ids} and sl.business_id = ${bid}`) : [];
  const by = new Map(src.map((r) => [Number(r.id), r]));
  const showCost = can(session, "product.view_purchase_price");
  return layers.map((l) => { const x = by.get(Number(l.id)); return { id: Number(l.id), lotNumber: l.lot_number, expiryDate: l.expiry_date, receivedAt: new Date(l.received_at).toISOString(), qty: l.qty_remaining, unitCost: showCost ? l.unit_cost : null,
    docNo: x?.doc_no ?? null, purchase: x?.doc_type === "purchase", supplier: x?.supplier ?? null, dealNo: x?.deal_no ?? null }; });
}

// ---------- adjustments ----------
const adjSchema = z.object({
  locationId: z.coerce.number().int(), reasonId: z.coerce.number().int(), docDate: z.string().min(1), referenceNo: z.string().trim().nullable().default(null), notes: z.string().trim().nullable().default(null),
  amountRecovered: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0)).default(0),
  lines: z.array(z.object({ variationId: z.coerce.number().int(), direction: z.enum(["out", "in"]), quantity: z.coerce.number().positive("Qty must be > 0"), layerId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()), unitCost: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).nullable()), lotNumber: z.string().trim().nullable().default(null), expiryDate: z.string().nullable().default(null), note: z.string().trim().nullable().default(null), serials: serialsField })).min(1, "Add at least one line"),
});
export const createAdjustment = action({
  schema: adjSchema, permission: "stock.adjust.create",
  run: async (input, session) => {
    const db = await getDb();
    return db.transaction((tx) => createAdjustmentTx(tx, session, input));
  },
});
/** One stock adjustment in the caller's transaction (also used by services/serial-edit.ts to write off a lost unit). */
export async function createAdjustmentTx(tx: Tx, session: Session, input: z.infer<typeof adjSchema>, /** the cost was worked out by the server, not typed */ opts: { serverCost?: boolean } = {}) {
  assertServerSession(session); // a "use server" export: only ever called with a real session from the server
  const bid = session.business!.id; assertLoc(session, input.locationId);
  const reason = await tx.query.stockAdjustmentReasons.findFirst({ where: and(eq(s.stockAdjustmentReasons.id, input.reasonId), eq(s.stockAdjustmentReasons.businessId, bid)) });
  if (!reason) throw new AppError("Pick a reason", "reasonId");
  if (reason.requiresNote && !input.notes) throw new AppError(`Reason "${reason.name}" needs a note`, "notes");
  const at = atDate(input.docDate, session.business!.timeZone);
  const doc = await newDoc(tx, session, "stock_adjustment", "final", "stock_adjustment", { locationId: input.locationId, docDate: at, referenceNo: input.referenceNo, notes: input.notes, finalisedAt: at, meta: { reasonId: reason.id, reasonCode: reason.code, category: reason.category, amountRecovered: input.amountRecovered } });
  let total = new Decimal(0), n = 1;
  for (const l of input.lines) {
    if (reason.direction !== "both" && reason.direction !== l.direction) throw new AppError(`Reason "${reason.name}" only allows stock ${reason.direction}`);
    const qty = String(l.quantity);
    if (l.direction === "out") {
      const line = await addLine(tx, doc.id, n, l.variationId, `-${qty}`, "0", { layerId: l.layerId, note: l.note, serialNumbers: serialList(l.serials) });
      const r = await issueStock(tx, { businessId: bid, locationId: input.locationId, variationId: l.variationId, productId: line.productId, type: "adjustment_out", qty, layerId: l.serials?.length ? null : l.layerId, documentId: doc.id, documentLineId: line.id, movedAt: at, createdBy: session.user.id, serials: l.serials });
      await tx.update(s.documentLines).set({ unitPriceExc: r.unitCost, unitPriceInc: r.unitCost, lineTotal: r.totalCost, ...(await lotsForLine(tx, line.id)) }).where(eq(s.documentLines.id, line.id));
      total = total.plus(r.totalCost);
    } else {
      const last = (await tx.select({ c: s.variations.purchasePriceExc }).from(s.variations).where(and(eq(s.variations.id, l.variationId), eq(s.variations.businessId, bid))))[0];
      // A typed cost changes stock value and COGS: without stock.adjust.edit_cost the last purchase price is used.
      const cost = l.unitCost != null && (opts.serverCost || can(session, "stock.adjust.edit_cost")) ? String(l.unitCost) : (last?.c ?? "0");
      const line = await addLine(tx, doc.id, n, l.variationId, qty, cost, { lotNumber: l.lotNumber, expiryDate: l.expiryDate || null, note: l.note, serialNumbers: serialList(l.serials) });
      await receiveStock(tx, { businessId: bid, locationId: input.locationId, variationId: l.variationId, productId: line.productId, type: "adjustment_in", qty, unitCost: cost, documentId: doc.id, documentLineId: line.id, movedAt: at, createdBy: session.user.id, batch: { lotNumber: l.lotNumber, expiryDate: l.expiryDate || null }, serials: l.serials?.map((x) => ({ number: x })) });
      total = total.plus(new Decimal(qty).mul(cost));
    }
    n++;
  }
  await tx.update(s.documents).set({ subtotal: total.toString(), grandTotal: total.toString() }).where(eq(s.documents.id, doc.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "stock_adjustment", entityId: doc.id, action: "created", changes: { reason: reason.code, value: total.toString() } });
  return { id: doc.id, docNo: doc.docNo };
}
export async function adjustmentFormAction(_prev: ActionResult<{ id: number; docNo: string }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string }>> {
  const { lines } = parseLinesForm(fd);
  const res = await createAdjustment({ locationId: fd.get("locationId"), reasonId: fd.get("reasonId"), docDate: fd.get("docDate"), referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null, amountRecovered: fd.get("amountRecovered"),
    lines: lines.map((l) => ({ variationId: l.variationId, direction: l.direction || "out", quantity: l.quantity, layerId: l.layerId || null, unitCost: l.unitCost || null, lotNumber: l.lotNumber || null, expiryDate: l.expiryDate || null, note: l.note || null, serials: l.serials ? parseSerialList(String(l.serials)) : undefined })) });
  if (res.ok) { revalidatePath("/inventory/adjustments"); revalidatePath("/inventory/stock"); }
  return res;
}
export const cancelAdjustment = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "stock.adjust.cancel",
  run: async ({ id }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "stock_adjustment"))).for("update"))[0];
      if (!d || d.status === "cancelled") throw new AppError("Not found or already cancelled");
      assertMyLocation(session, d.locationId, "Not found or already cancelled");
      await assertOpenPeriod(tx, bid, d.docDate);
      await reverseDocumentStock(tx, id, { businessId: bid, createdBy: session.user.id });
      await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date() }).where(eq(s.documents.id, id));
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "stock_adjustment", entityId: id, action: "cancelled" });
      revalidatePath("/inventory/adjustments"); revalidatePath("/inventory/stock");
      return { ok: true };
    });
  },
});

// ---------- opening stock ----------
const openSchema = z.object({
  docDate: z.string().min(1), notes: z.string().trim().nullable().default(null),
  lines: z.array(z.object({ variationId: z.coerce.number().int(), locationId: z.coerce.number().int(), quantity: z.coerce.number().positive(), unitCost: z.coerce.number().min(0), lotNumber: z.string().trim().nullable().default(null), mfgDate: z.string().nullable().default(null), expiryDate: z.string().nullable().default(null), serials: serialsField })).min(1, "Add at least one line"),
});
export const createOpeningStock = action({
  schema: openSchema, permission: "stock.opening.create",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const at = atDate(input.docDate, session.business!.timeZone);
      const byLoc = new Map<number, typeof input.lines>(); for (const l of input.lines) { assertLoc(session, l.locationId); byLoc.set(l.locationId, [...(byLoc.get(l.locationId) ?? []), l]); }
      const out: Array<{ id: number; docNo: string }> = [];
      for (const [locationId, lines] of byLoc) {
        const doc = await newDoc(tx, session, "opening_stock", "final", "stock_adjustment", { locationId, docDate: at, notes: input.notes, finalisedAt: at, meta: { kind: "opening" } });
        let total = new Decimal(0), n = 1;
        for (const l of lines) {
          const qty = String(l.quantity), cost = String(l.unitCost);
          const line = await addLine(tx, doc.id, n++, l.variationId, qty, cost, { lotNumber: l.lotNumber, mfgDate: l.mfgDate || null, expiryDate: l.expiryDate || null, serialNumbers: serialList(l.serials) });
          await receiveStock(tx, { businessId: bid, locationId, variationId: l.variationId, productId: line.productId, type: "opening", qty, unitCost: cost, documentId: doc.id, documentLineId: line.id, movedAt: at, createdBy: session.user.id, batch: { lotNumber: l.lotNumber, mfgDate: l.mfgDate || null, expiryDate: l.expiryDate || null }, serials: l.serials?.map((x) => ({ number: x })) });
          total = total.plus(new Decimal(qty).mul(cost));
        }
        await tx.update(s.documents).set({ subtotal: total.toString(), grandTotal: total.toString() }).where(eq(s.documents.id, doc.id));
        await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "opening_stock", entityId: doc.id, action: "created", changes: { value: total.toString() } });
        out.push(doc);
      }
      return { docs: out };
    });
  },
});
export async function openingStockFormAction(_prev: ActionResult<{ docs: Array<{ id: number; docNo: string }> }> | null, fd: FormData): Promise<ActionResult<{ docs: Array<{ id: number; docNo: string }> }>> {
  const { lines } = parseLinesForm(fd);
  const res = await createOpeningStock({ docDate: fd.get("docDate"), notes: fd.get("notes") || null, lines: lines.filter((l) => Number(l.quantity) > 0).map((l) => ({ variationId: l.variationId, locationId: l.locationId, quantity: l.quantity, unitCost: l.unitCost || 0, lotNumber: l.lotNumber || null, mfgDate: l.mfgDate || null, expiryDate: l.expiryDate || null })) });
  if (res.ok) { revalidatePath("/inventory/stock"); revalidatePath("/inventory/adjustments"); }
  return res;
}

// ---------- transfers ----------
const trSchema = z.object({
  fromLocationId: z.coerce.number().int(), toLocationId: z.coerce.number().int(), docDate: z.string().min(1), expectedAt: z.string().nullable().default(null), referenceNo: z.string().trim().nullable().default(null), notes: z.string().trim().nullable().default(null),
  shippingCharges: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0)).default(0), send: z.boolean().default(true),
  lines: z.array(z.object({ variationId: z.coerce.number().int(), quantity: z.coerce.number().positive(), layerId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()), note: z.string().trim().nullable().default(null), serials: serialsField })).min(1, "Add at least one line"),
});
export const createTransfer = action({
  schema: trSchema, permission: "stock.transfer.create",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id; assertLoc(session, input.fromLocationId);
    if (input.fromLocationId === input.toLocationId) throw new AppError("From and To must differ", "toLocationId");
    if (input.send && !can(session, "stock.transfer.send")) throw new AppError("You need permission: stock.transfer.send");
    return db.transaction(async (tx) => {
      const at = atDate(input.docDate, session.business!.timeZone);
      const doc = await newDoc(tx, session, "stock_transfer", input.send ? "in_transit" : "draft", "stock_transfer", { locationId: input.fromLocationId, docDate: at, expectedAt: input.expectedAt || null, referenceNo: input.referenceNo, notes: input.notes, shippingCharges: String(input.shippingCharges), meta: { toLocationId: input.toLocationId, sentAt: input.send ? at.toISOString() : null } });
      let total = new Decimal(0), n = 1;
      for (const l of input.lines) {
        const qty = String(l.quantity);
        const line = await addLine(tx, doc.id, n++, l.variationId, qty, "0", { layerId: l.layerId, note: l.note, serialNumbers: serialList(l.serials) });
        if (input.send) {
          const r = await issueStock(tx, { businessId: bid, locationId: input.fromLocationId, variationId: l.variationId, productId: line.productId, type: "transfer_out", qty, layerId: l.serials?.length ? null : l.layerId, documentId: doc.id, documentLineId: line.id, movedAt: at, createdBy: session.user.id, serials: l.serials });
          await tx.update(s.documentLines).set({ unitPriceExc: r.unitCost, unitPriceInc: r.unitCost, lineTotal: r.totalCost, ...(await lotsForLine(tx, line.id)) }).where(eq(s.documentLines.id, line.id));
          total = total.plus(r.totalCost);
        }
      }
      await tx.update(s.documents).set({ subtotal: total.toString(), grandTotal: total.toString() }).where(eq(s.documents.id, doc.id));
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "stock_transfer", entityId: doc.id, action: input.send ? "sent" : "created" });
      return { id: doc.id, docNo: doc.docNo };
    });
  },
});
export async function transferFormAction(_prev: ActionResult<{ id: number; docNo: string }> | null, fd: FormData): Promise<ActionResult<{ id: number; docNo: string }>> {
  const { lines } = parseLinesForm(fd);
  const res = await createTransfer({ fromLocationId: fd.get("fromLocationId"), toLocationId: fd.get("toLocationId"), docDate: fd.get("docDate"), expectedAt: fd.get("expectedAt") || null, referenceNo: fd.get("referenceNo") || null, notes: fd.get("notes") || null, shippingCharges: fd.get("shippingCharges"), send: fd.get("send") !== "draft",
    lines: lines.map((l) => ({ variationId: l.variationId, quantity: l.quantity, layerId: l.layerId || null, note: l.note || null, serials: l.serials ? parseSerialList(String(l.serials)) : undefined })) });
  if (res.ok) { revalidatePath("/inventory/transfers"); revalidatePath("/inventory/stock"); }
  return res;
}

/** Send a draft transfer (stock out at source). */
export const sendTransfer = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "stock.transfer.send",
  run: async ({ id }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "stock_transfer"))).for("update"))[0];
      if (!d || d.status !== "draft") throw new AppError("Only draft transfers can be sent");
      assertMyLocation(session, d.locationId, "Only draft transfers can be sent"); // stock leaves the source: a user of that shop sends it
      const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, id));
      const at = new Date(); let total = new Decimal(0);
      for (const l of lines) {
        const r = await issueStock(tx, { businessId: bid, locationId: d.locationId!, variationId: l.variationId, productId: l.productId, type: "transfer_out", qty: l.quantity, layerId: l.serialNumbers?.length ? null : l.layerId, documentId: id, documentLineId: l.id, movedAt: at, createdBy: session.user.id, serials: l.serialNumbers?.length ? l.serialNumbers : undefined });
        await tx.update(s.documentLines).set({ unitPriceExc: r.unitCost, unitPriceInc: r.unitCost, lineTotal: r.totalCost, ...(await lotsForLine(tx, l.id)) }).where(eq(s.documentLines.id, l.id)); total = total.plus(r.totalCost);
      }
      await tx.update(s.documents).set({ status: "in_transit", subtotal: total.toString(), grandTotal: total.toString(), meta: { ...d.meta, sentAt: at.toISOString() }, updatedAt: at }).where(eq(s.documents.id, id));
      revalidatePath("/inventory/transfers"); revalidatePath(`/inventory/transfers/${id}`); revalidatePath("/inventory/stock");
      return { ok: true };
    });
  },
});

/**
 * Receive at destination (review M10). Each batch that left arrives as its own batch — same cost, lot and expiry, no
 * averaging — and a short receipt takes the first ones. The transfer's shipping is recorded on it, not added to the
 * batches: nothing in the books pays it, so it would be stock value from nowhere; the freight bill is an expense.
 * What was sent and not received is the shortfall: it stays out of stock and the FIFO P&L shows it as stock lost in
 * transfer (reports/profit.ts, documents marked meta.carriedLayers).
 */
export const receiveTransfer = action({
  schema: z.object({ id: z.coerce.number().int(), lines: z.array(z.object({ lineId: z.coerce.number().int(), quantity: z.coerce.number().min(0), reason: z.string().trim().nullable().default(null) })) }), permission: "stock.transfer.receive",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = (await tx.select().from(s.documents).where(and(eq(s.documents.id, input.id), eq(s.documents.businessId, bid), eq(s.documents.type, "stock_transfer"))).for("update"))[0];
      if (!d || d.status !== "in_transit") throw new AppError("Transfer is not in transit");
      const toLoc = Number(d.meta.toLocationId); assertLoc(session, toLoc);
      const lines = await tx.select().from(s.documentLines).where(eq(s.documentLines.documentId, input.id));
      const at = new Date();
      const discrepancies: Array<{ lineId: number; sent: string; received: number; reason: string | null }> = [];
      for (const l of lines) {
        const inp = input.lines.find((x) => x.lineId === l.id); const recv = new Decimal(inp?.quantity ?? l.quantity);
        if (recv.gt(l.quantity)) throw new AppError(`Line ${l.lineNo}: received more than sent`);
        if (recv.lt(l.quantity)) discrepancies.push({ lineId: l.id, sent: l.quantity, received: recv.toNumber(), reason: inp?.reason ?? null });
        if (recv.lte(0)) { await tx.update(s.documentLines).set({ quantityReceived: "0" }).where(eq(s.documentLines.id, l.id)); continue; }
        // the batches this line took at the source, in the order they left
        const src = await tx.execute<{ qty: string; cost: string; lot_number: string | null; mfg_date: string | null; expiry_date: string | null }>(sql`select a.quantity as qty, a.unit_cost as cost, sl.lot_number, sl.mfg_date, sl.expiry_date
          from stock_layer_allocations a join stock_layers sl on sl.id = a.layer_id where a.document_line_id = ${l.id} order by a.id`);
        // serialised units travel by number, each at the cost it left with; a short receipt takes the first ones
        const moving = await tx.execute<{ n: string; n2: string | null; cost: string }>(sql`select ps.serial_number n, ps.serial_2 n2, a.unit_cost cost from stock_layer_allocations a
          join product_serials ps on ps.layer_id = a.layer_id and ps.status = 'in_transit' where a.document_line_id = ${l.id} order by a.id`);
        if (moving.length) {
          if (!recv.isInteger()) throw new AppError(`Line ${l.lineNo}: serialised items arrive in whole units`);
          for (const u of moving.slice(0, recv.toNumber())) {
            await receiveStock(tx, { businessId: bid, locationId: toLoc, variationId: l.variationId, productId: l.productId, type: "transfer_in", qty: 1, unitCost: u.cost, documentId: input.id, documentLineId: l.id, movedAt: at, createdBy: session.user.id, serials: [{ number: u.n, number2: u.n2 }] });
          }
          await tx.update(s.documentLines).set({ quantityReceived: recv.toString(), lotNumber: src[0]?.lot_number ?? null, expiryDate: src[0]?.expiry_date ?? null }).where(eq(s.documentLines.id, l.id));
          continue;
        }
        let left = recv;
        for (const b of src) {
          if (left.lte(0)) break;
          const q = Decimal.min(left, b.qty); if (q.lte(0)) continue;
          await receiveStock(tx, { businessId: bid, locationId: toLoc, variationId: l.variationId, productId: l.productId, type: "transfer_in", qty: q.toString(), unitCost: b.cost, documentId: input.id, documentLineId: l.id, movedAt: at, createdBy: session.user.id, batch: { lotNumber: b.lot_number, mfgDate: b.mfg_date, expiryDate: b.expiry_date } });
          left = left.minus(q);
        }
        // sent without a batch behind it (stock that was short at the source): at the line's cost
        if (left.gt(0)) await receiveStock(tx, { businessId: bid, locationId: toLoc, variationId: l.variationId, productId: l.productId, type: "transfer_in", qty: left.toString(), unitCost: l.unitPriceExc, documentId: input.id, documentLineId: l.id, movedAt: at, createdBy: session.user.id });
        await tx.update(s.documentLines).set({ quantityReceived: recv.toString(), lotNumber: src[0]?.lot_number ?? null, expiryDate: src[0]?.expiry_date ?? null }).where(eq(s.documentLines.id, l.id));
      }
      await tx.update(s.documents).set({ status: discrepancies.length ? "partially_received" : "received", finalisedAt: at, meta: { ...d.meta, receivedAt: at.toISOString(), receivedBy: session.user.id, discrepancies, carriedLayers: true }, updatedAt: at }).where(eq(s.documents.id, input.id));
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "stock_transfer", entityId: input.id, action: "received", changes: { discrepancies } });
      revalidatePath("/inventory/transfers"); revalidatePath(`/inventory/transfers/${input.id}`); revalidatePath("/inventory/stock");
      return { ok: true };
    });
  },
});
export async function receiveTransferFormAction(id: number, _prev: ActionResult<{ ok: boolean }> | null, fd: FormData): Promise<ActionResult<{ ok: boolean }>> {
  const { lines } = parseLinesForm(fd);
  return receiveTransfer({ id, lines: lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity, reason: l.reason || null })) });
}
export const cancelTransfer = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "stock.transfer.cancel",
  run: async ({ id }, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
      const d = (await tx.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, bid), eq(s.documents.type, "stock_transfer"))).for("update"))[0];
      if (!d || d.status === "cancelled") throw new AppError("Not found");
      assertMyLocation(session, d.locationId); // cancelling puts the stock back at the source: a user of that shop
      if (d.status === "received" || d.status === "partially_received") throw new AppError("Received transfers cannot be cancelled — create a reverse transfer");
      if (d.status === "in_transit") await reverseDocumentStock(tx, id, { businessId: bid, createdBy: session.user.id });
      await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date() }).where(eq(s.documents.id, id));
      revalidatePath("/inventory/transfers"); revalidatePath(`/inventory/transfers/${id}`); revalidatePath("/inventory/stock");
      return { ok: true };
    });
  },
});

// ---------- lists ----------
export async function listStockDocs(session: Session, type: "stock_adjustment" | "stock_transfer" | "opening_stock", q: { page?: number; status?: string; search?: string }) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id; const page = Math.max(1, q.page ?? 1), pageSize = 30;
  const conds = [eq(s.documents.businessId, bid), eq(s.documents.type, type)];
  if (q.status && q.status !== "all") conds.push(eq(s.documents.status, q.status));
  if (q.search) conds.push(or(ilike(s.documents.docNo, `%${q.search}%`), ilike(s.documents.referenceNo, `%${q.search}%`))!);
  if (!can(session, "location.access_all")) conds.push(or(inArray(s.documents.locationId, session.locationIds.length ? session.locationIds : [-1]), sql`(${s.documents.meta}->>'toLocationId')::bigint in ${session.locationIds.length ? session.locationIds : [-1]}`)!);
  const where = and(...conds);
  const rows = await db.select({ d: s.documents, location: s.locations.name, by: s.users.firstName, lines: sql<number>`(select count(*) from document_lines dl where dl.document_id = ${s.documents.id})`, reason: s.stockAdjustmentReasons.name, reasonCategory: s.stockAdjustmentReasons.category,
    // what moved, short: an adjustment nets its ledger per product (+ in / − out); a transfer lists what was sent
    items: type === "stock_adjustment"
      ? sql<string | null>`(select string_agg(x.name || ' ' || case when x.q > 0 then '+' else '−' end || trim(to_char(abs(x.q), 'FM999999990.###')), ', ') from (select p.name, sum(m.quantity) q from stock_movements m join products p on p.id = m.product_id where m.document_id = ${s.documents.id} group by p.name having sum(m.quantity) <> 0 order by p.name limit 4) x)`
      : sql<string | null>`(select string_agg(coalesce(nullif(dl.description, ''), p.name) || ' ' || trim(to_char(dl.quantity, 'FM999999990.###')), ', ' order by dl.line_no) from (select * from document_lines where document_id = ${s.documents.id} order by line_no limit 4) dl join products p on p.id = dl.product_id)`,
    toLocation: sql<string | null>`(select name from locations where id = (${s.documents.meta}->>'toLocationId')::bigint)` })
    .from(s.documents).leftJoin(s.locations, eq(s.locations.id, s.documents.locationId)).leftJoin(s.users, eq(s.users.id, s.documents.createdBy))
    .leftJoin(s.stockAdjustmentReasons, sql`${s.stockAdjustmentReasons.id} = (${s.documents.meta}->>'reasonId')::bigint`)
    .where(where).orderBy(desc(s.documents.id)).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = await db.select({ n: sql<number>`count(*)` }).from(s.documents).where(where);
  const hide = !stockValueVisible(session); // value at cost only for users who may see cost
  return { rows: hide ? rows.map((r) => ({ ...r, d: { ...r.d, grandTotal: "0", subtotal: "0" } })) : rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}
export async function getStockDoc(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), inArray(s.documents.type, ["stock_adjustment", "stock_transfer", "opening_stock"])) });
  // a transfer is seen at both ends; an adjustment / opening stock at its own shop
  if (!d || !(inMyLocations(session, d.locationId) || (d.type === "stock_transfer" && d.meta.toLocationId != null && inMyLocations(session, Number(d.meta.toLocationId))))) return null;
  const lines = await db.select({ l: s.documentLines, name: s.products.name, variation: s.variations.name, sku: s.variations.sku, unit: s.units.shortName })
    .from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).where(eq(s.documentLines.documentId, id)).orderBy(s.documentLines.lineNo);
  const location = d.locationId ? await db.query.locations.findFirst({ where: eq(s.locations.id, d.locationId) }) : null;
  const toLocation = d.meta.toLocationId ? await db.query.locations.findFirst({ where: eq(s.locations.id, Number(d.meta.toLocationId)) }) : null;
  const reason = d.meta.reasonId ? await db.query.stockAdjustmentReasons.findFirst({ where: eq(s.stockAdjustmentReasons.id, Number(d.meta.reasonId)) }) : null;
  const by = await db.query.users.findFirst({ where: eq(s.users.id, d.createdBy) });
  const showValue = stockValueVisible(session);
  const shown = showValue ? lines : lines.map((r) => ({ ...r, l: { ...r.l, unitPriceExc: "0", unitPriceInc: "0", lineTotal: "0" } }));
  return { ...d, ...(showValue ? {} : { grandTotal: "0", subtotal: "0" }), showValue, lines: shown, location, toLocation, reason, createdByName: by ? `${by.firstName} ${by.lastName ?? ""}`.trim() : "" };
}
export async function inventoryOptions(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const locs = await db.select({ id: s.locations.id, name: s.locations.name }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt))).orderBy(s.locations.id);
  const reasons = await db.select().from(s.stockAdjustmentReasons).where(and(eq(s.stockAdjustmentReasons.businessId, bid), eq(s.stockAdjustmentReasons.isActive, true))).orderBy(s.stockAdjustmentReasons.sortOrder);
  const mine = can(session, "location.access_all") ? locs : locs.filter((l) => session.locationIds.includes(l.id));
  // preselect a shop the user can actually save into
  const def = mine.find((l) => l.id === session.user.defaultLocationId)?.id ?? mine[0]?.id ?? null;
  return { allLocations: locs, locations: mine, reasons, defaultLocationId: def, sym: session.business!.currencySymbol };
}
