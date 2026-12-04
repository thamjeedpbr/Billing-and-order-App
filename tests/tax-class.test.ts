import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { countryByCode } from "../src/lib/countries";
import { freezeTaxClass } from "../src/lib/services/documents";
import { LINE_TAX_CLASS } from "../src/lib/services/tax-class";

vi.mock("server-only", () => ({}));
const { expenseTaxBreakup } = await import("../src/lib/services/expense-post");

/** Review M13: a line's VAT-return class is frozen when it posts; an expense's VAT carries its component and rate. */
describe("expense tax component", () => {
  it("is the business's VAT with its rate in a VAT country, nothing under GST", () => {
    const uae = { countryId: countryByCode("AE")!.id, settings: { tax: { system: "vat" } } };
    expect(expenseTaxBreakup(uae, 200, 10)).toEqual([{ component: "VAT", rate: 5, amount: "10.0000" }]);
    expect(expenseTaxBreakup(uae, 200, 0)).toEqual([]);
    expect(expenseTaxBreakup({ countryId: countryByCode("IN")!.id, settings: {} }, 200, 36)).toEqual([]);
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("line tax class", () => {
  it("is stored at posting and does not move when the category or the contact changes", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const bid = (await tx.select().from(schema.businesses).limit(1))[0]!.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, 'T-tc', 'T-TC', ${unit!.id}, false) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${p!.id}, 'T-TC') returning id`);
        const cat = async (name: string) => Number((await tx.execute<{ id: number }>(sql`insert into tax_categories (business_id, name, nominal_rate) values (${bid}, ${name}, 5) returning id`))[0]!.id);
        const exempt = await cat("T-Exempt supplies"), rc = await cat("T-Reverse charge goods"), zero = await cat("T-Zero rated");
        const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, gst_type) values (${bid}, 'customer', 'T-tc', '9000077777', 'regular') returning id`);
        const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, created_by) values (${"tc" + Math.random()}, ${bid}, ${loc!.id}, ${c!.id}, 'sale', 'final', now(), ${user.id}) returning id`);
        const line = (n: number, catId: number | null, tax: number) => tx.execute(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, tax_category_id, unit_tax) values (${d!.id}, ${n}, ${p!.id}, ${v!.id}, 1, ${catId}, ${tax})`);
        await line(1, null, 5); await line(2, exempt, 0); await line(3, rc, 0); await line(4, zero, 0);
        await freezeTaxClass(tx as never, Number(d!.id));
        const classes = async () => (await tx.execute<{ k: string }>(sql`select ${LINE_TAX_CLASS} as k from document_lines dl
          join documents d on d.id = dl.document_id left join contacts c on c.id = d.contact_id left join tax_categories tc on tc.id = dl.tax_category_id
          where dl.document_id = ${d!.id} order by dl.line_no`)).map((r) => r.k);
        expect(await classes()).toEqual(["std", "exempt", "rc_goods", "zero"]);
        // later: the category renamed and the customer turned into an exporter — the filed lines stay where they were
        await tx.execute(sql`update tax_categories set name = 'T-Standard' where id = ${exempt}`);
        await tx.execute(sql`update contacts set gst_type = 'export' where id = ${c!.id}`);
        expect(await classes()).toEqual(["std", "exempt", "rc_goods", "zero"]);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
