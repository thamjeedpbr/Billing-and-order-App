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
import { createPurchaseTx, headerSchema, receivePurchaseTx, receiveSchema } from "../src/lib/services/purchase-post";
import { postMoneyVoucherTx, cancelMoneyVoucherTx, voucherSchema } from "../src/lib/services/money-post";
import { documentTotalsDrift } from "../src/lib/services/doc-check";

/**
 * Review M2 (one voucher per form, reason on cancel), M3 (a payment is never allocated beyond what it holds), M5 (a
 * different cost at receipt reprices the bill), M7 (the stock pair row exists and is locked before any move). Rolled back.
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
  return { bid, L, session, today, cash: Number(cash!.id), account: Number(acct!.id), unit: Number(unit!.id), user: Number(u.id) };
}

run("medium findings", () => {
  it("M2: the same voucher form sent twice posts once; a cancel keeps its reason", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [cat] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${f.bid}, ${"T-head " + Math.random()}) returning id::int`);
      const input = voucherSchema.parse({ direction: "out", date: f.today, locationId: f.L, clientKey: "form-1",
        rows: [{ partyKind: "expense", partyId: Number(cat!.id), mode: "expense", amount: 75, paymentMethodId: f.cash, accountId: f.account }] });
      const a = await postMoneyVoucherTx(tx, f.session, input);
      const b = await postMoneyVoucherTx(tx, f.session, input);
      expect(b.id).toBe(a.id);
      const [n] = await tx.execute<{ n: number }>(sql`select count(*)::int n from money_vouchers where business_id = ${f.bid} and client_key = 'form-1'`);
      expect(n!.n).toBe(1);
      await cancelMoneyVoucherTx(tx, f.session, a.id, "Typed twice");
      const [v] = await tx.execute<{ reason: string; by: number }>(sql`select cancel_reason reason, cancelled_by::int by from money_vouchers where id = ${a.id}`);
      expect(v).toEqual({ reason: "Typed twice", by: f.user });
    });
  });

  it("M3: allocating a payment beyond its amount is refused at commit", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${f.bid}, 'customer', 'T-alloc', '9000088888') returning id`);
      const bill = async () => Number((await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, grand_total, created_by)
        values (${"a" + Math.random()}, ${f.bid}, ${f.L}, ${c!.id}, 'sale', 'final', now(), 100, ${f.user}) returning id`))[0]!.id);
      const [p] = await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by)
        values (${f.bid}, ${f.L}, ${c!.id}, 'in', ${f.cash}, 100, now(), ${f.user}) returning id`);
      const b1 = await bill(), b2 = await bill();
      await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${p!.id}, ${b1}, 60)`);
      await tx.execute(sql`set constraints payment_allocations_within_payment immediate`);    // the check normally runs at commit
      const err = await tx.transaction(async (t) => { await t.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${p!.id}, ${b2}, 60)`); })
        .then(() => null, (e: { cause?: { message?: string }; message: string }) => e.cause?.message ?? e.message);
      expect(err).toMatch(/allocated 20(\.00)? more than it holds/);
      await tx.transaction(async (t) => { await t.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${p!.id}, ${b2}, 40)`); });  // exactly what is left: fine
    });
  });

  it("M5 + M7: a different cost at receipt reprices the line and the bill; the stock row is there", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${f.bid}, 'T-rep', 'T-REP', ${f.unit}, true) returning id`);
      const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${f.bid}, ${p!.id}, 'T-REP') returning id`);
      const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${f.bid}, 'supplier', 'T-rep sup', '9000099999') returning id`);
      const V = Number(v!.id);
      const order = await createPurchaseTx(tx, f.session, headerSchema.parse({ contactId: Number(sup!.id), locationId: f.L, docDate: f.today, receiveNow: false,
        lines: [{ variationId: V, quantity: 10, unitPrice: 40, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
      const [line] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${order.id}`);
      await receivePurchaseTx(tx, f.session, receiveSchema.parse({ id: order.id, receivedAt: f.today, lines: [{ lineId: Number(line!.id), quantity: 10, unitCost: 45 }] }));
      const [l] = await tx.execute<{ exc: string; total: string }>(sql`select unit_price_exc exc, line_total total from document_lines where id = ${line!.id}`);
      const [d] = await tx.execute<{ g: string }>(sql`select grand_total g from documents where id = ${order.id}`);
      expect(Number(l!.exc)).toBe(45);
      expect(Number(l!.total)).toBe(450);
      expect(Number(d!.g)).toBe(450);                                           // the supplier is owed what came in at
      expect(await documentTotalsDrift(tx, f.bid, { ids: [order.id] })).toEqual([]);
      const [lv] = await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${V} and location_id = ${f.L}`);
      expect(Number(lv!.q)).toBe(10);
    });
  });
});
