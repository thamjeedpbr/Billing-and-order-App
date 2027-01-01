import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { createExpenseTx } from "../src/lib/services/expense-post";
import { paymentMethodsFor } from "../src/lib/services/sale-post";
import { addBranchAccountTx, assertNotBranchAccount, saveBranchAccountsTx } from "../src/lib/services/branch-accounts";
import { branchRepick, payChoices } from "../src/lib/payments/branch-accounts";

/** Branch payment accounts (docs/modules/payments.md §Branch accounts): a branch on the master, or with its own methods and accounts. */
describe("what a payment screen offers", () => {
  const cash = { id: 1, name: "Cash", kind: "cash", defaultAccountId: 10 }, card = { id: 2, name: "Card", kind: "card", defaultAccountId: 11 }, credit = { id: 3, name: "Credit", kind: "credit" };
  const till = { id: 10, name: "Master cash" }, bank = { id: 11, name: "Master bank" };
  const b7 = { 7: { accountId: 20, off: false } };
  const methods = [{ ...cash, branches: b7 }, { ...card, branches: { 7: { accountId: null, off: true } } }, { ...credit, branches: { 7: {} } }];
  const accounts = [till, bank, { id: 20, name: "Seven cash", locationId: 7, reserved: true }];

  it("no branch has its own: the same lists come back", () => {
    const m = [cash, card], a = [till, bank];
    const r = payChoices(m, a, 7);
    expect(r.methods).toBe(m); expect(r.accounts).toBe(a);
    expect(branchRepick(m, 1)).toBeNull();
  });
  it("the branch: its methods, its account; another branch: the master's, without this branch's account", () => {
    const own = payChoices(methods, accounts, 7);
    expect(own.methods.map((m) => [m.id, (m as { defaultAccountId?: number }).defaultAccountId])).toEqual([[1, 20], [3, undefined]]);
    const other = payChoices(methods, accounts, 8);
    expect(other.methods).toHaveLength(3);
    expect(other.accounts.map((a) => a.id)).toEqual([10, 11]);
    expect(payChoices(methods, accounts, null).accounts.map((a) => a.id)).toEqual([10, 11]);
  });
  it("changing the branch keeps the method when it is there, else takes the first that moves money", () => {
    const at7 = payChoices(methods, accounts, 7).methods;
    expect(branchRepick(at7, "1")).toMatchObject({ method: { id: 1 }, accountId: 20 });
    expect(branchRepick(at7, 2)).toMatchObject({ method: { id: 1 }, accountId: 20 });
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("branch payment accounts", () => {
  it("set up, used by payments, refused elsewhere, back on the master", { timeout: 40000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx: Tx) => {
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
        const B = business.id;
        const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
        const userId = await one(sql`select id from users where business_id = ${B} order by id limit 1`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, userId) }))!;
        const branch = (name: string) => one(sql`insert into locations (business_id, name) values (${B}, ${name}) returning id`);
        const east = await branch("T-East"), west = await branch("T-West");
        const acc = (name: string) => one(sql`insert into payment_accounts (business_id, name) values (${B}, ${name}) returning id`);
        const till = await acc("T-Master cash"), bank = await acc("T-Master bank");
        const method = (name: string, kind: string, a: number) => one(sql`insert into payment_methods (business_id, name, code, kind, default_account_id) values (${B}, ${name}, ${name.toLowerCase()}, ${kind}, ${a}) returning id`);
        const cash = await method("T-Cash", "cash", till), card = await method("T-Card", "card", bank);
        const head = await one(sql`insert into expense_categories (business_id, name) values (${B}, 'T-Branch rent') returning id`);
        const session = (over: Partial<{ permissions: Set<string>; locationIds: number[] }> = {}) => ({ user: { ...userRow, maxSalesDiscountPercent: null }, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [east, west], ...over }) as unknown as Session;
        const me = session();
        const bad = (fn: (sp: Tx) => Promise<unknown>) => expect(tx.transaction(fn)).rejects;
        const spend = (sp: Tx, at: number, paymentMethodId: number, accountId: number | null = null) => createExpenseTx(sp, me, { expenseCategoryId: head, locationId: at, docDate: new Date().toISOString().slice(0, 10), amount: 50, taxAmount: 0,
          contactId: null, expenseForUserId: null, referenceNo: null, notes: null, payNow: true, paymentMethodId, accountId, paymentRef: null });
        const landed = async (at: number, m: number, a: number | null = null) => { const e = await spend(tx, at, m, a); return one(sql`select account_id id from payments where id = ${e.paymentIds[0]!}`); };

        // before any setup: the master's, anywhere
        expect(await landed(east, cash)).toBe(till);

        // East gets its own drawer, and takes no card
        const drawer = await addBranchAccountTx(tx, me, { locationId: east, name: "T-East cash", type: "cash", upiId: null, openingBalance: 0 });
        await bad((sp) => addBranchAccountTx(sp, me, { locationId: east, name: "t-east CASH", type: "cash", upiId: null, openingBalance: 0 })).toThrow(/already an account/);
        const setup = { locationId: east, own: true, methods: [{ methodId: cash, accountId: drawer.id, off: false }, { methodId: card, accountId: null, off: true }] };
        await saveBranchAccountsTx(tx, me, setup);
        expect(await landed(east, cash)).toBe(drawer.id);
        expect(await landed(west, cash)).toBe(till);
        await bad((sp) => spend(sp, east, card)).toThrow(/T-Card/);
        await bad((sp) => spend(sp, west, cash, drawer.id)).toThrow(/T-East cash/);
        expect(await landed(west, card)).toBe(bank);

        // online payments and investors' money keep the business's own way
        const pays = [{ paymentMethodId: card, accountId: null, amount: 1, referenceNo: null, tendered: null }];
        await expect(paymentMethodsFor(tx, B, pays, { locationId: east, anyBranch: true })).resolves.toBeTruthy();

        // the setup screen's own rules
        await bad((sp) => saveBranchAccountsTx(sp, me, { locationId: west, own: true, methods: [{ methodId: cash, accountId: drawer.id, off: false }] })).toThrow(/another branch/);
        const active = await tx.execute<{ id: string }>(sql`select id from payment_methods where business_id = ${B} and is_active and deleted_at is null and kind <> 'credit'`);
        await bad((sp) => saveBranchAccountsTx(sp, me, { locationId: west, own: true, methods: active.map((m) => ({ methodId: Number(m.id), accountId: null, off: true })) })).toThrow(/at least one way to pay/);
        await bad((sp) => saveBranchAccountsTx(sp, session({ permissions: new Set(["dashboard.view"]) }), setup)).toThrow();
        const westOnly = session({ locationIds: [west], permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "location.access_all")) });
        await bad((sp) => saveBranchAccountsTx(sp, westOnly, setup)).toThrow(/Branch not found/);

        // an account in use stays open and with its branch
        await expect(assertNotBranchAccount(tx, B, drawer.id)).rejects.toThrow(/T-East takes payments/);
        await expect(assertNotBranchAccount(tx, B, drawer.id, west)).rejects.toThrow(/T-East takes payments/);
        await expect(assertNotBranchAccount(tx, B, drawer.id, east)).resolves.toBeUndefined();

        // back on the master: new payments go there, the earlier one stays where it was
        await saveBranchAccountsTx(tx, me, { ...setup, own: false });
        expect(await landed(east, cash)).toBe(till);
        expect(await landed(east, card)).toBe(bank);
        expect(await one(sql`select count(*) id from payments where account_id = ${drawer.id}`)).toBe(1);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
