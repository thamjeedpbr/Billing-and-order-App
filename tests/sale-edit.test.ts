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
import { contactLedger } from "../src/lib/services/ledger";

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
        const lay = await tx.execute<{ r: string }>(sql`select coalesce(sum(qty_remaining), 0) r from stock_layers where variation_id = ${v!.id} and location_id = ${L}`);
        expect(Number(lay[0]!.r)).toBe(10); // batches match the level after edits + cancel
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

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 180_000); // remote database: slow when the whole suite runs at once
  it("edit keeps batches, cost, split payments and the statement exact — and refuses what it must", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const [chk] = await db.execute<{ def: string }>(sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'documents_type_status_chk'`);
    if (!chk?.def.includes("sale_revision")) { await client.end(); return; }
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id limit 1`);
        const [loc2] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${business.id} and deleted_at is null order by id desc limit 1`);
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${business.id} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${business.id} limit 1`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${business.id} and kind = 'cash' and deleted_at is null limit 1`);
        const [walkIn] = await tx.execute<{ id: number }>(sql`select id from contacts where business_id = ${business.id} and is_default limit 1`);
        const all = new Set(PERMISSIONS.map((p) => p.key));
        const mk = (perms: Set<string>) => ({ user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: perms, denied: new Set<string>(), locationIds: [Number(loc!.id), Number(loc2!.id)] }) as unknown as Session;
        const session = mk(all);
        const L = Number(loc!.id);

        // two batches: A 5 @ 100 (older), B 5 @ 120
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-edit2', 'T-EDIT2', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-EDIT2', 200) returning id`);
        const recv = async (qty: number, cost: number, lot: string, day: string) => {
          const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${business.id}, ${L}, 'purchase', 'received', now(), ${user.id}) returning id`);
          const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${pd!.id}, 1, ${p!.id}, ${v!.id}, ${qty}) returning id`);
          await receiveStock(tx, { businessId: business.id, locationId: L, variationId: Number(v!.id), productId: Number(p!.id), createdBy: Number(user.id), type: "purchase", qty, unitCost: cost, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date(day), batch: { lotNumber: lot } });
        };
        await recv(5, 100, "A", "2026-09-01"); await recv(5, 120, "B", "2026-09-02");
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Cust2', '9000022222') returning id`);
        const C = Number(cust!.id);

        const layers = async () => Object.fromEntries((await tx.execute<{ lot: string; r: string }>(sql`select lot_number lot, qty_remaining r from stock_layers where variation_id = ${v!.id} and location_id = ${L}`)).map((x) => [x.lot, Number(x.r)]));
        const level = async () => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${v!.id} and location_id = ${L}`))[0]!.q);
        const cogs = async (id: number) => Number((await tx.execute<{ c: string }>(sql`select coalesce(sum(-quantity * coalesce(unit_cost, 0)), 0) c from stock_movements where document_id = ${id}`))[0]!.c);
        const allocs = async (id: number) => (await tx.execute<{ a: string }>(sql`select a.amount a from payment_allocations a join payments p on p.id = a.payment_id where a.document_id = ${id} order by p.id`)).map((x) => Number(x.a));
        const doc = async (id: number) => (await tx.execute<{ doc_no: string; grand_total: string; paid_total: string; payment_status: string; contact_id: number }>(sql`select doc_no, contact_id, grand_total, paid_total, payment_status from documents where id = ${id}`))[0]!;
        const sale = (qty: number, o: { pay?: number[]; id?: number | null; contactId?: number | null; locationId?: number; price?: number } = {}) => saleSchema.parse({
          id: o.id ?? null, status: "final", subType: "invoice", contactId: o.contactId === undefined ? C : o.contactId, locationId: o.locationId ?? L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: o.price ?? 200, priceMode: "inclusive" }],
          payments: (o.pay ?? []).map((amount) => ({ paymentMethodId: Number(cash!.id), accountId: null, amount })),
        });

        // bill 6 @ 200 = 1200 paid 800 + 400 (split). FIFO: 5 from A, 1 from B → cost 620
        const a = await saveSaleTx(tx, session, sale(6, { pay: [800, 400] }));
        expect(await layers()).toEqual({ A: 0, B: 4 });
        expect(await cogs(a.id)).toBeCloseTo(620, 2); // one blended cost per movement, 4 dp (620 / 6)
        expect(await allocs(a.id)).toEqual([800, 400]);

        // edit to 3 → 600: batches refilled then re-issued FIFO (3 from A), cost 300; newest payment trimmed first
        await saveSaleTx(tx, session, sale(3, { id: a.id }));
        expect(await layers()).toEqual({ A: 2, B: 5 });
        expect(await level()).toBe(7);                       // level = Σ batches
        expect(await cogs(a.id)).toBeCloseTo(300, 2);        // ledger nets to the new sale only
        expect(await allocs(a.id)).toEqual([600]);           // 400 released first, then 200 of the 800
        let d = await doc(a.id);
        expect([Number(d.grand_total), Number(d.paid_total), d.payment_status]).toEqual([600, 600, "paid"]);
        const pays = await tx.execute<{ n: number; s: string }>(sql`select count(*)::int n, sum(amount) s from payments where contact_id = ${C} and deleted_at is null`);
        expect([pays[0]!.n, Number(pays[0]!.s)]).toEqual([2, 1200]); // no payment deleted — 600 is advance

        // statement: invoice appears once at its new total; closing = 600 − 1200 = −600 (advance)
        const led = await contactLedger(tx, C, "customer");
        expect(led.rows.filter((r) => r.kind === "sale").map((r) => Number(r.debit))).toEqual([600]);
        expect(Number(led.closing)).toBe(-600);

        // edit up to 7 → 1400: 5 from A + 2 from B (10 on hand before); 800 more is due
        await saveSaleTx(tx, session, sale(7, { id: a.id }));
        expect(await layers()).toEqual({ A: 0, B: 3 });      // no phantom batch from undoing the first edit's reversal
        expect(await level()).toBe(3);
        expect(await cogs(a.id)).toBeCloseTo(5 * 100 + 2 * 120, 2);
        d = await doc(a.id);
        expect([Number(d.grand_total), Number(d.paid_total), d.payment_status]).toEqual([1400, 600, "partial"]);
        expect(d.doc_no).toBe((await doc(a.id)).doc_no);
        const revs = await tx.execute<{ n: number }>(sql`select count(*)::int n from documents where parent_id = ${a.id} and type = 'sale_revision'`);
        expect(revs[0]!.n).toBe(2);
        const edits = await tx.execute<{ n: number }>(sql`select count(*)::int n from audit_logs where entity = 'sale' and entity_id = ${a.id} and action = 'edited'`);
        expect(edits[0]!.n).toBe(2);
        // reports read the invoice once: final sales of this customer total 1400
        const rep = await tx.execute<{ t: string }>(sql`select sum(grand_total) t from documents where contact_id = ${C} and type = 'sale' and status = 'final'`);
        expect(Number(rep[0]!.t)).toBe(1400);

        // ---- refusals
        const refuses = async (fn: () => Promise<unknown>, msg: RegExp) => { await tx.execute(sql`savepoint t`); await expect(fn()).rejects.toThrow(msg); await tx.execute(sql`rollback to savepoint t`); };
        await refuses(() => saveSaleTx(tx, session, sale(7, { id: a.id, contactId: Number(walkIn!.id) })), /customer of a billed invoice/);
        if (Number(loc2!.id) !== L) await refuses(() => saveSaleTx(tx, session, sale(7, { id: a.id, locationId: Number(loc2!.id) })), /location of a billed invoice/);
        await refuses(() => saveSaleTx(tx, mk(new Set([...all].filter((k) => k !== "sale.update"))), sale(7, { id: a.id })), /sale\.update/);
        // credit limit: outstanding here is 800 (this invoice); a 100 limit refuses making it bigger
        await tx.execute(sql`update contacts set credit_limit = 100 where id = ${C}`);
        await refuses(() => saveSaleTx(tx, mk(new Set([...all].filter((k) => k !== "sale.credit_limit_override"))), sale(7, { id: a.id, price: 250 })), /Credit limit exceeded/);
        await tx.execute(sql`update contacts set credit_limit = null where id = ${C}`);
        // outside the edit window
        await tx.execute(sql`update documents set finalised_at = now() - interval '40 days' where id = ${a.id}`);
        await refuses(() => saveSaleTx(tx, session, sale(7, { id: a.id })), /edited or deleted for 30 days/);
        await tx.execute(sql`update documents set finalised_at = now() where id = ${a.id}`);
        // an active return blocks editing
        await tx.execute(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, parent_id, doc_date, created_by) values (${"t" + Math.random()}, ${business.id}, ${L}, ${C}, 'sale_return', 'final', ${a.id}, now(), ${user.id})`);
        await refuses(() => saveSaleTx(tx, session, sale(7, { id: a.id })), /has returns/);
        await tx.execute(sql`delete from documents where parent_id = ${a.id} and type = 'sale_return'`);
        // a kitchen bill can't be edited
        await tx.execute(sql`update documents set is_kitchen_order = true where id = ${a.id}`);
        await refuses(() => saveSaleTx(tx, session, sale(7, { id: a.id })), /Kitchen bills/);
        // walk-in: a higher total must be collected while editing (or the bill moved onto a customer's account)
        await recv(2, 100, "C", "2026-09-03");
        const W = Number(walkIn!.id);
        const w = await saveSaleTx(tx, session, sale(1, { contactId: W, pay: [200] }));
        await refuses(() => saveSaleTx(tx, session, sale(2, { id: w.id, contactId: W })), /walk-in bill must be paid in full/);
        const wSame = await saveSaleTx(tx, session, sale(1, { id: w.id, contactId: W })); // same total is fine
        expect(Number((await doc(wSame.id)).paid_total)).toBe(200);
        // collect the extra 200 now → fully paid at 400
        await saveSaleTx(tx, session, sale(2, { id: w.id, contactId: W, pay: [200] }));
        expect(Number((await doc(w.id)).paid_total)).toBe(400);
        // lower it back to 200 → the 200 difference is handed back: the payments shrink, nothing is left as a walk-in "advance"
        const low = await saveSaleTx(tx, session, sale(1, { id: w.id, contactId: W }));
        expect(Number((await doc(w.id)).paid_total)).toBe(200);
        expect((low as { refunded?: string }).refunded).toBe("200.00");
        const live = await tx.execute<{ t: string }>(sql`select coalesce(sum(amount), 0) t from payments where deleted_at is null and id in (select payment_id from payment_allocations where document_id = ${w.id})`);
        expect(Number(live[0]!.t)).toBe(200);
        // move the walk-in bill onto a customer with a higher total: the payment follows, the rest becomes their due
        await saveSaleTx(tx, session, sale(3, { id: w.id, contactId: C }));
        const moved = await doc(w.id);
        expect(Number(moved.contact_id)).toBe(C);
        expect(Number(moved.grand_total) - Number(moved.paid_total)).toBe(400);
        const payContact = await tx.execute<{ c: number }>(sql`select distinct contact_id c from payments where id in (select payment_id from payment_allocations where document_id = ${w.id})`);
        expect(payContact.map((r) => Number(r.c))).toEqual([C]);
        // a named customer's bill still can't change customer
        await refuses(() => saveSaleTx(tx, session, sale(3, { id: w.id, contactId: W })), /customer of a billed invoice/);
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
