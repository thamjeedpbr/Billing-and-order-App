"use server";
import { revalidatePath } from "next/cache";
import { and, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, requireSession } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { localDate } from "@/lib/reports/range";
import { quickPurchaseTx, supplierItemHistory } from "./purchase-post";
import { balanceSql } from "./contact-insights";
import { splitField } from "@/lib/payments/split";

/**
 * Simple POS › More › Buy stock: one supplier, a few items (qty × price paid), Pay now or On credit — done.
 * One transaction: the purchase bill (purchase-post.ts, same as the Purchases window), received into stock at once,
 * and the payment out of the cashier's drawer (their open register) or left unpaid on the supplier's account.
 * Prices are what was paid per unit, tax included (the product's own tax category splits it).
 */

export type CounterSupplier = { id: number; name: string; sub: string | null; /** what we owe them; negative = paid ahead */ due: string };
export type CounterItem = { variationId: number; name: string; unit: string | null; price: string; blocked: string | null; /** bought from the picked supplier before */ fromSupplier?: boolean;
  /** on hand at the shop the purchase goes to (with `locationId`) */ stock?: string | null };

const canBuy = (session: Awaited<ReturnType<typeof requireSession>>) => can(session, "purchase.create") && can(session, "purchase.receive");

/** Suppliers (and customer & supplier contacts) by name / phone / code. */
export async function counterSuppliers(q: string): Promise<CounterSupplier[]> {
  const session = await requireSession();
  if (!canBuy(session)) return [];
  const db = await getDb(); const bid = session.business!.id;
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  // the customer-group join makes drizzle qualify every column, which balanceSql's sub-queries need (see duesParties)
  const rows = await db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, balance: balanceSql("supplier").balance }).from(s.contacts)
    .leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
    .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), eq(s.contacts.isActive, true), eq(s.contacts.isDefault, false), inArray(s.contacts.kind, ["supplier", "both"]),
      has ? or(ilike(s.contacts.displayName, term), ilike(s.contacts.mobile, term), ilike(s.contacts.code, term)) : undefined))
    .orderBy(s.contacts.displayName).limit(has ? 25 : 15);
  return rows.map((r) => ({ id: r.id, name: r.name, sub: r.mobile, due: new Decimal(r.balance ?? 0).toFixed(2) }));
}

/** The search words and the category chip, as conditions (shared by the item list and the "why is it empty" check). */
function itemFilter(bid: number, q: string, categoryId?: number | null) {
  const term = `%${q.trim()}%`; const has = q.trim().length > 0;
  const match = has ? or(ilike(s.products.name, term), ilike(s.products.nameAr, term), sql`(${s.variations.name} <> 'DEFAULT' and ${s.variations.name} ilike ${term})`, ilike(s.variations.sku, term), eq(s.variations.barcode, q.trim())) : undefined;
  const cat = categoryId ? sql`(${s.products.categoryId} = ${categoryId} or ${s.products.categoryId} in (select id from categories where parent_id = ${categoryId} and business_id = ${bid}))` : undefined;
  return { match, cat };
}

/**
 * Items to buy: products whose stock this counter can receive. `price` is the last purchase price with tax (a starting
 * figure the cashier types over). `blocked` says why one can't be bought here (batch / expiry tracking, a shared-stock variant).
 * With a supplier, what was bought from them before comes first (most recent first, `fromSupplier`), priced at what was
 * last paid to them per unit.
 */
/** `locationId`: also give what is on hand there; `categoryId`: only that category (and its sub-categories). */
export async function counterPurchaseItems(q: string, supplierId?: number | null, opts: { locationId?: number; categoryId?: number | null } = {}): Promise<CounterItem[]> {
  const session = await requireSession();
  if (!canBuy(session)) return [];
  const db = await getDb(); const bid = session.business!.id;
  const has = q.trim().length > 0;

  const hist = supplierId ? await supplierItemHistory(db, bid, supplierId) : [];
  const lastPrice = new Map(hist.map((h) => [h.variationId, h.price]));
  const order = new Map(hist.map((h, i) => [h.variationId, i]));

  const { match, cat } = itemFilter(bid, q, opts.categoryId);
  const locationId = opts.locationId && (can(session, "location.access_all") || session.locationIds.includes(opts.locationId)) ? opts.locationId : null;
  const stock = locationId ? sql<string | null>`(select sl.qty_on_hand::text from stock_levels sl where sl.variation_id = ${s.variations.id} and sl.location_id = ${locationId})` : sql<string | null>`null`;
  const load = (extra: ReturnType<typeof and> | undefined, limit: number) => db.select({ stock,
    variationId: s.variations.id, product: s.products.name, variation: s.variations.name, unit: s.units.shortName,
    cost: s.variations.purchasePriceExc, rate: s.taxCategories.nominalRate,
    trackBatches: s.products.trackBatches, trackExpiry: s.products.trackExpiry, baseVariationId: s.variations.baseVariationId, ownStock: s.variations.ownStock,
  }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.taxCategories, eq(s.taxCategories.id, s.products.taxCategoryId))
    .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true), eq(s.products.manageStock, true), match, cat, extra))
    .orderBy(s.products.name, s.variations.id).limit(limit);

  const [theirs, rest] = await Promise.all([
    order.size ? load(inArray(s.variations.id, [...order.keys()]), 60) : Promise.resolve([]),
    load(undefined, has || cat ? 40 : 30),
  ]);
  const seen = new Set<number>();
  const rows = [...[...theirs].sort((a, b) => order.get(a.variationId)! - order.get(b.variationId)!), ...rest].filter((r) => (seen.has(r.variationId) ? false : (seen.add(r.variationId), true)));
  return rows.map((r) => ({
    variationId: r.variationId,
    name: r.variation && r.variation !== "DEFAULT" ? `${r.product} - ${r.variation}` : r.product,
    unit: r.unit,
    price: lastPrice.get(r.variationId) ?? new Decimal(r.cost ?? 0).mul(new Decimal(1).plus(new Decimal(r.rate ?? 0).div(100))).toDecimalPlaces(2).toFixed(2),
    blocked: r.trackBatches || r.trackExpiry ? "Needs batch / expiry — enter it from Purchases" : r.baseVariationId != null && !r.ownStock ? "Shares stock with its main product — buy that instead" : null,
    fromSupplier: lastPrice.has(r.variationId),
    stock: locationId ? new Decimal(r.stock ?? 0).toString() : null,
  }));
}

/**
 * Why the list came back empty: are there active items for the same search / category that only miss "Track stock"?
 * Leaves out items drawn from another product's stock (tracking can't be switched on for those) and not-for-sale ones
 * (the app's own hidden service item).
 */
export async function counterHasUntrackedItems(q: string, categoryId?: number | null): Promise<boolean> {
  const session = await requireSession();
  if (!canBuy(session)) return false;
  const db = await getDb(); const bid = session.business!.id;
  const { match, cat } = itemFilter(bid, q, categoryId);
  const rows = await db.select({ id: s.variations.id }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
    .where(and(eq(s.variations.businessId, bid), isNull(s.variations.deletedAt), isNull(s.products.deletedAt), eq(s.products.isActive, true),
      eq(s.products.manageStock, false), isNull(s.products.stockFromVariationId), eq(s.products.notForSelling, false), match, cat)).limit(1);
  return rows.length > 0;
}

const schema = z.object({
  contactId: z.coerce.number({ message: "Pick the supplier" }).int().positive("Pick the supplier"),
  locationId: z.coerce.number().int().positive(),
  referenceNo: z.string().trim().max(60).nullable().default(null),
  lines: z.array(z.object({
    variationId: z.coerce.number().int().positive(),
    quantity: z.coerce.number({ message: "Enter the quantity" }).positive("Enter the quantity"),
    price: z.coerce.number({ message: "Enter the price" }).min(0, "Enter the price"),
  })).min(1, "Add at least one item").max(100),
  /** null = on credit (unpaid: the supplier's balance goes up). */
  paymentMethodId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  accountId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
  /** Multi-pay: several methods adding up to the bill, in place of `paymentMethodId` */
  split: splitField,
});

export const counterPurchase = action({
  schema, permission: "purchase.create",
  run: async (input, session) => {
    if (!can(session, "purchase.receive")) throw new AppError("You need permission: purchase.receive");
    if ((input.paymentMethodId != null || input.split) && !(can(session, "purchase.add_payment") && can(session, "payment.pay_supplier"))) throw new AppError("You need permission: purchase.add_payment");
    const db = await getDb();
    const today = localDate(session.business!.timeZone ?? "Asia/Kolkata");
    const res = await db.transaction((tx) => quickPurchaseTx(tx, session, { ...input, docDate: today }));
    revalidatePath("/purchases"); revalidatePath("/inventory", "layout"); revalidatePath("/contacts", "layout"); revalidatePath("/register"); revalidatePath("/pos");
    return res;
  },
});

/** Buy stock › "+ New supplier": name and phone are enough (contact.supplier.create). */
export async function counterAddSupplier(input: { name: string; mobile: string }): Promise<ActionResult<{ id: number }>> {
  const { createContact } = await import("./contacts");
  return createContact({
    kind: "supplier", entityType: "individual", firstName: input.name.trim(), mobile: input.mobile.trim(),
    gstType: "unregistered", openingBalance: "0", openingBalanceType: "payable", billing: {}, shipping: { sameAsBilling: "on" },
  });
}
