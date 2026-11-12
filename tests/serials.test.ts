import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { receiveStock, issueStock, returnStock, reverseDocumentStock, stockDrift, type Tx } from "../src/lib/services/stock";

/**
 * Serial / IMEI tracking in the stock engine (modules/products.md §Serial numbers, docs/25 M0): one layer of qty 1 per
 * serial, status kept in step with the layer, history rows for every change. Each test in a rolled-back transaction
 * against TEST_DATABASE_URL (tests/setup-db.ts).
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx, name: string, serialised = true) {
  const [biz] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
  const bid = Number(biz!.id);
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
  const [loc2] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name) values (${bid}, ${"S" + Math.floor(Math.random() * 1e6)}, 'Second shop') returning id`);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} limit 1`);
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [w] = await tx.execute<{ id: number }>(sql`insert into warranties (business_id, name, duration, duration_unit) values (${bid}, '1 year', 12, 'months') returning id`);
  const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, enable_serial_numbers, warranty_id) values (${bid}, ${name}, ${name}, ${unit!.id}, ${serialised}, ${w!.id}) returning id`);
  const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${p!.id}, ${name}) returning id`);
  const L1 = Number(loc!.id), L2 = Number(loc2!.id), V = Number(v!.id);
  const doc = async (type: string, status: string, locationId = L1) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${locationId}, ${type}, ${status}, now(), ${usr!.id}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${p!.id}, ${V}, 1) returning id`);
    return { documentId: Number(d!.id), documentLineId: Number(l!.id) };
  };
  const at = (locationId: number) => ({ businessId: bid, locationId, variationId: V, productId: Number(p!.id), createdBy: Number(usr!.id), movedAt: new Date() });
  const serial = async (n: string) => (await tx.execute<{ status: string; location_id: number | null; layer_id: number | null; unit_cost: string | null; sale_line_id: number | null; warranty_until: string | null }>(sql`
    select status, location_id::int, layer_id::int, unit_cost, sale_line_id::int, warranty_until::text from product_serials where business_id = ${bid} and serial_number = ${n}`))[0];
  const events = async (n: string) => (await tx.execute<{ event: string; to_status: string }>(sql`
    select e.event, e.to_status from product_serial_events e join product_serials ps on ps.id = e.serial_id where ps.business_id = ${bid} and ps.serial_number = ${n} order by e.id`)).map((r) => `${r.event}:${r.to_status}`);
  const level = async (locationId = L1) => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${V} and location_id = ${locationId}`))[0]?.q ?? 0);
  const balanced = async () => expect(await stockDrift(tx, bid, [{ variationId: V, locationId: L1 }, { variationId: V, locationId: L2 }])).toEqual([]);
  return { bid, L1, L2, V, doc, at, serial, events, level, balanced };
}

const imeis = ["356938035643809", "490154203237518", "353918050335475"];

run("serial / IMEI tracking", () => {
  it("a purchase of 3 phones makes 3 serials, each with its own layer and cost", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-phone-a");
      const pur = await f.doc("purchase", "received");
      await receiveStock(tx, { ...f.at(f.L1), ...pur, type: "purchase", qty: 3, unitCost: 15000, serials: imeis.map((n) => ({ number: n })) });
      expect(await f.level()).toBe(3);
      for (const n of imeis) expect(await f.serial(n)).toMatchObject({ status: "in_stock", location_id: f.L1, unit_cost: "15000.0000" });
      const layers = await tx.execute<{ q: string }>(sql`select qty_in q from stock_layers where source_line_id = ${pur.documentLineId}`);
      expect(layers.map((l) => Number(l.q))).toEqual([1, 1, 1]);
      expect(await f.events(imeis[0]!)).toEqual(["received:in_stock"]);
      await f.balanced();
    });
  });

  it("refuses a duplicate, a count that does not match, and an item without serials", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-phone-b");
      const pur = await f.doc("purchase", "received");
      await receiveStock(tx, { ...f.at(f.L1), ...pur, type: "purchase", qty: 1, unitCost: 100, serials: [{ number: imeis[0]! }] });
      const again = await f.doc("purchase", "received");
      await expect(receiveStock(tx, { ...f.at(f.L1), ...again, type: "purchase", qty: 1, unitCost: 100, serials: [{ number: imeis[0]! }] })).rejects.toThrow(/already in stock/);
      await expect(receiveStock(tx, { ...f.at(f.L1), ...again, type: "purchase", qty: 2, unitCost: 100, serials: [{ number: imeis[1]! }] })).rejects.toThrow(/must match/);
      await expect(receiveStock(tx, { ...f.at(f.L1), ...again, type: "purchase", qty: 2, unitCost: 100, serials: [{ number: imeis[1]! }, { number: imeis[1]! }] })).rejects.toThrow(/entered twice/);
      const g = await fixture(tx, "T-plain", false);
      const p2 = await g.doc("purchase", "received");
      await expect(receiveStock(tx, { ...g.at(g.L1), ...p2, type: "purchase", qty: 1, unitCost: 100, serials: [{ number: "X1" }] })).rejects.toThrow(/does not track serial numbers/);
    });
  });

  it("sells by IMEI, returns it, and a cancelled sale puts the unit back", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-phone-c");
      const pur = await f.doc("purchase", "received");
      await receiveStock(tx, { ...f.at(f.L1), ...pur, type: "purchase", qty: 3, unitCost: 15000, serials: imeis.map((n) => ({ number: n })) });

      const sale = await f.doc("sale", "final");
      const r = await issueStock(tx, { ...f.at(f.L1), ...sale, type: "sale", qty: 1, serials: [imeis[1]!] });
      expect(Number(r.unitCost)).toBe(15000);
      const sold = await f.serial(imeis[1]!);
      expect(sold).toMatchObject({ status: "sold", sale_line_id: sale.documentLineId });
      expect(sold!.warranty_until).not.toBeNull();
      expect(await f.serial(imeis[0]!)).toMatchObject({ status: "in_stock" });
      // a sold unit cannot leave again
      const sale2 = await f.doc("sale", "final");
      await expect(issueStock(tx, { ...f.at(f.L1), ...sale2, type: "sale", qty: 1, serials: [imeis[1]!] })).rejects.toThrow(/is sold/);
      await expect(issueStock(tx, { ...f.at(f.L1), ...sale2, type: "sale", qty: 1, serials: ["000000000000000"] })).rejects.toThrow(/not in stock/);

      const ret = await f.doc("sale_return", "final");
      await returnStock(tx, { ...f.at(f.L1), ...ret, soldLineId: sale.documentLineId, qty: 1, fallbackCost: 0, serials: [imeis[1]!] });
      expect(await f.serial(imeis[1]!)).toMatchObject({ status: "in_stock", sale_line_id: null, warranty_until: null });
      await expect(returnStock(tx, { ...f.at(f.L1), ...ret, soldLineId: sale.documentLineId, qty: 1, fallbackCost: 0, serials: [imeis[0]!] })).rejects.toThrow(/was not sold on this bill/);

      const sale3 = await f.doc("sale", "final");
      await issueStock(tx, { ...f.at(f.L1), ...sale3, type: "sale", qty: 1, serials: [imeis[2]!] });
      await reverseDocumentStock(tx, sale3.documentId, { businessId: f.bid, createdBy: f.at(f.L1).createdBy });
      expect(await f.serial(imeis[2]!)).toMatchObject({ status: "in_stock" });
      expect(await f.events(imeis[1]!)).toEqual(["received:in_stock", "sold:sold", "restored:in_stock"]);
      expect(await f.level()).toBe(3);
      await f.balanced();
    });
  });

  it("a sale without serial numbers still marks the unit it took, and skips units in repair", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-phone-d");
      const pur = await f.doc("purchase", "received");
      await receiveStock(tx, { ...f.at(f.L1), ...pur, type: "purchase", qty: 2, unitCost: 100, serials: imeis.slice(0, 2).map((n) => ({ number: n })) });
      await tx.execute(sql`update product_serials set status = 'in_repair' where business_id = ${f.bid} and serial_number = ${imeis[0]!}`);
      const sale = await f.doc("sale", "final");
      await issueStock(tx, { ...f.at(f.L1), ...sale, type: "sale", qty: 1 });
      expect(await f.serial(imeis[1]!)).toMatchObject({ status: "sold" });
      expect(await f.serial(imeis[0]!)).toMatchObject({ status: "in_repair" });
      await f.balanced();
    });
  });

  it("a transfer moves the unit to the other shop at its own cost", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-phone-e");
      const pur = await f.doc("purchase", "received");
      await receiveStock(tx, { ...f.at(f.L1), ...pur, type: "purchase", qty: 1, unitCost: 9000, serials: [{ number: imeis[0]!, number2: imeis[1]! }] });
      const tr = await f.doc("stock_transfer", "in_transit");
      await issueStock(tx, { ...f.at(f.L1), ...tr, type: "transfer_out", qty: 1, serials: [imeis[1]!] }); // found by IMEI 2 too
      expect(await f.serial(imeis[0]!)).toMatchObject({ status: "in_transit" });
      await receiveStock(tx, { ...f.at(f.L2), ...tr, type: "transfer_in", qty: 1, unitCost: 9000, serials: [{ number: imeis[0]! }] });
      expect(await f.serial(imeis[0]!)).toMatchObject({ status: "in_stock", location_id: f.L2, unit_cost: "9000.0000" });
      expect(await f.level(f.L1)).toBe(0);
      expect(await f.level(f.L2)).toBe(1);
      const sale = await f.doc("sale", "final");
      await expect(issueStock(tx, { ...f.at(f.L1), ...sale, type: "sale", qty: 1, serials: [imeis[0]!] })).rejects.toThrow(/not at this shop/);
      await f.balanced();
    });
  });

  it("cancelling a purchase voids its serials, and the number can be bought again", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-phone-f");
      const pur = await f.doc("purchase", "received");
      await receiveStock(tx, { ...f.at(f.L1), ...pur, type: "purchase", qty: 1, unitCost: 100, serials: [{ number: imeis[0]! }] });
      await reverseDocumentStock(tx, pur.documentId, { businessId: f.bid, createdBy: f.at(f.L1).createdBy });
      expect(await f.serial(imeis[0]!)).toMatchObject({ status: "void", layer_id: null });
      const pur2 = await f.doc("purchase", "received");
      await receiveStock(tx, { ...f.at(f.L1), ...pur2, type: "purchase", qty: 1, unitCost: 120, serials: [{ number: imeis[0]! }] });
      expect(await f.serial(imeis[0]!)).toMatchObject({ status: "in_stock", unit_cost: "120.0000" });
      expect(await f.events(imeis[0]!)).toEqual(["received:in_stock", "void:void", "received:in_stock"]);
      await f.balanced();
    });
  });
});
