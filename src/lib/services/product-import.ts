import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { rulesForCategory, pickRule } from "./tax";
import { syncVariantPrices } from "./variants";
import { nextNumber } from "./numbering";
import { receiveStock, type Tx } from "./stock";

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
  return { purchasePriceExc: pur.toFixed(4), purchasePriceInc: pur.mul(f).toFixed(4), sellPriceExc: sellExc.toFixed(4), sellPriceInc: sell.toFixed(4), profitPercent: (pur.gt(0) ? sellExc.minus(pur).div(pur).mul(100) : new Decimal(0)).toFixed(4) };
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
  const [mx] = await tx.execute<{ n: number }>(sql`select coalesce(max(id), 0)::int as n from products where business_id = ${bid}`);
  let seq = Number(mx?.n ?? 0);
  const prefix = session.business!.skuPrefix ?? "P";
  const rateCache = new Map<number, number>();
  const opening: Array<{ productId: number; variationId: number; qty: string; cost: string; row: number }> = [];
  const touched: number[] = [];
  const result: Array<{ row: number; id: number; name: string; action: "create" | "update" }> = [];
  for (const c of checks) {
    const d = c.data; if (!d) continue;
    if (c.action === "create") {
      let sku = d.sku;
      if (!sku) { do { sku = `${prefix}${String(++seq).padStart(5, "0")}`; } while ((await tx.execute(sql`select 1 from variations where business_id = ${bid} and sku = ${sku} and deleted_at is null`)).length); }
      const rate = await nominalRate(tx, bid, d.taxCategoryId, rateCache);
      const [p] = await tx.insert(s.products).values({
        businessId: bid, name: d.name, nameAr: d.nameAr, type: "single", sku, unitId: d.unitId!, categoryId: d.categoryId, brandId: d.brandId, taxCategoryId: d.taxCategoryId, hsnCode: d.hsn,
        manageStock: d.manageStock ?? true, alertQuantity: d.alertQty, description: d.description, createdBy: session.user.id,
      }).returning({ id: s.products.id });
      const [v] = await tx.insert(s.variations).values({ businessId: bid, productId: p!.id, name: "DEFAULT", sku, barcode: d.barcode, ...prices(d.purchase ?? "0", d.selling ?? "0", rate) }).returning({ id: s.variations.id });
      if (d.openingQty && new Decimal(d.openingQty).gt(0)) opening.push({ productId: p!.id, variationId: v!.id, qty: d.openingQty, cost: d.purchase ?? "0", row: c.row });
      result.push({ row: c.row, id: p!.id, name: d.name, action: "create" });
    } else {
      const pid = d.updateProductId!, vid = d.updateVariationId!;
      const set: Partial<typeof s.products.$inferInsert> = { updatedAt: new Date() };
      if (d.name) set.name = d.name;
      if (d.nameAr) set.nameAr = d.nameAr;
      if (d.unitId) set.unitId = d.unitId;
      if (d.categoryId) set.categoryId = d.categoryId;
      if (d.brandId) set.brandId = d.brandId;
      if (d.taxSet) set.taxCategoryId = d.taxCategoryId;
      if (d.hsn) set.hsnCode = d.hsn;
      if (d.alertQty) set.alertQuantity = d.alertQty;
      if (d.description) set.description = d.description;
      if (d.manageStock != null) {
        if (!d.manageStock) {
          const [held] = await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_on_hand), 0)::text q from stock_levels where product_id = ${pid}`);
          if (new Decimal(held?.q ?? 0).abs().gt(0)) throw new AppError(`Row ${c.row}: ${c.name} still has stock — it can't stop tracking stock`);
        }
        set.manageStock = d.manageStock;
      }
      await tx.update(s.products).set(set).where(and(eq(s.products.id, pid), eq(s.products.businessId, bid)));
      const [cur] = await tx.select({ pe: s.variations.purchasePriceExc, si: s.variations.sellPriceInc, tax: s.products.taxCategoryId }).from(s.variations).innerJoin(s.products, eq(s.products.id, s.variations.productId)).where(eq(s.variations.id, vid));
      const vset: Partial<typeof s.variations.$inferInsert> = { updatedAt: new Date() };
      if (d.barcode) vset.barcode = d.barcode;
      if (d.purchase != null || d.selling != null || d.taxSet) Object.assign(vset, prices(d.purchase ?? cur!.pe, d.selling ?? cur!.si, await nominalRate(tx, bid, cur!.tax, rateCache)));
      await tx.update(s.variations).set(vset).where(eq(s.variations.id, vid));
      touched.push(pid);
      result.push({ row: c.row, id: pid, name: d.name || c.name, action: "update" });
    }
  }
  if (touched.length) await syncVariantPrices(tx, [...new Set(touched)]);
  let openingDoc: { id: number; docNo: string } | null = null;
  if (opening.length) openingDoc = await postOpening(tx, session, opts.locationId!, opening);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "product_import", entityId: result[0]?.id ?? 0, action: "imported",
    changes: { created: result.filter((r) => r.action === "create").length, updated: result.filter((r) => r.action === "update").length, skipped: checks.filter((c) => c.action === "error").length, openingDoc: openingDoc?.docNo ?? null } });
  return { ...summarise(checks), imported: result, openingDoc };
}

/** One opening-stock document for the import, each line received through stock.ts (cost = purchase price). */
async function postOpening(tx: Tx, session: Session, locationId: number, lines: Array<{ productId: number; variationId: number; qty: string; cost: string }>) {
  const bid = session.business!.id, at = new Date();
  const docNo = await nextNumber(tx as never, { businessId: bid, locationId, docType: "stock_adjustment", fyStartMonth: session.business!.fyStartMonth ?? 4 });
  const [doc] = await tx.insert(s.documents).values({ publicId: ulid(), businessId: bid, locationId, type: "opening_stock", status: "final", docNo, docDate: at, finalisedAt: at, notes: "Product import", meta: { kind: "opening", source: "product_import" }, createdBy: session.user.id }).returning({ id: s.documents.id });
  let total = new Decimal(0), n = 1;
  for (const l of lines) {
    const [line] = await tx.insert(s.documentLines).values({ documentId: doc!.id, lineNo: n++, productId: l.productId, variationId: l.variationId, quantity: l.qty, quantityOrdered: l.qty, unitPriceExc: l.cost, unitPriceInc: l.cost, lineTotal: new Decimal(l.qty).mul(l.cost).toDecimalPlaces(4).toString() }).returning({ id: s.documentLines.id });
    await receiveStock(tx, { businessId: bid, locationId, variationId: l.variationId, productId: l.productId, type: "opening", qty: l.qty, unitCost: l.cost, documentId: doc!.id, documentLineId: line!.id, movedAt: at, createdBy: session.user.id });
    total = total.plus(new Decimal(l.qty).mul(l.cost));
  }
  await tx.update(s.documents).set({ subtotal: total.toFixed(4), grandTotal: total.toFixed(4) }).where(eq(s.documents.id, doc!.id));
  return { id: doc!.id, docNo };
}
