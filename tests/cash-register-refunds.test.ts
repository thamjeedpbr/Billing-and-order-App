import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { settleContactTx } from "../src/lib/services/settle-post";
import { postMoneyVoucherTx } from "../src/lib/services/money-post";
import { cancelSaleTx } from "../src/lib/services/sale-post";
import { createExpenseTx } from "../src/lib/services/expense-post";
import { cancelExpenseTx } from "../src/lib/services/expense-cancel";
import { registerTotals } from "../src/lib/services/register";
import { walletBalance } from "../src/lib/services/customer-balance";
import { glSql } from "../src/lib/services/gl";
import { localDay } from "../src/lib/dates";

/**
 * The cash register is counted once (review 2026-12-04, C3 / C4):
 * - money taken at the counter through Receive / Pay (dues, staff advance, ledger rows) lands on the cashier's open
 *   register, so its close expects it instead of booking it again as "excess";
 * - cancelling a bill hands the money back by a refund payment today on the current register; the original payment is
 *   never deleted, so a register that already closed keeps its totals and the cash book is not reduced twice;
 * - an expense cancelled the same way keeps its Expenses Payable side (nothing falls into Suspense).
 * One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("cash register: counted once", () => {
  it("stamps counter money on the register and refunds cancelled bills without rewriting closed registers", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number; acc: number }>(sql`select id, default_account_id as acc from payment_methods where business_id = ${bid} and kind = 'cash' and is_cash and deleted_at is null limit 1`);
        const L = Number(loc!.id), U = Number(userRow.id), CASH = Number(cash!.id);
        const session = { user: { ...userRow, defaultLocationId: L, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const today = localDay(new Date(), business.timeZone);
        // no other register of this user may be open (the seed has none; close any just in case)
        await tx.execute(sql`update cash_registers set status = 'closed', closed_at = now() where user_id = ${U} and status = 'open'`);
        const openReg = async () => Number((await tx.execute<{ id: number }>(sql`insert into cash_registers (business_id, location_id, user_id, status, opening_amount, opened_at)
          values (${bid}, ${L}, ${U}, 'open', 1000, now()) returning id`))[0]!.id);
        const cashNet = async (r: number) => Number((await registerTotals(tx, r)).cashNet);
        const balanced = async () => expect(Math.abs(Number((await tx.execute<{ s: string }>(sql`select coalesce(sum(g.amt), 0) s from ${glSql(bid)} g`))[0]!.s))).toBeLessThan(0.005);
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'T-RegCustomer', '9000044444') returning id`);
        const C = Number(cust!.id);
        const sale = async (total: number, ago: string) => Number((await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_no, doc_date, subtotal, grand_total, created_by)
          values (${"t" + Math.random()}, ${bid}, ${L}, ${C}, 'sale', 'final', ${"T-REG-" + Math.random().toString(36).slice(2, 7)}, now() - ${ago}::interval, ${total}, ${total}, ${U}) returning id`))[0]!.id);

        // C3: dues collected in cash through the money sheet belong to the open register
        const R1 = await openReg();
        const due = await sale(500, "0 days");
        const s = await settleContactTx(tx, session, { contactId: C, direction: "in", amount: 500, paymentMethodId: CASH, accountId: null, paidAt: today, referenceNo: null, note: null, allocations: null } as never);
        const [sp] = await tx.execute<{ r: number | null }>(sql`select cash_register_id as r from payments where id = ${s.id}`);
        expect(Number(sp!.r)).toBe(R1);
        expect(await cashNet(R1)).toBe(500);                     // expected at close = 1,000 float + 500: no phantom excess
        expect(Number((await tx.execute<{ p: string }>(sql`select paid_total p from documents where id = ${due}`))[0]!.p)).toBe(500);

        // a staff advance paid from the drawer is on the register too
        const v = await postMoneyVoucherTx(tx, session, { direction: "out", date: today, locationId: L, note: null,
          rows: [{ partyKind: "staff", partyId: U, mode: "staff_advance", amount: 200, paymentMethodId: CASH, accountId: null, referenceNo: null, narration: null } as never] });
        const [adv] = await tx.execute<{ r: number | null }>(sql`select cash_register_id as r from payments where voucher_id = ${v.id}`);
        expect(Number(adv!.r)).toBe(R1);
        expect(await cashNet(R1)).toBe(300);

        // C4: a bill paid in cash on register 1, which then closes ...
        const bill = await sale(1000, "1 day");
        const [orig] = await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, account_id, amount, paid_at, cash_register_id, created_by)
          values (${bid}, ${L}, ${C}, 'in', ${CASH}, ${cash!.acc}, 1000, now() - interval '1 day', ${R1}, ${U}) returning id`);
        await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${orig!.id}, ${bill}, 1000)`);
        expect(await cashNet(R1)).toBe(1300);
        await tx.execute(sql`update cash_registers set status = 'closed', closed_at = now() where id = ${R1}`);
        const wallet0 = Number(await walletBalance(tx, C));

        // ... is cancelled the next day with a refund, on register 2
        const R2 = await openReg();
        await cancelSaleTx(tx, session, bill, "test", "refund");
        expect((await tx.execute<{ s: string }>(sql`select status s from documents where id = ${bill}`))[0]!.s).toBe("cancelled");
        const [o] = await tx.execute<{ d: string | null; amount: string }>(sql`select deleted_at as d, amount::text from payments where id = ${orig!.id}`);
        expect(o!.d).toBeNull();                                  // the original is never deleted ...
        expect(Number(o!.amount)).toBe(1000);
        expect(await cashNet(R1)).toBe(1300);                     // ... so the closed register keeps its totals
        expect(await cashNet(R2)).toBe(-1000);                    // and the 1,000 leaves the drawer it is paid from
        const [back] = await tx.execute<{ direction: string; is_refund: boolean; r: number }>(sql`select direction, is_refund, cash_register_id as r from payments where refund_of_payment_id = ${orig!.id}`);
        expect(back).toMatchObject({ direction: "out", is_refund: true });
        expect(Number((await tx.execute<{ p: string }>(sql`select paid_total p from documents where id = ${bill}`))[0]!.p)).toBe(0);
        expect(Number(await walletBalance(tx, C))).toBe(wallet0); // no free advance appears from the cancelled bill
        await balanced();
        // the cash book moved once: +1,000 yesterday, −1,000 today (net 0 for this bill)
        const [cb] = await tx.execute<{ s: string }>(sql`select coalesce(sum(case when direction = 'in' then amount else -amount end), 0)::text s
          from payments where deleted_at is null and (id = ${orig!.id} or refund_of_payment_id = ${orig!.id})`);
        expect(Number(cb!.s)).toBe(0);

        // an expense paid in cash and cancelled: refund on register 2, its ledger side stays Expenses Payable
        const [head] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${bid}, 'T-RegTea') returning id`);
        const e = await createExpenseTx(tx, session, { expenseCategoryId: Number(head!.id), locationId: L, docDate: today, amount: 150, taxAmount: 0, contactId: null, expenseForUserId: null,
          referenceNo: null, notes: null, payNow: true, paymentMethodId: CASH, accountId: null, paymentRef: null } as never);
        expect(await cashNet(R2)).toBe(-1150);
        const [ed] = await tx.select().from(schema.documents).where(sql`id = ${e.id}`);
        await cancelExpenseTx(tx, session, ed!);
        expect(await cashNet(R2)).toBe(-1000);
        const [sus] = await tx.execute<{ n: number }>(sql`select count(*)::int n from ${glSql(bid)} g where g.key = 'sys:suspense'
          and g.src = 'pay' and g.src_id in (select id from payments where id = ${e.paymentId} or refund_of_payment_id = ${e.paymentId})`);
        expect(sus!.n).toBe(0);
        await balanced();

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await client.end(); }
  }, 60_000);
});
