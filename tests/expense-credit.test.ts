import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { createCreditExpenseTx } from "../src/lib/services/expense-credit";
import { cancelJournalTx } from "../src/lib/services/journal-post";
import { contactLedger } from "../src/lib/services/ledger";
import { customerBalanceSql } from "../src/lib/services/customer-balance";
import { refreshPaid } from "../src/lib/services/documents";
import { postMoneyVoucherTx } from "../src/lib/services/money-post";

/**
 * Add expense › Credit (expense-credit.ts): the expense goes on a supplier's, customer's or staff member's account
 * instead of being paid. One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("expense on credit", () => {
  it("moves the supplier / customer balance, owes the staff member, and cancels with its journal", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)

        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Plumber', '9000066666') returning id`);
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Credit', '9000077777') returning id`);
        const [head] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${business.id}, 'T-Repair') returning id`);
        const S = Number(sup!.id), C = Number(cust!.id), H = Number(head!.id);
        const docOf = async (id: number) => (await tx.execute<{ paid_total: string; payment_status: string; status: string; contact_id: number | null; expense_for_user_id: number | null; meta: Record<string, unknown> }>(sql`select paid_total, payment_status, status, contact_id, expense_for_user_id, meta from documents where id = ${id}`))[0]!;
        const custBal = async () => Number((await tx.execute<{ b: string }>(sql`select ${customerBalanceSql(C)} as b`))[0]!.b);

        // supplier: we owe them the expense; the expense itself is settled (never paid twice from Expenses)
        const s1 = await createCreditExpenseTx(tx, session, { expenseCategoryId: H, locationId: L, docDate: today, amount: 450, notes: "tap fixed", party: { kind: "contact", id: S } });
        expect(s1.journalNo).toBeTruthy();
        expect(Number((await contactLedger(tx, S, "supplier")).closing)).toBe(450);
        const d1 = await docOf(s1.id);
        expect(d1.payment_status).toBe("paid");
        expect(Number(d1.contact_id)).toBe(S);
        expect(d1.meta.onCredit).toBe("supplier");

        // the journal can't be cancelled on its own
        const jid = Number(d1.meta.creditJournalId);
        await expect(cancelJournalTx(tx, session, jid)).rejects.toThrow(/cancel that expense instead/);

        // customer: comes off what they owe
        const before = await custBal();
        await createCreditExpenseTx(tx, session, { expenseCategoryId: H, locationId: L, docDate: today, amount: 120, notes: null, party: { kind: "contact", id: C } });
        expect(await custBal()).toBe(before - 120);
        expect(Number((await contactLedger(tx, C, "customer")).closing)).toBe(before - 120);

        // staff: an unpaid expense for them (Cr their staff ledger), cleared when they are paid
        const st = await createCreditExpenseTx(tx, session, { expenseCategoryId: H, locationId: L, docDate: today, amount: 80, notes: null, party: { kind: "staff", id: Number(user.id) } });
        expect(st.journalNo).toBeNull();
        const d3 = await docOf(st.id);
        expect(d3.payment_status).toBe("due");
        expect(Number(d3.expense_for_user_id)).toBe(Number(user.id));

        // the walk-in customer can't carry a balance
        const [walkin] = await tx.execute<{ id: number }>(sql`select id from contacts where business_id = ${business.id} and is_default limit 1`);
        if (walkin) await expect(createCreditExpenseTx(tx, session, { expenseCategoryId: H, locationId: L, docDate: today, amount: 10, notes: null, party: { kind: "contact", id: Number(walkin.id) } })).rejects.toThrow(/walk-in/);

        // a paid expense names who it went to / was for (optional, as on the expense form) — no balance moves
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const supBefore = Number((await contactLedger(tx, S, "supplier")).closing);
        const v1 = await postMoneyVoucherTx(tx, session, { direction: "out", date: today, locationId: L, note: null,
          rows: [{ partyKind: "expense", partyId: H, mode: "expense", amount: 70, paymentMethodId: Number(cash!.id), accountId: null, referenceNo: null, narration: null, payeeContactId: S }] });
        const v2 = await postMoneyVoucherTx(tx, session, { direction: "out", date: today, locationId: L, note: null,
          rows: [{ partyKind: "expense", partyId: H, mode: "expense", amount: 30, paymentMethodId: Number(cash!.id), accountId: null, referenceNo: null, narration: null, forUserId: Number(user.id) }] });
        const paidDoc = async (voucherId: number) => (await tx.execute<{ contact_id: number | null; expense_for_user_id: number | null; payment_status: string }>(sql`select d.contact_id, d.expense_for_user_id, d.payment_status from documents d where d.type = 'expense' and (d.meta->>'voucherId')::bigint = ${voucherId}`))[0]!;
        const p1 = await paidDoc(v1.id);
        expect(Number(p1.contact_id)).toBe(S);
        expect(p1.expense_for_user_id).toBeNull();
        expect(p1.payment_status).toBe("paid");
        expect(Number((await paidDoc(v2.id)).expense_for_user_id)).toBe(Number(user.id));
        expect(Number((await contactLedger(tx, S, "supplier")).closing)).toBe(supBefore);

        // cancelling the expense (as cancelExpense does) takes it off the supplier's account
        await cancelJournalTx(tx, session, jid, { byExpense: true });
        await tx.execute(sql`update documents set status = 'cancelled', cancelled_at = now(), paid_total = 0, payment_status = 'due' where id = ${s1.id}`);
        await refreshPaid(tx, s1.id);
        expect((await docOf(s1.id)).payment_status).toBe("due");
        expect(Number((await contactLedger(tx, S, "supplier")).closing)).toBe(0);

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
