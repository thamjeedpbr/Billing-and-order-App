import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { receiveStock, issueStock, returnStock, reverseDocumentStock, stockDrift, addCostToLayer, adjustLayerCost, type Tx } from "../src/lib/services/stock";

/**
 * The value invariant (review C1/C2): Σ movement qty × unit_cost (the books' closing stock) = Σ batch qty_remaining ×
 * unit_cost (the stock report), and COGS (−Σ sale/sale_return value) is the FIFO cost of what was sold — through
 * overselling, later receipts, cancels, returns and batch cost changes. Based on the ledger invariant (docs/03 §6): per variation + location, level = Σ stock_movements, and Σ batch qty_remaining =
 * the level when positive, 0 otherwise. Checked after every engine call here; vitest also sets STOCK_SELF_CHECK=1 so
 * the engine asserts it itself. Against DATABASE_URL, each test in one transaction that is rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

/** A throwaway product at two locations of the first business, and a document/line maker. */
async function fixture(tx: Tx, name: string) {
  const [biz] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
  const bid = Number(biz!.id);
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
  const [loc2] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name) values (${bid}, ${"T" + Math.floor(Math.random() * 1e6)}, 'T-godown') returning id`);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} limit 1`);
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id) values (${bid}, ${name}, ${name}, ${unit!.id}) returning id`);
  const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${p!.id}, ${name}) returning id`);
  const L1 = Number(loc!.id), L2 = Number(loc2!.id), V = Number(v!.id);
  const doc = async (type: string, status: string, locationId = L1) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${locationId}, ${type}, ${status}, now(), ${usr!.id}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${p!.id}, ${V}, 1) returning id`);
    return { documentId: Number(d!.id), documentLineId: Number(l!.id) };
  };
  const at = (locationId: number) => ({ businessId: bid, locationId, variationId: V, productId: Number(p!.id), createdBy: Number(usr!.id), movedAt: new Date() });
  /** The invariant for both locations, independent of the engine's own self-check. */
  const expectBalanced = async () => expect(await stockDrift(tx, bid, [{ variationId: V, locationId: L1 }, { variationId: V, locationId: L2 }])).toEqual([]);
  const level = async (locationId = L1) => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${V} and location_id = ${locationId}`))[0]?.q ?? 0);
  return { bid, L1, L2, V, usr: Number(usr!.id), doc, at, expectBalanced, level };
}


async function values(tx: Tx, V: number, L: number) {
  const [r] = await tx.execute<{ mv: string; lv: string; cogs: string }>(sql`select
    (select coalesce(sum(quantity * unit_cost), 0) from stock_movements where variation_id = ${V} and location_id = ${L}) mv,
    (select coalesce(sum(qty_remaining * unit_cost), 0) from stock_layers where variation_id = ${V} and location_id = ${L}) lv,
    (select coalesce(-sum(quantity * unit_cost), 0) from stock_movements where variation_id = ${V} and location_id = ${L} and type in ('sale', 'sale_return')) cogs`);
  return { mv: Number(r!.mv), lv: Number(r!.lv), cogs: Number(r!.cogs) };
}

run("stock value: books = batches, COGS = FIFO cost", () => {
  it("oversell, then receipts at two costs: the oversold units take the receipt cost", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-val-over");
      const { L1, V, doc, at, expectBalanced } = f;
      const s1 = await doc("sale", "final");
      await issueStock(tx, { ...at(L1), ...s1, type: "sale", qty: 3, allowNegative: true });
      await receiveStock(tx, { ...at(L1), ...(await doc("purchase", "received")), type: "purchase", qty: 2, unitCost: 50 });
      await receiveStock(tx, { ...at(L1), ...(await doc("purchase", "received")), type: "purchase", qty: 10, unitCost: 60 });
      await expectBalanced();
      let v = await values(tx, V, L1);
      expect(v.lv).toBe(540); // 9 left @ 60
      expect(v.mv).toBe(540);
      expect(v.cogs).toBe(160); // 2 @ 50 + 1 @ 60

      // cancelling the sale puts the rest back; the books still match the batches
      await reverseDocumentStock(tx, s1.documentId, { businessId: f.bid, createdBy: f.usr });
      await expectBalanced();
      v = await values(tx, V, L1);
      expect(v.mv).toBe(v.lv);
      expect(v.lv).toBe(12 * 60 - 2 * 10); // 2 @ 50 + 10 @ 60
      expect(v.cogs).toBe(0);
    });
  });

  it("two oversold sales, one receipt: each sale is re-costed, and returns or cancels hand back at that cost", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-val-two");
      const { L1, V, doc, at, expectBalanced } = f;
      await receiveStock(tx, { ...at(L1), ...(await doc("purchase", "received")), type: "purchase", qty: 1, unitCost: 40 });
      const s1 = await doc("sale", "final"), s2 = await doc("sale", "final");
      await issueStock(tx, { ...at(L1), ...s1, type: "sale", qty: 2, allowNegative: true }); // 1 @ 40, 1 oversold
      await issueStock(tx, { ...at(L1), ...s2, type: "sale", qty: 2, allowNegative: true }); // 2 oversold
      await receiveStock(tx, { ...at(L1), ...(await doc("purchase", "received")), type: "purchase", qty: 5, unitCost: 70 });
      await expectBalanced();
      let v = await values(tx, V, L1);
      expect(v).toEqual({ mv: 140, lv: 140, cogs: 40 + 3 * 70 });
      // a return of the half-oversold sale: whichever batch it goes back to, the books follow
      await returnStock(tx, { ...at(L1), ...(await doc("sale_return", "final")), soldLineId: s1.documentLineId, qty: 1, fallbackCost: 0 });
      await expectBalanced();
      v = await values(tx, V, L1);
      expect(v).toEqual({ mv: 210, lv: 210, cogs: 180 }); // newest allocation first: the unit absorbed @ 70
      await reverseDocumentStock(tx, s2.documentId, { businessId: f.bid, createdBy: f.usr });
      await expectBalanced();
      v = await values(tx, V, L1);
      expect(v).toEqual({ mv: 350, lv: 350, cogs: 40 }); // s2's 2 @ 70 came back; s1 keeps 1 @ 40
    });
  });

  it("a batch cost change (refurbish, correction) moves the books with the batch", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-val-cost");
      const { L1, V, doc, at, expectBalanced } = f;
      const pur = await doc("purchase", "received");
      await receiveStock(tx, { ...at(L1), ...pur, type: "purchase", qty: 10, unitCost: 100 });
      await issueStock(tx, { ...at(L1), ...(await doc("sale", "final")), type: "sale", qty: 4 });
      const [layer] = await tx.execute<{ id: number }>(sql`select id from stock_layers where source_document_id = ${pur.documentId}`);
      const layerId = Number(layer!.id);
      await addCostToLayer(tx, { businessId: f.bid, layerId, amount: 60, documentId: null, userId: f.usr }); // 6 left: +10 each
      await expectBalanced();
      let v = await values(tx, V, L1);
      expect(v).toEqual({ mv: 660, lv: 660, cogs: 400 });
      await adjustLayerCost(tx, { businessId: f.bid, layerId, amount: -30, documentId: null, userId: f.usr }); // −5 each
      v = await values(tx, V, L1);
      expect(v).toEqual({ mv: 630, lv: 630, cogs: 400 });
      const [{ n }] = await tx.execute<{ n: number }>(sql`select count(*)::int n from stock_movements where variation_id = ${V} and type = 'revaluation'`) as unknown as [{ n: number }];
      expect(n).toBe(4);
      await issueStock(tx, { ...at(L1), ...(await doc("sale", "final")), type: "sale", qty: 6 });
      await expectBalanced();
      v = await values(tx, V, L1);
      expect(v).toEqual({ mv: 0, lv: 0, cogs: 400 + 630 });
    });
  });
});

run("stock value: the drift check also compares value (review H10)", () => {
  it("flags a pair whose batches are worth something else than the ledger says", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-val-drift");
      await receiveStock(tx, { ...f.at(f.L1), type: "purchase", qty: 5, unitCost: 10, ...(await f.doc("purchase", "received")) });
      await f.expectBalanced();
      await tx.execute(sql`update stock_layers set unit_cost = 12 where variation_id = ${f.V}`);
      const bad = await stockDrift(tx, f.bid, [{ variationId: f.V, locationId: f.L1 }]);
      expect(bad.map((r) => [Number(r.ledger_value), Number(r.layer_value)])).toEqual([[50, 60]]);
    });
  });
});

run("stock value: cancelling a credit note takes its units out of the batch it restored (review M9)", () => {
  it("not the batch that expires first", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-cn-cancel");
      await receiveStock(tx, { ...f.at(f.L1), type: "purchase", qty: 10, unitCost: 100, ...(await f.doc("purchase", "received")) });
      const sale = await f.doc("sale", "final");
      await issueStock(tx, { ...f.at(f.L1), ...sale, type: "sale", qty: 10 });
      await receiveStock(tx, { ...f.at(f.L1), type: "purchase", qty: 5, unitCost: 120, batch: { expiryDate: "2099-12-31" }, ...(await f.doc("purchase", "received")) });
      const ret = await f.doc("sale_return", "final");
      await tx.execute(sql`update document_lines set source_line_id = ${sale.documentLineId} where id = ${ret.documentLineId}`);
      await returnStock(tx, { ...f.at(f.L1), ...ret, soldLineId: sale.documentLineId, qty: 2, fallbackCost: 0 });
      await reverseDocumentStock(tx, ret.documentId, { businessId: f.bid, createdBy: f.usr });
      await f.expectBalanced();
      const left = await tx.execute<{ c: string; q: string }>(sql`select unit_cost::float::text c, qty_remaining::float::text q from stock_layers where variation_id = ${f.V} order by id`);
      expect(left.map((r) => [r.c, r.q])).toEqual([["100", "0"], ["120", "5"]]);
    });
  });
});
