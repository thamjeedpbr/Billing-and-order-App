import "../src/lib/env/load";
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
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { seal } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { newPrivateKey, keyToHex } from "../src/lib/zatca/csr";
import { FIRST_PIH, invoiceXml, type ZatcaInvoice } from "../src/lib/zatca/ubl";
import { noteWho, signedFacts } from "../src/lib/zatca/parent";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** docs/36 C10: a credit / debit note is the kind of invoice its bill was signed as, to the same buyer IDs. */
const base: ZatcaInvoice = {
  kind: "standard", type: "invoice", id: "INV-1", uuid: "3cf5ee18-ee25-44ea-a444-2c37ba7f28be", issueDate: "2026-12-01", issueTime: "10:00:00", currency: "SAR", icv: 1, pih: FIRST_PIH,
  seller: { name: "Shop", vatNumber: "310122393500003", address: { street: "King Fahd", building: "1234", district: "Olaya", city: "Riyadh", postalZone: "12345" } },
  buyer: { name: "Acme & Sons", vatNumber: "300000000000003", otherId: { scheme: "CRN", value: "1010101010" }, address: { street: "Tahlia", building: "5678", district: "Andalus", city: "Jeddah", postalZone: "23326" } },
  deliveryDate: "2026-12-01", lines: [{ name: "Item", quantity: 1, price: 100, cat: "S", rate: 15 }],
};
const today = { kind: "simplified" as const, export: false, vat: null, otherId: null };

describe("what a bill was signed as", () => {
  it("reads kind, export and the buyer's IDs back from the signed XML", () => {
    expect(signedFacts(invoiceXml(base))).toEqual({ kind: "standard", export: false, vat: "300000000000003", otherId: { scheme: "CRN", value: "1010101010" } });
    expect(signedFacts(invoiceXml({ ...base, export: true, buyer: { name: "Abroad Co", otherId: { scheme: "OTH", value: "LIC-9" } } }))).toEqual({ kind: "standard", export: true, vat: null, otherId: { scheme: "OTH", value: "LIC-9" } });
    expect(signedFacts(invoiceXml({ ...base, kind: "simplified", buyer: null, deliveryDate: null }))).toMatchObject({ kind: "simplified", vat: null, otherId: null });
    expect(signedFacts(null)).toBeNull();
    expect(signedFacts("<Invoice/>")).toBeNull();
  });

  it("a note follows its bill, not the customer's record today", () => {
    const b2b = signedFacts(invoiceXml(base));
    // the customer lost the VAT number since: still a standard note to the same VAT number
    expect(noteWho(today, b2b)).toEqual({ kind: "standard", export: false, vat: "300000000000003", otherId: { scheme: "CRN", value: "1010101010" }, blocked: null });
    // a B2C bill whose customer has a VAT number now: still simplified
    const b2c = signedFacts(invoiceXml({ ...base, kind: "simplified", buyer: null, deliveryDate: null }));
    expect(noteWho({ kind: "standard", export: false, vat: "300000000000003", otherId: null }, b2c)).toMatchObject({ kind: "simplified", export: false, blocked: null });
    // a bill ZATCA never had: the customer's record decides, as for a bill
    expect(noteWho(today, null)).toEqual({ ...today, blocked: null });
    // a device that can't issue the bill's kind can't sign the note
    expect(noteWho(today, b2b, "0100").blocked).toMatch(/B2B .* B2C only/);
    expect(noteWho(today, b2c, "1000").blocked).toMatch(/B2C .* B2B only/);
  });
});

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("credit notes keep their bill's kind (DB)", () => {
  it("a return on a B2B bill stays B2B after the customer's VAT number is removed, and a B2C one stays B2C", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const SA = countryByCode("SA")!.id;
        const zatca = { phase2: true, crn: "1010010000", street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345", additional: "", industry: "Retail" };
        await tx.execute(sql`update businesses set country_id = ${SA}, tax_number_1 = '310122393500003', tax_label_1 = 'VAT no.', time_zone = 'Asia/Riyadh', currency_code = 'SAR',
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" }, zatca })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        await tx.execute(sql`update zatca_units set status = 'retired' where business_id = ${bid}`);
        const key = newPrivateKey();
        await tx.insert(schema.zatcaUnits).values({ businessId: bid, env: "simulation", commonName: "POS-K", serialNumber: "1-Q|2-POS|3-K", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
          productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), status: "active", lastHash: FIRST_PIH });

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Item NK', 'T-NK-1', ${pcs!.id}, false, ${vat15!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-NK-1', 115) returning id`);
        const V = Number(v!.id);
        const customer = async (name: string, vat: string | null, entity: string) => {
          const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, entity_type, display_name, mobile, gst_type, tax_number) values (${bid}, 'customer', ${entity}, ${name}, '500000077', 'unregistered', ${vat}) returning id`);
          await tx.execute(sql`insert into contact_addresses (contact_id, label, line_1, building_no, district, city, zip_code, is_default_billing) values (${c!.id}, 'Billing', 'Tahlia St', '5678', 'Al Andalus', 'Jeddah', '23326', true)`);
          return Number(c!.id);
        };
        const sell = async (C: number) => (await tx.transaction(async (sp) => saveSaleTx(sp as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId: C, locationId: L, docDate: null,
          lines: [{ variationId: V, quantity: 2, unitPrice: 115, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }],
          payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 230 }] })))).id;
        const giveBack = async (S: number) => {
          const [line] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${S} order by line_no limit 1`);
          return (await tx.transaction(async (sp) => createSaleReturnTx(sp as Tx, session, saleReturnSchema.parse({ saleId: S, docDate: "2026-12-07", notes: "Faulty", lines: [{ lineId: Number(line!.id), quantity: 1 }] })))).id;
        };
        const zdoc = async (id: number) => (await tx.execute<{ kind: string; doc_type: string; xml: string }>(sql`select kind, doc_type, xml from zatca_documents where document_id = ${id}`))[0]!;

        // B2B bill; then the customer's VAT number is removed and they become an individual
        const acme = await customer("Acme Trading", "300000000000003", "business");
        const S1 = await sell(acme);
        expect((await zdoc(S1)).kind).toBe("standard");
        await tx.execute(sql`update contacts set tax_number = null, entity_type = 'individual' where id = ${acme}`);
        await tx.execute(sql`update documents set doc_date = '2026-11-20 10:00+03' where id = ${S1}`);  // the bill was weeks before the return
        const r1 = await zdoc(await giveBack(S1));
        expect([r1.kind, r1.doc_type]).toEqual(["standard", "credit"]);
        expect(r1.xml).toContain('<cbc:InvoiceTypeCode name="0100000">381</cbc:InvoiceTypeCode>');
        expect(r1.xml).toContain("<cbc:CompanyID>300000000000003</cbc:CompanyID>");
        // KSA-5 on the note is the bill's supply date
        const [s1] = await tx.execute<{ d: string }>(sql`select to_char(doc_date at time zone 'Asia/Riyadh', 'YYYY-MM-DD') as d from documents where id = ${S1}`);
        expect(r1.xml).toContain(`<cbc:ActualDeliveryDate>${s1!.d}</cbc:ActualDeliveryDate>`);

        // B2C bill; then the customer gets a VAT number
        const sara = await customer("Sara Ahmed", null, "individual");
        const S2 = await sell(sara);
        expect((await zdoc(S2)).kind).toBe("simplified");
        await tx.execute(sql`update contacts set tax_number = '300000000000003', entity_type = 'business' where id = ${sara}`);
        const r2 = await zdoc(await giveBack(S2));
        expect([r2.kind, r2.doc_type]).toEqual(["simplified", "credit"]);
        expect(r2.xml).toContain('<cbc:InvoiceTypeCode name="0200000">381</cbc:InvoiceTypeCode>');
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
