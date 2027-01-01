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
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { assertRegistersOpen } from "../src/lib/services/period-lock";
import { postMoneyVoucherTx, cancelMoneyVoucherTx } from "../src/lib/services/money-post";
import { COGS_AT, COGS_FROM, COGS_LIVE } from "../src/lib/services/reports/profit";
import { localDay } from "../src/lib/dates";

/**
 * Books review 2026-12-06:
 * - cost of goods is dated by its bill: an old bill cancelled or edited today moves no cost into today, and its own day
 *   keeps exactly the cost of what it still sells;
 * - a walk-in bill's credit note must hand the money back (no credit parked on the shared walk-in);
 * - money on a closed cash register can't be removed (cancelling a Money voucher).
 * One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("books review: cost dating, walk-in returns, closed registers", () => {
  it("keeps profit periods, walk-in credit and closed registers straight", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id, tz = business.timeZone;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const L = Number(loc!.id), U = Number(userRow.id), CASH = Number(cash!.id);
        const session = { user: { ...userRow, defaultLocationId: L, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30, booksLockedUntil: null }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        await tx.execute(sql`update businesses set books_locked_until = null where id = ${bid}`);
        await tx.execute(sql`update cash_registers set status = 'closed', closed_at = now() where user_id = ${U} and status = 'open'`);

        // product with 20 in stock @ 100
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, 'T-review', 'T-REVIEW', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-REVIEW', 150) returning id`);
        const [pd] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"t" + Math.random()}, ${bid}, ${L}, 'purchase', 'received', now() - interval '30 days', ${U}) returning id`);
        const [pl] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${pd!.id}, 1, ${p!.id}, ${v!.id}, 20) returning id`);
        await receiveStock(tx, { businessId: bid, locationId: L, variationId: Number(v!.id), productId: Number(p!.id), createdBy: U, type: "purchase", qty: 20, unitCost: 100, documentId: Number(pd!.id), documentLineId: Number(pl!.id), movedAt: new Date(Date.now() - 30 * 86400000) });
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'T-Review', '9000055555') returning id`);
        const [walkIn] = await tx.execute<{ id: number }>(sql`select id from contacts where business_id = ${bid} and is_default and deleted_at is null limit 1`);

        const day = (ago: number) => localDay(new Date(Date.now() - ago * 86400000), tz);
        const old = day(10), today = day(0);
        const sale = (qty: number, o: { id?: number | null; contactId?: number; docDate?: string | null; pay?: number } = {}) => saleSchema.parse({
          id: o.id ?? null, status: "final", subType: "invoice", contactId: o.contactId ?? Number(cust!.id), locationId: L, docDate: o.docDate ?? null,
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 150, priceMode: "inclusive" }],
          payments: o.pay ? [{ paymentMethodId: CASH, accountId: null, amount: o.pay }] : [],
        });
        // cost of goods of this product's bills dated `d`, as the profit reports read it (reports/profit.ts)
        const cogsOn = async (d: string) => Number((await tx.execute<{ s: string }>(sql`select coalesce(sum(-m.quantity * coalesce(m.unit_cost, 0)), 0)::text s
          from ${COGS_FROM} where m.business_id = ${bid} and m.variation_id = ${v!.id} and m.type in ('sale', 'sale_return') and ${COGS_LIVE}
            and ${sql.raw(COGS_AT)} >= (${d}::date)::timestamp at time zone ${tz} and ${sql.raw(COGS_AT)} < (${d}::date + 1)::timestamp at time zone ${tz}`))[0]!.s);

        // 1. a bill 10 days old, edited today from 3 to 2: its day carries 2 × 100, today nothing
        const a = await saveSaleTx(tx, session, sale(3, { docDate: old }));
        expect(await cogsOn(old)).toBe(300);
        await saveSaleTx(tx, session, sale(2, { id: a.id, docDate: old }));
        expect(await cogsOn(old)).toBe(200);
        expect(await cogsOn(today)).toBe(0);
        // 2. cancelled today: gone from its day (its revenue is gone too), nothing negative today
        await cancelSaleTx(tx, session, a.id, "test", "refund");
        expect(await cogsOn(old)).toBe(0);
        expect(await cogsOn(today)).toBe(0);

        // 3. walk-in bill paid in full: a credit note must refund now
        const w = await saveSaleTx(tx, session, sale(2, { contactId: Number(walkIn!.id), pay: 300 }));
        const [line] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${w.id}`);
        const ret = (refundNow: boolean) => saleReturnSchema.parse({ saleId: w.id, docDate: today, notes: null, refundNow, paymentMethodId: refundNow ? CASH : null, accountId: null,
          lines: [{ lineId: Number(line!.id), quantity: 1, resalable: true, note: null }] });
        await expect(createSaleReturnTx(tx, session, ret(false))).rejects.toThrow(/walk-in customer has no account/);
        const r = await createSaleReturnTx(tx, session, ret(true));
        expect(r.id).toBeGreaterThan(0);
        // a named customer may still keep the credit
        const n = await saveSaleTx(tx, session, sale(1, { pay: 150 }));
        const [nl] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${n.id}`);
        await createSaleReturnTx(tx, session, saleReturnSchema.parse({ saleId: n.id, docDate: today, notes: null, refundNow: false, paymentMethodId: null, accountId: null, lines: [{ lineId: Number(nl!.id), quantity: 1, resalable: true, note: null }] }));

        // 4. a Money voucher on a register that has since closed can't be cancelled; on an open one it can
        const [reg] = await tx.execute<{ id: number }>(sql`insert into cash_registers (business_id, location_id, user_id, status, opening_amount, opened_at) values (${bid}, ${L}, ${U}, 'open', 0, now()) returning id`);
        const vo = await postMoneyVoucherTx(tx, session, { direction: "out", date: today, locationId: L, note: null,
          rows: [{ partyKind: "staff", partyId: U, mode: "staff_advance", amount: 200, paymentMethodId: CASH, accountId: null, referenceNo: null, narration: null } as never] });
        const [vp] = await tx.execute<{ id: number; r: number | null }>(sql`select id, cash_register_id as r from payments where voucher_id = ${vo.id}`);
        expect(Number(vp!.r)).toBe(Number(reg!.id));
        await tx.execute(sql`update cash_registers set status = 'closed', closed_at = now() where id = ${reg!.id}`);
        await expect(assertRegistersOpen(tx, bid, [Number(vp!.id)])).rejects.toThrow(/cash register that was closed/);
        await expect(cancelMoneyVoucherTx(tx, session, vo.id, "test")).rejects.toThrow(/cash register that was closed/);
        await tx.execute(sql`update cash_registers set status = 'open', closed_at = null where id = ${reg!.id}`);
        await cancelMoneyVoucherTx(tx, session, vo.id, "test");

        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    finally { await client.end(); }
  }, 60_000);
});
