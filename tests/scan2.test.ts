import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Tx } from "../src/lib/services/stock";
import type { Session } from "../src/lib/auth/session";
import { gtinCheckDigit } from "../src/lib/barcode/ean";
import { scaleQuantity, type ScaleBarcode } from "../src/lib/barcode/scan";
import { resolveLineScan } from "../src/lib/services/line-scan";
import { searchVariations } from "../src/lib/services/purchases";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
// the sessions here are built by the test, not by getSession()
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * Scanning on the sale / purchase forms (modules/products.md §Scanning): one server resolver (services/line-scan.ts)
 * in the POS order — exact barcode, exact SKU, weighing-scale label — and the scale label's quantity.
 */
const ean13 = (body12: string) => body12 + gtinCheckDigit(body12);
const WEIGHT: ScaleBarcode = { enabled: true, prefix: "21", itemDigits: 5, valueDigits: 5, decimals: 3, value: "weight" };
const PRICE: ScaleBarcode = { ...WEIGHT, decimals: 2, value: "price" };

describe("scale label quantity (decimal math)", () => {
  it("a weight label is the weight; a price label is price ÷ unit price to 3 places", () => {
    expect(scaleQuantity({ value: 1.25, kind: "weight" }, 999)).toBe("1.25");
    expect(scaleQuantity({ value: 125, kind: "price" }, "250")).toBe("0.5");
    expect(scaleQuantity({ value: 100, kind: "price" }, "300")).toBe("0.333");
    expect(scaleQuantity({ value: 0.3, kind: "price" }, "0.1")).toBe("3"); // 0.3 / 0.1 in floats is 2.9999999999999996
    expect(scaleQuantity({ value: 100, kind: "price" }, "0")).toBe("0"); // no price: no quantity
  });
});

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try { await db.transaction(async (tx) => { h.tx = tx; await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; }); }
  finally { await client.end(); }
}
async function fixture(tx: Tx, scale: ScaleBarcode | null = null) {
  const [biz] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
  const bid = Number(biz!.id);
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const L = Number(loc!.id);
  const session = { user: { id: 1 }, business: { id: bid, name: "Test shop", settings: scale ? { scaleBarcode: scale } : {}, enabledModules: {}, timeZone: "Asia/Kolkata" }, permissions: new Set<string>(), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
  const product = async (name: string, sku: string, barcode: string | null = null, price = 100) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id) values (${bid}, ${name}, ${sku}, ${unit!.id}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, barcode, sell_price_inc, sell_price_exc) values (${bid}, ${p!.id}, ${sku}, ${barcode}, ${price}, ${price}) returning id`);
    return Number(v!.id);
  };
  return { bid, L, session, product };
}

run("sale form scan resolver", () => {
  it("exact barcode beats exact SKU, exact SKU beats a part match, and a part never matches", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const byBarcode = await f.product("T-scan Biscuit", "T-SCAN-B1", "TSC77001");
      const bySku = await f.product("T-scan Other", "TSC77001"); // its SKU is the other item's barcode
      const sku9 = await f.product("T-scan Nine", "T-SCN-9");
      await f.product("T-scan Ninety", "T-SCN-99");
      await f.product("T-scan Box T-SCN-9 big", "T-SCN-X");

      const a = await resolveLineScan(f.session, " TSC77001 ", { kind: "sale" });
      expect(a).toMatchObject({ via: "barcode", quantity: "1" });
      expect(a && "variation" in a && a.variation.variationId).toBe(byBarcode);

      const b = await resolveLineScan(f.session, "t-scn-9", { kind: "sale" }); // any letter case
      expect(b).toMatchObject({ via: "sku" });
      expect(b && "variation" in b && b.variation.variationId).toBe(sku9);

      // "T-SCN" is part of three SKUs and a name: not a code — the form falls back to the name search
      expect(await resolveLineScan(f.session, "T-SCN", { kind: "sale" })).toBeNull();
      expect(await resolveLineScan(f.session, "TSC7700", { kind: "purchase" })).toBeNull();

      // the name search lists the same pick first (the grid's dropdown)
      expect((await searchVariations(f.session, "TSC77001"))[0]!.variationId).toBe(byBarcode);
      expect((await searchVariations(f.session, "TSC77001")).map((r) => r.variationId)).toContain(bySku);
    });
  });

  it("a weight scale label adds its weight; a price label adds price ÷ the bill's unit price", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, WEIGHT);
      const veg = await f.product("T-scan Tomato", "T-0042X", null, 250);
      await tx.execute(sql`update variations set sku = '42' where id = ${veg}`); // scale item code 00042 → SKU 42
      const w = await resolveLineScan(f.session, ean13("210004201250"), { kind: "sale" });
      expect(w).toMatchObject({ via: "scale", kind: "weight", value: 1.25, quantity: "1.25" });
      expect(w && "variation" in w && w.variation.variationId).toBe(veg);

      const p = await fixture(tx, PRICE);
      const r = await resolveLineScan(p.session, ean13("210004212500"), { kind: "sale" }); // ₹125.00 at ₹250 / kg
      expect(r).toMatchObject({ via: "scale", kind: "price", value: 125, quantity: "0.5" });
      const third = await resolveLineScan(p.session, ean13("210004210000"), { kind: "purchase" }); // ₹100.00 at ₹250 → 0.4
      expect(third).toMatchObject({ via: "scale", quantity: "0.4" });

      // the bill's price group decides the unit price (₹200 / kg in that group → 0.625)
      const [pg] = await tx.execute<{ id: number }>(sql`insert into price_groups (business_id, name) values (${p.bid}, 'T-scan wholesale') returning id`);
      await tx.execute(sql`insert into variation_prices (variation_id, price_group_id, price_type, value) values (${veg}, ${pg!.id}, 'fixed', 200)`);
      const g = await resolveLineScan(p.session, ean13("210004212500"), { kind: "sale", priceGroupId: Number(pg!.id) });
      expect(g).toMatchObject({ via: "scale", quantity: "0.625" });

      // a misread (wrong check digit) is not a scale label
      const bad = "210004201250" + ((gtinCheckDigit("210004201250") + 1) % 10);
      expect(await resolveLineScan(f.session, bad, { kind: "sale" })).toBeNull();
    });
  });

  it("a scale label whose item code is no item finds nothing", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, WEIGHT);
      await f.product("T-scan Tomato", "42", null, 250);
      expect(await resolveLineScan(f.session, ean13("210099901250"), { kind: "sale", locationId: f.L })).toBeNull();
      // scale labels switched off: the same code is just an unknown code
      const off = await fixture(tx, null);
      expect(await resolveLineScan(off.session, ean13("210004201250"), { kind: "sale" })).toBeNull();
    });
  });
});
