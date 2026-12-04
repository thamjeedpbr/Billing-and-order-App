import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { documentTotalsDrift } from "../src/lib/services/doc-check";
import type { Tx } from "../src/lib/services/stock";

/** Review M8: a bill whose header, tax breakup or lines don't add up is reported; a consistent one is not. Rolled back. */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("document totals check", () => {
  it("flags header, tax and line mismatches only", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, 'T-dc', 'T-DC', ${unit!.id}, false) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-DC', 100) returning id`);
        const doc = async (h: { subtotal: number; discount?: number; shipping?: number; other?: number; round?: number; grand: number; tax?: number; breakup?: number[] }, lines: number[]) => {
          const other = JSON.stringify(h.other ? [{ label: "Fuel", amount: String(h.other) }] : []);
          const breakup = JSON.stringify((h.breakup ?? []).map((a, i) => ({ component: i ? "SGST" : "CGST", rate: 9, amount: String(a) })));
          const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_no, doc_date, subtotal, discount_amount, shipping_charges, other_charges, round_off, grand_total, tax_amount, tax_breakup, created_by)
            values (${"dc" + Math.random()}, ${bid}, ${loc!.id}, 'sale', 'final', ${"T-DC" + Math.random()}, now(), ${h.subtotal}, ${h.discount ?? 0}, ${h.shipping ?? 0}, ${other}::jsonb, ${h.round ?? 0}, ${h.grand}, ${h.tax ?? 0}, ${breakup}::jsonb, ${user.id}) returning id`);
          let n = 0;
          for (const t of lines) await tx.execute(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_price_inc, line_total) values (${d!.id}, ${++n}, ${p!.id}, ${v!.id}, 1, ${t}, ${t})`);
          return Number(d!.id);
        };
        // 1180 − 100 + 50 + 20 − 0.4 = 1149.6; tax 180 = 90 + 90; lines 1000 + 180
        const ok = await doc({ subtotal: 1180, discount: 100, shipping: 50, other: 20, round: -0.4, grand: 1149.6, tax: 180, breakup: [90, 90] }, [1000, 180]);
        const badHeader = await doc({ subtotal: 1180, grand: 1200 }, [1180]);
        const badTax = await doc({ subtotal: 1180, grand: 1180, tax: 180, breakup: [90, 80] }, [1180]);
        const badLines = await doc({ subtotal: 1180, grand: 1180 }, [1000]);
        const ids = [ok, badHeader, badTax, badLines];
        const rows = await documentTotalsDrift(tx as unknown as Tx, bid, { ids });
        expect(rows.map((r) => [Number(r.id), r.check])).toEqual([[badHeader, "header"], [badTax, "tax"], [badLines, "lines"]]);
        expect(Number(rows[0]!.expected)).toBe(1180);
        // a cancelled bill is not checked
        await tx.execute(sql`update documents set status = 'cancelled' where id = ${badHeader}`);
        expect((await documentTotalsDrift(tx as unknown as Tx, bid, { ids })).map((r) => Number(r.id))).toEqual([badTax, badLines]);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
