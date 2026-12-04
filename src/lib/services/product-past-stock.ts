import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { receiveStock, type Tx } from "./stock";

/**
 * Purchase lines already received for a product while it did not track stock: billed, but never in stock. Turning
 * "Track stock" on brings them in (updateProduct → bringInPastReceipts) at their own cost, so the product page, the
 * stock history, the batches and an investors' deal on that purchase all see them. Each line only once (a line with a
 * stock movement is skipped). They come in today, as opening stock (review M11): the purchase was already expensed in
 * its own period, which may be closed, so back-dating the stock would change that period's closing stock and profit;
 * as opening stock the P&L counts it as stock brought in, not profit. The movement keeps the purchase line it came from.
 */
const pastSql = (bid: number, productId: number) => sql`
  select dl.id line_id, dl.variation_id, dl.product_id, dl.quantity_received qty, dl.unit_price_exc cost, dl.lot_number, dl.mfg_date, dl.expiry_date,
    d.id doc_id, d.location_id, coalesce(d.finalised_at, d.doc_date::timestamptz) at
  from document_lines dl join documents d on d.id = dl.document_id
  where d.business_id = ${bid} and dl.product_id = ${productId} and d.type = 'purchase' and d.status in ('received', 'partially_received')
    and d.location_id is not null and coalesce(dl.quantity_received, 0) > 0
    and not exists (select 1 from stock_movements m where m.document_line_id = dl.id)
  order by d.doc_date, d.id, dl.id`;
type Row = { line_id: number; variation_id: number; product_id: number; qty: string; cost: string; lot_number: string | null; mfg_date: string | null; expiry_date: string | null; doc_id: number; location_id: number; at: string };
const summary = (rows: Row[]) => ({ purchases: new Set(rows.map((r) => Number(r.doc_id))).size, qty: rows.reduce((a, r) => a.plus(r.qty), new Decimal(0)).toString() });

export async function pastReceipts(db: Tx, businessId: number, productId: number) {
  return summary([...(await db.execute<Row>(pastSql(businessId, productId)))]);
}

export async function bringInPastReceipts(tx: Tx, businessId: number, userId: number, productId: number) {
  const rows = [...(await tx.execute<Row>(pastSql(businessId, productId)))];
  const at = new Date();
  for (const r of rows) {
    await receiveStock(tx, { businessId, locationId: Number(r.location_id), variationId: Number(r.variation_id), productId: Number(r.product_id), type: "opening", qty: r.qty, unitCost: r.cost,
      documentId: Number(r.doc_id), documentLineId: Number(r.line_id), movedAt: at, createdBy: userId, batch: { lotNumber: r.lot_number, mfgDate: r.mfg_date, expiryDate: r.expiry_date } });
  }
  return summary(rows);
}
