import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { spendableWallet, walletBalance, walletLocked } from "../src/lib/services/customer-balance";
import { refundContactTx, refundSchema } from "../src/lib/services/settle-post";
import { editWalletEntryTx, walletEditSchema } from "../src/lib/services/wallet-post";
import { createInvestorTx, investorSchema, lockSchema, moveLockTx } from "../src/lib/services/investors";

/**
 * modules/investments.md Phase 1 — money locked for investments stays in the wallet but can't pay the investor's own
 * bills, be withdrawn or be edited away. Against DATABASE_URL, in one transaction that is rolled back.
 */
// the services refuse a session not built by getSession(); this test builds its own
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

/** The AppError message a call throws, inside a savepoint so the outer transaction stays usable. */
async function refused(tx: { transaction: <T>(f: (t: never) => Promise<T>) => Promise<T> }, f: () => Promise<unknown>): Promise<string> {
  try { await tx.transaction(async () => { await f(); }); } catch (e) { return (e as Error).message; }
  return "";
}

run("investors: lock wallet money", () => {
  it("locks up to the free wallet, caps spends, withdrawals and edits at the free part", async () => {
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

        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${business.id}, 'T-invest', 'T-INVEST', ${unit!.id}, false) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${business.id}, ${p!.id}, 'T-INVEST', 100) returning id`);
        const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'customer', 'T-Investor', '9000055555') returning id`);
        const [supp] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${business.id}, 'supplier', 'T-Supplier', '9000055556') returning id`);
        const [walkIn] = await tx.execute<{ id: number }>(sql`select id from contacts where business_id = ${business.id} and is_default limit 1`);
        const C = Number(cust!.id);
        const [top] = await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by)
          values (${business.id}, ${L}, ${C}, 'in', ${cash!.id}, 1000, now() - interval '1 day', ${user.id}) returning id`);
        const wallet = async () => Number(await walletBalance(tx, C));
        const free = async () => Number(await spendableWallet(tx, C));
        const locked = async () => Number(await walletLocked(tx, C));
        const sale = (qty: number, walletAmount: number) => saleSchema.parse({
          status: "final", subType: "invoice", contactId: C, locationId: L, walletAmount,
          lines: [{ variationId: Number(v!.id), quantity: qty, unitPrice: 100, priceMode: "inclusive" }], payments: [],
        });

        // who can be an investor
        if (walkIn) expect(await refused(tx as never, () => createInvestorTx(tx, session, investorSchema.parse({ contactId: Number(walkIn.id), defaultSharePct: 40 })))).toMatch(/walk-in/);
        expect(await refused(tx as never, () => createInvestorTx(tx, session, investorSchema.parse({ contactId: Number(supp!.id), defaultSharePct: 40 })))).toMatch(/supplier only/);
        const { id } = await createInvestorTx(tx, session, investorSchema.parse({ contactId: C, defaultSharePct: 40 }));
        expect(await refused(tx as never, () => createInvestorTx(tx, session, investorSchema.parse({ contactId: C, defaultSharePct: 30 })))).toMatch(/already an investor/);
        expect(await free()).toBe(1000);

        // lock ≤ free, unlock ≤ locked
        const lock = (amount: number | null, kind: "lock" | "unlock" = "lock") => moveLockTx(tx, session, lockSchema.parse({ id, amount }), kind);
        expect(await refused(tx as never, () => lock(1200))).toMatch(/Only 1000.00 of the wallet is free/);
        expect((await lock(700)).free).toBe("300.00");
        expect(await locked()).toBe(700);
        expect(await wallet()).toBe(1000); // locking does not move money
        expect(await refused(tx as never, () => lock(800, "unlock"))).toMatch(/Only 700.00 is locked/);
        expect((await lock(100, "unlock")).locked).toBe("600.00");
        expect(await free()).toBe(400);

        // a bill from the wallet takes only the free part
        const a = await saveSaleTx(tx, session, sale(5, 500));
        const [doc] = await tx.execute<{ paid_total: string }>(sql`select paid_total from documents where id = ${a.id}`);
        expect(Number(doc!.paid_total)).toBe(400);
        expect(await wallet()).toBe(600);
        expect(await free()).toBe(0);
        expect(await locked()).toBe(600);
        expect(await refused(tx as never, () => lock(1))).toMatch(/Nothing is free/);

        // a withdrawal can't take locked money
        const refund = (amount: number) => refundContactTx(tx, session, refundSchema.parse({ contactId: C, side: "customer", amount, paymentMethodId: Number(cash!.id), paidAt: new Date().toISOString().slice(0, 10) }));
        expect(await refused(tx as never, () => refund(50))).toMatch(/Nothing is held/);
        await lock(200, "unlock");
        expect(await refused(tx as never, () => refund(250))).toMatch(/Only 200.00 is held/);
        await refund(150);
        expect(await wallet()).toBe(450);
        expect(await free()).toBe(50);

        // the top-up can't be edited down below what is locked — make it the latest entry, then try
        await tx.execute(sql`delete from payment_allocations where payment_id in (select id from payments where contact_id = ${C})`);
        await tx.execute(sql`delete from payments where contact_id = ${C} and id <> ${top!.id}`);
        expect(await wallet()).toBe(1000);
        await lock(null); // Lock all
        expect(await locked()).toBe(1000);
        const edit = (amount: number) => editWalletEntryTx(tx, session, walletEditSchema.parse({ contactId: C, side: "customer", paymentId: Number(top!.id), amount, paymentMethodId: Number(cash!.id), paidAt: new Date().toISOString().slice(0, 10) }), "top_up");
        expect(await refused(tx as never, () => edit(900))).toMatch(/locked/i);
        await lock(200, "unlock");
        await edit(900);
        expect(await wallet()).toBe(900);
        expect(await free()).toBe(100);

        const entries = await tx.execute<{ kind: string }>(sql`select kind from investor_entries where investor_id = ${id} order by id`);
        expect(entries.map((e) => e.kind)).toEqual(["lock", "unlock", "unlock", "lock", "unlock"]);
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
