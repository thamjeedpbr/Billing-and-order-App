"use server";
import { revalidatePath } from "next/cache";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import Decimal from "decimal.js";
import { z } from "zod";
import { profitPercent } from "@/lib/profit";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { can, ForbiddenError, requirePermission, UnauthenticatedError, type Session, assertServerSession } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { productSchema, type ProductInput, type VariationInput } from "@/lib/validation/products";
import type { ActionResult } from "@/lib/validation/common";
import { rulesForCategory, pickRule } from "./tax";
import { syncVariantPrices } from "./variants";
import { assertBarcodeFree } from "./labels";
import { AppError } from "@/lib/errors";
import { logEvent } from "@/lib/db/log";
import { lookupOne } from "./lookups";
import { bringInPastReceipts } from "./product-past-stock";

function fail(parsedErr: { issues: Array<{ path: PropertyKey[]; message: string }> }): ActionResult<never> {
  const fieldErrors: Record<string, string[]> = {};
  for (const i of parsedErr.issues) (fieldErrors[i.path.join(".")] ??= []).push(i.message);
  return { ok: false, error: { code: "VALIDATION", message: "Please check the highlighted fields.", fieldErrors } };
}

async function nextSku(businessId: number, prefix: string | null) {
  const db = await getDb();
  const r = await db.execute<{ n: number }>(sql`select coalesce(max(id),0)::int as n from products where business_id = ${businessId}`);
  return `${prefix ?? "P"}${String((r[0]?.n ?? 0) + 1).padStart(5, "0")}`;
}

/** Total nominal tax rate for a category (intra-state rule) — used to derive exc/inc prices for storage. */
async function nominalRate(businessId: number, taxCategoryId: number | null) {
  if (!taxCategoryId) return 0;
  const db = await getDb();
  const rules = await rulesForCategory(db, businessId, taxCategoryId);
  const r = pickRule(rules, { supplyType: "intra_state", customerType: "unregistered", locationId: null, date: new Date().toISOString().slice(0, 10) });
  return r ? r.components.reduce((a, c) => a + c.rate, 0) : 0;
}

function derivePrices(v: VariationInput, rate: number) {
  const f = new Decimal(1).plus(new Decimal(rate).div(100));
  const sellInc = new Decimal(v.sellPriceInc), purExc = new Decimal(v.purchasePriceExc);
  const sellExc = sellInc.div(f), purInc = purExc.mul(f);
  return { purchasePriceExc: purExc.toFixed(4), purchasePriceInc: purInc.toFixed(4), sellPriceExc: sellExc.toFixed(4), sellPriceInc: sellInc.toFixed(4), profitPercent: profitPercent(sellExc, purExc) };
}

function toRow(i: ProductInput) {
  const n = (v: number | null) => (v == null ? null : String(v));
  return {
    name: i.name, nameAr: i.nameAr, type: i.type, unitId: i.unitId, orderUnit: i.orderUnit, brandId: i.brandId, categoryId: i.categoryId, subCategoryId: i.subCategoryId,
    taxCategoryId: i.taxCategoryId, taxMode: i.taxMode, hsnCode: i.hsnCode, barcodeType: i.barcodeType,
    // stock comes from another product → this one keeps none of its own
    manageStock: i.stockFromVariationId ? false : i.manageStock, stockFromVariationId: i.stockFromVariationId, stockFromFactor: String(i.stockFromVariationId ? i.stockFromFactor : 1), alertQuantity: n(i.alertQuantity),
    trackBatches: i.trackBatches, trackExpiry: i.trackExpiry, expiryPeriod: i.expiryPeriod, expiryPeriodUnit: i.expiryPeriodUnit,
    soldByWeight: i.soldByWeight, requiresProcessing: i.requiresProcessing, processingType: i.processingType, processingStationId: i.processingStationId, preparationTimeMinutes: i.preparationTimeMinutes,
    qtyEditableInKitchen: i.qtyEditableInKitchen, kitchenQtyTolerancePercent: n(i.kitchenQtyTolerancePercent), packingCharge: n(i.packingCharge),
    reorderLevel: n(i.reorderLevel), reorderQuantity: n(i.reorderQuantity), notForSelling: i.notForSelling, isActive: i.isActive, description: i.description,
  };
}

/** Every id picked on the form must be a row of this business (they arrive from the client). */
async function assertRefs(db: Tx, bid: number, i: ProductInput, selfId: number | null = null) {
  if (i.stockFromVariationId) {
    const [src] = await db.select({ productId: s.products.id, manageStock: s.products.manageStock, chained: s.products.stockFromVariationId }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId))
      .where(and(eq(s.variations.id, i.stockFromVariationId), eq(s.variations.businessId, bid), isNull(s.variations.deletedAt)));
    if (!src || src.productId === selfId || !src.manageStock || src.chained) throw new RefError("Pick a stock-tracked product (not this one, and not one that itself draws from another)", "stockFromVariationId");
  }
  const check = async (table: typeof s.units | typeof s.brands | typeof s.categories | typeof s.taxCategories | typeof s.kitchenStations | typeof s.priceGroups, ids: Array<number | null | undefined>, label: string, field: string) => {
    const want = [...new Set(ids.filter((v): v is number => v != null && v !== 0))];
    if (!want.length) return;
    const ok = await db.select({ id: table.id }).from(table).where(and(eq(table.businessId, bid), inArray(table.id, want)));
    if (ok.length !== want.length) throw new RefError(`Pick a valid ${label}`, field);
  };
  await check(s.units, [i.unitId], "unit", "unitId");
  await check(s.brands, [i.brandId], "brand", "brandId");
  await check(s.categories, [i.categoryId, i.subCategoryId], "category", "categoryId");
  await check(s.taxCategories, [i.taxCategoryId], "tax category", "taxCategoryId");
  await check(s.kitchenStations, [i.processingStationId], "station", "processingStationId");
  await check(s.priceGroups, i.variations.flatMap((v) => Object.entries(v.groupPrices).filter(([, p]) => p != null).map(([g]) => Number(g))), "price group", "variations");
}
/**
 * A brand typed in by the barcode lookup (`brandName`, brandId blank): use the shop's brand of that name, or add it.
 * Adding needs product.brands.manage — without it the product is saved with no brand rather than failing.
 */
async function resolveBrand(db: Tx, session: Session, i: ProductInput): Promise<ProductInput> {
  if (i.brandId || !i.brandName) return i;
  const bid = session.business!.id;
  const [have] = await db.select({ id: s.brands.id }).from(s.brands).where(and(eq(s.brands.businessId, bid), isNull(s.brands.deletedAt), sql`lower(${s.brands.name}) = lower(${i.brandName})`)).limit(1);
  if (have) return { ...i, brandId: have.id };
  if (!can(session, "product.brands.manage")) return i;
  const [made] = await db.insert(s.brands).values({ businessId: bid, name: i.brandName }).returning({ id: s.brands.id });
  return { ...i, brandId: made!.id };
}
class RefError extends Error { constructor(message: string, public field: string) { super(message); } }

/**
 * Single product: row 0 is the core item (DEFAULT), every further row is a variant of it ("Broiler" → "Alpha") that
 * follows its price / stock unless switched to its own (services/variants.ts). Variable product: one row per size etc.
 */
async function saveVariations(db: Tx, session: Session, productId: number, productSku: string, input: ProductInput, rate: number, existingIds: number[]) {
  const bid = session.business!.id;
  const single = input.type === "single";
  const names = input.variations.slice(1).map((v) => v.name.trim().toLowerCase());
  if (single && names.some((n) => !n || n === "default")) throw new RefError("Give every variant a name", "variations");
  if (single && new Set(names).size !== names.length) throw new RefError("Two variants have the same name", "variations");
  // one item per barcode in a shop (variations_barcode_uq): say which product already has it, before the database does
  const codes = input.variations.map((v) => v.barcode?.trim()).filter((c): c is string => !!c);
  if (new Set(codes).size !== codes.length) throw new RefError("Two rows have the same barcode — a barcode can be on one item only", "variations");
  for (const code of codes) await assertBarcodeFree(db, bid, code, existingIds, "variations");
  const keep: number[] = [];
  let coreId: number | null = null;
  // without product.view_purchase_price the form has no cost field: a saved variation keeps its stored cost
  const seeCost = can(session, "product.view_purchase_price");
  const oldCost = seeCost || !existingIds.length ? new Map<number, string>() : new Map((await db.select({ id: s.variations.id, c: s.variations.purchasePriceExc }).from(s.variations).where(inArray(s.variations.id, existingIds))).map((r) => [r.id, String(r.c ?? "0")]));
  for (const [idx, v] of input.variations.entries()) {
    const variant = single && idx > 0;
    const prices = derivePrices(seeCost ? v : { ...v, purchasePriceExc: (v.id && oldCost.get(v.id)) ?? (seeCost ? v.purchasePriceExc : 0) } as typeof v, rate);
    const sku = v.sku || (single && idx === 0 ? productSku : `${productSku}-${idx + (single ? 0 : 1)}`);
    const name = single ? (variant ? v.name.trim() : "DEFAULT") : v.name || Object.values(v.attributeValues).join(" / ") || `V${idx + 1}`;
    const values = {
      name, sku, attributeValues: v.attributeValues, barcode: v.barcode, ...prices, updatedAt: new Date(),
      isFeatured: v.isFeatured, baseVariationId: variant ? (coreId as number | null) : null, ownPrice: variant ? v.ownPrice : true, ownStock: variant ? v.ownStock : true,
    };
    let id: number;
    if (v.id && existingIds.includes(v.id)) { id = v.id; await db.update(s.variations).set(values).where(eq(s.variations.id, id)); }
    else { const [r] = await db.insert(s.variations).values({ ...values, businessId: bid, productId }).returning({ id: s.variations.id }); id = r!.id; }
    if (idx === 0) coreId = id;
    keep.push(id);
    // price-group prices
    await db.delete(s.variationPrices).where(eq(s.variationPrices.variationId, id));
    const gp = Object.entries(v.groupPrices).filter(([, p]) => p != null).map(([g, p]) => ({ variationId: id, priceGroupId: Number(g), priceType: "fixed", value: String(p) }));
    if (gp.length) await db.insert(s.variationPrices).values(gp);
  }
  const remove = existingIds.filter((id) => !keep.includes(id));
  if (remove.length) await db.update(s.variations).set({ deletedAt: new Date() }).where(inArray(s.variations.id, remove));
  // A variant now selling from the core's stock must not be left holding stock of its own (it would never move again).
  const held = await db.execute<{ name: string; q: string }>(sql`
    select v.name, sum(sl.qty_on_hand)::text q from variations v join stock_levels sl on sl.variation_id = v.id
    where v.product_id = ${productId} and v.deleted_at is null and v.base_variation_id is not null and not v.own_stock
    group by v.name having sum(sl.qty_on_hand) <> 0`);
  if (held.length) throw new RefError(`Variant ${held.map((r) => `${r.name} still holds ${Number(r.q)}`).join(", ")} — adjust it to zero before it uses the main stock`, "variations");
  await syncVariantPrices(db, [productId]);
}

export async function createProduct(raw: unknown): Promise<ActionResult<{ id: number }>> {
  const parsed = productSchema.safeParse(raw); if (!parsed.success) return fail(parsed.error);
  try {
    const session = await requirePermission("product.create");
    const db = await getDb(); const bid = session.business!.id; let input = parsed.data;
    const sku = input.sku || (await nextSku(bid, session.business!.skuPrefix));
    const rate = await nominalRate(bid, input.taxCategoryId);
    // One transaction: a SKU clash on the 2nd variation must not leave a half-made product behind.
    const id = await db.transaction(async (tx) => {
      input = await resolveBrand(tx, session, input);
      await assertRefs(tx, bid, input);
      const [p] = await tx.insert(s.products).values({ ...toRow(input), ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}), sku, businessId: bid, createdBy: session.user.id }).returning({ id: s.products.id });
      await saveVariations(tx, session, p!.id, sku, input, rate, []);
      await saveScaleFields(tx, session, p!.id, input);
      await saveQrMenuField(tx, session, p!.id, input);
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "product", entityId: p!.id, action: "created" });
      return p!.id;
    });
    revalidatePath("/products");
    return { ok: true, data: { id } };
  } catch (e) { return dbError(e); }
}

export async function updateProduct(id: number, raw: unknown): Promise<ActionResult<{ id: number; stockAdded?: { purchases: number; qty: string } }>> {
  const parsed = productSchema.safeParse(raw); if (!parsed.success) return fail(parsed.error);
  try {
    const session = await requirePermission("product.update");
    const db = await getDb(); const bid = session.business!.id; let input = parsed.data;
    const [existing] = await db.select().from(s.products).where(and(eq(s.products.id, id), eq(s.products.businessId, bid))).limit(1);
    if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Product not found" } };
    const sku = input.sku || existing.sku;
    const rate = await nominalRate(bid, input.taxCategoryId);
    let stockAdded: { purchases: number; qty: string } | null = null;
    await db.transaction(async (tx) => {
      input = await resolveBrand(tx, session, input);
      await assertRefs(tx, bid, input, id);
      if (existing.manageStock && !toRow(input).manageStock) await assertNoStock(tx, id, input.stockFromVariationId ? "stockFromVariationId" : "manageStock");
      await tx.update(s.products).set({ ...toRow(input), ...(input.imageUrl ? { imageUrl: input.imageUrl } : {}), sku, updatedAt: new Date() }).where(eq(s.products.id, id));
      const ex = await tx.select({ id: s.variations.id }).from(s.variations).where(and(eq(s.variations.productId, id), isNull(s.variations.deletedAt)));
      await saveVariations(tx, session, id, sku, input, rate, ex.map((r) => r.id));
      await saveScaleFields(tx, session, id, input);
      await saveQrMenuField(tx, session, id, input);
      // stock tracking turned on: the purchases already received come into stock now, at their own date and cost
      if (!existing.manageStock && toRow(input).manageStock) { const r = await bringInPastReceipts(tx, session.business!.id, session.user.id, id); if (r.purchases) stockAdded = r; }
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "product", entityId: id, action: "updated", ...(stockAdded ? { changes: { stockAddedFromPurchases: stockAdded } } : {}) });
    });
    revalidatePath("/products"); revalidatePath(`/products/${id}`); if (stockAdded) { revalidatePath("/inventory/stock"); revalidatePath("/inventory/batches"); revalidatePath("/investments"); }
    return { ok: true, data: { id, ...(stockAdded ? { stockAdded } : {}) } };
  } catch (e) { return dbError(e); }
}

/**
 * The line's "Add details" window (modules/products.md §Scan to add): the few fields of a single product that a scan
 * made in the background — name, unit, brand, category, tax, cost and selling price. Variable products: use the form.
 */
const quickDetailsSchema = z.object({
  productId: z.coerce.number().int().positive(),
  name: z.string().trim().min(1, "Required").max(255),
  unitId: z.coerce.number().int().positive("Choose a unit"),
  brandId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()),
  brandName: z.preprocess((v) => (v === "" || v == null ? null : String(v).trim().slice(0, 80)), z.string().nullable()),
  categoryId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()),
  subCategoryId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()),
  taxCategoryId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()),
  cost: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0, "Can't be below 0")),
  price: z.preprocess((v) => (v === "" || v == null ? 0 : v), z.coerce.number().min(0, "Can't be below 0")),
});

export async function quickProductDetails(productId: number): Promise<ActionResult<{ id: number; name: string; unitId: number | null; brandId: number | null; categoryId: number | null; subCategoryId: number | null; taxCategoryId: number | null; cost: string; price: string; barcode: string | null; imageUrl: string | null }>> {
  try {
    const session = await requirePermission("product.update");
    const db = await getDb(); const bid = session.business!.id;
    const [r] = await db.select({ id: s.products.id, type: s.products.type, name: s.products.name, unitId: s.products.unitId, brandId: s.products.brandId, categoryId: s.products.categoryId, subCategoryId: s.products.subCategoryId,
      taxCategoryId: s.products.taxCategoryId, imageUrl: s.products.imageUrl, cost: s.variations.purchasePriceExc, price: s.variations.sellPriceInc, barcode: s.variations.barcode })
      .from(s.products).innerJoin(s.variations, and(eq(s.variations.productId, s.products.id), isNull(s.variations.deletedAt), isNull(s.variations.baseVariationId)))
      .where(and(eq(s.products.id, Number(productId)), eq(s.products.businessId, bid), isNull(s.products.deletedAt))).orderBy(asc(s.variations.id)).limit(1);
    if (!r) return { ok: false, error: { code: "NOT_FOUND", message: "Product not found" } };
    if (r.type !== "single") return { ok: false, error: { code: "CONFLICT", message: "This product has sizes / variations — open it in Products to change it." } };
    return { ok: true, data: { id: r.id, name: r.name, unitId: r.unitId, brandId: r.brandId, categoryId: r.categoryId, subCategoryId: r.subCategoryId, taxCategoryId: r.taxCategoryId, barcode: r.barcode, imageUrl: r.imageUrl, cost: can(session, "product.view_purchase_price") ? String(Number(r.cost ?? 0)) : "", price: String(Number(r.price ?? 0)) } };
  } catch (e) { return dbError(e); }
}

export async function saveQuickProduct(raw: unknown): Promise<ActionResult<{ id: number }>> {
  const parsed = quickDetailsSchema.safeParse(raw); if (!parsed.success) return fail(parsed.error);
  try {
    const session = await requirePermission("product.update");
    const db = await getDb(); const bid = session.business!.id; const i = parsed.data;
    const [p] = await db.select({ id: s.products.id, type: s.products.type }).from(s.products).where(and(eq(s.products.id, i.productId), eq(s.products.businessId, bid), isNull(s.products.deletedAt))).limit(1);
    if (!p) return { ok: false, error: { code: "NOT_FOUND", message: "Product not found" } };
    if (p.type !== "single") return { ok: false, error: { code: "CONFLICT", message: "This product has sizes / variations — open it in Products to change it." } };
    const rate = await nominalRate(bid, i.taxCategoryId);
    await db.transaction(async (tx) => {
      const b = await resolveBrand(tx, session, { brandId: i.brandId, brandName: i.brandName } as ProductInput);
      await assertRefs(tx, bid, { unitId: i.unitId, brandId: b.brandId, categoryId: i.categoryId, subCategoryId: i.subCategoryId, taxCategoryId: i.taxCategoryId, processingStationId: null, stockFromVariationId: null, variations: [] } as unknown as ProductInput, i.productId);
      await tx.update(s.products).set({ name: i.name, unitId: i.unitId, brandId: b.brandId, categoryId: i.categoryId, subCategoryId: i.subCategoryId, taxCategoryId: i.taxCategoryId, updatedAt: new Date() })
        .where(and(eq(s.products.id, i.productId), eq(s.products.businessId, bid)));
      const [core] = await tx.select({ id: s.variations.id, cost: s.variations.purchasePriceExc }).from(s.variations)
        .where(and(eq(s.variations.productId, i.productId), isNull(s.variations.deletedAt), isNull(s.variations.baseVariationId))).orderBy(asc(s.variations.id)).limit(1);
      if (core) {
        // without product.view_purchase_price the window has no cost box: the stored cost stays
        const cost = can(session, "product.view_purchase_price") ? i.cost : Number(core.cost ?? 0);
        await tx.update(s.variations).set({ ...derivePrices({ purchasePriceExc: cost, sellPriceInc: i.price } as VariationInput, rate), updatedAt: new Date() }).where(eq(s.variations.id, core.id));
        await syncVariantPrices(tx, [i.productId]);
      }
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "product", entityId: i.productId, action: "updated" });
    });
    revalidatePath("/products"); revalidatePath(`/products/${i.productId}`);
    return { ok: true, data: { id: i.productId } };
  } catch (e) { return dbError(e); }
}

/**
 * Turning stock tracking off (or pointing the product at another product's stock) while it still holds stock would
 * orphan that level and its batches: sales stop moving them, but they stay in stock value. Bring it to zero first.
 */
async function assertNoStock(tx: Tx, productId: number, field: string) {
  const left = await tx.execute<{ loc: string; q: string }>(sql`
    select l.name loc, sl.qty_on_hand q from stock_levels sl join locations l on l.id = sl.location_id
    where sl.product_id = ${productId} and sl.qty_on_hand <> 0 order by l.name`);
  if (left.length) throw new RefError(`Still in stock: ${left.map((r) => `${Number(r.q)} at ${r.loc}`).join(", ")} — adjust it to zero (Inventory → Adjustments) before turning off stock tracking`, field);
}

/** docs/35: the form's Weighing scale fields — only when it showed them and the user may set scale items. */
async function saveScaleFields(tx: Tx, session: Session, productId: number, input: ProductInput) {
  if (!input.scaleFields || !can(session, "scales.items")) return;
  const { saveProductScaleFields } = await import("./scales");
  await saveProductScaleFields(tx, session.business!.id, productId, { onScale: input.scaleOn, plu: input.type === "single" ? input.scalePlu : null, shelfDays: input.scaleShelfDays }, session.business!.settings as Record<string, unknown> | null);
}

/** docs/41: the form's "Show on the public menu" — only when it showed the switch and the user may arrange the menu. */
async function saveQrMenuField(tx: Tx, session: Session, productId: number, input: ProductInput) {
  if (!input.qrMenuFields || !can(session, "qr_menu.arrange")) return;
  const { setOnMenuTx } = await import("./qr-menu");
  await setOnMenuTx(tx, session, [productId], input.qrMenuOn);
}

function dbError(e: unknown): ActionResult<never> {
  if (e instanceof UnauthenticatedError) return { ok: false, error: { code: "UNAUTHENTICATED", message: "Please sign in." } };
  if (e instanceof ForbiddenError) return { ok: false, error: { code: "FORBIDDEN", message: `You need permission: ${e.permission}` } };
  if (e instanceof RefError) return { ok: false, error: { code: "VALIDATION", message: e.message, fieldErrors: { [e.field]: [e.message] } } };
  // drizzle wraps the driver error: the constraint name is on the cause
  const msg = `${e instanceof Error ? e.message : String(e)} ${e instanceof Error && e.cause instanceof Error ? e.cause.message : ""}`;
  if (e instanceof AppError) return { ok: false, error: e.field ? { code: "VALIDATION", message: e.message, fieldErrors: { [e.field]: [e.message] } } : { code: "CONFLICT", message: e.message } };
  if (/variations_barcode_uq/.test(msg)) return { ok: false, error: { code: "CONFLICT", message: "That barcode is already on another item — a barcode can be on one item only." } };
  if (/variations_scale_plu_uq/.test(msg)) return { ok: false, error: { code: "VALIDATION", message: "That scale code is already on another item.", fieldErrors: { scalePlu: ["That scale code is already on another item."] } } };
  if (/variations_sku_uq|products_sku_uq/.test(msg)) return { ok: false, error: { code: "CONFLICT", message: "That SKU is already used by another product/variation." } };
  console.error(e);
  return { ok: false, error: { code: "INTERNAL", message: "Something went wrong. Try again." } };
}

/** Parse the product form (flat FormData with variations[i].field and variations[i].groupPrices[gid]). */
export async function productFormAction(id: number | null, _prev: ActionResult<{ id: number; stockAdded?: { purchases: number; qty: string } }> | null, fd: FormData) {
  const o: Record<string, unknown> = {}; const vars: Record<number, Record<string, unknown>> = {};
  for (const [k, v] of fd.entries()) {
    const m = k.match(/^variations\[(\d+)\]\.(.+)$/);
    if (!m) { o[k] = v; continue; }
    const i = Number(m[1]); const key = m[2]!; vars[i] ??= { attributeValues: {}, groupPrices: {} };
    const gp = key.match(/^groupPrices\[(\d+)\]$/); const av = key.match(/^attributeValues\[(.+)\]$/);
    if (gp) (vars[i]!.groupPrices as Record<string, unknown>)[gp[1]!] = v;
    else if (av) (vars[i]!.attributeValues as Record<string, unknown>)[av[1]!] = v;
    else vars[i]![key] = v;
  }
  if (o.brandId === "new") o.brandId = ""; // the lookup's new brand: added on save from brandName
  o.variations = Object.keys(vars).sort((a, b) => Number(a) - Number(b)).map((k) => vars[Number(k)]);
  return id ? updateProduct(id, o) : createProduct(o);
}

// ---------- queries ----------
type ProductFilter = { search?: string; categoryId?: number; status?: "active" | "inactive" | "all"; flag?: "kitchen" | "weight"; /** nothing left · at or under its alert quantity */ stock?: "out" | "low" };
/** The product list's filter: search, category (-1 = no category), active/inactive, kitchen/weighed. */
function productWhere(session: Session, q: ProductFilter) {
  const conds = [eq(s.products.businessId, session.business!.id), isNull(s.products.deletedAt)];
  if (q.search) conds.push(or(ilike(s.products.name, `%${q.search}%`), ilike(s.products.nameAr, `%${q.search}%`), ilike(s.products.sku, `%${q.search}%`), ilike(s.products.hsnCode, `%${q.search}%`),
    // a size's or a pack's own code, or the maker's barcode (what a scan gives)
    sql`exists (select 1 from variations v where v.product_id = ${s.products.id} and v.deleted_at is null and (v.sku ilike ${`%${q.search}%`} or v.barcode ilike ${`%${q.search.trim()}%`}))`)!);
  if (q.categoryId === -1) conds.push(isNull(s.products.categoryId));
  else if (q.categoryId) conds.push(eq(s.products.categoryId, q.categoryId));
  if (q.status && q.status !== "all") conds.push(eq(s.products.isActive, q.status === "active"));
  if (q.stock === "out" || q.stock === "low") {
    const locs = can(session, "location.access_all") ? sql`true` : sql`sl.location_id in ${session.locationIds.length ? session.locationIds : [-1]}`;
    const left = sql`(select coalesce(sum(sl.qty_on_hand), 0) from stock_levels sl join variations v on v.id = sl.variation_id where v.product_id = ${s.products.id} and v.deleted_at is null and ${locs})`;
    conds.push(eq(s.products.manageStock, true), isNull(s.products.stockFromVariationId));
    conds.push(q.stock === "out" ? sql`${left} <= 0` : sql`${s.products.alertQuantity} > 0 and ${left} > 0 and ${left} <= ${s.products.alertQuantity}`);
  }
  if (q.flag === "kitchen") conds.push(eq(s.products.requiresProcessing, true));
  if (q.flag === "weight") conds.push(eq(s.products.soldByWeight, true));
  return and(...conds);
}

/**
 * Products per category under the list's other filters (search, status, flag — not the category itself), for the
 * category picker and the count in the header. Every category of the business is listed, empty ones with 0;
 * `id: null` = products without a category.
 */
export async function productCategoryCounts(session: Session, q: Omit<ProductFilter, "categoryId">) {
  assertServerSession(session);
  const db = await getDb();
  const bid = session.business!.id;
  const [cats, counts] = await Promise.all([
    db.select({ id: s.categories.id, name: s.categories.name }).from(s.categories).where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt))).orderBy(s.categories.sortOrder, s.categories.name),
    db.select({ id: s.products.categoryId, n: sql<number>`count(*)::int` }).from(s.products).where(productWhere(session, q)).groupBy(s.products.categoryId),
  ]);
  const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
  const none = byId.get(null) ?? 0;
  const total = counts.reduce((a, c) => a + Number(c.n), 0);
  return { total, categories: cats.map((c) => ({ id: c.id, name: c.name, n: byId.get(c.id) ?? 0 })), uncategorized: none };
}

export async function listProducts(session: Session, q: { search?: string; page?: number; pageSize?: number; categoryId?: number; status?: "active" | "inactive" | "all"; flag?: "kitchen" | "weight"; stock?: "out" | "low"; sort?: string; noCount?: boolean }) {
  assertServerSession(session);
  const db = await getDb();
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 25;
  const where = productWhere(session, q);
  const locs = can(session, "location.access_all") ? sql`true` : sql`sl.location_id in ${session.locationIds.length ? session.locationIds : [-1]}`;
  const rows = await db.select({
    id: s.products.id, name: s.products.name, sku: s.products.sku, type: s.products.type, isActive: s.products.isActive, requiresProcessing: s.products.requiresProcessing, soldByWeight: s.products.soldByWeight,
    unit: s.units.shortName, category: s.categories.name, brand: s.brands.name, taxCategory: s.taxCategories.name,
    // single product: the main item's price (its variants may differ); variable: the lowest size price
    sellPrice: sql<string>`case when ${s.products.type} = 'single' then (select sell_price_inc from variations v where v.product_id = ${s.products.id} and v.deleted_at is null and v.base_variation_id is null order by v.id limit 1)
      else (select min(sell_price_inc) from variations v where v.product_id = ${s.products.id} and v.deleted_at is null) end`,
    variationCount: sql<number>`(select count(*) from variations v where v.product_id = ${s.products.id} and v.deleted_at is null)`,
    imageUrl: s.products.imageUrl, brandName: s.brands.name, manageStock: s.products.manageStock, alertQuantity: s.products.alertQuantity,
    stockFrom: sql<string | null>`(select p2.name from variations v2 join products p2 on p2.id = v2.product_id where v2.id = ${s.products.stockFromVariationId})`,
    // On hand at the locations this user can see. A cut / prepared item reads its raw product's stock ÷ factor (as the POS does).
    stock: sql<string | null>`case when ${s.products.stockFromVariationId} is not null then
        (select coalesce(sum(sl.qty_on_hand), 0) from stock_levels sl where sl.variation_id = ${s.products.stockFromVariationId} and ${locs}) / nullif(${s.products.stockFromFactor}, 0)
      when ${s.products.manageStock} then
        (select coalesce(sum(sl.qty_on_hand), 0) from stock_levels sl join variations v on v.id = sl.variation_id where v.product_id = ${s.products.id} and v.deleted_at is null and ${locs})
      end`,
  }).from(s.products)
    .leftJoin(s.units, eq(s.units.id, s.products.unitId)).leftJoin(s.categories, eq(s.categories.id, s.products.categoryId))
    .leftJoin(s.brands, eq(s.brands.id, s.products.brandId)).leftJoin(s.taxCategories, eq(s.taxCategories.id, s.products.taxCategoryId))
    .where(where).orderBy((q.sort?.startsWith("-") || !q.sort ? desc : asc)(({ name: s.products.name, sku: s.products.sku, category: s.categories.name, id: s.products.id } as Record<string, PgColumn>)[(q.sort ?? "-id").replace(/^-/, "")] ?? s.products.id), desc(s.products.id)).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = q.noCount ? [{ n: -1 }] : await db.select({ n: sql<number>`count(*)` }).from(s.products).where(where);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export async function getProduct(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb();
  const [p] = await db.select().from(s.products).where(and(eq(s.products.id, id), eq(s.products.businessId, session.business!.id))).limit(1);
  if (!p) return null;
  const vars = await db.select().from(s.variations).where(and(eq(s.variations.productId, id), isNull(s.variations.deletedAt))).orderBy(sql`${s.variations.baseVariationId} is not null`, s.variations.id);
  const prices = vars.length ? await db.select().from(s.variationPrices).where(inArray(s.variationPrices.variationId, vars.map((v) => v.id))) : [];
  return { ...p, variations: vars.map((v) => ({ ...v, groupPrices: Object.fromEntries(prices.filter((x) => x.variationId === v.id).map((x) => [String(x.priceGroupId), x.value])) })) };
}

/** `stockFromId`: the raw product this one already draws stock from — the picker searches the rest (lookups.ts stockSources). */
export async function productFormOptions(session: Session, opts: { stockFromId?: number | null } = {}) {
  assertServerSession(session); // exported from a "use server" file: never take the business id from the caller
  const db = await getDb();
  const bid = session.business!.id;
  const [units, brands, categories, taxCats, priceGroups, attrs, stations, stockSource] = await Promise.all([
    db.select({ id: s.units.id, name: s.units.name, shortName: s.units.shortName }).from(s.units).where(and(eq(s.units.businessId, bid), isNull(s.units.deletedAt))),
    db.select({ id: s.brands.id, name: s.brands.name }).from(s.brands).where(and(eq(s.brands.businessId, bid), isNull(s.brands.deletedAt))),
    db.select({ id: s.categories.id, name: s.categories.name, parentId: s.categories.parentId }).from(s.categories).where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt))),
    db.select({ id: s.taxCategories.id, name: s.taxCategories.name }).from(s.taxCategories).where(and(eq(s.taxCategories.businessId, bid), isNull(s.taxCategories.deletedAt), eq(s.taxCategories.isActive, true))),
    db.select({ id: s.priceGroups.id, name: s.priceGroups.name }).from(s.priceGroups).where(and(eq(s.priceGroups.businessId, bid), isNull(s.priceGroups.deletedAt), eq(s.priceGroups.isActive, true))),
    db.select({ id: s.attributeSets.id, name: s.attributeSets.name }).from(s.attributeSets).where(eq(s.attributeSets.businessId, bid)),
    db.select({ id: s.kitchenStations.id, name: s.kitchenStations.name }).from(s.kitchenStations).where(and(eq(s.kitchenStations.businessId, bid), isNull(s.kitchenStations.deletedAt), eq(s.kitchenStations.isActive, true))),
    // the raw product a cut / prepared item draws its stock from (the form searches for others)
    opts.stockFromId ? lookupOne("stockSources", opts.stockFromId) : Promise.resolve(null),
  ]);
  // showCost: the purchase cost fields (the server keeps the stored cost for users who can't see it)
  return { sym: session.business!.currencySymbol, showCost: can(session, "product.view_purchase_price"), canAddBrand: can(session, "product.brands.manage"), kitchen: !!session.business!.enabledModules?.kitchen, scales: can(session, "scales.items"), qrMenu: can(session, "qr_menu.arrange"), units, brands, categories, taxCats, priceGroups, attrs, stations, stockSource };
}
