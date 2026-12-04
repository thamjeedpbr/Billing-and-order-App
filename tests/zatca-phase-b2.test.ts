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
import { settleContactSplitTx, splitSchema } from "../src/lib/services/wallet-settle";
import { cancelMoneyVoucherTx } from "../src/lib/services/money-post";
import { advancesLeft, issueAdvanceInvoiceTx, refundAdvancesTx } from "../src/lib/services/advance-post";
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { glSql } from "../src/lib/services/gl";
import { seal } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { newPrivateKey, keyToHex } from "../src/lib/zatca/csr";
import { FIRST_PIH } from "../src/lib/zatca/ubl";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

/**
 * ZATCA Phase B2 (docs/36 §B2): money taken ahead of a bill gets an advance tax invoice (386, ADV-); a bill that uses
 * it deducts it (prepayment line, PrepaidAmount); giving it back or cancelling it makes a credit note against it.
 * One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("ZATCA Phase B2 advance invoices", () => {
  it("invoices an advance, deducts it on the bill, and credits what is given back or cancelled", async () => {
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
        await tx.insert(schema.zatcaUnits).values({ businessId: bid, env: "simulation", commonName: "POS-B2", serialNumber: "1-Q|2-POS|3-B2", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
          productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), status: "active", lastHash: FIRST_PIH });

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const V15 = Number(vat15!.id);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, 'Item B2', 'T-ZB2-1', ${pcs!.id}, false, ${V15}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ZB2-1', 115) returning id`);
        const vA = Number(v!.id);
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, entity_type, display_name, mobile, gst_type) values (${bid}, 'customer', 'individual', 'Omar Ali', '500000005', 'unregistered') returning id`);
        const C = Number(cust!.id);
        const sp = <T,>(f: (t: Tx) => Promise<T>) => tx.transaction(async (x) => f(x as Tx));
        const zdoc = async (id: number) => (await tx.execute<{ doc_type: string; xml: string }>(sql`select doc_type, xml from zatca_documents where document_id = ${id}`))[0];
        const docByNo = async (no: string) => (await tx.execute<{ id: number; type: string; sub_type: string | null; parent_id: number | null; grand_total: string; tax_amount: string; meta: Record<string, unknown> }>(sql`
          select id::int, type, sub_type, parent_id::int, grand_total::text, tax_amount::text, meta from documents where business_id = ${bid} and doc_no = ${no}`))[0]!;
        const receive = (amount: number, s: Session = session) => sp((t) => settleContactSplitTx(t, s, splitSchema.parse({ contactId: C, direction: "in", paidAt: "2026-12-04", note: "Advance for a party order", taxCategoryId: V15,
          lines: [{ paymentMethodId: Number(cash!.id), accountId: null, amount }] })));

        // 1. money received with no open bills: kept as an advance → ADV-…, a 386 for 230 incl. 30 VAT, signed
        const r1 = await receive(230);
        expect(r1.unallocated).toBe("230.00");
        expect(r1.advanceDocNo).toMatch(/^ADV-/);
        const adv = await docByNo(r1.advanceDocNo!);
        expect([adv.type, adv.grand_total, adv.tax_amount]).toEqual(["advance", "230.0000", "30.0000"]);
        const za = (await zdoc(adv.id))!;
        expect(za.doc_type).toBe("advance");
        expect(za.xml).toContain(">386</cbc:InvoiceTypeCode>");
        expect(za.xml).not.toContain("<cac:BillingReference>");
        const [link] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from payments where advance_doc_id = ${adv.id}`);
        expect(link!.n).toBe(1);
        // asking again for the same payment makes nothing (it already has one)
        const [pay] = await tx.execute<{ id: number }>(sql`select id::int from payments where advance_doc_id = ${adv.id}`);
        expect(await sp((t) => issueAdvanceInvoiceTx(t, session, { paymentIds: [Number(pay!.id)] }))).toBeNull();

        // 2. a bill of 115 paid from the wallet: deducts 115 of the advance — prepayment line, PrepaidAmount, nothing payable
        const S = (await sp((t) => saveSaleTx(t, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId: C, locationId: L, docDate: null, walletAmount: 115,
          lines: [{ variationId: vA, quantity: 1, unitPrice: 115, priceMode: "inclusive", taxCategoryId: V15 }], payments: [] })))).id;
        const zs = (await zdoc(S))!;
        expect(zs.xml).toContain(">388</cbc:InvoiceTypeCode>");
        expect(zs.xml).toContain(`<cbc:ID>${r1.advanceDocNo}</cbc:ID>`);
        expect(zs.xml).toContain(">386</cbc:DocumentTypeCode>");
        expect(zs.xml).toMatch(/<cbc:PrepaidAmount currencyID="SAR">115\.00<\/cbc:PrepaidAmount>/);
        expect(zs.xml).toMatch(/<cbc:PayableAmount currencyID="SAR">0\.00<\/cbc:PayableAmount>/);
        expect(zs.xml).toMatch(/<cbc:TaxInclusiveAmount currencyID="SAR">115\.00<\/cbc:TaxInclusiveAmount>/);
        const [sm] = await tx.execute<{ meta: { zatcaPrepaid?: Array<{ id: string; taxable: string; tax: string }> } }>(sql`select meta from documents where id = ${S}`);
        expect(sm!.meta.zatcaPrepaid).toEqual([{ id: r1.advanceDocNo, taxable: "100.00", tax: "15.00", rate: "15.0000", cat: "S" }]);
        expect((await advancesLeft(tx as never, bid, C)).map((a) => a.left.toFixed(2))).toEqual(["115.00"]);
        // the ledger (H2): the advance invoice books its VAT as output tax; the bill's prepaid VAT reverses it, so it is not counted twice
        const glBy = async (srcId: number, note: string) => Object.fromEntries((await tx.execute<{ k: string; v: string }>(sql`
          select case when g.key like 'tax:out:%' then 'tax' when g.key like 'contact:%' then 'contact' else g.key end k, sum(g.amt)::numeric(18,2)::text v
            from ${glSql(bid)} g where g.src_id = ${srcId} and g.note = ${note} group by 1`)).map((r) => [r.k, r.v]));
        expect(await glBy(adv.id, "advance")).toEqual({ tax: "-30.00", contact: "30.00" });
        expect(await glBy(S, "advance used")).toEqual({ tax: "15.00", contact: "-15.00" });

        // 3. 50 given back out of the wallet: a credit note (381) against the advance invoice, 50 incl. 6.52 VAT (stored to 4 places)
        const back = await sp((t) => refundAdvancesTx(t, session, C, 50, "Party smaller"));
        expect(back).toHaveLength(1);
        const cn = await docByNo(back[0]!.docNo!);
        expect([cn.type, cn.sub_type, cn.parent_id, cn.grand_total, cn.tax_amount]).toEqual(["advance", "refund", adv.id, "50.0000", "6.5200"]);
        expect(back[0]!.docNo).toMatch(/^CN-/);
        const zc = (await zdoc(cn.id))!;
        expect(zc.doc_type).toBe("credit");
        expect(zc.xml).toContain(">381</cbc:InvoiceTypeCode>");
        expect(zc.xml).toContain(`<cbc:ID>Invoice Number: ${r1.advanceDocNo};`);
        expect(zc.xml).toContain("<cbc:InstructionNote>Party smaller</cbc:InstructionNote>");
        expect((await advancesLeft(tx as never, bid, C)).map((a) => a.left.toFixed(2))).toEqual(["65.00"]);
        // never more than the advance invoices still hold: 100 asked, 65 credited
        const more = await sp((t) => refundAdvancesTx(t, session, C, 100));
        expect(more.map((m) => m.total)).toEqual(["65.00"]);
        expect(await advancesLeft(tx as never, bid, C)).toEqual([]);

        // 4. a second advance whose receipt is cancelled: the money goes, so does the advance — credit note for all of it
        const r2 = await receive(92);
        const adv2 = await docByNo(r2.advanceDocNo!);
        const [vch] = await tx.execute<{ id: number }>(sql`select id::int from money_vouchers where business_id = ${bid} and doc_no = ${r2.voucherNo}`);
        await sp((t) => cancelMoneyVoucherTx(t, session, Number(vch!.id)));
        const [cn2] = await tx.execute<{ grand_total: string; notes: string }>(sql`select grand_total::text, notes from documents where parent_id = ${adv2.id} and type = 'advance' and sub_type = 'refund'`);
        expect(cn2!.grand_total).toBe("92.0000");
        expect(cn2!.notes).toContain("cancelled");

        // 5. ZATCA Phase 2 off: money kept as an advance makes no advance invoice
        const off = { ...session, business: { ...session.business!, settings: { ...(session.business!.settings as object), zatca: { ...zatca, phase2: false } } } } as Session;
        const r3 = await receive(40, off);
        expect([r3.unallocated, r3.advanceDocNo]).toEqual(["40.00", null]);
        // the credit notes reverse their share of the advance VAT; the whole ledger still nets to zero
        const [cnTax] = await tx.execute<{ v: string }>(sql`select coalesce(sum(g.amt), 0)::numeric(18,2)::text v from ${glSql(bid)} g
          where g.note = 'advance' and g.key like 'tax:out:%' and g.src_id in (select id from documents where business_id = ${bid} and type = 'advance' and sub_type = 'refund')`);
        expect(Number(cnTax!.v)).toBeGreaterThan(0);
        const [net] = await tx.execute<{ v: string }>(sql`select coalesce(sum(g.amt), 0)::numeric(18,2)::text v from ${glSql(bid)} g`);
        expect(net!.v).toBe("0.00");
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
