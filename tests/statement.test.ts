import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { contactLedger } from "../src/lib/services/ledger";
import { customerBalanceSql } from "../src/lib/services/customer-balance";

/**
 * Contact statement: a period folds everything earlier into the opening balance, rows run oldest first with a running
 * balance, and item wise adds each bill's lines (payments have none). Rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("statement: period, order and item wise", () => {
  it("folds earlier entries into the opening balance and lists the lines of each bill", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${business.id} limit 1`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const L = Number(loc!.id);
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-stmt rice', 'T-STMT', ${unit!.id}, false) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-STMT', 100) returning id`);
        const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, opening_balance, opening_balance_type) values (${business.id}, 'both', 'T-Stmt', '9000066666', 50, 'receivable') returning id`);
        const C = Number(c!.id);
        const doc = async (type: string, status: string, days: number, lines: Array<[number, number]>) => {
          const total = lines.reduce((a, [q, r]) => a + q * r, 0);
          const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_no, doc_date, grand_total, created_by)
            values (${"s" + Math.random()}, ${business.id}, ${L}, ${C}, ${type}, ${status}, ${"T-" + type + days}, now() - make_interval(days => ${days}), ${total}, ${user.id}) returning id`);
          let n = 0;
          for (const [q, r] of lines) await tx.execute(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_inc, line_total) values (${d!.id}, ${++n}, ${p!.id}, ${v!.id}, ${q}, ${r}, ${q * r})`);
          return Number(d!.id);
        };
        const pay = (dir: string, amount: number, days: number) => tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by)
          values (${business.id}, ${L}, ${C}, ${dir}, ${cash!.id}, ${amount}, now() - make_interval(days => ${days}), ${user.id})`);

        await doc("sale", "final", 90, [[2, 100]]);          // old: 200, folded into the opening balance
        await pay("in", 120, 80);                            // old: −120
        const inv = await doc("sale", "final", 10, [[3, 100], [1, 50]]);   // 350
        await pay("in", 300, 5);
        await doc("purchase", "received", 8, [[4, 25]]);     // supplier side only

        const from = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
        const st = await contactLedger(tx, C, "customer", { from, items: true });
        expect(Number(st.opening)).toBe(130);                // 50 + 200 − 120
        expect(st.rows.map((r) => r.kind)).toEqual(["sale", "payment"]);   // oldest first
        expect(st.rows.map((r) => Number(r.balance))).toEqual([480, 180]);
        expect(Number(st.closing)).toBe(180);
        expect(Number(st.rows[0]!.docId)).toBe(inv);
        expect(st.rows[0]!.lines!.map((l) => [l.name, Number(l.qty), Number(l.rate), Number(l.amount)])).toEqual([["T-stmt rice", 3, 100, 300], ["T-stmt rice", 1, 50, 50]]);
        expect(st.rows[1]!.lines).toBeUndefined();           // a payment has no items

        const plain = await contactLedger(tx, C, "customer", { from });
        expect(plain.rows[0]!.lines).toBeUndefined();        // bill wise: no lines read

        const all = await contactLedger(tx, C, "customer", {});
        expect(Number(all.opening)).toBe(50);
        expect(all.rows).toHaveLength(4);
        expect(Number(all.closing)).toBe(180);               // same closing whatever the period

        // the account balance (POS due, credit limit, shop-front) is the statement's closing (review M6) — a payment we
        // make on the supplier side of this both-side contact is not on the customer's account
        await pay("out", 40, 3);
        const [bal] = await tx.execute<{ b: string }>(sql`select ${customerBalanceSql(C)}::float::text as b`);
        expect(Number(bal!.b)).toBe(Number((await contactLedger(tx, C, "customer", {})).closing));
        expect(Number(bal!.b)).toBe(180);

        const sup = await contactLedger(tx, C, "supplier", { from, items: true });
        expect(sup.rows.filter((r) => r.kind === "purchase")[0]!.lines).toHaveLength(1);

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await client.end(); }
  }, 60_000);
});
