import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { checkImportRows, importProducts, importOptionsSchema, type Lookups } from "../src/lib/services/product-import";
import { IMPORT_ALIASES, IMPORT_COLUMNS, IMPORT_COLUMN_DOCS, SAMPLE_ROWS } from "../src/lib/product-import-shape";
import { productSchema } from "../src/lib/validation/products";
import { ARABIC_COUNTRIES } from "../src/lib/tax-system";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** A product's name in Arabic (products.name_ar): form, CSV import, search. DB parts need TEST_DATABASE_URL. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function sessionOf(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const [loc] = await tx.execute<{ id: number }>(sql`select id::int from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
  const [usr] = await tx.execute<{ id: number }>(sql`select id::int from users where business_id = ${business.id} order by id limit 1`);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(usr!.id)) }))!;
  const L = Number(loc!.id);
  return { L, bid: business.id, session: { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session };
}

const lookups = (): Lookups => ({
  units: [{ id: 1, name: "Pieces", shortName: "pcs" }], categories: [], brands: [], taxes: [],
  skus: new Map([["old-1", { variationId: 100, productId: 99, manageStock: true }]]), barcodes: new Map(),
});
const opts = (o: Partial<{ updateExisting: boolean }> = {}) => importOptionsSchema.parse({ locationId: null, ...o });

describe("Arabic name — form and import shape", () => {
  it("the form keeps a trimmed Arabic name, blank = none", () => {
    const f = productSchema.shape.nameAr;
    expect(f.parse("  أرز  ")).toBe("أرز");
    expect(f.parse("")).toBeNull();
    expect(f.parse(undefined)).toBeNull();
  });

  it("is an import column, matched from the usual headers, with a guide entry and sample cells", () => {
    expect(IMPORT_COLUMNS).toContain("name_ar");
    expect(IMPORT_ALIASES.name_ar).toEqual(expect.arrayContaining(["arabic name", "productnamearabic"]));
    expect(IMPORT_COLUMN_DOCS.name_ar.required).toBe("no");
    for (const r of SAMPLE_ROWS) expect(r).toHaveLength(IMPORT_COLUMNS.length);
  });

  it("checks rows: kept on new and update rows, too long is a problem", () => {
    const [n, u, long] = checkImportRows([
      { name: "Rice", name_ar: " أرز ", unit: "pcs" },
      { sku: "old-1", name_ar: "حليب" },
      { name: "Long", name_ar: "ا".repeat(201), unit: "pcs" },
    ], lookups(), opts({ updateExisting: true }));
    expect(n).toMatchObject({ action: "create" });
    expect(n!.data!.nameAr).toBe("أرز");
    expect(u).toMatchObject({ action: "update" });
    expect(u!.data!.nameAr).toBe("حليب");
    expect(long).toMatchObject({ action: "error" });
    expect(long!.errors.join()).toMatch(/Arabic/);
  });

  it("Arabic-speaking countries get the field; others don't", () => {
    expect(ARABIC_COUNTRIES.has("SA")).toBe(true);
    expect(ARABIC_COUNTRIES.has("AE")).toBe(true);
    expect(ARABIC_COUNTRIES.has("IN")).toBe(false);
  });
});

run("Arabic name — saved and searchable", () => {
  it("import saves it, update by SKU changes it, a blank cell keeps it", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const { session, bid } = await sessionOf(tx);
      const [unit] = await tx.execute<{ name: string }>(sql`select name from units where business_id = ${bid} and deleted_at is null limit 1`);
      const tag = String(Math.floor(Math.random() * 1e8));
      const r = await importProducts(tx, session, [{ name: "Labneh " + tag, name_ar: "لبنة " + tag, sku: "LAB" + tag, unit: unit!.name, selling_price: "11.75" }], opts());
      expect(r).toMatchObject({ create: 1, errors: 0 });
      const read = async () => (await tx.execute<{ name_ar: string | null }>(sql`select p.name_ar from products p join variations v on v.product_id = p.id where v.business_id = ${bid} and v.sku = ${"LAB" + tag}`))[0]!.name_ar;
      expect(await read()).toBe("لبنة " + tag);

      // search by the Arabic name finds it (the same ilike the POS, purchases and product list use)
      const [hit] = await tx.execute<{ n: number }>(sql`select count(*)::int n from products where business_id = ${bid} and name_ar ilike ${"%لبنة " + tag + "%"}`);
      expect(hit!.n).toBe(1);

      await importProducts(tx, session, [{ sku: "LAB" + tag, name_ar: "لبنة فاخرة" }], opts({ updateExisting: true }));
      expect(await read()).toBe("لبنة فاخرة");
      await importProducts(tx, session, [{ sku: "LAB" + tag, selling_price: "12" }], opts({ updateExisting: true }));
      expect(await read()).toBe("لبنة فاخرة");
    });
  });
});
