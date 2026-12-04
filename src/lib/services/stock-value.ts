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
