import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";

/**
 * The line-picker row for the sale / purchase / stock forms (components/documents/LineGrid, ProductPicker): one sellable
 * variation with its prices, tax and tracking flags. Shared by the name search (purchases.ts searchVariations) and the
 * scan resolver (line-scan.ts), so a scanned line and a picked line are built from the same columns.
 * Only active, not-deleted products of `bid`; `where` narrows it further.
 */
export function variationPickQuery(db: Db, bid: number, where?: SQL) {
  return db.select({
    variationId: s.variations.id, productId: s.products.id, name: s.products.name, variation: s.variations.name, sku: s.variations.sku, barcode: s.variations.barcode, plu: s.variations.scalePlu,
    unit: s.units.shortName, unitId: s.products.unitId, purchasePriceExc: s.variations.purchasePriceExc, sellPriceInc: s.variations.sellPriceInc, sellPriceExc: s.variations.sellPriceExc,
    taxCategoryId: s.products.taxCategoryId, taxRate: s.taxCategories.nominalRate, taxMode: s.products.taxMode, trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry, manageStock: s.products.manageStock, serialised: s.products.enableSerialNumbers,
    // cut-to-order: no stock of its own, but it can still be consumed — it draws from this raw product (manufacturing.ts).
    // stockFromRate is that raw product's rate expressed per unit of *this* product, for recipe cost previews.
    stockFromVariationId: s.products.stockFromVariationId,
    // product variants (modules/products.md §Variants): a variant that shares the core's stock can't be bought / counted
    baseVariationId: s.variations.baseVariationId, ownStock: s.variations.ownStock,
    // price-group prices (inc tax) for sale lines — same resolution as the POS catalogue (sales.ts posCatalog)
    groupPrices: sql<Record<string, string> | null>`(select json_object_agg(vp.price_group_id, case when vp.price_type = 'percentage' then round(${s.variations.sellPriceInc} * (1 - vp.value / 100), 2) else vp.value end) from variation_prices vp where vp.variation_id = ${s.variations.id})`,
    stockFromRate: sql<string | null>`(select sv.purchase_price_exc * coalesce(nullif(${s.products.stockFromFactor}, 0), 1) from variations sv where sv.id = ${s.products.stockFromVariationId})`,
  }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.taxCategories, eq(s.taxCategories.id, s.products.taxCategoryId))
    .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true), where));
}
export type VariationPick = Awaited<ReturnType<typeof variationPickQuery>>[number];
