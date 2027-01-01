import "../src/lib/env/load";
import { describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { atLocalDate, periodLabel, shopDay } from "../src/lib/dates";

/**
 * The tiles and tab counts above a list must say what the list under them holds, whatever filters are on
 * (docs/44). Each test makes a few rows in a shop of its own, in one transaction that is rolled back.
 */
const h = vi.hoisted(() => ({ session: null as unknown, tx: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => { const get = async () => h.session; return { ...(await orig<object>()), assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: get }; });
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<object>()), getDb: async () => h.tx }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));
const { listSales, listSaleLines, saleListKpis, salePaymentCounts, salesKpis } = await import("../src/lib/services/sales");
const { listPurchases, purchaseKpis, purchaseListKpis, purchasePaymentCounts } = await import("../src/lib/services/purchases");
const { feedbackSummary, listFeedback, cleanFeedbackFilter, FEEDBACK_TABS } = await import("../src/lib/services/feedback");
const { tabCounts, listDevices, cleanDeviceFilter } = await import("../src/lib/services/used-devices");
const { rentalCounts } = await import("../src/lib/services/rental-queries");
const { listSalesOrders, salesOrdersKpis } = await import("../src/lib/services/sales-orders");
const { listJobs, repairWidgetData } = await import("../src/lib/services/repair");
const { listExpenses } = await import("../src/lib/services/expenses");
const { SALES_REPORTS } = await import("../src/lib/services/reports/sales");
const { PURCHASE_REPORTS } = await import("../src/lib/services/reports/purchases");
const { EXPENSE_REPORTS } = await import("../src/lib/services/reports/expenses");
const { REPAIR_REPORTS } = await import("../src/lib/services/reports/repair");

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

type X = {
  tx: Tx; B: number; L: number; s: Session; today: string; tz: string; tag: string; C: number; seen: (loc: number) => Session;
  doc: (v: Partial<typeof schema.documents.$inferInsert> & { type: string; status: string }, day?: string, time?: string) => Promise<number>;
  one: (q: ReturnType<typeof sql>) => Promise<number>;
};
/** A shop whose day starts at 4 am, with one customer. The list filters use `tag` or the location, so seeded rows don't count. */
async function shop(fn: (x: X) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx: Tx) => {
      const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, B = business.id;
      const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
      const user = (await tx.query.users.findFirst({ where: (u, { eq: is }) => is(u.businessId, B) }))!;
      const tag = `ST${Math.floor(Math.random() * 1e8)}`;
      const L = await one(sql`insert into locations (business_id, name) values (${B}, ${tag}) returning id`);
      const settings = { ...(business.settings as object), day_start: 4 };
      await tx.update(schema.businesses).set({ settings } as never).where(eq(schema.businesses.id, B));
      const seen = (loc: number) => ({ user: { ...user, defaultLocationId: loc }, business: { ...business, settings, enabledModules: { ...business.enabledModules, repair: true, rental: true, used_devices: true, kitchen: true } }, locationIds: [loc],
        permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "location.access_all")), denied: new Set<string>() }) as unknown as Session;
      const s = seen(L);
      h.tx = tx; h.session = s;
      const tz = business.timeZone, today = shopDay(new Date(), tz, 4);
      const C = await one(sql`insert into contacts (business_id, kind, display_name, mobile) values (${B}, 'both', ${tag}, ${`9${tag.slice(2)}`}) returning id`);
      let n = 0;
      const doc: X["doc"] = async (v, day = today, time = "12:00") => (await tx.insert(schema.documents).values({
        publicId: `${tag}-${++n}`, docNo: `${tag}-${n}`, businessId: B, locationId: L, contactId: C, docDate: atLocalDate(`${day}T${time}`, tz), createdBy: user.id, ...v }).returning({ id: schema.documents.id }))[0]!.id;
      await fn({ tx, B, L, s, today, tz, tag, C, doc, one, seen });
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}
const n = Number;

describe("the first tile's name", () => {
  const show = (d: string) => `<${d}>`;
  it("is the quick range, the picked dates, or the fallback", () => {
    expect(periodLabel("yesterday", "a", "a", show, "Bills shown")).toBe("Yesterday");
    expect(periodLabel("custom", "2027-01-01", "2027-01-01", show, "x")).toBe("<2027-01-01>");
    expect(periodLabel("custom", "2027-01-01", "2027-01-03", show, "x")).toBe("<2027-01-01> to <2027-01-03>");
    expect(periodLabel("custom", "2027-01-01", "", show, "x")).toBe("From <2027-01-01>");
    expect(periodLabel("all", "", "", show, "Bills shown")).toBe("Bills shown");
  });
});

run("sales and purchases", () => {
  it("sales: the tiles add up the bills in the list, for dates, payment, status and search", { timeout: 40000 }, () => shop(async ({ tx, B, s, today, tag, doc, one }) => {
    const yesterday = addDays(today, -1);
    const sale = (status: string, total: number, paid: number, day?: string, time?: string) => doc({ type: "sale", status, grandTotal: String(total), paidTotal: String(paid), paymentStatus: paid >= total ? "paid" : paid ? "partial" : "due" }, day, time);
    await sale("final", 100, 100); const part = await sale("final", 200, 50);
    await sale("final", 1000, 0, yesterday); await sale("final", 30, 30, today, "01:30"); // 1:30 am is still yesterday
    await sale("cancelled", 7000, 0, yesterday); await sale("draft", 40, 0, yesterday);
    const kpi = async (q: object) => { const k = await saleListKpis(s, q); return [k.bills, n(k.total), n(k.paid), n(k.due), k.drafts]; };
    expect(await kpi({ from: today, to: today })).toEqual([2, 300, 150, 150, 0]);
    expect(await kpi({ from: yesterday, to: yesterday })).toEqual([2, 1030, 30, 1000, 1]);
    expect(await kpi({ search: tag })).toEqual([4, 1330, 180, 1150, 1]);
    expect(await kpi({ search: tag, status: "cancelled" })).toEqual([1, 7000, 0, 0, 1]);
    expect(await kpi({ search: tag, status: "draft" })).toEqual([1, 40, 0, 0, 1]);
    // every filter: the same rows as the list, and "Still to collect" opens exactly the bills it adds up
    for (const q of [{ from: today, to: today }, { from: yesterday }, { search: tag, payment: "owing" }, { search: tag, payment: "paid" }]) {
      const rows = (await listSales(s, { ...q, pageSize: 100 })).rows.filter((r) => r.status === "final");
      const k = await saleListKpis(s, q);
      expect([k.bills, n(k.total), n(k.paid)]).toEqual([rows.length, rows.reduce((a, r) => a + n(r.grandTotal), 0), rows.reduce((a, r) => a + n(r.paidTotal), 0)]);
    }
    const due = n((await salesKpis(s)).due), owing = await listSales(s, { payment: "owing", pageSize: 100 });
    expect(owing.rows.reduce((a, r) => a + n(r.grandTotal) - n(r.paidTotal), 0)).toBe(due);
    expect(await salePaymentCounts(s, { search: tag })).toMatchObject({ paid: 2, due: 1, partial: 1, owing: 2 });
    // item-wise: a product search finds the bill, and two of its lines still count it once
    const unit = await one(sql`select id from units where business_id = ${B} order by id limit 1`);
    const p = await one(sql`insert into products (business_id, name, sku, unit_id) values (${B}, ${`Lens ${tag}x`}, ${tag}, ${unit}) returning id`);
    const v = await one(sql`insert into variations (business_id, product_id, sku) values (${B}, ${p}, ${tag}) returning id`);
    for (const lineNo of [1, 2]) await tx.insert(schema.documentLines).values({ businessId: B, documentId: part, lineNo, productId: p, variationId: v, quantity: "1" } as never);
    const q = { search: `Lens ${tag}x` };
    expect((await listSaleLines(s, q)).total).toBe(2);
    const k = await saleListKpis(s, q, true);
    expect([k.bills, n(k.total), n(k.due)]).toEqual([1, 200, 150]);
  }));
  it("kept bills: the tile counts the ones this person's list shows", { timeout: 40000 }, () => shop(async ({ s, tx, B, doc }) => {
    const other = (await tx.execute<{ id: number }>(sql`insert into users (business_id, first_name, username) values (${B}, 'Other', ${`o${Date.now()}`}) returning id`))[0]!.id;
    await doc({ type: "sale", status: "draft" }); await doc({ type: "sale", status: "draft", createdBy: Number(other) });
    const own = { ...s, permissions: new Set([...s.permissions].filter((k) => k !== "sale.view_all")) } as Session;
    for (const who of [s, own]) expect((await salesKpis(who)).drafts).toBe((await listSales(who, { status: "draft" })).total);
    expect((await salesKpis(own)).drafts).toBe(1);
  }));
  it("purchases: tiles follow the filters, and only the person's own shops count", { timeout: 40000 }, () => shop(async ({ s, B, today, doc, one }) => {
    const other = await one(sql`insert into locations (business_id, name) values (${B}, 'Elsewhere') returning id`), old = addDays(today, -40);
    const buy = (status: string, total: number, paid: number, more: object = {}, day?: string) => doc({ type: "purchase", status, grandTotal: String(total), paidTotal: String(paid), paymentStatus: paid >= total ? "paid" : paid ? "partial" : "due", ...more }, day);
    await buy("received", 500, 200); await buy("ordered", 80, 0); await buy("cancelled", 9000, 0); await buy("received", 60, 0, {}, old);
    await buy("ordered", 100000, 0, { locationId: other });
    const k0 = await purchaseKpis(s);
    expect([k0.openCount, n(k0.open), n(k0.due)]).toEqual([1, 80, 440]);
    const k = await purchaseListKpis(s, { from: today, to: today });
    expect([k.count, n(k.total), n(k.paid), n(k.due), k.openCount, n(k.open)]).toEqual([2, 580, 200, 380, 1, 80]);
    const c = await purchaseListKpis(s, { status: "cancelled" });
    expect([c.count, n(c.total), n(c.due)]).toEqual([1, 9000, 0]);
    const owing = await listPurchases(s, { payment: "owing", pageSize: 100 });
    expect(owing.rows.reduce((a, r) => a + n(r.grandTotal) - n(r.paidTotal), 0)).toBe(n(k0.due));
    const tabs = await purchasePaymentCounts(s, {});
    for (const payment of ["paid", "due", "partial", "owing"]) expect((await listPurchases(s, { payment })).total).toBe(tabs[payment]);
  }));
});

run("lists and reports", () => {
  it("say the same for the same dates: sales, purchases, expenses", { timeout: 40000 }, () => shop(async ({ s, L, today, tz, doc }) => {
    const yesterday = addDays(today, -1);
    for (const type of ["sale", "purchase", "expense"]) {
      const status = type === "purchase" ? "received" : "final";
      const make = (total: number, paid: number, day: string, time?: string) => doc({ type, status, grandTotal: String(total), subtotal: String(total), paidTotal: String(paid), paymentStatus: paid >= total ? "paid" : paid ? "partial" : "due" }, day, time);
      await make(100, 100, today); await make(250, 50, yesterday); await make(40, 0, today, "02:00"); await make(900, 0, addDays(today, -9));
    }
    const f = { from: yesterday, to: yesterday };
    const report = async (list: typeof SALES_REPORTS, slug: string) => list.find((r) => r.slug === slug)!.run!(s, { ...f, range: "custom", locationId: L, tz, dayStart: 4, params: {}, sort: "", view: "docs", q: "" } as never);
    const sum = async (list: typeof SALES_REPORTS, slug: string, key: string) => (await report(list, slug)).rows.reduce((a, r) => a + n(r[key]), 0);
    const sales = await saleListKpis(s, f), bought = await purchaseListKpis(s, f), spent = (await listExpenses(s, f)).kpi;
    expect([sales.bills, n(sales.total), n(sales.due)]).toEqual([2, 290, 240]); // 2 am today is still yesterday
    expect([await sum(SALES_REPORTS, "sales", "grand_total"), await sum(SALES_REPORTS, "sales", "due"), await sum(SALES_REPORTS, "daily-sales", "sales")]).toEqual([290, 240, 290]);
    expect([n(bought.total), n(bought.due)]).toEqual([290, 240]);
    expect([await sum(PURCHASE_REPORTS, "purchases", "grand_total"), await sum(PURCHASE_REPORTS, "purchases", "due")]).toEqual([290, 240]);
    expect([n(spent.total), await sum(EXPENSE_REPORTS, "expenses", "grand_total")]).toEqual([290, 290]);
  }));
});

run("tab counts say what each tab lists", () => {
  it("orders: the counts follow search, type and date", { timeout: 40000 }, () => shop(async ({ s, today, doc, tag }) => {
    const order = (orderType: string, day = today) => doc({ type: "sales_order", status: "confirmed", orderType }, day);
    await order("delivery"); await order("pickup"); await order("pickup", addDays(today, -3));
    for (const q of [{}, { orderType: "pickup" }, { when: "today" }, { search: tag, orderType: "delivery" }, { pay: "paid" }]) {
      const k = await salesOrdersKpis(s, q);
      expect(k.open).toBe((await listSalesOrders(s, { ...q, status: "open" })).total);
      expect(k.preparing).toBe((await listSalesOrders(s, { ...q, status: "preparing" })).total);
    }
    expect((await salesOrdersKpis(s, { orderType: "pickup" })).open).toBe(2);
    expect((await salesOrdersKpis(s, { orderType: "pickup", when: "today" })).open).toBe(1);
  }));
  it("feedback: figures follow dates, kind, staff and search; each tab's count is its list", { timeout: 40000 }, () => shop(async ({ tx, B, L, s, C, tag, today, tz }) => {
    let i = 0;
    const rate = (source: string, rating: number | null, day = today, follow = "none", time = "12:00") => tx.execute(sql`insert into feedback (business_id, location_id, source, source_id, subject, token, contact_id, staff_user_id, rating, submitted_at, requested_at, follow_up)
      values (${B}, ${L}, ${source}, ${++i + 9e6}, ${`${tag} ${i}`}, ${`${tag}${i}`}, ${C}, ${s.user.id}, ${rating}, ${rating ? atLocalDate(`${day}T${time}`, tz).toISOString() : null}::timestamptz, ${atLocalDate(`${day}T${time}`, tz).toISOString()}::timestamptz, ${follow})`);
    const old = addDays(today, -20);
    await rate("repair", 5); await rate("repair", 1, today, "open"); await rate("sale", 3, old); await rate("sale", null, old); await rate("repair", 4, today, "none", "01:30");
    const sum = (f: Record<string, unknown>) => feedbackSummary(tx, s, cleanFeedbackFilter(f));
    expect(await sum({ q: tag })).toMatchObject({ answered: 4, asked: 5, average: 3.3, followOpen: 1 });
    expect(await sum({ q: tag, from: today, to: today })).toMatchObject({ answered: 2, asked: 2, average: 3 }); // 1:30 am belongs to the day before
    expect(await sum({ q: tag, tab: "sale" })).toMatchObject({ answered: 1, asked: 2, average: 3 });
    expect(await sum({ q: `${tag}-nobody` })).toMatchObject({ answered: 0, asked: 0, average: null });
    for (const f of [{ q: tag }, { q: tag, stars: 5 }, { q: tag, from: today }, { q: tag, to: old }, { q: tag, staff: s.user.id, tab: "repair" }]) {
      const { tabs } = await sum(f);
      for (const tab of FEEDBACK_TABS) expect([tab, tabs[tab]]).toEqual([tab, (await listFeedback(tx, s, cleanFeedbackFilter({ ...f, tab }))).total]);
    }
  }));
  it("used devices and rentals: a search narrows the counts too", { timeout: 40000 }, () => shop(async ({ tx, s, B, L, C, tag, tz, today, doc, one }) => {
    const unit = await one(sql`select id from units where business_id = ${B} order by id limit 1`);
    const p = await one(sql`insert into products (business_id, name, sku, unit_id) values (${B}, ${tag}, ${tag}, ${unit}) returning id`);
    const v = await one(sql`insert into variations (business_id, product_id, sku) values (${B}, ${p}, ${tag}) returning id`);
    for (const [i, status] of ["in_stock", "in_stock", "sold"].entries()) {
      const d = await doc({ type: "purchase", status: "received", grandTotal: "10" });
      const serial = await one(sql`insert into product_serials (business_id, product_id, variation_id, serial_number, status, location_id) values (${B}, ${p}, ${v}, ${`${tag}${i}`}, ${status}, ${L}) returning id`);
      await tx.insert(schema.usedDeviceDetails).values({ serialId: serial, businessId: B, purchaseDocumentId: d, sellerContactId: C, model: i ? "Beta" : "Alpha", buyPrice: "10", createdBy: s.user.id } as never);
    }
    const f = (q: string, tab = "in_stock") => cleanDeviceFilter({ q, tab });
    for (const q of [tag, `${tag}0`]) for (const tab of ["in_stock", "sold", "all"] as const) expect([q, tab, (await tabCounts(tx, s, f(q)))[tab]]).toEqual([q, tab, (await listDevices(tx, s, f(q, tab))).total]);
    expect((await tabCounts(tx, s, f(`${tag}0`))).in_stock).toBe(1);
    const at = atLocalDate(`${today}T12:00`, tz).toISOString();
    for (const x of [1, 2]) await tx.execute(sql`insert into rental_orders (business_id, location_id, rent_no, contact_id, status, start_at, end_at, public_token, created_by) values (${B}, ${L}, ${`R${x}-${tag}`}, ${C}, 'draft', ${at}::timestamptz, ${at}::timestamptz + interval '1 day', ${`${tag}r${x}`}, ${s.user.id})`);
    expect([(await rentalCounts(s)).quotes, (await rentalCounts(s, {}, `R1-${tag}`)).quotes]).toEqual([2, 1]);
  }));
});

run("repair figures use the shop's day", () => {
  it("list dates, the dashboard and Daily trend agree on a 1:30 am job; a later note doesn't move a cancelled one", { timeout: 40000 }, () => shop(async ({ tx, s, B, L, C, tag, tz, today }) => {
    const yesterday = addDays(today, -1), at = (day: string, time: string) => atLocalDate(`${day}T${time}`, tz);
    const job = async (i: number, v: object) => (await tx.insert(schema.repairJobs).values({ businessId: B, locationId: L, jobNo: `${tag}-J${i}`, contactId: C, publicToken: `${tag}j${i}`, createdBy: s.user.id, ...v } as never).returning({ id: schema.repairJobs.id }))[0]!.id;
    await job(1, { createdAt: at(today, "01:30") }); // the shop's yesterday
    await job(2, { createdAt: at(yesterday, "12:00"), status: "delivered", deliveredAt: at(today, "01:45") });
    const gone = await job(3, { createdAt: at(addDays(today, -5), "12:00"), status: "cancelled", updatedAt: new Date() });
    const event = (fromStatus: string, when: Date) => tx.insert(schema.repairStatusEvents).values({ businessId: B, jobId: gone, fromStatus, toStatus: "cancelled", at: when, userId: s.user.id } as never);
    await event("received", at(addDays(today, -3), "12:00")); await event("cancelled", new Date()); // the second is a note
    const on = async (day: string) => (await listJobs(s, { tab: "all", q: tag, from: day, to: day } as never)).counts.all;
    expect([await on(today), await on(yesterday)]).toEqual([0, 2]);
    const w = await repairWidgetData(s);
    expect([w.receivedToday, w.deliveredToday]).toEqual([0, 0]);
    const r = await REPAIR_REPORTS.find((x) => x.slug === "repair-daily-trend")!.run!(s, { from: addDays(today, -6), to: today, locationId: L, tz, dayStart: 4, params: {} } as never);
    const day = (d: string) => { const x = r.rows.find((y) => y.day === d); return x ? [n(x.received), n(x.delivered), n(x.closed)] : null; };
    expect([day(today), day(yesterday), day(addDays(today, -3)), day(addDays(today, -5))]).toEqual([null, [2, 1, 0], [0, 0, 1], [1, 0, 0]]);
  }));
});
