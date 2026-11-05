import "../src/lib/env/load";
import Module from "node:module";
import path from "node:path";

/**
 * pnpm demo:fill --business <id> [--dry-run]
 *
 * Fills an EMPTY business with a demo meat & fish shop (the one in the Play Store screenshots): three cutting stations
 * (chicken, mutton & beef, fish), six categories and 21 products sold by the kg or the piece, at 0% tax. For the
 * Google Play reviewers' login (docs/23 §Google Play): create the business first in Super admin › New business — its
 * owner email and password are the reviewers' sign-in — then run this with its id.
 *
 * Refuses a business that already has products or stations, so it never touches a real shop's data. Writes through
 * the business's own database (withBusiness), the same way the app does. Needs DATABASE_URL (control) and DB_CRED_KEY
 * when the business has a database of its own.
 */
const resolve = (Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string })._resolveFilename;
(Module as unknown as { _resolveFilename: typeof resolve })._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? path.join(__dirname, "stubs", "server-only.ts") : resolve.call(this, req, ...rest);
};

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const DRY = args.includes("--dry-run");

const STATIONS = [["Chicken counter", "CC", "#f59e0b"], ["Mutton & Beef", "MB", "#dc2626"], ["Fish counter", "FC", "#0284c7"]] as const;
type Item = { name: string; price: number; featured?: boolean; byPiece?: boolean };
const MENU: Array<{ category: string; station: "CC" | "MB" | "FC" | null; minutes: number; items: Item[] }> = [
  { category: "Chicken", station: "CC", minutes: 8, items: [{ name: "Broiler Chicken", price: 240, featured: true }, { name: "Chicken Curry Cut", price: 260, featured: true }, { name: "Boneless Chicken", price: 380, featured: true }, { name: "Nadan Chicken", price: 420 }, { name: "Chicken Wings", price: 220 }, { name: "Chicken Liver", price: 180 }] },
  { category: "Mutton", station: "MB", minutes: 12, items: [{ name: "Mutton Curry Cut", price: 880, featured: true }, { name: "Mutton Boneless", price: 1050 }, { name: "Mutton Mince", price: 950 }] },
  { category: "Beef", station: "MB", minutes: 10, items: [{ name: "Beef Curry Cut", price: 400, featured: true }, { name: "Beef Boneless", price: 460 }] },
  { category: "Fish & Prawns", station: "FC", minutes: 10, items: [{ name: "Seer Fish (Neymeen)", price: 950, featured: true }, { name: "Pomfret", price: 780 }, { name: "Sardine (Mathi)", price: 180 }, { name: "Prawns", price: 560, featured: true }] },
  { category: "Ready to Cook", station: "CC", minutes: 5, items: [{ name: "Chicken Tikka Marinated", price: 520 }, { name: "Al Faham Marinated", price: 480 }, { name: "Chicken Sausage 500 g", price: 180, byPiece: true }] },
  { category: "Eggs & More", station: null, minutes: 0, items: [{ name: "Eggs (tray of 30)", price: 210, featured: true, byPiece: true }, { name: "Country Eggs", price: 12, byPiece: true }, { name: "Masala Pack", price: 40, byPiece: true }] },
];

async function main() {
  const businessId = Number(opt("business"));
  if (!businessId) throw new Error("Usage: pnpm demo:fill --business <id> [--dry-run]");
  const { and, eq, isNull, sql } = await import("drizzle-orm");
  const s = await import("../src/lib/db/schema");
  const { getControlDb, getDb } = await import("../src/lib/db/client");
  const { withBusiness } = await import("../src/lib/db/tenant");
  const { syncVariantPrices } = await import("../src/lib/services/variants");

  const control = await getControlDb();
  const [biz] = await control.select({ id: s.businesses.id, name: s.businesses.name }).from(s.businesses).where(eq(s.businesses.id, businessId));
  if (!biz) throw new Error(`No business ${businessId}`);

  await withBusiness(businessId, async () => {
    const db = await getDb();
    const [{ products, stations }] = await db.execute<{ products: number; stations: number }>(sql`
      select (select count(*)::int from products where business_id = ${businessId}) as products,
             (select count(*)::int from kitchen_stations where business_id = ${businessId} and deleted_at is null) as stations`) as unknown as [{ products: number; stations: number }];
    if (products || stations) throw new Error(`"${biz.name}" already has ${products} product(s) and ${stations} station(s) — demo:fill only fills an empty business`);
    const [loc] = await db.select({ id: s.locations.id }).from(s.locations).where(eq(s.locations.businessId, businessId)).orderBy(s.locations.id).limit(1);
    if (!loc) throw new Error(`"${biz.name}" has no location yet`);
    const units = await db.select({ id: s.units.id, short: s.units.shortName }).from(s.units).where(eq(s.units.businessId, businessId));
    const kg = units.find((u) => u.short?.toLowerCase() === "kg")?.id, pcs = units.find((u) => u.short?.toLowerCase() === "pcs")?.id;
    if (!kg || !pcs) throw new Error(`"${biz.name}" has no kg / pcs units (the default units are made when a business is created)`);
    const [nil] = await db.select({ id: s.taxCategories.id }).from(s.taxCategories).where(and(eq(s.taxCategories.businessId, businessId), sql`${s.taxCategories.name} ilike '%0%%'`)).limit(1);
    const [owner] = await db.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.businessId, businessId), isNull(s.users.deletedAt))).orderBy(s.users.id).limit(1);
    const count = MENU.reduce((n, c) => n + c.items.length, 0);
    console.log(`"${biz.name}" (business ${businessId}): ${STATIONS.length} stations, ${MENU.length} categories, ${count} products at location ${loc.id}${DRY ? " — dry run, nothing written" : ""}`);
    if (DRY) return;

    await db.transaction(async (tx) => {
      const [b] = await tx.select({ modules: s.businesses.enabledModules, prefix: s.businesses.skuPrefix }).from(s.businesses).where(eq(s.businesses.id, businessId));
      await tx.update(s.businesses).set({ enabledModules: { ...(b?.modules as Record<string, boolean> | null), kitchen: true } }).where(eq(s.businesses.id, businessId));
      const st: Record<string, number> = {};
      for (const [i, [name, code, color]] of STATIONS.entries()) {
        const [r] = await tx.insert(s.kitchenStations).values({ businessId, locationId: loc.id, name, code, color, hasDisplay: true, sortOrder: i }).returning({ id: s.kitchenStations.id });
        st[code] = r!.id;
      }
      let n = 0;
      const made: number[] = [];
      for (const [i, c] of MENU.entries()) {
        const [cat] = await tx.insert(s.categories).values({ businessId, name: c.category, sortOrder: i }).returning({ id: s.categories.id });
        for (const it of c.items) {
          const cutting = !!c.station && !it.byPiece; // packs and eggs are handed over as they are
          const sku = `${b?.prefix ?? "P"}${String(++n).padStart(5, "0")}`;
          const [p] = await tx.insert(s.products).values({
            businessId, name: it.name, type: "single", sku, unitId: it.byPiece ? pcs : kg, categoryId: cat!.id, taxCategoryId: nil?.id ?? null, taxMode: "inclusive",
            manageStock: false, soldByWeight: !it.byPiece, requiresProcessing: cutting, processingType: cutting ? "cutting" : null,
            processingStationId: cutting ? st[c.station!] : null, preparationTimeMinutes: cutting ? c.minutes : null, qtyEditableInKitchen: cutting && !it.byPiece,
            isActive: true, notForSelling: false, createdBy: owner?.id ?? null,
          }).returning({ id: s.products.id });
          const sell = it.price.toFixed(4), cost = Math.round(it.price * 0.78).toFixed(4);
          const profit = (((it.price - Math.round(it.price * 0.78)) / Math.round(it.price * 0.78)) * 100).toFixed(4);
          await tx.insert(s.variations).values({
            businessId, productId: p!.id, name: "DEFAULT", sku, attributeValues: {}, purchasePriceExc: cost, purchasePriceInc: cost,
            sellPriceExc: sell, sellPriceInc: sell, profitPercent: profit, isFeatured: !!it.featured, ownPrice: true, ownStock: true,
          });
          made.push(p!.id);
        }
      }
      await syncVariantPrices(tx, made);
      await tx.insert(s.auditLogs).values({ businessId, userId: owner?.id ?? null, entity: "business", entityId: businessId, action: "demo_filled" });
    });
    console.log("Done.");
  });
  process.exit(0);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
