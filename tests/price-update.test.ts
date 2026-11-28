import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { applyPriceChanges, applyPriceFile, checkPriceRows, listPriceRows, previewPriceFile, priceExportRows, type FileCurrent } from "../src/lib/services/price-update";
import { cleanPrice, mapPriceHeader } from "../src/lib/price-update-shape";
import { readXlsx, writeXlsx, isZip } from "../src/lib/xlsx";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/** Inventory › Price update (modules/pricing.md §Price update). DB parts need TEST_DATABASE_URL. */
const groups = [{ id: 7, name: "Wholesale" }, { id: 8, name: "Online" }];
const cur = (o: Partial<FileCurrent> = {}): FileCurrent => ({ variationId: 1, productId: 1, name: "Rice", follows: false, purchasePriceExc: "380.0000", sellPriceInc: "450.0000", prices: { 7: "420.0000" }, ...o });

describe("price update — file shape", () => {
  it("maps the export header back, groups with or without the suffix, each column once", () => {
    expect(mapPriceHeader(["Name", "SKU", "Purchase price (exc tax)", "Selling price (inc tax)", "Wholesale (price group)", "online", "SKU", "Notes"], groups))
      .toEqual(["", "sku", "purchase", "sell", "g:7", "g:8", "", ""]);
  });
  it("cleans typed prices", () => {
    expect(cleanPrice(" ₹1,250.50 ")).toEqual({ ok: true, value: "1250.50" });
    expect(cleanPrice("")).toEqual({ ok: true, value: "" });
    expect(cleanPrice("-5").ok).toBe(false);
    expect(cleanPrice("12a").ok).toBe(false);
    expect(cleanPrice("abc").ok).toBe(false);
    expect(cleanPrice("Rs.450")).toEqual({ ok: true, value: "450" });
    expect(cleanPrice("$ 12")).toEqual({ ok: true, value: "12" });
  });
});

describe("price update — file check", () => {
  const current = new Map([["rice", cur()], ["oil", cur({ variationId: 2, productId: 2, name: "Oil", prices: {} })], ["size-l", cur({ variationId: 3, follows: true })]]);
  const head = ["Name", "SKU", "Purchase price (exc tax)", "Selling price (inc tax)", "Wholesale (price group)", "Online (price group)"];
  it("changes only what differs; blank base price = leave; blank group = remove", () => {
    const r = checkPriceRows([head,
      ["Rice", "RICE", "380", "470", "420", "440"], // sell + Online change; Wholesale same
      ["Oil", "oil", "", "450.00", "", ""], // nothing changes
      ["Rice again", "rice", "1", "1", "", ""], // duplicate SKU
      ["?", "NOPE", "1", "1", "", ""], // unknown SKU
      ["L", "SIZE-L", "1", "1", "", ""], // follows its main item
      ["Bad", "", "x", "1", "", ""], // no SKU, bad price
    ], groups, current, { canPurchase: true });
    expect(r.rows.map((x) => x.action)).toEqual(["change", "same", "error", "error", "error", "error"]);
    expect(r.rows[0]!.change).toEqual({ variationId: 1, sellPriceInc: "470", prices: { 8: "440" } });
    expect(r.rows[0]!.changes.map((c) => `${c.label} ${c.from}→${c.to}`)).toEqual(["Selling 450→470", "Online —→440"]);
    expect(r.rows[2]!.errors.join()).toMatch(/row 2/);
    expect(r.rows[5]!.errors.join()).toMatch(/SKU is empty/);
    const removed = checkPriceRows([head, ["Rice", "RICE", "", "", "", ""]], groups, current, { canPurchase: true });
    expect(removed.rows[0]!.change).toEqual({ variationId: 1, prices: { 7: null } });
  });
  it("ignores the purchase column without permission to see it, and needs SKU + a price column", () => {
    const r = checkPriceRows([head, ["Rice", "RICE", "1", "450", "420", ""]], groups, current, { canPurchase: false });
    expect(r.rows[0]!.action).toBe("same");
    expect(r.ignored.join()).toMatch(/Purchase/);
    expect(() => checkPriceRows([["Name", "Selling price"], ["a", "1"]], groups, current, { canPurchase: true })).toThrow(/SKU/);
    expect(() => checkPriceRows([["SKU", "Name"], ["a", "1"]], groups, current, { canPurchase: true })).toThrow(/price columns/);
  });
});

describe("xlsx round trip", () => {
  it("writes a workbook that reads back as the same rows", async () => {
    const rows = [["Name", "SKU", "Selling price (inc tax)"], ["Rice & <Dal> \"5kg\"", "00123", 450.5], ["Oil", "OIL-1", null], ["ചായ", "TEA", 12]];
    const bytes = writeXlsx(rows, { sheet: "Prices" });
    expect(isZip(bytes)).toBe(true);
    expect(await readXlsx(bytes)).toEqual([["Name", "SKU", "Selling price (inc tax)"], ["Rice & <Dal> \"5kg\"", "00123", "450.5"], ["Oil", "OIL-1"], ["ചായ", "TEA", "12"]]);
  });
});

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try { await db.transaction(async (tx) => { h.tx = tx; await fn(tx as never); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; }); }
  finally { await client.end(); }
}
async function sessionOf(tx: Tx, drop: string[] = []) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const [loc] = await tx.execute<{ id: number }>(sql`select id::int from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
  const [usr] = await tx.execute<{ id: number }>(sql`select id::int from users where business_id = ${business.id} order by id limit 1`);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(usr!.id)) }))!;
  const L = Number(loc!.id);
  return { bid: business.id, session: { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business, permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => !drop.includes(k))), denied: new Set<string>(), locationIds: [L] } as unknown as Session };
}

run("price update — database", () => {
  it("grid save, follower variants, export → file → apply", async () => {
    await inRollback(async (tx) => {
      const { bid, session } = await sessionOf(tx);
      const [unit] = await tx.insert(schema.units).values({ businessId: bid, name: "PU test unit", shortName: "put" }).returning({ id: schema.units.id });
      const [g] = await tx.insert(schema.priceGroups).values({ businessId: bid, name: "PU Wholesale" }).returning({ id: schema.priceGroups.id });
      const [p] = await tx.insert(schema.products).values({ businessId: bid, name: "PU Rice", type: "single", sku: "PU-RICE", unitId: unit!.id }).returning({ id: schema.products.id });
      const [core] = await tx.insert(schema.variations).values({ businessId: bid, productId: p!.id, name: "DEFAULT", sku: "PU-RICE", purchasePriceExc: "100", sellPriceInc: "150", sellPriceExc: "150" }).returning({ id: schema.variations.id });
      const [follow] = await tx.insert(schema.variations).values({ businessId: bid, productId: p!.id, name: "Bag", sku: "PU-RICE-B", baseVariationId: core!.id, ownPrice: false, sellPriceInc: "150" }).returning({ id: schema.variations.id });
      await tx.insert(schema.variationPrices).values({ variationId: core!.id, priceGroupId: g!.id, priceType: "percentage", value: "10" });

      const list = await listPriceRows(tx, session, { search: "PU Rice" });
      expect(list.rows.map((r) => r.sku)).toEqual(["PU-RICE"]); // the follower is not listed
      expect(Number(list.rows[0]!.prices[String(g!.id)])).toBe(135); // 10 % off 150

      const r = await applyPriceChanges(tx, session, [{ variationId: core!.id, sellPriceInc: "200", prices: { [g!.id]: "180" } }], "grid");
      expect(r).toEqual({ products: 1, rows: 1 });
      const [v] = await tx.execute<{ s: string; f: string; gp: string; gt: string; fgp: string }>(sql`select v.sell_price_inc::text s, f.sell_price_inc::text f,
        (select value::text from variation_prices where variation_id = v.id) gp, (select price_type from variation_prices where variation_id = v.id) gt,
        (select value::text from variation_prices where variation_id = f.id) fgp from variations v, variations f where v.id = ${core!.id} and f.id = ${follow!.id}`);
      expect(v).toMatchObject({ gt: "fixed" });
      expect([Number(v!.s), Number(v!.f), Number(v!.gp), Number(v!.fgp)]).toEqual([200, 200, 180, 180]);

      // the export, edited, comes back as one change
      const ex = await priceExportRows(tx, session, { search: "PU Rice" });
      const table = [ex.header, ...ex.rows].map((row) => row.map((c) => (c == null ? "" : String(c))));
      const sellAt = ex.header.indexOf("Selling price (inc tax)"), gAt = ex.header.indexOf("PU Wholesale (price group)");
      table[1]![sellAt] = "210"; table[1]![gAt] = "";
      const pre = await previewPriceFile(tx, session, table);
      expect(pre).toMatchObject({ change: 1, errors: 0 });
      const done = await applyPriceFile(tx, session, table);
      expect(done.applied).toEqual({ products: 1, rows: 1 });
      const [after] = await tx.execute<{ s: string; n: number }>(sql`select sell_price_inc::text s, (select count(*)::int from variation_prices where variation_id = ${core!.id}) n from variations where id = ${core!.id}`);
      expect(Number(after!.s)).toBe(210); expect(after!.n).toBe(0);
    });
  });

  it("needs product.edit_prices, and purchase prices need view_purchase_price", async () => {
    await inRollback(async (tx) => {
      const { session } = await sessionOf(tx, ["product.edit_prices"]);
      await expect(applyPriceChanges(tx, session, [{ variationId: 1, sellPriceInc: "1" }], "grid")).rejects.toThrow(/edit_prices/);
      const { session: s2 } = await sessionOf(tx, ["product.view_purchase_price"]);
      await expect(applyPriceChanges(tx, s2, [{ variationId: 1, purchasePriceExc: "1" }], "grid")).rejects.toThrow(/purchase/);
      expect((await listPriceRows(tx, s2, {})).rows.every((r) => r.purchasePriceExc === "")).toBe(true);
    });
  });
});
