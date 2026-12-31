import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { DEFAULT_ROLES, PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { cancelMoneyVoucherTx } from "../src/lib/services/money-post";
import { registerTotals } from "../src/lib/services/register";
import { confirmTransferTx, takeBackTransferTx, transferSchema, transferTx } from "../src/lib/services/transfers";
import { fromAccounts, isAccountOf, toAccounts, transferLine } from "../src/lib/payments/transfers";

/** Transfer money (docs/modules/payments.md §3e): the reason decides the accounts, what is posted and who may do it. */
describe("which accounts a reason may use", () => {
  const till = { id: 1, name: "Till", locationId: null }, bank = { id: 2, name: "Bank", locationId: null };
  const e1 = { id: 3, name: "East cash", locationId: 7 }, e2 = { id: 4, name: "East bank", locationId: 7 };
  const all = [till, bank, e1, e2];
  const ids = (l: Array<{ id: number }>) => l.map((a) => a.id);
  it("a branch with its own accounts, and one on the master's", () => {
    expect(ids(fromAccounts(all, 7, false, "self"))).toEqual([3, 4]);
    expect(ids(fromAccounts(all, 7, false, "adjust"))).toEqual([3, 4]);
    expect(ids(fromAccounts(all, 7, true, "adjust"))).toEqual([1, 2, 3, 4]); // the owner can correct a master account from here
    expect(ids(fromAccounts(all, 8, false, "self"))).toEqual([1, 2]);
    expect(ids(toAccounts(all, 7, true, "self", e1))).toEqual([4]);
    expect(ids(toAccounts(all, 7, false, "master", e1))).toEqual([1, 2]);
    expect(ids(toAccounts(all, 7, false, "master", till))).toEqual([3, 4]);
    expect(isAccountOf(all, till, 8)).toBe(true); expect(isAccountOf(all, till, 7)).toBe(false); expect(isAccountOf(all, e1, 8)).toBe(false);
  });
  it("one line each", () => {
    const t = { from: "East cash", to: "Bank", who: null, note: null };
    expect(transferLine({ ...t, reason: "self" })).toBe("Self transfer to Bank");
    expect(transferLine({ ...t, reason: "branch" }, true)).toBe("Received from East cash");
    expect(transferLine({ ...t, reason: "share", who: "Priya", note: "December 2026" })).toBe("Profit share to Priya, December 2026");
  });
  it("a reason and a period are asked for", () => {
    const base = { locationId: 1, fromAccountId: 1, amount: "5", clientKey: "abcdefgh" };
    const paths = (v: object) => { const r = transferSchema.safeParse({ ...base, ...v }); return r.success ? [] : r.error.issues.map((i) => i.path.join(".")); };
    expect(paths({ reason: "adjust" })).toEqual(["note"]);
    expect(paths({ reason: "share" })).toEqual(["note", "personId"]);
    expect(paths({ reason: "self" })).toEqual(["toAccountId"]);
    expect(paths({ reason: "self", toAccountId: 2, amount: "-5" })).toContain("amount");
  });
  it("adjustments and profit shares are for managers and accounts, not the counter", () => {
    for (const k of ["account.adjust", "account.share_profit"]) {
      expect(DEFAULT_ROLES.Manager!(k)).toBe(true); expect(DEFAULT_ROLES.Accountant!(k)).toBe(true); expect(DEFAULT_ROLES.Cashier!(k)).toBe(false);
    }
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("transfers with a reason", () => {
  it("self, master, branch, adjustment and profit share", { timeout: 40000 }, async () => {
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
        const east = await branch("T-East"), west = await branch("T-West"), main = await branch("T-Main"), hill = await branch("T-Hill");
        const acc = (name: string, at: number | null, opening: number) => one(sql`insert into payment_accounts (business_id, name, location_id, opening_balance) values (${B}, ${name}, ${at}, ${opening}) returning id`);
        const till = await acc("T-Till", null, 1000), bank = await acc("T-Bank", null, 5000);
        const eCash = await acc("T-East cash", east, 500), eBank = await acc("T-East bank", east, 0), wCash = await acc("T-West cash", west, 0);
        const cash = await one(sql`insert into payment_methods (business_id, name, code, kind, is_cash, default_account_id) values (${B}, 'T-Cash', 't-cash', 'cash', true, ${till}) returning id`);
        await tx.execute(sql`update locations set default_payment_accounts = ${JSON.stringify({ own: true, methods: [{ methodId: cash, accountId: eCash, off: false }] })}::jsonb where id = ${east}`);
        const session = (locationIds: number[], off: string[] = ["location.access_all"]) => ({ user: { ...userRow, maxSalesDiscountPercent: null }, business, permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => !off.includes(k))), denied: new Set<string>(), locationIds, enabledModules: new Set() }) as unknown as Session;
        const owner = session([], []), inEast = session([east]), inWest = session([west]), inMain = session([main]);
        let n = 0;
        const move = (t: Tx, who: Session, v: object) => transferTx(t, who, transferSchema.parse({ clientKey: `transfer-${++n}`, note: null, ...v }));
        const bad = (fn: (sp: Tx) => Promise<unknown>) => expect(tx.transaction(fn)).rejects;
        const bal = async (id: number) => Number((await tx.execute<{ v: string }>(sql`select a.opening_balance + coalesce((select sum(case when p.direction = 'in' then p.amount else -p.amount end) from payments p where p.account_id = a.id and p.deleted_at is null), 0) as v from payment_accounts a where a.id = ${id}`))[0]!.v);
        const legs = async (voucher: number) => (await tx.execute<{ d: string; a: number; l: number; k: string | null; t: string | null; r: number | null }>(sql`select direction d, account_id::int a, location_id::int l, ledger_key k, transfer_id t, cash_register_id::int r from payments where voucher_id = ${voucher} and deleted_at is null order by id`)).map((r) => ({ ...r }));

        // self: both legs at once; the cash leg is on the cashier's open register, the bank leg is not
        const reg = await one(sql`insert into cash_registers (business_id, location_id, user_id, opening_amount) values (${B}, ${east}, ${userId}, 500) returning id`);
        const self = { reason: "self", locationId: east, fromAccountId: eCash, toAccountId: eBank, amount: "200", clientKey: "same-form-1" };
        const v1 = await move(tx, inEast, self);
        expect(await move(tx, inEast, self)).toEqual(v1); // sent twice, posted once
        expect([await bal(eCash), await bal(eBank)]).toEqual([300, 200]);
        const l1 = await legs(v1.id);
        expect(l1.map((l) => [l.d, l.a, l.r])).toEqual([["out", eCash, reg], ["in", eBank, null]]);
        expect(l1[0]!.t).toBeTruthy(); expect(l1[0]!.t).toBe(l1[1]!.t);
        expect((await registerTotals(tx, reg)).cashNet).toBe("-200.00");

        // never more than the account has, and only this branch's accounts
        await bad((sp) => move(sp, inEast, { ...self, clientKey: "other-key", amount: "300.01" })).toThrow(/Only .*300\.00 in T-East cash/);
        await bad((sp) => move(sp, inEast, { ...self, clientKey: "other-key", fromAccountId: wCash })).toThrow(/account of this branch/);
        await bad((sp) => move(sp, inEast, { ...self, clientKey: "other-key", toAccountId: bank })).toThrow(/same branch/);
        await bad((sp) => move(sp, inEast, { ...self, clientKey: "other-key", locationId: west })).toThrow(/No access/);
        await bad((sp) => move(sp, session([east], ["location.access_all", "account.transfer"]), { ...self, clientKey: "other-key" })).toThrow();

        // the master: to it and from it; a branch person isn't told what the master holds
        await move(tx, inEast, { reason: "master", locationId: east, fromAccountId: eBank, toAccountId: bank, amount: "50" });
        await move(tx, inEast, { reason: "master", locationId: east, fromAccountId: till, toAccountId: eCash, amount: "100" });
        expect([await bal(eBank), await bal(bank), await bal(till), await bal(eCash)]).toEqual([150, 5050, 900, 400]);
        await bad((sp) => move(sp, inEast, { reason: "master", locationId: east, fromAccountId: till, toAccountId: eCash, amount: "9999" })).toThrow("Not enough money in T-Till");
        await bad((sp) => move(sp, inEast, { reason: "master", locationId: east, fromAccountId: eCash, toAccountId: eBank, amount: "1" })).toThrow(/master account/);

        // another branch: it leaves now, lands when that branch confirms — and only that branch, once
        const v2 = await move(tx, inEast, { reason: "branch", locationId: east, fromAccountId: eCash, toLocationId: west, toAccountId: wCash, amount: "150", note: "For change" });
        expect([await bal(eCash), await bal(wCash)]).toEqual([250, 0]);
        expect((await legs(v2.id)).map((l) => l.d)).toEqual(["out"]);
        await bad((sp) => confirmTransferTx(sp, inEast, v2.id)).toThrow(/sent to confirms/);
        await bad((sp) => confirmTransferTx(sp, inMain, v2.id)).toThrow("Transfer not found");
        await bad((sp) => takeBackTransferTx(sp, inWest, v2.id, "not ours")).toThrow(/sent the money takes it back/);
        await confirmTransferTx(tx, inWest, v2.id);
        expect(await bal(wCash)).toBe(150);
        const l2 = await legs(v2.id);
        expect(l2.map((l) => [l.d, l.l])).toEqual([["out", east], ["in", west]]); expect(l2[0]!.t).toBe(l2[1]!.t);
        await bad((sp) => confirmTransferTx(sp, inWest, v2.id)).toThrow(/already confirmed/);
        await bad((sp) => takeBackTransferTx(sp, inEast, v2.id, "changed my mind")).toThrow(/already confirmed/);
        await bad((sp) => cancelMoneyVoucherTx(sp, inEast, v2.id, "changed my mind")).toThrow(/other branch already has/);

        // taken back while on the way: as if it never left
        const v3 = await move(tx, inEast, { reason: "branch", locationId: east, fromAccountId: eCash, toLocationId: main, toAccountId: till, amount: "50" }); // T-Main works on the master's till
        expect(await bal(eCash)).toBe(200);
        await takeBackTransferTx(tx, inEast, v3.id, "sent by mistake");
        expect(await bal(eCash)).toBe(250);
        await bad((sp) => confirmTransferTx(sp, inMain, v3.id)).toThrow(/taken back/);
        await bad((sp) => move(sp, inMain, { reason: "branch", locationId: main, fromAccountId: till, toLocationId: hill, toAccountId: bank, amount: "5" })).toThrow(/Both branches use the master/);
        await bad((sp) => move(sp, inEast, { reason: "branch", locationId: east, fromAccountId: eCash, toLocationId: west, toAccountId: till, amount: "5" })).toThrow(/account of that branch/);

        // adjustment: up or down, against Cash Short / Excess
        const v4 = await move(tx, inEast, { reason: "adjust", locationId: east, fromAccountId: eCash, change: "less", amount: "20", note: "Counted again" });
        const v5 = await move(tx, inEast, { reason: "adjust", locationId: east, fromAccountId: eCash, change: "more", amount: "5000", note: "Opening was never set" });
        expect(await bal(eCash)).toBe(5230);
        expect([...(await legs(v4.id)), ...(await legs(v5.id))].map((l) => [l.d, l.k, l.t])).toEqual([["out", "sys:cash_short_excess", null], ["in", "sys:cash_short_excess", null]]);

        // profit share: a new person gets a capital ledger once; never an expense
        const share = { reason: "share", locationId: east, fromAccountId: eCash, amount: "1000", note: "December 2026" };
        const v6 = await move(tx, inEast, { ...share, personName: "T-Priya" });
        const person = await one(sql`select id from ledgers where business_id = ${B} and name = 'T-Priya' and group_key = 'capital'`);
        await move(tx, inEast, { ...share, personName: "t-priya" });
        await move(tx, inEast, { ...share, personId: person });
        expect(await one(sql`select count(*) id from ledgers where business_id = ${B} and lower(name) = 't-priya'`)).toBe(1);
        expect((await legs(v6.id)).map((l) => [l.d, l.k])).toEqual([["out", `ledger:${person}`]]);
        expect(await one(sql`select count(*) id from documents where business_id = ${B} and type = 'expense' and location_id = ${east}`)).toBe(0);
        const loan = await one(sql`insert into ledgers (business_id, name, group_key) values (${B}, 'T-Loan', 'loans_liab') returning id`);
        await bad((sp) => move(sp, inEast, { ...share, personId: loan })).toThrow(/Pick who/);
        await bad((sp) => move(sp, session([east], ["location.access_all", "account.share_profit"]), { ...share, personId: person })).toThrow();

        // the owner corrects a master account from a branch that has its own; the branch's people can't
        const fix = { reason: "adjust", locationId: east, fromAccountId: bank, change: "less", amount: "50", note: "Bank charge" };
        await bad((sp) => move(sp, inEast, fix)).toThrow(/account of this branch/);
        await move(tx, owner, fix);
        expect(await bal(bank)).toBe(5000);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
