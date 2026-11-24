import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import type { ReportFilters } from "../src/lib/reports/types";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { VAT_REPORTS } from "../src/lib/services/reports/vat";
import { canSee } from "../src/lib/reports/run";
import { pintAeOf } from "../src/lib/services/pint-ae";
import { countryByCode } from "../src/lib/countries";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * A UAE business over saved bills (docs/modules/tax-and-invoice-templates.md §UAE): the AE preset with its reverse-charge
 * categories, a Dubai sale, an imported-services purchase under reverse charge, the VAT 201 boxes, the report shown only
 * in the UAE, and the PINT AE XML of a B2B bill. One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("UAE VAT 201 over saved bills", () => {
  it("seeds reverse charge, fills the boxes, gates by country and exports PINT AE", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const AE = countryByCode("AE")!.id, TRN = "100123456700003";
        await tx.execute(sql`update businesses set country_id = ${AE}, tax_number_1 = ${TRN}, tax_label_1 = 'TRN', time_zone = 'Asia/Dubai', currency_code = 'AED',
          settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{tax}', '{"system":"vat"}'::jsonb) where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        await seedTaxPreset(tx as never, bid); // idempotent
        const cats = await tx.execute<{ name: string; rate: string; comps: number }>(sql`select tc.name, tc.nominal_rate::text as rate,
          (select coalesce(sum(jsonb_array_length(r.components)), 0)::int from tax_rules r where r.tax_category_id = tc.id) as comps
          from tax_categories tc where tc.business_id = ${bid} and tc.name ~ 'reverse charge' order by tc.name`);
        expect(cats.map((c) => [c.name, Number(c.rate), c.comps])).toEqual([["VAT 5% reverse charge (imported goods)", 5, 0], ["VAT 5% reverse charge (imported services)", 5, 0]]);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        await tx.execute(sql`update locations set state = 'Dubai', city = 'Dubai' where id = ${L}`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const U = userRow.id;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const cat = async (name: string) => Number((await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = ${name}`))[0]!.id);
        const VAT5 = await cat("VAT 5%"), RCS = await cat("VAT 5% reverse charge (imported services)");
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        await tx.execute(sql`update documents set status = 'cancelled' where business_id = ${bid} and type in ('sale', 'sale_return', 'purchase', 'purchase_return', 'expense') and status <> 'cancelled'`);

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Tablet', 'T-AE-1', ${pcs!.id}, false, ${VAT5}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-AE-1', 1050) returning id`);
        const V = Number(v!.id);
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, tax_number, gst_type) values (${bid}, 'customer', 'Sharjah Traders', '501234567', '100765432100003', 'registered') returning id`);
        const s1 = await saveSaleTx(tx as Tx, session, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, docDate: null,
          lines: [{ variationId: V, quantity: 2, unitPrice: 1050, priceMode: "inclusive", taxCategoryId: VAT5 }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 2100 }] }));

        // imported services (no VAT on the supplier's bill): reverse charge, 5 % due and recovered
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, gst_type) values (${bid}, 'supplier', 'Cloud Inc (US)', '0000000000', 'export') returning id`);
        const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, subtotal, tax_amount, grand_total, created_by)
          values (${"t" + Math.random()}, ${bid}, ${L}, ${sup!.id}, 'purchase', 'received', now(), 800, 0, 800, ${U}) returning id`);
        await tx.execute(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, quantity_received, unit_price_exc, unit_tax, unit_price_inc, tax_rate, line_total, tax_category_id, tax_breakup)
          values (${pd!.id}, 1, ${p!.id}, ${V}, 1, 1, 800, 0, 800, 0, 800, ${RCS}, '[]'::jsonb)`);

        const f: ReportFilters = { from: "", to: "", range: "all", locationId: null, params: {}, tz: business.timeZone, sort: "", view: "", q: "" };
        const r201 = VAT_REPORTS.find((r) => r.slug === "uae-vat-201")!;
        expect(canSee(session, r201)).toBe(true);
        const res = await r201.run!(session, f);
        const box = (b: string) => res.rows.find((x) => x.box === b)!;
        expect(box("1b")).toMatchObject({ net: "2000.00", vat: "100.00" });
        expect(box("1a")).toMatchObject({ net: "0.00", vat: "0.00" });
        expect(box("3")).toMatchObject({ net: "800.00", vat: "40.00" });
        expect(box("10")).toMatchObject({ net: "800.00", vat: "40.00" });
        expect(box("12").vat).toBe("140.00");
        expect(box("13").vat).toBe("40.00");
        expect(box("14").vat).toBe("100.00");

        // the VAT 201 is UAE only: a Saudi business on VAT doesn't see it
        const sa = { ...session, business: { ...session.business!, countryId: countryByCode("SA")!.id } } as Session;
        expect(canSee(sa, r201)).toBe(false);

        const out = (await pintAeOf(session, s1.id))!;
        expect(out.xml).toContain('<cbc:EndpointID schemeID="0235">1001234567</cbc:EndpointID>');
        expect(out.xml).toContain('<cbc:EndpointID schemeID="0235">1007654321</cbc:EndpointID>');
        expect(out.xml).toContain('<cbc:TaxInclusiveAmount currencyID="AED">2100.00</cbc:TaxInclusiveAmount>');
        expect(out.xml).toContain("<cbc:CountrySubentity>Dubai</cbc:CountrySubentity>");
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
