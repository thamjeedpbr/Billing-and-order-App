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
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { buyerKind, paymentMeansCode, zatcaPrintable, zatcaResign, zatcaSubmitOne } from "../src/lib/services/zatca";
import { zatcaBillDetail, zatcaChainCheck } from "../src/lib/services/zatca-monitor";
import { seal } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { newPrivateKey, keyToHex } from "../src/lib/zatca/csr";
import { FIRST_PIH, invoiceXml } from "../src/lib/zatca/ubl";
import { contactSchema } from "../src/lib/validation/contacts";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * ZATCA Phase A (docs/36): buyer kinds, payment means, SAR rate, the pre-flight check, fix-and-sign-again with its
 * history and chain, and reporting when clearance is switched off (HTTP 303). The DB part is one rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("ZATCA buyer kinds and payment means", () => {
  const c = (o: Partial<Parameters<typeof buyerKind>[0] & object>) => ({ isDefault: false, entityType: "individual", taxNumber: null, gstType: "unregistered", buyerIdScheme: null, buyerId: null, ...o });
  it("decides standard / simplified / export", () => {
    expect(buyerKind(c({ taxNumber: "310122393500003" })).kind).toBe("standard");
    expect(buyerKind(c({ taxNumber: "310122393500003" }), "0100").kind).toBe("simplified"); // the unit can't issue standard
    expect(buyerKind(c({ entityType: "business", buyerIdScheme: "CRN", buyerId: "1010101010" }))).toMatchObject({ kind: "standard", export: false, otherId: { scheme: "CRN", value: "1010101010" } });
    expect(buyerKind(c({ entityType: "individual", buyerIdScheme: "NAT", buyerId: "1000000001" })).kind).toBe("simplified");
    expect(buyerKind(c({ gstType: "export" }))).toMatchObject({ kind: "standard", export: true });
    expect(buyerKind(c({ isDefault: true, taxNumber: "310122393500003" })).kind).toBe("simplified");
    expect(buyerKind(null).kind).toBe("simplified");
  });
  it("maps payment methods to UNTDID 4461", () => {
    expect(paymentMeansCode({ code: "cash", kind: "cash", isCash: true })).toBe("10");
    expect(paymentMeansCode({ code: "card", kind: "card" })).toBe("48");
    expect(paymentMeansCode({ code: "bank_transfer", kind: "bank" })).toBe("42");
    expect(paymentMeansCode({ code: "cheque", kind: "cheque" })).toBe("20");
    expect(paymentMeansCode(null)).toBe("30");
    expect(paymentMeansCode({ code: "upi", kind: "upi" })).toBe("1");
  });
  it("writes the export flag, the additional number and the SAR tax total", () => {
    const base = { kind: "standard" as const, type: "invoice" as const, id: "X-1", uuid: "00000000-0000-4000-8000-000000000000", issueDate: "2026-12-04", issueTime: "10:00:00", icv: 1, pih: FIRST_PIH,
      seller: { name: "S", vatNumber: "399999999900003", address: { street: "a", building: "1234", district: "d", city: "c", postalZone: "12345" } },
      lines: [{ name: "x", quantity: 1, price: 100, cat: "S" as const, rate: 15 }] };
    const ex = invoiceXml({ ...base, currency: "SAR", export: true, buyer: { name: "B", address: { street: "s", building: "2322", plot: "8228", district: "d", city: "c", postalZone: "23333" } } });
    expect(ex).toContain('<cbc:InvoiceTypeCode name="0100100">388</cbc:InvoiceTypeCode>');
    expect(ex).toContain("<cbc:BuildingNumber>2322</cbc:BuildingNumber><cbc:PlotIdentification>8228</cbc:PlotIdentification>");
    const usd = invoiceXml({ ...base, kind: "simplified", currency: "USD", sarRate: "3.75" });
    expect(usd).toContain('<cac:TaxTotal><cbc:TaxAmount currencyID="SAR">56.25</cbc:TaxAmount></cac:TaxTotal>');
    expect(usd).toContain('<cbc:TaxAmount currencyID="USD">15.00</cbc:TaxAmount>');
  });
  it("checks the buyer ID on the customer form", () => {
    const base = { kind: "customer", entityType: "business", businessName: "Al-Noor", mobile: "500000001", billing: {}, shipping: {} };
    expect(contactSchema.safeParse({ ...base, buyerIdScheme: "CRN", buyerId: "12" }).success).toBe(false);
    expect(contactSchema.safeParse({ ...base, buyerIdScheme: "CRN", buyerId: "1010101010" }).success).toBe(true);
    expect(contactSchema.safeParse({ ...base, billing: { buildingNo: "12" } }).success).toBe(false);
  });
});

run("ZATCA Phase A over saved bills", () => {
  it("stops bills ZATCA would reject, signs a rejected bill again, reports when clearance is off", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const realFetch = globalThis.fetch;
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
        const U = (await tx.insert(schema.zatcaUnits).values({ businessId: bid, env: "simulation", commonName: "POS-A", serialNumber: "1-Q|2-POS|3-A", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
          productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), status: "active", lastHash: FIRST_PIH }).returning({ id: schema.zatcaUnits.id }))[0]!.id;

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [card] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'card' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Charger', 'T-ZA-1', ${pcs!.id}, false, ${vat15!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ZA-1', 115) returning id`);
        const contact = async (name: string, o: { entity?: string; vat?: string | null; gst?: string; scheme?: string | null; id?: string | null }) => Number((await tx.execute<{ id: number }>(sql`
          insert into contacts (business_id, kind, entity_type, display_name, mobile, tax_number, gst_type, buyer_id_scheme, buyer_id)
          values (${bid}, 'customer', ${o.entity ?? "business"}, ${name}, '500000003', ${o.vat ?? null}, ${o.gst ?? "unregistered"}, ${o.scheme ?? null}, ${o.id ?? null}) returning id`))[0]!.id);
        const address = (cid: number, a: { building?: string | null; district?: string | null; plot?: string | null; country?: string | null }) => tx.execute(sql`
          insert into contact_addresses (contact_id, label, line_1, building_no, district, additional_no, city, zip_code, country, is_default_billing)
          values (${cid}, 'Billing', 'Prince Sultan', ${a.building ?? null}, ${a.district ?? null}, ${a.plot ?? null}, 'Riyadh', '23333', ${a.country ?? null}, true)`);
        const sell = (contactId: number) => tx.transaction(async (sp) => saveSaleTx(sp as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId, locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 115, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }], payments: [{ paymentMethodId: Number(card!.id), accountId: null, amount: 115 }] })));
        const zdoc = async (id: number) => (await tx.execute<{ kind: string; icv: number; uuid: string; xml: string; status: string; qr: string }>(sql`select kind, icv::int, uuid::text, xml, status, qr from zatca_documents where document_id = ${id}`))[0];

        // 1. pre-flight: a CR-only business with no building number / district is stopped, nothing signed or saved
        const noor = await contact("Al-Noor Trading", { scheme: "CRN", id: "1010101010" });
        await address(noor, { building: null, district: null });
        await expect(sell(noor)).rejects.toMatchObject({ code: "ZATCA", message: expect.stringMatching(/Al-Noor Trading gets a B2B tax invoice.*building number \(4 digits\), district/) });
        // 2. fixed: standard with the CR as buyer ID, the additional number, paid by card (48)
        await tx.execute(sql`update contact_addresses set building_no = '2322', district = 'Al-Murabba', additional_no = '8228' where contact_id = ${noor}`);
        const s1 = (await sell(noor)).id;
        const z1 = (await zdoc(s1))!;
        expect([z1.kind, z1.icv]).toEqual(["standard", 1]);
        expect(z1.xml).toContain('<cac:PartyIdentification><cbc:ID schemeID="CRN">1010101010</cbc:ID></cac:PartyIdentification>');
        expect(z1.xml).toContain("<cbc:PlotIdentification>8228</cbc:PlotIdentification>");
        expect(z1.xml).toContain("<cbc:PaymentMeansCode>48</cbc:PaymentMeansCode>");

        // 3. export: needs a country and an ID; then a standard export invoice
        const dubai = await contact("Dubai Buyer LLC", { gst: "export" });
        await address(dubai, { country: null });
        await expect(sell(dubai)).rejects.toThrow(/country \(the customer is marked abroad\).*other ID/);
        await tx.execute(sql`update contact_addresses set country = 'AE' where contact_id = ${dubai}`);
        await tx.execute(sql`update contacts set buyer_id_scheme = 'OTH', buyer_id = 'DXB-778812' where id = ${dubai}`);
        const s2 = (await sell(dubai)).id;
        expect((await zdoc(s2))!.xml).toContain('<cbc:InvoiceTypeCode name="0100100">388</cbc:InvoiceTypeCode>');
        expect((await zdoc(s2))!.xml).toContain("<cbc:IdentificationCode>AE</cbc:IdentificationCode>");

        // 4. ZATCA rejects s1; "Fix and sign again" re-signs it as counter 3 and sends it; history and chain keep counter 1
        let reply: () => Response = () => Response.json({ clearanceStatus: "NOT_CLEARED", validationResults: { status: "ERROR", errorMessages: [{ code: "BR-KSA-63", message: "buyer address" }], warningMessages: [] } }, { status: 400 });
        const urls: string[] = [];
        globalThis.fetch = (async (u: string) => { urls.push(String(u)); return reply(); }) as typeof fetch;
        await zatcaSubmitOne(s1, bid);
        expect((await zdoc(s1))!.status).toBe("rejected");
        const old = (await zdoc(s1))!;
        reply = () => Response.json({ clearanceStatus: "CLEARED", clearedInvoice: btoa("<Invoice>cleared</Invoice>"), validationResults: { status: "PASS", errorMessages: [], warningMessages: [] } });
        const r = await zatcaResign(bid, s1, userRow.id);
        expect(r.status).toBe("cleared");
        const z1b = (await zdoc(s1))!;
        expect([z1b.icv, z1b.status]).toEqual([3, "cleared"]);
        expect(z1b.uuid).not.toBe(old.uuid);
        const [ver] = await tx.execute<{ icv: number; uuid: string; status: string }>(sql`select icv::int, uuid::text, status from zatca_versions where document_id = ${s1}`);
        expect(ver).toMatchObject({ icv: 1, uuid: old.uuid, status: "rejected" });
        expect(await zatcaChainCheck(bid, U)).toMatchObject({ ok: true, bills: 3 });
        const det = await zatcaBillDetail(bid, s1);
        expect(det.history.map((x) => x.what)).toEqual([
          "Signed · POS-A counter 1", "Sent (clearance) · 0.0 s", "Signed again — counter 1 replaced", "Signed again · POS-A counter 3", "Sent (clearance) · 0.0 s",
        ].map((w) => expect.stringContaining(w.replace(/ · 0\.0 s$/, ""))));
        expect(det.history[1]).toMatchObject({ http: 400, said: "rejected · BR-KSA-63" });
        // a bill that isn't rejected can't be signed again
        await expect(zatcaResign(bid, s1, userRow.id)).rejects.toThrow(/Only a bill ZATCA rejected/);

        // 5. clearance switched off (303): the standard invoice is reported instead, and prints its own QR
        const shop = await contact("Riyadh Shop Co", { vat: "311111111100003" });
        await address(shop, { building: "1111", district: "Al Malaz" });
        const s3 = (await sell(shop)).id;
        urls.length = 0;
        reply = () => urls.length === 1 ? new Response(null, { status: 303 }) : Response.json({ reportingStatus: "REPORTED", validationResults: { status: "PASS", errorMessages: [], warningMessages: [] } });
        await zatcaSubmitOne(s3, bid);
        expect(urls.map((u) => u.replace(/.*\/invoices\//, ""))).toEqual(["clearance/single", "reporting/single"]);
        const z3 = (await zdoc(s3))!;
        expect(z3.status).toBe("reported");
        expect(zatcaPrintable({ kind: "standard", qr: z3.qr, clearedXml: null, status: z3.status })).toEqual({ qr: z3.qr, pending: null });
        const modes = await tx.execute<{ mode: string; http: number }>(sql`select mode, http from zatca_attempts where document_id = ${s3} order by id`);
        expect(modes.map((m) => [m.mode, m.http])).toEqual([["clearance", 303], ["reporting (clearance off)", 200]]);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      globalThis.fetch = realFetch;
      await client.end();
    }
  }, 60_000);
});
