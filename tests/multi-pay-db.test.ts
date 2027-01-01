import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { createPurchaseTx, headerSchema, quickPurchaseTx } from "../src/lib/services/purchase-post";
import { createExpenseTx } from "../src/lib/services/expense-post";
import { cancelMoneyVoucherTx, postMoneyVoucherTx } from "../src/lib/services/money-post";
import { contactLedger } from "../src/lib/services/ledger";

/**
 * Multi-pay on the screens that used to take one method (docs/modules/payments.md §3c): the same one purchase / expense /
 * voucher, with a payment for each method, adding up to the total — or nothing saved. One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("multi-pay saves", () => {
  it("purchase, counter purchase, expense and money voucher", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const B = business.id;
        const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
        const L = await one(sql`select id from locations where business_id = ${B} and deleted_at is null order by id limit 1`);
        const userId = await one(sql`select id from users where business_id = ${B} order by id limit 1`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, userId) }))!;
        const unit = await one(sql`select id from units where business_id = ${B} limit 1`);
        const acc = (name: string) => one(sql`insert into payment_accounts (business_id, name) values (${B}, ${name}) returning id`);
        const till = await acc("T-Till"), bank = await acc("T-Bank");
        const method = (name: string, kind: string, account: number, buys = true) => one(sql`insert into payment_methods (business_id, name, code, kind, default_account_id, allowed_in_purchase) values (${B}, ${name}, ${name.toLowerCase()}, ${kind}, ${account}, ${buys}) returning id`);
        const cash = await method("T-Cash", "cash", till), upi = await method("T-UPI", "upi", bank), noBuy = await method("T-Points", "other", bank, false);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());
        await tx.execute(sql`update cash_registers set status = 'closed' where user_id = ${userId} and status = 'open'`);
        const reg = await one(sql`insert into cash_registers (business_id, location_id, user_id, opening_amount) values (${B}, ${L}, ${userId}, 1000) returning id`);
        const product = await one(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${B}, 'T-Split', 'T-SPLIT', ${unit}, true) returning id`);
        const V = await one(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${B}, ${product}, 'T-SPLIT', 60) returning id`);
        const S = await one(sql`insert into contacts (business_id, kind, display_name, mobile) values (${B}, 'supplier', 'T-Split Traders', '9000066666') returning id`);
        const head = await one(sql`insert into expense_categories (business_id, name) values (${B}, 'T-Split rent') returning id`);

        const pay = (paymentMethodId: number, amount: number, referenceNo: string | null = null) => ({ paymentMethodId, accountId: null, amount, referenceNo });
        const paysOf = async (doc: number) => (await tx.execute<{ m: string; a: string; acc: string; ref: string | null; reg: string | null }>(sql`
          select p.payment_method_id m, p.amount a, p.account_id acc, p.reference_no ref, p.cash_register_id reg from payments p join payment_allocations x on x.payment_id = p.id
          where x.document_id = ${doc} and p.deleted_at is null order by p.id`)).map((r) => ({ m: Number(r.m), a: Number(r.a), acc: Number(r.acc), ref: r.ref, reg: r.reg == null ? null : Number(r.reg) }));
        const status = async (doc: number) => (await tx.execute<{ payment_status: string; status: string }>(sql`select payment_status, status from documents where id = ${doc}`))[0]!;
        const owed = async () => Number((await contactLedger(tx, S, "supplier")).closing);
        const docs = async () => Number((await tx.execute<{ n: string }>(sql`select count(*) n from documents where business_id = ${B}`))[0]!.n);

        // Buy stock, ₹400: cash 100 + UPI 300, each into its own account
        const header = headerSchema.parse({ contactId: S, locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: V, quantity: 10, unitPrice: 40, priceMode: "inclusive" }] });
        const full = await createPurchaseTx(tx, session, header, { amount: 400, paymentMethodId: null, accountId: null, referenceNo: null, split: [pay(cash, 100), pay(upi, 300, "UTR1")] });
        expect(await paysOf(full.id)).toMatchObject([{ m: cash, a: 100, acc: till }, { m: upi, a: 300, acc: bank, ref: "UTR1" }]);
        expect((await status(full.id)).payment_status).toBe("paid");
        // part now: 250 of 400, the rest is owed
        const part = await createPurchaseTx(tx, session, header, { amount: 250, paymentMethodId: null, accountId: null, referenceNo: null, split: [pay(cash, 100), pay(upi, 150)] });
        expect((await status(part.id)).payment_status).toBe("partial");
        expect(await owed()).toBe(150);
        // amounts that do not add up: nothing is saved
        const before = await docs();
        await expect(tx.transaction((sp) => createPurchaseTx(sp, session, header, { amount: 400, paymentMethodId: null, accountId: null, referenceNo: null, split: [pay(cash, 100), pay(upi, 200)] }))).rejects.toThrow(/add up/);
        expect(await docs()).toBe(before);

        // Simple POS › Buy stock: out of the cashier's register
        const quick = { contactId: S, locationId: L, docDate: today, referenceNo: "B-7", lines: [{ variationId: V, quantity: 2, price: 50 }], paymentMethodId: null, accountId: null };
        const q = await quickPurchaseTx(tx, session, { ...quick, split: [pay(cash, 40), pay(upi, 60)] });
        expect(q.paid).toBe(true);
        expect(await paysOf(q.id)).toMatchObject([{ m: cash, a: 40, reg }, { m: upi, a: 60 }]);
        expect(await owed()).toBe(150);
        await expect(tx.transaction((sp) => quickPurchaseTx(sp, session, { ...quick, referenceNo: null, split: [pay(cash, 40), pay(noBuy, 60)] }))).rejects.toThrow(/supplier payments/);

        // Expense with tax: one expense, two payments
        const e = await createExpenseTx(tx, session, { expenseCategoryId: head, locationId: L, docDate: today, amount: 1000, taxAmount: 50, contactId: null, expenseForUserId: null, referenceNo: null, notes: null,
          payNow: true, paymentMethodId: null, accountId: null, paymentRef: null, split: [pay(cash, 50), pay(upi, 1000)] });
        expect(e.paymentIds).toHaveLength(2);
        expect(await paysOf(e.id)).toMatchObject([{ m: cash, a: 50, acc: till }, { m: upi, a: 1000, acc: bank }]);
        expect((await status(e.id)).payment_status).toBe("paid");

        // Pay › an expense head with two methods: one voucher, one expense; cancelling it takes both payments back
        const v = await postMoneyVoucherTx(tx, session, { direction: "out", date: today, locationId: L, note: null,
          rows: [{ partyKind: "expense", partyId: head, mode: "expense", amount: 500, paymentMethodId: cash, accountId: null, referenceNo: null, narration: null, split: [pay(cash, 200), pay(upi, 300)] }] } as unknown as Parameters<typeof postMoneyVoucherTx>[2]);
        const made = await tx.execute<{ id: string }>(sql`select distinct x.document_id id from payments p join payment_allocations x on x.payment_id = p.id where p.voucher_id = ${v.id}`);
        expect(made).toHaveLength(1);
        const doc = Number(made[0]!.id);
        expect(await paysOf(doc)).toMatchObject([{ m: cash, a: 200 }, { m: upi, a: 300 }]);
        await cancelMoneyVoucherTx(tx, session, v.id, "test");
        expect(await paysOf(doc)).toEqual([]);
        expect((await status(doc)).status).toBe("cancelled");

        // a supplier's dues in two ways: a row each on one voucher, oldest bill first
        const row = { partyKind: "contact", partyId: S, mode: "dues", accountId: null, referenceNo: null, narration: null };
        await postMoneyVoucherTx(tx, session, { direction: "out", date: today, locationId: L, note: null, rows: [{ ...row, amount: 50, paymentMethodId: cash }, { ...row, amount: 100, paymentMethodId: upi }] } as unknown as Parameters<typeof postMoneyVoucherTx>[2]);
        expect(await owed()).toBe(0);
        expect((await status(part.id)).payment_status).toBe("paid");
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
