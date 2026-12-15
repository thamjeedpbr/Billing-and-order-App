import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { changePurchaseStatusTx, createPurchaseTx, editReceivedPurchaseTx, headerSchema, purchaseStatusSchema, rewriteOrderedPurchaseTx } from "../src/lib/services/purchase-post";

/**
 * Editing a fully received purchase (docs/modules/purchases.md): the stock comes out and goes in again with the new
 * quantities and prices in one step; refused once any of its stock is used, outside the edit window, or below what was
 * paid. Each test is rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx as unknown as Tx); await expectContactBooks(tx);
    throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const u = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (x, { eq }) => eq(x.id, Number(u.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const [acct] = await tx.execute<{ id: number }>(sql`insert into payment_accounts (business_id, name) values (${bid}, ${"T-till " + Math.random()}) returning id::int`);
  const L = Number(loc!.id);
  const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());
  const tag = Math.random().toString(36).slice(2, 8);
  const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'supplier', ${"T-sup " + tag}, ${"90" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}) returning id::int`);
  const item = async (manage = true) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, ${"T-pen " + tag}, ${"T-" + tag + Math.random()}, ${Number(unit!.id)}, ${manage}) returning id::int`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${p!.id}, ${"T-" + tag + Math.random()}) returning id::int`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  const buy = (variationId: number, quantity: number, unitPrice: number, o: { receiveNow?: boolean; pay?: number; shipping?: number } = {}) =>
    createPurchaseTx(tx, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: o.receiveNow ?? true, shippingCharges: o.shipping ?? 0,
      lines: [{ variationId, quantity, unitPrice, priceMode: "exclusive" }] }), { amount: o.pay ?? 0, paymentMethodId: o.pay ? Number(cash!.id) : null, accountId: o.pay ? Number(acct!.id) : null, referenceNo: null });
  const lineOf = async (docId: number) => Number((await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${docId} order by id limit 1`))[0]!.id);
  const doc = async (id: number) => (await tx.execute<{ g: string; p: string; status: string; held: unknown }>(sql`select grand_total g, paid_total p, payment_status status, meta->'heldBack' held from documents where id = ${id}`))[0]!;
  return { bid, L, session, today, cash: Number(cash!.id), account: Number(acct!.id), user: Number(u.id), supplier: Number(sup!.id), item, buy, lineOf, doc };
}

const stock = async (tx: Tx, variationId: number) => Number((await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_on_hand), 0) q from stock_levels where variation_id = ${variationId}`))[0]!.q);

const docRow = async (tx: Tx, id: number) => (await tx.select().from(schema.documents).where(sql`${schema.documents.id} = ${id}`))[0]!;
const edit = (tx: Tx, f: Awaited<ReturnType<typeof fixture>>, id: number, variationId: number, quantity: number, unitPrice: number, session = f.session) =>
  docRow(tx, id).then((d) => editReceivedPurchaseTx(tx, session, d, headerSchema.parse({ contactId: f.supplier, locationId: f.L, docDate: f.today, lines: [{ variationId, quantity, unitPrice, priceMode: "exclusive" }] })));

run("edit a received purchase", () => {
  it("quantity and price change: stock, batch cost and total follow; number and status stay", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const bill = await f.buy(pen.variationId, 10, 10);
      expect(await stock(tx, pen.variationId)).toBe(10);
      await edit(tx, f, bill.id, pen.variationId, 8, 12);
      expect(await stock(tx, pen.variationId)).toBe(8);
      const d = await docRow(tx, bill.id);
      expect([d.status, d.docNo, Number(d.grandTotal)]).toEqual(["received", bill.docNo, 96]);
      const layers = await tx.execute<{ q: string; c: string }>(sql`select qty_remaining q, unit_cost c from stock_layers where source_document_id = ${bill.id}`);
      expect(layers.map((l) => [Number(l.q), Number(l.c)])).toEqual([[8, 12]]);
    });
  });

  it("refused once some of its stock is used", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const bill = await f.buy(pen.variationId, 10, 10);
      await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - 1 where source_document_id = ${bill.id}`);
      await expect(edit(tx, f, bill.id, pen.variationId, 8, 10)).rejects.toThrow(/already sold or used/);
    });
  });

  it("refused outside the edit window, and below what was paid", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const bill = await f.buy(pen.variationId, 10, 10, { pay: 100 });
      const off = { ...f.session, business: { ...f.session.business!, transactionEditDays: 0 } } as Session;
      await expect(edit(tx, f, bill.id, pen.variationId, 8, 10, off)).rejects.toThrow(/turned off/);
      await expect(tx.transaction((t) => edit(t as unknown as Tx, f, bill.id, pen.variationId, 5, 10))).rejects.toThrow(/already paid/);
    });
  });

  it("edits twice, and an order whose receipt was reverted can be edited too (its old lines move to a revision)", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const bill = await f.buy(pen.variationId, 10, 10);
      await edit(tx, f, bill.id, pen.variationId, 8, 12);
      await edit(tx, f, bill.id, pen.variationId, 9, 11);
      expect(await stock(tx, pen.variationId)).toBe(9);
      expect(Number((await docRow(tx, bill.id)).grandTotal)).toBe(99);
      await changePurchaseStatusTx(tx, f.session, purchaseStatusSchema.parse({ id: bill.id, to: "ordered" }));
      await rewriteOrderedPurchaseTx(tx, f.session, bill.id, headerSchema.parse({ contactId: f.supplier, locationId: f.L, docDate: f.today, lines: [{ variationId: pen.variationId, quantity: 4, unitPrice: 10, priceMode: "exclusive" }] }));
      expect(await stock(tx, pen.variationId)).toBe(0);
      const revs = await tx.execute<{ n: number }>(sql`select count(*)::int n from documents where parent_id = ${bill.id} and type = 'purchase_revision'`);
      expect(revs[0]!.n).toBe(3);
    });
  });
});
