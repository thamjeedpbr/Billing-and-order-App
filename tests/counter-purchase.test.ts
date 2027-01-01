import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { quickPurchaseTx, supplierItemHistory } from "../src/lib/services/purchase-post";
import { contactLedger } from "../src/lib/services/ledger";

/**
 * Simple POS › Buy stock (purchase-post.ts quickPurchaseTx): the bill is received into stock at once; paid in cash it
 * leaves the cashier's open register, on credit it goes on the supplier's account. One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("quick purchase from the counter", () => {
  it("receives stock, pays from the register or goes on credit", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${business.id} limit 1`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)

        await tx.execute(sql`update cash_registers set status = 'closed' where user_id = ${user.id} and status = 'open'`);
        const [reg] = await tx.execute<{ id: number }>(sql`insert into cash_registers (business_id, location_id, user_id, opening_amount) values (${business.id}, ${L}, ${user.id}, 1000) returning id`);
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-Rice', 'T-RICE', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-RICE', 60) returning id`);
        const [bp] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, track_batches) values (${business.id}, 'T-Medicine', 'T-MED', ${unit!.id}, true, true) returning id`);
        const [bv] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${bp!.id}, 'T-MED', 10) returning id`);
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Wholesale', '9000088888') returning id`);
        const S = Number(sup!.id), V = Number(v!.id);
        const stock = async () => Number((await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_on_hand), 0) as q from stock_levels where variation_id = ${V} and location_id = ${L}`))[0]!.q);

        // 10 kg at ₹45, paid in cash: received, paid in full, out of this register
        const paid = await quickPurchaseTx(tx, session, { contactId: S, locationId: L, docDate: today, referenceNo: "B-1", lines: [{ variationId: V, quantity: 10, price: 45 }], paymentMethodId: Number(cash!.id), accountId: null });
        expect(paid.total).toBe("450.00");
        expect(await stock()).toBe(10);
        const [d1] = await tx.execute<{ status: string; payment_status: string }>(sql`select status, payment_status from documents where id = ${paid.id}`);
        expect(d1).toMatchObject({ status: "received", payment_status: "paid" });
        const [pay] = await tx.execute<{ cash_register_id: number; amount: string }>(sql`select p.cash_register_id, p.amount from payments p join payment_allocations a on a.payment_id = p.id where a.document_id = ${paid.id}`);
        expect(Number(pay!.cash_register_id)).toBe(Number(reg!.id));
        expect(Number(pay!.amount)).toBe(450);
        expect(Number((await contactLedger(tx, S, "supplier")).closing)).toBe(0);

        // 5 more on credit: stock up, the supplier is owed
        const owed = await quickPurchaseTx(tx, session, { contactId: S, locationId: L, docDate: today, referenceNo: null, lines: [{ variationId: V, quantity: 5, price: 46 }], paymentMethodId: null, accountId: null });
        expect(await stock()).toBe(15);
        const [d2] = await tx.execute<{ payment_status: string }>(sql`select payment_status from documents where id = ${owed.id}`);
        expect(d2!.payment_status).toBe("due");
        expect(Number((await contactLedger(tx, S, "supplier")).closing)).toBe(230);

        // Buy stock lists what this supplier sold us before first, at the last price paid to them
        const hist = await supplierItemHistory(tx, business.id, S);
        expect(hist).toEqual([{ variationId: V, price: "46.00" }]);

        // a batch-tracked item has to go through Purchases
        await expect(quickPurchaseTx(tx, session, { contactId: S, locationId: L, docDate: today, referenceNo: null, lines: [{ variationId: Number(bv!.id), quantity: 1, price: 5 }], paymentMethodId: null, accountId: null })).rejects.toThrow(/batch/);

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
