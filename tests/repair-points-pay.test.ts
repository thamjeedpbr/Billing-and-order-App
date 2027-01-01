import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { DEFAULT_LOYALTY, fmtPts, pointsPart, redeemLimit, type LoyaltySettings, type PrintLoyalty } from "../src/lib/loyalty-config";
import { addLine, createJobs, createJobsSchema, deliver, deliverSchema, editBill, editBillSchema, getJob, lineInSchema, payWithPoints, previewBillEdit, refundJob, refundSchema } from "../src/lib/services/repair";
import { loyaltyOverview } from "../src/lib/services/loyalty";
import { printLoyalty } from "../src/lib/print/build/sale";
import { pointsOnBill } from "../src/lib/services/loyalty-pay";
import { cancelReturnTx, createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { cancelSaleTx } from "../src/lib/services/sale-post";
import { ledgerBalances } from "../src/lib/services/gl";
import { PROFIT_REPORTS } from "../src/lib/services/reports/profit";

/** Paying for a repair with loyalty points (modules/loyalty.md §6): a payment of its own kind, given back only as points. */
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
process.env.DB_CRED_KEY ??= Buffer.from(Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

/** A customer with 1,000 points, each worth 0.50; no points are earned unless a test asks for it. */
async function fixture(tx: Tx, loyalty: Partial<LoyaltySettings> = {}, opts: { without?: string[] } = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const settings = { ...(business.settings ?? {}), repair: { warrantyDays: 30, overrunPct: 10 }, loyalty: { ...DEFAULT_LOYALTY, startedAt: new Date(Date.now() - 3600_000).toISOString(),
    pointValue: 0.5, minRedeem: 100, redeemStep: 10, maxSharePct: 100, channels: { ...DEFAULT_LOYALTY.channels, repair: false }, ...loyalty } };
  const enabledModules = { ...(business.enabledModules ?? {}), repair: true, loyalty: true };
  await tx.execute(sql`update businesses set settings = ${JSON.stringify(settings)}::jsonb, enabled_modules = ${JSON.stringify(enabledModules)}::jsonb where id = ${bid}`);
  const [loc] = await tx.execute<{ id: number }>(sql`select id::int from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const [usr] = await tx.execute<{ id: number }>(sql`select id::int from users where business_id = ${bid} order by id limit 1`);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, usr!.id) }))!;
  const [cash] = await tx.execute<{ id: number }>(sql`select id::int from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const session = {
    user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: loc!.id }, business: { ...business, enabledModules, settings },
    permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only" && !opts.without?.includes(k))), denied: new Set<string>(), locationIds: [loc!.id],
  } as unknown as Session;
  const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${"T-Points " + Math.random()}, '9000077778') returning id::int`);
  const C = cust!.id;
  await tx.execute(sql`insert into loyalty_entries (business_id, contact_id, kind, points, source_type, entry_date, note) values (${bid}, ${C}, 'adjust', 1000, 'manual', ${today}, 'start')`);
  const pay = (amount: number) => (amount ? [{ paymentMethodId: cash!.id, accountId: null, amount }] : []);
  /** an outside part (1,500) and labour (500): a bill of 2,000 */
  const job = async (advance = 0) => {
    const { ids: [id] } = await createJobs(tx, session, createJobsSchema.parse({ contactId: C, devices: [{ brand: "Acme", model: "X1", problems: ["Display"] }], advance: pay(advance) }));
    await addLine(tx, session, lineInSchema.parse({ jobId: id, kind: "outside", description: "New screen", unitPrice: 1500, cost: 900 }));
    await addLine(tx, session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Fitting", unitPrice: 500 }));
    await tx.execute(sql`update repair_jobs set status = 'ready' where id = ${id}`);
    return id!;
  };
  const hand = (id: number, points: number, money: number) => deliver(tx, session, deliverSchema.parse({ jobId: id, points, payments: pay(money) }));
  const points = async () => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum(points), 0)::text v from loyalty_entries where contact_id = ${C}`))[0]!.v);
  const doc = async (id: number) => (await tx.execute<{ status: string; total: string; paid: string }>(sql`select status, grand_total::text total, paid_total::text paid from documents where id = ${id}`))[0]!;
  /** money and points that came in less what went out, for this customer */
  const flow = async () => {
    const r = await tx.execute<{ kind: string; v: string }>(sql`select case when pm.kind = 'loyalty' then 'points' else 'money' end as kind, sum(case when p.direction = 'in' then p.amount else -p.amount end)::text v from payments p join payment_methods pm on pm.id = p.payment_method_id where p.contact_id = ${C} and p.deleted_at is null group by 1`);
    return { money: Number(r.find((x) => x.kind === "money")?.v ?? 0), points: Number(r.find((x) => x.kind === "points")?.v ?? 0) };
  };
  /** payment money of this customer that is set against no document: it would read as an advance */
  const free = async () => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum((case when p.direction = 'in' then 1 else -1 end) * (p.amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0))), 0)::text v from payments p where p.contact_id = ${C} and p.deleted_at is null`))[0]!.v);
  return { bid, C, L: loc!.id, cash: cash!.id, session, pay, job, hand, points, doc, flow, free, view: async (id: number) => (await getJob(session, id))! };
}
const fails = (p: Promise<unknown>, m: RegExp) => expect(p).rejects.toThrow(m);

describe("the rules (no database)", () => {
  const r = { pointValue: 0.5, minRedeem: 100, redeemStep: 10, maxSharePct: 50 };
  it("the max share holds for the whole bill, in steps, never more than is due", () => {
    expect(redeemLimit(r, { balance: 5000, due: 2000, total: 2000 }).toNumber()).toBe(2000); // half of 2,000 = 1,000 = 2,000 points
    expect(redeemLimit(r, { balance: 5000, due: 1000, total: 2000, used: 1000 }).toNumber()).toBe(0); // the half is used
    expect(redeemLimit({ ...r, maxSharePct: 100 }, { balance: 5000, due: 33, total: 2000 }).toNumber()).toBe(60); // 66 points, in tens
    expect(redeemLimit(r, { balance: 99, due: 2000, total: 2000 }).toNumber()).toBe(0);
  });
  it("gives back the same share as points, all of them on a full refund", () => {
    expect(pointsPart(500, 400, 2000).toNumber()).toBe(100);
    expect(pointsPart(2000, 400, 2000).toNumber()).toBe(400);
    expect(pointsPart(500, 0, 2000).toNumber()).toBe(0);
  });
});

/** the printed points, as shown */
const plain = (l: PrintLoyalty | null) => l && { used: fmtPts(l.used), earned: fmtPts(l.earned), balance: fmtPts(l.balance) };

run("paying for a repair with points", () => {
  it("covers part of the bill at delivery; the bill is paid, the books take the points as an expense", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const range = { from: today, to: today };
      const key = async () => (await ledgerBalances(f.session, range)).find((x) => x.key === "sys:loyalty_rewards")?.closing.toNumber() ?? 0;
      const report = (slug: string, view?: string) => PROFIT_REPORTS.find((r) => r.slug === slug)!.run!(f.session, { from: today, to: today, tz: "Asia/Kolkata", params: {}, view } as never);
      const net = async () => { // the statement, by day and by module must say the same
        const all = await Promise.all([report("profit-loss"), report("profit-by-day"), report("profit-loss", "module")]);
        return all.map((r) => Number(r.kpis!.find((k) => k.label === "Net profit")!.value));
      };
      const netBefore = await net();
      const before = await key();
      const id = await f.job();
      const r = await f.hand(id, 400, 1800);
      expect(Number(r.bill!.due)).toBe(0);
      expect(await f.points()).toBe(600);
      expect(await f.doc(r.bill!.id)).toMatchObject({ status: "final", total: "2000.0000", paid: "2000.0000" });
      expect(await f.flow()).toEqual({ money: 1800, points: 200 });
      expect(await f.free()).toBe(0);
      expect((await key()) - before).toBeCloseTo(200, 2);
      expect(JSON.stringify((await report("profit-loss")).rows)).toContain("Loyalty points used");
      // 2,000 billed (tax inside the price, if any, is not income), the part cost 900, and 200 was given away as points
      const moved = (await net()).map((x, i) => x - netBefore[i]!);
      const [inc] = await tx.execute<{ v: string }>(sql`select (grand_total - tax_amount)::text v from documents where id = ${r.bill!.id}`);
      for (const m of moved) expect(m).toBeCloseTo(Number(inc!.v) - 900 - 200, 1);
      const v = await f.view(id);
      expect(v.loyalty!.spent).toEqual({ points: "400", held: "200.00", worth: "2000.00" });
      expect(v.payments.map((p) => p.method)).toContain("Points");
      const o = await loyaltyOverview(tx, f.bid, f.C, { tz: "Asia/Kolkata" });
      expect(o.history.find((x) => x.kind === "redeem")).toMatchObject({ docId: r.bill!.id, jobId: id });
      // the method stays out of every payment screen and can't be picked as money
      const [m] = await tx.execute<{ id: number; is_active: boolean }>(sql`select id::int, is_active from payment_methods where business_id = ${f.bid} and kind = 'loyalty'`);
      expect(m!.is_active).toBe(false);
      const id2 = await f.job();
      await fails(deliver(tx, f.session, deliverSchema.parse({ jobId: id2, payments: [{ paymentMethodId: m!.id, accountId: null, amount: 2000 }] })), /Points can't be picked/);
    });
  });

  it("the printed bill says what was used, what was earned and what is left, also when it earned nothing", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const a = await f.hand(await f.job(), 400, 1800); // repairs earn nothing here
      expect(plain(await printLoyalty(f.session, tx, { id: a.bill!.id, status: "final" }))).toEqual({ used: "400", earned: "0", balance: "600" });
      const b = await f.hand(await f.job(), 0, 2000); // nothing used, nothing earned: no line
      expect(await printLoyalty(f.session, tx, { id: b.bill!.id, status: "final" })).toBeNull();
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx, { channels: DEFAULT_LOYALTY.channels, count: "inc" });
      const r = await f.hand(await f.job(), 400, 1800);
      expect(plain(await printLoyalty(f.session, tx, { id: r.bill!.id, status: "final" }))).toEqual({ used: "400", earned: "18", balance: "618" }); // 1,800 in money, 1 per 100
      const off = { ...f.session, business: { ...f.session.business!, settings: { loyalty: { ...DEFAULT_LOYALTY, printOnBill: false } } } } as unknown as Session;
      expect(await printLoyalty(off, tx, { id: r.bill!.id, status: "final" })).toBeNull();
    });
  });

  it("works with an advance, and points alone can pay the rest", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.hand(await f.job(1500), 1000, 0);
      expect(Number(r.bill!.due)).toBe(0);
      expect(await f.points()).toBe(0);
      expect(await f.flow()).toEqual({ money: 1500, points: 500 });
    });
  });

  it("refuses what the rules don't allow", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { maxSharePct: 10 });
      const id = await f.job();
      await fails(f.hand(id, 5000, 0), /only 1,000 points/);
      await fails(f.hand(id, 405, 0), /steps of 10/);
      await fails(f.hand(id, 410, 0), /At most 400/);
      expect(await f.points()).toBe(1000);
    });
    await inRollback(async (tx) => { const f = await fixture(tx, { minRedeem: 2000 }); await fails(f.hand(await f.job(), 400, 1800), /from 2,000 points/); });
    await inRollback(async (tx) => {
      const f = await fixture(tx, {}, { without: ["loyalty.redeem"] });
      const id = await f.job();
      expect((await f.view(id)).loyalty!.redeem).toBeNull();
      await fails(f.hand(id, 400, 1800), /loyalty\.redeem/);
    });
  });

  it("pays later on a delivered bill; the max share counts points already used", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { maxSharePct: 20 }); // 400 of 2,000 = 800 points
      const id = await f.job();
      const r = await f.hand(id, 400, 0);
      expect(Number(r.bill!.due)).toBe(1800);
      await fails(payWithPoints(tx, f.session, { jobId: id, points: 410 }), /At most/);
      const limit = redeemLimit((await f.view(id)).loyalty!.redeem!, { balance: 600, due: 1800, total: 2000, used: 200 }).toNumber();
      const p = await payWithPoints(tx, f.session, { jobId: id, points: limit });
      expect(Number(p.due)).toBe(1800 - limit / 2);
      expect(await f.points()).toBe(600 - limit);
    });
  });

  it("the part paid with points earns none, at delivery and later", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { channels: { ...DEFAULT_LOYALTY.channels, repair: true }, repairRate: "own", repairEarnPoints: 1, repairEarnPer: 100 } as Partial<LoyaltySettings>);
      const id = await f.job();
      await f.hand(id, 400, 800);
      expect((await f.view(id)).loyalty!.earned).toBe("18.0000"); // on 1,800
      await payWithPoints(tx, f.session, { jobId: id, points: 200 });
      expect((await f.view(id)).loyalty!.earned).toBe("17.0000");
    });
  });

  it("a refund gives the same share back as points, and the rest as money", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const id = await f.job();
      const r = await f.hand(id, 400, 1800);
      const a = await refundJob(tx, f.session, refundSchema.parse({ jobId: id, amount: 500, paymentMethodId: f.cash, accountId: null }));
      expect(a.asPoints).toBe("50.00");
      expect(await f.points()).toBe(700);
      expect(await f.flow()).toEqual({ money: 1350, points: 150 });
      const b = await refundJob(tx, f.session, refundSchema.parse({ jobId: id, amount: 1500, paymentMethodId: f.cash, accountId: null }));
      expect(b.asPoints).toBe("150.00");
      expect(await f.points()).toBe(1000);
      expect(await f.flow()).toEqual({ money: 0, points: 0 });
      expect(await f.free()).toBe(0);
      expect((await pointsOnBill(tx, f.bid, r.bill!.id)).points.toNumber()).toBe(0);
    });
  });

  it("a returned line gives its share back; cancelling that return takes the points again", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const id = await f.job();
      const r = await f.hand(id, 400, 1800);
      const lines = await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${r.bill!.id} and unit_price_inc = 500`);
      const ret = await createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: r.bill!.id, docDate: today, refundNow: true, paymentMethodId: f.cash, accountId: null, lines: [{ lineId: lines[0]!.id, quantity: 1, resalable: false }] }));
      expect(ret.docNo).toBeTruthy();
      expect(await f.points()).toBe(700); // a quarter of the bill: 100 of the 400 points, 450 in cash
      expect(await f.flow()).toEqual({ money: 1350, points: 150 });
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.hand(await f.job(), 400, 1800);
      const lines = await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${r.bill!.id} and unit_price_inc = 500`);
      const ret = await createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: r.bill!.id, docDate: today, refundNow: false, lines: [{ lineId: lines[0]!.id, quantity: 1, resalable: false }] }));
      expect(await f.points()).toBe(700);
      expect(await f.flow()).toEqual({ money: 1800, points: 150 });
      await cancelReturnTx(tx, f.session, ret.id, "sale_return", "wrong");
      expect(await f.points()).toBe(600);
      expect(await f.flow()).toEqual({ money: 1800, points: 200 });
      expect(await f.free()).toBe(0);
    });
  });

  it("a bill made cheaper gives points back first; the rest is the customer's advance", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const id = await f.job();
      const r = await f.hand(id, 400, 1800);
      const v = await f.view(id);
      const edit = editBillSchema.parse({ jobId: id, lines: v.lines.map((l) => ({ lineId: l.lineId, quantity: 1, unitPrice: l.kind === "labour" ? 200 : 1500 })), removed: [], add: [], note: null });
      expect(await previewBillEdit(tx, f.session, edit)).toMatchObject({ total: "1700.00", asPoints: "200.00", over: "100.00" });
      const e = await editBill(tx, f.session, edit);
      expect(e).toMatchObject({ pointsBack: "200.00", kept: "100.00" });
      expect(await f.points()).toBe(1000);
      expect(await f.doc(r.bill!.id)).toMatchObject({ total: "1700.0000", paid: "1700.0000" });
      expect(await f.free()).toBe(100);
    });
  });

  for (const money of ["refund", "advance", "apply"] as const) it(`cancelling the bill always gives the points back as points (money: ${money})`, { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await f.hand(await f.job(), 400, 1800);
      await cancelSaleTx(tx, f.session, r.bill!.id, "test", money);
      expect(await f.points()).toBe(1000);
      const flow = await f.flow();
      expect(flow.points).toBe(0);
      expect(flow.money).toBe(money === "refund" ? 0 : 1800);
      expect(await f.free()).toBe(money === "refund" ? 0 : 1800); // never the points' 200
    });
  });
});
