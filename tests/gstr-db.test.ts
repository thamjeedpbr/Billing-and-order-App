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
import { saveSaleTx, saleSchema, cancelSaleTx } from "../src/lib/services/sale-post";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { GSTR_REPORTS } from "../src/lib/services/reports/gstr";
import { localDate } from "../src/lib/reports/range";

// the reports call getDb(): point it at the test's own rolled-back transaction
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * GSTR-1 / GSTR-3B (docs/modules/reports.md §GST returns) over real bills: saved through the sale and return services,
 * read back by the report SQL. One rolled-back transaction against TEST_DATABASE_URL; skipped without it.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

function withCheck(g14: string) {
  const C = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"; let sum = 0;
  for (let i = 0; i < 14; i++) { const p = C.indexOf(g14[i]!) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return g14 + C[(36 - (sum % 36)) % 36];
}

run("GST returns over saved bills", () => {
  it("GSTR-1 tables, the portal JSON and GSTR-3B", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const OURS = withCheck("32ABCDE1234F1Z"), KOCHI = withCheck("32AAACK1234A1Z"), KA = "29AAGCB7383J1Z4";
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const bid = business.id;
        // lock in the order the services do (number_sequences, then businesses) so parallel DB suites wait instead of deadlocking
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        await tx.execute(sql`update businesses set tax_number_1 = ${OURS} where id = ${bid}`);
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        await tx.execute(sql`update locations set state_code = '32' where id = ${L}`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const U = Number(userRow.id);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [ltr] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'L'`);
        const cat = async (name: string) => Number((await tx.execute<{ id: number }>(sql`select id from tax_categories where business_id = ${bid} and name = ${name}`))[0]!.id);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        // keep only this test's bills in the period
        await tx.execute(sql`update documents set status = 'cancelled' where business_id = ${bid} and type in ('sale', 'sale_return', 'purchase', 'purchase_return', 'expense') and status <> 'cancelled'`);
        await tx.execute(sql`update documents set doc_no = null where business_id = ${bid} and type in ('sale', 'sale_return')`);

        const taxOf = new Map<number, number>();
        const product = async (name: string, hsn: string, unit: number, taxCat: number, price: number) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock, hsn_code, tax_category_id) values (${bid}, ${name}, ${"T-G-" + name}, ${unit}, false, ${hsn}, ${taxCat}) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, ${"T-G-" + name}, ${price}) returning id`);
          taxOf.set(Number(v!.id), taxCat);
          return Number(v!.id);
        };
        const PHONE = await product("Phone", "8517", Number(pcs!.id), await cat("GST 18%"), 1180);
        const MILK = await product("Milk", "0401", Number(ltr!.id), await cat("Exempt"), 30);
        const customer = async (name: string, gstType: string, gstin: string | null, state: string | null) => {
          const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, gst_type, tax_number) values (${bid}, 'customer', ${name}, '9000077777', ${gstType}, ${gstin}) returning id`);
          if (state) await tx.execute(sql`insert into contact_addresses (contact_id, label, state_code, is_default_billing) values (${c!.id}, 'Billing', ${state}, true)`);
          return Number(c!.id);
        };
        const kochi = await customer("Kochi Traders", "regular", KOCHI, "32");
        const blr = await customer("Bengaluru Retail", "regular", KA, "29");
        const anu = await customer("Anu", "unregistered", null, null);
        const sell = (contactId: number, lines: Array<{ variationId: number; quantity: number; unitPrice: number }>, total: number) => saveSaleTx(tx as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId, locationId: L, docDate: null,
          lines: lines.map((l) => ({ ...l, priceMode: "inclusive", taxCategoryId: taxOf.get(l.variationId) })), payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: total }] }));

        const s1 = await sell(kochi, [{ variationId: PHONE, quantity: 1, unitPrice: 1180 }], 1180);                // B2B intra
        await sell(blr, [{ variationId: PHONE, quantity: 2, unitPrice: 1180 }], 2360);                             // B2B inter (IGST)
        const s3 = await sell(anu, [{ variationId: PHONE, quantity: 2, unitPrice: 1180 }, { variationId: MILK, quantity: 2, unitPrice: 30 }], 2420); // B2CS + exempt
        const s4 = await sell(anu, [{ variationId: MILK, quantity: 1, unitPrice: 30 }], 30);
        await cancelSaleTx(tx as Tx, session, s4.id, null, "refund");                                                // a cancelled number
        const [phoneLine] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${s3.id} and variation_id = ${PHONE}`);
        await createSaleReturnTx(tx as Tx, session, saleReturnSchema.parse({ saleId: s3.id, docDate: localDate(business.timeZone), lines: [{ lineId: Number(phoneLine!.id), quantity: 1 }] }));
        const s1Doc = (await tx.execute<{ doc_no: string; igst: string }>(sql`select doc_no, (select coalesce(sum((e->>'amount')::numeric), 0) from document_lines dl, jsonb_array_elements(dl.tax_breakup) e where dl.document_id = d.id and e->>'component' = 'IGST') as igst from documents d where id = ${s1.id}`))[0]!;
        expect(Number(s1Doc.igst)).toBe(0);

        // a received purchase with 18 % intra tax (500 + 45 + 45) and a 10 tax expense
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, gst_type, tax_number) values (${bid}, 'supplier', 'T-G Supplier', '9000088888', 'regular', ${KOCHI}) returning id`);
        const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, subtotal, tax_amount, grand_total, created_by)
          values (${"t" + Math.random()}, ${bid}, ${L}, ${sup!.id}, 'purchase', 'received', now(), 590, 90, 590, ${U}) returning id`);
        const [pv] = await tx.execute<{ product_id: number }>(sql`select product_id from variations where id = ${PHONE}`);
        await tx.execute(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, quantity_received, unit_price_exc, unit_tax, unit_price_inc, tax_rate, line_total, tax_breakup)
          values (${pd!.id}, 1, ${pv!.product_id}, ${PHONE}, 1, 1, 500, 90, 590, 18, 590, ${JSON.stringify([{ component: "CGST", rate: 9, amount: "45" }, { component: "SGST", rate: 9, amount: "45" }])}::jsonb)`);
        await tx.execute(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, subtotal, tax_amount, grand_total, created_by)
          values (${"t" + Math.random()}, ${bid}, ${L}, 'expense', 'final', now(), 110, 10, 110, ${U})`);

        const period = `m:${localDate(business.timeZone).slice(0, 7)}`;
        const f = (view: string): ReportFilters => ({ from: "", to: "", range: "all", locationId: null, params: { period }, tz: business.timeZone, sort: "", view, q: "" });
        const [g1, g3b] = GSTR_REPORTS;

        const b2b = await g1!.run!(session, f("b2b"));
        expect(b2b.rows.map((r) => [r.party, r.pos, r.rt, r.txval, r.iamt, r.camt])).toEqual([
          ["Kochi Traders", "32-Kerala", 18, 1000, 0, 90],
          ["Bengaluru Retail", "29-Karnataka", 18, 2000, 360, 0],
        ]);
        const b2cs = await g1!.run!(session, f("b2cs"));
        expect(b2cs.rows).toEqual([{ typ: "Intra-state", pos: "32-Kerala", rt: 18, txval: 1000, iamt: 0, camt: 90, samt: 90, csamt: 0 }]); // 2 phones − 1 returned
        const nil = await g1!.run!(session, f("nil"));
        expect(nil.rows).toEqual([{ typ: "Intra-state supplies to unregistered persons", nil: 0, expt: 60, ngsup: 0 }]);
        const hsn = await g1!.run!(session, f("hsn"));
        expect(hsn.rows.map((r) => [r.tab, r.hsn, r.uqc, r.qty, r.txval])).toEqual([["B2B", "8517", "PCS", 3, 3000], ["B2C", "0401", "LTR", 2, 60], ["B2C", "8517", "PCS", 1, 1000]]);
        const docs = await g1!.run!(session, f("docs"));
        expect(docs.rows.map((r) => [r.label, r.total, r.cancelled])).toEqual([["Invoices for outward supply", 4, 1], ["Credit note", 1, 0]]);
        const check = await g1!.run!(session, f("check"));
        expect(check.rows).toEqual([]);
        expect((await g1!.run!(session, f("summary"))).rows[0]).toMatchObject({ section: "4A, 4B", records: 2, txval: "3000.00" });

        const file = await g1!.download!.run(session, f("summary"));
        if ("error" in file) throw new Error(file.error);
        expect(file.filename).toBe(`GSTR1_${OURS}_${period.slice(7)}${period.slice(2, 6)}.json`);
        const j = JSON.parse(file.body);
        expect(j.gstin).toBe(OURS);
        expect(j.b2b.map((x: { ctin: string }) => x.ctin).sort()).toEqual([KA, KOCHI].sort());
        expect(j.b2b.find((x: { ctin: string }) => x.ctin === KOCHI).inv[0]).toMatchObject({ inum: s1Doc.doc_no, val: 1180, pos: "32", inv_typ: "R" });
        expect(j.b2cs).toEqual([{ sply_ty: "INTRA", pos: "32", typ: "OE", txval: 1000, rt: 18, camt: 90, samt: 90, csamt: 0 }]);

        const sum = await g3b!.run!(session, f("summary"));
        const row = (code: string, i = 0) => sum.rows.filter((r) => r.code === code)[i]!;
        expect(row("3.1(a)")).toMatchObject({ txval: 4000, iamt: 360, camt: 180, samt: 180 });
        expect(row("3.1(c)")).toMatchObject({ txval: 60 });
        expect(row("4(A)(5)")).toMatchObject({ iamt: 0, camt: 45, samt: 45 });
        expect(String(row("4(A)(5)", 1).note)).toMatch(/10\.00/);
        expect(row("6.1", 2)).toMatchObject({ iamt: 360, camt: 135, samt: 135 });
        const states = await g3b!.run!(session, f("states"));
        expect(states.rows).toEqual([]); // the only inter-state sale went to a registered buyer
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { await client.end(); }
  });
});
