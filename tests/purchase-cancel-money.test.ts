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
import { changePurchaseStatusTx, createPurchaseTx, headerSchema, purchaseStatusSchema } from "../src/lib/services/purchase-post";
import { createPurchaseReturnTx, purchaseReturnSchema } from "../src/lib/services/return-post";
import { assertNotWithZatca } from "../src/lib/services/zatca";

/**
 * Cancelling a paid purchase asks what happens to the money (like cancelling a sale): the supplier pays it back
 * (a mirror refund payment), it stays as our advance with them, or it pays their other open bills. A purchase with a
 * return is refused. India: a bill with a live e-way bill can't be cancelled or edited. Each test is rolled back.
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
const cancel = (tx: Tx, f: Awaited<ReturnType<typeof fixture>>, id: number, money: "refund" | "advance" | "apply") =>
  changePurchaseStatusTx(tx, f.session, purchaseStatusSchema.parse({ id, to: "cancelled", reason: "test", money }));

run("cancel a paid purchase: what happens to the money", () => {
  it("refund: stock comes out, the supplier pays it back (a refund payment), nothing owed either way", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const bill = await f.buy(pen.variationId, 10, 10, { pay: 100 });
      expect(await stock(tx, pen.variationId)).toBe(10);
      await cancel(tx, f, bill.id, "refund");
      expect(await stock(tx, pen.variationId)).toBe(0);
      const [d] = await tx.execute<{ status: string }>(sql`select status from documents where id = ${bill.id}`);
      expect(d!.status).toBe("cancelled");
      const refunds = await tx.execute<{ amount: string; direction: string }>(sql`select amount, direction from payments where is_refund and contact_id = ${f.supplier}`);
      expect(refunds.map((r) => [Number(r.amount), r.direction])).toEqual([[100, "in"]]);
    });
  });

  it("advance: the 100 stays with the supplier, free for the next purchase", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const bill = await f.buy(pen.variationId, 10, 10, { pay: 100 });
      const [pay] = await tx.execute<{ id: number }>(sql`select payment_id::int id from payment_allocations where document_id = ${bill.id}`);
      await cancel(tx, f, bill.id, "advance");
      const [free] = await tx.execute<{ free: string }>(sql`select (p.amount - coalesce((select sum(amount) from payment_allocations a where a.payment_id = p.id), 0))::text free from payments p where p.id = ${pay!.id}`);
      expect(Number(free!.free)).toBe(100);
      const refunds = await tx.execute(sql`select 1 from payments where is_refund and contact_id = ${f.supplier}`);
      expect(refunds.length).toBe(0);
      expect(Number((await f.doc(bill.id)).p)).toBe(0);
    });
  });

  it("apply: 60 pays their other open bill, 40 stays as advance", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item(); const cap = await f.item();
      const other = await f.buy(cap.variationId, 6, 10);
      const bill = await f.buy(pen.variationId, 10, 10, { pay: 100 });
      const [pay] = await tx.execute<{ id: number }>(sql`select payment_id::int id from payment_allocations where document_id = ${bill.id}`);
      await cancel(tx, f, bill.id, "apply");
      const o = await f.doc(other.id);
      expect([Number(o.p), o.status]).toEqual([60, "paid"]);
      const [free] = await tx.execute<{ free: string }>(sql`select (p.amount - coalesce((select sum(amount) from payment_allocations a where a.payment_id = p.id), 0))::text free from payments p where p.id = ${pay!.id}`);
      expect(Number(free!.free)).toBe(40);
    });
  });

  it("a purchase with a return to the supplier can't be cancelled until the return is", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const bill = await f.buy(pen.variationId, 10, 10);
      await createPurchaseReturnTx(tx, f.session, purchaseReturnSchema.parse({ purchaseId: bill.id, docDate: f.today, lines: [{ lineId: await f.lineOf(bill.id), quantity: 1 }] }));
      await expect(cancel(tx, f, bill.id, "refund")).rejects.toThrow(/has a return/);
    });
  });

  it("India: a bill with a live e-way bill can't be cancelled or edited", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const pen = await f.item();
      const d = await f.buy(pen.variationId, 1, 10); // any document: the check reads only its e-invoice meta
      await tx.execute(sql`update documents set meta = meta || ${JSON.stringify({ einvoice: { status: "none", ewbNo: "331009876543" } })}::jsonb where id = ${d.id}`);
      await expect(assertNotWithZatca(tx, d!.id)).rejects.toThrow(/e-way bill \(331009876543\)/);
      await tx.execute(sql`update documents set meta = meta #- '{einvoice,ewbNo}' where id = ${d!.id}`);
      await expect(assertNotWithZatca(tx, d!.id)).resolves.toBeUndefined();
    });
  });
});
