import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { DEFAULT_ROLES, PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { createPurchaseTx, headerSchema } from "../src/lib/services/purchase-post";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { createInvestorTx, investorSchema, lockSchema, moveLockTx } from "../src/lib/services/investors";
import { dealSchema, payWithInvestorsTx, settleDealTx } from "../src/lib/services/investment-deals";
import { dealFigures, investorFigures, investorStatement, portalSummary, productFigures } from "../src/lib/services/investment-reports";
import { mergeCustomersTx } from "../src/lib/services/duplicates";
import { contactLedger } from "../src/lib/services/ledger";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * modules/investments.md Phase 4 and §Permissions — the portal's figures (deals, products, investors, statement), the
 * defaults that keep every investment key to Admin, settling by someone who may settle but not pay expenses, and a merge
 * of two investors refused. Against DATABASE_URL, in one transaction that is rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function refused(tx: { transaction: <T>(f: (t: never) => Promise<T>) => Promise<T> }, f: () => Promise<unknown>): Promise<string> {
  try { await tx.transaction(async () => { await f(); }); } catch (e) { return (e as Error).message; }
  return "";
}

describe("investment permissions", () => {
  it("are Admin's only by default", () => {
    const keys = PERMISSIONS.map((p) => p.key).filter((k) => k.startsWith("investments."));
    expect(keys).toEqual(expect.arrayContaining(["investments.view", "investments.invest", "investments.settle", "investments.undo", "investments.profit.view", "investments.dashboard", "investments.reports", "investments.statement", "investments.statement.share"]));
    for (const [role, pick] of Object.entries(DEFAULT_ROLES)) {
      const got = keys.filter((k) => pick(k));
      if (role === "Admin") expect(got).toEqual(keys); else expect(got, role).toEqual([]);
    }
  });
});

run("investments portal", () => {
  it("adds the deals up by deal, product and investor, and keeps the statement", async () => {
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
        const all = new Set(PERMISSIONS.map((p) => p.key));
        const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business: { ...business, transactionEditDays: 30 }, permissions: all, denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
        const L = Number(loc!.id), CASH = Number(cash!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());
        const before = await portalSummary(tx, session);

        const product = async (name: string, price: number) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, ${name}, ${name}, ${unit!.id}, true) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, ${name}, ${price}) returning id`);
          return { p: Number(p!.id), v: Number(v!.id) };
        };
        const investor = async (name: string, mobile: string, funds: number, pct: number) => {
          const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', ${name}, ${mobile}) returning id`);
          await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${business.id}, ${L}, ${c!.id}, 'in', ${CASH}, ${funds}, now() - interval '1 day', ${user.id})`);
          const { id } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: Number(c!.id), defaultSharePct: pct }));
          return { id, contactId: Number(c!.id) };
        };
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Portal Mill', '9000077770') returning id`);
        const buy = (v: number, qty: number, cost: number) => createPurchaseTx(tx, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: v, quantity: qty, unitPrice: cost, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        const sell = (v: number, qty: number, price: number) => saveSaleTx(tx, session, saleSchema.parse({ status: "final", subType: "invoice", contactId: Number(walkIn!.id), locationId: L, lines: [{ variationId: v, quantity: qty, unitPrice: price, priceMode: "inclusive" }], payments: [{ paymentMethodId: CASH, accountId: null, amount: qty * price }] }));

        const sugar = await product("T-PSugar", 50), tea = await product("T-PTea", 120);
        const A = await investor("T-Port A", "9000077771", 5000, 50), B = await investor("T-Port B", "9000077772", 1000, 20);
        await moveLockTx(tx, session, lockSchema.parse({ id: A.id, amount: 3000 }), "lock");
        // deal 1: 100 sugar @ 40 = 4,000 — A 3,000 (75%) at 50%, the shop 1,000; 60 sold @ 50 → profit 600
        const p1 = await buy(sugar.v, 100, 40);
        const d1 = await payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: p1.id, paidAt: today, paymentMethodId: CASH, stakes: [{ investorId: A.id, amount: 3000, sharePct: 50 }], rest: { amount: 1000, paymentMethodId: CASH, accountId: null } }));
        await sell(sugar.v, 60, 50);
        // deal 2: 10 tea @ 100 = 1,000 — A 500 (50%) at 50%, B 500 (50%) at 20%; all 10 sold @ 120 → profit 200, settled
        const p2 = await buy(tea.v, 10, 100);
        // no account named: it is paid from where the investors' money came in (their top-ups, in cash)
        const d2 = await payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId: p2.id, paidAt: today, stakes: [{ investorId: A.id, amount: 500, sharePct: 50 }, { investorId: B.id, amount: 500, sharePct: 20 }] }));
        const [d2pay] = await tx.execute<{ m: number }>(sql`select p.payment_method_id as m from investment_deals d join payments p on p.id = d.payment_id where d.id = ${d2.id}`);
        expect(Number(d2pay!.m)).toBe(CASH);
        await sell(tea.v, 10, 120);
        // whoever may settle settles — paying expenses is not needed for the profit share it books
        const settler = { ...session, permissions: new Set([...all].filter((k) => k !== "expense.pay" && k !== "expense.create")) } as unknown as Session;
        await settleDealTx(tx, settler, { id: d2.id, paidAt: today });

        const deals = await dealFigures(tx, session);
        const f1 = deals.find((d) => d.id === d1.id)!, f2 = deals.find((d) => d.id === d2.id)!;
        expect(f1).toMatchObject({ status: "open", unitsIn: "100", unitsSold: "60", unitsLeft: "40", leftValue: "1600.00", sales: "3000.00", cost: "2400.00", profit: "600.00", toInvestors: "225.00", owner: "375.00", products: "T-PSugar" });
        expect(f2).toMatchObject({ status: "settled", unitsSold: "10", unitsLeft: "0", leftValue: "0.00", sales: "1200.00", cost: "1000.00", profit: "200.00", toInvestors: "70.00", owner: "130.00" });
        expect(f2.stakes.map((x) => [x.investorId, x.stake, x.profit])).toEqual([[A.id, "50.00", "50.00"], [B.id, "50.00", "20.00"]]);

        const t = await portalSummary(tx, session);
        const plus = (k: keyof typeof t) => Number(t[k]) - Number(before[k]);
        expect(plus("unsoldValue")).toBeCloseTo(1600, 2);
        expect(plus("profit")).toBeCloseTo(800, 2);
        expect(plus("toInvestors")).toBeCloseTo(295, 2);
        expect(plus("owner")).toBeCloseTo(505, 2);
        expect(plus("paidToInvestors")).toBeCloseTo(70, 2);
        expect(plus("openDeals")).toBe(1);

        const prods = await productFigures(tx, session);
        expect(prods.find((x) => x.productId === sugar.p)).toMatchObject({ deals: 1, unitsIn: "100", unitsSold: "60", unitsLeft: "40", leftValue: "1600.00", profit: "600.00" });
        expect(prods.find((x) => x.productId === tea.p)).toMatchObject({ unitsSold: "10", unitsLeft: "0", profit: "200.00" });

        const invs = await investorFigures(tx, session);
        expect(invs.find((x) => x.id === A.id)).toMatchObject({ wallet: "5050.00", locked: "0.00", invested: "3000.00", free: "2050.00", openDeals: 1, settledDeals: 1, profitPaid: "50.00", profitSoFar: "225.00" });
        expect(invs.find((x) => x.id === B.id)).toMatchObject({ wallet: "1020.00", invested: "0.00", free: "1020.00", profitPaid: "20.00", profitSoFar: "0.00" });
        // A's statement: lock, two deals in, money back from the second, its profit — with what was locked / in deals after each
        const st = await investorStatement(tx, session, A.id);
        expect(st.lines.map((l) => [l.kind, l.amount, l.inDealsAfter])).toEqual([["lock", "3000.00", "0.00"], ["invest", "3000.00", "3000.00"], ["invest", "500.00", "3500.00"], ["capital_return", "500.00", "3000.00"], ["profit", "50.00", "3000.00"]]);
        expect(st.lines[1]!.dealNo).toBe(d1.dealNo);
        // the customer statement: money kept for investments moves out and comes back when free — the lock (3,000), deal 2's
        // free 500 going in and coming back; deal 1 took locked money (no line). It closes on what A may spend: 2,050 credit
        const led = await contactLedger(tx, A.contactId, "customer");
        // (one transaction: every entry has the same time, so compare without their order)
        expect(led.rows.filter((r) => r.kind === "investment").map((r) => `${r.debit}/${r.credit}`).sort()).toEqual(["/50.00", "/500.00", "3000.00/", "500.00/"]); // + the profit paid in
        expect(led.closing).toBe("-2050.00");
        // only their own deals
        expect((await dealFigures(tx, session, { investorId: B.id })).map((d) => d.id)).toEqual([d2.id]);

        // two investor profiles can't become one
        expect(await refused(tx as never, () => mergeCustomersTx(tx, { businessId: business.id, userId: Number(user.id), fyStartMonth: 4 }, A.contactId, B.contactId))).toMatch(/Both customers are investors/);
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
