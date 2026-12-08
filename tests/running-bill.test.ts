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
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { mergeSalesTx } from "../src/lib/services/sale-merge-post";

/**
 * Running bill: an order billed "into today's bill" becomes an unnumbered bill merged into the existing one in the same
 * transaction (sales-orders internalInvoiceFromOrder with appendTo). Against DATABASE_URL, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("running bill: add an order to the customer's bill from today", () => {
  it("adds without a number or gap, allows an undelivered order, keeps totals and stock", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${business.id} limit 1`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id);

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-run', 'T-RUN', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-RUN', 100) returning id`);
        const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${business.id}, ${L}, 'purchase', 'received', now(), ${user.id}) returning id`);
        const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${pd!.id}, 1, ${p!.id}, ${v!.id}, 50) returning id`);
        await receiveStock(tx, { businessId: business.id, locationId: L, variationId: Number(v!.id), productId: Number(p!.id), createdBy: Number(user.id), type: "purchase", qty: 50, unitCost: 60, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date() });
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Running', '9000033333') returning id`);

        const order = async () => Number((await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, created_by, is_kitchen_order)
          values (${"o" + Math.random()}, ${business.id}, ${L}, ${cust!.id}, 'sales_order', 'ready', now(), ${user.id}, true) returning id`))[0]!.id);
        const bill = (orderId: number, qty: number) => saleSchema.parse({
          status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, fromOrder: { id: orderId, tokenNo: null, kitchenStatus: "ready" },
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 100, priceMode: "inclusive" }], payments: [],
        });
        const doc = async (id: number) => (await tx.execute<{ doc_no: string | null; status: string; grand_total: string; delivery_status: string | null; parent_id: number | null }>(sql`select doc_no, status, grand_total, delivery_status, parent_id from documents where id = ${id}`))[0]!;
        const level = async () => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${v!.id} and location_id = ${L}`))[0]!.q);
        const seq = (no: string | null) => Number(String(no).match(/(\d+)$/)![1]);

        // First order of the day: its own numbered bill (as today); the order points at it.
        const o1 = await order();
        const a = await saveSaleTx(tx, session, bill(o1, 3));
        await tx.execute(sql`update documents set status = 'invoiced', parent_id = ${a.id} where id = ${o1}`);
        expect(a.docNo).toBeTruthy();

        // Second order: billed unnumbered, then folded into the first bill.
        const o2 = await order();
        const b = await saveSaleTx(tx, session, bill(o2, 2), { unnumbered: true });
        await tx.execute(sql`update documents set status = 'invoiced', parent_id = ${b.id} where id = ${o2}`);
        expect(b.docNo).toBeNull();
        expect(await level()).toBe(45);
        // a plain merge still refuses an undelivered order bill…
        await expect(mergeSalesTx(tx, session, a.id, [b.id], false)).rejects.toThrow(/Not delivered/);
        // …appending an order allows it
        const m = await mergeSalesTx(tx, session, a.id, [b.id], false, { appendOrder: true });
        expect(m.docNo).toBe(a.docNo);
        expect(Number((await doc(a.id)).grand_total)).toBe(500);
        expect((await doc(b.id)).status).toBe("cancelled");
        expect((await doc(b.id)).doc_no).toBeNull();          // no number used, nothing in the register
        expect(Number((await doc(o2)).parent_id)).toBe(a.id);        // the order now points at the running bill
        expect(await level()).toBe(45);                      // stock moved once, on billing

        // A delivered bill goes back to "not delivered" when an undelivered order is added to it.
        await tx.execute(sql`update documents set delivery_status = 'delivered', delivered_at = now() where id = ${a.id}`);
        const o3 = await order();
        const c = await saveSaleTx(tx, session, bill(o3, 1), { unnumbered: true });
        await tx.execute(sql`update documents set status = 'invoiced', parent_id = ${c.id} where id = ${o3}`);
        await mergeSalesTx(tx, session, a.id, [c.id], false, { appendOrder: true });
        expect((await doc(a.id)).delivery_status).toBeNull();
        expect(Number((await doc(a.id)).grand_total)).toBe(600);

        // No gap: the next numbered bill follows the running bill's number.
        const next = await saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "invoice", contactId: Number(cust!.id), locationId: L, lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 100, priceMode: "inclusive" }], payments: [] }));
        expect(seq(next.docNo)).toBe(seq(a.docNo) + 1);

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await client.end(); }
  }, 60_000);
});
