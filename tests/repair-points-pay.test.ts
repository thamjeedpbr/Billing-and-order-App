import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { DEFAULT_LOYALTY, fmtPts, duesAfterAdvance, pointsPart, redeemLimit, redeemLimitOver, splitPoints, type LoyaltySettings, type PrintLoyalty } from "../src/lib/loyalty-config";
import { addLine, createJobs, createJobsSchema, deliver, deliverBatch, deliverBatchSchema, deliverSchema, editBill, editBillSchema, getJob, lineInSchema, payWithPoints, previewBillEdit, refundJob, refundSchema } from "../src/lib/services/repair";
import { loyaltyOverview } from "../src/lib/services/loyalty";
import { printLoyalty } from "../src/lib/print/build/sale";
import { pointsOnBill } from "../src/lib/services/loyalty-pay";
import { cancelReturnTx, createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { cancelSaleTx } from "../src/lib/services/sale-post";
import { ledgerBalances } from "../src/lib/services/gl";
import { receiptPayments } from "../src/lib/repair-receipt";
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
  /** two such jobs handed in together, both ready; the advance is the batch's */
  const batch = async (advance = 0) => {
    const { ids } = await createJobs(tx, session, createJobsSchema.parse({ contactId: C, devices: ["A1", "B1"].map((model) => ({ brand: "Acme", model, problems: ["Display"] })), advance: pay(advance) }));
    for (const id of ids) await addLine(tx, session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Fitting", unitPrice: 2000 }));
    for (const id of ids) await tx.execute(sql`update repair_jobs set status = 'ready' where id = ${id}`);
    return ids;
  };
  const handAll = (id: number, points: number, money: number) => deliverBatch(tx, session, deliverBatchSchema.parse({ jobId: id, points, payments: pay(money) }));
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
  return { bid, C, L: loc!.id, cash: cash!.id, session, pay, job, hand, batch, handAll, points, doc, flow, free, view: async (id: number) => (await getJob(session, id))! };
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
  it("a receipt for several jobs adds up one payment that was set on more than one bill", () => {
    const pay = (amount: string) => ({ payments: [{ id: 7, kind: "payment" as const, amount, at: "2027-01-01" }] });
    expect(receiptPayments([pay("300.00"), pay("200.00")]).map((p) => p.amount)).toEqual(["500.00"]);
  });
  it("splits points over bills paid together: each bill's own limit, and parts that add up to the cent", () => {
    const n = (x: Array<{ points: { toNumber(): number }; value: { toNumber(): number } }>) => x.map((p) => [p.points.toNumber(), p.value.toNumber()]);
    expect(duesAfterAdvance([300, 200, 100], 350).map(Number)).toEqual([0, 150, 100]);
    // half of 1,000 and half of 500: 1,000 and 500 points at 0.50
    expect(redeemLimitOver(r, 5000, [1000, 500]).toNumber()).toBe(1500);
    expect(n(splitPoints(r, [1000, 500], 1200))).toEqual([[1000, 500], [200, 100]]);
    expect(redeemLimitOver(r, 1234, [1000, 500]).toNumber()).toBe(1230);
    expect(redeemLimitOver(r, 99, [1000, 500]).toNumber()).toBe(0);
    // steps are lost per bill: 28 due = 50 points as one bill, but 20 on each of two
    expect(redeemLimitOver({ ...r, maxSharePct: 100 }, 5000, [14, 14]).toNumber()).toBe(40);
    const odd = splitPoints({ pointValue: 0.3335, minRedeem: 0, redeemStep: 1, maxSharePct: 100 }, [1, 1, 1], 6);
    expect(odd.reduce((a, p) => a + p.value.toNumber(), 0)).toBeCloseTo(2, 6); // 6 × 0.3335 = 2.00
    for (const p of odd) expect(p.value.toNumber()).toBeLessThanOrEqual(1);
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

  it("a batch: points go on the bills in turn, each within its own share; the money and the advance cover the rest", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      // the second bill is allowed though fewer than 700 points are left by then: the minimum is for the payment as a whole
      const f = await fixture(tx, { maxSharePct: 10, minRedeem: 700 });
      const [a, b] = await f.batch(300);
      expect((await f.view(a!)).batchMoney).toMatchObject({ readyDue: "3700.00", advanceLeft: "300.00" });
      // a tenth of 1,700 and of 2,000: 340 + 400 points, worth 370
      const r = await f.handAll(a!, 740, 3330);
      expect(r.delivered.map((d) => [d.id, Number(d.bill!.due)])).toEqual([[a, 0], [b, 0]]);
      expect(r.paid).toBe("3330.00");
      expect(await f.points()).toBe(260);
      expect(await f.flow()).toEqual({ money: 3630, points: 370 });
      expect(await f.free()).toBe(0);
      const on = await Promise.all(r.delivered.map((d) => pointsOnBill(tx, f.bid, d.bill!.id)));
      expect(on.map((x) => [x.points.toNumber(), x.value.toNumber()])).toEqual([[340, 170], [400, 200]]);
      for (const d of r.delivered) expect(await f.doc(d.bill!.id)).toMatchObject({ total: "2000.0000", paid: "2000.0000" });
      // the batch's receipt lists each payment once, and they come to what was paid
      const views = await Promise.all([a!, b!].map((id) => f.view(id)));
      expect(receiptPayments(views).map((p) => Number(p.amount)).sort((x, y) => x - y)).toEqual([170, 200, 300, 3330]);
      expect(receiptPayments([views[1]!]).reduce((s, p) => s + Number(p.amount), 0)).toBe(2000); // one job alone: its own part
    });
  });

  it("a batch: only the part paid with money earns points", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { channels: { ...DEFAULT_LOYALTY.channels, repair: true }, maxSharePct: 10 });
      const [a] = await f.batch();
      const plainJob = await f.job();
      const full = await f.hand(plainJob, 0, 2000);
      const each = Number((await printLoyalty(f.session, tx, { id: full.bill!.id, status: "final" }))!.earned);
      expect(each).toBeGreaterThan(0);
      const r = await f.handAll(a!, 800, 3600);
      for (const d of r.delivered) {
        const l = (await printLoyalty(f.session, tx, { id: d.bill!.id, status: "final" }))!;
        expect(Number(l.used)).toBe(400);
        expect(Number(l.earned)).toBeLessThan(each);
        expect(Number(l.earned)).toBeGreaterThanOrEqual(Math.floor(each * 0.9) - 1);
      }
    });
  });

  it("a batch: what points and money don't cover stays due on the last bill", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const [a] = await f.batch();
      const r = await f.handAll(a!, 1000, 2000); // 500 on the first bill, 1,500 money there, 500 on the second
      expect(r.delivered.map((d) => Number(d.bill!.due))).toEqual([0, 1500]);
      expect(await f.points()).toBe(0);
      expect(await f.free()).toBe(0);
    });
  });

  it("a batch: refuses too many points, too much money, and someone who may not use points", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { maxSharePct: 10 });
      const [a] = await f.batch();
      await fails(f.handAll(a!, 810, 0), /At most 800 points can be used on these bills/);
      await fails(f.handAll(a!, 795, 0), /steps of 10/);
      await fails(f.handAll(a!, 800, 3700), /more than the ready jobs come to \(3600\.00\)/);
      expect(await f.points()).toBe(1000);
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx, {}, { without: ["loyalty.redeem"] });
      const [a] = await f.batch();
      await fails(f.handAll(a!, 100, 3950), /loyalty\.redeem/);
    });
  });
});
