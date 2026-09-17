import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { receiveStock, issueStock, reverseDocumentStock, returnStock } from "../src/lib/services/stock";

/** Integration test against DATABASE_URL — everything runs in one transaction that is rolled back. Skipped when no DB. */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;

run("stock engine (FIFO/FEFO, reversal)", () => {
  it("allocates FIFO, freezes cost, reverses cleanly", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const ROLLBACK = new Error("rollback");
    await db.transaction(async (tx) => {
      const [biz] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
      const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${biz!.id} limit 1`);
      const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${biz!.id} limit 1`);
      const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${biz!.id} limit 1`);
      const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id) values (${biz!.id}, 'T-chicken', 'T-CHK', ${unit!.id}) returning id`);
      const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${biz!.id}, ${p!.id}, 'T-CHK') returning id`);
      const mkDoc = async (type: string, status: string) => {
        const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${biz!.id}, ${loc!.id}, ${type}, ${status}, now(), ${usr!.id}) returning id`);
        const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${p!.id}, ${v!.id}, 1) returning id`);
        return { doc: d!.id, line: l!.id };
      };
      const base = { businessId: biz!.id, locationId: loc!.id, variationId: v!.id, productId: p!.id, createdBy: usr!.id };

      // two purchase batches: 10 @ 100 (older, expiry later), 5 @ 120 (newer, expiry sooner)
      const a = await mkDoc("purchase", "received"), b = await mkDoc("purchase", "received");
      await receiveStock(tx, { ...base, type: "purchase", qty: 10, unitCost: 100, documentId: a.doc, documentLineId: a.line, movedAt: new Date("2026-09-01"), batch: { lotNumber: "A", expiryDate: "2026-12-31" } });
      await receiveStock(tx, { ...base, type: "purchase", qty: 5, unitCost: 120, documentId: b.doc, documentLineId: b.line, movedAt: new Date("2026-09-02"), batch: { lotNumber: "B", expiryDate: "2026-10-15" } });
      const lvl = async () => (await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${v!.id} and location_id = ${loc!.id}`))[0]!.q;
      expect(Number(await lvl())).toBe(15);

      // FEFO: sale of 7 takes 5 from B (expires first) then 2 from A → cost (5*120 + 2*100)/7
      const sale = await mkDoc("sale", "final");
      const r = await issueStock(tx, { ...base, type: "sale", qty: 7, documentId: sale.doc, documentLineId: sale.line, movedAt: new Date("2026-09-03") });
      expect(Number(r.totalCost)).toBe(800);
      expect(Number(await lvl())).toBe(8);
      const remB = await tx.execute<{ q: string }>(sql`select qty_remaining q from stock_layers where lot_number = 'B' and variation_id = ${v!.id}`);
      expect(Number(remB[0]!.q)).toBe(0);

      // Cannot reverse purchase B (consumed); can reverse the sale
      await expect(reverseDocumentStock(tx, b.doc, { businessId: biz!.id, createdBy: usr!.id })).rejects.toThrow(/already partly used/);
      await reverseDocumentStock(tx, sale.doc, { businessId: biz!.id, createdBy: usr!.id });
      expect(Number(await lvl())).toBe(15);
      const remB2 = await tx.execute<{ q: string }>(sql`select qty_remaining q from stock_layers where lot_number = 'B' and variation_id = ${v!.id}`);
      expect(Number(remB2[0]!.q)).toBe(5);

      // Return goes back into the batches it was sold from, last consumed first: sell 7 (5 from B, 2 from A), return 3 → A +2, B +1
      const sale2 = await mkDoc("sale", "final"), ret = await mkDoc("sale_return", "final");
      await issueStock(tx, { ...base, type: "sale", qty: 7, documentId: sale2.doc, documentLineId: sale2.line, movedAt: new Date("2026-09-04") });
      const back = await returnStock(tx, { ...base, soldLineId: sale2.line, qty: 3, fallbackCost: 0, documentId: ret.doc, documentLineId: ret.line, movedAt: new Date("2026-09-05") });
      expect(Number(back.unitCost)).toBeCloseTo((2 * 100 + 1 * 120) / 3, 3);
      expect(Number(await lvl())).toBe(11);
      const rem = await tx.execute<{ lot: string; q: string }>(sql`select lot_number lot, qty_remaining q from stock_layers where variation_id = ${v!.id} order by lot_number`);
      expect(rem.map((r) => [r.lot, Number(r.q)])).toEqual([["A", 10], ["B", 1]]);
      const layerCount = await tx.execute<{ n: number }>(sql`select count(*)::int n from stock_layers where variation_id = ${v!.id}`);
      expect(layerCount[0]!.n).toBe(2); // no new batch was invented

      // Insufficient stock blocked
      const big = await mkDoc("sale", "final");
      await expect(issueStock(tx, { ...base, type: "sale", qty: 100, documentId: big.doc, documentLineId: big.line, movedAt: new Date() })).rejects.toThrow(/Insufficient/);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
    await client.end();
  }, 30000);
});

run("negative stock billing", () => {
  it("sells below zero, then the next receipt absorbs the backlog", { timeout: 20000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const ROLLBACK = new Error("rollback");
    await db.transaction(async (tx) => {
      const [biz] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
      const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${biz!.id} limit 1`);
      const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${biz!.id} limit 1`);
      const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${biz!.id} limit 1`);
      const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id) values (${biz!.id}, 'T-neg', 'T-NEG', ${unit!.id}) returning id`);
      const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${biz!.id}, ${p!.id}, 'T-NEG') returning id`);
      const mkDoc = async (type: string, status: string) => {
        const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${biz!.id}, ${loc!.id}, ${type}, ${status}, now(), ${usr!.id}) returning id`);
        const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${p!.id}, ${v!.id}, 1) returning id`);
        return { doc: d!.id, line: l!.id };
      };
      const base = { businessId: biz!.id, locationId: loc!.id, variationId: v!.id, productId: p!.id, createdBy: usr!.id };
      const lvl = async () => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${v!.id} and location_id = ${loc!.id}`))[0]?.q ?? 0);

      const sale = await mkDoc("sale", "final");
      await expect(issueStock(tx, { ...base, type: "sale", qty: 3, documentId: sale.doc, documentLineId: sale.line, movedAt: new Date() })).rejects.toThrow(/Insufficient/);
      await issueStock(tx, { ...base, type: "sale", qty: 3, documentId: sale.doc, documentLineId: sale.line, movedAt: new Date(), allowNegative: true });
      expect(await lvl()).toBe(-3);

      const pur = await mkDoc("purchase", "received");
      const layerId = await receiveStock(tx, { ...base, type: "purchase", qty: 10, unitCost: 50, documentId: pur.doc, documentLineId: pur.line, movedAt: new Date() });
      expect(await lvl()).toBe(7);
      const [layer] = await tx.execute<{ qty_remaining: string }>(sql`select qty_remaining from stock_layers where id = ${layerId}`);
      expect(Number(layer!.qty_remaining)).toBe(7); // backlog of 3 consumed from the new batch

      // Cancelling the oversold sale after the receipt: 3 units come back that no layer holds → layers must follow the level.
      await reverseDocumentStock(tx, sale.doc, { businessId: biz!.id, createdBy: usr!.id });
      expect(await lvl()).toBe(10);
      const [sum] = await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_remaining), 0) q from stock_layers where variation_id = ${v!.id} and location_id = ${loc!.id}`);
      expect(Number(sum!.q)).toBe(10);
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
    await client.end();
  });
});
