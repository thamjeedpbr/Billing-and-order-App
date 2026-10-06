import { sql } from "drizzle-orm";
import type { Tx } from "./stock";

/**
 * Product variants (modules/products.md §Variants). A variant (`variations.base_variation_id` set) with `own_price = false`
 * carries a copy of its core item's prices and price-group prices, so every screen, price check and report reads it
 * like any other variation. Call this in the same transaction after anything that changes a core item's prices.
 */
export async function syncVariantPrices(tx: Tx, productIds: number[]) {
  const ids = [...new Set(productIds)].filter((v) => v > 0);
  if (!ids.length) return;
  await tx.execute(sql`
    update variations v set purchase_price_exc = b.purchase_price_exc, purchase_price_inc = b.purchase_price_inc, profit_percent = b.profit_percent,
      sell_price_exc = b.sell_price_exc, sell_price_inc = b.sell_price_inc, updated_at = now()
    from variations b
    where v.base_variation_id = b.id and not v.own_price and v.deleted_at is null and v.product_id in ${ids}`);
  await tx.execute(sql`
    delete from variation_prices vp using variations v
    where vp.variation_id = v.id and v.base_variation_id is not null and not v.own_price and v.deleted_at is null and v.product_id in ${ids}`);
  await tx.execute(sql`
    insert into variation_prices (variation_id, price_group_id, price_type, value)
    select v.id, bp.price_group_id, bp.price_type, bp.value from variations v join variation_prices bp on bp.variation_id = v.base_variation_id
    where v.base_variation_id is not null and not v.own_price and v.deleted_at is null and v.product_id in ${ids}`);
}

