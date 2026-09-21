import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { receiveStock, issueStock, returnStock, reverseDocumentStock, stockDrift, type Tx } from "../src/lib/services/stock";

/**
 * The ledger invariant (docs/03 §6): per variation + location, level = Σ stock_movements, and Σ batch qty_remaining =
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

run("stock ledger invariant: level = Σ movements = Σ batches", () => {
  it("holds after every kind of engine operation", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-inv");
      const { L1, L2, doc, at, expectBalanced, level } = f;

      const a = await doc("purchase", "received"), b = await doc("purchase", "received");
      await receiveStock(tx, { ...at(L1), ...a, type: "purchase", qty: 10, unitCost: 100, batch: { lotNumber: "A", expiryDate: "2099-12-31" } });
      await receiveStock(tx, { ...at(L1), ...b, type: "purchase", qty: 5, unitCost: 120, batch: { lotNumber: "B", expiryDate: "2099-10-15" } });
      await expectBalanced();

      const sale = await doc("sale", "final");
      await issueStock(tx, { ...at(L1), ...sale, type: "sale", qty: 7, skipExpired: true });
      await expectBalanced();
      const ret = await doc("sale_return", "final");
      await returnStock(tx, { ...at(L1), ...ret, soldLineId: sale.documentLineId, qty: 3, fallbackCost: 0 });
      await expectBalanced();

      const pret = await doc("purchase_return", "final");
      const [layerA] = await tx.execute<{ id: number }>(sql`select id from stock_layers where source_document_id = ${a.documentId}`);
      await issueStock(tx, { ...at(L1), ...pret, type: "purchase_return", qty: 2, layerIds: [Number(layerA!.id)] });
      await expectBalanced();

      const adj = await doc("stock_adjustment", "final");
      await issueStock(tx, { ...at(L1), ...adj, type: "adjustment_out", qty: 1 });
      await receiveStock(tx, { ...at(L1), ...adj, type: "adjustment_in", qty: 2, unitCost: 100 });
      await expectBalanced();

      // transfer: out of L1, into L2, then cancelled while in transit
      const tr = await doc("stock_transfer", "in_transit");
      const out = await issueStock(tx, { ...at(L1), ...tr, type: "transfer_out", qty: 4 });
      await receiveStock(tx, { ...at(L2), ...tr, type: "transfer_in", qty: 4, unitCost: out.unitCost });
      await expectBalanced();
      await reverseDocumentStock(tx, tr.documentId, { businessId: f.bid, createdBy: f.usr });
      await expectBalanced();
      expect(await level(L2)).toBe(0);

      // production: consume and produce
      const prod = await doc("production", "final");
      await issueStock(tx, { ...at(L1), ...prod, type: "production_out", qty: 2 });
      await receiveStock(tx, { ...at(L2), ...prod, type: "production_in", qty: 1, unitCost: 250 });
      await expectBalanced();
      await reverseDocumentStock(tx, prod.documentId, { businessId: f.bid, createdBy: f.usr });
      await expectBalanced();

      await reverseDocumentStock(tx, sale.documentId, { businessId: f.bid, createdBy: f.usr });
      await expectBalanced();
    });
  });

  it("holds through negative-stock billing: oversell, receipt absorbs, cancel, return with no batch", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-inv-neg");
      const { L1, doc, at, expectBalanced, level } = f;

      const s1 = await doc("sale", "final");
      await issueStock(tx, { ...at(L1), ...s1, type: "sale", qty: 3, allowNegative: true });
      await expectBalanced(); // level −3, no batches
      expect(await level()).toBe(-3);

      const pur = await doc("purchase", "received");
      await receiveStock(tx, { ...at(L1), ...pur, type: "purchase", qty: 2, unitCost: 50 }); // absorbs 2 of the 3
      await expectBalanced();
      await receiveStock(tx, { ...at(L1), ...(await doc("purchase", "received")), type: "purchase", qty: 10, unitCost: 60 });
      await expectBalanced();

      // cancel the oversold sale: 3 units come back that no batch holds → the fix-up batch keeps Σ batches = level
      await reverseDocumentStock(tx, s1.documentId, { businessId: f.bid, createdBy: f.usr });
      await expectBalanced();

      // a return of an oversold sale (no allocation to go back to) makes a batch of its own
      const s2 = await doc("sale", "final");
      await issueStock(tx, { ...at(L1), ...s2, type: "sale", qty: 20, allowNegative: true });
      await expectBalanced();
      await returnStock(tx, { ...at(L1), ...(await doc("sale_return", "final")), soldLineId: s2.documentLineId, qty: 15, fallbackCost: 55 });
      await expectBalanced();
    });
  });

  it("cancelling a batched sale while another sale holds the level below zero covers that backlog first", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-inv-neg2");
      const { L1, doc, at, expectBalanced, level } = f;
      await receiveStock(tx, { ...at(L1), ...(await doc("purchase", "received")), type: "purchase", qty: 5, unitCost: 50 });
      const a = await doc("sale", "final");
      await issueStock(tx, { ...at(L1), ...a, type: "sale", qty: 5 }); // all from the batch, level 0
      await issueStock(tx, { ...at(L1), ...(await doc("sale", "final")), type: "sale", qty: 3, allowNegative: true }); // level −3
      await expectBalanced();
      await reverseDocumentStock(tx, a.documentId, { businessId: f.bid, createdBy: f.usr }); // 5 back: 3 cover the backlog, 2 stay in the batch
      await expectBalanced();
      expect(await level()).toBe(2);
    });
  });

  it("a sale that would dip into expired batches is refused, even with overselling on", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-inv-exp");
      const { L1, doc, at, expectBalanced, level } = f;
      await receiveStock(tx, { ...at(L1), ...(await doc("purchase", "received")), type: "purchase", qty: 5, unitCost: 10, batch: { expiryDate: "2020-01-01" } });
      await receiveStock(tx, { ...at(L1), ...(await doc("purchase", "received")), type: "purchase", qty: 2, unitCost: 10 });
      const sell = async (qty: number) => issueStock(tx, { ...at(L1), ...(await doc("sale", "final")), type: "sale", qty, allowNegative: true, skipExpired: true });
      await sell(2); // the fresh batch
      await expect(tx.transaction(() => sell(1))).rejects.toThrow(/Only expired stock left/);
      expect(await level()).toBe(5);
      await expectBalanced();
      // stock-out without skipExpired (a write-off, production, transfer) still takes the expired batch
      await issueStock(tx, { ...at(L1), ...(await doc("stock_adjustment", "final")), type: "adjustment_out", qty: 5 });
      await expectBalanced();
      await sell(1); // nothing left at all → overselling works as before
      expect(await level()).toBe(-1);
      await expectBalanced();
    });
  });

  it("reports drift and refuses to move stock on a drifted row (the 2026-09-17 wipe)", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, "T-inv-drift");
      const { bid, L1, V, doc, at } = f;
      const pur = await doc("purchase", "received");
      await receiveStock(tx, { ...at(L1), ...pur, type: "purchase", qty: 5, unitCost: 100 });

      // What the wipe left behind: a level that no movement or batch explains (a cache edit is enough to reproduce it).
      await tx.execute(sql`update stock_levels set qty_on_hand = qty_on_hand + 4 where variation_id = ${V} and location_id = ${L1}`);
      const drift = await stockDrift(tx, bid, [{ variationId: V, locationId: L1 }]);
      expect(drift.map((r) => [Number(r.level), Number(r.ledger), Number(r.layers)])).toEqual([[9, 5, 5]]);

      // With the self-check on, the next move stops instead of carrying the drift on (or, on a cancel, turning it into
      // phantom batches). Savepoints keep the outer transaction usable.
      const sale = await doc("sale", "final");
      await expect(tx.transaction((sp) => issueStock(sp, { ...at(L1), ...sale, type: "sale", qty: 1 }))).rejects.toThrow(/out of balance/);
      await expect(tx.transaction((sp) => reverseDocumentStock(sp, pur.documentId, { businessId: bid, createdBy: f.usr }))).rejects.toThrow(/out of balance/);
    });
  });

  it("the database refuses ledger rewrites (migration 0013)", { timeout: 30000 }, async (ctx) => {
    await inRollback(async (tx) => {
      const trig = await tx.execute<{ tgrelid: string; tgname: string; tgtype: number }>(sql`
        select tgrelid::regclass::text as tgrelid, tgname, tgtype from pg_trigger where tgname = 'stock_movements_append_only' or tgname like '%\\_no\\_truncate'`);
      if (!trig.length) { console.warn("ledger guard test skipped: apply drizzle/0013_stock_ledger_guards.sql (pnpm db:migrate) first"); ctx.skip(); }

      // TRUNCATE is checked in the catalogue only: a real TRUNCATE would take an exclusive lock on a shared table.
      const TRUNCATE = 32; // pg_trigger.tgtype bit
      const truncGuarded = trig.filter((t) => t.tgtype & TRUNCATE).map((t) => t.tgrelid).sort();
      expect(truncGuarded).toEqual(["document_lines", "documents", "payment_allocations", "payments", "stock_layer_allocations", "stock_layers", "stock_levels", "stock_movements"]);

      const f = await fixture(tx, "T-inv-guard");
      const pur = await f.doc("purchase", "received");
      await receiveStock(tx, { ...f.at(f.L1), ...pur, type: "purchase", qty: 5, unitCost: 100 });
      const mine = sql`document_id = ${pur.documentId}`;
      // drizzle wraps the Postgres error: the trigger's message is on `cause`
      const blocked = { cause: { message: expect.stringMatching(/append-only/) } };
      await expect(tx.transaction((sp) => sp.execute(sql`delete from stock_movements where ${mine}`))).rejects.toMatchObject(blocked);
      await expect(tx.transaction((sp) => sp.execute(sql`update stock_movements set quantity = 0 where ${mine}`))).rejects.toMatchObject(blocked);
      // the reviewed-repair escape hatch
      await tx.transaction(async (sp) => {
        await sp.execute(sql`set local app.allow_ledger_rewrite = 'on'`);
        await sp.execute(sql`update stock_movements set quantity = quantity where ${mine}`);
      });
    });
  });
});
