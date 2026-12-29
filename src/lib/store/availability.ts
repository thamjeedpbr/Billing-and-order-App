import "server-only";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";

/**
 * docs/27 §5 — "in stock" as the shop front sees it, shared by the Store API (catalog.ts) and the Online products
 * screen, so both always agree. Stock is the free stock (on hand − reserved) at the store's location.
 */

/** The shop whose stock the store shows: the chosen one, else the first active one. */
export async function storeLocationId(businessId: number, chosen: number | null): Promise<number | null> {
  const db = await getDb();
  const where = and(eq(s.locations.businessId, businessId), eq(s.locations.isActive, true), eq(s.locations.switchedOff, false));
  if (chosen) {
    const [l] = await db.select({ id: s.locations.id }).from(s.locations).where(and(where, eq(s.locations.id, chosen)));
    if (l) return l.id;
  }
  const [first] = await db.select({ id: s.locations.id }).from(s.locations).where(where).orderBy(asc(s.locations.id)).limit(1);
  return first?.id ?? null;
}

/** Free stock (on hand − reserved, never below 0) of one variation's stock source at `loc`, as SQL. */
export const freeStock = (loc: number | null, variation: SQL, product: SQL) => loc == null ? sql`0` : sql`coalesce((
  select greatest(sl.qty_on_hand - sl.qty_reserved, 0) from stock_levels sl
  where sl.location_id = ${loc} and sl.variation_id = coalesce(${product}, ${variation})), 0)`;

/** The variation whose stock a variation sells from. */
export const stockSource = sql`case when v.own_stock then v.id else coalesce(v.base_variation_id, v.id) end`;

/** Whether a listing `l` of product `p` counts as available: made to order, not stock-kept, or some free stock in one of its variations. */
export const inStockSql = (loc: number | null) => sql`(l.always_available or not p.manage_stock or exists (
  select 1 from variations v where v.product_id = p.id and v.deleted_at is null and v.is_active
    and ${freeStock(loc, stockSource, sql`p.stock_from_variation_id`)} > 0))`;
