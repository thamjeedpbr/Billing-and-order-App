"use server";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { sessionAction } from "@/lib/actions";
import { can, ForbiddenError } from "@/lib/auth/session";
import { classifyCode, lookupGtin, LookupUnavailable, matchCategory, pieceUnit, type BarcodeInfo } from "@/lib/barcode/lookup";
import type { Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";

/**
 * The product form's barcode Look up (modules/products.md §Barcode lookup): is the code already on an item here, is it
 * a maker's barcode, and if so what do the free product lists say about it. Nothing is saved — the form is filled and
 * the user checks it, adds the price and saves as usual. The code itself is kept on the product whether found or not.
 */
export type BarcodeLookup =
  | { status: "found"; info: BarcodeInfo }
  | { status: "not_found"; kind: BarcodeInfo["kind"] }
  | { status: "in_use"; productId: number; product: string }
  | { status: "instore" | "other" | "unavailable" };

// Answers are kept in the Worker's edge cache (per data centre, not per shop — product lists are public data): found
// for 30 days, not found for a day, so a busy day of scans doesn't spend the UPCitemdb daily allowance. Not in `pnpm dev`.
const CACHE_HOST = "https://barcode-lookup.cache";
async function edgeCache() {
  const c = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  return c ?? null;
}

export const lookupBarcodeAction = sessionAction({
  schema: z.object({ code: z.string().trim().min(1).max(64), exceptProductId: z.coerce.number().int().positive().nullish() }),
  run: async ({ code, exceptProductId }, session): Promise<BarcodeLookup> => {
    if (!can(session, "product.create") && !can(session, "product.update")) throw new ForbiddenError("product.create");
    return lookupCode(session, code, exceptProductId ?? null);
  },
});

/** Is the code on an item here; if not, what the free product lists say about it (cached). */
async function lookupCode(session: Session, raw: string, exceptProductId: number | null): Promise<BarcodeLookup> {
  const bid = session.business!.id;
  const db = await getDb();
  const [dup] = await db.execute<{ id: number; name: string; variation: string }>(sql`
    select p.id::int id, p.name, v.name variation from variations v join products p on p.id = v.product_id
    where v.business_id = ${bid} and v.deleted_at is null and p.deleted_at is null and v.barcode = ${raw.trim()}
      ${exceptProductId ? sql`and p.id <> ${exceptProductId}` : sql``} limit 1`);
  if (dup) return { status: "in_use", productId: dup.id, product: `${dup.name}${dup.variation && dup.variation !== "DEFAULT" ? ` - ${dup.variation}` : ""}` };

  const c = classifyCode(raw);
  if (c.kind === "instore" || c.kind === "other") return { status: c.kind };
  const kind = c.kind;

  const cache = await edgeCache();
  const key = `${CACHE_HOST}/v1/${c.code}`;
  const hit = cache && (await cache.match(key).catch(() => undefined));
  if (hit) return (await hit.json()) as BarcodeLookup;

  let out: BarcodeLookup;
  try {
    const info = await lookupGtin(c.code, kind, fetch);
    out = info ? { status: "found", info } : { status: "not_found", kind };
  } catch (e) {
    if (!(e instanceof LookupUnavailable)) console.error(e);
    return { status: "unavailable" };
  }
  if (cache) {
    const age = out.status === "found" ? 30 * 86400 : 86400;
    await cache.put(key, new Response(JSON.stringify(out), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${age}` } })).catch(() => {});
  }
  return out;
}

/**
 * Scan to add (modules/products.md §Scan to add): a maker's barcode no item has, scanned on a purchase, a sale or a
 * repair's parts — when the free product lists know it, the product is made here and now (name, brand, category,
 * picture; stock tracked; no tax; price and cost 0 until someone types them) and the caller adds its line as for any
 * other scan. Nothing else is asked: the line's "Add details" opens the details window later, if they want it.
 * Not found / couldn't reach the lists / no "pieces" unit → `manual`: the caller opens the details window instead.
 */
export type ScannedAdd = { status: "added" | "exists"; productId: number } | { status: "manual"; look: BarcodeLookup };
export const addScannedProductAction = sessionAction({
  schema: z.object({ code: z.string().trim().regex(/^\d{8,14}$/, "Not a product barcode") }),
  run: async ({ code }, session): Promise<ScannedAdd> => {
    if (!can(session, "product.create")) throw new ForbiddenError("product.create");
    const look = await lookupCode(session, code, null);
    if (look.status === "in_use") return { status: "exists", productId: look.productId };
    if (look.status !== "found") return { status: "manual", look };
    const { productFormOptions, createProduct } = await import("./products");
    const o = await productFormOptions(session);
    const unit = pieceUnit(o.units);
    if (!unit) return { status: "manual", look };
    const i = look.info;
    const brand = i.brand ? o.brands.find((b) => b.name.trim().toLowerCase() === i.brand!.toLowerCase()) : undefined;
    const cat = matchCategory(o.categories, i.categories);
    const r = await createProduct({
      name: i.name, type: "single", unitId: unit.id, brandId: brand?.id ?? "", brandName: brand ? "" : i.brand ?? "",
      categoryId: cat.categoryId ?? "", subCategoryId: cat.subCategoryId ?? "", taxCategoryId: "", taxMode: "inclusive", barcodeType: i.kind,
      description: i.description ?? "", imageUrl: i.imageUrl ?? "", manageStock: true, isActive: true, stockFromFactor: 1,
      variations: [{ name: "DEFAULT", barcode: code, purchasePriceExc: 0, sellPriceInc: 0, ownPrice: true, ownStock: true }],
    });
    if (r.ok) return { status: "added", productId: r.data.id };
    // scanned twice quickly: the first scan made it — use that one
    const again = await lookupCode(session, code, null);
    if (again.status === "in_use") return { status: "exists", productId: again.productId };
    throw new AppError(r.error.message);
  },
});

/** What the quick "New product" window (a scan on a purchase that found no item) offers: the product form's lists. */
export const quickProductOptionsAction = sessionAction({
  schema: z.object({}),
  run: async (_input, session) => {
    if (!can(session, "product.create") && !can(session, "product.update")) throw new ForbiddenError("product.create");
    const { productFormOptions } = await import("./products");
    const o = await productFormOptions(session);
    return { units: o.units, brands: o.brands, categories: o.categories, taxCats: o.taxCats, canAddBrand: o.canAddBrand, showCost: o.showCost };
  },
});
