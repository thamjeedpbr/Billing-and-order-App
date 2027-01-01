import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import { assertMonthUnpaid, createExpenseTx } from "../src/lib/services/expense-post";
import { paidUpToFor } from "../src/lib/services/payroll";

/** Add expense › salary head paid to a staff member for a whole month: the month is marked paid and can't be paid twice. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("salary paid from Add expense", () => {
  it("marks the month paid; a second payment for it is refused", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const admin = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const L = Number(loc!.id);
        const session = { user: admin, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [u] = await tx.insert(schema.users).values({ businessId: bid, username: `sal.${Date.now()}`, firstName: "Sal", allowLogin: false, defaultLocationId: L }).returning();
        const [head] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${bid}, ${`Salaries ${Date.now()}`}) returning id`);
        const T = tx as never;

        await assertMonthUnpaid(T, bid, u!.id, "2031-03"); // nothing yet
        await createExpenseTx(T, session, { expenseCategoryId: Number(head!.id), locationId: L, docDate: "2031-03-31", amount: 3000, taxAmount: 0, contactId: null, expenseForUserId: u!.id,
          referenceNo: null, notes: null, payNow: false, paymentMethodId: null, accountId: null, paymentRef: null, meta: { salaryMonth: "2031-03" } });
        expect(await paidUpToFor(T, bid, u!.id)).toBe("2031-03-31");
        await expect(assertMonthUnpaid(T, bid, u!.id, "2031-03")).rejects.toThrow(/already paid \(expense /);
        await assertMonthUnpaid(T, bid, u!.id, "2031-04");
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
