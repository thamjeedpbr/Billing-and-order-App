import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, sql } from "drizzle-orm";
import * as s from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";

/**
 * Customers / Suppliers header (contactKpis): the totals are added up in SQL (2026-12-14). They must match adding up
 * each contact's balance one by one, as the page did before — due, credit, how many owe and how many are overdue
 * (pay term in days or months, else 30 days). A business of its own, so other suites' contacts don't count.
 */
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;

run("contact KPIs", () => {
  it("SQL totals match the contact-by-contact sum", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema: s, casing: "snake_case" });
    const { balanceSql, overdueDays } = await import("../src/lib/services/contact-insights");
    const ROLLBACK = new Error("rollback");
    try {
      await db.transaction(async (db) => {
      const seeded = (await db.select().from(s.businesses).orderBy(s.businesses.id).limit(1))[0]!;
      const [biz] = await db.insert(s.businesses).values({ name: `KPI ${Math.random().toString(36).slice(2, 7)}`, timeZone: "Asia/Kolkata", currencyCode: "INR" }).returning();
      const bid = biz!.id;
      const [loc] = await db.execute<{ id: number }>(sql`insert into locations (business_id, name) values (${bid}, 'Main') returning id::int`);
      const [usr] = await db.execute<{ id: number }>(sql`select id::int from users where business_id = ${seeded.id} order by id limit 1`);
      const contact = async (name: string, opening: number, type: "receivable" | "payable", term?: [number, "days" | "months"]) => {
        const [c] = await db.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, opening_balance, opening_balance_type, pay_term_number, pay_term_unit)
          values (${bid}, 'customer', ${name}, ${"9" + String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}, ${opening}, ${type}, ${term?.[0] ?? null}, ${term?.[1] ?? null}) returning id::int`);
        return Number(c!.id);
      };
      const bill = (contactId: number, total: number, daysAgo: number) => db.execute(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_no, doc_date, grand_total, created_by)
        values (${"k" + Math.random()}, ${bid}, ${loc!.id}, ${contactId}, 'sale', 'final', ${"K-" + Math.random().toString(36).slice(2, 8)}, now() - make_interval(days => ${daysAgo}), ${total}, ${usr!.id})`);

      await contact("Owes, no bills", 120.4, "receivable");
      await bill(await contact("Owes, 40 days, no term", 0, "receivable"), 300, 40);          // overdue (30)
      await bill(await contact("Owes, 40 days, 2 months", 0, "receivable", [2, "months"]), 200, 40); // not overdue (60)
      await bill(await contact("Owes, 10 days, 7 days", 0, "receivable", [7, "days"]), 50.55, 10);   // overdue (7)
      await bill(await contact("Owes, 20 days, 0 term", 0, "receivable", [0, "days"]), 80, 20);      // 0 = 30: not overdue
      await contact("We owe them", 75.25, "payable");                                                // credit
      await contact("Settled", 0, "receivable");
      await db.execute(sql`insert into contacts (business_id, kind, display_name, mobile, is_active) values (${bid}, 'customer', 'Inactive', '9000077777', false)`);

      // contactKpis reads through getDb(): point it at this transaction
      vi.doMock("@/lib/db/client", () => ({ getDb: async () => db }));
      vi.resetModules();
      const { contactKpis: kpis } = await import("../src/lib/services/contact-insights");
      const session = { business: { id: bid } } as unknown as Session;
      const got = await kpis(session, "customer");

      // the old way: every contact's balance back, added up one by one
      const b = balanceSql("customer");
      const rows = await db.select({ balance: b.balance, oldestOpen: b.oldestOpen, payTermNumber: s.contacts.payTermNumber, payTermUnit: s.contacts.payTermUnit })
        .from(s.contacts).leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
        .where(and(eq(s.contacts.businessId, bid), sql`${s.contacts.deletedAt} is null`, eq(s.contacts.isActive, true), sql`${s.contacts.kind} in ('customer', 'both')`, eq(s.contacts.isDefault, false)));
      let due = 0, credit = 0, overdue = 0, withDue = 0;
      for (const r of rows) {
        const bal = Number(r.balance);
        if (bal > 0.005) { due += bal; withDue++; if (r.oldestOpen && (Date.now() - new Date(r.oldestOpen).getTime()) / 86400000 > overdueDays(r.payTermNumber, r.payTermUnit)) overdue++; }
        else if (bal < -0.005) credit += -bal;
      }
      expect(got).toEqual({ count: rows.length, due: due.toFixed(2), credit: credit.toFixed(2), withDue, overdue });
      expect(got).toEqual({ count: 7, due: "750.95", credit: "75.25", withDue: 5, overdue: 2 });
      throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
