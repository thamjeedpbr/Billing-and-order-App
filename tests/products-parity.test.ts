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
import { agingBucket, previousPeriod } from "../src/lib/reports/periods";
import { PERFORMANCE_REPORTS } from "../src/lib/services/reports/performance";
import { REPORTS } from "../src/lib/reports/registry";
import { fillTemplate, shareTemplatesOf, SHARE_DEFAULTS } from "../src/lib/share-templates";
import { code128Codes, code128Modules } from "../src/lib/barcode/code128";
import { decodeLabelItems, encodeLabelItems, legacyToTemplate } from "../src/lib/labels";
import { parseCsv, toCsv } from "../src/lib/csv";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** Products / reports / share parity (labels, CSV import, credit aging, share templates). DB parts need TEST_DATABASE_URL. */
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
  units: [{ id: 1, name: "Pieces", shortName: "pcs" }, { id: 2, name: "Kilogram", shortName: "kg" }],
  categories: [{ id: 10, name: "Grocery" }], brands: [{ id: 20, name: "Acme" }], taxes: [{ id: 30, name: "GST 18%" }],
  skus: new Map([["old-1", { variationId: 100, productId: 99, manageStock: true }], ["svc-1", { variationId: 101, productId: 98, manageStock: false }]]),
  barcodes: new Map([["8901234567890", 100]]),
});
const opts = (o: Partial<{ updateExisting: boolean; createMissing: boolean; locationId: number | null }> = {}) => importOptionsSchema.parse({ locationId: 5, ...o });

describe("product CSV import — row checks", () => {
  it("new rows resolve units, categories, brands and taxes by name", () => {
    const [r] = checkImportRows([{ name: "Rice 5kg", sku: "RICE5", unit: "kg", category: "grocery", brand: "ACME", tax: "GST 18%", selling_price: "450", purchase_price: "380", opening_qty: "12" }], lookups(), opts());
    expect(r).toMatchObject({ row: 1, action: "create", errors: [] });
    expect(r!.data).toMatchObject({ unitId: 2, categoryId: 10, brandId: 20, taxCategoryId: 30 });
    expect(Number(r!.data!.openingQty)).toBe(12);
  });

  it("flags each problem on its own row", () => {
    const rows = checkImportRows([
      { sku: "A1", unit: "pcs" }, // no name
      { name: "X", unit: "box" }, // unknown unit
      { name: "Y", unit: "pcs", category: "Toys" }, // unknown category
      { name: "Z", unit: "pcs", selling_price: "abc" }, // bad money
      { name: "D1", sku: "dup", unit: "pcs" }, { name: "D2", sku: "DUP", unit: "pcs" }, // duplicate SKU in the file
      { name: "B", unit: "pcs", barcode: "8901234567890" }, // barcode already used
      { name: "Old", sku: "OLD-1", unit: "pcs" }, // existing SKU without "update existing"
      { name: "S", unit: "pcs", manage_stock: "no", opening_qty: "3" }, // stock on an untracked item
    ], lookups(), opts());
    expect(rows.map((r) => r.action)).toEqual(["error", "error", "error", "error", "create", "error", "error", "error", "error"]);
    expect(rows[0]!.errors.join()).toMatch(/name/i);
    expect(rows[1]!.errors.join()).toMatch(/unit/i);
    expect(rows[2]!.errors.join()).toMatch(/categor/i);
    expect(rows[5]!.errors.join()).toMatch(/SKU/);
    expect(rows[6]!.errors.join()).toMatch(/barcode/i);
    expect(rows[7]!.errors.join()).toMatch(/exists|update/i);
  });

  it("'create missing' turns an unknown category / brand into a new one", () => {
    const [r] = checkImportRows([{ name: "Y", unit: "pcs", category: "Toys", brand: "NewCo" }], lookups(), opts({ createMissing: true }));
    expect(r).toMatchObject({ action: "create" });
    expect(r!.data).toMatchObject({ categoryId: null, categoryNew: "Toys", brandNew: "NewCo" });
  });

  it("update by SKU: name and unit optional, opening qty only warns, needs a location for new stock", () => {
    const [u, n] = checkImportRows([{ sku: "old-1", selling_price: "99", opening_qty: "4" }, { name: "Fresh", unit: "pcs", opening_qty: "2" }], lookups(), opts({ updateExisting: true, locationId: null }));
    expect(u).toMatchObject({ action: "update" });
    expect(u!.data).toMatchObject({ updateVariationId: 100, updateProductId: 99 });
    expect(Number(u!.data!.selling)).toBe(99);
    expect(u!.warnings.length).toBeGreaterThan(0);
    expect(n).toMatchObject({ action: "error" });
    expect(n!.errors.join()).toMatch(/location/i);
  });
});

run("product CSV import — writes", () => {
  it("creates products with opening stock in one go, then updates them by SKU", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const { session, L, bid } = await sessionOf(tx);
      const [unit] = await tx.execute<{ name: string }>(sql`select name from units where business_id = ${bid} and deleted_at is null limit 1`);
      const tag = String(Math.floor(Math.random() * 1e8));
      const rows = [
        { name: "Imp A " + tag, sku: "IMPA" + tag, unit: unit!.name, selling_price: "120", purchase_price: "80", opening_qty: "5" },
        { name: "Imp B " + tag, sku: "IMPB" + tag, unit: unit!.name, selling_price: "60" },
        { name: "Bad " + tag, unit: "no-such-unit-" + tag },
      ];
      const r = await importProducts(tx, session, rows, opts({ locationId: L }));
      expect(r).toMatchObject({ create: 2, update: 0, errors: 1 });
      expect(r.imported).toHaveLength(2);
      expect(r.openingDoc?.docNo).toBeTruthy();
      const [stock] = await tx.execute<{ q: string }>(sql`select coalesce(sum(sl.qty_on_hand), 0)::text q from stock_levels sl join variations v on v.id = sl.variation_id where v.business_id = ${bid} and v.sku = ${"IMPA" + tag}`);
      expect(Number(stock!.q)).toBe(5);
      const [mv] = await tx.execute<{ n: number }>(sql`select count(*)::int n from stock_movements where document_id = ${r.openingDoc!.id}`);
      expect(mv!.n).toBe(1);

      // same SKU again without "update existing" → a problem row; with it → updated in place
      const again = await importProducts(tx, session, [{ sku: "IMPB" + tag, selling_price: "75" }], opts({ locationId: L }));
      expect(again).toMatchObject({ create: 0, update: 0, errors: 1 });
      const upd = await importProducts(tx, session, [{ sku: "IMPB" + tag, selling_price: "75" }], opts({ updateExisting: true, locationId: L }));
      expect(upd).toMatchObject({ create: 0, update: 1, errors: 0 });
      const [v] = await tx.execute<{ name: string; price: string; n: number }>(sql`select p.name, v.sell_price_inc::text price, (select count(*)::int from products where business_id = ${bid} and name = ${"Imp B " + tag}) n
        from variations v join products p on p.id = v.product_id where v.business_id = ${bid} and v.sku = ${"IMPB" + tag}`);
      expect(v).toMatchObject({ name: "Imp B " + tag, n: 1 });
      expect(Number(v!.price)).toBe(75);
    });
  });

  it("imports a big file in a handful of statements, not one per row", { timeout: 120000 }, async () => {
    await inRollback(async (tx) => {
      const { session, L, bid } = await sessionOf(tx);
      const [unit] = await tx.execute<{ name: string }>(sql`select name from units where business_id = ${bid} and deleted_at is null limit 1`);
      const tag = String(Math.floor(Math.random() * 1e8));
      // 300 existing products to update by SKU
      const first = await importProducts(tx, session, Array.from({ length: 300 }, (_, i) => ({ name: `Old ${tag} ${i}`, sku: `OLD${tag}-${i}`, unit: unit!.name, selling_price: "50", purchase_price: "30", hsn: "1234" })), opts({ locationId: L }));
      expect(first).toMatchObject({ create: 300, errors: 0 });

      // count what goes to the database: every query starts at one of these on the transaction
      let calls = 0;
      const counted = new Proxy(tx, { get(t, k, r) { const v = Reflect.get(t, k, r); return typeof v === "function" && ["execute", "insert", "select", "update", "delete"].includes(String(k)) ? (...a: unknown[]) => { calls++; return v.apply(t, a); } : v; } }) as Tx;
      const rows = [
        ...Array.from({ length: 600 }, (_, i) => ({ name: `New ${tag} ${i}`, sku: `NEW${tag}-${i}`, unit: unit!.name, selling_price: "120", purchase_price: "80", opening_qty: String(1 + (i % 5)) })),
        ...Array.from({ length: 300 }, (_, i) => ({ name: `Auto ${tag} ${i}`, unit: unit!.name, selling_price: "10" })),
        ...Array.from({ length: 300 }, (_, i) => ({ sku: `OLD${tag}-${i}`, selling_price: "55", ...(i === 0 ? { name: `Renamed ${tag}` } : {}) })),
      ];
      const r = await importProducts(counted, session, rows, opts({ updateExisting: true, locationId: L }));
      expect(r).toMatchObject({ create: 900, update: 300, errors: 0 });
      expect(calls).toBeLessThan(60); // it was several per row before

      const [st] = await tx.execute<{ q: string; mv: number; layers: string }>(sql`select (select coalesce(sum(qty_on_hand), 0)::text from stock_levels where variation_id in (select id from variations where business_id = ${bid} and sku like ${`NEW${tag}-%`})) q,
        (select count(*)::int from stock_movements where document_id = ${r.openingDoc!.id}) mv,
        (select coalesce(sum(qty_remaining), 0)::text from stock_layers where source_document_id = ${r.openingDoc!.id}) layers`);
      expect([Number(st!.q), st!.mv, Number(st!.layers)]).toEqual([1800, 600, 1800]); // 600 items × 1–5, one movement and batch each
      const [auto] = await tx.execute<{ n: number; d: number }>(sql`select count(*)::int n, count(distinct v.sku)::int d from variations v join products p on p.id = v.product_id where p.business_id = ${bid} and p.name like ${`Auto ${tag} %`} and v.sku = p.sku`);
      expect(auto).toEqual({ n: 300, d: 300 }); // each got its own free SKU
      const [up] = await tx.execute<{ price: string; pe: string; hsn: string; renamed: number }>(sql`select v.sell_price_inc::text price, v.purchase_price_exc::text pe, p.hsn_code hsn,
        (select count(*)::int from products where business_id = ${bid} and name = ${`Renamed ${tag}`}) renamed from variations v join products p on p.id = v.product_id where v.business_id = ${bid} and v.sku = ${`OLD${tag}-7`}`);
      expect([Number(up!.price), Number(up!.pe), up!.hsn, up!.renamed]).toEqual([55, 30, "1234", 1]); // blank cells kept
    });
  });
});

describe("credit aging buckets and periods", () => {
  it("puts days in 0–30 / 31–60 / 61–90 / 90+", () => {
    expect([0, 30, 31, 60, 61, 90, 91, 400].map((d) => agingBucket(d).label)).toEqual(["0–30 days", "0–30 days", "31–60 days", "31–60 days", "61–90 days", "61–90 days", "90+ days", "90+ days"]);
  });
  it("compares with the same number of days just before", () => {
    expect(previousPeriod("2026-03-11", "2026-03-20")).toMatchObject({ from: "2026-03-01", to: "2026-03-10", days: 10 });
  });
  it("registers the new reports", () => {
    const slugs = new Set(REPORTS.map((r) => r.slug));
    for (const s of ["sales-performance", "purchase-performance", "purchases-by-method", "top-expenses", "recurring-expenses", "credit-aging", "top-performers"]) expect(slugs.has(s)).toBe(true);
  });
});

run("credit aging report", () => {
  it("splits a customer's unpaid bills by age", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const { session, L, bid } = await sessionOf(tx);
      const [u] = await tx.execute<{ id: number }>(sql`select id::int from users where business_id = ${bid} order by id limit 1`);
      const tag = Math.floor(Math.random() * 1e8);
      const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, credit_limit) values (${bid}, 'customer', ${"T-Aging " + tag}, '9000077777', 500) returning id::int`);
      const bill = (days: number, grand: number, paid: number) => tx.execute(sql`insert into documents (public_id, business_id, location_id, type, sub_type, status, contact_id, doc_date, grand_total, paid_total, created_by)
        values (${"ag" + Math.random()}, ${bid}, ${L}, 'sale', 'invoice', 'final', ${c!.id}, now() - make_interval(days => ${days}), ${grand}, ${paid}, ${u!.id})`);
      await bill(5, 100, 0);
      await bill(45, 300, 100);
      await bill(75, 50, 0);
      await bill(120, 400, 0);
      await bill(200, 80, 80); // paid — not shown
      const def = PERFORMANCE_REPORTS.contacts.find((r) => r.slug === "credit-aging")!;
      const res = await def.run!(session, { from: "", to: "", range: "all", locationId: null, params: {}, tz: "Asia/Kolkata", sort: "", view: "", q: "" });
      const row = res.rows.find((r) => Number(r.id) === c!.id)!;
      expect(row).toBeTruthy();
      expect([row.b0, row.b1, row.b2, row.b3, row.total].map(Number)).toEqual([100, 200, 50, 400, 750]);
      expect(Number(row.bills)).toBe(4);
      expect(row.bucket).toBe("90+ days");
      expect(Number(row.over_limit)).toBe(250);
    });
  });
});

describe("share message templates", () => {
  it("fills placeholders, any case, and leaves unknown ones as typed", () => {
    expect(fillTemplate("Hi {customer}, bill {DocNo} for {amount}: {link} {nope}", { customer: "Ravi", docNo: "INV-7", amount: "₹1,200.00", link: "https://x/i/abc" }))
      .toBe("Hi Ravi, bill INV-7 for ₹1,200.00: https://x/i/abc {nope}");
  });
  it("{dueLine} only shows when something is due", () => {
    const tpl = "Total {amount}.{dueLine} Thanks";
    expect(fillTemplate(tpl, { amount: "100", due: "40", dueAmount: 40 })).toMatch(/40/);
    expect(fillTemplate(tpl, { amount: "100", due: "0", dueAmount: 0 })).toBe("Total 100. Thanks");
  });
  it("blank saved templates fall back to the defaults", () => {
    const t = shareTemplatesOf({ shareTemplates: { bill: "Custom {docNo}", quote: "  " } });
    expect(t.bill).toBe("Custom {docNo}");
    expect(t.quote).toBe(SHARE_DEFAULTS.quote);
    expect(t.receipt).toBe(SHARE_DEFAULTS.receipt);
  });
});

describe("barcode labels", () => {
  it("Code128: set C for even digit runs, set B otherwise, with the checksum", () => {
    expect(code128Codes("1234")).toEqual([105, 12, 34, 82, 106]);
    // an odd digit count stays in set C and ends with CODE B + the last digit (a 15-digit IMEI is not set B)
    expect(code128Codes("12345")).toEqual([105, 12, 34, 100, 21, (105 + 12 + 34 * 2 + 100 * 3 + 21 * 4) % 103, 106]);
    expect(code128Codes("490154203237518")).toHaveLength(1 + 7 + 2 + 2);
    const b = code128Codes("AB");
    expect(b[0]).toBe(104);
    expect(b.at(-1)).toBe(106);
    expect(b.at(-2)).toBe((104 + 33 * 1 + 34 * 2) % 103);
    // every symbol is 11 modules, the stop 13, plus the quiet zones
    expect(code128Modules("1234").reduce((a, n) => a + n, 0)).toBeGreaterThanOrEqual(4 * 11 + 13);
  });
  it("label items round-trip and qty 0 drops out", () => {
    expect(decodeLabelItems(encodeLabelItems([{ variationId: 5, qty: 3 }, { variationId: 9, qty: 0 }]))).toEqual([{ variationId: 5, qty: 3 }]);
    // the old single layout (settings.labels) becomes the shop's first template (tests/labels.test.ts has the rest)
    expect(legacyToTemplate({ widthMm: 50 })).toMatchObject({ name: "Shop labels", labelWMm: 50, labelHMm: 25 });
  });
  it("CSV parse / write handles quotes, BOM and semicolons", () => {
    expect(parseCsv('﻿name;price\n"Rice ""Gold""";45\n')).toEqual([["name", "price"], ['Rice "Gold"', "45"]]);
    expect(parseCsv(toCsv([["a,b", "c"]]))).toEqual([["a,b", "c"]]);
  });
});
