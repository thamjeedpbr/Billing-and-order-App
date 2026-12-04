import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { moneyReturnSchema, moneyReturnTx } from "../src/lib/services/settle-post";
import { createDebitNoteTx, createPriceCreditTx, debitNoteSchema, noteSheet, notesOfBill, priceCreditSchema, spread } from "../src/lib/services/notes-post";
import { MISSING_SQL } from "../src/lib/services/zatca";
import { mergeSalesTx } from "../src/lib/services/sale-merge-post";
import { seedTaxPreset } from "../src/lib/services/seed-defaults";
import { seal } from "../src/lib/db/secret-box";
import { countryByCode } from "../src/lib/countries";
import { newPrivateKey, keyToHex } from "../src/lib/zatca/csr";
import { FIRST_PIH } from "../src/lib/zatca/ubl";
import { testCertificate } from "./zatca-fixtures";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * ZATCA Phase B, part 1 (docs/36, docs/mockups/zatca-phase-b.html): "Lower the price" (credit note, price only, 381)
 * and "Charge more" (debit note, DBN-, 383) on a signed bill. The DB part is one rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("spreading a whole-bill amount", () => {
  it("splits by what is left, the last line takes the rounding, and refuses more than is left", () => {
    const parts = spread(new Decimal(10), [{ id: 1, left: new Decimal(30) }, { id: 2, left: new Decimal(0) }, { id: 3, left: new Decimal(60) }]);
    expect(parts.map((p) => [p.lineId, p.amount.toFixed(2)])).toEqual([[1, "3.33"], [3, "6.67"]]);
    expect(() => spread(new Decimal(91), [{ id: 1, left: new Decimal(90) }])).toThrow(/At most 90.00/);
  });
});

run("ZATCA Phase B notes over saved bills", () => {
  it("lowers the price and charges more on a signed bill, each signed as 381 / 383 against it", async () => {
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
        await tx.insert(schema.zatcaUnits).values({ businessId: bid, env: "simulation", commonName: "POS-B", serialNumber: "1-Q|2-POS|3-B", orgUnit: "Main", privateKey: await seal(keyToHex(key)),
          productionToken: "dG9rZW4=", productionSecret: await seal("s3cret"), certificate: testCertificate(key), status: "active", lastHash: FIRST_PIH });

        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [vat15] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'VAT 15%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const product = async (sku: string, price: number) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, tax_category_id) values (${bid}, ${"Item " + sku}, ${sku}, ${pcs!.id}, false, ${vat15!.id}) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, ${sku}, ${price}) returning id`);
          return Number(v!.id);
        };
        const vA = await product("T-ZB-1", 115), vB = await product("T-ZB-2", 230);
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, entity_type, display_name, mobile, gst_type) values (${bid}, 'customer', 'individual', 'Sara Ahmed', '500000004', 'unregistered') returning id`);
        const C = Number(cust!.id);
        // a simplified bill: 2 × 115 + 1 × 230 = 460 incl. VAT, paid 460 in cash
        const S = (await tx.transaction(async (sp) => saveSaleTx(sp as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId: C, locationId: L, docDate: null,
          lines: [{ variationId: vA, quantity: 2, unitPrice: 115, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }, { variationId: vB, quantity: 1, unitPrice: 230, priceMode: "inclusive", taxCategoryId: Number(vat15!.id) }],
          payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 460 }] })))).id;
        const [sDoc] = await tx.execute<{ doc_no: string }>(sql`select doc_no from documents where id = ${S}`);
        const sheet = (await noteSheet(tx as never, bid, S))!;
        expect(sheet.map((l) => [l.total, l.left, l.taxRate])).toEqual([["230.00", "230.00", 15], ["230.00", "230.00", 15]]);
        const [lA, lB] = sheet;
        const zdoc = async (id: number) => (await tx.execute<{ icv: number; xml: string }>(sql`select icv::int, xml from zatca_documents where document_id = ${id}`))[0];
        const doc = async (id: number) => (await tx.execute<{ doc_no: string; type: string; sub_type: string | null; grand_total: string; tax_total: string; paid_total: string; meta: Record<string, unknown> }>(sql`
          select doc_no, type, sub_type, grand_total::text, tax_amount::text as tax_total, paid_total::text, meta from documents where id = ${id}`))[0]!;
        const day = "2026-12-04";
        const sp = <T,>(f: (t: Tx) => Promise<T>) => tx.transaction(async (x) => f(x as Tx));

        // 1. lower the price by item: 23 off line A, kept as credit — a 381 against the bill with the reason, VAT 3, no stock
        const c1 = await sp((t) => createPriceCreditTx(t, session, priceCreditSchema.parse({ saleId: S, docDate: day, reason: "damaged_kept", lines: [{ lineId: lA!.id, amount: 23 }], settle: "credit" })));
        expect(Number(c1.total)).toBe(23);
        const d1 = await doc(c1.id);
        expect([d1.type, d1.tax_total, d1.meta.priceOnly]).toEqual(["sale_return", "3.0000", true]);
        const z1 = (await zdoc(c1.id))!;
        expect(z1.xml).toContain(">381</cbc:InvoiceTypeCode>");
        expect(z1.xml).toContain(`<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>Invoice Number: ${sDoc!.doc_no};`);
        expect(z1.xml).toContain("<cbc:InstructionNote>Damaged, customer kept it</cbc:InstructionNote>");
        const [line1] = await tx.execute<{ quantity: string; source_line_id: number }>(sql`select quantity::text, source_line_id from document_lines where document_id = ${c1.id}`);
        expect([line1!.quantity, Number(line1!.source_line_id)]).toEqual(["1.0000", lA!.id]);
        const [ret] = await tx.execute<{ q: string }>(sql`select quantity_returned::text as q from document_lines where id = ${lA!.id}`);
        expect(ret!.q).toBe("0.0000");
        expect((await noteSheet(tx as never, bid, S))!.map((l) => l.left)).toEqual(["207.00", "230.00"]);

        // 2. caps: no more than what is left of a line, nor of the whole bill
        await expect(sp((t) => createPriceCreditTx(t, session, priceCreditSchema.parse({ saleId: S, docDate: day, reason: "discount", lines: [{ lineId: lA!.id, amount: 207.01 }] })))).rejects.toThrow(/at most 207.00 is left/);
        await expect(sp((t) => createPriceCreditTx(t, session, priceCreditSchema.parse({ saleId: S, docDate: day, reason: "discount", mode: "whole", wholeAmount: 437.01 })))).rejects.toThrow(/At most 437.00/);
        await expect(sp((t) => createPriceCreditTx(t, session, priceCreditSchema.parse({ saleId: S, docDate: day, reason: "other", reasonText: " ", lines: [{ lineId: lA!.id, amount: 1 }] })))).rejects.toThrow(/Type the reason/);

        // 3. whole bill, money back now: 43.70 spread 207 : 230, refunded in cash (no more than was received)
        const c2 = await sp((t) => createPriceCreditTx(t, session, priceCreditSchema.parse({ saleId: S, docDate: day, reason: "price_lower", mode: "whole", wholeAmount: 43.7, settle: "refund", paymentMethodId: Number(cash!.id) })));
        const parts = await tx.execute<{ line_total: string }>(sql`select line_total::text from document_lines where document_id = ${c2.id} order by line_no`);
        expect(parts.map((p) => p.line_total)).toEqual(["20.7000", "23.0000"]);
        expect((await doc(c2.id)).paid_total).toBe("43.7000");
        expect((await zdoc(c2.id))!.icv).toBe((await zdoc(c1.id))!.icv + 1);

        // 4. charge more: a debit note DBN-, a sale of its own on the customer's balance, signed as 383 against the bill
        const n1 = await sp((t) => createDebitNoteTx(t, session, debitNoteSchema.parse({ saleId: S, docDate: day, reason: "extra_charge", lines: [{ lineId: lB!.id, amount: 57.5, description: "Delivery to Jeddah" }] })));
        const dn = await doc(n1.id);
        expect(dn.doc_no).toMatch(/^DBN-/);
        expect([dn.type, dn.sub_type, dn.grand_total, dn.tax_total, dn.paid_total]).toEqual(["sale", "debit", "57.5000", "7.5000", "0.0000"]);
        const zn = (await zdoc(n1.id))!;
        expect(zn.xml).toContain(">383</cbc:InvoiceTypeCode>");
        expect(zn.xml).toContain(`Invoice Number: ${sDoc!.doc_no};`);
        expect(zn.xml).toContain("<cbc:InstructionNote>Extra charge</cbc:InstructionNote>");
        expect(zn.xml).toContain("Delivery to Jeddah");
        // what is left of line B grows by the debit
        expect((await noteSheet(tx as never, bid, S))!.map((l) => l.left)).toEqual(["186.30", "264.50"]);
        // paid now
        const n2 = await sp((t) => createDebitNoteTx(t, session, debitNoteSchema.parse({ saleId: S, docDate: day, reason: "price_higher", lines: [{ lineId: lA!.id, amount: 11.5 }], settle: "pay", paymentMethodId: Number(cash!.id) })));
        expect((await doc(n2.id)).paid_total).toBe("11.5000");

        // 5. the bill lists its notes; a debit note takes no notes or returns of its own
        expect((await notesOfBill(tx as never, bid, S)).map((n) => n.kind)).toEqual(["price", "price", "debit", "debit"]);
        expect(await noteSheet(tx as never, bid, n1.id)).toBeNull();
        await expect(sp((t) => createDebitNoteTx(t, session, debitNoteSchema.parse({ saleId: n1.id, docDate: day, reason: "extra_charge", lines: [{ lineId: lB!.id, amount: 1 }] })))).rejects.toThrow(/This is a debit note/);
        await expect(sp((t) => createSaleReturnTx(t, session, saleReturnSchema.parse({ saleId: n1.id, docDate: day, lines: [] })))).rejects.toThrow();
        // neither the bill (it has notes) nor a debit note can be merged into another bill
        await expect(sp((t) => mergeSalesTx(t, session, S, [n1.id], true))).rejects.toThrow(/A debit note|credit \/ debit notes/);

        // 6. a money-only credit note can't be made with Phase 2 on; old ones aren't counted as missing from ZATCA
        await expect(sp((t) => moneyReturnTx(t, session, moneyReturnSchema.parse({ contactId: C, side: "customer", amount: 10, docDate: day, note: "goodwill" })))).rejects.toThrow(/must name the bill/);
        const [old] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, type, status, doc_no, contact_id, location_id, doc_date, finalised_at, grand_total, meta, created_by)
          values (gen_random_uuid()::text, ${bid}, 'sale_return', 'final', 'T-OLD-1', ${C}, ${L}, now(), now(), 10, '{"moneyOnly": true}'::jsonb, ${userRow.id}) returning id`);
        const missing = await tx.execute<{ id: number }>(sql`select d.id from documents d where ${MISSING_SQL(bid)}`);
        expect(missing.map((m) => Number(m.id))).not.toContain(Number(old!.id));
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
