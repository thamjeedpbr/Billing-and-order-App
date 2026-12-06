import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, type Tx } from "../src/lib/services/stock";
import { saveSaleTx, cancelSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { cancelReturnTx, createPurchaseReturnTx, createSaleReturnTx, purchaseReturnSchema, saleReturnSchema } from "../src/lib/services/return-post";
import { settleContactTx, settleSchema } from "../src/lib/services/settle-post";
import { stampVoucherTx } from "../src/lib/services/money-post";
import { contactLedger } from "../src/lib/services/ledger";
import { glSql } from "../src/lib/services/gl";
import { localDay } from "../src/lib/dates";

/**
 * The books stay whole through returns, their cancellation, dues receipts and a period lock: Σ debit = Σ credit over
 * the derived ledger (gl.ts), and a contact's statement closes on the same figure as their ledger. One transaction,
 * rolled back; skipped without TEST_DATABASE_URL.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("accounts: returns, cancels, receipts and the period lock keep the ledger balanced", () => {
  it("purchase return, sale return, cancels, RV numbers and locked books", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [credit] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'credit' and deleted_at is null limit 1`);
        const L = Number(loc!.id), U = Number(userRow.id), CASH = Number(cash!.id);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const today = localDay(new Date(), business.timeZone);

        const glOut = async () => Number((await tx.execute<{ s: string }>(sql`select coalesce(sum(g.amt), 0) s from ${glSql(bid)} g`))[0]!.s);
        const glOf = async (key: string) => Number((await tx.execute<{ s: string }>(sql`select coalesce(sum(g.amt), 0) s from ${glSql(bid)} g where g.key = ${key}`))[0]!.s);
        const level = async (v: number) => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${v} and location_id = ${L}`))[0]!.q);
        const doc = async (id: number) => (await tx.execute<{ status: string; grand_total: string; paid_total: string }>(sql`select status, grand_total, paid_total from documents where id = ${id}`))[0]!;
        // a refused call is run in a savepoint: in the app its whole transaction rolls back, here only the savepoint does
        const refused = (f: (sp: Tx) => Promise<unknown>, msg: RegExp) => expect(tx.transaction(async (sp) => { await f(sp as Tx); })).rejects.toThrow(msg);
        const expectBalanced = async () => expect(Math.abs(await glOut())).toBeLessThan(0.005);

        // product: 10 bought @ 100 on a bill of 1000 less a 100 bill discount (= 900), paid in full
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, 'T-acc', 'T-ACC', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-ACC', 150) returning id`);
        const V = Number(v!.id);
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'supplier', 'T-Supplier', '9000022222') returning id`);
        const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, subtotal, discount_type, discount_value, discount_amount, grand_total, created_by)
          values (${"t" + Math.random()}, ${bid}, ${L}, ${sup!.id}, 'purchase', 'received', now(), 1000, 'fixed', 100, 100, 900, ${U}) returning id`);
        const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, unit_id, quantity, quantity_received, unit_price_before_discount, unit_price_exc, unit_price_inc, unit_tax, tax_rate, line_total, tax_breakup)
          values (${pd!.id}, 1, ${p!.id}, ${V}, ${unit!.id}, 10, 10, 100, 100, 100, 0, 0, 1000, '[]'::jsonb) returning id`);
        await receiveStock(tx, { businessId: bid, locationId: L, variationId: V, productId: Number(p!.id), createdBy: U, type: "purchase", qty: 10, unitCost: 90, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date() });
        const [pay] = await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${bid}, ${L}, ${sup!.id}, 'out', ${CASH}, 900, now(), ${U}) returning id`);
        await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${pay!.id}, ${pd!.id}, 900)`);
        await tx.execute(sql`update documents set paid_total = 900, payment_status = 'paid' where id = ${pd!.id}`);
        await expectBalanced();

        // ---- purchase return of 2: the debit note carries its share of the bill discount (200 − 20 = 180)
        const pr = (refund: number | null) => purchaseReturnSchema.parse({ purchaseId: Number(pd!.id), docDate: today, lines: [{ lineId: Number(pl!.id), quantity: 2 }], refundNow: refund != null, paymentMethodId: refund });
        await refused((sp) => createPurchaseReturnTx(sp, session, pr(Number(credit!.id))), /not money/);
        const dn = await createPurchaseReturnTx(tx, session, pr(CASH));
        expect(Number((await doc(dn.id)).grand_total)).toBe(180);
        expect(await level(V)).toBe(8);
        await expectBalanced();
        const supLedger = await contactLedger(tx as Tx, Number(sup!.id), "supplier");
        expect(Number(supLedger.closing)).toBeCloseTo(-(await glOf(`contact:${sup!.id}`)), 2); // supplier side: + = we owe them = GL credit

        // cancelling it puts the stock back and hands the refund back: the original stays, a reversal mirrors it
        await cancelReturnTx(tx, session, dn.id, "purchase_return", "test");
        expect((await doc(dn.id)).status).toBe("cancelled");
        expect(await level(V)).toBe(10);
        const refundLeft = await tx.execute<{ n: number }>(sql`select count(*)::int n from payments p where p.is_refund and p.contact_id = ${sup!.id} and p.deleted_at is null
          and not exists (select 1 from payments r where r.refund_of_payment_id = p.id and r.deleted_at is null and r.amount = p.amount)`);
        expect(refundLeft[0]!.n).toBe(0);
        expect(Number((await tx.execute<{ q: string }>(sql`select quantity_returned q from document_lines where id = ${pl!.id}`))[0]!.q)).toBe(0);
        await expectBalanced();

        // ---- sale of 3 @ 150 paid, a credit note of 1, cancel the note, and then the invoice itself can be cancelled
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'T-Acc-Customer', '9000033333') returning id`);
        const sale = saleSchema.parse({ id: null, status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, docDate: null,
          lines: [{ variationId: V, quantity: 3, unitPrice: 150, priceMode: "inclusive" }], payments: [{ paymentMethodId: CASH, accountId: null, amount: 450 }] });
        const inv = await saveSaleTx(tx, session, sale);
        const [sl] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${inv.id}`);
        const cn = await createSaleReturnTx(tx, session, saleReturnSchema.parse({ saleId: inv.id, docDate: today, lines: [{ lineId: Number(sl!.id), quantity: 1 }] }));
        expect(await level(V)).toBe(8);
        await expectBalanced();
        await refused((sp) => cancelSaleTx(sp, session, inv.id, null, "refund"), /returns/);
        await cancelReturnTx(tx, session, cn.id, "sale_return", null);
        expect(await level(V)).toBe(7);
        const custLedger = await contactLedger(tx as Tx, Number(cust!.id), "customer");
        expect(Number(custLedger.closing)).toBeCloseTo(await glOf(`contact:${cust!.id}`), 2);
        await cancelSaleTx(tx, session, inv.id, null, "refund");
        expect(await level(V)).toBe(10);
        await expectBalanced();

        // ---- receive dues: an unpaid bill, then a receipt that gets an RV number
        const due = await saveSaleTx(tx, session, saleSchema.parse({ ...sale, payments: [] }));
        const r = await settleContactTx(tx, session, settleSchema.parse({ contactId: Number(cust!.id), direction: "in", amount: 450, paymentMethodId: CASH, paidAt: `${today}T10:00` }));
        const rv = await stampVoucherTx(tx, session, { direction: "in", paymentIds: [r.id], note: null });
        expect(rv?.docNo).toMatch(/^RV-/);
        expect(Number((await doc(due.id)).paid_total)).toBe(450);
        await expectBalanced();

        // ---- lock the books through today: no cancel and no new bill dated in the closed period
        await tx.execute(sql`update businesses set books_locked_until = ${today}::date where id = ${bid}`);
        await refused((sp) => cancelSaleTx(sp, session, due.id, null, "refund"), /Books are locked/);
        await refused((sp) => saveSaleTx(sp, session, sale), /Books are locked/);
        // a receipt dated in the closed period is refused too, not only bills
        await refused((sp) => settleContactTx(sp, session, settleSchema.parse({ contactId: Number(cust!.id), direction: "in", amount: 10, paymentMethodId: CASH, paidAt: `${today}T09:00` })), /Books are locked/);
        await tx.execute(sql`update businesses set books_locked_until = null where id = ${bid}`);
        await cancelSaleTx(tx, session, due.id, null, "advance");
        await expectBalanced();

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 180_000);
});
