"use server";
import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, requirePermission } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { syncVariantPrices } from "./variants";
import { rulesForCategory, pickRule } from "./tax";
import { logEvent } from "@/lib/db/log";

/**
 * Quick price editor on the product list: the default selling price and every price-group price of one product, per
 * variation. Prices are tax-inclusive (as on the product form); the ex-tax price and margin are derived the same way.
 */

/** Variants that follow their core item's price are not priced on their own (services/variants.ts). */
const ownPriced = sql`(${s.variations.baseVariationId} is null or ${s.variations.ownPrice})`;

export type LinkedProduct = { id: number; name: string; unit: string | null; price: string; variationCount: number; relation: "source" | "uses"; factor: string; source: string };
export type PriceSheet = {
  product: { id: number; name: string; type: string; unit: string | null; taxRate: number };
  /** Products sharing stock with this one (its stock source and everything drawing from that source), for "apply to linked". */
  linked: LinkedProduct[];
  groups: Array<{ id: number; name: string }>;
  variations: Array<{ id: number; name: string; sku: string; purchasePriceExc: string; sellPriceInc: string; prices: Record<string, string> }>;
  followers: number;
};

/** Nominal (intra-state, unregistered) rate of a tax category — what the product form uses to split inc / exc. */
async function nominalRate(db: Tx, businessId: number, taxCategoryId: number | null) {
  if (!taxCategoryId) return 0;
  const r = pickRule(await rulesForCategory(db as never, businessId, taxCategoryId), { supplyType: "intra_state", customerType: "unregistered", locationId: null, date: new Date().toISOString().slice(0, 10) });
  return r ? r.components.reduce((a, c) => a + c.rate, 0) : 0;
}

/**
 * The stock family of a product: the source product (whose variation others draw stock from, products.stock_from_variation_id)
 * and every product drawing from any of its variations — minus the product itself.
 */
async function stockFamily(db: Tx, businessId: number, productId: number): Promise<LinkedProduct[]> {
  const rows = await db.execute<{ id: number; name: string; unit: string | null; price: string; variation_count: number; relation: "source" | "uses"; factor: string; source: string }>(sql`
    with me as (select p.id, p.stock_from_variation_id from products p where p.id = ${productId} and p.business_id = ${businessId}),
    root as (select coalesce((select v.product_id from variations v, me where v.id = me.stock_from_variation_id), (select id from me)) as id),
    fam as (
      select p.id, 'source' as relation, 1::numeric as factor from products p, root where p.id = root.id
      union
      select p.id, 'uses', p.stock_from_factor from products p join variations v on v.id = p.stock_from_variation_id, root where v.product_id = root.id)
    select p.id, p.name, u.short_name as unit, fam.relation, fam.factor::text as factor, (select name from products where id = (select id from root)) as source,
      (select min(v.sell_price_inc) from variations v where v.product_id = p.id and v.deleted_at is null)::text as price,
      (select count(*)::int from variations v where v.product_id = p.id and v.deleted_at is null and (v.base_variation_id is null or v.own_price)) as variation_count
    from fam join products p on p.id = fam.id left join units u on u.id = p.unit_id
    where p.business_id = ${businessId} and p.deleted_at is null and p.id <> ${productId}
    order by (fam.relation = 'source') desc, p.name`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name, unit: r.unit, price: r.price ?? "0", variationCount: Number(r.variation_count), relation: r.relation, factor: r.factor, source: r.source }));
}

export async function productPriceSheet(productId: number): Promise<PriceSheet | null> {
  const session = await requirePermission("product.view");
  const db = await getDb(); const bid = session.business!.id;
  const id = Number(productId); if (!Number.isInteger(id)) return null;
  const [p] = await db.select({ id: s.products.id, name: s.products.name, type: s.products.type, taxCategoryId: s.products.taxCategoryId, unit: s.units.shortName })
    .from(s.products).leftJoin(s.units, eq(s.units.id, s.products.unitId))
    .where(and(eq(s.products.id, id), eq(s.products.businessId, bid), isNull(s.products.deletedAt)));
  if (!p) return null;
  const [groups, vars] = await Promise.all([
    db.select({ id: s.priceGroups.id, name: s.priceGroups.name }).from(s.priceGroups)
      .where(and(eq(s.priceGroups.businessId, bid), eq(s.priceGroups.isActive, true), isNull(s.priceGroups.deletedAt))).orderBy(asc(s.priceGroups.name)),
    db.select({ id: s.variations.id, name: s.variations.name, sku: s.variations.sku, purchasePriceExc: s.variations.purchasePriceExc, sellPriceInc: s.variations.sellPriceInc })
      .from(s.variations).where(and(eq(s.variations.productId, id), isNull(s.variations.deletedAt), ownPriced)).orderBy(asc(s.variations.id)),
  ]);
  const [prices, linked] = await Promise.all([
    vars.length ? db.select().from(s.variationPrices).where(inArray(s.variationPrices.variationId, vars.map((v) => v.id))) : [],
    stockFamily(db as never, bid, p.id),
  ]);
  return {
    product: { id: p.id, name: p.name, type: p.type, unit: p.unit, taxRate: await nominalRate(db as never, bid, p.taxCategoryId) },
    /** variants that follow the main item's price (not listed: they update with it) */
    followers: Number((await db.execute<{ n: number }>(sql`select count(*)::int n from variations where product_id = ${p.id} and deleted_at is null and base_variation_id is not null and not own_price`))[0]?.n ?? 0),
    linked,
    groups,
    variations: vars.map((v) => ({
      ...v,
      purchasePriceExc: can(session, "product.view_purchase_price") ? v.purchasePriceExc : "",
      prices: Object.fromEntries(prices.filter((x) => x.variationId === v.id).map((x) => [String(x.priceGroupId),
        // a "percentage off default" price shows as the price it works out to; saving here stores it as that fixed price
        x.priceType === "percentage" ? new Decimal(v.sellPriceInc).mul(new Decimal(100).minus(x.value)).div(100).toFixed(2) : x.value])),
    })),
  };
}

const money = z.union([z.literal(""), z.null(), z.coerce.number().min(0, "Price can't be negative")]).transform((v) => (v === "" || v == null ? null : v));
const sheetSchema = z.object({
  productId: z.coerce.number().int(),
  variations: z.array(z.object({
    id: z.coerce.number().int(),
    sellPriceInc: z.coerce.number().min(0, "Price can't be negative"),
    /** price group id → price; empty = no special price (the default applies) */
    prices: z.record(z.string(), money),
  })).min(1).max(200),
  /** linked products (same stock family) that get exactly these prices too — only when this product has one price */
  applyTo: z.array(z.coerce.number().int()).max(200).default([]),
});

export const saveProductPrices = action({
  schema: sheetSchema,
  permission: "product.update",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    await db.transaction(async (tx) => {
      const [p] = await tx.select({ id: s.products.id, taxCategoryId: s.products.taxCategoryId }).from(s.products)
        .where(and(eq(s.products.id, input.productId), eq(s.products.businessId, bid), isNull(s.products.deletedAt)));
      if (!p) throw new AppError("Product not found");
      const own = await tx.select({ id: s.variations.id, purchasePriceExc: s.variations.purchasePriceExc }).from(s.variations)
        .where(and(eq(s.variations.productId, p.id), isNull(s.variations.deletedAt), ownPriced));
      const byId = new Map(own.map((v) => [v.id, v]));
      if (input.variations.some((v) => !byId.has(v.id))) throw new AppError("This product changed — reopen the prices and try again");
      const groupIds = [...new Set(input.variations.flatMap((v) => Object.keys(v.prices).map(Number)))];
      if (groupIds.length) {
        const ok = await tx.select({ id: s.priceGroups.id }).from(s.priceGroups).where(and(eq(s.priceGroups.businessId, bid), inArray(s.priceGroups.id, groupIds), isNull(s.priceGroups.deletedAt)));
        if (ok.length !== groupIds.length) throw new AppError("Pick a valid price group");
      }
      const f = new Decimal(1).plus(new Decimal(await nominalRate(tx, bid, p.taxCategoryId)).div(100));
      for (const v of input.variations) {
        const sellInc = new Decimal(v.sellPriceInc), sellExc = sellInc.div(f), purExc = new Decimal(byId.get(v.id)!.purchasePriceExc);
        const profit = purExc.gt(0) ? sellExc.minus(purExc).div(purExc).mul(100) : new Decimal(0);
        await tx.update(s.variations).set({ sellPriceInc: sellInc.toFixed(4), sellPriceExc: sellExc.toFixed(4), profitPercent: profit.toFixed(4), updatedAt: new Date() }).where(eq(s.variations.id, v.id));
        // only the groups shown in the sheet are replaced; prices of groups not on it (e.g. inactive ones) stay
        const shown = Object.keys(v.prices).map(Number);
        if (shown.length) await tx.delete(s.variationPrices).where(and(eq(s.variationPrices.variationId, v.id), inArray(s.variationPrices.priceGroupId, shown)));
        const rows = Object.entries(v.prices).filter(([, price]) => price != null).map(([g, price]) => ({ variationId: v.id, priceGroupId: Number(g), priceType: "fixed", value: new Decimal(price!).toFixed(4) }));
        if (rows.length) await tx.insert(s.variationPrices).values(rows);
      }
      // Apply to linked products: exactly the same default + group prices, on every variation of each ticked product.
      const applyTo = [...new Set(input.applyTo)].filter((x) => x !== p.id);
      if (applyTo.length) {
        if (input.variations.length !== 1) throw new AppError("Linked products can only take the price of a product with one price (no variations)");
        const family = new Set((await stockFamily(tx, bid, p.id)).map((x) => x.id));
        if (applyTo.some((x) => !family.has(x))) throw new AppError("A ticked product no longer shares stock with this one — reopen the prices and try again");
        const src = input.variations[0]!;
        const targets = await tx.select({ id: s.variations.id, productId: s.variations.productId, purchasePriceExc: s.variations.purchasePriceExc, taxCategoryId: s.products.taxCategoryId })
          .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
          .where(and(inArray(s.variations.productId, applyTo), eq(s.products.businessId, bid), isNull(s.variations.deletedAt), ownPriced));
        const rates = new Map<number | null, Decimal>();
        for (const t of targets) {
          if (!rates.has(t.taxCategoryId)) rates.set(t.taxCategoryId, new Decimal(1).plus(new Decimal(await nominalRate(tx, bid, t.taxCategoryId)).div(100)));
          const sellInc = new Decimal(src.sellPriceInc), sellExc = sellInc.div(rates.get(t.taxCategoryId)!), purExc = new Decimal(t.purchasePriceExc);
          const profit = purExc.gt(0) ? sellExc.minus(purExc).div(purExc).mul(100) : new Decimal(0);
          await tx.update(s.variations).set({ sellPriceInc: sellInc.toFixed(4), sellPriceExc: sellExc.toFixed(4), profitPercent: profit.toFixed(4), updatedAt: new Date() }).where(eq(s.variations.id, t.id));
          const shown = Object.keys(src.prices).map(Number);
          if (shown.length) await tx.delete(s.variationPrices).where(and(eq(s.variationPrices.variationId, t.id), inArray(s.variationPrices.priceGroupId, shown)));
          const rows = Object.entries(src.prices).filter(([, price]) => price != null).map(([g, price]) => ({ variationId: t.id, priceGroupId: Number(g), priceType: "fixed", value: new Decimal(price!).toFixed(4) }));
          if (rows.length) await tx.insert(s.variationPrices).values(rows);
        }
        for (const id of applyTo) await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "product", entityId: id, action: "prices_updated", changes: { copiedFrom: p.id, sellPriceInc: src.sellPriceInc, prices: src.prices } });
      }
      await syncVariantPrices(tx, [p.id, ...applyTo]); // variants that follow their core item's price
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "product", entityId: p.id, action: "prices_updated", changes: { variations: input.variations, applyTo } });
    });
    revalidatePath("/products"); revalidatePath(`/products/${input.productId}`); input.applyTo.forEach((x) => revalidatePath(`/products/${x}`));
    return { id: input.productId };
  },
});
