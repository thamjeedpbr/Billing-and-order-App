import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema, cancelSaleTx } from "../src/lib/services/sale-post";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { saleReceiptText } from "../src/lib/services/sale-receipt";
import { zatcaPhase2On, zatcaSubmitJob, ZATCA_JOB } from "../src/lib/services/zatca";
import { seal } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { qrLine } from "../src/lib/print/escpos";
import { newPrivateKey, keyToHex, verifyBytes } from "../src/lib/zatca/csr";
import { FIRST_PIH } from "../src/lib/zatca/ubl";
import { readTlv } from "../src/lib/zatca/sign";
import { unb64 } from "../src/lib/zatca/der";
import { localDate } from "../src/lib/reports/range";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * ZATCA Phase 2 over saved bills (docs/modules/tax-and-invoice-templates.md §ZATCA): a Saudi business with an active
 * EGS unit (a self-signed certificate standing in for the CSID) signs every final bill and credit note in its chain,
 * prints the Phase 2 QR, refuses to edit or cancel a signed bill, and the job reports / clears with ZATCA (fetch mocked).
 * One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("ZATCA Phase 2 over saved bills", () => {
  it("signs, chains, prints, blocks edits and submits", async () => {
    process.env.DB_CRED_KEY ||= btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const realFetch = globalThis.fetch;
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const SA = countryByCode("SA")!.id, VATNO = "310122393500003";
        const zatca = { phase2: true, crn: "1010010000", street: "King Fahd Road", building: "1234", district: "Al Olaya", city: "Riyadh", postalZone: "12345", additional: "", industry: "Retail" };
        await tx.execute(sql`update businesses set country_id = ${SA}, tax_number_1 = ${VATNO}, tax_label_1 = 'VAT no.', time_zone = 'Asia/Riyadh', currency_code = 'SAR',
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ tax: { system: "vat" }, zatca })}::jsonb where id = ${bid}`);
        await seedTaxPreset(tx as never, bid);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        expect(zatcaPhase2On(business)).toBe(true);
        // the same switch in India does nothing: ZATCA is Saudi only
        expect(zatcaPhase2On({ countryId: countryByCode("IN")!.id, settings: { zatca: { phase2: true } } })).toBe(false);

        const key = newPrivateKey();
        await tx.insert(schema.zatcaUnits).values({ businessId: bid, env: "simulation", commonName: "POS-1", serialNumber: "1-Q|2-POS|3-1", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
          productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), status: "active" });

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Charger', 'T-Z-1', ${pcs!.id}, false, ${vat15!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-Z-1', 115) returning id`);
        const V = Number(v!.id);
        const contact = async (name: string, taxNumber: string | null) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, tax_number, gst_type) values (${bid}, 'customer', ${name}, '500000002', ${taxNumber}, 'unregistered') returning id`))[0]!.id);
        const walkIn = await contact("Walk-in Riyadh", null);
        const b2b = await contact("Jeddah Traders", "311111111100003");
        // a B2B buyer needs a national address (docs/36 C2), or the bill is stopped before it is saved
        await tx.execute(sql`insert into contact_addresses (contact_id, label, line_1, building_no, district, city, zip_code, is_default_billing) values (${b2b}, 'Billing', 'Tahlia St', '5678', 'Al Andalus', 'Jeddah', '23326', true)`);
        const sell = (contactId: number, qty: number) => saveSaleTx(tx as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId, locationId: L, docDate: null,
          lines: [{ variationId: V, quantity: qty, unitPrice: 115, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 115 * qty }] }));
        type Z = { document_id: number; kind: string; doc_type: string; icv: number; pih: string; hash: string; qr: string; xml: string; status: string };
        const zdoc = async (id: number) => (await tx.execute<Z>(sql`select document_id, kind, doc_type, icv::int, pih, hash, qr, xml, status from zatca_documents where document_id = ${id}`))[0]!;

        // 1. a B2C bill: simplified, the first in the chain
        const s1 = await sell(walkIn, 2);
        const z1 = await zdoc(s1.id);
        expect([z1.kind, z1.doc_type, z1.icv, z1.pih, z1.status]).toEqual(["simplified", "invoice", 1, FIRST_PIH, "pending"]);
        expect(z1.xml).toContain('<cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>');
        expect(z1.xml).toContain("<cbc:TaxInclusiveAmount currencyID=\"SAR\">230.00</cbc:TaxInclusiveAmount>");
        const f1 = readTlv(z1.qr);
        expect(new TextDecoder().decode(f1[1])).toBe(VATNO);
        expect(new TextDecoder().decode(f1[3])).toBe("230.00");
        expect(f1).toHaveLength(9);
        expect(verifyBytes(new TextDecoder().decode(f1[6]), unb64(z1.hash), secp256k1.getPublicKey(key, false))).toBe(true);
        // the receipt prints the signed QR, not the Phase 1 one
        const text = (await saleReceiptText(tx as Tx, bid, s1.id))!;
        expect(text.split("\n")).toContain(qrLine(z1.qr));

        // 2. a B2B bill (buyer with a Saudi VAT number): standard, chained to the first
        const s2 = await sell(b2b, 1);
        const z2 = await zdoc(s2.id);
        expect([z2.kind, z2.icv, z2.pih]).toEqual(["standard", 2, z1.hash]);
        expect(z2.xml).toContain("<cbc:CompanyID>311111111100003</cbc:CompanyID>");
        expect(readTlv(z2.qr)).toHaveLength(8);

        // 3. a signed bill can't be cancelled — it takes a credit note
        await expect(tx.transaction(async (sp) => cancelSaleTx(sp as Tx, session, s1.id, null, "refund"))).rejects.toThrow(/signed for ZATCA/);
        const [line] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${s1.id}`);
        const ret = await createSaleReturnTx(tx as Tx, session, saleReturnSchema.parse({ saleId: s1.id, docDate: localDate(business.timeZone), lines: [{ lineId: Number(line!.id), quantity: 1 }] }));
        const retId = Number((ret as { id: number }).id);
        const z3 = await zdoc(retId);
        expect([z3.kind, z3.doc_type, z3.icv, z3.pih]).toEqual(["simplified", "credit", 3, z2.hash]);
        expect(z3.xml).toContain('<cbc:InvoiceTypeCode name="0200000">381</cbc:InvoiceTypeCode>');
        const [d1] = await tx.execute<{ doc_no: string }>(sql`select doc_no from documents where id = ${s1.id}`);
        expect(z3.xml).toContain(`Invoice Number: ${d1!.doc_no};`);
        const [unit] = await tx.execute<{ icv: number; last_hash: string }>(sql`select icv::int, last_hash from zatca_units where business_id = ${bid} and status = 'active'`);
        expect([unit!.icv, unit!.last_hash]).toEqual([3, z3.hash]);
        const jobs = await tx.execute<{ n: number }>(sql`select count(*)::int as n from jobs where business_id = ${bid} and kind = ${ZATCA_JOB}`);
        expect(jobs[0]!.n).toBe(3);

        // 4. the job: report the B2C bill, clear the B2B one, retry on a 5xx
        const calls: Array<{ url: string; auth: string | null; status: string | null; body: { invoiceHash: string; uuid: string; invoice: string } }> = [];
        let reply: () => Response = () => new Response("{}", { status: 500 });
        globalThis.fetch = (async (u: string, init: RequestInit) => {
          const hd = new Headers(init.headers);
          calls.push({ url: String(u), auth: hd.get("Authorization"), status: hd.get("Clearance-Status"), body: JSON.parse(String(init.body)) });
          return reply();
        }) as typeof fetch;
        const job = (documentId: number) => ({ id: 1, kind: ZATCA_JOB, payload: { documentId }, attempts: 1, maxAttempts: 10 }) as never;

        reply = () => Response.json({ reportingStatus: "REPORTED", validationResults: { status: "PASS", warningMessages: [], errorMessages: [] } });
        await zatcaSubmitJob(job(s1.id));
        expect(calls[0]!.url).toBe("https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation/invoices/reporting/single");
        expect(calls[0]!.auth).toBe(`Basic ${btoa("dG9rZW4=:s3cret")}`);
        expect(calls[0]!.status).toBe("0");
        expect(calls[0]!.body.invoiceHash).toBe(z1.hash);
        expect(new TextDecoder().decode(unb64(calls[0]!.body.invoice))).toBe(z1.xml);
        expect((await zdoc(s1.id)).status).toBe("reported");

        const clearedXml = "<Invoice>مُصدَّق cleared</Invoice>";
        const cleared = btoa(String.fromCharCode(...new TextEncoder().encode(clearedXml)));
        reply = () => Response.json({ clearanceStatus: "CLEARED", clearedInvoice: cleared, validationResults: { status: "WARNING", warningMessages: [{ code: "BR-KSA-08", message: "check the buyer's ID" }], errorMessages: [] } }, { status: 202 });
        await zatcaSubmitJob(job(s2.id));
        expect(calls[1]!.url).toContain("/invoices/clearance/single");
        expect(calls[1]!.status).toBe("1");
        const [c2] = await tx.execute<{ status: string; cleared_xml: string; warnings: string[] }>(sql`select status, cleared_xml, warnings from zatca_documents where document_id = ${s2.id}`);
        expect(c2!.cleared_xml).toBe(clearedXml); // stored decoded, Arabic intact
        expect(c2!.status).toBe("warning");
        expect(c2!.warnings).toEqual(["BR-KSA-08: check the buyer's ID"]);

        reply = () => new Response("down", { status: 503 });
        await expect(zatcaSubmitJob(job(retId))).rejects.toThrow();
        expect((await zdoc(retId)).status).toBe("pending");
        // out of quick tries: not given up — it waits an hour and tries again (the bill stays pending)
        expect(await zatcaSubmitJob({ ...(job(retId) as object), attempts: 10 } as never)).toMatchObject({ done: false });
        expect((await zdoc(retId)).status).toBe("pending");
        // an expired / revoked certificate (401): the bill is not "rejected" — it waits, and the unit says why
        reply = () => new Response("{}", { status: 401 });
        await expect(zatcaSubmitJob(job(retId))).rejects.toThrow();
        expect((await zdoc(retId)).status).toBe("pending");
        const [u401] = await tx.execute<{ e: string }>(sql`select last_error as e from zatca_units where business_id = ${bid} and status = 'active'`);
        expect(u401!.e).toMatch(/certificate/);

        // 5. Phase 2 off: bills keep the Phase 1 QR only
        const off = { ...session, business: { ...session.business!, settings: { ...(business.settings as object), zatca: { ...zatca, phase2: false } } } } as Session;
        const s4 = await saveSaleTx(tx as Tx, off, saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId: walkIn, locationId: L, docDate: null,
          lines: [{ variationId: V, quantity: 1, unitPrice: 115, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 115 }] }));
        expect(await tx.execute(sql`select 1 from zatca_documents where document_id = ${s4.id}`)).toHaveLength(0);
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
