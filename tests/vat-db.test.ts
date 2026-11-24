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
import { saleReceiptText } from "../src/lib/services/sale-receipt";
import { VAT_REPORTS } from "../src/lib/services/reports/vat";
import { countryByCode } from "../src/lib/countries";
import { qrLine } from "../src/lib/print/escpos";
import { zatcaTlv } from "../src/lib/zatca";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * A Saudi VAT business end to end (docs/modules/tax-and-invoice-templates.md §Tax systems): the VAT preset seeded,
 * bills taxed by it, the VAT return over them and the ZATCA QR on the thermal receipt. One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("VAT over saved bills (Saudi preset)", () => {
  it("seeds VAT 15 %, taxes bills, returns the boxes and prints the ZATCA QR", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const business0 = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const bid = business0.id;
        // lock in the order the services do (number_sequences, then businesses) so parallel DB suites wait instead of deadlocking
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const SA = countryByCode("SA")!.id, VATNO = "310122393500003";
        await tx.execute(sql`update businesses set country_id = ${SA}, tax_number_1 = ${VATNO}, tax_label_1 = 'VAT no.',
          settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{tax}', '{"system":"vat"}'::jsonb) where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        await seedTaxPreset(tx as never, bid); // idempotent
        const cats = await tx.execute<{ name: string; rules: number }>(sql`select tc.name, (select count(*)::int from tax_rules r where r.tax_category_id = tc.id) as rules from tax_categories tc where tc.business_id = ${bid} and tc.name ~ '^(VAT|Exempt)' order by tc.name`);
        expect(cats.map((c) => [c.name, c.rules])).toEqual([["Exempt", 1], ["VAT 0% (zero-rated)", 1], ["VAT 15%", 2]]);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        await tx.execute(sql`update locations set state = 'Riyadh' where id = ${L}`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const cat = async (name: string) => Number((await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = ${name}`))[0]!.id);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        await tx.execute(sql`update documents set status = 'cancelled' where business_id = ${bid} and type in ('sale', 'sale_return', 'purchase', 'purchase_return', 'expense') and status <> 'cancelled'`);

        const taxOf = new Map<number, number>();
        const product = async (name: string, taxCat: number, price: number) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, ${name}, ${"T-V-" + name}, ${pcs!.id}, false, ${taxCat}) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, ${"T-V-" + name}, ${price}) returning id`);
          taxOf.set(Number(v!.id), taxCat);
          return Number(v!.id);
        };
        const LAMP = await product("Lamp", await cat("VAT 15%"), 115);
        const BREAD = await product("Bread", await cat("Exempt"), 10);
        const customer = async (name: string, gstType: string) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, gst_type) values (${bid}, 'customer', ${name}, '500000001', ${gstType}) returning id`))[0]!.id);
        const local = await customer("Riyadh Buyer", "unregistered");
        const abroad = await customer("Dubai Buyer", "export");
        const sell = (contactId: number, lines: Array<{ variationId: number; quantity: number; unitPrice: number }>, total: number) => saveSaleTx(tx as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId, locationId: L, docDate: null,
          lines: lines.map((l) => ({ ...l, priceMode: "inclusive", taxCategoryId: taxOf.get(l.variationId) })), payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: total }] }));

        const s1 = await sell(local, [{ variationId: LAMP, quantity: 2, unitPrice: 115 }, { variationId: BREAD, quantity: 1, unitPrice: 10 }], 240);
        const [d1] = await tx.execute<{ tax_amount: string; grand_total: string; doc_date: Date; breakup: string }>(sql`select tax_amount::text, grand_total::text, doc_date, tax_breakup::text as breakup from documents where id = ${s1.id}`);
        expect(Number(d1!.tax_amount)).toBe(30);
        expect(d1!.breakup).toContain('"VAT"');
        await sell(abroad, [{ variationId: LAMP, quantity: 1, unitPrice: 100 }], 100); // export: no VAT on the bill

        const f = (view: string): ReportFilters => ({ from: "", to: "", range: "all", locationId: null, params: {}, tz: business.timeZone, sort: "", view, q: "" });
        const r = VAT_REPORTS[0]!;
        const ret = await r.run!(session, f("summary"));
        const box = (label: string) => ret.rows.find((x) => String(x.label).startsWith(label))!;
        expect(box("Standard-rated sales at 15%")).toMatchObject({ net: "200.00", vat: "30.00" });
        expect(box("Zero-rated sales").net).toBe("100.00");
        expect(box("Exempt sales").net).toBe("10.00");
        expect(box("VAT payable").vat).toBe("30.00");
        const region = await r.run!(session, f("region"));
        expect(region.rows).toEqual([{ region: "Riyadh", net: "200.00", vat: "30.00" }]);

        const text = (await saleReceiptText(tx as Tx, bid, s1.id))!;
        expect(text).toContain("Simplified Tax Invoice");
        expect(text).toContain(`VAT no.: ${VATNO}`);
        expect(text.split("\n")).toContain(qrLine(zatcaTlv({ seller: business.name, vatNumber: VATNO, time: d1!.doc_date, total: d1!.grand_total, vat: d1!.tax_amount })));
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
