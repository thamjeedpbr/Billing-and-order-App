import "../src/lib/env/load";
import { describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import { DEFAULT_LOYALTY } from "../src/lib/loyalty-config";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";

/** Paying with loyalty points on the sale screen and on a saved bill (modules/loyalty.md §6c), on the real actions. One transaction, rolled back. */
const h = vi.hoisted(() => ({ session: null as unknown, tx: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => { const get = async () => h.session; return { ...(await orig<object>()), assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: get }; });
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<object>()), getDb: async () => h.tx }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));
const { saleFormAction, addSalePayments, billPoints, cancelSale } = await import("../src/lib/services/sales");

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const ok = <T = { id: number },>(r: { ok: boolean }) => { expect(r).toMatchObject({ ok: true }); return (r as unknown as { data: T }).data; };
const why = (r: { ok: boolean }) => { expect(r.ok).toBe(false); return (r as unknown as { error: { message: string } }).error.message; };

/** A customer with 1,000 points worth 0.50 each and a 100 item; points may pay half of a bill. */
async function shop(fn: (x: Awaited<ReturnType<typeof fixture>>) => Promise<void>, without: string[] = []) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx: Tx) => { await fn(await fixture(tx, without)); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx, without: string[]) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, B = business.id;
  const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
  const num = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ v: string }>(q))[0]!.v);
  const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, B) }))!;
  const settings = { ...(business.settings as object), loyalty: { ...DEFAULT_LOYALTY, startedAt: new Date(Date.now() - 3600_000).toISOString(), pointValue: 0.5, minRedeem: 100, redeemStep: 10, maxSharePct: 50,
    channels: { ...DEFAULT_LOYALTY.channels, pos: false, counter: false } } };
  const enabledModules = { ...business.enabledModules, loyalty: true };
  await tx.execute(sql`update businesses set settings = ${JSON.stringify(settings)}::jsonb, enabled_modules = ${JSON.stringify(enabledModules)}::jsonb where id = ${B}`);
  const L = await one(sql`insert into locations (business_id, name) values (${B}, 'SP-Shop') returning id`);
  h.tx = tx;
  h.session = { user: { ...user, defaultLocationId: L, maxSalesDiscountPercent: null }, business: { ...business, booksLockedUntil: null, enabledModules, settings },
    permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => !without.includes(k))), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
  const unit = await one(sql`select id from units where business_id = ${B} order by id limit 1`);
  const tag = `SP-Tea${Math.floor(Math.random() * 1e8)}`;
  const p = await one(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${B}, ${tag}, ${tag}, ${unit}, false) returning id`);
  const item = await one(sql`insert into variations (business_id, product_id, sku, sell_price_exc, sell_price_inc) values (${B}, ${p}, ${tag}, 100, 100) returning id`);
  const cash = await one(sql`select id from payment_methods where business_id = ${B} and is_cash and deleted_at is null order by sort_order, id limit 1`);
  const C = await one(sql`insert into contacts (business_id, kind, display_name, mobile) values (${B}, 'customer', ${tag}, '9000077780') returning id`);
  const walkIn = await one(sql`select id from contacts where business_id = ${B} and is_default limit 1`);
  await tx.execute(sql`insert into loyalty_entries (business_id, contact_id, kind, points, source_type, entry_date) values (${B}, ${C}, 'adjust', 1000, 'manual', current_date)`);
  const today = new Date().toISOString().slice(0, 10);
  return {
    tx, C, walkIn,
    /** the sale form, as the browser sends it: `qty` × 100 */
    form: (qty: number, points: number, money: number, more: Record<string, string> = {}, id: number | null = null) => {
      const fd = new FormData();
      const f: Record<string, string> = { status: "final", contactId: String(C), locationId: String(L), docDate: today, "lines[0].variationId": String(item), "lines[0].quantity": String(qty), "lines[0].unitPrice": "100",
        paymentMethodId: String(cash), payAmount: String(money), points: String(points), ...more };
      for (const [k, v] of Object.entries(f)) fd.set(k, v);
      return saleFormAction(id, null, fd);
    },
    /** Receive payment on a saved bill */
    take: (id: number, points: number, money = 0, walletAmount = 0) => addSalePayments({ id, paidAt: today, points, walletAmount, lines: money ? [{ amount: money, paymentMethodId: cash, accountId: null }] : [] }),
    advance: (amount: number) => tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, created_by) values (${B}, ${L}, ${C}, 'in', ${cash}, ${amount}, now(), ${user.id})`),
    points: () => num(sql`select coalesce(sum(points), 0)::text as v from loyalty_entries where contact_id = ${C}`),
    paid: (id: number) => num(sql`select paid_total::text as v from documents where id = ${id}`),
    byPoints: (id: number) => num(sql`select coalesce(sum(a.amount), 0)::text as v from payment_allocations a join payments p on p.id = a.payment_id join payment_methods m on m.id = p.payment_method_id where a.document_id = ${id} and m.kind = 'loyalty'`),
    bills: () => num(sql`select count(*)::text as v from documents where contact_id = ${C} and type = 'sale' and status = 'final'`),
  };
}

run("paying with points on the sale screen", () => {
  it("points pay part of a new bill and cash the rest", () => shop(async (x) => {
    const bill = ok(await x.form(4, 400, 200));
    expect([await x.paid(bill.id), await x.byPoints(bill.id), await x.points()]).toEqual([400, 200, 600]);
  }));

  it("the wallet comes first: points pay from what is left", () => shop(async (x) => {
    await x.advance(100);
    const bill = ok(await x.form(4, 300, 150, { walletAmount: "100" })); // half of the 300 left
    expect([await x.paid(bill.id), await x.byPoints(bill.id), await x.points()]).toEqual([400, 150, 700]);
  }));

  it("a draft spends nothing until it is billed", () => shop(async (x) => {
    const draft = ok(await x.form(4, 400, 0, { status: "draft" }));
    expect(await x.points()).toBe(1000);
    const bill = ok(await x.form(4, 400, 200, {}, draft.id));
    expect([bill.id, await x.paid(bill.id), await x.points()]).toEqual([draft.id, 400, 600]);
  }));

  it("refuses more than the max share and a walk-in; nothing is billed", () => shop(async (x) => {
    expect(why(await x.form(4, 410, 195))).toMatch(/At most 400 points/);
    expect(why(await x.form(4, 100, 350, { contactId: String(x.walkIn) }))).toMatch(/walk-in/i);
    expect([await x.points(), await x.bills()]).toEqual([1000, 0]);
  }));
});

run("paying a saved bill with points", () => {
  it("points and cash together, and the max share holds for the whole bill", () => shop(async (x) => {
    const { id } = ok(await x.form(4, 0, 0));
    expect(await billPoints(id)).toEqual({ balance: "1000", rules: { pointValue: 0.5, minRedeem: 100, redeemStep: 10, maxSharePct: 50 }, billTotal: "400.0000", used: "0.00" });
    expect(ok<object>(await x.take(id, 300, 50))).toMatchObject({ total: "200.00", points: "150.00" });
    expect([await x.paid(id), await x.points()]).toEqual([200, 700]);
    expect((await billPoints(id))!.used).toBe("150.00");
    expect(why(await x.take(id, 110))).toMatch(/At most 100 points/); // 200 of the 400 in all
    ok(await x.take(id, 100)); // points alone
    expect([await x.paid(id), await x.byPoints(id), await x.points()]).toEqual([250, 200, 600]);
  }));

  it("wallet, points and cash on one bill; cancelling it gives the points back", () => shop(async (x) => {
    const { id } = ok(await x.form(4, 0, 0));
    await x.advance(100);
    expect(ok<object>(await x.take(id, 300, 150, 100))).toMatchObject({ total: "400.00", wallet: "100.00", points: "150.00" });
    expect([await x.paid(id), await x.points()]).toEqual([400, 700]);
    ok(await cancelSale({ id, reason: "test" }));
    expect(await x.points()).toBe(1000);
  }));

  it("not on a walk-in's or a rental's bill, and not without the right", async () => {
    await shop(async (x) => {
      const { id } = ok(await x.form(4, 0, 0));
      await x.tx.execute(sql`update documents set sub_type = 'rental' where id = ${id}`);
      expect(await billPoints(id)).toBeNull();
      expect(why(await x.take(id, 100))).toMatch(/rental/);
      const w = ok(await x.form(1, 0, 100, { contactId: String(x.walkIn) }));
      expect(await billPoints(w.id)).toBeNull();
      expect(why(await x.take(w.id, 100))).toMatch(/walk-in/i);
      expect(await x.points()).toBe(1000);
    });
    await shop(async (x) => {
      const { id } = ok(await x.form(4, 0, 0));
      expect(await billPoints(id)).toBeNull();
      expect(why(await x.take(id, 100))).toMatch(/loyalty\.redeem/);
    }, ["loyalty.redeem"]);
  });
});
