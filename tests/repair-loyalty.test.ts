import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { DEFAULT_LOYALTY, baseRate, loyaltySettings, type LoyaltySettings } from "../src/lib/loyalty-config";
import { addLine, cancelJob, cancelSchema, createJobs, createJobsSchema, deliver, deliverSchema, getJob, lineInSchema, refundJob, refundSchema, setJobDiscount } from "../src/lib/services/repair";
import { loyaltyOverview, loyaltySettingsSchema, saveLoyaltySettings, syncDocumentLoyalty } from "../src/lib/services/loyalty";
import { createSaleReturnTx, saleReturnSchema } from "../src/lib/services/return-post";
import { refreshPaid } from "../src/lib/services/documents";
import { partyOptions } from "../src/lib/services/party-options";

/** Loyalty points on repairs (modules/loyalty.md §5a): the job's bill earns through the one path every sale uses. */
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

const OWN = { repairRate: "own", repairEarnPoints: 2, repairEarnPer: 100 } as const;

async function fixture(tx: Tx, loyalty: Partial<LoyaltySettings> = {}, opts: { on?: boolean; noView?: boolean } = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const settings = { ...(business.settings ?? {}), repair: { warrantyDays: 30, overrunPct: 10 }, loyalty: { ...DEFAULT_LOYALTY, startedAt: new Date(Date.now() - 3600_000).toISOString(), ...loyalty } };
  const enabledModules = { ...(business.enabledModules ?? {}), repair: true, loyalty: opts.on !== false };
  await tx.execute(sql`update businesses set settings = ${JSON.stringify(settings)}::jsonb, enabled_modules = ${JSON.stringify(enabledModules)}::jsonb where id = ${bid}`);
  const [loc] = await tx.execute<{ id: number }>(sql`select id::int from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const [usr] = await tx.execute<{ id: number }>(sql`select id::int from users where business_id = ${bid} order by id limit 1`);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, usr!.id) }))!;
  const [cash] = await tx.execute<{ id: number }>(sql`select id::int from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const session = {
    user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: loc!.id }, business: { ...business, enabledModules, settings },
    permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only" && !(opts.noView && k === "loyalty.view"))), denied: new Set<string>(), locationIds: [loc!.id],
  } as unknown as Session;
  const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${"T-RLoyal " + Math.random()}, '9000077777') returning id::int`);
  const C = cust!.id;
  const pay = (amount: number) => [{ paymentMethodId: cash!.id, accountId: null, amount }];
  /** a job with an outside part (2,200) and labour (500) */
  const job = async () => {
    const { ids: [id] } = await createJobs(tx, session, createJobsSchema.parse({ contactId: C, devices: [{ brand: "Acme", model: "X1", problems: ["Display"] }], advance: [] }));
    await addLine(tx, session, lineInSchema.parse({ jobId: id, kind: "outside", description: "New screen", unitPrice: 2200, cost: 1500 }));
    await addLine(tx, session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Fitting", unitPrice: 500 }));
    await tx.execute(sql`update repair_jobs set status = 'ready' where id = ${id}`);
    return id!;
  };
  const hand = (id: number, paid = 2700) => deliver(tx, session, deliverSchema.parse({ jobId: id, payments: paid ? pay(paid) : [] }));
  const points = async () => Number((await tx.execute<{ v: string }>(sql`select coalesce(sum(points), 0)::text v from loyalty_entries where contact_id = ${C}`))[0]!.v);
  const rows = async () => (await tx.execute<{ n: number }>(sql`select count(*)::int n from loyalty_entries where contact_id = ${C}`))[0]!.n;
  const view = async (id: number) => (await getJob(session, id))!;
  return { bid, C, L: loc!.id, U: usr!.id, cash: cash!.id, session, pay, job, hand, points, rows, view };
}

describe("the repair rate (no database)", () => {
  it("is the sales rate until the shop sets its own, and only for repairs", () => {
    const same = loyaltySettings({ loyalty: { earnPoints: 3, earnPer: 50, repairEarnPoints: 9 } });
    expect(same.repairRate).toBe("same");
    expect(baseRate(same, "repair")).toEqual({ earnPoints: 3, earnPer: 50 });
    const own = loyaltySettings({ loyalty: { earnPoints: 3, earnPer: 50, ...OWN } });
    expect(baseRate(own, "repair")).toEqual({ earnPoints: 2, earnPer: 100 });
    for (const c of ["counter", "pos", "online", "rental", "lanes"] as const) expect(baseRate(own, c)).toEqual({ earnPoints: 3, earnPer: 50 });
    expect(loyaltySettings({ loyalty: { repairRate: "x", repairEarnPer: -1 } }).repairRate).toBe("same");
  });
});

run("loyalty points on repairs (database)", () => {
  it("own rate: parts and labour earn once at delivery, and the job shows it before and after", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, OWN);
      const id = await f.job();
      expect((await f.view(id)).loyalty).toMatchObject({ balance: "0", earned: null, expected: "54", when: "billed" });
      expect(await f.points()).toBe(0); // looking gives nothing
      const out = await f.hand(id);
      expect(await f.points()).toBe(54); // 2,700 at 2 per 100
      expect(await f.rows()).toBe(1); // the sale path and the delivery both sync: still one entry
      expect((await syncDocumentLoyalty(tx, f.bid, out.bill!.id)).changed).toBe(0);
      await refreshPaid(tx, out.bill!.id);
      expect(await f.points()).toBe(54);
      const v = await f.view(id);
      expect(v.loyalty).toMatchObject({ earned: "54.0000", expected: null });
      expect(Number(v.loyalty!.balance)).toBe(54);
      expect((await loyaltyOverview(tx, f.bid, f.C)).history[0]).toMatchObject({ docId: out.bill!.id, jobId: id, jobNo: v.job.jobNo });
    });
  });

  it("same as sales by default; repair switched off or the module off earns nothing", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => { const f = await fixture(tx); await f.hand(await f.job()); expect(await f.points()).toBe(27); });
    await inRollback(async (tx) => {
      const f = await fixture(tx, { ...OWN, channels: { ...DEFAULT_LOYALTY.channels, repair: false } });
      const id = await f.job();
      expect((await f.view(id)).loyalty!.expected).toBeNull();
      await f.hand(id); expect(await f.points()).toBe(0);
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx, OWN, { on: false });
      const id = await f.job(); await f.hand(id);
      expect(await f.points()).toBe(0);
    });
  });

  it("the job discount lowers the points, and the amount shown before delivery is what is given", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, OWN);
      const id = await f.job();
      await setJobDiscount(tx, f.session, { jobId: id, discountType: "fixed", discountValue: 200 });
      const { expected } = (await f.view(id)).loyalty!;
      expect(expected).toBe("50"); // 2,500 at 2 per 100
      await f.hand(id, 2500);
      expect(await f.points()).toBe(50);
    });
  });

  it("a returned line and a refund take their points back; a cancelled job earns nothing", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, OWN);
      const out = await f.hand(await f.job());
      const [labour] = await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${out.bill!.id} and description = 'Fitting'`);
      await createSaleReturnTx(tx, f.session, saleReturnSchema.parse({ saleId: out.bill!.id, docDate: today, lines: [{ lineId: labour!.id, quantity: 1 }] }));
      expect(await f.points()).toBe(44); // 2,200 left
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx, OWN);
      const id = await f.job(); await f.hand(id);
      await refundJob(tx, f.session, refundSchema.parse({ jobId: id, amount: 700, paymentMethodId: f.cash, accountId: null, note: "Goodwill" }));
      expect(await f.points()).toBe(40); // 2,000 left
      await refundJob(tx, f.session, refundSchema.parse({ jobId: id, amount: 2000, paymentMethodId: f.cash, accountId: null, note: "All of it" }));
      expect(await f.points()).toBe(0);
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx, OWN);
      await cancelJob(tx, f.session, cancelSchema.parse({ jobId: await f.job(), as: "cancelled", reason: "Not wanted", payments: [] }));
      expect(await f.rows()).toBe(0);
    });
  });

  it("earn when fully paid: a repair on credit waits for the money", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { ...OWN, when: "paid" });
      const id = await f.job();
      const out = await f.hand(id, 700);
      expect(await f.points()).toBe(0);
      expect((await f.view(id)).loyalty).toMatchObject({ earned: null, expected: "54", when: "paid" });
      const [p] = await tx.execute<{ id: number }>(sql`insert into payments (business_id, location_id, contact_id, payment_method_id, direction, amount, paid_at, created_by) values (${f.bid}, ${f.L}, ${f.C}, ${f.cash}, 'in', 2000, now(), ${f.U}) returning id::int`);
      await tx.execute(sql`insert into payment_allocations (payment_id, document_id, amount) values (${p!.id}, ${out.bill!.id}, 2000)`);
      await refreshPaid(tx, out.bill!.id);
      expect(await f.points()).toBe(54);
    });
  });

  it("the setting saves, needs an amount, and an old bill keeps its rate", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, OWN);
      const out = await f.hand(await f.job());
      const { startedAt: _s, ...form } = loyaltySettings(f.session.business!.settings as Record<string, unknown>); void _s;
      const saved = await saveLoyaltySettings(tx, f.session, loyaltySettingsSchema.parse({ ...form, repairEarnPoints: 5 }));
      expect(saved).toMatchObject({ repairRate: "own", repairEarnPoints: 5, repairEarnPer: 100, earnPoints: 1 });
      expect(loyaltySettingsSchema.safeParse({ ...form, repairEarnPer: 0 }).success).toBe(false);
      expect((await syncDocumentLoyalty(tx, f.bid, out.bill!.id)).changed).toBe(0);
      await f.hand(await f.job());
      expect(await f.points()).toBe(54 + 135);
    });
  });

  it("points show only to those who may see them", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, OWN);
      await f.hand(await f.job());
      expect(Number((await partyOptions(f.session, "repair", { ids: [f.C], limit: 0 }))[0]!.points)).toBe(54);
      expect((await partyOptions(f.session, "customer", { ids: [f.C], limit: 0 }))[0]!.points).toBeUndefined();
    });
    await inRollback(async (tx) => {
      const f = await fixture(tx, OWN, { noView: true });
      const id = await f.job(); await f.hand(id);
      expect((await f.view(id)).loyalty).toBeNull();
      expect((await partyOptions(f.session, "repair", { ids: [f.C], limit: 0 }))[0]!.points).toBeUndefined();
    });
  });
});
