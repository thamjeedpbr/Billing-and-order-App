import "../src/lib/env/load";
import { describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import { DEFAULT_LOYALTY, type LoyaltySettings } from "../src/lib/loyalty-config";
import { DEFAULT_POS_ORDERS } from "../src/lib/pos-orders";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";

/** Paying with loyalty points on the POS (modules/loyalty.md §6b), on the real actions. One transaction, rolled back. */
const h = vi.hoisted(() => ({ session: null as unknown, tx: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => { const get = async () => h.session; return { ...(await orig<object>()), assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: get }; });
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<object>()), getDb: async () => h.tx }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));
const { saveSale, customerPoints, cancelSale } = await import("../src/lib/services/sales");
const { createSalesOrder, invoiceFromOrder } = await import("../src/lib/services/sales-orders");

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
type Bill = { id: number; docNo: string | null; grandTotal: string; due: string };
const ok = <T = Bill,>(r: { ok: boolean }) => { expect(r).toMatchObject({ ok: true }); return (r as unknown as { data: T }).data; };
const why = (r: { ok: boolean }) => { expect(r.ok).toBe(false); return (r as unknown as { error: { message: string } }).error.message; };

/** A customer with 1,000 points worth 0.50 each, and a 100 item. Nothing is earned unless a test asks for it. */
async function shop(fn: (x: Awaited<ReturnType<typeof fixture>>) => Promise<void>, loyalty: Partial<LoyaltySettings> = {}, without: string[] = []) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx: Tx) => { await fn(await fixture(tx, loyalty, without)); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx, loyalty: Partial<LoyaltySettings>, without: string[]) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, B = business.id;
  const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
  const num = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ v: string }>(q))[0]!.v);
  const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, B) }))!;
  const settings = { ...(business.settings as object), pos: { orders: { ...DEFAULT_POS_ORDERS, button: "beside" } }, loyalty: { ...DEFAULT_LOYALTY, startedAt: new Date(Date.now() - 3600_000).toISOString(),
    pointValue: 0.5, minRedeem: 100, redeemStep: 10, maxSharePct: 50, channels: { ...DEFAULT_LOYALTY.channels, pos: false, counter: false }, ...loyalty } };
  const enabledModules = { ...business.enabledModules, loyalty: true };
  await tx.execute(sql`update businesses set settings = ${JSON.stringify(settings)}::jsonb, enabled_modules = ${JSON.stringify(enabledModules)}::jsonb where id = ${B}`);
  const L = await one(sql`insert into locations (business_id, name) values (${B}, 'PP-Shop') returning id`);
  h.tx = tx;
  h.session = { user: { ...user, defaultLocationId: L, maxSalesDiscountPercent: null }, business: { ...business, booksLockedUntil: null, enabledModules, settings },
    permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => !without.includes(k))), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
  const unit = await one(sql`select id from units where business_id = ${B} order by id limit 1`);
  const tag = `PP-Tea${Math.floor(Math.random() * 1e8)}`;
  const p = await one(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${B}, ${tag}, ${tag}, ${unit}, false) returning id`);
  const item = await one(sql`insert into variations (business_id, product_id, sku, sell_price_exc, sell_price_inc) values (${B}, ${p}, ${tag}, 100, 100) returning id`);
  const cash = await one(sql`select id from payment_methods where business_id = ${B} and is_cash and deleted_at is null order by sort_order, id limit 1`);
  const C = await one(sql`insert into contacts (business_id, kind, display_name, mobile) values (${B}, 'customer', ${tag}, '9000077779') returning id`);
  const walkIn = await one(sql`select id from contacts where business_id = ${B} and is_default limit 1`);
  await tx.execute(sql`insert into loyalty_entries (business_id, contact_id, kind, points, source_type, entry_date) values (${B}, ${C}, 'adjust', 1000, 'manual', current_date)`);
  const pay = (amount: number) => (amount ? [{ paymentMethodId: cash, amount }] : []);
  return {
    tx, C, walkIn, pay,
    /** a POS bill of `qty` × 100 */
    sell: (qty: number, points: number, money: number, more: object = {}) => saveSale({ status: "final", subType: "pos", locationId: L, contactId: C, points, lines: [{ variationId: item, quantity: qty, unitPrice: 100 }], payments: pay(money), ...more }),
    order: async (qty: number, advance = 0) => ok<{ id: number }>(await createSalesOrder({ status: "confirmed", fromPos: true, locationId: L, contactId: C, lines: [{ variationId: item, quantity: qty, unitPrice: 100 }], payments: pay(advance) })).id,
    points: () => num(sql`select coalesce(sum(points), 0)::text as v from loyalty_entries where contact_id = ${C}`),
    paid: (id: number) => num(sql`select paid_total::text as v from documents where id = ${id}`),
    /** points money set against a bill */
    byPoints: (id: number) => num(sql`select coalesce(sum(a.amount), 0)::text as v from payment_allocations a join payments p on p.id = a.payment_id join payment_methods m on m.id = p.payment_method_id where a.document_id = ${id} and m.kind = 'loyalty'`),
    bills: () => num(sql`select count(*)::text as v from documents where contact_id = ${C} and type = 'sale' and status = 'final'`),
  };
}

run("paying with points on the POS", () => {
  it("points pay part of a bill and cash the rest; the same cart sent twice spends them once", () => shop(async (x) => {
    const key = `pos-points-${Date.now()}`;
    const bill = ok(await x.sell(4, 400, 200, { clientKey: key }));
    expect([await x.paid(bill.id), await x.byPoints(bill.id), await x.points()]).toEqual([400, 200, 600]);
    expect(Number(bill.due)).toBe(0);
    const again = ok(await x.sell(4, 400, 200, { clientKey: key }));
    expect(again.id).toBe(bill.id);
    expect([await x.points(), await x.bills()]).toEqual([600, 1]);
  }));

  it("what points and money leave open goes on the customer's account", () => shop(async (x) => {
    const bill = ok(await x.sell(4, 100, 0));
    expect([await x.paid(bill.id), Number(bill.due), await x.points()]).toEqual([50, 350, 900]);
  }));

  it("refuses more than the max share, a wrong step, a walk-in and staff without the right; nothing is billed", async () => {
    await shop(async (x) => {
      expect(why(await x.sell(4, 410, 195))).toMatch(/At most 400 points/);
      expect(why(await x.sell(4, 105, 347.5))).toMatch(/steps of 10/);
      expect(why(await x.sell(4, 100, 350, { contactId: x.walkIn }))).toMatch(/walk-in/i);
      expect([await x.points(), await x.bills()]).toEqual([1000, 0]);
    });
    await shop(async (x) => { expect(why(await x.sell(4, 100, 350))).toMatch(/loyalty\.redeem/); expect(await customerPoints(x.C)).toBeNull(); }, {}, ["loyalty.redeem"]);
  });

  it("a bill kept for later spends nothing until it is paid", () => shop(async (x) => {
    const kept = ok(await x.sell(4, 400, 0, { status: "draft" }));
    expect(await x.points()).toBe(1000);
    const bill = ok(await x.sell(4, 400, 200, { id: kept.id }));
    expect([bill.id, await x.paid(bill.id), await x.points()]).toEqual([kept.id, 400, 600]);
  }));

  it("an order with money paid first: points pay from what is left", () => shop(async (x) => {
    const id = await x.order(4, 100);
    const bill = ok(await invoiceFromOrder({ orderId: id, points: 300, payments: x.pay(150) })); // 50% of the 300 left
    expect([await x.paid(bill.id), await x.byPoints(bill.id), Number(bill.due), await x.points()]).toEqual([400, 150, 0, 700]);
  }));

  it("an order added to today's bill takes its points along; cancelling that bill gives them all back", () => shop(async (x) => {
    const first = ok(await x.sell(2, 100, 150));
    const id = await x.order(4);
    const bill = ok(await invoiceFromOrder({ orderId: id, points: 200, payments: x.pay(300), appendTo: first.id }));
    expect(bill.id).toBe(first.id);
    expect([await x.paid(first.id), await x.byPoints(first.id), await x.points()]).toEqual([600, 150, 700]);
    ok(await cancelSale({ id: first.id, reason: "test" }));
    expect(await x.points()).toBe(1000);
  }));

  it("the part paid with points earns none", () => shop(async (x) => {
    ok(await x.sell(4, 400, 200)); // 400 less 200 in points: 1 point per 100
    expect(await x.points()).toBe(602);
  }, { count: "inc", channels: { ...DEFAULT_LOYALTY.channels } }));

  it("the payment window gets the customer's points and the rules; a walk-in gets none", () => shop(async (x) => {
    expect(await customerPoints(x.C)).toEqual({ balance: "1000", rules: { pointValue: 0.5, minRedeem: 100, redeemStep: 10, maxSharePct: 50 } });
    expect(await customerPoints(x.walkIn)).toBeNull();
  }));
});
