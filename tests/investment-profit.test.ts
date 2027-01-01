import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { customerBalanceSql, spendableWallet, walletBalance } from "../src/lib/services/customer-balance";
import { createInvestorTx, investorSchema, lockSchema, moveLockTx } from "../src/lib/services/investors";
import { dealMoney, dealSchema, payWithInvestorsTx, settleDealTx, undoDealTx } from "../src/lib/services/investment-deals";
import { cancelExpenseTx } from "../src/lib/services/expense-cancel";

// the services refuse a session not built by getSession(); this test builds its own
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * modules/investments.md Phase 3 — the example of the design: 1,000 units at 30 = 30,000; investor A puts in 20,000 at
 * 40%. Profit is worked out from the sales of the purchase's batch (returns and bill discounts included) and split by
 * stake × %; settling gives the capital back and pays the profit into the wallet through an expense, so the account
 * nets to nothing. Against DATABASE_URL, in one transaction that is rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function refused(tx: { transaction: <T>(f: (t: never) => Promise<T>) => Promise<T> }, f: () => Promise<unknown>): Promise<string> {
  try { await tx.transaction(async () => { await f(); }); } catch (e) { return (e as Error).message; }
  return "";
}

run("investments: profit when the stock sells, and settlement", () => {
  it("splits the profit by stake and %, follows returns and discounts, settles into the wallet", async () => {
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
        const [walkIn] = await tx.execute<{ id: number }>(sql`select id from contacts where business_id = ${business.id} and is_default limit 1`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id), CASH = Number(cash!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-Dal', 'T-DAL-IV', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-DAL-IV', 40) returning id`);
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Dal Mill', '9000055550') returning id`);
        const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Inv P', '9000055551') returning id`);
        const C = Number(c!.id), V = Number(v!.id);
        await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${business.id}, ${L}, ${C}, 'in', ${CASH}, 20000, now() - interval '1 day', ${user.id})`);
        const { id: A } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: C, defaultSharePct: 40 }));
        await moveLockTx(tx, session, lockSchema.parse({ id: A, amount: null }), "lock");

        const pur = await createPurchaseTx(tx, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: V, quantity: 1000, unitPrice: 30, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        const deal = await payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: pur.id, paidAt: today, paymentMethodId: CASH, stakes: [{ investorId: A, amount: 20000, sharePct: 40 }], rest: { amount: 10000, paymentMethodId: CASH, accountId: null } }));
        const money = async () => (await dealMoney(tx, session, deal.id))!;
        const sell = (qty: number, discount = 0) => saveSaleTx(tx, session, saleSchema.parse({
          status: "final", subType: "invoice", contactId: Number(walkIn!.id), locationId: L, discountType: discount ? "fixed" : null, discountValue: discount,
          lines: [{ variationId: V, quantity: qty, unitPrice: 40, priceMode: "inclusive" }], payments: [{ paymentMethodId: CASH, accountId: null, amount: qty * 40 - discount }] }));

        // nothing sold yet
        expect(await money()).toMatchObject({ unitsIn: "1000", unitsSold: "0", profit: "0.00", allSold: false });

        // 400 sold at 40, then 100 of them come back: 300 sold → sales 12,000, cost 9,000, profit 3,000
        const s1 = await sell(400);
        expect(await money()).toMatchObject({ unitsSold: "400", sales: "16000.00", cost: "12000.00", profit: "4000.00" });
        // the stock has gone out: the deal can't be undone any more
        expect(await refused(tx as never, () => undoDealTx(tx, session, { id: deal.id, reason: null }))).toMatch(/already sold/);
        const [sl] = await tx.execute<{ id: number }>(sql`select id from document_lines where document_id = ${s1.id}`);
        await createSaleReturnTx(tx, session, saleReturnSchema.parse({ saleId: s1.id, docDate: today, refundNow: true, paymentMethodId: CASH, lines: [{ lineId: Number(sl!.id), quantity: 100 }] }));
        const m1 = await money();
        expect(m1).toMatchObject({ unitsSold: "300", sales: "12000.00", cost: "9000.00", profit: "3000.00", owner: "2200.00" });
        // A: 3,000 × (20,000 ÷ 30,000) × 40% = 800
        expect(m1.stakes[0]).toMatchObject({ investorId: A, stake: "66.67", profit: "800.00" });

        // the other 700 with a ₹2,800 bill discount: 28,000 − 2,800 = 25,200 for a cost of 21,000
        await sell(700, 2800);
        const m2 = await money();
        expect(m2).toMatchObject({ unitsSold: "1000", unitsLeft: "0", sales: "37200.00", cost: "30000.00", profit: "7200.00", allSold: true });
        expect(m2.stakes[0]!.profit).toBe("1920.00");
        expect(m2.owner).toBe("5280.00");

        // settle: capital back to locked, 1,920 into the wallet, booked as an expense from the same account
        const cashBefore = Number((await tx.execute<{ n: string }>(sql`select coalesce(sum(case when direction = 'in' then amount else -amount end), 0) as n from payments where business_id = ${business.id} and deleted_at is null and payment_method_id = ${CASH}`))[0]!.n);
        const r = await settleDealTx(tx, session, { id: deal.id, paidAt: today });
        expect(r).toMatchObject({ profit: "7200.00", toInvestors: "1920.00", owner: "5280.00" });
        const [inv] = await tx.execute<{ locked_amount: string; invested_amount: string }>(sql`select locked_amount, invested_amount from investors where id = ${A}`);
        expect(inv).toMatchObject({ locked_amount: "20000.0000", invested_amount: "0.0000" });
        expect(Number(await walletBalance(tx, C))).toBe(21920);
        expect(Number(await spendableWallet(tx, C))).toBe(1920);
        expect(Number((await tx.execute<{ b: string }>(sql`select ${customerBalanceSql(C)} as b`))[0]!.b)).toBe(-21920);
        const cashAfter = Number((await tx.execute<{ n: string }>(sql`select coalesce(sum(case when direction = 'in' then amount else -amount end), 0) as n from payments where business_id = ${business.id} and deleted_at is null and payment_method_id = ${CASH}`))[0]!.n);
        expect(cashAfter).toBe(cashBefore); // the account nets to nothing
        const [exp] = await tx.execute<{ id: number; grand_total: string; doc_date: Date; meta: unknown; cat: string }>(sql`select d.id, d.grand_total, d.doc_date, d.meta, ec.name as cat from documents d join expense_categories ec on ec.id = d.expense_category_id where d.type = 'expense' and (d.meta->>'investmentDealId')::bigint = ${deal.id}`);
        expect(exp).toMatchObject({ grand_total: "1920.0000", cat: "Investors' profit share" });
        expect(await refused(tx as never, () => cancelExpenseTx(tx, session, { id: Number(exp!.id), businessId: business.id, docDate: exp!.doc_date, meta: exp!.meta }))).toMatch(/profit share/);
        // frozen, and only once
        await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining where source_document_id = ${pur.id}`);
        expect(await money()).toMatchObject({ profit: "7200.00", owner: "5280.00" });
        expect((await money()).stakes[0]!.profit).toBe("1920.00");
        expect(await refused(tx as never, () => settleDealTx(tx, session, { id: deal.id, paidAt: today }))).toMatch(/already settled/);
        const kinds = await tx.execute<{ kind: string }>(sql`select kind from investor_entries where investor_id = ${A} order by id`);
        expect(kinds.map((k) => k.kind)).toEqual(["lock", "invest", "capital_return", "profit"]);
        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);

  it("pays no profit on a loss and still returns the capital", async () => {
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
        const [walkIn] = await tx.execute<{ id: number }>(sql`select id from contacts where business_id = ${business.id} and is_default limit 1`);
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id), CASH = Number(cash!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-Oil', 'T-OIL-IV', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-OIL-IV', 8) returning id`);
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Oil Co', '9000055552') returning id`);
        const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Inv Q', '9000055553') returning id`);
        await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${business.id}, ${L}, ${c!.id}, 'in', ${CASH}, 100, now() - interval '1 day', ${user.id})`);
        const { id: A } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: Number(c!.id), defaultSharePct: 50 }));
        const pur = await createPurchaseTx(tx, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: Number(v!.id), quantity: 10, unitPrice: 10, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        const deal = await payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: pur.id, paidAt: today, paymentMethodId: CASH, stakes: [{ investorId: A, amount: 100, sharePct: 50 }] }));
        // 6 of 10 sold at 8 — a loss of 12; "Settle now" with 4 left
        await saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "invoice", contactId: Number(walkIn!.id), locationId: L, lines: [{ variationId: Number(v!.id), quantity: 6, unitPrice: 8, priceMode: "inclusive" }], payments: [{ paymentMethodId: CASH, accountId: null, amount: 48 }] }));
        const m = (await dealMoney(tx, session, deal.id))!;
        expect(m).toMatchObject({ unitsSold: "6", unitsLeft: "4", profit: "-12.00", owner: "-12.00", allSold: false });
        expect(m.stakes[0]!.profit).toBe("0.00");
        const r = await settleDealTx(tx, session, { id: deal.id, paidAt: today });
        expect(r.toInvestors).toBe("0.00");
        const [inv] = await tx.execute<{ invested_amount: string }>(sql`select invested_amount from investors where id = ${A}`);
        expect(inv!.invested_amount).toBe("0.0000");
        expect(Number(await spendableWallet(tx, Number(c!.id)))).toBe(100);
        const [n] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from documents where type = 'expense' and (meta->>'investmentDealId')::bigint = ${deal.id}`);
        expect(n!.n).toBe(0);
        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  }, 60_000);
});
