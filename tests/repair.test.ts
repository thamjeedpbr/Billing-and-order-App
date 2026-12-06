import "../src/lib/env/load";
import { expectContactBooks } from "./support/contact-check";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import { receiveStock, type Tx } from "../src/lib/services/stock";
import { walletBalance } from "../src/lib/services/customer-balance";
import { updateJob, updateJobSchema, addLine, cancelJob, changeStatus, createJobs, createJobsSchema, deliver, deliverSchema, cancelSchema, lineInSchema, removeLine, reopen, revealLock, trackJobTx, canMove,
  deleteJob, approveByToken, approveEstimate, takeAdvance, boardJobs, repairWidgetData, listJobs, logMessage, warrantyPrice, reopenSchema } from "../src/lib/services/repair";
import { repairSettings, renderRepairMessage, statusLabels, messageEventFor, REPAIR_DEFAULTS } from "../src/lib/services/repair-settings";
import { REPAIR_REPORTS } from "../src/lib/services/reports/repair";
import { allow } from "../src/lib/rate-limit";

// reads (list, board, widget, reports) call getDb(): point it at the test's own rolled-back transaction
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * Repair jobs (modules/repair.md, docs/25 M1) against TEST_DATABASE_URL, each test in a transaction that is rolled back.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
// a throwaway key so the lock can be sealed (secret-box.ts); never a real install's key
process.env.DB_CRED_KEY ??= Buffer.from(Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64");

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx); await expectContactBooks(tx);
    throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const L = Number(loc!.id);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(usr!.id)) }))!;
  const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
  const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
  const session = {
    user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L },
    business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), repair: true }, settings: { ...(business.settings ?? {}), repair: { warrantyDays: 30, overrunPct: 10 } } },
    permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only")), denied: new Set<string>(), locationIds: [L],
  } as unknown as Session;
  const tag = Math.floor(Math.random() * 1e8);
  const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${"T-Repair " + tag}, '9000077777') returning id`);
  const C = Number(cust!.id);
  const product = async (name: string, price: number, serialised = false) => {
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, enable_serial_numbers) values (${bid}, ${name}, ${name + tag}, ${unit!.id}, ${serialised}) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${bid}, ${p!.id}, ${name + tag}, ${price}, ${price}) returning id`);
    return { productId: Number(p!.id), variationId: Number(v!.id) };
  };
  const receive = async (pr: { productId: number; variationId: number }, qty: number, cost: number, serials?: string[]) => {
    const [d] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${"r" + Math.random()}, ${bid}, ${L}, 'purchase', 'received', now(), ${usr!.id}) returning id`);
    const [l] = await tx.execute<{ id: number }>(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${d!.id}, 1, ${pr.productId}, ${pr.variationId}, ${qty}) returning id`);
    await receiveStock(tx, { businessId: bid, locationId: L, variationId: pr.variationId, productId: pr.productId, documentId: Number(d!.id), documentLineId: Number(l!.id), movedAt: new Date(), createdBy: Number(usr!.id), type: "purchase", qty, unitCost: cost, serials: serials?.map((n) => ({ number: n })) });
  };
  const level = async (variationId: number) => Number((await tx.execute<{ q: string }>(sql`select qty_on_hand q from stock_levels where variation_id = ${variationId} and location_id = ${L}`))[0]?.q ?? 0);
  const job = async (id: number) => (await tx.select().from(schema.repairJobs).where(sql`id = ${id}`))[0]!;
  const doc = async (id: number) => (await tx.execute<{ status: string; doc_no: string | null; sub_type: string | null; grand_total: string; payment_status: string }>(sql`select status, doc_no, sub_type, grand_total, payment_status from documents where id = ${id}`))[0];
  const newJob = (extra: Record<string, unknown> = {}, advance = 0) => createJobs(tx, session, createJobsSchema.parse({
    contactId: C, devices: [{ brand: "Acme", model: "X1", problems: ["Display"], ...extra }],
    advance: advance ? [{ paymentMethodId: Number(cash!.id), accountId: null, amount: advance }] : [],
  }));
  return { bid, L, C, session, cash: Number(cash!.id), product, receive, level, job, doc, newJob };
}

run("repair jobs", () => {
  it("a batch of two devices makes two jobs with one batch number and no bill yet", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const r = await createJobs(tx, f.session, createJobsSchema.parse({ contactId: f.C, devices: [{ brand: "Acme", model: "X1" }, { brand: "Acme", model: "Tab 2" }] }));
      expect(r.ids).toHaveLength(2);
      const [a, b] = [await f.job(r.ids[0]!), await f.job(r.ids[1]!)];
      expect(a.batchNo).toBeTruthy();
      expect(b.batchNo).toBe(a.batchNo);
      expect(a.jobNo).not.toBe(b.jobNo);
      expect(a.status).toBe("received");
      expect(a.saleDocumentId).toBeNull();
      expect(a.publicToken).not.toBe(b.publicToken);
      // a partial edit changes only what is sent
      await updateJob(tx, f.session, updateJobSchema.parse({ jobId: a.id, estimate: 900 }));
      expect(await f.job(a.id)).toMatchObject({ brand: "Acme", model: "X1", estimate: "900.0000" });
    });
  });

  it("advance before any line sits in the wallet; parts + labour make the draft; Deliver bills, moves stock and applies the advance", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const screen = await f.product("T-Display", 300);
      await f.receive(screen, 3, 120);
      const ic = await f.product("T-ChargeIC", 150, true);
      await f.receive(ic, 2, 60, ["ICSER0001", "ICSER0002"]);

      const { ids: [id] } = await f.newJob({}, 500);
      expect(Number(await walletBalance(tx, f.C))).toBe(500);
      expect((await f.job(id!)).saleDocumentId).toBeNull();

      const a = await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "part", variationId: screen.variationId, quantity: 1 }));
      expect(a.warning).toBeNull();
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "part", variationId: ic.variationId, quantity: 1, serial: "icser0002" }));
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Display fitting", unitPrice: 200 }));
      const j = await f.job(id!);
      expect(j.saleDocumentId).not.toBeNull();
      const d = await f.doc(j.saleDocumentId!);
      expect(d).toMatchObject({ status: "draft", sub_type: "repair" });
      expect(Number(d!.grand_total)).toBe(650);
      const lines = await tx.execute<{ n: number }>(sql`select count(*)::int n from document_lines where document_id = ${j.saleDocumentId}`);
      expect(lines[0]!.n).toBe(3);
      // nothing left stock yet (decided: parts move at Deliver)
      expect(await f.level(screen.variationId)).toBe(3);
      // a part with no stock only warns
      const empty = await f.product("T-Battery", 90);
      const w = await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "part", variationId: empty.variationId, quantity: 1 }));
      expect(w.warning).toMatch(/in stock/);
      const lid = (await tx.execute<{ id: number }>(sql`select id::int from document_lines where document_id = ${j.saleDocumentId} and variation_id = ${empty.variationId}`))[0]!.id;
      await removeLine(tx, f.session, { jobId: id!, lineId: lid, reason: null });

      await changeStatus(tx, f.session, { jobId: id!, to: "ready" });
      const out = await deliver(tx, f.session, deliverSchema.parse({ jobId: id, payments: [{ paymentMethodId: f.cash, accountId: null, amount: 150 }] }));
      expect(out.bill?.docNo).toMatch(/INV/);
      const fin = await f.doc(j.saleDocumentId!);
      expect(fin).toMatchObject({ status: "final", payment_status: "paid" });
      expect(Number(await walletBalance(tx, f.C))).toBe(0);
      expect(await f.level(screen.variationId)).toBe(2);
      const ser = await tx.execute<{ status: string }>(sql`select status from product_serials where business_id = ${f.bid} and serial_number = 'ICSER0002'`);
      expect(ser[0]!.status).toBe("sold");
      const done = await f.job(id!);
      expect(done.status).toBe("delivered");
      expect(done.warrantyUntil).not.toBeNull();
      // closed: read-only
      await expect(addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "More", unitPrice: 10 }))).rejects.toThrow(/closed/);
      // and it can come back under warranty as a new job
      const back = await reopen(tx, f.session, { jobId: id! });
      expect(back.isWarranty).toBe(true);
      expect((await f.job(back.id)).reopenedFromJobId).toBe(id);
    });
  });

  it("a job's bill uses the job's own advance before older money in the customer's wallet", async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      // an older, unrelated advance from the same customer
      await tx.execute(sql`insert into payments (business_id, location_id, contact_id, direction, payment_method_id, amount, paid_at, purpose, created_by)
        values (${f.bid}, ${f.L}, ${f.C}, 'in', ${f.cash}, 1000, now() - interval '60 days', 'payment', ${f.session.user.id})`);
      const { ids: [id] } = await f.newJob({}, 300);
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Software", unitPrice: 200 }));
      await changeStatus(tx, f.session, { jobId: id!, to: "ready" });
      await deliver(tx, f.session, deliverSchema.parse({ jobId: id }));
      const used = await tx.execute<{ ref_type: string | null; amount: string }>(sql`
        select p.ref_type, a.amount::text from payment_allocations a join payments p on p.id = a.payment_id where a.document_id = ${(await f.job(id!)).saleDocumentId}`);
      expect(used.map((u) => [u.ref_type, Number(u.amount)])).toEqual([["repair_job", 200]]);
    });
  });

  it("cancel without a charge leaves no bill and keeps the advance; with a charge bills a small sale from the advance", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [id] } = await f.newJob({}, 300);
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Diagnosis", unitPrice: 100 }));
      const draft = (await f.job(id!)).saleDocumentId!;
      expect(cancelSchema.safeParse({ jobId: id, reason: "" }).success).toBe(false); // a reason is required
      await cancelJob(tx, f.session, cancelSchema.parse({ jobId: id, reason: "Customer changed mind" }));
      const j = await f.job(id!);
      expect(j.status).toBe("cancelled");
      expect(j.saleDocumentId).toBeNull();
      expect(await f.doc(draft)).toBeUndefined();
      expect(Number(await walletBalance(tx, f.C))).toBe(300);

      // the job's own advance pays the inspection charge (the earlier job's advance stays in the wallet)
      const { ids: [id2] } = await f.newJob({}, 80);
      const r = await cancelJob(tx, f.session, cancelSchema.parse({ jobId: id2, as: "returned_unrepaired", reason: "No parts", inspectionCharge: 50 }));
      expect(await f.doc(r.bill!.id)).toMatchObject({ status: "final", sub_type: "repair", payment_status: "paid" });
      expect((await f.job(id2!)).status).toBe("returned_unrepaired");
      expect(Number(await walletBalance(tx, f.C))).toBe(330);
    });
  });

  it("refuses an invalid move and another business's job", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      expect(canMove("delivered", "in_progress")).toBe(false);
      expect(canMove("ready", "in_progress")).toBe(true);
      const { ids: [id] } = await f.newJob();
      await expect(changeStatus(tx, f.session, { jobId: id!, to: "delivered" })).rejects.toThrow(/Deliver/);
      await deliver(tx, f.session, deliverSchema.parse({ jobId: id }));
      await expect(changeStatus(tx, f.session, { jobId: id!, to: "in_progress" })).rejects.toThrow(/closed/);
      const other = { ...f.session, business: { ...f.session.business!, id: f.bid + 1_000_000 } } as Session;
      const { ids: [id2] } = await f.newJob();
      await expect(changeStatus(tx, other, { jobId: id2!, to: "diagnosing" })).rejects.toThrow(/Job not found/);
      // a technician-only user sees only their own jobs
      const tech = { ...f.session, permissions: new Set(["repair.view_assigned_only", "repair.change_status"]) } as Session;
      await expect(changeStatus(tx, tech, { jobId: id2!, to: "diagnosing" })).rejects.toThrow(/Job not found/);
    });
  });

  it("the tracking view never carries the lock or notes; the lock is revealed only through revealLock", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [id] } = await f.newJob({ lockType: "pin", lockSecret: "481516", notes: "Back panel loose — staff only" });
      const j = await f.job(id!);
      expect(j.lockSecret).toBeTruthy();
      expect(j.lockSecret).not.toContain("481516");
      const view = await trackJobTx(tx, j.publicToken);
      expect(view).not.toBeNull();
      const text = JSON.stringify(view);
      expect(text).not.toContain("481516");
      expect(text).not.toContain(j.lockSecret!);
      expect(text).not.toContain("staff only");
      expect(Object.keys(view!).some((k) => /lock|note|cost|technician/i.test(k))).toBe(false);
      expect(await trackJobTx(tx, `${f.bid}-AAAAAAAAAAAAAAAAAAAAAA`)).toBeNull();
      expect(await trackJobTx(tx, "nonsense")).toBeNull();
      expect(await revealLock(tx, f.session, { jobId: id! })).toEqual({ lockType: "pin", secret: "481516" });
      const audit = await tx.execute<{ n: number }>(sql`select count(*)::int n from audit_logs where entity = 'repair_job' and entity_id = ${id} and action = 'lock_revealed'`);
      expect(audit[0]!.n).toBe(1);
    });
  });

  it("edits the job: customer and technician change, the draft bill follows; no customer change after an advance", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [id] } = await f.newJob();
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Check", unitPrice: 100 }));
      const [c2] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${f.bid}, 'customer', 'T-Repair other', '9000066666') returning id`);
      const me = f.session.user.id;
      await updateJob(tx, f.session, updateJobSchema.parse({ jobId: id, contactId: Number(c2!.id), technicianId: me, model: "X2", promisedAt: "2030-01-05T10:30" }));
      const j = await f.job(id!);
      expect(j).toMatchObject({ contactId: Number(c2!.id), technicianId: me, model: "X2" });
      const d = await tx.execute<{ contact_id: number }>(sql`select contact_id::int from documents where id = ${j.saleDocumentId}`);
      expect(d[0]!.contact_id).toBe(Number(c2!.id));
      const ev = await tx.execute<{ note: string }>(sql`select note from repair_status_events where job_id = ${id} and note like 'Details edited%'`);
      expect(ev[0]!.note).toMatch(/customer/);
      // after an advance the customer is fixed
      await takeAdvance(tx, f.session, { jobId: id!, payments: [{ paymentMethodId: f.cash, accountId: null, amount: 50, referenceNo: null, tendered: null }] });
      await expect(updateJob(tx, f.session, updateJobSchema.parse({ jobId: id, contactId: f.C }))).rejects.toThrow(/advance/);
      // technician change needs the permission
      const noAssign = { ...f.session, permissions: new Set([...f.session.permissions].filter((k) => k !== "repair.assign_technician")) } as Session;
      await expect(updateJob(tx, noAssign, updateJobSchema.parse({ jobId: id, technicianId: null }))).rejects.toThrow(/assign_technician/);
    });
  });

  it("deletes only a fresh job with nothing on it", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [a] } = await f.newJob();
      await deleteJob(tx, f.session, { jobId: a!, reason: "Typed twice" });
      expect((await f.job(a!)).deletedAt).not.toBeNull();
      await expect(changeStatus(tx, f.session, { jobId: a!, to: "diagnosing" })).rejects.toThrow(/Job not found/);
      const { ids: [b] } = await f.newJob({}, 100);
      await expect(deleteJob(tx, f.session, { jobId: b!, reason: "x y" })).rejects.toThrow(/advance/);
      const { ids: [c] } = await f.newJob();
      await changeStatus(tx, f.session, { jobId: c!, to: "diagnosing" });
      await expect(deleteJob(tx, f.session, { jobId: c!, reason: "x y" })).rejects.toThrow(/Received/);
    });
  });

  it("warranty re-entry: free labour, parts at cost, new problems kept, linked to the first job", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      expect(warrantyPrice(REPAIR_DEFAULTS, "labour", 300, 0)).toBe(0);
      expect(warrantyPrice(REPAIR_DEFAULTS, "part", 300, 120)).toBe(120);
      expect(warrantyPrice({ warrantyLabour: "normal", warrantyParts: "free" }, "part", 300, 120)).toBe(0);
      const part = await f.product("T-Flex", 400);
      await tx.execute(sql`update variations set purchase_price_inc = 150 where id = ${part.variationId}`);
      const svc = await f.product("T-FitCharge", 250);
      await tx.execute(sql`update products set manage_stock = false where id = ${svc.productId}`);
      const { ids: [id] } = await f.newJob();
      await deliver(tx, f.session, deliverSchema.parse({ jobId: id }));
      const back = await reopen(tx, f.session, reopenSchema.parse({ jobId: id, problems: ["Speaker / Mic"], description: "No sound again" }));
      expect(back.isWarranty).toBe(true);
      const bj = await f.job(back.id);
      expect(bj.problems).toEqual(["Speaker / Mic"]);
      expect(bj.description).toMatch(/No sound again/);
      await addLine(tx, f.session, lineInSchema.parse({ jobId: back.id, kind: "part", variationId: part.variationId }));
      await addLine(tx, f.session, lineInSchema.parse({ jobId: back.id, kind: "labour", variationId: svc.variationId }));
      const d = await f.doc((await f.job(back.id)).saleDocumentId!);
      expect(Number(d!.grand_total)).toBe(150);
    });
  });

  it("bill above the estimate waits for approval; the customer approves on the tracking link only for the amount shown", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const { ids: [id] } = await f.newJob({ estimate: 100 });
      await changeStatus(tx, f.session, { jobId: id!, to: "in_progress" });
      const r = await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "Board work", unitPrice: 500 }));
      expect(r.waitingApproval).toBe(true);
      const j = await f.job(id!);
      expect(j.status).toBe("waiting_approval");
      const view = await trackJobTx(tx, j.publicToken);
      expect(view).toMatchObject({ status: "waiting_approval", total: "500.00", estimate: "100.00" });
      await expect(approveByToken(tx, j.publicToken, "400")).rejects.toThrow(/amount changed/);
      await expect(approveByToken(tx, `${f.bid}-BBBBBBBBBBBBBBBBBBBBBB`, "500")).rejects.toThrow(/not valid/);
      const ok = await approveByToken(tx, j.publicToken, "500.00");
      expect(ok.status).toBe("in_progress");
      const after = await f.job(id!);
      expect(after).toMatchObject({ status: "in_progress", estimate: "500.0000", approvedBy: null });
      expect(after.approvedAt).not.toBeNull();
      await expect(approveByToken(tx, j.publicToken, "500.00")).rejects.toThrow(/Nothing to approve/);
      // staff approval still works the same way after a further rise
      await addLine(tx, f.session, lineInSchema.parse({ jobId: id, kind: "labour", description: "More", unitPrice: 200 }));
      expect((await f.job(id!)).status).toBe("waiting_approval");
      expect((await approveEstimate(tx, f.session, { jobId: id! })).status).toBe("in_progress");
    });
  });

  it("list filter, board, widget, message log and every report run on the job data", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx);
      const me = f.session.user.id;
      const { ids: [a] } = await f.newJob({}, 200);
      const { ids: [b] } = await f.newJob();
      await updateJob(tx, f.session, updateJobSchema.parse({ jobId: a, technicianId: me, promisedAt: "2020-01-01T10:00" }));
      await changeStatus(tx, f.session, { jobId: b!, to: "ready" });
      const mine = await listJobs(f.session, { tech: "me" });
      expect(mine.rows.map((r) => r.id)).toContain(a);
      expect(mine.rows.map((r) => r.id)).not.toContain(b);
      expect((await listJobs(f.session, { tech: "none" })).rows.map((r) => r.id)).toContain(b);
      const board = await boardJobs(f.session, { tech: "me" });
      expect(board.find((c) => c.id === a)).toMatchObject({ overdue: true, status: "received" });
      const w = await repairWidgetData(f.session);
      expect(w.inShop).toBeGreaterThanOrEqual(2);
      expect(w.ready).toBeGreaterThanOrEqual(1);
      expect(w.overdue).toBeGreaterThanOrEqual(1);
      expect(w.readyList.some((r) => r.id === b)).toBe(true);
      await logMessage(tx, f.session, { jobId: a!, event: "received" });
      // deliver one with a part so profit / parts have rows
      const part = await f.product("T-Glass", 300);
      await f.receive(part, 2, 100);
      await addLine(tx, f.session, lineInSchema.parse({ jobId: b, kind: "part", variationId: part.variationId }));
      await addLine(tx, f.session, lineInSchema.parse({ jobId: b, kind: "labour", description: "Fit", unitPrice: 150 }));
      await deliver(tx, f.session, deliverSchema.parse({ jobId: b, payments: [{ paymentMethodId: f.cash, accountId: null, amount: 450 }] }));
      await reopen(tx, f.session, { jobId: b! });
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()); // the shop's day, as the reports read it (not UTC)
      const filters = { from: "2000-01-01", to: "2100-01-01", range: "custom" as const, locationId: null, params: {}, tz: "Asia/Kolkata", sort: "", view: "", q: "" };
      for (const r of REPAIR_REPORTS) {
        const res = await r.run!(f.session, { ...filters, view: r.views?.[0]?.value ?? "" });
        expect(Array.isArray(res.rows)).toBe(true);
      }
      const profit = await REPAIR_REPORTS.find((r) => r.slug === "repair-profit")!.run!(f.session, filters);
      const row = profit.rows.find((r) => r._href === `/repairs/${b}`)!;
      expect(Number(row.labour)).toBe(150);
      expect(Number(row.parts)).toBe(300);
      expect(Number(row.cost)).toBe(100);
      const adv = await REPAIR_REPORTS.find((r) => r.slug === "repair-advances")!.run!(f.session, filters);
      expect(adv.rows.some((r) => r._href === `/repairs/${a}` && Number(r.left) === 200)).toBe(true);
      const re = await REPAIR_REPORTS.find((r) => r.slug === "repair-reentry")!.run!(f.session, { ...filters, view: "problem" });
      expect(re.rows.some((r) => r.name === "Display" && Number(r.came_back) >= 1)).toBe(true);
      void today;
    });
  });

  it("settings: status labels, message templates and warranty pricing fall back to defaults", () => {
    const rs = repairSettings({ repair: { statusLabels: { ready: "Ready to collect", bogus: "x", in_progress: "  " }, messages: { ready: "Hi {customer}{due_line} {nope}" }, warrantyParts: "weird" } });
    expect(statusLabels(rs).ready).toBe("Ready to collect");
    expect(statusLabels(rs).in_progress).toBe("In progress");
    expect(rs.statusLabels).not.toHaveProperty("bogus");
    expect(rs.warrantyParts).toBe("cost");
    const vars = { customer: "Anu", job_no: "JOB-1", device: "X1", status: "Ready", total: "₹500", due: "₹300", estimate: "", promised: "", track_link: "https://x/t/1", shop: "Shop", shop_phone: "", warranty: "" };
    expect(renderRepairMessage(rs.messages.ready, { ...vars, hasDue: true })).toBe("Hi Anu Amount to pay: ₹300. {nope}");
    expect(renderRepairMessage(rs.messages.received, vars)).toBe("Hello Anu, we have received your X1 for repair (job JOB-1). Track it here: https://x/t/1 — Shop");
    expect(messageEventFor("returned_unrepaired")).toBe("cancelled");
    expect(messageEventFor("diagnosing")).toBe("received");
  });

  it("the public-page limiter lets a burst through and then stops it until the window passes", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) expect(allow("k-test", 3, 60_000, t0 + i)).toBe(true);
    expect(allow("k-test", 3, 60_000, t0 + 10)).toBe(false);
    expect(allow("other", 3, 60_000, t0 + 10)).toBe(true);
    expect(allow("k-test", 3, 60_000, t0 + 61_000)).toBe(true);
  });
});
