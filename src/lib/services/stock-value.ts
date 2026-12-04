import { sql, type SQL } from "drizzle-orm";

/**
 * The one stock valuation (review H10): Σ stock_movements.quantity × unit_cost — the FIFO cost frozen on the stock
 * ledger. The books (gl.ts stockValues, the P&L), the stock reports and the dashboard all read it, so they show the
 * same figure. The open batches (Σ qty_remaining × unit_cost) must agree with it; the nightly drift check
 * (stock.ts stockDrift) reports any pair where they don't.
 */

/** Per variation × location: the stock ledger's value (`cost_value`). For `with lay as (...)` joins. */
export const STOCK_VALUE_BY_PAIR = (bid: number) => sql`
  select variation_id, location_id, sum(quantity * coalesce(unit_cost, 0)) as cost_value
  from stock_movements where business_id = ${bid} group by 1, 2`;

/** Scalar: the stock ledger's value for the business, optionally within a location scope (`m.location_id` filter). */
export const stockValueTotal = (bid: number, locWhere: SQL = sql`true`) => sql`
  (select coalesce(sum(m.quantity * coalesce(m.unit_cost, 0)), 0) from stock_movements m where m.business_id = ${bid} and ${locWhere})`;

/**
 * Goods in transit (review M10): a transfer that has left its source and not been received is still the shop's stock.
 * Scalar value at a moment — `before(col)` is the SQL predicate "col is at or before that moment" (applied to the
 * movements and to the receipt): per transfer not yet received, minus the value of its movements by then (a cancelled
 * transfer's reversal nets it to 0). `locWhere` filters on `d.location_id` (the source).
 */
export const inTransitValue = (bid: number, before: (col: SQL) => SQL, locWhere: SQL = sql`true`) => sql`
  (select coalesce(sum(-t.v), 0) from (
     select m.document_id, sum(m.quantity * coalesce(m.unit_cost, 0)) as v
       from stock_movements m join documents d on d.id = m.document_id and d.type = 'stock_transfer'
      where m.business_id = ${bid} and ${before(sql`m.moved_at`)} and ${locWhere}
        and not (d.status in ('received', 'partially_received') and d.finalised_at is not null and ${before(sql`d.finalised_at`)})
      group by m.document_id
     having count(*) filter (where m.type = 'transfer_in') = 0
   ) t)`;
