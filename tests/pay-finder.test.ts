import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { postMoneyVoucherTx } from "../src/lib/services/money-post";
import { createExpenseTx } from "../src/lib/services/expense-post";
import { createCreditExpenseTx } from "../src/lib/services/expense-credit";
import { localDay } from "../src/lib/dates";

/**
 * Make payment's one search (payFinder, counter-money.ts) against real rows: suppliers with what is owed, expenses saved
 * as not paid (not those put on someone's account), customers with an advance held, staff and expense heads, each group
 * only with its permission. One transaction, rolled back; the session and the db handle are this test's.
 */
const ctx = vi.hoisted(() => ({ db: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<object>()), getDb: async () => ctx.db }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<object>()), requireSession: async () => ctx.session }));
const { payFinder } = await import("../src/lib/services/counter-money");

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("make payment: one search over everything that can be paid", () => {
  it("finds suppliers, unpaid expenses, customer advances, staff and heads, by permission", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const L = Number(loc!.id), U = Number(userRow.id), CASH = Number(cash!.id);
        const all = new Set(PERMISSIONS.map((p) => p.key));
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: all, denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        ctx.db = tx; ctx.session = session;
        const today = localDay(new Date(), business.timeZone);

        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'supplier', 'Zq Raja Agencies', '9000055555') returning id`);
        const [sup2] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'supplier', 'Zq Settled Supplier', '9000055556') returning id`);
        await tx.execute(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_no, doc_date, subtotal, grand_total, created_by)
          values (${"t" + Math.random()}, ${bid}, ${L}, ${sup!.id}, 'purchase', 'received', 'ZQ-PUR-1', now(), 980, 980, ${U})`);
        const [head] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${bid}, 'Zq Rent') returning id`);
        const H = Number(head!.id);
        const unpaid = await createExpenseTx(tx, session, { expenseCategoryId: H, locationId: L, docDate: today, amount: 300, taxAmount: 0, contactId: null, expenseForUserId: null, referenceNo: null, notes: "Zq November", payNow: false, paymentMethodId: null, accountId: null, paymentRef: null });
        // on someone's account: settled through that account, so not offered here
        const onCredit = await createCreditExpenseTx(tx, session, { expenseCategoryId: H, locationId: L, docDate: today, amount: 40, notes: "Zq on credit", party: { kind: "staff", id: U } });
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'Zq Ravi Wallet', '9000055557') returning id`);
        const [cust2] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'Zq No Advance', '9000055558') returning id`);
        await postMoneyVoucherTx(tx, session, { direction: "in", date: today, locationId: L, note: null,
          rows: [{ partyKind: "contact", partyId: Number(cust!.id), mode: "advance", amount: 2000, paymentMethodId: CASH, accountId: null, referenceNo: null, narration: null }] });
        await postMoneyVoucherTx(tx, session, { direction: "out", date: today, locationId: L, note: null,
          rows: [{ partyKind: "contact", partyId: Number(cust!.id), mode: "refund", amount: 500, paymentMethodId: CASH, accountId: null, referenceNo: null, narration: null }] });

        // everything, searched
        const f = await payFinder("zq", "all");
        expect(f.suppliers.map((s) => [s.name, s.balance])).toEqual([["Zq Raja Agencies", "980.00"], ["Zq Settled Supplier", "0.00"]]);
        expect(f.unpaid.map((e) => [e.id, e.head, e.due])).toEqual([[unpaid.id, "Zq Rent", "300.00"]]);
        expect(f.unpaid.some((e) => e.id === onCredit.id)).toBe(false);
        expect(f.advances.map((c) => [c.name, c.held])).toEqual([["Zq Ravi Wallet", "1500.00"]]);
        expect(f.heads.map((h) => h.name)).toEqual(["Zq Rent"]);

        // nothing typed: only who is waiting to be paid (suppliers owed, unpaid expenses)
        const w = await payFinder("", "all");
        expect(w.suppliers.some((s) => s.id === Number(sup!.id))).toBe(true);
        expect(w.suppliers.some((s) => s.id === Number(sup2!.id))).toBe(false);
        expect(w.unpaid.some((e) => e.id === unpaid.id)).toBe(true);
        expect(w.staff).toEqual([]); expect(w.advances).toEqual([]); expect(w.heads).toEqual([]);

        // a tile narrows it to one group
        const r = await payFinder("", "refund");
        expect(r.advances.some((c) => c.id === Number(cust!.id))).toBe(true);
        expect(r.advances.some((c) => c.id === Number(cust2!.id))).toBe(false);
        expect(r.suppliers).toEqual([]);
        const st = await payFinder("", "staff");
        expect(st.staff.some((s) => s.id === U)).toBe(true);
        const ex = await payFinder("", "expense");
        expect(ex.heads.some((h) => h.id === H)).toBe(true);
        expect(ex.unpaid.some((e) => e.id === unpaid.id)).toBe(true);
        expect(ex.suppliers).toEqual([]);

        // without the permission, the group stays empty
        ctx.session = { ...session, permissions: new Set([...all].filter((k) => k !== "payment.refund" && k !== "expense.pay")) };
        const limited = await payFinder("zq", "all");
        expect(limited.advances).toEqual([]);
        expect(limited.unpaid).toEqual([]);
        expect(limited.heads).toEqual([]);
        expect(limited.suppliers.length).toBe(2);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60000);
});
