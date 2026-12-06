import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { postMoneyVoucherTx, transferFundsTx } from "../src/lib/services/money-post";
import { createExpenseTx } from "../src/lib/services/expense-post";
import { refreshPaid } from "../src/lib/services/documents";
import { contactLedger } from "../src/lib/services/ledger";
import { glSql } from "../src/lib/services/gl";
import { localDay } from "../src/lib/dates";

/**
 * Make payment (/money/pay): every kind of payment it posts lands in the chart of accounts on the right ledgers, with
 * Σ debit = Σ credit for each entry: supplier dues, a paid expense (also one paid to a named supplier), an unpaid
 * expense paid later, salary, a staff advance, a customer's advance given back, and cash moved to the bank.
 * One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("make payment: chart of accounts postings", () => {
  it("posts every Pay flow to the right ledgers, balanced", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number; acc: number }>(sql`select id, default_account_id as acc from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const L = Number(loc!.id), U = Number(userRow.id), CASH = Number(cash!.id), CASH_ACC = Number(cash!.acc);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const today = localDay(new Date(), business.timeZone);
        const [bank] = await tx.execute<{ id: number }>(sql`insert into payment_accounts (business_id, name) values (${bid}, 'T-Bank') returning id`);
        const BANK = Number(bank!.id);

        // the GL rows a set of payments / documents produced, summed per ledger key
        const rowsOf = async (pays: number[], docs: number[] = []) => {
          const r = await tx.execute<{ key: string; amt: string }>(sql`select g.key, sum(g.amt)::text amt from ${glSql(bid)} g
            where (g.src = 'pay' and g.src_id = any(${`{${pays.join(",")}}`}::bigint[])) or (g.src = 'doc' and g.src_id = any(${`{${docs.join(",")}}`}::bigint[]))
            group by g.key having abs(sum(g.amt)) > 0.005`);
          return Object.fromEntries(r.map((x) => [x.key, Number(x.amt)]));
        };
        const paysOfVoucher = async (vid: number) => (await tx.execute<{ id: number }>(sql`select id from payments where voucher_id = ${vid} and deleted_at is null`)).map((p) => Number(p.id));
        const docsOfPays = async (pays: number[]) => (await tx.execute<{ id: number }>(sql`select distinct document_id id from payment_allocations where payment_id = any(${`{${pays.join(",")}}`}::bigint[])`)).map((d) => Number(d.id));
        const balanced = async () => expect(Math.abs(Number((await tx.execute<{ s: string }>(sql`select coalesce(sum(g.amt), 0) s from ${glSql(bid)} g`))[0]!.s))).toBeLessThan(0.005);
        const pay = (row: Record<string, unknown>) => postMoneyVoucherTx(tx, session, { direction: "out", date: today, locationId: L, note: null,
          rows: [{ paymentMethodId: CASH, accountId: null, referenceNo: null, narration: null, ...row } as never] });

        // a supplier with a 1,000 purchase on credit
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'supplier', 'T-PaySupplier', '9000033333') returning id`);
        const S = Number(sup!.id);
        await tx.execute(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_no, doc_date, subtotal, grand_total, created_by)
          values (${"t" + Math.random()}, ${bid}, ${L}, ${S}, 'purchase', 'received', 'T-PUR-1', now(), 1000, 1000, ${U})`);
        expect(Number((await contactLedger(tx, S, "supplier")).closing)).toBe(1000);

        // 1. supplier dues: Dr the supplier, Cr cash; their balance drops by what was paid
        const v1 = await pay({ partyKind: "contact", partyId: S, mode: "dues", amount: 600 });
        const p1 = await paysOfVoucher(v1.id);
        expect(await rowsOf(p1)).toEqual({ [`contact:${S}`]: 600, [`account:${CASH_ACC}`]: -600 });
        expect(Number((await contactLedger(tx, S, "supplier")).closing)).toBe(400);

        // 2. a paid expense: Dr the expense head, Cr cash (Expenses Payable nets to nothing)
        const [head] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${bid}, 'T-Tea') returning id`);
        const H = Number(head!.id);
        const v2 = await pay({ partyKind: "expense", partyId: H, mode: "expense", amount: 180 });
        const p2 = await paysOfVoucher(v2.id);
        expect(await rowsOf(p2, await docsOfPays(p2))).toEqual({ [`expense:${H}`]: 180, [`account:${CASH_ACC}`]: -180 });

        // 2b. the same, paid to a named supplier: the supplier's balance does not move
        const v2b = await pay({ partyKind: "expense", partyId: H, mode: "expense", amount: 50, payeeContactId: S });
        const p2b = await paysOfVoucher(v2b.id);
        expect(await rowsOf(p2b, await docsOfPays(p2b))).toEqual({ [`expense:${H}`]: 50, [`account:${CASH_ACC}`]: -50 });
        expect(Number((await contactLedger(tx, S, "supplier")).closing)).toBe(400);

        // 3. an unpaid expense (saved as not paid), paid later the way payExpense does it
        const e3 = await createExpenseTx(tx, session, { expenseCategoryId: H, locationId: L, docDate: today, amount: 1500, taxAmount: 0, contactId: null, expenseForUserId: null, referenceNo: null, notes: "rent", payNow: false, paymentMethodId: null, accountId: null, paymentRef: null });
        expect(await rowsOf([], [e3.id])).toEqual({ [`expense:${H}`]: 1500, "sys:expenses_payable": -1500 });
        const [p3] = await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, direction, payment_method_id, account_id, amount, paid_at, created_by) values (${bid}, ${L}, 'out', ${CASH}, ${CASH_ACC}, 1500, now(), ${U}) returning id`);
        await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${p3!.id}, ${e3.id}, 1500)`);
        await refreshPaid(tx, e3.id);
        expect(await rowsOf([Number(p3!.id)], [e3.id])).toEqual({ [`expense:${H}`]: 1500, [`account:${CASH_ACC}`]: -1500 });

        // 4. salary: Dr the Salaries head, the staff ledger nets to nothing, Cr cash
        const v4 = await pay({ partyKind: "staff", partyId: U, mode: "salary", amount: 9000 });
        const p4 = await paysOfVoucher(v4.id);
        const r4 = await rowsOf(p4, await docsOfPays(p4));
        const salaryHead = Object.keys(r4).find((k) => k.startsWith("expense:"))!;
        expect(r4).toEqual({ [salaryHead]: 9000, [`account:${CASH_ACC}`]: -9000 });

        // 5. a staff advance: Dr the staff member (money they hold), Cr cash
        const v5 = await pay({ partyKind: "staff", partyId: U, mode: "staff_advance", amount: 700 });
        const p5 = await paysOfVoucher(v5.id);
        expect(await rowsOf(p5)).toEqual({ [`staff:${U}`]: 700, [`account:${CASH_ACC}`]: -700 });

        // 6. a customer pays 2,000 ahead, then 1,500 of it is given back: Dr the customer, Cr cash
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'T-Wallet', '9000044444') returning id`);
        const C = Number(cust!.id);
        await postMoneyVoucherTx(tx, session, { direction: "in", date: today, locationId: L, note: null,
          rows: [{ partyKind: "contact", partyId: C, mode: "advance", amount: 2000, paymentMethodId: CASH, accountId: null, referenceNo: null, narration: null }] });
        expect(Number((await contactLedger(tx, C, "customer")).closing)).toBe(-2000);
        const v6 = await pay({ partyKind: "contact", partyId: C, mode: "refund", amount: 1500 });
        const p6 = await paysOfVoucher(v6.id);
        expect(await rowsOf(p6)).toEqual({ [`contact:${C}`]: 1500, [`account:${CASH_ACC}`]: -1500 });
        expect(Number((await contactLedger(tx, C, "customer")).closing)).toBe(-500);

        // 7. cash moved to the bank: Cr cash, Dr bank, Contra nets to nothing
        const p7 = await transferFundsTx(tx, session, { fromAccountId: CASH_ACC, toAccountId: BANK, amount: 5000, paymentMethodId: CASH, at: new Date(), locationId: L, referenceNo: null, note: null });
        expect(await rowsOf(p7)).toEqual({ [`account:${CASH_ACC}`]: -5000, [`account:${BANK}`]: 5000 });

        // nothing fell into Suspense or "no account picked", and the whole book still balances
        const all = [...p1, ...p2, ...p2b, Number(p3!.id), ...p4, ...p5, ...p6, ...p7];
        const keys = Object.keys(await rowsOf(all, [...await docsOfPays(all), e3.id]));
        expect(keys.filter((k) => k === "sys:suspense" || k === "account:none")).toEqual([]);
        await balanced();
        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60000);
});
