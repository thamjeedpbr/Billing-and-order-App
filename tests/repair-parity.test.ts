import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { walletBalance } from "../src/lib/services/customer-balance";
import { advancesFor } from "../src/lib/services/shop-common";
import { seal } from "../src/lib/db/secret-box";
import { WA_EVENTS } from "../src/lib/services/whatsapp-settings";
import {
  addLine, lineInSchema, setLine, setJobDiscount, jobDiscountSchema, deliver, deliverSchema, changeStatus, createJobs, createJobsSchema, updateJob, updateJobSchema, cancelJob, cancelSchema,
  batchChangeStatus, addDeviceToBatch, addToBatchSchema, linkJobToBatch, removeFromBatch, removeFromBatchSchema, deliverBatch, deliverBatchSchema, getJob, listJobs, contactJobs, trackJobTx,
} from "../src/lib/services/repair";
import { repairSettings } from "../src/lib/services/repair-settings";
import { REPAIR_REPORTS } from "../src/lib/services/reports/repair";

// reads (getJob, list, reports) call getDb(): point it at the test's own rolled-back transaction
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** Quikpair-parity additions to Repair (discounts, outside parts, batches, WhatsApp opt-in, list filters), rolled back. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
process.env.DB_CRED_KEY ??= Buffer.from(Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx); await expectContactBooks(tx);
    throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx, extraSettings: Record<string, unknown> = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const L = Number(loc!.id);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(usr!.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const settings = { ...(business.settings ?? {}), repair: { warrantyDays: 30, overrunPct: 10 }, ...extraSettings };
  await tx.execute(sql`update businesses set settings = ${JSON.stringify(settings)}::jsonb where id = ${bid}`);
  const all = PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only");
  const mk = (perms: string[]) => ({
    user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L },
    business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), repair: true }, settings },
    permissions: new Set(perms), denied: new Set<string>(), locationIds: [L],
  } as unknown as Session);
  const session = mk(all);
  const noDiscount = mk(all.filter((k) => k !== "repair.discount"));
  const tag = Math.floor(Math.random() * 1e8);
  const customer = async (name: string) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${name + " " + tag}, '9000066666') returning id`))[0]!.id);
  const C = await customer("T-Parity");
  const product = async (name: string, price: number) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id) values (${bid}, ${name}, ${name + tag}, ${unit!.id}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${bid}, ${p!.id}, ${name + tag}, ${price}, ${price}) returning id`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  const job = async (id: number) => (await tx.select().from(schema.repairJobs).where(sql`id = ${id}`))[0]!;
  const doc = async (id: number) => (await tx.execute<{ status: string; grand_total: string; discount_type: string | null; discount_value: string; discount_amount: string; paid_total: string }>(sql`
    select status, grand_total, discount_type, discount_value, discount_amount, paid_total from documents where id = ${id}`))[0]!;
  const docLines = async (id: number) => tx.execute<{ description: string | null; line_discount_type: string | null; line_discount_value: string; line_total: string }>(sql`
    select description, line_discount_type, line_discount_value, line_total from document_lines where document_id = ${id} order by line_no`);
  const pay = (amount: number) => [{ paymentMethodId: Number(cash!.id), accountId: null, amount }];
  const jobs = (devices: Array<Record<string, unknown>>, advance = 0, contactId = C) => createJobs(tx, session, createJobsSchema.parse({ contactId, devices, advance: advance ? pay(advance) : [] }));
  const waJobs = async (entityId: number) => (await tx.execute<{ event: string }>(sql`
    select payload->>'event' as event from jobs where kind = 'whatsapp_send' and business_id = ${bid} and (payload->>'entityId')::int = ${entityId} order by id`)).map((r) => r.event);
  return { bid, L, C, session, noDiscount, customer, product, job, doc, docLines, pay, jobs, waJobs };
}

const filters = { from: "2000-01-01", to: "2100-01-01", range: "custom" as const, locationId: null, params: {}, tz: "Asia/Kolkata", sort: "", view: "", q: "" };

run("repair parity", () => {
  it("line and job discounts reach the bill: line discounts on the lines, the job discount as the header discount", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [id] } = await f.jobs([{ brand: "Acme", model: "X1" }]);
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Board work", unitPrice: 1000, discountType: "percentage", discountValue: 10 }));
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "outside", description: "Speaker (bought)", unitPrice: 500, cost: 300 }));
      // no repair.discount: neither a line discount nor a job discount
      await expect(addLine(tx, f.noDiscount, lineInSchema.parse({ jobId: id, kind: "labour", description: "X", unitPrice: 10, discountType: "fixed", discountValue: 1 }))).rejects.toThrow(/repair.discount/);
      await expect(setJobDiscount(tx, f.noDiscount, jobDiscountSchema.parse({ jobId: id, discountType: "fixed", discountValue: 50 }))).rejects.toThrow(/repair.discount/);
      await expect(addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "X", unitPrice: 10, discountType: "percentage", discountValue: 120 }))).rejects.toThrow(/100%/);

      const r = await setJobDiscount(tx, f.session, jobDiscountSchema.parse({ jobId: id, discountType: "fixed", discountValue: 50 }));
      expect(Number(r.total)).toBe(1350);
      const j = await f.job(id!);
      expect(j).toMatchObject({ discountType: "fixed", discountValue: "50.0000" });
      // the draft keeps both through a later edit (the lines are rewritten on every save)
      const lid = (await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${j.saleDocumentId} order by line_no limit 1`))[0]!.id;
      await setLine(tx, f.session, { jobId: id!, lineId: lid, quantity: 1, unitPrice: null });
      expect(Number((await f.doc(j.saleDocumentId!)).grand_total)).toBe(1350);

      const v = await getJob(f.session, id!);
      expect(v!.money).toMatchObject({ gross: "1500.00", lineDiscount: "100.00", discount: "50.00", total: "1350.00" });
      expect(v!.lines.map((l) => l.kind)).toEqual(["labour", "outside"]);
      expect(v!.lines[1]!.unitCost).toBe("300.0000");

      // Deliver changes the job discount to 10 % and bills it
      await changeStatus(tx, f.session, { jobId: id!, to: "ready" });
      const out = await deliver(tx, f.session, deliverSchema.parse({ jobId: id, payments: f.pay(1260), discountType: "percentage", discountValue: 10 }));
      const d = await f.doc(out.bill!.id);
      expect(d).toMatchObject({ status: "final", discount_type: "percentage" });
      expect(Number(d.discount_value)).toBe(10);
      expect(Number(d.discount_amount)).toBe(140);   // 10 % of 900 + 500
      expect(Number(d.grand_total)).toBe(1260);
      const lines = await f.docLines(out.bill!.id);
      expect(lines[0]).toMatchObject({ line_discount_type: "percentage" });
      expect(Number(lines[0]!.line_discount_value)).toBe(10);
      expect(Number(lines[0]!.line_total)).toBe(900);
      expect(lines[1]!.line_discount_type).toBeNull();
      // the tracking page shows the discount
      const t = await trackJobTx(tx, (await f.job(id!)).publicToken);
      expect(t).toMatchObject({ total: "1260.00", discount: "240.00", gross: "1500.00" });
    });
  });

  it("an outside part moves no stock, its cost counts in the repair profit and stays hidden without the cost permission", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [id] } = await f.jobs([{ brand: "Acme", model: "X2" }]);
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "outside", description: "Back glass (outside)", unitPrice: 800, cost: 450, quantity: 1 }));
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Fitting", unitPrice: 200 }));
      await expect(addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "outside", description: "No cost", unitPrice: 10 }))).rejects.toThrow(/cost/);
      const moves = await tx.execute<{ n: number }>(sql`select count(*)::int n from stock_movements m join documents d on d.id = m.document_id where d.id = ${(await f.job(id!)).saleDocumentId}`);
      expect(moves[0]!.n).toBe(0);
      await changeStatus(tx, f.session, { jobId: id!, to: "ready" });
      const out = await deliver(tx, f.session, deliverSchema.parse({ jobId: id, payments: f.pay(1000) }));
      // the cost row follows the final bill's line
      const rc = await tx.execute<{ c: string }>(sql`select rc.unit_cost::text c from repair_line_costs rc join document_lines dl on dl.id = rc.document_line_id where dl.document_id = ${out.bill!.id}`);
      expect(rc.map((r) => Number(r.c))).toEqual([450]);
      const profit = await REPAIR_REPORTS.find((r) => r.slug === "repair-profit")!.run!(f.session, filters);
      const row = profit.rows.find((r) => r._href === `/repairs/${id}`)!;
      expect(Number(row.parts)).toBe(800);
      expect(Number(row.labour)).toBe(200);
      expect(Number(row.cost)).toBe(450);
      expect(Number(row.profit)).toBe(550);
      const parts = await REPAIR_REPORTS.find((r) => r.slug === "repair-parts-used")!.run!(f.session, filters);
      expect(parts.rows.some((r) => String(r.product).startsWith("Back glass") && Number(r.cost) === 450)).toBe(true);
      // without repair.view_part_cost: no cost column, no cost on the job
      const noCost = { ...f.session, permissions: new Set([...f.session.permissions].filter((k) => k !== "repair.view_part_cost")) } as Session;
      const hidden = await REPAIR_REPORTS.find((r) => r.slug === "repair-profit")!.run!(noCost, filters);
      expect(hidden.rows.find((r) => r._href === `/repairs/${id}`)!.cost).toBeUndefined();
      expect((await getJob(noCost, id!))!.lines.every((l) => l.unitCost == null)).toBe(true);
    });
  });

  it("Apply to all in batch moves the devices that can and lists the skipped ones with the reason", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [a, b, c] } = await f.jobs([{ model: "A" }, { model: "B" }, { model: "C" }]);
      await changeStatus(tx, f.session, { jobId: b!, to: "in_progress" });
      await cancelJob(tx, f.session, cancelSchema.parse({ jobId: c, reason: "Customer took it back" }));
      const r = await batchChangeStatus(tx, f.session, { jobId: a!, to: "in_progress" });
      expect(r.moved.map((x) => x.id)).toEqual([a]);
      expect(r.skipped).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: b, reason: expect.stringMatching(/already/i) }),
        expect.objectContaining({ id: c, reason: expect.stringMatching(/closed/i) }),
      ]));
      expect((await f.job(a!)).status).toBe("in_progress");
      // a job outside any batch can't use it
      const { ids: [solo] } = await f.jobs([{ model: "Solo" }]);
      await expect(batchChangeStatus(tx, f.session, { jobId: solo!, to: "ready" })).rejects.toThrow(/not in a batch/);
    });
  });

  it("adding and removing devices keeps the batch's shared advance right", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      // single job with a 500 advance becomes a batch when a device is added
      const { ids: [a] } = await f.jobs([{ model: "A" }], 500);
      const added = await addDeviceToBatch(tx, f.session, addToBatchSchema.parse({ jobId: a, device: { model: "B" } }));
      const ja = await f.job(a!);
      expect(ja.batchNo).toBe(ja.jobNo);
      expect((await f.job(added.id)).batchNo).toBe(ja.jobNo);
      // an existing open job of the same customer, with its own 200 advance, joins
      const { ids: [d] } = await f.jobs([{ model: "D" }], 200);
      await linkJobToBatch(tx, f.session, { jobId: a!, otherJobId: d! });
      expect((await f.job(d!)).batchNo).toBe(ja.jobNo);
      // another customer's job can't join
      const other = await f.customer("T-Other");
      const { ids: [x] } = await f.jobs([{ model: "X" }], 0, other);
      await expect(linkJobToBatch(tx, f.session, { jobId: a!, otherJobId: x! })).rejects.toThrow(/another customer/);
      expect(Number((await getJob(f.session, added.id))!.batchMoney!.advanceLeft)).toBe(700);

      // A (holding the 500) leaves: its unused advance stays with the batch
      const r = await removeFromBatch(tx, f.session, removeFromBatchSchema.parse({ jobId: a }));
      expect(r).toMatchObject({ advanceMoved: "500.00", disbanded: false });
      expect((await f.job(a!)).batchNo).toBeNull();
      expect(Number((await advancesFor(tx, f.bid, "repair_job", a!)).left)).toBe(0);
      const bm = (await getJob(f.session, added.id))!.batchMoney!;
      expect(Number(bm.advanceLeft)).toBe(700);
      expect(bm.jobs.map((j) => j.id).sort()).toEqual([added.id, d].sort());
      // D leaves taking its own advance: the batch is down to one job, so it disbands
      const r2 = await removeFromBatch(tx, f.session, removeFromBatchSchema.parse({ jobId: d, advance: "job" }));
      expect(r2).toMatchObject({ advanceMoved: "0.00", disbanded: true });
      expect((await f.job(added.id)).batchNo).toBeNull();
      expect(Number((await advancesFor(tx, f.bid, "repair_job", d!)).left)).toBe(200);
      expect(Number((await advancesFor(tx, f.bid, "repair_job", added.id)).left)).toBe(500);
      // the money never left the customer's wallet
      expect(Number(await walletBalance(tx, f.C))).toBe(700);
    });
  });

  it("Deliver whole batch takes one payment and settles every ready job from it", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [a, b, c] } = await f.jobs([{ model: "A" }, { model: "B" }, { model: "C" }], 100);
      for (const [id, amt] of [[a, 300], [b, 200], [c, 50]] as const) await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Work", unitPrice: amt }));
      await changeStatus(tx, f.session, { jobId: a!, to: "ready" });
      await changeStatus(tx, f.session, { jobId: b!, to: "ready" });
      const bm = (await getJob(f.session, a!))!.batchMoney!;
      expect(bm).toMatchObject({ total: "550.00", advanceLeft: "100.00", pending: "450.00", readyCount: 2, readyDue: "400.00" });
      await expect(deliverBatch(tx, f.session, deliverBatchSchema.parse({ jobId: a, payments: f.pay(500) }))).rejects.toThrow(/more than/);
      const r = await deliverBatch(tx, f.session, deliverBatchSchema.parse({ jobId: a, payments: f.pay(400) }));
      expect(r.delivered.map((x) => x.id)).toEqual([a, b]);
      for (const x of r.delivered) expect(Number((await f.doc(x.bill!.id)).paid_total)).toBe(Number((await f.doc(x.bill!.id)).grand_total));
      expect((await f.job(c!)).status).toBe("received");
      expect(Number(await walletBalance(tx, f.C))).toBe(0);
    });
  });

  it("WhatsApp auto-messages go only to opted-in jobs, and the new events (estimate, in progress, waiting for parts, cancelled, general) queue", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const allOn = Object.fromEntries(WA_EVENTS.map((e) => [e, { on: true, template: `t_${e}` }]));
      const f = await fixture(tx, { whatsapp: { enabled: true, phoneNumberId: "1098765", language: "en", countryCode: "91", linkBase: "https://shop.example.test", events: allOn, accessToken: await seal("T") } });
      const { ids: [off, on] } = await f.jobs([{ model: "Off", waUpdates: false, estimate: 500 }, { model: "On", estimate: 500 }]);
      expect((await f.job(on!)).waUpdates).toBe(true);
      expect((await f.job(off!)).waUpdates).toBe(false);
      for (const id of [off!, on!]) {
        await changeStatus(tx, f.session, { jobId: id, to: "diagnosing" });
        await changeStatus(tx, f.session, { jobId: id, to: "waiting_parts" });
        await changeStatus(tx, f.session, { jobId: id, to: "in_progress" });
        await changeStatus(tx, f.session, { jobId: id, to: "waiting_parts" });
      }
      expect(await f.waJobs(off!)).toEqual([]);
      expect(await f.waJobs(on!)).toEqual(["repair_received", "repair_estimate", "repair_status", "repair_waiting_parts", "repair_in_progress", "repair_waiting_parts"]);
      await cancelJob(tx, f.session, cancelSchema.parse({ jobId: on, reason: "No parts" }));
      expect((await f.waJobs(on!)).at(-1)).toBe("repair_cancelled");
      // opting in later starts the messages
      await updateJob(tx, f.session, updateJobSchema.parse({ jobId: off, waUpdates: true }));
      await changeStatus(tx, f.session, { jobId: off!, to: "ready" });
      expect(await f.waJobs(off!)).toEqual(["repair_ready"]);
    });
  });

  it("intake: hand-typed warranty, backdating (repair.backdate), typed chips learned with repair.settings; list filters and the customer's jobs", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const back = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() - 3 * 86_400_000));
      const r = await createJobs(tx, f.session, createJobsSchema.parse({ contactId: f.C, receivedAt: `${back}T10:30`,
        devices: [{ model: "W", problems: ["Display", "Mic hiss"], accessoriesIn: ["Pouch"], intakeWarranty: true, intakeWarrantyNote: "Brand warranty, bill seen", intakeWarrantyUntil: "2027-01-31", lockType: "pattern", lockSecret: "1-5-9-6" }] }));
      const j = await f.job(r.ids[0]!);
      expect(j).toMatchObject({ intakeWarranty: true, intakeWarrantyNote: "Brand warranty, bill seen", intakeWarrantyUntil: "2027-01-31", lockType: "pattern" });
      expect(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(j.createdAt)).toBe(back);
      const [b] = await tx.execute<{ settings: Record<string, unknown> }>(sql`select settings from businesses where id = ${f.bid}`);
      const rs = repairSettings(b!.settings);
      expect(rs.problems).toContain("Mic hiss");
      expect(rs.accessories).toContain("Pouch");
      // without repair.backdate the date is refused; without repair.settings the chip stays on the job only
      const plain = { ...f.session, permissions: new Set([...f.session.permissions].filter((k) => k !== "repair.backdate" && k !== "repair.settings")) } as Session;
      await expect(createJobs(tx, plain, createJobsSchema.parse({ contactId: f.C, receivedAt: `${back}T10:30`, devices: [{ model: "Z" }] }))).rejects.toThrow(/repair.backdate/);
      const r2 = await createJobs(tx, plain, createJobsSchema.parse({ contactId: f.C, devices: [{ model: "Z", problems: ["Odd noise"] }] }));
      expect((await f.job(r2.ids[0]!)).problems).toEqual(["Odd noise"]);
      const [b2] = await tx.execute<{ settings: Record<string, unknown> }>(sql`select settings from businesses where id = ${f.bid}`);
      expect(repairSettings(b2!.settings).problems).not.toContain("Odd noise");

      // list filters: date range, problem, customer, payment due
      await addLine(tx, f.session, lineInSchema.parse({ jobId: r2.ids[0], kind: "labour", description: "Look", unitPrice: 99 }));
      const ids = async (q: Parameters<typeof listJobs>[1]) => (await listJobs(f.session, { tab: "open", ...q })).rows.map((x) => x.id);
      expect(await ids({ contactId: f.C, from: back, to: back })).toEqual([r.ids[0]]);
      expect(await ids({ contactId: f.C, problem: "Odd noise" })).toEqual([r2.ids[0]]);
      expect(await ids({ contactId: f.C, due: true })).toEqual([r2.ids[0]]);
      const mine = await contactJobs(f.session, f.C);
      expect(mine.count).toBe(2);
      expect(mine.rows.map((x) => x.id).sort()).toEqual([...r.ids, ...r2.ids].sort());
    });
  });
});
