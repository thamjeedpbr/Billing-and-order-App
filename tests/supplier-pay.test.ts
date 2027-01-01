import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { DEFAULT_ROLES, PERMISSIONS } from "../src/lib/auth/permissions";
import { canPayDues, type Session } from "../src/lib/auth/session";
import { settleContactTx, settleSchema } from "../src/lib/services/settle-post";
import { seedPermissionRegistry } from "../src/lib/services/provision";
import { contactModes } from "../src/lib/services/money-post";
import { assertMayMove } from "../src/lib/services/wallet-post";

/**
 * Paying suppliers is its own key (payment.pay_supplier): counter staff take customer money only. The first registry
 * seed that adds the key gives it to every role holding pay_contact_due except Cashier. One transaction, rolled back.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

describe("supplier payments need their own key", () => {
  const sess = (keys: string[]) => ({ permissions: new Set(keys), denied: new Set<string>(), business: { enabledModules: {} }, locationIds: [] }) as unknown as Session;
  it("customers with pay_contact_due; suppliers need pay_supplier too", () => {
    const cashier = sess(["payment.pay_contact_due"]);
    expect(canPayDues(cashier, "in")).toBe(true);
    expect(canPayDues(cashier, "out")).toBe(false);
    expect(canPayDues(sess(["payment.pay_supplier"]), "out")).toBe(false);
    expect(canPayDues(sess(["payment.pay_contact_due", "payment.pay_supplier"]), "out")).toBe(true);
  });
  it("Many payments at once offers only what the user may post", () => {
    const cashier = sess(["payment.pay_contact_due", "payment.refund"]);
    expect(contactModes(cashier, "out", "supplier")).toEqual([]);
    expect(contactModes(cashier, "out", "both")).toEqual(["refund"]); // their customer advance back, not supplier dues
    expect(contactModes(cashier, "in", "customer")).toEqual(["dues", "advance", "opening"]);
    expect(contactModes(sess(["payment.pay_contact_due", "payment.pay_supplier"]), "out", "supplier")).toEqual(["dues", "advance", "opening"]);
  });
  it("a supplier wallet top-up (or its edit) needs pay_supplier", () => {
    const cashier = sess(["payment.pay_contact_due", "payment.refund"]);
    expect(() => assertMayMove(cashier, "supplier", "top_up")).toThrow(/pay_supplier/);
    expect(() => assertMayMove(cashier, "customer", "top_up")).not.toThrow();
    expect(() => assertMayMove(cashier, "supplier", "withdraw")).not.toThrow(); // money back from the supplier
    expect(() => assertMayMove(sess(["payment.pay_contact_due", "payment.pay_supplier"]), "supplier", "top_up")).not.toThrow();
  });
  it("default roles: Cashier no, Accountant and Manager yes", () => {
    expect(DEFAULT_ROLES.Cashier!("payment.pay_supplier")).toBe(false);
    expect(DEFAULT_ROLES.Cashier!("payment.pay_contact_due")).toBe(true);
    expect(DEFAULT_ROLES.Accountant!("payment.pay_supplier")).toBe(true);
    expect(DEFAULT_ROLES.Manager!("payment.pay_supplier")).toBe(true);
  });
});

run("supplier payments against the database", () => {
  it("refuses paying a supplier without the key, and grants it on first seed to all but Cashier", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const bid = business.id;
        const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
        const [sup] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'supplier', 'T-Supplier', '+919999911111') returning id`);
        const [m] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' order by id limit 1`);
        const keys = PERMISSIONS.map((p) => p.key).filter((k) => k !== "payment.pay_supplier");
        const counter = { user: userRow, business, permissions: new Set(keys), denied: new Set<string>(), locationIds: [] } as unknown as Session;
        const pay = settleSchema.parse({ contactId: Number(sup!.id), direction: "out", amount: 10, paymentMethodId: Number(m!.id), paidAt: new Date().toISOString().slice(0, 16) });
        await expect(settleContactTx(tx as never, counter, pay)).rejects.toThrow(/pay_supplier/);

        // first seed after the key appears: a Cashier role keeps customer money only, an Accountant role gets suppliers too
        // the seeded roles; deleting the key drops its grants (cascade), as on a database from before it existed
        const role = async (name: string) => Number((await tx.execute<{ id: number }>(sql`select id from roles where business_id = ${bid} and name = ${name} and deleted_at is null limit 1`))[0]!.id);
        const cashierRole = await role("Cashier"), accRole = await role("Accountant");
        await tx.execute(sql`delete from permissions where key = 'payment.pay_supplier'`);
        await tx.execute(sql`insert into role_permissions (role_id, permission_key) values (${cashierRole}, 'payment.pay_contact_due'), (${accRole}, 'payment.pay_contact_due') on conflict do nothing`);
        await seedPermissionRegistry(tx as never);
        const has = async (id: number) => (await tx.execute(sql`select 1 from role_permissions where role_id = ${id} and permission_key = 'payment.pay_supplier'`)).length > 0;
        expect(await has(cashierRole)).toBe(false);
        expect(await has(accRole)).toBe(true);
        // later seeds leave it alone: an admin who unticks it keeps it unticked
        await tx.execute(sql`delete from role_permissions where role_id = ${accRole} and permission_key = 'payment.pay_supplier'`);
        await seedPermissionRegistry(tx as never);
        expect(await has(accRole)).toBe(false);
        await expectContactBooks(tx);
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    } finally {
      await client.end();
    }
  });
});
