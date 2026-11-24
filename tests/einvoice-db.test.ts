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
import { countryByCode } from "../src/lib/countries";
import { einvoiceBulkOf, einvoiceDocOf, einvoiceFileOf, einvoiceMetaOf, einvoiceOverview, ewbFileOf, markIrnCancelled, saveEwb, saveIrn, saveTransport } from "../src/lib/services/einvoice";
import { einvoiceProblems } from "../src/lib/gst/einvoice";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * India GST e-invoice and e-way bill over saved bills (docs/modules/tax-and-invoice-templates.md §India e-invoice):
 * a B2B intra-state and an inter-state bill become INV-01 JSON the IRP would take; the IRN comes back, blocks the
 * bill's cancel, and the e-way bill rides on it. A walk-in bill is never an e-invoice. One rolled-back transaction.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

function withCheck(g14: string) {
  const C = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"; let sum = 0;
  for (let i = 0; i < 14; i++) { const p = C.indexOf(g14[i]!) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return g14 + C[(36 - (sum % 36)) % 36];
}

run("India e-invoice over saved bills", () => {
  it("builds the IRP JSON, takes the IRN back, and makes the e-way bill file", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const OURS = withCheck("32ABCDE1234F1Z"), KOCHI = withCheck("32AAACK1234A1Z"), KA = "29AAGCB7383J1Z4";
        const first = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const bid = first.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const einvoice = { enabled: true, aato: "10-500", mode: "portal", ewbEnabled: true, ewbLimit: 50000 };
        await tx.execute(sql`update businesses set country_id = ${countryByCode("IN")!.id}, tax_number_1 = ${OURS}, time_zone = 'Asia/Kolkata',
          settings = coalesce(settings, '{}'::jsonb) || ${JSON.stringify({ einvoice })}::jsonb where id = ${bid}`);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        await tx.execute(sql`update locations set state_code = '32', address_line_1 = '12 MG Road', city = 'Kochi', zip_code = '682016' where id = ${L}`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [gst18] = await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = 'GST 18%'`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        await tx.execute(sql`update documents set status = 'cancelled' where business_id = ${bid} and type in ('sale', 'sale_return') and status <> 'cancelled'`);

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, hsn_code, tax_category_id) values (${bid}, 'Phone', 'T-E-1', ${pcs!.id}, false, '851713', ${gst18!.id}) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-E-1', 29500) returning id`);
        const customer = async (name: string, gstType: string, gstin: string | null, state: string | null, pin: string | null) => {
          const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, gst_type, tax_number) values (${bid}, 'customer', ${name}, '9000077777', ${gstType}, ${gstin}) returning id`);
          if (state) await tx.execute(sql`insert into contact_addresses (contact_id, label, line_1, city, state_code, zip_code, is_default_billing) values (${c!.id}, 'Billing', '5 Market Rd', 'Town', ${state}, ${pin}, true)`);
          return Number(c!.id);
        };
        const kochi = await customer("Kochi Traders", "regular", KOCHI, "32", "682011");
        const blr = await customer("Bengaluru Retail", "regular", KA, "29", "560034");
        const anu = await customer("Anu", "unregistered", null, null, null);
        const sell = (contactId: number, qty: number) => saveSaleTx(tx as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId, locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 29500, priceMode: "inclusive", taxCategoryId: Number(gst18!.id) }],
          payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 29500 * qty }] }));
        const s1 = await sell(kochi, 1), s2 = await sell(blr, 2), s3 = await sell(anu, 1);

        // intra-state: CGST + SGST; the JSON adds up the way the IRP checks it
        const d1 = (await einvoiceDocOf(tx as Tx, bid, s1.id))!;
        expect(d1.supplyType).toBe("B2B");
        expect(einvoiceProblems(d1)).toEqual([]);
        const f1 = await einvoiceFileOf(tx as Tx, session, s1.id);
        const [j1] = JSON.parse(f1.json);
        expect(j1.SellerDtls).toMatchObject({ Gstin: OURS, Stcd: "32", Pin: 682016, Loc: "Kochi" });
        expect(j1.BuyerDtls).toMatchObject({ Gstin: KOCHI, Pos: "32", Stcd: "32", Pin: 682011 });
        expect(j1.ItemList[0]).toMatchObject({ HsnCd: "851713", Unit: "PCS", GstRt: 18, AssAmt: 25000, CgstAmt: 2250, SgstAmt: 2250, IgstAmt: 0, TotItemVal: 29500 });
        expect(j1.ValDtls).toMatchObject({ AssVal: 25000, CgstVal: 2250, SgstVal: 2250, TotInvVal: 29500 });
        // inter-state: IGST
        const [j2] = JSON.parse((await einvoiceFileOf(tx as Tx, session, s2.id)).json);
        expect(j2.BuyerDtls.Pos).toBe("29");
        expect(j2.ItemList[0]).toMatchObject({ AssAmt: 50000, IgstAmt: 9000, CgstAmt: 0 });
        // a walk-in / unregistered buyer is never an e-invoice
        expect(await einvoiceDocOf(tx as Tx, bid, s3.id)).toBeNull();
        await expect(einvoiceFileOf(tx as Tx, session, s3.id)).rejects.toThrow(/without a GSTIN/);

        let view = await einvoiceOverview(bid);
        expect(view).toMatchObject({ due: 2, done: 0 });
        const bulk = await einvoiceBulkOf(tx as Tx, session);
        expect(bulk.count).toBe(2);

        // the IRN comes back from the portal: the bill is fixed now
        const irn = "0a".repeat(32);
        await saveIrn(tx as Tx, session, s1.id, { irn, ackNo: "112610000000123", ackDate: "24/11/2026 14:05" });
        await expect(saveIrn(tx as Tx, session, s2.id, { irn, ackNo: "112610000000124", ackDate: "24/11/2026 14:06" })).rejects.toThrow(/another bill/);
        const m1 = einvoiceMetaOf((await tx.select({ meta: schema.documents.meta }).from(schema.documents).where(sql`id = ${s1.id}`))[0]!.meta)!;
        expect(m1).toMatchObject({ status: "generated", irn, ackNo: "112610000000123" });
        await expect(cancelSaleTx(tx as Tx, session, s1.id, null, "refund")).rejects.toThrow(/IRN/);
        view = await einvoiceOverview(bid);
        expect(view).toMatchObject({ due: 1, done: 1 });

        // e-way bill: by IRN for the e-invoiced bill, the portal's bulk file for the walk-in one
        await expect(ewbFileOf(tx as Tx, session, s1.id)).rejects.toThrow(/transport/);
        await saveTransport(tx as Tx, session, s1.id, { mode: "1", distance: 250, vehicleNo: "KL07AB1234" });
        const e1 = await ewbFileOf(tx as Tx, session, s1.id);
        expect(e1.byIrn).toBe(true);
        expect(JSON.parse(e1.json)).toMatchObject({ Irn: irn, Distance: 250, TransMode: "1", VehNo: "KL07AB1234" });
        await tx.execute(sql`insert into contact_addresses (contact_id, label, line_1, city, state_code, zip_code, is_default_billing) values (${anu}, 'Home', '3 Beach Rd', 'Kochi', '32', '682001', true)`);
        await saveTransport(tx as Tx, session, s3.id, { mode: "1", distance: 12, vehicleNo: "KL07AB1234" });
        const e3 = await ewbFileOf(tx as Tx, session, s3.id);
        expect(e3.byIrn).toBe(false);
        expect(e3.belowLimit).toBe(true);
        const bill = JSON.parse(e3.json).billLists[0];
        expect(bill).toMatchObject({ userGstin: OURS, toGstin: "URP", fromStateCode: 32, toStateCode: 32, toPincode: 682001, totInvValue: 29500, transDistance: 12 });

        await saveEwb(tx as Tx, session, s1.id, { ewbNo: "331000123456", ewbDate: "24/11/2026 10:30:00 AM" });
        const m1b = einvoiceMetaOf((await tx.select({ meta: schema.documents.meta }).from(schema.documents).where(sql`id = ${s1.id}`))[0]!.meta)!;
        expect(m1b).toMatchObject({ ewbNo: "331000123456", ewbDate: "2026-11-24T05:00:00.000Z", ewbValidTill: "2026-11-26T18:29:00.000Z", irn });
        // the IRN can't go while the e-way bill is active
        await expect(markIrnCancelled(tx as Tx, session, s1.id, "2", "typo")).rejects.toThrow(/e-way bill first/);

        // the same settings outside India do nothing
        await expect(einvoiceFileOf(tx as Tx, { business: { ...business, countryId: countryByCode("AE")!.id } }, s2.id)).rejects.toThrow(/India/);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  }, 60000);
});
