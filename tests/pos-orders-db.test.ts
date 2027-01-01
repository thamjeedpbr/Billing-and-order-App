import "../src/lib/env/load";
import { describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { DEFAULT_POS_ORDERS, type PosOrders } from "../src/lib/pos-orders";
import { atLocalDate, shopDay } from "../src/lib/dates";

/**
 * docs/43 on the real services: an order taken without money, Ready / paid / completed, the cash register that must be
 * open first, its opening cash, the POS sales list, and the day that starts at 4 am. One transaction, rolled back.
 */
const h = vi.hoisted(() => ({ session: null as unknown, tx: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => { const get = async () => h.session; return { ...(await orig<object>()), assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: get }; });
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<object>()), getDb: async () => h.tx }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));
const { createSalesOrder, pendingOrders, invoiceFromOrder, deliverOrder } = await import("../src/lib/services/sales-orders");
const { markOrderReady, savePosSettingsAction } = await import("../src/lib/services/order-actions");
const { cashInHand, openRegister } = await import("../src/lib/services/register");
const { posSale, posSales } = await import("../src/lib/services/pos-sales");
const { listSales, salesKpis, deleteDraftAction } = await import("../src/lib/services/sales");
const { nextToken } = await import("../src/lib/services/kitchen");

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
type Ok<T> = { ok: true; data: T };
const ok = <T,>(r: { ok: boolean }) => { expect(r).toMatchObject({ ok: true }); return (r as unknown as Ok<T>).data; };

async function shop(fn: (x: { tx: Tx; L: number; item: number; weighed: number; settings: (o: Partial<PosOrders>, more?: object) => Promise<void>; order: (variationId: number, more?: object) => Promise<{ ok: boolean }>; one: (id: number) => Promise<Awaited<ReturnType<typeof pendingOrders>>[number] | undefined>; cash: number; cashAccount: number }) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx: Tx) => {
      const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, B = business.id;
      const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
      const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, B) }))!;
      const L = await one(sql`insert into locations (business_id, name) values (${B}, 'P-Shop') returning id`);
      await tx.execute(sql`update cash_registers set status = 'closed', closed_at = now() where user_id = ${user.id} and status = 'open'`);
      const session = { user: { ...user, defaultLocationId: L, maxSalesDiscountPercent: null }, business: { ...business, booksLockedUntil: null, enabledModules: { ...business.enabledModules, kitchen: true } }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
      h.tx = tx; h.session = session;
      const unit = await one(sql`select id from units where business_id = ${B} order by id limit 1`);
      const tag = Math.floor(Math.random() * 1e8);
      const product = async (name: string, kitchen: boolean, weight: boolean) => {
        const p = await one(sql`insert into products (business_id, name, sku, unit_id, manage_stock, requires_processing, sold_by_weight) values (${B}, ${name + tag}, ${name + tag}, ${unit}, false, ${kitchen}, ${weight}) returning id`);
        return one(sql`insert into variations (business_id, product_id, sku, sell_price_exc, sell_price_inc) values (${B}, ${p}, ${name + tag}, 100, 100) returning id`);
      };
      await tx.execute(sql`insert into kitchen_stations (business_id, location_id, code, name) values (${B}, ${L}, 'PK', 'P-Kitchen')`);
      const item = await product("P-Tea", false, false), weighed = await product("P-Fish", true, true);
      const cashAccount = await one(sql`insert into payment_accounts (business_id, name, location_id, opening_balance) values (${B}, 'P-Cash in hand', ${L}, 250) returning id`);
      const cash = await one(sql`select id from payment_methods where business_id = ${B} and is_cash and deleted_at is null order by sort_order, id limit 1`);
      await tx.execute(sql`update payment_methods set default_account_id = ${cashAccount} where id = ${cash}`);
      const settings = async (o: Partial<PosOrders>, more: object = {}) => {
        ok(await savePosSettingsAction({ orders: { ...DEFAULT_POS_ORDERS, ...o }, requireRegister: false, dayStart: 0, ...more }));
        const [b] = await tx.select({ settings: schema.businesses.settings }).from(schema.businesses).where(sql`id = ${B}`);
        (session.business as { settings: unknown }).settings = b!.settings;
      };
      const order = (variationId: number, more: object = {}) => createSalesOrder({ status: "confirmed", fromPos: true, locationId: L, contactId: null, lines: [{ variationId, quantity: 1, unitPrice: 100, isKitchenItem: variationId === weighed }], ...more });
      await fn({ tx, L, item, weighed, settings, order, cash, cashAccount, one: async (id) => (await pendingOrders(session, L)).find((x) => x.id === id) });
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

run("orders on the POS", () => {
  it("a bill kept for later is removed once; a made bill never is", { timeout: 40000 }, () => shop(async ({ tx, L, item, settings, order, cash }) => {
    await settings({ button: "beside" });
    const { id } = ok<{ id: number }>(await order(item));
    const bill = ok<{ id: number }>(await invoiceFromOrder({ orderId: id, payments: [{ paymentMethodId: cash, amount: 100 }] })).id;
    const B = (h.session as Session).business!.id;
    const [k] = await tx.insert(schema.documents).values({ publicId: `KEPT${Date.now()}`, businessId: B, locationId: L, type: "sale", subType: "pos", source: "pos", status: "draft", docDate: new Date(), createdBy: (h.session as Session).user.id }).returning({ id: schema.documents.id });
    const kept = k!.id;
    const left = async (d: number) => Number((await tx.execute<{ n: number }>(sql`select count(*)::int as n from documents where id = ${d}`))[0]!.n);
    expect(await deleteDraftAction(kept)).toEqual({ ok: true });
    expect(await left(kept)).toBe(0);
    expect(await deleteDraftAction(kept)).toEqual({ ok: false }); // another till was first
    expect(await deleteDraftAction(bill)).toEqual({ ok: false }); // billed meanwhile: it stays
    expect(await left(bill)).toBe(1);
  }));
  it("taken without money: preparing, ready, paid, completed", { timeout: 40000 }, () => shop(async ({ L, item, settings, order, one, cash }) => {
    await settings({ button: "only" });
    const { id, tokenNo } = ok<{ id: number; tokenNo: string | null }>(await order(item));
    expect(tokenNo).toBeTruthy();
    expect(await one(id)).toMatchObject({ status: "confirmed", toWeigh: false });
    ok(await markOrderReady({ id }));
    expect((await one(id))!.status).toBe("ready");
    expect(await deliverOrder({ orderId: id })).toMatchObject({ ok: false }); // not paid: it can't be completed
    ok(await invoiceFromOrder({ orderId: id, payments: [{ paymentMethodId: cash, amount: 100 }] }));
    expect(await one(id)).toMatchObject({ status: "invoiced", counterPreparing: false });
    ok(await deliverOrder({ orderId: id }));
    expect(await one(id)).toBeUndefined();
    const list = await posSales(h.session as Session, { locationId: L, range: "today" });
    expect(list).toMatchObject({ count: 1, more: false }); expect(Number(list.total)).toBe(100);
    const bill = await posSale(h.session as Session, list.rows[0]!.id);
    expect(bill).toMatchObject({ canPrint: true, canReturn: true }); expect(bill.payments[0]!.fix).toBeTruthy();
  }));

  it("paid while it is being made, it stays preparing until Ready", { timeout: 40000 }, () => shop(async ({ item, settings, order, one, cash }) => {
    await settings({ button: "beside" });
    const { id } = ok<{ id: number }>(await order(item));
    ok(await invoiceFromOrder({ orderId: id, payments: [{ paymentMethodId: cash, amount: 100 }] }));
    expect(await one(id)).toMatchObject({ status: "invoiced", counterPreparing: true });
    ok(await markOrderReady({ id }));
    expect(await one(id)).toMatchObject({ counterPreparing: false });
  }));

  it("an item sold by weight shows Weigh until the kitchen's weight is in", { timeout: 40000 }, () => shop(async ({ weighed, settings, order, one }) => {
    await settings({ button: "beside" });
    const { id } = ok<{ id: number }>(await order(weighed));
    expect(await one(id)).toMatchObject({ toWeigh: true, kitchenStatus: "sent" });
  }));
});

run("the cash register before billing", () => {
  it("no order and no money until it is open; the drawer can start from Cash in hand", { timeout: 40000 }, () => shop(async ({ tx, L, item, settings, order, cashAccount }) => {
    await settings({ button: "beside" }, { requireRegister: true });
    expect(await order(item)).toMatchObject({ ok: false, error: { code: "CONFLICT", message: "Open your cash register before billing" } });
    expect(ok(await cashInHand({ locationId: L }))).toEqual({ account: "P-Cash in hand", balance: "250.00" });
    const before = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from payments where account_id = ${cashAccount}`))[0]!.n;
    ok(await openRegister({ locationId: L, openingAmount: 250 }));
    expect((await tx.execute<{ n: number }>(sql`select count(*)::int as n from payments where account_id = ${cashAccount}`))[0]!.n).toBe(before); // it moves no money
    ok(await order(item));
  }));
});

run("the day starts at 4 am", () => {
  it("a bill made at 1:30 am is in yesterday's sales, on the POS and in the sales list", { timeout: 40000 }, () => shop(async ({ tx, L, item, settings, order, cash }) => {
    await settings({ button: "beside" }, { dayStart: 4 });
    const s = h.session as Session, tz = s.business!.timeZone, today = shopDay(new Date(), tz, 4);
    const { id } = ok<{ id: number }>(await order(item));
    const bill = ok<{ id: number }>(await invoiceFromOrder({ orderId: id, payments: [{ paymentMethodId: cash, amount: 100 }] })).id;
    const on = async (range: "today" | "yesterday") => (await posSales(s, { locationId: L, range })).rows.some((r) => r.id === bill);
    const listed = async (day: string) => (await listSales(s, { page: 1, from: day, to: day } as never)).rows.some((r) => Number(r.id) === Number(bill));
    expect([await on("today"), await on("yesterday")]).toEqual([true, false]);
    const kpi = Number((await salesKpis(s))!.today);
    await tx.execute(sql`update documents set doc_date = ${atLocalDate(`${today}T01:30`, tz).toISOString()}::timestamptz where id = ${bill}`);
    expect([await on("today"), await on("yesterday")]).toEqual([false, true]);
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    expect([await listed(today), await listed(yesterday)]).toEqual([false, true]);
    expect(Number((await salesKpis(s))!.today)).toBe(kpi - 100);
  }));
  it("tokens go on counting past midnight", { timeout: 40000 }, () => shop(async ({ tx, L, settings }) => {
    await settings({}, { dayStart: 4 });
    const B = (h.session as Session).business!.id, n = async () => Number(String(await nextToken(tx, B, L)).replace(/\D/g, ""));
    const a = await n(); expect(await n()).toBe(a + 1);
  }));
  it("can't be moved while a day is counted and not finished", { timeout: 40000 }, () => shop(async ({ tx, L }) => {
    const s = h.session as Session;
    await tx.execute(sql`insert into money_days (business_id, location_id, day, status, opened_at, opened_by) values (${s.business!.id}, ${L}, '2026-12-30', 'open', now(), ${s.user.id})`);
    expect(await savePosSettingsAction({ orders: DEFAULT_POS_ORDERS, requireRegister: false, dayStart: 4 })).toMatchObject({ ok: false });
  }));
});
