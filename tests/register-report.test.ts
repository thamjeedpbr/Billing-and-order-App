import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { postMoneyVoucherTx } from "../src/lib/services/money-post";
import { registerReportData } from "../src/lib/services/register-report";

/**
 * The cash register's day report (register-report.ts): a sale, a cash expense with a note, and dues collected on the
 * register, all show in their own section and the drawer's "should be" nets them. One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("register day report", () => {
  it("splits sales, expenses and money received; nets the drawer", async () => {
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

        await tx.execute(sql`update cash_registers set status = 'closed' where user_id = ${user.id} and status = 'open'`);
        const [reg] = await tx.execute<{ id: number }>(sql`insert into cash_registers (business_id, location_id, user_id, opening_amount) values (${business.id}, ${L}, ${user.id}, 500) returning id`);
        const R = Number(reg!.id);

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-report', 'T-REPORT', ${unit!.id}, false) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-REPORT', 100) returning id`);
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Report', '9000055555') returning id`);
        const [head] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${business.id}, 'T-Tea') returning id`);

        // a ₹300 cash bill on this register
        await saveSaleTx(tx, session, saleSchema.parse({
          status: "final", subType: "pos", contactId: Number(cust!.id), locationId: L,
          lines: [{ variationId: Number(v!.id), quantity: 3, unitPrice: 100, priceMode: "inclusive" }],
          payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 300 }],
        }));
        // ₹40 tea from the drawer, with a note (More › Add expense posts exactly this voucher row)
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)
        await postMoneyVoucherTx(tx, session, { direction: "out", date: today, locationId: L, note: null,
          rows: [{ partyKind: "expense", partyId: Number(head!.id), mode: "expense", amount: 40, paymentMethodId: Number(cash!.id), accountId: null, referenceNo: null, narration: "tea for staff" }] });
        // ₹120 advance collected at the counter
        await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, cash_register_id, created_by)
          values (${business.id}, ${L}, ${cust!.id}, 'in', ${cash!.id}, 120, now(), ${R}, ${user.id})`);

        const rep = (await registerReportData(tx, business.id, R))!;
        expect(rep.status).toBe("open");
        expect(rep.sales.bills).toBe(1);
        expect(Number(rep.sales.total)).toBe(300);
        expect(rep.items).toHaveLength(1);
        expect(rep.items[0]!.name).toBe("T-report");
        expect(Number(rep.items[0]!.qty)).toBe(3);
        expect(rep.expenses).toHaveLength(1);
        expect(rep.expenses[0]!.head).toBe("T-Tea");
        expect(rep.expenses[0]!.note).toBe("tea for staff");
        expect(Number(rep.expenses[0]!.amount)).toBe(40);
        expect(rep.received).toHaveLength(1);
        expect(rep.received[0]!.who).toBe("T-Report");
        expect(rep.received[0]!.what).toBe("Advance");
        expect(rep.paidOut).toHaveLength(0);
        // drawer: 500 opening + 300 bill + 120 advance − 40 tea
        expect(Number(rep.cash.net)).toBe(380);
        expect(Number(rep.cash.expected)).toBe(880);
        expect(rep.cash.counted).toBeNull();
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
