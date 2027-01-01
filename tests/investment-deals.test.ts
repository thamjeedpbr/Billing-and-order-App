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
import { customerBalanceSql, spendableWallet, walletBalance } from "../src/lib/services/customer-balance";
import { createInvestorTx, investorSchema, lockSchema, moveLockTx } from "../src/lib/services/investors";
import { dealSchema, investCandidates, liveDealOf, payWithInvestorsTx, undoDealTx } from "../src/lib/services/investment-deals";

// the services refuse a session not built by getSession(); this test builds its own
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * modules/investments.md Phase 2 — "Pay with investors" on a purchase: the investors' part is a supplier payment, their
 * money moves to "in deals" (locked first), their total with us does not move, and an undo before anything is sold
 * puts everything back. Against DATABASE_URL, in one transaction that is rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function refused(tx: { transaction: <T>(f: (t: never) => Promise<T>) => Promise<T> }, f: () => Promise<unknown>): Promise<string> {
  try { await tx.transaction(async () => { await f(); }); } catch (e) { return (e as Error).message; }
  return "";
}

run("investments: pay a purchase with investors' money", () => {
  it("splits the payment, moves money into the deal, caps it, and undoes it", async () => {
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
        const L = Number(loc!.id), CASH = Number(cash!.id);
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: business.timeZone ?? "Asia/Kolkata" }).format(new Date());

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-Rice', 'T-RICE-IV', ${unit!.id}, true) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-RICE-IV', 150) returning id`);
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Mill', '9000066660') returning id`);
        const contact = async (name: string, mobile: string, funds: number) => {
          const [c] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', ${name}, ${mobile}) returning id`);
          await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${business.id}, ${L}, ${c!.id}, 'in', ${CASH}, ${funds}, now() - interval '1 day', ${user.id})`);
          const { id } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: Number(c!.id), defaultSharePct: 40 }));
          return { id, contactId: Number(c!.id) };
        };
        const A = await contact("T-Inv A", "9000066661", 1000), B = await contact("T-Inv B", "9000066662", 500);
        await moveLockTx(tx, session, lockSchema.parse({ id: A.id, amount: 600 }), "lock");
        const inv = async (id: number) => (await tx.execute<{ locked_amount: string; invested_amount: string }>(sql`select locked_amount, invested_amount from investors where id = ${id}`))[0]!;
        const doc = async (id: number) => (await tx.execute<{ grand_total: string; paid_total: string }>(sql`select grand_total, paid_total from documents where id = ${id}`))[0]!;
        const balance = async (c: number) => Number((await tx.execute<{ b: string }>(sql`select ${customerBalanceSql(c)} as b`))[0]!.b);
        const buy = async (qty: number) => createPurchaseTx(tx, session, headerSchema.parse({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 100, priceMode: "inclusive" }] }), { amount: 0, paymentMethodId: null, accountId: null, referenceNo: null });
        const deal = (purchaseId: number, stakes: Array<{ investorId: number; amount: number; sharePct: number }>, rest = 0) =>
          payWithInvestorsTx(tx, session, dealSchema.parse({ purchaseId, paidAt: today, paymentMethodId: CASH, stakes, rest: rest ? { amount: rest, paymentMethodId: CASH, accountId: null } : null }));

        const pur = await buy(10);
        const total = Number((await doc(pur.id)).grand_total);
        expect(total).toBe(1000);
        const cands = await investCandidates(tx, session);
        expect(cands.find((c) => c.id === A.id)).toMatchObject({ locked: "600.00", free: "400.00", available: "1000.00" });

        // too much: more than an investor has, more than the purchase owes, a paused investor
        expect(await refused(tx as never, () => deal(pur.id, [{ investorId: B.id, amount: 600, sharePct: 30 }]))).toMatch(/has only 500.00/);
        expect(await refused(tx as never, () => deal(pur.id, [{ investorId: A.id, amount: 900, sharePct: 40 }], 200))).toMatch(/more than the purchase still owes/);
        await tx.execute(sql`update investors set status = 'paused' where id = ${B.id}`);
        expect(await refused(tx as never, () => deal(pur.id, [{ investorId: B.id, amount: 100, sharePct: 30 }]))).toMatch(/paused/);
        await tx.execute(sql`update investors set status = 'active' where id = ${B.id}`);

        // A 700 (600 locked + 100 free) at 40%, B 200 at 30%, the shop pays the last 100
        const d = await deal(pur.id, [{ investorId: A.id, amount: 700, sharePct: 40 }, { investorId: B.id, amount: 200, sharePct: 30 }], 100);
        expect(d.dealNo).toMatch(/^IVT-/);
        expect(Number((await doc(pur.id)).paid_total)).toBe(1000);
        expect(await inv(A.id)).toMatchObject({ locked_amount: "0.0000", invested_amount: "700.0000" });
        expect(await inv(B.id)).toMatchObject({ locked_amount: "0.0000", invested_amount: "200.0000" });
        // their total with us does not move; only what they can spend does
        expect(Number(await walletBalance(tx, A.contactId))).toBe(1000);
        expect(await balance(A.contactId)).toBe(-1000);
        expect(Number(await spendableWallet(tx, A.contactId))).toBe(300);
        expect(Number(await spendableWallet(tx, B.contactId))).toBe(300);
        const stakes = await tx.execute<{ investor_id: number; amount: string; share_pct: string; from_locked: string }>(sql`select investor_id, amount, share_pct, from_locked from investment_stakes where deal_id = ${d.id} order by investor_id`);
        expect(stakes.map((x) => [Number(x.investor_id), Number(x.amount), Number(x.share_pct), Number(x.from_locked)])).toEqual([[A.id, 700, 40, 600], [B.id, 200, 30, 0]]);
        // its batch is the purchase's stock layer
        const [layer] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from stock_layers where source_document_id = ${pur.id}`);
        expect(layer!.n).toBe(1);
        // one live deal per purchase, and A can't put in money that is already in a deal
        expect(await refused(tx as never, () => deal(pur.id, [{ investorId: A.id, amount: 1, sharePct: 40 }]))).toMatch(/already pay/);
        const pur2 = await buy(5);
        expect(await refused(tx as never, () => deal(pur2.id, [{ investorId: A.id, amount: 400, sharePct: 40 }]))).toMatch(/has only 300.00/);
        expect((await liveDealOf(tx, pur.id))?.dealNo).toBe(d.dealNo);

        // undo before anything is sold: the investors' payment comes off, the money goes back (locked to locked)
        await undoDealTx(tx, session, { id: d.id, reason: "test" });
        expect(Number((await doc(pur.id)).paid_total)).toBe(100);
        expect(await inv(A.id)).toMatchObject({ locked_amount: "600.0000", invested_amount: "0.0000" });
        expect(Number(await spendableWallet(tx, A.contactId))).toBe(400);
        expect(await liveDealOf(tx, pur.id)).toBeNull();

        // a new deal, then some of the stock goes out: it can't be undone any more
        const d2 = await deal(pur.id, [{ investorId: A.id, amount: 900, sharePct: 50 }]);
        expect(await inv(A.id)).toMatchObject({ locked_amount: "0.0000", invested_amount: "900.0000" });
        await tx.execute(sql`update stock_layers set qty_remaining = qty_remaining - 1 where source_document_id = ${pur.id}`);
        expect(await refused(tx as never, () => undoDealTx(tx, session, { id: d2.id, reason: null }))).toMatch(/already sold/);

        const kinds = await tx.execute<{ kind: string }>(sql`select kind from investor_entries where investor_id = ${A.id} order by id`);
        expect(kinds.map((k) => k.kind)).toEqual(["lock", "invest", "capital_return", "invest"]);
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
