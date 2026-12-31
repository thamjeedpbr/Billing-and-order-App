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
import { correctPaymentSchema, correctPaymentTx, fixablePayments } from "../src/lib/services/payment-correct";
import { refreshPaid } from "../src/lib/services/documents";
import { walletBalance } from "../src/lib/services/customer-balance";

/** Fix payment (modules/payments.md §Fix payment): method, account and amount of a bill's payment. Rolled back. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { await fn(tx); await expectContactBooks(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, bid = business.id;
  const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
  const L = await one(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
  const tag = Math.floor(Math.random() * 1e8);
  const C = await one(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'both', ${"T-Fix " + tag}, '+919000061277') returning id`);
  const account = (n: string) => one(sql`insert into payment_accounts (business_id, name) values (${bid}, ${n + tag}) returning id`);
  const drawer = await account("Drawer"), bank = await account("Bank");
  const method = (kind: string) => one(sql`select id from payment_methods where business_id = ${bid} and kind = ${kind} and deleted_at is null order by id limit 1`);
  const cash = await method("cash"), upi = await method("upi");
  const mk = (over: Partial<Session> = {}, drop: string[] = []) => ({ user, business: { ...business, booksLockedUntil: null }, permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => !drop.includes(k))), denied: new Set<string>(), locationIds: [L], everyLocation: true, ...over }) as unknown as Session;
  const bill = async (type: "sale" | "purchase", total: number, paid: number, o: { register?: number; at?: string; contact?: number; ref?: number } = {}) => {
    const at = o.at ?? new Date().toISOString(), contact = o.contact ?? C;
    const id = await one(sql`insert into documents (public_id, business_id, location_id, contact_id, type, status, doc_date, finalised_at, grand_total, subtotal, created_by) values (${"f" + Math.random()}, ${bid}, ${L}, ${contact}, ${type}, ${type === "sale" ? "final" : "received"}, ${at}, ${at}, ${total}, ${total}, ${user.id}) returning id`);
    const pid = await one(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, account_id, amount, paid_at, cash_register_id, ref_type, ref_id, created_by) values (${bid}, ${L}, ${contact}, ${type === "sale" ? "in" : "out"}, ${cash}, ${drawer}, ${paid}, ${at}, ${o.register ?? null}, ${o.ref ? "repair_job" : null}, ${o.ref ?? null}, ${user.id}) returning id`);
    await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${pid}, ${id}, ${paid})`);
    await refreshPaid(tx, id);
    return { id, pid };
  };
  const register = (status: string) => one(sql`insert into cash_registers (business_id, location_id, user_id, status, closed_at) values (${bid}, ${L}, ${user.id}, ${status}, ${status === "closed" ? new Date().toISOString() : null}) returning id`);
  /** what an account holds from payments */
  const held = async (a: number) => Number((await tx.execute<{ n: string }>(sql`select coalesce(sum(case when direction = 'in' then amount else -amount end), 0)::text as n from payments where account_id = ${a} and deleted_at is null`))[0]!.n);
  const doc = async (id: number) => (await tx.execute<{ paid: string; st: string }>(sql`select paid_total::float::text as paid, payment_status as st from documents where id = ${id}`))[0]!;
  const fix = (b: { id: number; pid: number }, over: Record<string, unknown>) => correctPaymentSchema.parse({ documentId: b.id, paymentId: b.pid, amount: 100, paymentMethodId: upi, accountId: bank, reason: "It was UPI", ...over });
  return { bid, C, L, drawer, bank, cash, upi, mk, bill, register, held, doc, fix };
}

run("Fix payment", () => {
  it("open register: the payment itself moves to the right account", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx); const reg = await f.register("open"); const b = await f.bill("sale", 100, 100, { register: reg });
      expect((await fixablePayments(tx, f.mk(), b.id, "sale")).get(b.pid)).toMatchObject({ adjusts: false, amountLocked: false, methodId: f.cash });
      const r = await correctPaymentTx(tx, f.mk(), f.fix(b, {}), "sale");
      expect(r).toMatchObject({ id: b.pid, adjusted: false, due: "0.00" });
      expect([await f.held(f.drawer), await f.held(f.bank)]).toEqual([0, 100]);
      expect(await f.doc(b.id)).toEqual({ paid: "100", st: "paid" });
      await expect(correctPaymentTx(tx, f.mk(), f.fix(b, {}), "sale")).rejects.toThrow(/Nothing was changed/);
    });
  });

  it("closed register: that day stays, today's entries move the money, and none is on a register", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx); const reg = await f.register("closed"); const b = await f.bill("sale", 100, 100, { register: reg, ref: 987654 });
      expect((await fixablePayments(tx, f.mk(), b.id, "sale")).get(b.pid)!.adjusts).toBe(true);
      const r = await correctPaymentTx(tx, f.mk(), f.fix(b, { amount: 80 }), "sale");
      expect(r).toMatchObject({ adjusted: true, due: "20.00" }); expect(r.id).not.toBe(b.pid);
      expect([await f.held(f.drawer), await f.held(f.bank)]).toEqual([0, 80]);
      expect(await f.doc(b.id)).toEqual({ paid: "80", st: "partial" });
      const rows = await tx.execute<{ amount: string; reg: number | null; ref: string | null }>(sql`select amount::float::text as amount, cash_register_id::int as reg, ref_type as ref from payments where contact_id = ${f.C} order by id`);
      expect([...rows]).toEqual([{ amount: "100", reg, ref: null }, { amount: "100", reg: null, ref: null }, { amount: "80", reg: null, ref: "repair_job" }]);
      expect((await walletBalance(tx, f.C)).toNumber()).toBe(0); // the parked pair is nobody's advance
      // and it can be put right again
      await correctPaymentTx(tx, f.mk(), f.fix({ id: b.id, pid: r.id }, { amount: 100 }), "sale");
      expect([await f.held(f.drawer), await f.held(f.bank)]).toEqual([0, 100]);
    });
  });

  it("locked month: adjusted today; a purchase works the same way, money out", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx); const old = new Date(Date.now() - 5 * 86400000).toISOString();
      const b = await f.bill("purchase", 100, 100, { at: old });
      await tx.execute(sql`update businesses set books_locked_until = (now() - interval '2 days')::date where id = ${f.bid}`);
      expect(await correctPaymentTx(tx, f.mk(), f.fix(b, {}), "purchase")).toMatchObject({ adjusted: true, due: "0.00" });
      expect([await f.held(f.drawer), await f.held(f.bank)]).toEqual([0, -100]);
      await expect(correctPaymentTx(tx, f.mk({}, ["purchase.edit_payment"]), f.fix(b, {}), "purchase")).rejects.toThrow(/purchase\.edit_payment/);
    });
  });

  it("a day verified in the Daily money report: adjusted today, until it is opened again", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx), at = new Date(Date.now() - 2 * 86_400_000).toISOString(); const b = await f.bill("sale", 100, 100, { at });
      const tz = f.mk().business!.timeZone, who = f.mk().user.id;
      const status = (st: string) => tx.execute(sql`insert into money_days (business_id, location_id, day, status, opened_at, opened_by) values (${f.bid}, ${f.L}, (${at}::timestamptz at time zone ${tz})::date, ${st}, now(), ${who})
        on conflict (business_id, location_id, day) do update set status = excluded.status`);
      const adjusts = async () => (await fixablePayments(tx, f.mk(), b.id, "sale")).get(b.pid)!.adjusts;
      await status("closed"); expect(await adjusts()).toBe(false);
      await status("verified"); expect(await adjusts()).toBe(true);
      const r = await correctPaymentTx(tx, f.mk(), f.fix(b, {}), "sale");
      expect(r).toMatchObject({ adjusted: true, due: "0.00" }); expect(r.id).not.toBe(b.pid);
      expect([await f.held(f.drawer), await f.held(f.bank)]).toEqual([0, 100]);
      const [was] = await tx.execute<{ a: number; n: string }>(sql`select account_id::int as a, amount::float::text as n from payments where id = ${b.pid}`);
      expect(was).toEqual({ a: f.drawer, n: "100" });
    });
  });

  it("limits: the role's days, permission, the amount, a walk-in, shared money", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx); const b = await f.bill("sale", 100, 60);
      await expect(correctPaymentTx(tx, f.mk(), f.fix(b, { amount: 101 }), "sale")).rejects.toThrow(/only needs 100\.00/);
      await expect(correctPaymentTx(tx, f.mk({}, ["payment.update"]), f.fix(b, { amount: 60 }), "sale")).rejects.toThrow(/payment\.update/);
      await expect(correctPaymentTx(tx, f.mk({}, ["sale.credit_sale"]), f.fix(b, { amount: 50 }), "sale")).rejects.toThrow(/sale\.credit_sale/);
      await tx.execute(sql`update payments set created_at = now() - interval '2 days' where id = ${b.pid}`);
      const staff = f.mk({ editDays: 1 });
      expect((await fixablePayments(tx, staff, b.id, "sale")).size).toBe(0);
      await expect(correctPaymentTx(tx, staff, f.fix(b, { amount: 60 }), "sale")).rejects.toThrow(/for 1 day after/);
      const walkIn = Number((await tx.execute<{ id: number }>(sql`select id from contacts where business_id = ${f.bid} and is_default limit 1`))[0]!.id);
      const w = await f.bill("sale", 100, 100, { contact: walkIn });
      await expect(correctPaymentTx(tx, f.mk(), f.fix(w, { amount: 90 }), "sale")).rejects.toThrow(/walk-in/);
      // part of the money is the customer's advance: the account can be fixed, the amount can't
      const c = await f.bill("sale", 100, 100);
      await tx.execute(sql`update payments set amount = 150 where id = ${c.pid}`);
      await expect(correctPaymentTx(tx, f.mk(), f.fix(c, { amount: 90 }), "sale")).rejects.toThrow(/used elsewhere/);
      await correctPaymentTx(tx, f.mk(), f.fix(c, {}), "sale");
      expect(await f.held(f.bank)).toBe(150);
    });
  });
});
