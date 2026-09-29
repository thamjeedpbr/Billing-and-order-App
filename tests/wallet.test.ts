import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { customerBalanceSql, spendWallet, walletBalance } from "../src/lib/services/customer-balance";
import { refreshPaid } from "../src/lib/services/documents";

/**
 * Customer wallet (advances): paying a bill from it sets earlier payments against the bill — no new money, the
 * account balance does not move. Against DATABASE_URL, in one transaction that is rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("wallet: pay bills from a customer's advance", () => {
  it("pays in full, splits with cash, caps, counts refunds, and settles an old credit bill", async () => {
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

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-wallet', 'T-WALLET', ${unit!.id}, false) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-WALLET', 100) returning id`);
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Wallet', '9000044444') returning id`);
        const C = Number(cust!.id);
        const pay = async (dir: "in" | "out", amount: number, refund = false) => tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, is_refund, created_by)
          values (${business.id}, ${L}, ${C}, ${dir}, ${cash!.id}, ${amount}, now() - interval '1 day', ${refund}, ${user.id})`);
        const sale = (qty: number, walletAmount: number, cashAmount = 0) => saleSchema.parse({
          status: "final", subType: "invoice", contactId: C, locationId: L, walletAmount,
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 100, priceMode: "inclusive" }],
          payments: cashAmount ? [{ paymentMethodId: Number(cash!.id), accountId: null, amount: cashAmount }] : [],
        });
        const doc = async (id: number) => (await tx.execute<{ paid_total: string; payment_status: string }>(sql`select paid_total, payment_status from documents where id = ${id}`))[0]!;
        const wallet = async () => Number(await walletBalance(tx, C));
        const balance = async () => Number((await tx.execute<{ b: string }>(sql`select ${customerBalanceSql(C)} as b`))[0]!.b);
        const moneyRows = async () => Number((await tx.execute<{ n: number }>(sql`select count(*)::int n from payments where contact_id = ${C}`))[0]!.n);

        await pay("in", 1000);
        expect(await wallet()).toBe(1000);
        expect(await balance()).toBe(-1000);

        // 1. a ₹300 bill fully from the wallet: paid, no new payment row, balance −1000 + 300
        const rows0 = await moneyRows();
        const a = await saveSaleTx(tx, session, sale(3, 300));
        expect(a.wallet).toBe("300.00");
        expect((await doc(a.id)).payment_status).toBe("paid");
        expect(await moneyRows()).toBe(rows0);
        expect(await wallet()).toBe(700);
        expect(await balance()).toBe(-700);

        // 2. ₹500 bill: ₹200 from the wallet + ₹300 cash
        const b = await saveSaleTx(tx, session, sale(5, 200, 300));
        expect(Number((await doc(b.id)).paid_total)).toBe(500);
        expect(await wallet()).toBe(500);

        // 3. asking for more than the bill is capped at the bill (₹100 bill, ₹900 asked)
        const c = await saveSaleTx(tx, session, sale(1, 900));
        expect(c.wallet).toBe("100.00");
        expect(await wallet()).toBe(400);

        // 4. a refund paid out of the advance lowers the wallet
        await pay("out", 150, true);
        expect(await wallet()).toBe(250);

        // 5. an older credit bill (₹400, nothing paid) settled from the wallet later: capped at ₹250 available
        const d = await saveSaleTx(tx, session, sale(4, 0));
        expect((await doc(d.id)).payment_status).toBe("due");
        const used = await spendWallet(tx, C, d.id, 1000);
        await refreshPaid(tx, d.id);
        expect(Number(used)).toBe(250);
        expect(Number((await doc(d.id)).paid_total)).toBe(250);
        expect((await doc(d.id)).payment_status).toBe("partial");
        expect(await wallet()).toBe(0);
        // wallet use never changes the account balance: bills 1300 − money in 1300 + refund out 150 = they owe 150
        expect(await balance()).toBe(150);

        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await client.end(); }
  }, 60_000);
});
