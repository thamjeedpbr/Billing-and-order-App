"use server";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { sessionAction } from "@/lib/actions";
import { can, ForbiddenError } from "@/lib/auth/session";
import { classifyCode, lookupGtin, LookupUnavailable, type BarcodeInfo } from "@/lib/barcode/lookup";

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
  run: async ({ code: raw, exceptProductId }, session): Promise<BarcodeLookup> => {
    if (!can(session, "product.create") && !can(session, "product.update")) throw new ForbiddenError("product.create");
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
  },
});

/** What the quick "New product" window (a scan on a purchase that found no item) offers: the product form's lists. */
export const quickProductOptionsAction = sessionAction({
  schema: z.object({}),
  run: async (_input, session) => {
    if (!can(session, "product.create")) throw new ForbiddenError("product.create");
    const { productFormOptions } = await import("./products");
    const o = await productFormOptions(session);
    return { units: o.units, brands: o.brands, categories: o.categories, taxCats: o.taxCats, canAddBrand: o.canAddBrand, showCost: o.showCost };
  },
});
