import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { contactLedger } from "../src/lib/services/ledger";

/**
 * Buy stock from the Purchases window (purchase-post.ts createPurchaseTx): one save can bring the stock in and pay
 * the supplier, in full or in part; "not yet" leaves it as an order; an item that needs a batch number is not
 * received without one. One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("buy stock: receive and pay on save", () => {
  it("brings stock in, pays now or in part, or stays an order", async () => {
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

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-Sugar', 'T-SUGAR', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-SUGAR', 60) returning id`);
        const [bp] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, track_batches) values (${business.id}, 'T-Syrup', 'T-SYRUP', ${unit!.id}, true, true) returning id`);
        const [bv] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${bp!.id}, 'T-SYRUP', 10) returning id`);
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Traders', '9000077777') returning id`);
        const S = Number(sup!.id), V = Number(v!.id);
        const stock = async () => Number((await tx.execute<{ q: string }>(sql`select coalesce(sum(qty_on_hand), 0) as q from stock_levels where variation_id = ${V} and location_id = ${L}`))[0]!.q);
        const doc = async (id: number) => (await tx.execute<{ status: string; payment_status: string; grand_total: string; paid_total: string }>(sql`select status, payment_status, grand_total, paid_total from documents where id = ${id}`))[0]!;
        const owed = async () => Number((await contactLedger(tx, S, "supplier")).closing);
        const header = (variationId: number, quantity: number, unitPrice: number, receiveNow: boolean, referenceNo: string | null = null) =>
          headerSchema.parse({ contactId: S, locationId: L, docDate: today, referenceNo, receiveNow, lines: [{ variationId, quantity, unitPrice, priceMode: "inclusive" }] });
        const none = { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null };
        const byCash = (amount: number) => ({ amount, paymentMethodId: Number(cash!.id), accountId: null, referenceNo: null });

        // "Yes, it is here" + Part now: 10 at ₹40, ₹150 paid — stock is in, the rest is owed
        const part = await createPurchaseTx(tx, session, header(V, 10, 40, true, "B-10"), byCash(150));
        expect(part).toMatchObject({ received: true, needsDetails: false });
        expect(await stock()).toBe(10);
        expect(await doc(part.id)).toMatchObject({ status: "received", payment_status: "partial" });
        expect(Number((await doc(part.id)).paid_total)).toBe(150);
        expect(await owed()).toBe(250);

        // Paid now, and an amount typed above the bill is only ever the bill
        const full = await createPurchaseTx(tx, session, header(V, 5, 40, true), byCash(999));
        expect(await stock()).toBe(15);
        expect(await doc(full.id)).toMatchObject({ status: "received", payment_status: "paid" });
        expect(Number((await doc(full.id)).paid_total)).toBe(200);
        expect(await owed()).toBe(250);

        // "Not yet, it is coming" + Pay later: an order, no stock, nothing paid
        const order = await createPurchaseTx(tx, session, header(V, 3, 40, false), none);
        expect(order).toMatchObject({ received: false, needsDetails: false });
        expect(await stock()).toBe(15);
        expect(await doc(order.id)).toMatchObject({ status: "ordered", payment_status: "due" });

        // An item that needs a batch number is saved but not received: the receive screen asks for the batch
        const batch = await createPurchaseTx(tx, session, header(Number(bv!.id), 2, 5, true), none);
        expect(batch).toMatchObject({ received: false, needsDetails: true });
        expect((await doc(batch.id)).status).toBe("ordered");

        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
