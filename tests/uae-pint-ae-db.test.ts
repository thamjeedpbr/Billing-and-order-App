import "../src/lib/env/load";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { createDebitNoteTx, createPriceCreditTx, debitNoteSchema, priceCreditSchema } from "../src/lib/services/notes-post";
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { countryByCode } from "../src/lib/countries";
import { pintAeOfTx, type PintAeBusiness } from "../src/lib/services/pint-ae";
import { brokenRules } from "./pint-ae-rules";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx, getControlDb: async () => h.tx }));
vi.mock("@/lib/db/log", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/log")>()), logPlatform: async () => {} }));

/**
 * docs/37 U1: bills saved the way the shop saves them — discounts, shipping, other charges, round-off, returns, price
 * notes, exports, another currency — as PINT AE files: they keep the published rules and end at the bill's own total and
 * VAT. One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const tag = (xml: string, n: string) => new RegExp(`<cbc:${n}[^>]*>([^<]*)<`).exec(xml)?.[1] ?? null;

run("PINT AE file of saved bills", () => {
  it("keeps the rules and the bill's total", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const uae = { legalIdType: "TL", legalId: "CN-1234567", legalIdAuthority: "Dubai Economy and Tourism" };
        await tx.execute(sql`update businesses set country_id = ${countryByCode("AE")!.id}, tax_number_1 = '100123456700003', time_zone = 'Asia/Dubai', currency_code = 'AED',
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" }, uae })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        const L = Number((await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`))[0]!.id);
        await tx.execute(sql`update locations set state = 'Dubai', city = 'Dubai', address_line_1 = 'Al Fahidi St 4', address_line_2 = null where id = ${L}`);
        const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const session = { user: { ...user, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
        const pcs = await one(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const cash = await one(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const cat = (name: string) => one(sql`select id from tax_categories where business_id = ${bid} and name = ${name}`);
        const VAT5 = await cat("VAT 5%"), ZERO = await cat("VAT 0% (zero-rated)"), EXEMPT = await cat("Exempt");
        await tx.execute(sql`update tax_categories set name = 'Exempt - residential' where id = ${EXEMPT}`);
        const item = async (sku: string, taxCat: number) => { const p = await one(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, ${"Item " + sku}, ${sku}, ${pcs}, false, ${taxCat}) returning id`);
          return { variationId: await one(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p}, ${sku}, 100) returning id`), taxCategoryId: taxCat }; };
        const A = await item("PAE-S", VAT5), Z = await item("PAE-Z", ZERO), E = await item("PAE-E", EXEMPT);
        const contact = async (o: { name: string; trn?: string; gst: string; state: string; country?: string }) => {
          const id = await one(sql`insert into contacts (business_id, kind, entity_type, display_name, business_name, mobile, tax_number, gst_type) values (${bid}, 'customer', 'business', ${o.name}, ${o.name}, '501234567', ${o.trn ?? null}, ${o.gst}) returning id`);
          await tx.execute(sql`insert into contact_addresses (contact_id, label, line_1, city, state, country, is_default_billing) values (${id}, 'Billing', 'Main St 1', ${o.state}, ${o.state}, ${o.country ?? null}, true)`);
          return id;
        };
        const B2B = await contact({ name: "Sharjah Traders", trn: "100765432100003", gst: "regular", state: "Emirate of Sharjah" }), OMAN = await contact({ name: "Muscat LLC", gst: "export", state: "Muscat", country: "Oman" });
        type L1 = { variationId: number; taxCategoryId: number; quantity: number; unitPrice: number; priceMode: "inclusive" | "exclusive"; discountType?: "fixed" | "percentage"; discountValue?: number };
        const l = (it: typeof A, quantity: number, unitPrice: number, o: Partial<L1> = {}): L1 => ({ ...it, quantity, unitPrice, priceMode: "inclusive", ...o });
        const sell = (lines: L1[], o: Record<string, unknown> = {}, contactId = B2B, paid = false) => saveSaleTx(tx as Tx, session, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId, locationId: L, docDate: null, lines,
          payments: paid ? [{ paymentMethodId: cash, accountId: null, amount: lines[0]!.unitPrice }] : [], ...o }));

        let kept = 0;
        // the file keeps the rules, has no problems, and says the bill's own total; VAT to the fil when the bill has VAT only on its lines' own total
        const check = async (id: number, b: Partial<PintAeBusiness> = {}, vat = true) => {
          const f = (await pintAeOfTx(tx as Tx, { ...business, ...b } as PintAeBusiness, id))!;
          expect(f.problems).toEqual([]);
          if (process.env.PINT_AE_OUT) writeFileSync(join(process.env.PINT_AE_OUT, `saved-${++kept}.xml`), f.xml);
          expect(brokenRules(f.xml)).toEqual([]);
          const [d] = await tx.select().from(schema.documents).where(sql`id = ${id}`);
          expect(tag(f.xml, "PayableAmount")).toBe(Number(d!.grandTotal).toFixed(2));
          if (vat) expect(Math.abs(Number(tag(f.xml, "TaxAmount")) - Number(d!.taxAmount))).toBeLessThan(0.011);
          return f.xml;
        };

        const plain = await check((await sell([l(A, 1, 105)], {}, B2B, true)).id);
        expect(tag(plain, "PaymentMeansCode")).toBe("10");
        expect(plain).toContain("<cbc:CountrySubentity>SHJ</cbc:CountrySubentity>");
        expect(plain).toContain('schemeAgencyID="TL" schemeAgencyName="Dubai Economy and Tourism"');
        expect(await check((await sell([l(A, 1, 105)])).id)).toContain("<cbc:PaymentMeansCode>1<"); // not paid yet

        // odd prices, a line discount, a bill discount, shipping, a charge and round-off
        const messy = await sell([l(A, 3, 33.33), l(A, 7, 19.99, { discountType: "percentage", discountValue: 12.5 }), l(A, 2, 11.11, { priceMode: "exclusive", discountType: "fixed", discountValue: 1 })],
          { discountType: "percentage", discountValue: 7, shippingCharges: 15, otherCharges: [{ label: "Packing", amount: 3.35 }], roundToWhole: true });
        const mx = await check(messy.id);
        expect(mx).toContain("<cbc:AllowanceChargeReason>Shipping</cbc:AllowanceChargeReason>");
        expect(mx).toContain("<cbc:AllowanceChargeReason>Packing</cbc:AllowanceChargeReason>");
        expect(tag(mx, "ChargeTotalAmount")).not.toBeNull();
        await check((await sell([l(A, 1, 105), l(Z, 2, 40), l(E, 1, 60)], { shippingCharges: 10 })).id);

        // the same bill is the same invoice, whenever the file is made
        expect(tag(await check(messy.id), "UUID")).toBe(tag(mx, "UUID"));

        // credit notes: goods back, and a lower price
        const [ml] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${messy.id} order by line_no limit 1`);
        const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());
        const ret = await createSaleReturnTx(tx as Tx, session, saleReturnSchema.parse({ saleId: messy.id, docDate: day, lines: [{ lineId: ml!.id, quantity: 2 }] }));
        const rx = await check(ret.id);
        expect(rx).toContain("<cbc:ResponseCode>DL8.61.1.D</cbc:ResponseCode>");
        expect(rx).toContain(`<cbc:ID>${tag(mx, "ID")}</cbc:ID>`);
        const low = await createPriceCreditTx(tx as Tx, session, priceCreditSchema.parse({ saleId: messy.id, docDate: day, reason: "price_lower", lines: [{ lineId: ml!.id, amount: 4.44 }] }));
        expect(await check(low.id)).toContain("<cbc:ResponseCode>DL8.61.1.C</cbc:ResponseCode>");
        // a debit note is an invoice that names the bill it adds to
        const more = await createDebitNoteTx(tx as Tx, session, debitNoteSchema.parse({ saleId: messy.id, docDate: day, reason: "price_higher", lines: [{ lineId: ml!.id, amount: 6.3 }] }));
        expect(await check(more.id)).toMatch(/<cbc:InvoiceTypeCode>380<.*<cac:BillingReference>/);

        // abroad: where it went; another currency: the AED amounts; margin scheme: no VAT shown
        const ex = await check((await sell([l(Z, 1, 200)], {}, OMAN)).id);
        expect(ex).toContain("<cbc:ProfileExecutionID>00000001</cbc:ProfileExecutionID>");
        expect(ex).toContain("<cbc:IdentificationCode>OM</cbc:IdentificationCode>");
        const settings = (o: object) => ({ settings: { ...(business.settings as object), uae: { ...uae, ...o } } });
        const usd = await check(messy.id, { currencyCode: "USD", ...settings({ aedRate: "3.6725" }) });
        expect(usd).toContain("<cbc:CalculationRate>3.6725</cbc:CalculationRate>");
        const noRate = (await pintAeOfTx(tx as Tx, { ...business, currencyCode: "USD" } as PintAeBusiness, messy.id))!;
        expect(noRate.problems.join()).toMatch(/rate from USD to AED/);
        await check(messy.id, settings({ marginScheme: true }), false);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60_000);
});
