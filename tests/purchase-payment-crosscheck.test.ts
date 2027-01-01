import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { issueStock, type Tx } from "../src/lib/services/stock";
import { createPurchaseTx, headerSchema, receivePurchaseTx, receiveSchema } from "../src/lib/services/purchase-post";
import { createPurchaseReturnTx, purchaseReturnSchema } from "../src/lib/services/return-post";
import { postMoneyVoucherTx, cancelMoneyVoucherTx, voucherSchema } from "../src/lib/services/money-post";

/**
 * Cross-check of purchases, payments and returns (2026-12-05 review): FIFO cost over two purchase prices, money paid
 * ahead of a short receipt, landed charges on an over-receipt, a debit note on a non-stock line, and a voucher whose
 * money was already refunded. Every test runs in a transaction that is rolled back.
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

run("purchase / payment cross-check", () => {
  it("FIFO: 10 pens at 10 then 10 at 12, all 20 sold, cost 220", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      await f.buy(pen.variationId, 10, 10);
      const second = await f.buy(pen.variationId, 10, 12);
      const r = await issueStock(tx, { businessId: f.bid, locationId: f.L, ...pen, type: "adjustment_out", qty: 20, documentId: second.id, documentLineId: await f.lineOf(second.id), movedAt: new Date(), createdBy: f.user });
      expect(Number(r.totalCost)).toBe(220);                                   // 10 × 10 + 10 × 12 → profit at 20 each = 400 − 220
      expect(Number(r.unitCost)).toBe(11);
    });
  });

  it("paid in full ahead, 8 of 10 arrive: the extra 20 is the supplier's advance; the last 2 take it back", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const order = await f.buy(pen.variationId, 10, 10, { receiveNow: false, pay: 100 });
      const line = await f.lineOf(order.id);
      await receivePurchaseTx(tx, f.session, receiveSchema.parse({ id: order.id, receivedAt: f.today, lines: [{ lineId: line, quantity: 8 }] }));
      let d = await f.doc(order.id);
      expect([Number(d.g), Number(d.p), d.status]).toEqual([80, 80, "paid"]);
      const [free] = await tx.execute<{ f: string }>(sql`select p.amount - coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0) f
        from payments p join payment_allocations a on a.payment_id = p.id where a.document_id = ${order.id}`);
      expect(Number(free!.f)).toBe(20);                                         // free on the payment = the supplier's wallet
      await receivePurchaseTx(tx, f.session, receiveSchema.parse({ id: order.id, receivedAt: f.today, lines: [{ lineId: line, quantity: 2 }] }));
      d = await f.doc(order.id);
      expect([Number(d.g), Number(d.p), d.status, d.held ?? null]).toEqual([100, 100, "paid", null]);
    });
  });

  it("15 received on an order of 10: the batches carry the shipping once, not 1.5 times", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const order = await f.buy(pen.variationId, 10, 10, { receiveNow: false, shipping: 50 });
      await receivePurchaseTx(tx, f.session, receiveSchema.parse({ id: order.id, receivedAt: f.today, lines: [{ lineId: await f.lineOf(order.id), quantity: 15 }] }));
      const [v] = await tx.execute<{ v: string }>(sql`select sum(qty_in * unit_cost) v from stock_layers where source_document_id = ${order.id}`);
      expect(Number(v!.v)).toBeCloseTo(200, 2);                                 // 15 × 10 + 50
    });
  });

  it("a debit note on a non-stock line goes through and moves no stock", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const svc = await f.item(false);
      const bill = await f.buy(svc.variationId, 2, 30);
      const ret = await createPurchaseReturnTx(tx, f.session, purchaseReturnSchema.parse({ purchaseId: bill.id, docDate: f.today, lines: [{ lineId: await f.lineOf(bill.id), quantity: 1 }] }));
      const [m] = await tx.execute<{ n: number }>(sql`select count(*)::int n from stock_movements where document_id = ${ret.id}`);
      expect(m!.n).toBe(0);
      const [l] = await tx.execute<{ q: string }>(sql`select quantity_returned q from document_lines where document_id = ${bill.id}`);
      expect(Number(l!.q)).toBe(1);
    });
  });

  it("a voucher whose money was already refunded (bill cancelled) cannot be cancelled again", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [cat] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${f.bid}, ${"T-head " + Math.random()}) returning id::int`);
      const v = await postMoneyVoucherTx(tx, f.session, voucherSchema.parse({ direction: "out", date: f.today, locationId: f.L,
        rows: [{ partyKind: "expense", partyId: Number(cat!.id), mode: "expense", amount: 75, paymentMethodId: f.cash, accountId: f.account }] }));
      const [p] = await tx.execute<{ id: number }>(sql`select id::int from payments where voucher_id = ${v.id}`);
      // the mirror refund payment-reverse.ts writes when the bill it paid is cancelled
      await tx.execute(sql`insert into payments (business_id, location_id, direction, payment_method_id, amount, paid_at, is_refund, refund_of_payment_id, created_by)
        values (${f.bid}, ${f.L}, 'in', ${f.cash}, 75, now(), true, ${p!.id}, ${f.user})`);
      await expect(cancelMoneyVoucherTx(tx, f.session, v.id, "again")).rejects.toThrow(/already refunded/);
    });
  });
});
