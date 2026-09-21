import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock } from "../src/lib/services/stock";
import { saveSaleTx, cancelSaleTx, saleSchema } from "../src/lib/services/sale-post";

/**
 * Editing a billed sale and cancelling one with each money option — against DATABASE_URL, in one transaction that is
 * rolled back. Needs migration 0012 (sale_revision) applied; skipped when there is no DB or it is not applied yet —
 * applying DDL inside the test would lock the documents table for the whole run.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("billed sale: edit and cancel keep stock and money in sync", () => {
  it("edits down (advance), edits up (due), and cancels with refund / advance / apply", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const [chk] = await db.execute<{ def: string }>(sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'documents_type_status_chk'`);
    if (!chk?.def.includes("sale_revision")) {
      console.warn("sale-edit test skipped: apply migration drizzle/0012_sale_revision.sql (pnpm db:migrate) first");
      await client.end();
      return;
    }
    try {
      await db.transaction(async (tx) => {

        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${business.id} limit 1`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id);

        // product with 10 in stock @ 100
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-edit', 'T-EDIT', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-EDIT', 150) returning id`);
        const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${business.id}, ${L}, 'purchase', 'received', now(), ${user.id}) returning id`);
        const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${pd!.id}, 1, ${p!.id}, ${v!.id}, 10) returning id`);
        await receiveStock(tx, { businessId: business.id, locationId: L, variationId: Number(v!.id), productId: Number(p!.id), createdBy: Number(user.id), type: "purchase", qty: 10, unitCost: 100, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date() });
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Customer', '9000011111') returning id`);

        const level = async () => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${v!.id} and location_id = ${L}`))[0]!.q);
        const doc = async (id: number) => (await tx.execute<{ doc_no: string; status: string; grand_total: string; paid_total: string }>(sql`select doc_no, status, grand_total, paid_total from documents where id = ${id}`))[0]!;
        const balance = async () => Number((await tx.execute<{ b: string }>(sql`select
          coalesce((select sum(case when type = 'sale' then grand_total else -grand_total end) from documents where contact_id = ${cust!.id} and type in ('sale','sale_return') and status = 'final'), 0)
          - coalesce((select sum(case when direction = 'in' then amount else -amount end) from payments where contact_id = ${cust!.id} and deleted_at is null), 0) as b`))[0]!.b);
        const sale = (qty: number, payments: Array<{ amount: number }> = [], id: number | null = null) => saleSchema.parse({
          id, status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 150, priceMode: "inclusive" }],
          payments: payments.map((x) => ({ paymentMethodId: Number(cash!.id), accountId: null, amount: x.amount })),
        });

        // bill 3 @ 150 = 450, paid in full
        const a = await saveSaleTx(tx, session, sale(3, [{ amount: 450 }]));
        expect(await level()).toBe(7);
        const docNo = (await doc(a.id)).doc_no;

        // edit down to 2 → total 300; 150 of the payment is now the customer's advance
        const e1 = await saveSaleTx(tx, session, sale(2, [], a.id));
        expect(e1.id).toBe(a.id);
        expect(await level()).toBe(8);
        let d = await doc(a.id);
        expect(d.doc_no).toBe(docNo);
        expect(Number(d.grand_total)).toBe(300);
        expect(Number(d.paid_total)).toBe(300);
        expect(await balance()).toBe(-150); // advance held
        const rev = await tx.execute<{ n: number }>(sql`select count(*)::int n from document_lines dl join documents r on r.id = dl.document_id where r.parent_id = ${a.id} and r.type = 'sale_revision'`);
        expect(rev[0]!.n).toBe(1); // the old line kept for the ledger
        expect(Number((await tx.execute<{ s: string }>(sql`select coalesce(sum(quantity), 0) s from stock_movements where document_id = ${a.id}`))[0]!.s)).toBe(-2);

        // edit up to 5 → total 750; 450 more is due (the 150 advance stays an advance until applied)
        await saveSaleTx(tx, session, sale(5, [], a.id));
        expect(await level()).toBe(5);
        d = await doc(a.id);
        expect(Number(d.grand_total)).toBe(750);
        expect(Number(d.paid_total)).toBe(300);
        expect(await balance()).toBe(300); // 750 billed − 450 received

        // cancel with "advance": stock all back, the 450 paid stays on the account
        await cancelSaleTx(tx, session, a.id, null, "advance");
        expect(await level()).toBe(10);
        d = await doc(a.id);
        expect(d.status).toBe("cancelled");
        expect(await balance()).toBe(-450);

        // an unpaid bill of 300, then a paid bill of 150 cancelled with "apply" → sets the 150 against the unpaid one
        const due = await saveSaleTx(tx, session, sale(2));
        const paidBill = await saveSaleTx(tx, session, sale(1, [{ amount: 150 }]));
        await cancelSaleTx(tx, session, paidBill.id, null, "apply");
        expect(Number((await doc(due.id)).paid_total)).toBe(150);
        expect(await level()).toBe(8);

        // a paid bill cancelled with "refund" → its payment is voided
        const refundBill = await saveSaleTx(tx, session, sale(1, [{ amount: 150 }]));
        const before = await balance();
        await cancelSaleTx(tx, session, refundBill.id, null, "refund");
        expect(await balance()).toBe(before); // bill (−150) and payment (+150) both gone
        expect(await level()).toBe(8);

        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
