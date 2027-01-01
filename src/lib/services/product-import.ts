import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { profitPercent } from "@/lib/profit";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { rulesForCategory, pickRule } from "./tax";
import { syncVariantPrices } from "./variants";
import { nextNumber } from "./numbering";
import { receiveNewStock, type Tx } from "./stock";
import { bringInPastReceipts } from "./product-past-stock";

/**
 * Product CSV import (modules/products.md §Import). Upload → preview with a check per row → import the valid rows in
 * one transaction. Not a "use server" file: `app/(app)/products/import/actions.ts` wraps it.
 *
 * - One row = one single product (its main item). Unit and tax must exist; category / brand must exist unless
 *   "create missing categories and brands" is ticked.
 * - SKU and barcode must be unique in the file and in the shop. With "update existing by SKU", a row whose SKU is
 *   already used updates that product instead (blank cells leave the field as it is).
 * - Opening stock: new stock-tracked products only, received at the chosen location through stock.ts as one
 *   opening-stock document (cost = the purchase price).
 * - Track stock turned on for an existing product brings its already received purchases into stock, once, exactly as the
 *   product edit screen does (product-past-stock.ts).
 */

import { type ProductImportRow } from "@/lib/product-import-shape";
import { logEvent } from "@/lib/db/log";
export { IMPORT_COLUMNS, IMPORT_COLUMN_LABEL, SAMPLE_ROWS, type ImportColumn, type ProductImportRow } from "@/lib/product-import-shape";

export const importOptionsSchema = z.object({
  updateExisting: z.boolean().default(false),
  createMissing: z.boolean().default(false),
  /** where opening stock goes (needed only when a row has an opening qty) */
  locationId: z.coerce.number().int().nullable().default(null),
});
export type ImportOptions = z.infer<typeof importOptionsSchema>;
export const importRowsSchema = z.object({
  rows: z.array(z.record(z.string(), z.string().max(500))).min(1, "The file has no rows").max(2000, "Import at most 2,000 rows at a time"),
  options: importOptionsSchema,
});

export type RowCheck = {
  row: number; name: string; sku: string; action: "create" | "update" | "error";
  errors: string[]; warnings: string[];
  /** resolved values, ready to write (present when action ≠ error) */
  data?: Resolved;
};
type Resolved = {
  name: string; nameAr: string | null; sku: string | null; barcode: string | null; unitId: number | null; categoryId: number | null; categoryNew: string | null; brandId: number | null; brandNew: string | null;
  taxCategoryId: number | null; taxSet: boolean; hsn: string | null; purchase: string | null; selling: string | null; alertQty: string | null; manageStock: boolean | null; openingQty: string | null; description: string | null;
  updateVariationId: number | null; updateProductId: number | null;
};

/** What the checks look rows up against (loaded once per preview / import). */
export type Lookups = {
  units: Array<{ id: number; name: string; shortName: string | null }>;
  categories: Array<{ id: number; name: string }>;
  brands: Array<{ id: number; name: string }>;
  taxes: Array<{ id: number; name: string }>;
  /** existing variation SKUs → their variation / product */
  skus: Map<string, { variationId: number; productId: number; manageStock: boolean }>;
  /** existing barcodes → variation id */
  barcodes: Map<string, number>;
};

const key = (v: string) => v.trim().toLowerCase();
const blank = (v: string | undefined) => v == null || v.trim() === "";
const YES = new Set(["yes", "y", "true", "1"]), NO = new Set(["no", "n", "false", "0"]);

function money(v: string | undefined, label: string, errors: string[]): string | null {
  if (blank(v)) return null;
  const t = v!.replace(/[,\s]/g, "").replace(/^[^\d.-]+/, "");
  if (!/^-?\d+(\.\d+)?$/.test(t)) { errors.push(`${label} "${v}" is not a number`); return null; }
  const d = new Decimal(t);
  if (d.lt(0)) { errors.push(`${label} can't be negative`); return null; }
  return d.toFixed(4);
}

/**
 * Check every row (pure — the tests call it directly). Duplicates inside the file are errors on the later rows; an
 * existing SKU is an update with `updateExisting`, else an error.
 */
export function checkImportRows(rows: ProductImportRow[], L: Lookups, opts: ImportOptions): RowCheck[] {
  const unitBy = new Map<string, number>(); for (const u of L.units) { unitBy.set(key(u.name), u.id); if (u.shortName) unitBy.set(key(u.shortName), u.id); }
  const catBy = new Map(L.categories.map((c) => [key(c.name), c.id]));
  const brandBy = new Map(L.brands.map((b) => [key(b.name), b.id]));
  const taxBy = new Map(L.taxes.map((t) => [key(t.name), t.id]));
  const seenSku = new Map<string, number>(), seenBarcode = new Map<string, number>();
  return rows.map((r, i): RowCheck => {
    const row = i + 1, errors: string[] = [], warnings: string[] = [];
    const name = (r.name ?? "").trim(), sku = (r.sku ?? "").trim(), barcode = (r.barcode ?? "").trim();
    const existing = sku ? L.skus.get(key(sku)) : undefined;
    const update = !!existing && opts.updateExisting;
    if (!name && !update) errors.push("Name is missing");
    if (name.length > 200) errors.push("Name is longer than 200 characters");
    const nameAr = (r.name_ar ?? "").trim();
    if (nameAr.length > 200) errors.push("Name in Arabic is longer than 200 characters");
    if (sku) {
      const dup = seenSku.get(key(sku)); if (dup) errors.push(`SKU ${sku} is also on row ${dup}`); else seenSku.set(key(sku), row);
      if (existing && !opts.updateExisting) errors.push(`SKU ${sku} is already used by another product (tick "update existing by SKU" to update it)`);
    }
    if (barcode) {
      const dup = seenBarcode.get(key(barcode)); if (dup) errors.push(`Barcode ${barcode} is also on row ${dup}`); else seenBarcode.set(key(barcode), row);
      const owner = L.barcodes.get(key(barcode));
      if (owner && !(update && owner === existing!.variationId)) errors.push(`Barcode ${barcode} is already used by another product`);
    }
    let unitId: number | null = null;
    if (blank(r.unit)) { if (!update) errors.push("Unit is missing"); }
    else { unitId = unitBy.get(key(r.unit!)) ?? null; if (!unitId) errors.push(`Unit "${r.unit}" not found — add it under Products › Units first`); }
    let categoryId: number | null = null, categoryNew: string | null = null;
    if (!blank(r.category)) { categoryId = catBy.get(key(r.category!)) ?? null; if (!categoryId) { if (opts.createMissing) { categoryNew = r.category!.trim(); warnings.push(`New category "${categoryNew}"`); } else errors.push(`Category "${r.category}" not found`); } }
    let brandId: number | null = null, brandNew: string | null = null;
    if (!blank(r.brand)) { brandId = brandBy.get(key(r.brand!)) ?? null; if (!brandId) { if (opts.createMissing) { brandNew = r.brand!.trim(); warnings.push(`New brand "${brandNew}"`); } else errors.push(`Brand "${r.brand}" not found`); } }
    let taxCategoryId: number | null = null;
    const taxSet = !blank(r.tax);
    if (taxSet && !NO.has(key(r.tax!)) && key(r.tax!) !== "none") { taxCategoryId = taxBy.get(key(r.tax!)) ?? null; if (!taxCategoryId) errors.push(`Tax "${r.tax}" not found — use a tax name from Settings › Taxes`); }
    const purchase = money(r.purchase_price, "Purchase price", errors);
    const selling = money(r.selling_price, "Selling price", errors);
    const alertQty = money(r.alert_qty, "Alert qty", errors);
    const openingQty = money(r.opening_qty, "Opening qty", errors);
    let manageStock: boolean | null = null;
    if (!blank(r.manage_stock)) { const m = key(r.manage_stock!); if (YES.has(m)) manageStock = true; else if (NO.has(m)) manageStock = false; else errors.push(`Track stock must be yes or no, not "${r.manage_stock}"`); }
    if (openingQty && new Decimal(openingQty).gt(0)) {
      if (update) warnings.push("Opening qty is only for new products — ignored");
      else if (manageStock === false) errors.push("Opening qty on a product that does not track stock");
      else if (!opts.locationId) errors.push("Pick the location for opening stock");
    }
    const action = errors.length ? "error" : update ? "update" : "create";
    return {
      row, name: name || (existing ? `(SKU ${sku})` : ""), sku, action, errors, warnings,
      data: errors.length ? undefined : {
        name, nameAr: nameAr || null, sku: sku || null, barcode: barcode || null, unitId, categoryId, categoryNew, brandId, brandNew, taxCategoryId, taxSet, hsn: blank(r.hsn) ? null : r.hsn!.trim(),
        purchase, selling, alertQty, manageStock, openingQty: update ? null : openingQty, description: blank(r.description) ? null : r.description!.trim(),
        updateVariationId: update ? existing!.variationId : null, updateProductId: update ? existing!.productId : null,
      },
    };
  });
}

/** Units, categories, brands, taxes and the SKUs / barcodes already used in this business. */
export async function loadLookups(tx: Tx, bid: number, rows: ProductImportRow[]): Promise<Lookups> {
  const skuList = [...new Set(rows.map((r) => (r.sku ?? "").trim().toLowerCase()).filter(Boolean))];
  const barList = [...new Set(rows.map((r) => (r.barcode ?? "").trim().toLowerCase()).filter(Boolean))];
  const [units, categories, brands, taxes] = await Promise.all([
    tx.select({ id: s.units.id, name: s.units.name, shortName: s.units.shortName }).from(s.units).where(and(eq(s.units.businessId, bid), isNull(s.units.deletedAt))),
    tx.select({ id: s.categories.id, name: s.categories.name }).from(s.categories).where(and(eq(s.categories.businessId, bid), isNull(s.categories.deletedAt))),
    tx.select({ id: s.brands.id, name: s.brands.name }).from(s.brands).where(and(eq(s.brands.businessId, bid), isNull(s.brands.deletedAt))),
    tx.select({ id: s.taxCategories.id, name: s.taxCategories.name }).from(s.taxCategories).where(and(eq(s.taxCategories.businessId, bid), isNull(s.taxCategories.deletedAt))),
  ]);
  const skus = new Map<string, { variationId: number; productId: number; manageStock: boolean }>();
  if (skuList.length) {
    const r = await tx.execute<{ sku: string; vid: number; pid: number; ms: boolean }>(sql`select lower(v.sku) as sku, v.id::int as vid, v.product_id::int as pid, p.manage_stock as ms from variations v join products p on p.id = v.product_id
      where v.business_id = ${bid} and v.deleted_at is null and p.deleted_at is null and lower(v.sku) in (${sql.join(skuList.map((x) => sql`${x}`), sql`, `)})`);
    for (const x of r) skus.set(x.sku, { variationId: Number(x.vid), productId: Number(x.pid), manageStock: x.ms });
  }
  const barcodes = new Map<string, number>();
  if (barList.length) {
    const r = await tx.execute<{ b: string; vid: number }>(sql`select lower(barcode) as b, id::int as vid from variations where business_id = ${bid} and deleted_at is null and lower(barcode) in (${sql.join(barList.map((x) => sql`${x}`), sql`, `)})`);
    for (const x of r) barcodes.set(x.b, Number(x.vid));
  }
  return { units, categories, brands, taxes, skus, barcodes };
}

export async function previewProductImport(tx: Tx, session: Session, rows: ProductImportRow[], opts: ImportOptions) {
  const checks = checkImportRows(rows, await loadLookups(tx, session.business!.id, rows), opts);
  return summarise(checks);
}
function summarise(checks: RowCheck[]) {
  return { rows: checks.map((c) => ({ row: c.row, name: c.name, sku: c.sku, action: c.action, errors: c.errors, warnings: c.warnings })), create: checks.filter((c) => c.action === "create").length, update: checks.filter((c) => c.action === "update").length, errors: checks.filter((c) => c.action === "error").length };
}

/** Rows per insert / update statement (params stay well under Postgres's 65,535). */
const IMPORT_CHUNK = 400;
function chunks<T>(xs: T[], n: number): T[][] { const out: T[][] = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; }

async function nominalRate(tx: Tx, bid: number, taxCategoryId: number | null, cache: Map<number, number>) {
  if (!taxCategoryId) return 0;
  if (cache.has(taxCategoryId)) return cache.get(taxCategoryId)!;
  const rules = await rulesForCategory(tx as never, bid, taxCategoryId);
  const r = pickRule(rules, { supplyType: "intra_state", customerType: "unregistered", locationId: null, date: new Date().toISOString().slice(0, 10) });
  const rate = r ? r.components.reduce((a, c) => a + c.rate, 0) : 0;
  cache.set(taxCategoryId, rate);
  return rate;
}
function prices(purchaseExc: string, sellInc: string, rate: number) {
  const f = new Decimal(1).plus(new Decimal(rate).div(100));
  const sell = new Decimal(sellInc), pur = new Decimal(purchaseExc);
  const sellExc = sell.div(f);
  return { purchasePriceExc: pur.toFixed(4), purchasePriceInc: pur.mul(f).toFixed(4), sellPriceExc: sellExc.toFixed(4), sellPriceInc: sell.toFixed(4), profitPercent: profitPercent(sellExc, pur) };
}

/**
 * Import the valid rows in one transaction (rows with problems are skipped and reported). Call inside the
 * action's transaction; everything re-checks against the database at that moment.
 */
export async function importProducts(tx: Tx, session: Session, rows: ProductImportRow[], opts: ImportOptions) {
  const bid = session.business!.id;
  if (opts.updateExisting && !can(session, "product.update")) throw new AppError("You need permission to update products (product.update)");
  if (opts.locationId) {
    if (!can(session, "location.access_all") && !session.locationIds.includes(opts.locationId)) throw new AppError("No access to this location", "locationId");
    const [l] = await tx.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.id, opts.locationId), eq(s.locations.businessId, bid)));
    if (!l) throw new AppError("Unknown location", "locationId");
  }
  const checks = checkImportRows(rows, await loadLookups(tx, bid, rows), opts);
  const wantsOpening = checks.some((c) => c.data?.openingQty && new Decimal(c.data.openingQty).gt(0));
  if (wantsOpening && !can(session, "stock.opening.create")) throw new AppError("You need permission to add opening stock (stock.opening.create)");
  // new categories / brands, once each
  const made = { cat: new Map<string, number>(), brand: new Map<string, number>() };
  for (const c of checks) {
    const d = c.data; if (!d) continue;
    if (d.categoryNew) { const k = key(d.categoryNew); if (!made.cat.has(k)) { const [x] = await tx.insert(s.categories).values({ businessId: bid, name: d.categoryNew }).returning({ id: s.categories.id }); made.cat.set(k, x!.id); } d.categoryId = made.cat.get(k)!; }
    if (d.brandNew) { const k = key(d.brandNew); if (!made.brand.has(k)) { const [x] = await tx.insert(s.brands).values({ businessId: bid, name: d.brandNew }).returning({ id: s.brands.id }); made.brand.set(k, x!.id); } d.brandId = made.brand.get(k)!; }
  }
  const prefix = session.business!.skuPrefix ?? "P";
  const rateCache = new Map<number, number>();
  for (const c of checks) if (c.data) await nominalRate(tx, bid, c.data.taxCategoryId, rateCache); // a few tax categories, cached
  const opening: Array<{ productId: number; variationId: number; qty: string; cost: string; row: number }> = [];
  const touched: number[] = [];
  const result: Array<{ row: number; id: number; name: string; action: "create" | "update" }> = [];
  // Written a few hundred rows per statement: a 2,000-row file is a handful of round trips, not one per row
  // (Workers → pooler latency made the row-by-row import run for a minute or more).
  const creates = checks.filter((c) => c.data && c.action === "create");
  const updates = checks.filter((c) => c.data && c.action === "update");

  // new products without a SKU get the next free `${prefix}00001`-style codes, picked in a few queries
  const [mx] = await tx.execute<{ n: number }>(sql`select coalesce(max(id), 0)::int as n from products where business_id = ${bid}`);
  let seq = Number(mx?.n ?? 0);
  const needSku = creates.filter((c) => !c.data!.sku);
  const fresh: string[] = [];
  const inFile = new Set(creates.map((c) => c.data!.sku).filter(Boolean));
  while (fresh.length < needSku.length) {
    const want = Array.from({ length: needSku.length - fresh.length }, () => `${prefix}${String(++seq).padStart(5, "0")}`).filter((w) => !inFile.has(w));
    if (!want.length) continue;
    const taken = new Set((await tx.execute<{ sku: string }>(sql`select sku from variations where business_id = ${bid} and deleted_at is null and sku in ${want}`)).map((r) => r.sku));
    fresh.push(...want.filter((w) => !taken.has(w)));
  }
  needSku.forEach((c, i) => { c.data!.sku = fresh[i]!; });

  for (const part of chunks(creates, IMPORT_CHUNK)) {
    const made = await tx.insert(s.products).values(part.map(({ data: d }) => ({
      businessId: bid, name: d!.name, nameAr: d!.nameAr, type: "single" as const, sku: d!.sku!, unitId: d!.unitId!, categoryId: d!.categoryId, brandId: d!.brandId, taxCategoryId: d!.taxCategoryId, hsnCode: d!.hsn,
      manageStock: d!.manageStock ?? true, alertQuantity: d!.alertQty, description: d!.description, createdBy: session.user.id,
    }))).returning({ id: s.products.id, sku: s.products.sku });
    const pidOf = new Map(made.map((m) => [m.sku, m.id]));
    const vars = await tx.insert(s.variations).values(part.map(({ data: d }) => ({
      businessId: bid, productId: pidOf.get(d!.sku!)!, name: "DEFAULT", sku: d!.sku!, barcode: d!.barcode, ...prices(d!.purchase ?? "0", d!.selling ?? "0", rateCache.get(d!.taxCategoryId ?? 0) ?? 0),
    }))).returning({ id: s.variations.id, sku: s.variations.sku });
    const vidOf = new Map(vars.map((v) => [v.sku, v.id]));
    for (const c of part) {
      const d = c.data!, pid = pidOf.get(d.sku!)!;
      if (d.openingQty && new Decimal(d.openingQty).gt(0)) opening.push({ productId: pid, variationId: vidOf.get(d.sku!)!, qty: d.openingQty, cost: d.purchase ?? "0", row: c.row });
      result.push({ row: c.row, id: pid, name: d.name, action: "create" });
    }
  }

  const past = { products: 0, purchases: 0, qty: new Decimal(0) };
  if (updates.length) {
    // what the updated variations hold now (prices kept when a cell is blank), and stock on products that stop tracking it
    const vids = updates.map((c) => c.data!.updateVariationId!);
    const cur = new Map((await tx.select({ id: s.variations.id, pe: s.variations.purchasePriceExc, si: s.variations.sellPriceInc, tax: s.products.taxCategoryId })
      .from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).where(and(eq(s.variations.businessId, bid), inArray(s.variations.id, vids)))).map((r) => [r.id, r]));
    const stopping = updates.filter((c) => c.data!.manageStock === false).map((c) => c.data!.updateProductId!);
    if (stopping.length) {
      const held = await tx.execute<{ pid: number }>(sql`select product_id::int as pid from stock_levels where product_id in ${stopping} group by product_id having sum(qty_on_hand) <> 0`);
      const bad = updates.find((c) => held.some((h) => Number(h.pid) === c.data!.updateProductId));
      if (bad) throw new AppError(`Row ${bad.row}: ${bad.name} still has stock — it can't stop tracking stock`);
    }
    // products this file starts tracking (a cut item draws on another product's stock and holds none of its own)
    const wantOn = updates.filter((c) => c.data!.manageStock === true).map((c) => c.data!.updateProductId!);
    const starting = wantOn.length ? (await tx.select({ id: s.products.id }).from(s.products)
      .where(and(eq(s.products.businessId, bid), inArray(s.products.id, wantOn), eq(s.products.manageStock, false), isNull(s.products.stockFromVariationId)))).map((r) => r.id) : [];
    for (const c of updates) if (c.data!.taxCategoryId) await nominalRate(tx, bid, c.data!.taxCategoryId, rateCache);
    for (const c of updates) { const t = cur.get(c.data!.updateVariationId!)?.tax; if (t) await nominalRate(tx, bid, t, rateCache); }
    for (const part of chunks(updates, IMPORT_CHUNK)) {
      // one statement per table: a blank cell keeps the column (coalesce); tax is set when its cell was filled (`tax_set`)
      const prod = part.map(({ data: d }) => sql`(${d!.updateProductId}::bigint, ${d!.name || null}::text, ${d!.nameAr || null}::text, ${d!.unitId}::bigint, ${d!.categoryId}::bigint, ${d!.brandId}::bigint,
        ${d!.taxSet}::boolean, ${d!.taxCategoryId}::bigint, ${d!.hsn || null}::text, ${d!.alertQty || null}::numeric, ${d!.description || null}::text, ${d!.manageStock}::boolean)`);
      await tx.execute(sql`update products p set name = coalesce(x.name, p.name), name_ar = coalesce(x.name_ar, p.name_ar), unit_id = coalesce(x.unit_id, p.unit_id), category_id = coalesce(x.category_id, p.category_id),
          brand_id = coalesce(x.brand_id, p.brand_id), tax_category_id = case when x.tax_set then x.tax_category_id else p.tax_category_id end, hsn_code = coalesce(x.hsn, p.hsn_code),
          alert_quantity = coalesce(x.alert_qty, p.alert_quantity), description = coalesce(x.description, p.description), manage_stock = coalesce(x.manage_stock, p.manage_stock), updated_at = now()
        from (values ${sql.join(prod, sql`, `)}) as x(id, name, name_ar, unit_id, category_id, brand_id, tax_set, tax_category_id, hsn, alert_qty, description, manage_stock)
        where p.id = x.id and p.business_id = ${bid}`);
      const vari = part.map(({ data: d }) => {
        const was = cur.get(d!.updateVariationId!)!;
        const pr = d!.purchase != null || d!.selling != null || d!.taxSet
          ? prices(d!.purchase ?? was.pe, d!.selling ?? was.si, rateCache.get((d!.taxSet ? d!.taxCategoryId : was.tax) ?? 0) ?? 0) : null;
        return sql`(${d!.updateVariationId}::bigint, ${d!.barcode || null}::text, ${pr?.purchasePriceExc ?? null}::numeric, ${pr?.purchasePriceInc ?? null}::numeric, ${pr?.sellPriceExc ?? null}::numeric,
          ${pr?.sellPriceInc ?? null}::numeric, ${pr?.profitPercent ?? null}::numeric)`;
      });
      await tx.execute(sql`update variations v set barcode = coalesce(x.barcode, v.barcode), purchase_price_exc = coalesce(x.pe, v.purchase_price_exc), purchase_price_inc = coalesce(x.pi, v.purchase_price_inc),
          sell_price_exc = coalesce(x.se, v.sell_price_exc), sell_price_inc = coalesce(x.si, v.sell_price_inc), profit_percent = coalesce(x.pp, v.profit_percent), updated_at = now()
        from (values ${sql.join(vari, sql`, `)}) as x(id, barcode, pe, pi, se, si, pp)
        where v.id = x.id and v.business_id = ${bid}`);
      for (const c of part) { touched.push(c.data!.updateProductId!); result.push({ row: c.row, id: c.data!.updateProductId!, name: c.data!.name || c.name, action: "update" }); }
    }
    for (const pid of starting) {
      const r = await bringInPastReceipts(tx, bid, session.user.id, pid);
      if (r.purchases) { past.products++; past.purchases += r.purchases; past.qty = past.qty.plus(r.qty); }
    }
  }
  if (touched.length) await syncVariantPrices(tx, [...new Set(touched)]);
  const stockAdded = past.products ? { products: past.products, purchases: past.purchases, qty: past.qty.toString() } : null;
  let openingDoc: { id: number; docNo: string } | null = null;
  if (opening.length) openingDoc = await postOpening(tx, session, opts.locationId!, opening);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "product_import", entityId: result[0]?.id ?? 0, action: "imported",
    changes: { created: result.filter((r) => r.action === "create").length, updated: result.filter((r) => r.action === "update").length, skipped: checks.filter((c) => c.action === "error").length, openingDoc: openingDoc?.docNo ?? null, ...(stockAdded ? { stockAddedFromPurchases: stockAdded } : {}) } });
  return { ...summarise(checks), imported: result, openingDoc, stockAdded };
}

/** One opening-stock document for the import, each line received through stock.ts (cost = purchase price). */
async function postOpening(tx: Tx, session: Session, locationId: number, lines: Array<{ productId: number; variationId: number; qty: string; cost: string }>) {
  const bid = session.business!.id, at = new Date();
  const docNo = await nextNumber(tx as never, { businessId: bid, locationId, docType: "stock_adjustment", fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [doc] = await tx.insert(s.documents).values({ publicId: ulid(), businessId: bid, locationId, type: "opening_stock", status: "final", docNo, docDate: at, finalisedAt: at, notes: "Product import", meta: { kind: "opening", source: "product_import" }, createdBy: session.user.id }).returning({ id: s.documents.id });
  let total = new Decimal(0), n = 1;
  const numbered = lines.map((l) => ({ ...l, lineNo: n++ }));
  for (const part of chunks(numbered, IMPORT_CHUNK)) {
    const made = await tx.insert(s.documentLines).values(part.map((l) => ({ documentId: doc!.id, lineNo: l.lineNo, productId: l.productId, variationId: l.variationId, quantity: l.qty, quantityOrdered: l.qty,
      unitPriceExc: l.cost, unitPriceInc: l.cost, lineTotal: new Decimal(l.qty).mul(l.cost).toDecimalPlaces(4).toString() }))).returning({ id: s.documentLines.id, lineNo: s.documentLines.lineNo });
    const lineOf = new Map(made.map((m) => [m.lineNo, m.id]));
    // brand-new items: received a batch at a time through stock.ts (movement, batch and level each)
    await receiveNewStock(tx, part.map((l) => ({ businessId: bid, locationId, variationId: l.variationId, productId: l.productId, type: "opening" as const, qty: l.qty, unitCost: l.cost,
      documentId: doc!.id, documentLineId: lineOf.get(l.lineNo)!, movedAt: at, createdBy: session.user.id })));
    for (const l of part) total = total.plus(new Decimal(l.qty).mul(l.cost));
  }
  await tx.update(s.documents).set({ subtotal: total.toFixed(4), grandTotal: total.toFixed(4) }).where(eq(s.documents.id, doc!.id));
  return { id: doc!.id, docNo };
}
