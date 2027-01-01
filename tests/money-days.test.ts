import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { DEFAULT_ROLES, PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { checkDiff, dayLine, totalDiff } from "../src/lib/payments/money-day";
import { assertDayOpen, assertDayTakesTransfers } from "../src/lib/services/day-lock";
import { closeDaySchema, closeDayTx, startDaySchema, startDayTx, verifyDayTx } from "../src/lib/services/money-days";
import { transferSchema, transferTx } from "../src/lib/services/transfers";

/** Daily money report (docs/modules/payments.md §3f): start, close and verify a branch's day. */
describe("the day's figures", () => {
  it("a line adds up, whatever the kinds", () => {
    const l = dayLine(1, "Cash", "100.10", [{ kind: "in", amount: "50.2" }, { kind: "in", amount: "-5" }, { kind: "out", amount: "-20" }, { kind: "move", amount: "-10" }, { kind: "diff", amount: "0.3" }]);
    expect(l.sums).toEqual({ in: "45.20", out: "-20.00", share: "0.00", move: "-10.00", diff: "0.30" }); expect(l.end).toBe("115.60");
  });
  it("short and extra", () => {
    const c = (expected: string, counted: string) => ({ name: "x", kind: "cash", cash: true, expected, counted });
    expect(checkDiff(c("100.30", "100.1")).toFixed(2)).toBe("-0.20"); expect(totalDiff([c("5", "7"), c("5", "4")]).toFixed(2)).toBe("1.00");
  });
  it("an empty box is not a count", () => {
    const ok = (counted: string) => closeDaySchema.safeParse({ id: 1, counts: [{ name: "Cash", expected: "0", counted }] }).success;
    expect([ok("0"), ok("12.50"), ok(""), ok("-1"), ok("1.234")]).toEqual([true, true, false, false, false]);
  });
  it("the counter counts, a manager verifies", () => {
    const may = (role: string) => ["account.day_view", "account.day_count", "account.day_verify"].map((k) => DEFAULT_ROLES[role]!(k));
    expect(may("Cashier")).toEqual([false, true, false]); expect(may("Manager")).toEqual([true, true, true]); expect(may("Accountant")).toEqual([true, true, true]); expect(may("Technician")).toEqual([false, false, false]);
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("a branch's day", () => {
  it("start, close, send back, verify, open again", { timeout: 40000 }, async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx: Tx) => {
        const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, B = business.id;
        const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
        const userId = await one(sql`select id from users where business_id = ${B} order by id limit 1`);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, userId) }))!;
        const branch = (name: string) => one(sql`insert into locations (business_id, name) values (${B}, ${name}) returning id`);
        const east = await branch("D-East"), west = await branch("D-West"), hill = await branch("D-Hill");
        const acc = (name: string, at: number | null) => one(sql`insert into payment_accounts (business_id, name, location_id, opening_balance) values (${B}, ${name}, ${at}, 0) returning id`);
        const till = await acc("D-Till", null), eCash = await acc("D-East cash", east), eBank = await acc("D-East bank", east);
        // the business's own cash method stands aside, so the test's is the drawer everywhere
        await tx.execute(sql`update payment_methods set is_active = false where business_id = ${B} and is_cash`);
        const method = (name: string, kind: string, cash: boolean, to: number) => one(sql`insert into payment_methods (business_id, name, code, kind, is_cash, default_account_id) values (${B}, ${name}, ${name.toLowerCase()}, ${kind}, ${cash}, ${to}) returning id`);
        const cash = await method("D-Cash", "cash", true, till), upi = await method("D-UPI", "upi", false, till);
        await tx.execute(sql`update locations set default_payment_accounts = ${JSON.stringify({ own: true, methods: [{ methodId: cash, accountId: eCash, off: false }] })}::jsonb where id = ${east}`);
        const session = (locationIds: number[], off: string[] = ["location.access_all"]) => ({ user: { ...userRow, maxSalesDiscountPercent: null }, business, permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => !off.includes(k))), denied: new Set<string>(), locationIds, enabledModules: new Set() }) as unknown as Session;
        const inEast = session([east]), inWest = session([west]);
        const bad = (fn: (sp: Tx) => Promise<unknown>) => expect(tx.transaction(fn)).rejects;
        /** money entered now (each in its own moment, as real ones are) */
        const pay = (at: number, m: number, a: number, dir: string, amount: number) => one(sql`insert into payments (business_id, location_id, direction, payment_method_id, account_id, amount, paid_at, created_by, created_at) values (${B}, ${at}, ${dir}, ${m}, ${a}, ${amount}, clock_timestamp(), ${userId}, clock_timestamp()) returning id`);
        const bal = async (id: number) => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum(case when direction = 'in' then amount else -amount end), 0) as v from payments where account_id = ${id} and deleted_at is null`))[0]!.v);
        const day = async (id: number) => (await tx.query.moneyDays.findFirst({ where: (d, { eq }) => eq(d.id, id) }))!;
        const start = (t: Tx, who: Session, v: object) => startDayTx(t, who, startDaySchema.parse(v));
        const close = (t: Tx, who: Session, id: number, counts: Array<[string, string, string]>, note: string | null = null) => closeDayTx(t, who, closeDaySchema.parse({ id, note, counts: counts.map(([name, expected, counted]) => ({ name, expected, counted })) }));
        /** the day so far becomes yesterday's */
        const toYesterday = async (at: number) => { await tx.execute(sql`update money_days set day = day - 1 where location_id = ${at}`); await tx.execute(sql`update payments set paid_at = paid_at - interval '1 day' where location_id = ${at}`); };

        // the first count is where the drawer starts: nothing to compare it with, nothing posted
        await bad((t) => start(t, inWest, { locationId: east, counted: "500" })).toThrow(/No access/);
        await bad((t) => start(t, session([east], ["location.access_all", "account.day_count"]), { locationId: east, counted: "500" })).toThrow();
        await bad((t) => start(t, inEast, { locationId: east })).toThrow(/Count the cash/);
        const d1 = Number((await start(tx, inEast, { locationId: east, counted: "500" })).id);
        expect((await day(d1)).openingPaymentId).toBeNull();
        await bad((t) => start(t, inEast, { locationId: east, counted: "500" })).toThrow(/already started/);

        // cash of the day, a UPI receipt, and another branch's cash that is none of this drawer's
        await pay(east, cash, eCash, "in", 300); await pay(east, cash, eCash, "out", 50); await pay(east, upi, till, "in", 120); await pay(west, cash, till, "in", 999);
        // the count is compared with what the person saw: money that came in since is not slipped in
        await bad((t) => close(t, inEast, d1, [["D-Cash", "700.00", "750"], ["D-UPI", "120.00", "120"]])).toThrow(/while you were counting/);
        await bad((t) => close(t, inEast, d1, [["D-Cash", "750.00", "740"], ["D-UPI", "120.00", "120"]])).toThrow(/Write the reason/);
        const reg = await one(sql`insert into cash_registers (business_id, location_id, user_id, opening_amount) values (${B}, ${east}, ${userId}, 0) returning id`);
        await bad((t) => close(t, inEast, d1, [["D-Cash", "750.00", "750"], ["D-UPI", "120.00", "120"]])).toThrow(/Close the cash register of/);
        await tx.execute(sql`update cash_registers set status = 'closed' where id = ${reg}`);
        await close(tx, inEast, d1, [["D-Cash", "750.00", "740"], ["D-UPI", "120.00", "120"]], "Wrong change");
        expect(await bal(eCash)).toBe(240); // 250 less the 10 that is not there
        const closed = await day(d1);
        expect(closed.status).toBe("closed"); expect(totalDiff(closed.checks).toFixed(2)).toBe("-10.00");
        const [entry] = await tx.execute<{ d: string; a: string; k: string }>(sql`select direction d, amount::text a, ledger_key k from payments where id = ${closed.closingPaymentId}`);
        expect([entry!.d, Number(entry!.a), entry!.k]).toEqual(["out", 10, "sys:cash_short_excess"]);

        // sent back: the difference is taken off and staff count again
        await bad((t) => verifyDayTx(t, session([east], ["location.access_all", "account.day_verify"]), { id: d1, step: "verify" })).toThrow();
        await bad((t) => verifyDayTx(t, inWest, { id: d1, step: "verify" })).toThrow(/No access/);
        await verifyDayTx(tx, inEast, { id: d1, step: "send_back" });
        expect(await bal(eCash)).toBe(250);
        await close(tx, inEast, d1, [["D-Cash", "750.00", "745"], ["D-UPI", "120.00", "120"]], "Found five");
        expect(await bal(eCash)).toBe(245);

        // closed: no more transfers today, bills still go in
        await bad((t) => transferTx(t, inEast, transferSchema.parse({ reason: "self", locationId: east, fromAccountId: eCash, toAccountId: eBank, amount: "5", clientKey: "day-test-1", note: null }))).toThrow(/already closed for today/);
        await bad((t) => assertDayTakesTransfers(t, B, east, new Date())).toThrow(/next day/);
        await verifyDayTx(tx, inEast, { id: d1, step: "verify" });
        await assertDayOpen(tx, B, { id: east }, new Date()); // a customer paying now is still served
        await bad((t) => assertDayOpen(t, B, { id: east, existing: true }, new Date())).toThrow(/verified for D-East/);
        await bad((t) => verifyDayTx(t, inEast, { id: d1, step: "send_back" })).toThrow(/already verified/);

        // the next day starts from the last count and the cash entered since
        await toYesterday(east);
        await bad((t) => assertDayOpen(t, B, { id: east }, new Date(Date.now() - 86_400_000))).toThrow(/A manager can open it again/);
        await assertDayOpen(tx, B, { id: west }, new Date(Date.now() - 86_400_000));
        await verifyDayTx(tx, inEast, { id: d1, step: "open_again" });
        await assertDayOpen(tx, B, { id: east }, new Date(Date.now() - 86_400_000));
        expect((await day(d1)).status).toBe("closed"); // the count stays
        await pay(east, cash, eCash, "in", 20);
        await bad((t) => start(t, inEast, { locationId: east, counted: "765", seen: "745.00" })).toThrow(/while you were counting/);
        await bad((t) => start(t, inEast, { locationId: east, counted: "760", seen: "765.00" })).toThrow(/Write the reason/);
        const d2 = Number((await start(tx, inEast, { locationId: east, counted: "760", seen: "765.00", note: "Taxi, no bill" })).id);
        expect(await bal(eCash)).toBe(260);
        await bad((t) => verifyDayTx(t, inEast, { id: d1, step: "send_back" })).toThrow(/has already started/);
        // counted money that is removed later is missing from the drawer
        const gone = await pay(east, cash, eCash, "in", 40);
        await tx.execute(sql`update payments set deleted_at = clock_timestamp() where id = ${gone}`);
        await close(tx, inEast, d2, [["D-Cash", "760.00", "760"]]);
        expect((await day(d2)).closingPaymentId).toBeNull();

        // two branches on the master's till: each counts only its own cash; a day left open is closed before the next
        const w1 = Number((await start(tx, inWest, { locationId: west, counted: "100" })).id), h1 = Number((await start(tx, session([hill]), { locationId: hill, counted: "50" })).id);
        await pay(west, cash, till, "in", 30); await pay(hill, cash, till, "in", 7);
        await close(tx, session([hill]), h1, [["D-Cash", "57.00", "57"]]);
        await toYesterday(west);
        await bad((t) => start(t, inWest, { locationId: west, counted: "130" })).toThrow(/still open for D-West/);
        await close(tx, inWest, w1, [["D-Cash", "130.00", "130"]]);
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
