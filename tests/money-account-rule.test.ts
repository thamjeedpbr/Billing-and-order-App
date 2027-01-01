import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { createExpenseTx } from "../src/lib/services/expense-post";
import { paymentMethodsFor, requireAccounts } from "../src/lib/services/sale-post";

/**
 * Money lands in an account (sale-post paymentMethodsFor): a method with no default account and none picked uses the
 * business's only account that fits the method, and is refused with none or several. Bills (looseAccount) are never
 * refused; module dialogs (requireAccounts) must pick one. A made-up method kind keeps the seeded accounts out of the fit.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx); await expectContactBooks(tx);
    throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const user = (await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`))[0]!;
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(user.id)) }))!;
  const [cat] = await tx.execute<{ id: number }>(sql`insert into expense_categories (business_id, name) values (${bid}, ${"T-head " + Math.random()}) returning id::int`);
  const kind = "tpay" + Math.floor(Math.random() * 1e6);
  const [method] = await tx.execute<{ id: number }>(sql`insert into payment_methods (business_id, name, kind, code) values (${bid}, 'T-Pay', ${kind}, ${kind}) returning id::int`);
  const [type] = await tx.execute<{ id: number }>(sql`insert into account_types (business_id, name) values (${bid}, ${kind}) returning id::int`);
  const account = async (name: string, fits: boolean) => Number((await tx.execute<{ id: number }>(sql`insert into payment_accounts (business_id, name, account_type_id) values (${bid}, ${name}, ${fits ? type!.id : null}) returning id::int`))[0]!.id);
  const L = Number(loc!.id), M = Number(method!.id);
  const session = { user: { ...userRow, maxSalesDiscountPercent: null }, business, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
  const expense = (accountId: number | null) => createExpenseTx(tx, session, {
    expenseCategoryId: Number(cat!.id), locationId: L, docDate: new Date().toISOString().slice(0, 10), amount: 50, taxAmount: 0, contactId: null, expenseForUserId: null,
    referenceNo: null, notes: null, payNow: true, paymentMethodId: M, accountId, paymentRef: null,
  });
  const accountOf = async (paymentId: number | null) => (await tx.execute<{ a: number | null }>(sql`select account_id::int a from payments where id = ${paymentId}`))[0]!.a;
  const line = (accountId: number | null = null) => [{ paymentMethodId: M, accountId, amount: 1, referenceNo: null, tendered: null }];
  return { bid, M, account, expense, accountOf, line };
}

run("money needs an account", () => {
  it("no fitting account: refused, unless picked; bills are never refused", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const other = await f.account("T-Unrelated", false);
      await expect(f.expense(null)).rejects.toThrow(/Pick the account the T-Pay money goes into/);
      const picked = await f.expense(other);
      expect(await f.accountOf(picked.paymentId)).toBe(other);
      // a bill (POS / tablet) keeps its old rule: never refused, nothing filled in
      const [m] = await paymentMethodsFor(tx, f.bid, f.line(), { locationId: null, looseAccount: true });
      expect(m!.defaultAccountId).toBeNull();
    });
  });

  it("the only fitting account is used when none is picked; several need a pick", { timeout: 30000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const one = await f.account("T-Pay wallet", true);
      const e = await f.expense(null);
      expect(await f.accountOf(e.paymentId)).toBe(one);
      // module dialogs post with their own lookup, so they must pick even when one fits
      await expect(requireAccounts(tx, f.bid, null, [{ paymentMethodId: f.M, accountId: null }])).rejects.toThrow(/Pick the account/);
      await f.account("T-Pay second", true);
      await expect(f.expense(null)).rejects.toThrow(/Pick the account/);
      const e2 = await f.expense(one);
      expect(await f.accountOf(e2.paymentId)).toBe(one);
    });
  });
});
