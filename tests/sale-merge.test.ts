import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock } from "../src/lib/services/stock";
import { saveSaleTx, cancelSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { mergeSalesTx } from "../src/lib/services/sale-merge-post";

/**
 * Merging billed invoices of one customer — against DATABASE_URL, in one transaction that is rolled back. Stock, cost
 * and the customer's balance must be exactly what they were before the merge; the same product stays separate lines.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("merge invoices: lines, stock and money move without changing totals", () => {
  it("merges same-day invoices, asks before other days, and cancels the merged invoice cleanly", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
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

        // "broiler": 20 in stock @ 100
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-merge', 'T-MERGE', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-MERGE', 150) returning id`);
        const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${business.id}, ${L}, 'purchase', 'received', now(), ${user.id}) returning id`);
        const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${pd!.id}, 1, ${p!.id}, ${v!.id}, 20) returning id`);
        await receiveStock(tx, { businessId: business.id, locationId: L, variationId: Number(v!.id), productId: Number(p!.id), createdBy: Number(user.id), type: "purchase", qty: 20, unitCost: 100, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date() });
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Merge', '9000022222') returning id`);

        const level = async () => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${v!.id} and location_id = ${L}`))[0]!.q);
        const doc = async (id: number) => (await tx.execute<{ doc_no: string; status: string; grand_total: string; paid_total: string; meta: Record<string, unknown> }>(sql`select doc_no, status, grand_total, paid_total, meta from documents where id = ${id}`))[0]!;
        const balance = async () => Number((await tx.execute<{ b: string }>(sql`select
          coalesce((select sum(grand_total) from documents where contact_id = ${cust!.id} and type = 'sale' and status = 'final'), 0)
          - coalesce((select sum(amount) from payments where contact_id = ${cust!.id} and direction = 'in' and deleted_at is null), 0) as b`))[0]!.b);
        const cogs = async (id: number) => Number((await tx.execute<{ c: string }>(sql`select coalesce(sum(a.quantity * a.unit_cost), 0) c from stock_layer_allocations a join document_lines dl on dl.id = a.document_line_id where dl.document_id = ${id}`))[0]!.c);
        const sale = (qty: number, payments: Array<{ amount: number }> = [], docDate: string | null = null) => saleSchema.parse({
          status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, docDate,
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 150, priceMode: "inclusive" }],
          payments: payments.map((x) => ({ paymentMethodId: Number(cash!.id), accountId: null, amount: x.amount })),
        });

        // two orders today: 10 kg paid in full, 2 kg on credit
        const a = await saveSaleTx(tx, session, sale(10, [{ amount: 1500 }]));
        const b = await saveSaleTx(tx, session, sale(2));
        expect(await level()).toBe(8);
        const balBefore = await balance(); const cogsBefore = (await cogs(a.id)) + (await cogs(b.id));

        await mergeSalesTx(tx, session, a.id, [b.id], false);
        const m = await doc(a.id);
        expect(Number(m.grand_total)).toBe(1800);
        expect(Number(m.paid_total)).toBe(1500);
        expect((await doc(b.id)).status).toBe("cancelled");
        expect((await doc(b.id)).meta.mergedInto).toMatchObject({ id: a.id });
        // same product, two lines — each with its own batch cost
        const lines = await tx.execute<{ line_no: number; quantity: string }>(sql`select line_no, quantity from document_lines where document_id = ${a.id} order by line_no`);
        expect(lines.map((l) => [l.line_no, Number(l.quantity)])).toEqual([[1, 10], [2, 2]]);
        expect(await level()).toBe(8);                       // no stock moved
        expect(await cogs(a.id)).toBe(cogsBefore);           // cost of goods unchanged
        expect(await balance()).toBe(balBefore);             // customer owes the same 300
        expect(Number((await tx.execute<{ s: string }>(sql`select coalesce(sum(m.quantity), 0) s from stock_movements m join document_lines dl on dl.id = m.document_line_id where dl.document_id = ${a.id}`))[0]!.s)).toBe(-12);

        // an invoice from another day needs the explicit "merge anyway"
        const old = await saveSaleTx(tx, session, sale(1, [], new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10)));
        await expect(mergeSalesTx(tx, session, a.id, [old.id], false)).rejects.toThrow(/another day/);
        await mergeSalesTx(tx, session, a.id, [old.id], true);
        expect(Number((await doc(a.id)).grand_total)).toBe(1950);
        expect(await level()).toBe(7);

        // editing the merged invoice (13 → 4) and then cancelling it puts exactly all of it back — the merged-in lines'
        // movements are still filed under their old invoices, and their reversals must net with them
        await saveSaleTx(tx, session, { ...sale(4), id: a.id });
        expect(await level()).toBe(16);
        await cancelSaleTx(tx, session, a.id, null, "advance");
        expect(await level()).toBe(20);
        const lay = await tx.execute<{ r: string }>(sql`select coalesce(sum(qty_remaining), 0) r from stock_layers where variation_id = ${v!.id} and location_id = ${L}`);
        expect(Number(lay[0]!.r)).toBe(20);                   // batches match the level
        expect(Number((await tx.execute<{ s: string }>(sql`select coalesce(sum(quantity), 0) s from stock_movements where variation_id = ${v!.id} and location_id = ${L}`))[0]!.s)).toBe(20);
        expect(await balance()).toBe(-1500);                  // the 1500 paid stays as advance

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
