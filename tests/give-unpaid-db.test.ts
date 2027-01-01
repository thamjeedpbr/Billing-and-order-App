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
import { shopDay } from "../src/lib/dates";

/** Give an order unpaid (Settings › Accepting orders) and receive the money later. One transaction, rolled back. */
const h = vi.hoisted(() => ({ session: null as unknown, tx: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => { const get = async () => h.session; return { ...(await orig<object>()), assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: get }; });
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<object>()), getDb: async () => h.tx }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));
const { createSalesOrder, pendingOrders, giveUnpaid } = await import("../src/lib/services/sales-orders");
const { savePosSettingsAction } = await import("../src/lib/services/order-actions");
const { addSalePayment } = await import("../src/lib/services/sales");
const { saveOrderSettings } = await import("../src/lib/services/order-flow");
const { orderAcceptOf } = await import("../src/lib/order-alerts");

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

run("give an order, pay later", () => {
  it("a walk-in only when the shop allows it; the bill stays due until the money is received", { timeout: 40000 }, () => shop(async ({ tx, item, order, cash }) => {
    const session = h.session as Session;
    const accept = (walkInUnpaid: boolean) => tx.transaction(async (t) => {
      const next = await saveOrderSettings(t, session, "orderAccept", { ...orderAcceptOf(null), walkInUnpaid });
      void next;
      const [b] = await t.select({ settings: schema.businesses.settings }).from(schema.businesses).where(sql`id = ${session.business!.id}`);
      (session.business as { settings: unknown }).settings = b!.settings;
    });
    const doc = async (id: number) => (await tx.execute<{ status: string; paid_total: string; payment_status: string; delivery_status: string | null; parent_id: string | null }>(sql`select status, paid_total, payment_status, delivery_status, parent_id from documents where id = ${id}`))[0]!;

    await accept(false);
    const id = ok<{ id: number }>(await order(item)).id;
    // an order nobody has accepted yet
    await tx.execute(sql`update documents set status = 'draft' where id = ${id}`);
    expect(await giveUnpaid({ orderId: id })).toMatchObject({ ok: false });
    expect((await doc(id)).status).toBe("draft");

    await accept(true);
    const bill = ok<{ id: number }>(await giveUnpaid({ orderId: id }));
    const o = await doc(id);
    expect(o).toMatchObject({ status: "invoiced", payment_status: "due", delivery_status: "delivered" });
    expect(Number(o.paid_total)).toBe(0);

    ok(await addSalePayment({ id: bill.id, amount: 100, paymentMethodId: cash, paidAt: shopDay(new Date(), session.business!.timeZone, 0) }));
    expect((await doc(bill.id)).payment_status).toBe("paid");
    expect((await doc(id)).payment_status).toBe("paid");
  }));
});
